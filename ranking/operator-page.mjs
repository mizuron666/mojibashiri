export const operatorPage=String.raw`<!doctype html>
<html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>文字走り OPERATOR BOARD</title>
<style>
:root{color-scheme:dark;font:15px system-ui;background:#071522;color:#e9faff}*{box-sizing:border-box}body{margin:0 auto;max-width:1300px;padding:clamp(14px,4vw,46px)}
h1{margin:0;font-size:clamp(22px,5vw,38px)}h2{font-size:1.2rem;margin-top:1.6em}a{color:#75eacb}p{line-height:1.55}small{color:#a5c5d2}
form,.toolbar{display:flex;gap:12px;flex-wrap:wrap;align-items:end;margin:12px 0}label{display:grid;gap:4px}input,select,textarea,button{background:#102b3d;color:inherit;border:1px solid #548798;border-radius:7px;padding:8px;font:inherit;min-width:0}button{cursor:pointer}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(146px,1fr));gap:8px}.card,details{background:#0c2231;border:1px solid #31596b;border-radius:9px;padding:10px}.card strong{display:block;color:#75eacb;font-size:1.65rem}
.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap}td,th{text-align:left;border-bottom:1px solid #31596b;padding:7px}summary{cursor:pointer}
meter{width:150px}pre{white-space:pre-wrap;overflow-wrap:anywhere}dialog{max-width:min(560px,90vw);border:1px solid #548798;color:inherit;background:#0c2231;border-radius:10px}dialog::backdrop{background:#000a}
</style>
<h1>文字走り OPERATOR BOARD</h1><p id="status" role="status">読み込み中…</p>
<form id="filters">
 <label>期間<select name="period"><option value="live">リアルタイム</option><option value="today" selected>本日</option><option value="yesterday">昨日</option><option value="week">直近7日間</option><option value="month">直近30日間</option><option value="all">保存期間内の累計</option><option value="range">任意期間</option></select></label>
 <label>集計開始<input name="from" type="date"></label><label>集計終了<input name="to" type="date"></label>
 <label>文字<input name="letter" size="5" placeholder="全240文字"></label>
 <label>ブースト<select name="mode"><option value="all">合計</option><option value="boost">有り</option><option value="normal">無し</option></select></label>
 <button>更新</button><button type="button" id="csv">文字別CSV</button>
</form>
<small>日本時間。訪問・プレイ人数はブラウザー単位の推定。端末からの計測とサーバー確認済みの競技記録を分けて表示します。</small>
<main id="data"></main>
<h2>運営管理</h2>
<form id="find"><label>プレイヤーID・名前<input name="q" required></label><button>検索</button></form>
<div id="players"></div>
<form id="action">
 <label>操作<select name="action"><option value="pause">ランキング登録停止・再開</option><option value="notice">メンテナンス告知</option><option value="rename">名前変更</option><option value="restrict">アカウント制限・解除</option><option value="invalidate">記録無効化・称号再評価</option></select></label>
 <label>対象ID<input name="target" size="32"></label><label>変更値<input name="value" placeholder="停止・制限 true / 解除 false"></label>
 <label>理由<input name="reason" required minlength="3" maxlength="250"></label><button>内容を確認</button>
</form>
<dialog id="confirm"><h2>運営操作の確認</h2><pre id="change"></pre><div class="toolbar"><button id="abort">戻る</button><button id="execute">実行</button></div></dialog>
<p id="operations" role="status"></p>
<h2>サービス監視・料金</h2>
<div id="usage"></div>
<details><summary>公式画面から利用量を転記</summary>
<form id="usageForm">
 <label>Workers請求期間の初日<input type="date" name="periodStart" required></label>
 <label>Workers請求期間の最終日<input type="date" name="periodEnd" required></label>
 <label>観測日<input type="date" name="asOf" required></label>
 <label>Workers請求対象リクエスト<input type="number" name="requests" min="0"></label>
 <label>Workers CPU ミリ秒<input type="number" name="cpuMs" min="0"></label>
 <label>Supabase転送 GB<input type="number" name="egressGb" min="0" step="any"></label>
 <label>Supabaseキャッシュ転送 GB<input type="number" name="cachedGb" min="0" step="any"></label>
 <label>Supabase MAU<input type="number" name="mau" min="0"></label>
 <label>API応答 p95 ミリ秒<input type="number" name="p95Ms" min="0" step="any"></label>
 <button>内容を確認</button>
</form></details>
<p><a href="https://dash.cloudflare.com/">Cloudflare Analytics・料金</a>　<a href="https://supabase.com/dashboard">Supabase Usage・料金・バックアップ</a></p>
<script>
'use strict';
const el=id=>document.getElementById(id),filters=el('filters'),data=el('data');
const nf=new Intl.NumberFormat('ja-JP'),jf=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'short'});
const n=x=>x==null?'未集計':nf.format(x),date=x=>x?jf.format(new Date(x)):'未集計',sec=x=>x==null?'未集計':Number(x).toFixed(4);
const pct=(x,y)=>y?((100*x/y).toFixed(1)+'%'):'未集計';
const h=(p,tag,label)=>{const e=document.createElement(tag);if(label!==undefined)e.textContent=label;p.append(e);return e;};
let report,requestId=0,pending,working=false;
async function api(path,body){
 const response=await fetch('/operator/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:undefined);
 if(!response.ok)throw Error('HTTP '+response.status);return response.json();
}
function section(label){h(data,'h2',label);return h(data,'div');}
function cards(parent,pairs){parent.className='cards';for(const [label,value] of pairs){const c=h(parent,'div');c.className='card';h(c,'small',label);h(c,'strong',value);}}
function table(parent,labels,rows){
 if(!rows.length){h(parent,'p','該当データなし');return;}
 const wrap=h(parent,'div');wrap.className='scroll';const t=h(wrap,'table'),head=h(h(t,'thead'),'tr');
 labels.forEach(x=>h(head,'th',x));const body=h(t,'tbody');
 for(const row of rows){const tr=h(body,'tr');row.forEach(x=>h(tr,'td',x??'—'));}
}
function render(r) {
 data.replaceChildren();
 const usage=el('usage');usage.replaceChildren();
 if(r.usage){
  const snapshot=r.controls.usage_snapshot||{},q=r.usage;
  h(usage,'p',snapshot.asOf?'利用量転記 '+snapshot.asOf+' / DB容量は今回取得':'利用量の転記なし / DB容量は今回取得');
  const labels={requests:'Workersリクエスト',cpuMs:'Workers CPU (ms)',egressGb:'Supabase非キャッシュ転送 (GB)',
   cachedGb:'Supabaseキャッシュ転送 (GB)',mau:'Supabase MAU',dbBytes:'DB容量 (MB)'};
  table(usage,['項目','計測値','プラン枠','消費率'],Object.entries(labels).map(([key,label])=>{
   const scale=key==='dbBytes'?1e6:1,value=key==='dbBytes'?r.dbBytes:snapshot[key];
   return [label,n(value==null?null:value/scale),n(q.plan[key]/scale),q.ratios[key]==null?'未集計':pct(q.ratios[key],1)];
  }));
  const usd=x=>x==null?'未集計':'USD '+x.toFixed(2);
  h(usage,'p','API応答 p95 '+n(snapshot.p95Ms)+' ms / Workers推定（現時点） '+usd(q.accrued)+' / 請求期間末の線形見積もり '+usd(q.forecast));
  h(usage,'small','見積もりは基本料とWorkersのリクエスト・CPUを含み、税や他サービスは含みません。');
 }
 cards(section('いまの状況'),[['滞在中',n(r.live.site)],['走行中',n(r.live.playing)],['ロビー',n(r.live.lobby)],['ランキング',n(r.live.ranking)],['リプレイ',n(r.live.replay)],
  ['Cron 最終実行',date(r.controls.last_cron)],['ランキング登録',r.controls.paused?'停止中':'受付中']]);
 cards(section('訪問・プレイ'),[['ユニーク訪問',n(r.visits)],['実プレイ',n(r.players)],['新規訪問',n(r.newVisitors)],['復帰プレイヤー',n(r.returningPlayers)],['保存中の訪問者',n(r.uniqueRetained)],['登録累計',n(r.registrations)],['期間内登録',n(r.newRegistrations)],['最大同時滞在（標本）',n(r.peak.site)],['最大同時プレイ（標本）',n(r.peak.playing)],['訪問→プレイ',pct(r.players,r.visits)]]);
 table(section('定着率・行動'),['日数','対象ブラウザー','再訪','継続率'],r.retention.map(x=>['D'+x.days,n(x.eligible),n(x.returned),pct(x.returned,x.eligible)]));
 table(data,['イベント','ブラウザー数'],Object.entries(r.funnel).map(([k,v])=>[k,n(v)]));
 const hourly=section('時間帯別（直近35日分）');const max=Math.max(1,...r.hours.map(x=>x.visits));
 for(const x of r.hours.slice(-72)){const row=h(hourly,'div',date(x.hour)+'　');const bar=h(row,'meter');bar.max=max;bar.value=x.visits;bar.setAttribute('aria-label','訪問 '+x.visits);row.append('　訪問 '+x.visits+'　プレイ '+x.players);}
 table(section('流入'),['流入種別','訪問者','実プレイ'],r.sources.map(x=>[x.source,n(x.visits),n(x.players)]));
 table(section('端末'),['種別','訪問者'],r.devices.map(x=>[x.device,n(x.total)]));
 const glyphs=section('文字別の競技・行動');
 const sort=h(glyphs,'select');sort.setAttribute('aria-label','ランキング指標');
 for(const [key,label] of [['players','挑戦人数'],['starts','挑戦回数'],['clears','完走回数'],['rate','完走率'],['pbs','自己ベスト更新'],['ghosts','ゴースト利用率'],['replays','リプレイ閲覧'],['world_updates','世界記録更新'],['titles','称号獲得者数'],['rise','人気急上昇（前日差）']]){const option=h(sort,'option',label);option.value=key;}
 const listing=h(glyphs,'div'), draw=()=>{
  const key=sort.value,metric=x=>key==='rate'?(x.starts?x.clears/x.starts:-1):key==='ghosts'?(x.starts?x.ghosts/x.starts:-1):key==='rise'?x.day_players-x.prior_day:x[key];
  listing.replaceChildren();
  table(listing,['順位','文字','挑戦人数','挑戦','完走人数','完走','完走率','平均秒','中央値秒','最終走破率','PB更新','世界記録更新','称号獲得人数','ゴースト率','リプレイ','前日比（本日/昨日）','前週比（直近/前7日）'],
   [...r.glyphs].sort((a,b)=>metric(b)-metric(a)||a.cp-b.cp).map((x,i)=>[i+1,String.fromCodePoint(x.cp),n(x.players),n(x.starts),n(x.finishers),n(x.clears),
    pct(x.clears,x.starts),sec(x.mean_seconds),sec(x.median_seconds),x.coverage==null?'未集計':pct(x.coverage,1),n(x.pbs),n(x.world_updates),n(x.titles),pct(x.ghosts,x.starts),n(x.replays),
    n(x.day_players)+' / '+n(x.prior_day),n(x.week_players)+' / '+n(x.prior_week)]));
 };sort.onchange=draw;draw();
 if(r.glyphSeries.length){const panel=section('指定文字の日別挑戦人数'),maximum=Math.max(1,...r.glyphSeries.map(x=>x.players));
  for(const x of r.glyphSeries){const row=h(panel,'div',x.day+'　');const bar=h(row,'meter');bar.max=maximum;bar.value=x.players;bar.setAttribute('aria-label','挑戦人数 '+x.players);row.append('　'+x.players+'人');}}
 cards(section('競技状況'),[['挑戦',n(r.totals.starts)],['完走',n(r.totals.clears)],['PB更新',n(r.totals.pbs)],['デイリー挑戦',n(r.totals.dailyStarts)],['デイリー挑戦者',n(r.totals.dailyPlayers)],
  ['世界記録更新',n(r.worldUpdates)],['世界1位保持者',n(r.leadingPlayers)],['称号獲得',n(r.titlesPeriod)],['累計称号',n(r.titlesTotal)],['無記録部門',n(r.emptyBoards)],['称号未獲得部門',n(r.emptyTitles)]]);
 table(section('世界最速の保持状況'),['文字','モード','名前','秒','保持開始','称号'],r.worldLeaders.map(x=>[String.fromCodePoint(x.codepoint),x.mode,x.display_name,sec(x.clear_tick/240),date(x.started_at),x.awarded_at?'獲得済み':Math.max(0,Math.ceil((Date.parse(x.due_at)-Date.parse(r.clock))/60000))+'分']));
 table(section('直近の世界記録更新・称号'),['日時','文字','モード','種別','選手'],[
  ...r.worldHistory.map(x=>[x.accepted_at,x.codepoint,x.mode,sec(x.clear_tick/240)+'秒',x.player_id]),
  ...r.titleHistory.map(x=>[x.awarded_at,x.codepoint,x.mode,'称号獲得',x.player_id])
 ].sort((a,b)=>Date.parse(b[0])-Date.parse(a[0])).map(x=>[date(x[0]),String.fromCodePoint(x[1]),x[2],x[3],x[4]]));
 table(section('機能利用'),['イベント','モード','ゴースト','反転','件数','ブラウザー数'],r.features.map(x=>[x.kind,x.mode,x.ghost,x.turn_mode,n(x.total),n(x.browsers)]));
 table(section('監査ログ'),['日時','運営者ID','操作','対象','理由','変更前','変更後'],r.audit.map(x=>[date(x.at),x.actor,x.action,x.target,x.reason,JSON.stringify(x.before_value),JSON.stringify(x.after_value)]));
}
async function refresh(){
 const id=++requestId;
 try {const result=await api('data?'+new URLSearchParams(new FormData(filters)));if(id!==requestId)return;
  report=result;render(result);el('status').textContent=result.from+' ～ '+result.to+' / 更新 '+date(result.clock);
 } catch(error){if(id===requestId)el('status').textContent='集計を取得できませんでした。 '+error.message;}
}
filters.onsubmit=event=>{event.preventDefault();refresh();};
el('csv').onclick=()=>{
 if(!report)return;
 const columns=['cp','players','starts','finishers','clears','pbs','ghosts','replays','mean_seconds','median_seconds','coverage'];
 const csv=columns.join(',')+'\r\n'+report.glyphs.map(row=>columns.map(key=>row[key]??'').join(',')).join('\r\n');
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));a.download='mojibashiri-glyphs.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
el('find').onsubmit=async event=>{
 event.preventDefault();const root=el('players');root.replaceChildren();
 try{
  const matches=await api('players?'+new URLSearchParams(new FormData(el('find'))));
  if(!matches.length)h(root,'p','該当プレイヤーなし');
  for(const p of matches){const row=h(root,'details');h(row,'summary',p.name+' / '+p.id+(p.restricted?' / 制限中':''));
   table(row,['記録ID','文字','モード','秒'],p.submissions.map(x=>[x.id,String.fromCodePoint(x.cp),x.mode,sec(x.tick/240)]));
   table(row,['文字','モード','称号獲得日時'],p.titles.map(x=>[String.fromCodePoint(x.codepoint),x.mode,date(x.at)]));}
 }catch(error){h(root,'p','検索できませんでした。 '+error.message);}
};
el('action').onsubmit=event=>{
 event.preventDefault();pending=Object.fromEntries(new FormData(el('action')));
 if(['pause','restrict'].includes(pending.action)) {
  if(!['true','false'].includes(pending.value)){el('operations').textContent='変更値に true または false を入力してください。';return;}
  pending.value=pending.value==='true';
 }
 el('change').textContent=JSON.stringify(pending,null,2);el('confirm').showModal();
};
el('usageForm').onsubmit=event=>{
 event.preventDefault();
 const value=Object.fromEntries(new FormData(el('usageForm')));
 for(const key of ['requests','cpuMs','egressGb','cachedGb','mau','p95Ms'])value[key]=value[key]===''?null:Number(value[key]);
 pending={action:'usage',reason:'公式管理画面の利用量を転記',value};
 el('change').textContent=JSON.stringify(pending,null,2);el('confirm').showModal();
};
el('abort').onclick=()=>el('confirm').close();
el('execute').onclick=async()=>{
 if(working||!pending)return;working=true;el('execute').disabled=true;
 try{const result=await api('action',pending);el('operations').textContent=result.ok?'運営操作を記録しました。':'対象が見つかりません。';el('confirm').close();refresh();}
 catch(error){el('operations').textContent='操作に失敗しました。 '+error.message;}
 finally{working=false;el('execute').disabled=false;}
};
setInterval(()=>{if(!document.hidden&&filters.elements.period.value==='live')refresh();},30000);
refresh();
</script></html>`;
