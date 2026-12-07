import {playerName,collectionLetter} from '../competitor.mjs';
import {letters} from '../daily.mjs';
import {quotaSnapshot,quotaUsage} from './quota.mjs';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const states=new Set(['lobby','ready','running','result','ranking','replay','profile','hidden']);
const kinds=new Set(['select','start','clear','retry','replay','compare','share','favorite','random','error']);
const presets=new Set(['today','yesterday','week','month','all','range','live']);
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
const decode=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),ch=>ch.charCodeAt(0));
const parse=value=>JSON.parse(new TextDecoder().decode(decode(value)));
let keys;

export async function operatorIdentity(token,env,load=fetch) {
  if (!token || token.length>6000 || !env.OPERATOR_AUD || !env.OPERATOR_SUBJECTS ||
      !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.OPERATOR_ISSUER||'')) return null;
  try {
    const parts=token.split('.');
    if (parts.length!==3) return null;
    const header=parse(parts[0]), claims=parse(parts[1]), now=Math.floor(Date.now()/1000);
    if (header.alg!=='RS256' || !header.kid || claims.iss!==env.OPERATOR_ISSUER ||
        !Array.isArray(claims.aud) || !claims.aud.includes(env.OPERATOR_AUD) ||
        !Number.isInteger(claims.exp) || claims.exp<=now || (claims.nbf!==undefined && claims.nbf>now) ||
        !uuid.test(claims.sub||'') || !env.OPERATOR_SUBJECTS.split(',').map(s=>s.trim()).includes(claims.sub)) return null;
    if (keys?.issuer!==claims.iss || keys.expires<=now) {
      const response=await load(claims.iss+'/cdn-cgi/access/certs',{signal:AbortSignal.timeout(3000)});
      if (!response.ok) return null;
      keys={issuer:claims.iss,expires:now+300,data:(await response.json()).keys};
    }
    const jwk=keys.data?.find(key=>key.kid===header.kid && key.kty==='RSA');
    if (!jwk) return null;
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1]))
      ? claims.sub:null;
  } catch {return null;}
}

export function cleanTelemetry(body) {
  if (!body || !uuid.test(body.browser||'') || !uuid.test(body.tab||'') || !states.has(body.state) ||
      !Array.isArray(body.events) || body.events.length>20) return null;
  const events=[];
  for (const e of body.events) {
    if (!e || !uuid.test(e.id||'') || !kinds.has(e.kind)) return null;
    const letter=typeof e.letter==='string' && collectionLetter(e.letter)===e.letter?e.letter:null;
    const mode=['normal','boost'].includes(e.mode)?e.mode:null;
    if (['start','clear','replay'].includes(e.kind) && (!letter || !mode)) return null;
    events.push({id:e.id,kind:e.kind,cp:letter?.codePointAt(0)??null,mode,
      tick:Number.isInteger(e.tick)&&e.tick>=1&&e.tick<=8640000?e.tick:null,
      coverage:Number.isFinite(e.coverage)&&e.coverage>=.7&&e.coverage<=1.0000001?e.coverage:null,
      ghost:['best','previous','world','player','daily'].includes(e.ghost)?e.ghost:null,
      turn:['tap','swipe','button'].includes(e.turn)?e.turn:null,pb:e.pb===true,daily:e.daily===true});
  }
  const source=['x','youtube','tiktok','search','referral','challenge','direct'].includes(body.source)?body.source:'direct';
  const device=['mobile','desktop','other'].includes(body.device)?body.device:'other';
  return {browser:body.browser,tab:body.tab,state:body.state,events,source,device};
}

export async function operations(request,env,url,{db,read,rate,html,season}) {
  if (url.pathname==='/v1/telemetry' && request.method==='POST') {
    if (env.TELEMETRY_ENABLED!=='true' || request.headers.get('Origin')!==env.GAME_ORIGIN) return json({error:'unavailable'},404);
    await rate(env.TELEMETRY_LIMIT,request.headers.get('CF-Connecting-IP')||'unknown');
    const payload=cleanTelemetry(await read(request,16384,'text/plain'));
    if (!payload || env.TELEMETRY_PEPPER?.length<32 || !env.TELEMETRY_PEPPER) return json({error:'invalid_telemetry'},400);
    const enc=new TextEncoder();
    const key=await crypto.subtle.importKey('raw',enc.encode(env.TELEMETRY_PEPPER),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const hash=await crypto.subtle.sign('HMAC',key,enc.encode(payload.browser.toLowerCase()));
    await db('operator_ingest',{p_browser:Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join(''),
      p_tab:payload.tab,p_state:payload.state,p_source:payload.source,p_device:payload.device,p_events:payload.events});
    return new Response(null,{status:204,headers:{'Cache-Control':'no-store'}});
  }
  if (!(url.pathname==='/operator' || url.pathname.startsWith('/operator/'))) return null;
  const actor=await operatorIdentity(request.headers.get('Cf-Access-Jwt-Assertion'),env);
  if (!actor) return json({error:'forbidden'},403);
  if (request.method==='GET' && url.pathname==='/operator') return new Response(html,{headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Frame-Options':'DENY',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  }});
  if (request.method==='GET' && url.pathname==='/operator/data') {
    await rate(env.OPERATOR_LIMIT,actor);
    const preset=url.searchParams.get('period')||'today';
    const start=url.searchParams.get('from'), end=url.searchParams.get('to');
    const iso=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
    const letter=url.searchParams.get('letter')||'', mode=url.searchParams.get('mode')||'all';
    if (!presets.has(preset) || !['all','normal','boost'].includes(mode) || (letter && collectionLetter(letter)!==letter) ||
        (preset==='range' && (!iso(start)||!iso(end)||end<start||Date.parse(end)-Date.parse(start)>366*864e5))) return json({error:'invalid_filter'},400);
    const report=await db('operator_report',{p_season:season,p_period:preset,p_from:preset==='range'?start:null,
      p_to:preset==='range'?end:null,p_codepoint:letter?letter.codePointAt(0):null,p_mode:mode});
    report.usage=quotaUsage(report.controls.usage_snapshot,report.dbBytes);
    const rows=new Map(report.glyphs.map(row=>[row.cp,row]));
    report.glyphs=(letter?[letter]:letters).map(letter=>{
      const cp=letter.codePointAt(0);
      return {cp,players:0,starts:0,finishers:0,clears:0,pbs:0,ghosts:0,replays:0,world_updates:0,titles:0,
        day_players:0,prior_day:0,week_players:0,prior_week:0,...rows.get(cp)};
    });
    return json(report);
  }
  if (request.method==='GET' && url.pathname==='/operator/players') {
    await rate(env.OPERATOR_LIMIT,actor);
    const query=url.searchParams.get('q')?.trim()||'';
    if (!uuid.test(query) && !playerName(query)) return json({error:'invalid_search'},400);
    return json(await db('operator_find',{p_season:season,p_query:query}));
  }
  if (request.method==='POST' && url.pathname==='/operator/action') {
    if (request.headers.get('Origin')!==url.origin) return json({error:'invalid_origin'},403);
    await rate(env.OPERATOR_LIMIT,actor);
    const body=await read(request);
    const {action,target,value}=body;
    const reason=typeof body.reason==='string'?body.reason.trim():'';
    const snapshot=action==='usage'?quotaSnapshot(value):null;
    if (reason.length<3 || reason.length>250 || /[\p{Cc}\p{Cf}]/u.test(reason) ||
        !['invalidate','rename','restrict','pause','notice','usage'].includes(action) || (action==='usage'&&!snapshot) ||
        (['invalidate','rename','restrict'].includes(action) && (typeof target!=='string'||!uuid.test(target))) ||
        (action==='rename'&&!playerName(value)) || (['restrict','pause'].includes(action)&&typeof value!=='boolean') ||
        (action==='notice'&&(typeof value!=='string'||value.length>250||/[\p{Cc}\p{Cf}]/u.test(value)))) return json({error:'invalid_action'},400);
    return json(await db('operator_action',{p_actor:actor,p_kind:action,p_target:target||null,
      p_reason:reason,p_value:action==='rename'?playerName(value):snapshot??value??null}));
  }
  return json({error:'not_found'},404);
}
