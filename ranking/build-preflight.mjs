import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';

const here=new URL('./',import.meta.url);
const output=new URL('.wrangler/preflight-assets/preflight/',here);
await mkdir(new URL('ranking/',output),{recursive:true});
const publicSettings={
  'ranking-api':'https://mojibashiri-preflight.hpg6h78j55.workers.dev',
  'supabase-url':'https://ynbypizcjstkvbqscnui.supabase.co',
  'supabase-key':'sb_publishable_YyxcrHfQ3wuditUVgmga4w_rTt4sXfW'
};
let html=await readFile(new URL('../index.html',here),'utf8');
for (const [name,value] of Object.entries(publicSettings)) {
  const marker='<meta name="'+name+'" content="">';
  if (!html.includes(marker)) throw Error('Expected an empty setting for '+name);
  html=html.replace(marker,'<meta name="'+name+'" content="'+value+'">');
}
html=html.replace('<div class="logo">文字走り</div>','<div class="logo">文字走り</div><small>公開前の検証用</small>');
html=html.replace(/(<input name="playerName"[^>]*)(>)/,'$1 value="公開前検証047"$2');
await writeFile(new URL('index.html',output),html);
for (const filename of ['daily.mjs','ghost.mjs','sharing.mjs','replay-view.mjs','replay-analysis.mjs',
  'competitor.mjs','competitor-view.mjs','ranking/client.mjs','ranking/replay.mjs','terrain']) {
  await cp(new URL('../'+filename,here),new URL(filename,output),{recursive:true});
}

const operator=await readFile(new URL('wrangler.operator.toml',here),'utf8');
const ranking=await readFile(new URL('wrangler.toml',here),'utf8');
const limits=ranking.slice(ranking.indexOf('[[ratelimits]]'),ranking.indexOf('[triggers]'));
const until=new Date(Date.now()+24*60*60*1000).toISOString();
const config=operator.slice(0,operator.indexOf('[[ratelimits]]'))
  .replace('name = "mojibashiri-operator"','name = "mojibashiri-preflight"')
  .replace('main = "worker.mjs"','main = "../preflight-worker.mjs"')
  .replace('[vars]','[vars]\nPREFLIGHT_UNTIL = "'+until+'"\nSUPABASE_URL = "'+publicSettings['supabase-url']+
    '"\nSUPABASE_PUBLISHABLE_KEY = "'+publicSettings['supabase-key']+'"')
  .replace('cpu_ms = 100','cpu_ms = 500')
  +'[assets]\ndirectory = "./preflight-assets"\nbinding = "PREFLIGHT_ASSETS"\nrun_worker_first = true\nhtml_handling = "none"\n\n'
  +limits;
await writeFile(new URL('.wrangler/preflight.toml',here),config);
console.log('Preflight expires '+until);
