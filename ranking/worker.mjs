import { replay } from './replay.mjs';
import {challengeAt,challengeForDate} from '../daily.mjs';
import {playerName} from '../competitor.mjs';
import {operations} from './operator.mjs';
import {operatorPage} from './operator-page.mjs';

const TERRAIN = 'noto-jp-bold-v1';
const TIMING = 'fixed-240-v1';
const RULES = 'speed110-v2';
const GAME_VERSIONS = new Set(['0.0.42','0.0.43','0.0.44','0.0.45','0.0.46','0.0.47']);
const SEASON = [TERRAIN,TIMING,RULES].join(':');
const MAX_BODY = 64 * 1024;
const MAX_TICKS = 240 * 120;
const MAX_INPUTS = 2048;
const KEYS = new Set(['turn', 'jump', 'spin', 'twirl']);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RECOVERY_CODE = /^[0-9a-f]{64}$/i;
const SUPPORTED = /^[\u3041-\u3096\u30a1-\u30faーA-Za-z0-9※]$/u;

class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function division(letter, mode) {
  if (typeof letter !== 'string' || [...letter].length !== 1 || !SUPPORTED.test(letter) ||
      !['normal', 'boost'].includes(mode)) {
    throw new RequestError(400, 'invalid_division');
  }
  return {p_season:SEASON, p_codepoint:letter.codePointAt(0), p_mode:mode};
}

function validateRun(run) {
  if (run.practice===true || (run.runMode!==undefined && run.runMode!=='time-attack') ||
      (run.startTick!==undefined && run.startTick!==0) ||
      (['0.0.45','0.0.46','0.0.47'].includes(run.gameVersion) && (run.runMode!=='time-attack' || run.startTick!==0))) {
    throw new RequestError(400,'unranked_run');
  }
  const board = division(run.letter, run.mode);
  if (!GAME_VERSIONS.has(run.gameVersion) || run.rulesVersion !== RULES ||
      (run.gameVersion!=='0.0.42' && run.physicsVersion!=='moji-physics-341-v1') ||
      run.terrainVersion !== TERRAIN || run.timingVersion !== TIMING) {
    throw new RequestError(400, 'incompatible_version');
  }
  if (run.tickRate !== 240 || typeof run.submissionId !== 'string' || run.submissionId.length !== 36 ||
      !UUID.test(run.submissionId) ||
      !Number.isInteger(run.clearTick) || run.clearTick < 1 || run.clearTick > MAX_TICKS ||
      !Number.isFinite(run.clearTime) || Math.abs(run.clearTime - run.clearTick / 240) > 1e-9 ||
      !Number.isFinite(run.coverage) || run.coverage < .7 || run.coverage > 1.0000001 ||
      !Array.isArray(run.inputs) || run.inputs.length > MAX_INPUTS) {
    throw new RequestError(400, 'invalid_run');
  }
  let previousTick = 0;
  for (const item of run.inputs) {
    if (!Array.isArray(item) || item.length !== 2 || !Number.isInteger(item[0]) ||
        item[0] < 1 || item[0] < previousTick || item[0] > run.clearTick || !KEYS.has(item[1])) {
      throw new RequestError(400, 'invalid_input');
    }
    previousTick = item[0];
  }
  return board;
}

async function readBody(request,max=MAX_BODY,type='application/json') {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!==type) {
    throw new RequestError(415, 'expected_json');
  }
  if (!request.body || Number(request.headers.get('Content-Length')) > max) {
    throw new RequestError(413, 'body_too_large');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let bytes = 0, text = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > max) {
        await reader.cancel();
        throw new RequestError(413, 'body_too_large');
      }
      text += decoder.decode(value, {stream:true});
    }
    const body = JSON.parse(text + decoder.decode());
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('invalid body');
    return body;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, 'invalid_json');
  } finally {
    reader.releaseLock();
  }
}

async function limit(binding, key) {
  if (!(await binding.limit({key})).success) throw new RequestError(429, 'rate_limit');
}

function hex(bytes) {
  return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
}

async function recoveryHash(code) {
  const input = new TextEncoder().encode('mojibashiri-recovery-v1:' + code.toLowerCase());
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',input)));
}

async function supabase(env, path, headers, options = {}) {
  const response = await fetch(new URL(path, env.SUPABASE_URL), {
    ...options, headers, signal:AbortSignal.timeout(4000)
  });
  if (!response.ok) {
    if (path.startsWith('/auth/') && [401,403].includes(response.status)) {
      throw new RequestError(401, 'invalid_session');
    }
    throw new RequestError(503, 'ranking_unavailable');
  }
  return response.json();
}

async function identify(request, env) {
  const token = request.headers.get('Authorization');
  if (!token || !/^Bearer [A-Za-z0-9_.-]{1,4096}$/.test(token)) {
    throw new RequestError(401, 'invalid_session');
  }
  const user = await supabase(env, '/auth/v1/user', {
    apikey:env.SUPABASE_PUBLISHABLE_KEY, Authorization:token
  });
  if (!UUID.test(user.id || '')) throw new RequestError(401, 'invalid_session');
  return user.id;
}

function database(env, path, body, method = 'POST', prefer) {
  const headers = {apikey:env.SUPABASE_SECRET_KEY, 'Content-Type':'application/json'};
  if (prefer) headers.Prefer = prefer;
  return supabase(env, '/rest/v1/' + path, headers, {method, body:JSON.stringify(body)});
}

function json(value, status = 200, cacheControl = 'no-store') {
  const headers = {'Cache-Control':cacheControl};
  if (status === 429) headers['Retry-After'] = '60';
  return Response.json(value, {status, headers});
}

async function getBoard(request, env, ctx, url, ip, activeDaily, season) {
  const daily = url.pathname === '/v1/daily/rankings';
  const day = daily ? challengeForDate(url.searchParams.get('date')) : null;
  if (daily && (!day || !activeDaily || day.date > activeDaily.date)) {
    throw new RequestError(400,'invalid_date');
  }
  const board = division(daily ? day.letter : url.searchParams.get('letter'),url.searchParams.get('mode'));
  const key = new URL(url.pathname, url);
  key.searchParams.set('season', season);
  key.searchParams.set(daily?'date':'letter',daily?day.date:String.fromCodePoint(board.p_codepoint));
  key.searchParams.set('mode', board.p_mode);
  const rpc = daily ? 'rpc/ranking_daily_board' : 'rpc/ranking_board';
  const params = daily ? {p_season:season,p_day:day.date,p_mode:board.p_mode} : {...board,p_season:season};
  const decorate = result => daily ? {...result,...day} : result;
  const cache = caches.default;
  if (!request.headers.has('Authorization')) {
    const hit = await cache.match(key);
    if (hit) return hit;
    await limit(env.READ_LIMIT, ip);
    const result = await database(env,rpc,{...params,p_auth:null});
    const response = json(decorate(result),200,'public, max-age=20');
    ctx.waitUntil(cache.put(key,response.clone()).catch(()=>{}));
    return response;
  }
  await limit(env.READ_LIMIT, ip);
  const player = await identify(request,env);
  return json(decorate(await database(env,rpc,{...params,p_auth:player})));
}

async function dailyStatus(env, ctx, url, ip, current) {
  if (!current) throw new RequestError(503,'daily_unavailable');
  const key = new URL('/daily-count/'+SEASON+'/'+current.date,url);
  const hit = await caches.default.match(key);
  let participants;
  if (hit) participants = await hit.json();
  else {
    await limit(env.READ_LIMIT,ip);
    try {
      participants = await database(env,'rpc/ranking_daily_participants',{p_season:SEASON,p_day:current.date});
      ctx.waitUntil(caches.default.put(key,json(participants,200,'public, max-age=20')).catch(()=>{}));
    } catch { participants = null; }
  }
  // Timestamp the response after the DB round trip while retaining the matching day.
  const latest = challengeAt(Date.now());
  if (latest && latest.date !== current.date) return json({...latest,participants:null});
  return json({...current,serverNow:latest?.serverNow ?? current.serverNow,participants});
}

export async function route(request, env, ctx, url, current, season=SEASON) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (env.RANKING_TEST_AUTH) {
    await limit(env.READ_LIMIT,ip);
    if (await identify(request,env)!==env.RANKING_TEST_AUTH) {
      throw new RequestError(403,'ranking_test_only');
    }
  }
  if (url.pathname==='/v1/notice' && request.method==='GET' && env.OPERATOR_ENABLED==='true') {
    await limit(env.READ_LIMIT,ip);
    const key=new Request(new URL('/v1/notice',url));
    const cached=await caches.default.match(key);
    if (cached) return cached;
    const notice=await database(env,'rpc/operator_notice',{});
    const response=json(notice,200,'public, max-age=60');
    ctx.waitUntil(caches.default.put(key,response.clone()));
    return response;
  }
  if (url.pathname === '/v1/daily' && request.method === 'GET') return dailyStatus(env,ctx,url,ip,current);
  if (['/v1/rankings','/v1/daily/rankings'].includes(url.pathname) && request.method === 'GET') {
    return getBoard(request,env,ctx,url,ip,current,season);
  }
  if (['/v1/profile','/v1/replays'].includes(url.pathname) && request.method==='GET') {
    await limit(env.READ_LIMIT,ip);
    const player=url.searchParams.get('playerId');
    if (player!==null && !UUID.test(player)) throw new RequestError(400,'invalid_player');
    if (url.pathname==='/v1/replays') {
      if (!player) throw new RequestError(400,'invalid_player');
      const letter=url.searchParams.get('letter'), mode=url.searchParams.get('mode');
      const record=await database(env,'rpc/competitor_replay',{...division(letter,mode),p_player:player});
      if (!record) throw new RequestError(404,'not_found');
      return json({...record,letter,mode,gameVersion:'0.0.46',rulesVersion:RULES,terrainVersion:TERRAIN,
        timingVersion:TIMING,physicsVersion:'moji-physics-341-v1',tickRate:240,clearTime:record.clearTick/240});
    }
    const account=player?null:await identify(request,env);
    const profile=await database(env,'rpc/competitor_profile',{p_season:SEASON,p_player:player,p_auth:account});
    if (!profile) throw new RequestError(404,'not_found');
    return json(profile);
  }
  if (!['/v1/players','/v1/runs','/v1/recovery/issue','/v1/recovery/restore','/v1/profile','/v1/rivals'].includes(url.pathname) ||
      request.method !== 'POST') {
    return json({error:'not_found'},404);
  }
  await limit(env.WRITE_IP_LIMIT, ip);
  const body = await readBody(request);
  if (['/v1/profile','/v1/rivals'].includes(url.pathname)) {
    const account=await identify(request,env);
    await limit(env.WRITE_PLAYER_LIMIT,account);
    if (env.OPERATOR_ENABLED==='true' && await database(env,'rpc/operator_gate',{p_auth:account})==='restricted') {
      throw new RequestError(403,'restricted');
    }
    if (url.pathname==='/v1/rivals') {
      if (typeof body.playerId!=='string' || !UUID.test(body.playerId) || typeof body.add!=='boolean') {
        throw new RequestError(400,'invalid_rival');
      }
      if (!await database(env,'rpc/competitor_rival',{p_auth:account,p_rival:body.playerId,p_add:body.add})) {
        throw new RequestError(409,'invalid_rival');
      }
      return json({ok:true});
    }
    const name=body.name===undefined?null:playerName(body.name);
    if (body.name!==undefined && !name) throw new RequestError(400,'invalid_name');
    const favorites=body.favorites;
    if (favorites!==undefined && (!Array.isArray(favorites) || favorites.length>240 ||
        favorites.some(letter=>typeof letter!=='string' || !SUPPORTED.test(letter)))) throw new RequestError(400,'invalid_favorites');
    const title=body.title==null?null:division(body.title.letter,body.title.mode);
    const status=await database(env,'rpc/competitor_settings',{p_auth:account,p_name:name,
      p_favorites:favorites?[...new Set(favorites.map(letter=>letter.codePointAt(0)))]:null,
      p_equip:body.title!==undefined,p_codepoint:title?.p_codepoint??null,p_mode:title?.p_mode??null});
    if (status!=='ok') throw new RequestError(status==='rename_limited'?429:409,status);
    return json({ok:true});
  }
  if (url.pathname.startsWith('/v1/recovery/')) {
    await limit(env.RECOVERY_LIMIT,'ip:'+ip);
    const account = await identify(request,env);
    await limit(env.RECOVERY_LIMIT,'auth:'+account);
    if (url.pathname === '/v1/recovery/issue') {
      const recoveryCode = hex(crypto.getRandomValues(new Uint8Array(32)));
      const playerId = await database(env,'rpc/ranking_issue_recovery',
        {p_auth:account,p_hash:await recoveryHash(recoveryCode)});
      if (!playerId) throw new RequestError(409,'registration_required');
      return json({playerId,recoveryCode});
    }
    const {playerId,recoveryCode} = body;
    if (typeof playerId !== 'string' || playerId.length !== 36 || !UUID.test(playerId) ||
        typeof recoveryCode !== 'string' || recoveryCode.length !== 64 || !RECOVERY_CODE.test(recoveryCode)) {
      throw new RequestError(400,'invalid_recovery');
    }
    const restored = await database(env,'rpc/ranking_restore',
      {p_auth:account,p_player:playerId,p_hash:await recoveryHash(recoveryCode)});
    if (!restored) throw new RequestError(403,'invalid_recovery');
    return json({playerId});
  }
  if (url.pathname === '/v1/players') {
    const name = playerName(body.name);
    if (!name) {
      throw new RequestError(400, 'invalid_name');
    }
    const player = await identify(request,env);
    await limit(env.REGISTER_LIMIT,player);
    const playerId = await database(env,'rpc/ranking_register',{p_auth:player,p_name:name});
    return json({registered:true,playerId});
  }
  const board = validateRun(body);
  const player = await identify(request,env);
  await limit(env.WRITE_PLAYER_LIMIT,player);
  if (env.OPERATOR_ENABLED==='true') {
    const gate=await database(env,'rpc/operator_gate',{p_auth:player});
    if (gate!=='ok') throw new RequestError(gate==='restricted'?403:503,gate==='restricted'?'restricted':'ranking_paused');
  }
  const terrainPath = '/' + TERRAIN + '/' + board.p_codepoint.toString(16) + '.bin';
  const terrain = await env.TERRAIN_ASSETS.fetch(new Request(new URL(terrainPath, url)));
  if (!terrain.ok) throw new RequestError(503, 'terrain_unavailable');
  const packed=await terrain.arrayBuffer();
  const verifyStart=performance.now();
  const result = replay(packed, body.mode, body.inputs, body.clearTick);
  const matched=result && result.clearTick===body.clearTick && Math.abs(result.coverage-body.coverage)<=1e-9;
  if (env.OPERATOR_ENABLED==='true') console.info(JSON.stringify({event:'replay_verification',accepted:Boolean(matched),
    elapsedMs:Math.round(performance.now()-verifyStart)}));
  if (!matched) {
    throw new RequestError(422, 'replay_mismatch');
  }
  const daily = current && body.dailyDate === current.date && body.letter === current.letter;
  const saved = await database(env,daily?'rpc/ranking_submit_daily':'rpc/ranking_submit',{
    ...board,p_season:season,p_auth:player,p_tick:result.clearTick,p_coverage:result.coverage,
    p_inputs:body.inputs,p_submission:body.submissionId,...(daily?{p_day:current.date}:{})
  });
  if (!saved) throw new RequestError(409, 'registration_required');
  return json(saved);
}

export default {
  async scheduled(_event,env) {
    const results=await Promise.allSettled([
      env.OPERATOR_ENABLED==='true'?database(env,'rpc/operator_tick',{}):null,
      env.RANKING_PAUSED!=='true'&&!env.RANKING_TEST_AUTH?database(env,'rpc/competitor_award_due',{p_season:SEASON}):null
    ]);
    if (env.OPERATOR_ENABLED==='true') console.info(JSON.stringify({event:'scheduled',operator:results[0].status,titles:results[1].status}));
    if (results.some(result=>result.status==='rejected')) throw Error('scheduled_task_failed');
  },
  async fetch(request,env,ctx) {
    const start=performance.now();
    const url=new URL(request.url);
    const origin = request.headers.get('Origin');
    const isOperator=url.pathname==='/operator'||url.pathname.startsWith('/operator/');
    if (env.OPERATOR_ONLY==='true' && !isOperator) return json({error:'not_found'},404);
    if (origin && origin !== (isOperator?url.origin:env.GAME_ORIGIN)) return json({error:'invalid_origin'},403);
    let response;
    try {
      if (isOperator || url.pathname==='/v1/telemetry') {
        if (!isOperator && request.method==='OPTIONS') response=new Response(null,{status:204});
        else response=await operations(request,env,url,{db:(fn,args)=>database(env,'rpc/'+fn,args),
          read:readBody,rate:limit,html:operatorPage,season:SEASON})??json({error:'not_found'},404);
      } else if (request.method === 'OPTIONS') response = new Response(null,{status:204});
      else if (env.RANKING_PAUSED === 'true') response = json({error:'ranking_paused'},503);
      else response = await route(request,env,ctx,new URL(request.url),challengeAt(Date.now()));
    } catch (error) {
      response = error instanceof RequestError ? json({error:error.message},error.status)
        : json({error:'ranking_unavailable'},503);
    }
    if (env.OPERATOR_ENABLED==='true' && !isOperator && url.pathname.startsWith('/v1/')) {
      const routeName=['/v1/runs','/v1/rankings','/v1/daily','/v1/daily/rankings','/v1/profile','/v1/replays','/v1/telemetry','/v1/notice']
        .includes(url.pathname)?url.pathname:'other';
      console.info(JSON.stringify({event:'api',route:routeName,status:response.status,elapsedMs:Math.round(performance.now()-start)}));
    }
    const headers = new Headers(response.headers);
    headers.set('Vary','Origin');
    if (origin) {
      headers.set('Access-Control-Allow-Origin',origin);
      headers.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');
      headers.set('Access-Control-Allow-Headers','Authorization, Content-Type');
      headers.set('Access-Control-Max-Age','600');
    }
    return new Response(response.body,{status:response.status,headers});
  }
};
