const KEY='mojibashiri-analytics-browser-v1';
const INTERVAL=45000;
const MAX_EVENTS=20;

function source() {
  const query=new URL(location.href).searchParams;
  if (query.has('char') && query.has('boost')) return 'challenge';
  if (!document.referrer) return 'direct';
  try {
    const host=new URL(document.referrer).hostname.replace(/^www\./,'');
    if (['x.com','t.co','twitter.com'].includes(host)) return 'x';
    if (host==='youtube.com'||host==='youtu.be'||host==='m.youtube.com') return 'youtube';
    if (host==='tiktok.com'||host.endsWith('.tiktok.com')) return 'tiktok';
    if (/^(?:google\.(?:com|co\.jp)|bing\.com|search\.yahoo\.co\.jp|duckduckgo\.com)$/.test(host)) return 'search';
    return host===location.hostname?'direct':'referral';
  } catch {return 'direct';}
}

export function startTelemetry(base,activity) {
  if (!base || !crypto.randomUUID || navigator.globalPrivacyControl===true || navigator.doNotTrack==='1') return ()=>{};
  let browser;
  try {
    browser=localStorage.getItem(KEY);
    if (!browser) {browser=crypto.randomUUID();localStorage.setItem(KEY,browser);}
  } catch {return ()=>{};}
  const via=source();
  const tab=crypto.randomUUID();
  const device=navigator.userAgentData?.mobile || /Android|iPhone|iPad/i.test(navigator.userAgent)?'mobile':'desktop';
  const queue=[];
  let sending=false,lastActive=performance.now();
  for (const event of ['pointerdown','keydown']) window.addEventListener(event,()=>{lastActive=performance.now();},{passive:true});
  const url=new URL('/v1/telemetry',base);
  async function send(leaving=false) {
    if (sending || (!leaving && document.hidden)) return;
    const idle=performance.now()-lastActive>180000;
    if (!queue.length && idle && !leaving) return;
    const state=document.hidden||leaving||idle?'hidden':activity();
    const events=queue.slice(0,MAX_EVENTS);
    sending=true;
    try {
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},
        body:JSON.stringify({browser,tab,state,source:via,device,events}),keepalive:true,credentials:'omit'});
      if (response.ok) queue.splice(0,events.length);
    } catch {} finally {sending=false;}
  }
  setTimeout(()=>void send(),2000);
  setInterval(()=>void send(),INTERVAL);
  window.addEventListener('pagehide',()=>void send(true));
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) void send(true);
    else {lastActive=performance.now();void send();}
  });
  window.addEventListener('error',()=>event('error'));
  function event(kind,fields={}) {
    if (queue.length>=MAX_EVENTS*2) return;
    queue.push({id:crypto.randomUUID(),kind,...fields});
  }
  return event;
}
