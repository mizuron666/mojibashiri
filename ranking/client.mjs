import {playerName,titleName} from '../competitor.mjs';

const config = Object.fromEntries(['ranking-api','supabase-url','supabase-key','turnstile-sitekey'].map(name =>
  [name, document.querySelector('meta[name="' + name + '"]')?.content]));
const enabled = Object.values(config).every(Boolean);
const sessionKey = 'mojibashiri-ranking-session';
let session = loadSession();
let refreshing;
const boardRequests = new WeakMap();
let turnstileScript;
let activeChallenge;

function loadSession() {
  try { return JSON.parse(localStorage.getItem(sessionKey)); } catch { return null; }
}

function saveSession(value) {
  session = value && {...value,expires_at:value.expires_at || Date.now()/1000+value.expires_in};
  try { localStorage.setItem(sessionKey, JSON.stringify(session)); } catch {}
}

async function request(base, path, options) {
  const response = await fetch(new URL(path,base), {...options,signal:AbortSignal.timeout(8000)});
  const data = await response.json();
  if (!response.ok) throw Object.assign(Error(data.error || 'request_failed'),{status:response.status});
  return data;
}

function auth(path, body) {
  return request(config['supabase-url'],'/auth/v1/'+path,{
    method:'POST',headers:{apikey:config['supabase-key'],'Content-Type':'application/json'},
    body:JSON.stringify(body)
  });
}

async function token() {
  if (!session) return null;
  if (session.expires_at > Date.now()/1000+30) return session.access_token;
  if (!refreshing) {
    refreshing = auth('token?grant_type=refresh_token',{refresh_token:session.refresh_token})
      .then(value=>{saveSession({...value,registered:session.registered,playerId:session.playerId});return value.access_token;})
      .catch(error=>{if ([400,401,403].includes(error.status)) saveSession(null);throw error;})
      .finally(()=>{refreshing=undefined;});
  }
  return refreshing;
}

async function api(path, body, authenticated = false, explicitToken) {
  const headers = {};
  if (authenticated) {
    const access = explicitToken || await token();
    if (!access) throw Error('invalid_session');
    headers.Authorization = 'Bearer '+access;
  }
  if (body) headers['Content-Type'] = 'application/json';
  return request(config['ranking-api'],path,{method:body?'POST':'GET',headers,
    body:body?JSON.stringify(body):undefined});
}

function boardCard(entry, own, openProfile) {
  const row=document.createElement('li');
  row.className='ranking-card';
  if ([1,2,3].includes(entry.rank)) row.dataset.podium=entry.rank;
  if (own) row.classList.add('is-own');

  const position=document.createElement('span');
  position.className='ranking-position';
  position.textContent=entry.rank;
  const suffix=document.createElement('small');
  suffix.textContent='位';
  position.append(suffix);

  const player=document.createElement('div');
  player.className='ranking-player';
  const canOpen=entry.playerId && openProfile;
  const name=document.createElement(canOpen?'button':'span');
  name.className='ranking-player-name';
  name.textContent=entry.name;
  if (canOpen) {
    name.type='button';
    name.onclick=()=>openProfile(entry.playerId);
  }
  player.append(name);
  if (own) {
    const badge=document.createElement('small');
    badge.className='ranking-own-badge';
    badge.textContent='自分';
    player.append(badge);
  }
  if (entry.title) {
    const title=document.createElement('small');
    title.className='competitor-title '+entry.title.mode;
    title.textContent=titleName(entry.title.codepoint,entry.title.mode);
    player.append(title);
  }

  const time=document.createElement('span');
  time.className='ranking-time';
  time.textContent=(entry.clearTick/240).toFixed(4);
  const unit=document.createElement('small');
  unit.textContent='秒';
  time.append(unit);
  row.append(position,player,time);
  return row;
}

export async function getDaily() {
  if (!config['ranking-api']) throw Error('daily_unavailable');
  return api('/v1/daily');
}

export async function showBoard({form, status, list, normalize, daily = false, openProfile}) {
  const requestId = (boardRequests.get(list) || 0) + 1;
  boardRequests.set(list,requestId);
  list.hidden = true;
  if (!config['ranking-api']) {
    status.textContent = daily ? 'デイリーランキングに接続できません。' : '世界ランキングは準備中です。';
    return;
  }
  const selection = daily ? form.elements.date.value : normalize(form.elements.letter.value);
  if (!selection) {
    status.textContent = daily ? '開催日を選んでください。' : '対応している文字を1つ入力してください。';
    return;
  }
  status.textContent = '読み込み中…';
  try {
    const path = (daily?'/v1/daily/rankings?':'/v1/rankings?')+
      new URLSearchParams({[daily?'date':'letter']:selection,mode:form.elements.mode.value});
    let board;
    try { board = await api(path,null,Boolean(session?.registered)); }
    catch (error) { if (!session?.registered || error.status===401) board=await api(path); else throw error; }
    if (requestId !== boardRequests.get(list)) return;
    const isOwn=entry=>Boolean(board.mine && session?.playerId && entry.playerId===session.playerId);
    const cards=board.entries.map(entry=>boardCard(entry,isOwn(entry),openProfile));
    if (board.mine && !board.entries.some(isOwn)) {
      const own=boardCard({...board.mine,name:'あなたの記録'},true);
      own.classList.add('ranking-outside-list');
      cards.push(own);
    }
    list.replaceChildren(...cards);
    list.hidden = !cards.length;
    const division = daily ? board.date+'「'+board.letter+'」 / ' : '';
    status.textContent = division+board.participants+'人 / 自分の順位 '+(board.mine ? board.mine.rank+'位' : '—');
  } catch (error) {
    if (requestId !== boardRequests.get(list)) return;
    status.textContent = daily && error.status === 400 ? 'その日の開催記録はありません。'
      : (daily?'デイリー':'世界')+'ランキングに接続できません。';
  }
}

function challenge(container, currentResult) {
  if (!turnstileScript) {
    turnstileScript = new Promise((resolve,reject)=>{
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onload = resolve;
      script.onerror = () => { script.remove(); turnstileScript=null; reject(Error('challenge_failed')); };
      document.head.append(script);
    });
  }
  return turnstileScript.then(()=>new Promise((resolve,reject)=>{
    if (!currentResult()) return reject(Error('challenge_cancelled'));
    const complete = callback => value => {
      const current = activeChallenge;
      activeChallenge = null;
      if (current) window.turnstile.remove(current.id);
      callback(value);
    };
    cancelChallenge();
    activeChallenge = {
      cancel:()=>reject(Error('challenge_cancelled')),
      id:window.turnstile.render(container,{
        sitekey:config['turnstile-sitekey'], theme:'dark',
        callback:complete(resolve),
        'error-callback':complete(()=>reject(Error('challenge_failed'))),
        'expired-callback':complete(()=>reject(Error('challenge_expired')))
      })
    };
  }));
}

export function cancelChallenge() {
  if (!activeChallenge) return;
  const current = activeChallenge;
  activeChallenge = null;
  window.turnstile.remove(current.id);
  current.cancel();
}

export const competitorEnabled = enabled;
export const registeredPlayer = () => Boolean(session?.registered);
export const getCompetitor = id => api('/v1/profile'+(id?'?'+new URLSearchParams({playerId:id}):''),null,!id);
export const updateCompetitor = changes => api('/v1/profile',changes,true);
export const updateRival = (playerId,add) => api('/v1/rivals',{playerId,add},true);
export const getCompetitorReplay = (playerId,letter,mode) =>
  api('/v1/replays?'+new URLSearchParams({playerId,letter,mode}));

export async function registerCompetitor(value,captcha,current) {
  const name=playerName(value);
  if (!name) throw Error('invalid_name');
  if (!session) {
    const captchaToken=await challenge(captcha,current);
    saveSession(await auth('signup',{gotrue_meta_security:{captcha_token:captchaToken}}));
  }
  if (!current()) throw Error('challenge_cancelled');
  const profile=await api('/v1/players',{name},true);
  saveSession({...session,registered:true,playerId:profile.playerId});
}

export function setupRecovery({panel, form, issue, status, secret, captcha, current, refresh}) {
  panel.hidden = !enabled;
  if (!enabled) return;
  let candidate;
  let busy = false;
  issue.hidden = !session?.registered;
  async function perform(operation) {
    if (!current() || busy) return;
    busy = true;
    status.textContent = '通信中…';
    secret.textContent = '';
    try { await operation(); }
    catch {
      if (current()) status.textContent = '操作を完了できませんでした。入力と通信を確認してください。';
    } finally { busy = false; }
  }
  issue.onclick = () => void perform(async()=>{
    const result = await api('/v1/recovery/issue',{},true);
    if (!current()) return;
    secret.textContent = 'プレイヤーID\n'+result.playerId+'\n引き継ぎコード\n'+result.recoveryCode;
    status.textContent = 'この2つを安全な場所に保存してください。以前のコードは無効になりました。';
  });
  form.onsubmit = event => {
    event.preventDefault();
    const playerId = form.elements.playerId.value.trim();
    const recoveryCode = form.elements.recoveryCode.value.trim();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(playerId) ||
        !/^[0-9a-f]{64}$/i.test(recoveryCode)) {
      status.textContent = 'プレイヤーIDと引き継ぎコードを確認してください。';
      return;
    }
    void perform(async()=>{
      if (!candidate || candidate.expires_at <= Date.now()/1000+30) {
        const captchaToken = await challenge(captcha,current);
        if (!current()) return;
        const value = await auth('signup',{gotrue_meta_security:{captcha_token:captchaToken}});
        candidate = {...value,expires_at:value.expires_at || Date.now()/1000+value.expires_in};
      }
      if (!current()) return;
      await api('/v1/recovery/restore',{playerId,recoveryCode},true,candidate.access_token);
      saveSession({...candidate,registered:true,playerId});
      candidate = null;
      if (!current()) return;
      form.reset();
      issue.hidden = false;
      status.textContent = 'ランキングアカウントを復元しました。';
      refresh();
    });
  };
}

export function showResult({record, status, form, retry, captcha, current, onVerifiedRank, onVerifiedDaily, onTitle}) {
  form.hidden = true;
  retry.hidden = true;
  if (!enabled) return;
  const submission = {...record,submissionId:crypto.randomUUID()};
  let pending = false;
  async function submit(name) {
    if (!current() || pending) return;
    pending = true;
    form.hidden = true;
    retry.hidden = true;
    status.textContent = '世界記録を検証中…';
    try {
      if (!session?.registered) await registerCompetitor(name,captcha,current);
      const saved = await api('/v1/runs',submission,true);
      if (saved.title) onTitle?.(saved.title);
      if (saved.clearTick === record.clearTick &&
          Number.isSafeInteger(saved.rank) && saved.rank > 0) onVerifiedRank?.(saved.rank);
      if (saved.daily?.date === record.dailyDate && saved.daily?.clearTick === record.clearTick &&
          Number.isSafeInteger(saved.daily.rank) && saved.daily.rank > 0) onVerifiedDaily?.(saved.daily.rank);
      if (!current()) return;
      const change = saved.previousRank && saved.previousRank !== saved.rank
        ? '（'+saved.previousRank+'位 → '+saved.rank+'位）' : '';
      status.textContent = '世界順位 '+saved.rank+'位'+change+
        (saved.daily ? ' / デイリー自己ベスト '+saved.daily.rank+'位'
          : record.dailyDate ? ' / デイリー受付終了' : '');
    } catch (error) {
      if (!current()) return;
      if (error.status === 409 && session?.registered) {
        status.textContent = 'このブラウザーからは世界記録を更新できません。ランキングの「アカウントの引き継ぎ」を確認してください。';
        return;
      }
      status.textContent = error.message==='invalid_name' ? '名前は日本語・英数字で1〜16文字にしてください。'
        : '世界記録を登録できませんでした。端末内の記録は利用できます。';
      form.hidden = Boolean(session?.registered);
      retry.hidden = !session?.registered;
    } finally { pending=false; }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const name = form.elements.playerName.value.trim();
    if (name) void submit(name);
  };
  retry.onclick = () => void submit();
  if (session?.registered) void submit();
  else form.hidden = false;
}
