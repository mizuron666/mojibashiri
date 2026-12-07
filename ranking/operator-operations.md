# Ver.0.0.47 運営ボードと本番接続

## 接続順序

1. Cloudflare のアカウントを確認する。未登録ならメール確認まで行う。
2. 初期構成は Workers Paid（基本月5米ドル）と Supabase Free。利用者が確認の上でWorkers Paidを契約し、Cloudflare の超過額上限とメール通知を設定する。Supabase Proの判断は公開後とする。
3. 検証用と本番用で、Supabase プロジェクト、Worker、Turnstile ウィジェット、分析用 HMAC 鍵を分離する。本番には空の状態から全 SQL マイグレーションだけを適用する。検証側の登録・記録・称号を転送しない。
4. Supabase Auth で匿名サインインと CAPTCHA を有効にし、Turnstile の秘密鍵を Supabase Auth に設定する。許可ホストとセッション引き継ぎを検証する。
5. 公開 API 用 Worker と運営専用 Worker を分ける。前者は停止状態から開始し、後者の全トラフィックに Cloudflare Access を適用する。Access に運営者だけを許可し、可能なら認証プロバイダー側で MFA を要求する。
6. 運営 Worker に `OPERATOR_ISSUER`（Access のチーム URL）、`OPERATOR_AUD`（運営 Worker の Access application audience）、`OPERATOR_SUBJECTS`（許可した Access JWT の subject UUID のカンマ区切り）を設定する。運営者本人での成功と別アカウントでの拒否を検証する。JWT はチャットやログに転記しない。
7. 両 Worker に `SUPABASE_URL` と `SUPABASE_SECRET_KEY` を設定する。公開 API に `SUPABASE_PUBLISHABLE_KEY`、`GAME_ORIGIN`、`OPERATOR_ENABLED` を設定する。秘密鍵は Worker Secret。静的サイトには公開用キー、Turnstile site key、API URL のみを注入する。計測の有効化はプライバシー表示を確認したあとに `TELEMETRY_ENABLED=true`、32文字以上のランダムな `TELEMETRY_PEPPER`、ゲーム側の `telemetry-api` を設定する。
8. 検証側で認証、負荷、異常系、復元、実機を確認する。本番側は空のランキング、停止状態、初回の本番提出で保持タイマーが開始する条件を確認する。

- 運営 URL は `https://<運営Workerのホスト>/operator`。設定ファイルは `wrangler.operator.toml`。公開 API のホストに Access の全トラフィック保護をかけると一般プレイヤーが遮断されるため、運営専用ホストだけを保護する。
- 本番前の権限確認では、未ログイン、一般プレイヤー、別 Access application、登録済み運営者の4条件を確認する。運営者を外すときは Access ポリシーと Worker の subject 許可リストを更新する。
- [Cloudflare Access の Workers 設定](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)・[JWT 検証](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)・[Access のプラン](https://www.cloudflare.com/sase/products/access/)

### Supabase の新形式キー

公開API Workerのランタイム変数は `SUPABASE_URL`（Project URL、Text）、`SUPABASE_PUBLISHABLE_KEY`（`sb_publishable_`、Text）、`SUPABASE_SECRET_KEY`（`sb_secret_`、Secret）。運営専用Workerは URL と Secret の2つを使う。DB接続文字列やパスワードは不要。WorkerからAuthへは公開キーを `apikey`、プレイヤーのアクセストークンを `Authorization: Bearer` に渡す。DB RPCへは秘密キーを `apikey` に渡す。ブラウザーの `supabase-key` は公開キーだけを使う。

Cloudflare の Workers & Pages → 対象 Worker → Settings → Variables and Secrets → Add から設定する。画面の Deploy は反映を伴うため、初回デプロイの承認までは押さない。初回接続時は `RANKING_PAUSED=true` と `TELEMETRY_ENABLED=false` を維持する。Wranglerで再デプロイする際は、ダッシュボードで設定したText変数を保持する設定と対象環境を確認する。

### デプロイ前の照合

- Turnstile はブラウザーでトークンを作り、Supabase Auth が検証する。ランキング Worker に登録済みの `TURNSTILE_SECRET_KEY` は現行コードから参照しない。設定はそのまま残す。Supabase Project Settings → Authentication → Bot and Abuse Protection で、Turnstile と同じウィジェットの秘密キーを指定する。CAPTCHA と匿名サインインの両方を確認する。
- Turnstileの公開 Site KeyはゲームHTMLの `turnstile-sitekey` に設定する。ほかに `ranking-api`（ランキングWorker URL）、`supabase-url`（Project URL）、`supabase-key`（Publishable key）が必要。公開版のHTMLは初回公開の承認まで空欄のまま。検証環境には専用のウィジェットを使う。
- Accessにログインした作業者本人が運営Worker URL末尾の `/cdn-cgi/access/get-identity` を開き、`user_uuid` を確認する。運営WorkerのText変数 `OPERATOR_SUBJECTS` にそのUUIDを入れる。CookieやJWTは転記しない。取得できない場合はAccess側のアプリを確認し、許可リストを未設定のままにする。
- `OPERATOR_AUD` は運営Workerを保護するAccessアプリのAUD tag。`OPERATOR_ISSUER` はJWKS URLから `/cdn-cgi/access/certs` を除いた `https://<team>.cloudflareaccess.com`。JWKSはWorkerが取得する。既存のAccessポリシーはダッシュボードで管理し、このリポジトリにはポリシー変更を含めない。
- 両Wrangler設定の `keep_vars=true` は、構成ファイルに未記載のダッシュボードの変数を保持するための設定。同名の宣言済み変数には構成ファイルの値が適用されるため、最初のデプロイ前に値を照合する。登録済みSecretの変更を行うコマンドは不要。

## API とデータ

| 経路 | 用途・制限 |
| --- | --- |
| `POST /v1/telemetry` | 送信元の許可リスト、IP バケット、16 KiB・20件上限。値は許可した列と選択肢だけに変換。認証情報を送信せず、ゲームから結果を待たない |
| `GET /operator` | Access JWT の署名・発行元・有効期限・audience と運営者 subject の検証後に画面を返す |
| `GET /operator/data` | JST 期間・文字・モード指定の集計。レスポンスはキャッシュ禁止 |
| `GET /operator/players` | 運営者向け検索。公開プロフィール、制限状態、現行世界自己ベストの提出ID。認証トークンや引き継ぎデータを返さない |
| `POST /operator/action` | 運営者 JWT、同一オリジン、確認画面と理由。変更と監査ログを同じトランザクションに保存 |
| `GET /v1/notice` | 公開メンテナンス文のみ。エッジで60秒キャッシュ |

`operator_presence` はタブ別の滞在、`operator_visitors` は最初・最後の観測と端末種別、`operator_activity` と `operator_hourly` は日・時間単位で重複排除した活動、`operator_events` は重複受信を排除したイベント、`operator_peaks` は定期サンプルの最大値を持つ。競技状況は既存の検証済み台帳と称号テーブルを参照する。運営用制御、制限、監査履歴は別テーブル。Supabase の一般利用者ロールから直接アクセスできない。

## 指標と保存方針

- **訪問とプレイ**。ブラウザーのランダム ID をサーバーで HMAC 化し、同じブラウザーの複数タブを1人と数える。登録者数はプレイヤーIDの件数として別集計。初観測を新規、対象期間より前に観測済みで期間内に走ったブラウザーを復帰プレイヤーとする。
- **現在とピーク**。45秒ごとにまとめて送信し、105秒以上無通信のタブを除外する。非表示の通知が届くとそのタブを即時除外し、入力が3分以上途絶えたページは定期送信を止める。各状態に同じブラウザーが現れる場合がある。最大同時人数は5分間隔のサンプル値。
- **定着**。初観測日を起点とする JST の暦日で D1・D3・D7・D30 を算出。対象日が終了していないコホートは分母から外し、分母が0なら未集計。登録率・完走経路は個人単位で関連付けていない。
- **競技と機能**。挑戦・完走・自己ベスト更新・機能使用はブラウザーからの観測。世界記録・世界1位・称号はサーバー検証済みデータのみ。期間内の完走回数÷挑戦回数は観測比率で、日またぎや欠損を含むため、走行IDで対応付けた途中離脱率とは異なる。SNSボタンの操作を数え、SNSの投稿数は取得しない。
- **保持**。イベント・時間帯情報35日、日別活動90日、ブラウザーの最終観測から365日。古いレコードは定期処理で削除する。累計訪問は保持中の観測ID、日別ピークは個別IDを含まない。運営監査ログは別管理とし、保持期限の運営承認が必要。
- **プライバシー**。端末フィンガープリント、完全なリファラー、パスワード、秘密の引き継ぎコード、認証トークンは分析データに保存しない。Global Privacy Control または Do Not Track が有効なブラウザーでは送信しない。ブラウザーIDの削除によって将来の観測は分かれる。利用者が問い合わせを通じて削除を求める手順と、説明文の公開は接続前に確定する。
- **観測漏れと濫用**。通信失敗・ストレージ無効・複数端末・ブロッカー・自動アクセスにより推定値に誤差が生じる。試験と運営のアクセスは別環境に切り分ける。レート制限は集計の真正性を保証しない。

## 負荷試験計画

同時利用100、1,000、10,000の順に、検証環境で段階的に増やして各15分計測する。1人あたり世界ランキング30秒に1回、今日の一文字60秒、提出120秒、ゴーストまたはリプレイ180秒、分析ハートビート45秒と仮定する。

| 同時人数 | 定常リクエスト/秒 | 15分の合計 | うち再検証 | うち分析 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 8.6 | 7,750 | 750 | 2,000 |
| 1,000 | 86 | 77,500 | 7,500 | 20,000 |
| 10,000 | 861 | 775,000 | 75,000 | 200,000 |

各段階で、人気部門集中と480部門分散、提出の再試行、長い正規入力履歴、同率1位、日付切り替え、Cron 競合、ゴースト・リプレイ取得を含める。HTTP p50/p95/p99、Worker CPU、429・5xx、記録登録成功率、DB CPU・接続・ロック・読書き量を確認する。初期判定は閲覧 p95 500ms、提出 p95 2秒、5xxとタイムアウト合計1%未満。DB・Worker の上限、試験総額、停止条件を先に確認し、個別承認後に段階を進める。実施前の表は負荷の仮定であり、実測値ではない。

ハートビートは連続稼働1ブラウザーあたり80件/時、200〜600 B/件と仮定すると16〜48 KB/時の本文送信。10,000人の15分試験で分析本文は約40〜120 MB、追加リクエストは20万件。月間無料枠を消費済みなら、そのリクエスト超過分は0.06米ドル。合計77.5万件のリクエスト超過分は約0.23米ドル。CPU、DB、ログ、HTTPヘッダー、離脱・再表示時の送信は別。利用が24時間続くと桁が変わるので、実測CPUと日別の利用量から上限を再計算する。5分サンプル、日・時の重複排除、運営画面非表示時の更新停止済み。詳細イベントの事前集計と集計結果のキャッシュは負荷計測後の課題。

## 公開前に残る作業

- 検証環境の実 Access・Turnstile・Supabase 接続、同時書き込み、リプレイ取得の負荷、本番アカウントの権限、バックアップ復元と緊急停止を確認する。停止は運営画面から登録を停止でき、重大障害時はランキング Worker の `RANKING_PAUSED` を使用できる。通常プレイは配信元が独立している。
- 登録・再検証の件数やエラー率、処理時間は Workers Analytics と構造化ログを使用。運営ボードは Postgres 全体のDB容量を取得する。リクエスト、CPU、転送、MAU、API応答p95は公式画面から観測日付きで転記でき、使用率とWorkers料金の概算を表示する。観測日は確定済みの利用日を入れ、Workersの請求期間と照合する。Supabaseの各値はSupabase側の集計期間の値を使う。転記前の値は未集計とし、契約課金の基準は提供元の公式画面とする。
- 本番と検証の Supabase は別のFree組織に置く。本番プロジェクトを作り直さず、必要になった時点で本番組織をProへ変更する。プロジェクトURL、ユーザーID、ランキング、保持中の時刻と称号のテーブルはそのまま利用する。変更前にバックアップを取り、変更後に件数とテスト照会で整合性を確認する。Freeは自動バックアップ非対応のため、公開前に暗号化した手動バックアップと別環境での復元を確認する。
- 未実装の分析は、走行IDで結んだ離脱率、登録と関連付けた流入別ファネル、UTM、OS・ブラウザー別集計、読み込み時間とFPS、BOT分類、利用統計の専用ダッシュボード内の請求API連携。世界ランキングの不正記録無効化と称号再評価は用意した。過去の日次記録の個別調査・復元手順は追加で整備する。
- 利用規約・プライバシーポリシー・問い合わせ窓口の公開、対応端末の確定、監査ログの保管期限を公開前に確認する。現行 UI には操作のヒントと更新履歴がある。
