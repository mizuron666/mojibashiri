import {route} from './worker.mjs';
import {operatorIdentity} from './operator.mjs';

export const preflightSeason='preflight-0.0.47:noto-jp-bold-v1:fixed-240-v1:speed110-v2';
const allowed=new Map([['/v1/players','POST'],['/v1/runs','POST'],['/v1/rankings','GET']]);
const json=(error,status)=>Response.json({error},{status,headers:{'Cache-Control':'no-store'}});

export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    const asset=url.pathname.startsWith('/preflight/');
    const api=allowed.get(url.pathname)===request.method;
    if (!asset && !api) return json('not_found',404);
    const until=Date.parse(env.PREFLIGHT_UNTIL);
    if (!Number.isFinite(until) || Date.now()>=until) return json('preflight_closed',404);
    const actor=await operatorIdentity(request.headers.get('Cf-Access-Jwt-Assertion'),env);
    if (!actor || (request.headers.has('Origin') && request.headers.get('Origin')!==url.origin)) {
      return json('forbidden',403);
    }
    if (asset) {
      if (request.method!=='GET') return json('method_not_allowed',405);
      const response=await env.PREFLIGHT_ASSETS.fetch(new Request(url));
      const headers=new Headers(response.headers);
      headers.set('Cache-Control','private, no-store');
      return new Response(response.body,{status:response.status,headers});
    }
    try {
      const scoped={...env,TERRAIN_ASSETS:{fetch:terrain=>{
        const path=new URL(terrain.url);
        path.pathname='/preflight/terrain'+path.pathname;
        return env.PREFLIGHT_ASSETS.fetch(new Request(path));
      }}};
      // Daily submissions and title cron are deliberately absent in this deployment.
      const response=await route(request,scoped,ctx,url,null,preflightSeason);
      const headers=new Headers(response.headers);
      headers.set('Cache-Control','private, no-store');
      return new Response(response.body,{status:response.status,headers});
    } catch(error) {return json(error.status?error.message:'ranking_unavailable',error.status||503);}
  }
};
