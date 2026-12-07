// Physics extracted from index.html. Verify replay parity before changing either copy.
export function replay(buffer, selectedMode, inputs, maxTick) {
const V=(x,y)=>({x,y}),add=(a,b)=>V(a.x+b.x,a.y+b.y),sub=(a,b)=>V(a.x-b.x,a.y-b.y),mul=(a,k)=>V(a.x*k,a.y*k),dot=(a,b)=>a.x*b.x+a.y*b.y,L=a=>Math.hypot(a.x,a.y),unit=a=>mul(a,1/(L(a)||1)),clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const R=12,G=950,SPEED=341,RANGE=155,N=1000;let page='home',letter='',mode='boost',loops=[],total=0,mask,glyph,startI,goalI,start,goal;let s,i,p,v,n,dir,ground,jumps,twirls,time,run=false,ready=false,prev,launch,cam,boost,spinAt,jumpAt,notice,noticeUntil,roll=0,twist=0,stride=0,best=Infinity;
let runTick = 0, result = null;
function decodeTerrain(buffer) {
  const data = new DataView(buffer);
  let offset = 0;
  const uint = () => { const value = data.getUint32(offset,true); offset += 4; return value; };
  const double = () => { const value = data.getFloat64(offset,true); offset += 8; return value; };
  if (uint() !== 0x31544a4d) throw Error('Terrain format');
  const rowRunCount = uint(), loopCount = uint();
  const startI = uint(), goalI = uint(), start = double(), goal = double(), total = double();
  const loops = [];
  for (let j=0; j<loopCount; j++) {
    const c = V(double(),double()), length = double();
    const visited = new Uint8Array(uint());
    const edgeCount = uint(), edges = [];
    for (let k=0; k<edgeCount; k++) {
      const a = V(double(),double()), t = V(double(),double()), n = V(double(),double());
      edges.push({a,t,n,s:double(),l:double()});
    }
    loops.push({c,length,edges,visited});
  }
  const mask = new Uint8Array(N*N);
  for (let k=0; k<rowRunCount; k++) {
    const packed = uint();
    const y = packed >>> 20, first = (packed >>> 10) & 1023, end = packed & 1023;
    mask.fill(1,y*N+first,y*N+end);
  }
  if (offset !== buffer.byteLength || !loops[startI] || !loops[goalI]) throw Error('Incomplete terrain');
  return {mask,loops,total,startI,goalI,start,goal};
}
function wrap(s,i){let l=loops[i].length;return(s%l+l)%l}function diff(a,b,i){let l=loops[i].length,d=b-a;return Math.abs(d)>l/2?d-Math.sign(d)*l:d}function surf(s,i){s=wrap(s,i);let es=loops[i].edges,a=0,b=es.length-1;while(a<b){let m=(a+b)>>1;if(es[m].s+es[m].l<=s)a=m+1;else b=m}let e=es[a];return{p:add(e.a,mul(e.t,s-e.s)),t:e.t,n:e.n,s,i}}function near(p){let best=null,bd=Infinity;loops.forEach((o,i)=>{for(let e of o.edges){let u=clamp(dot(sub(p,e.a),e.t),0,e.l),q=add(e.a,mul(e.t,u)),d=dot(sub(p,q),sub(p,q));if(d<bd){bd=d;best={p:q,t:e.t,n:e.n,s:wrap(e.s+u,i),i}}}});best.d=Math.sqrt(bd);return best}function idx(s,i){let o=loops[i];return Math.min(o.visited.length-1,Math.floor(wrap(s,i)/o.length*o.visited.length))}function mark(a,b,i){let d=diff(a,b,i),k=Math.max(1,Math.ceil(Math.abs(d)/2));for(let j=0;j<=k;j++)loops[i].visited[idx(a+d*j/k,i)]=1}function ratio(){return loops.reduce((sum,o)=>sum+o.visited.reduce((a,b)=>a+b,0)/o.visited.length*o.length,0)/total}
function reset(){i=startI;s=start;let a=surf(s,i);p=add(a.p,mul(a.n,R));n=a.n;v=V(0,0);dir=1;ground=true;jumps=twirls=0;time=runTick=0;run=ready=false;prev=launch=null;cam={...p};boost=[0,0,0];spinAt=jumpAt=-100;notice='';noticeUntil=0;roll=twist=stride=0;loops.forEach(o=>o.visited.fill(0));}
function mult(){return mode==='normal'?1:boost.reduce((m,t,j)=>m*(t>time?[1.5,1.2,1.2][j]:1),1)}function activate(j,d){if(mode==='boost')boost[j]=time+d}function auto(s,i,d){let scores=[-1,1].map(k=>{let q=0;for(let a=16;a<=96;a+=4)q+=1-loops[i].visited[idx(s+k*a,i)];return q});return scores[0]>scores[1]?-1:scores[1]>scores[0]?1:d}function takeoff(){launch={s,i,distance:0};ground=false;jumps=1;twirls=0;prev=near(p)}
function action(k){if(!run)return;let t=ground?surf(s,i).t:V(-n.y,n.x);if(k==='turn'){dir*=-1;if(!ground)v=add(v,mul(t,-2*dot(v,t)));return}if(k==='jump'){if(ground){let a=surf(s-20,i),b=surf(s+20,i);if(dot(a.t,b.t)<.9)activate(0,1.8);v=add(mul(t,dir*SPEED*mult()),mul(n,440));takeoff()}else if(jumps<2){let up=unit(sub(p,loops[i].c));v=add(v,mul(up,220-dot(v,up)));jumps++}else return;jumpAt=time;if(time-spinAt<=.5){activate(1,1.2);if(mode==='boost')v=add(v,mul(t,dir*SPEED*.2));spinAt=-100}}if(k==='spin'&&ground){let old=s;s=wrap(s-dir*20,i);mark(old,s,i);let a=surf(s,i);n=a.n;p=add(a.p,mul(n,R));v=add(mul(a.t,dir*SPEED*mult()*1.85),mul(n,310));takeoff();spinAt=time;jumpAt=-100;roll=.35}if(k==='twirl'&&!ground&&twirls<2){twirls++;twist=.25;let up=unit(sub(p,loops[i].c));if(time-jumpAt<=.3){let q=dot(v,up);v=add(v,mul(up,Math.min(q,-80)-q));activate(2,1.2);if(mode==='boost')v=add(v,mul(t,dir*SPEED*.2));jumpAt=-100;notice='MINI JUMP';noticeUntil=time+1}else{v=add(v,mul(t,dir*115));let q=dot(v,up);if(q<100)v=add(v,mul(up,100-q))}}}
function step(dt){if(!run)return;time+=dt;roll=Math.max(0,roll-dt);twist=Math.max(0,twist-dt);if(ground){let old=s,ds=dir*SPEED*mult()*dt;s=wrap(s+ds,i);stride+=Math.abs(ds);let a=surf(s,i);p=add(a.p,mul(a.n,R));n=a.n;mark(old,s,i)}else{let other=i,dist=L(sub(p,loops[i].c));for(let j=0;j<loops.length;j++){let d=L(sub(p,loops[j].c));if(d<dist){dist=d;other=j}}if(other!==i&&dist+8<L(sub(p,loops[i].c)))i=other;v=add(v,mul(unit(sub(loops[i].c,p)),G*dt));let q=add(p,mul(v,dt)),hit=near(q);launch.distance+=L(sub(q,p));if(hit.d<=RANGE){if(prev&&prev.i===hit.i&&prev.d<=RANGE&&Math.abs(diff(prev.s,hit.s,hit.i))<=Math.max(10,L(v)*dt*4))mark(prev.s,hit.s,hit.i);else mark(hit.s,hit.s,hit.i)}prev=hit;let x=Math.floor(q.x),y=Math.floor(q.y),inside=x>=0&&x<N&&y>=0&&y<N&&mask[y*N+x];if((hit.d<=R&&dot(v,hit.n)<0)||inside){let crossed=launch.i!==hit.i,shortcut=crossed||Math.abs(diff(launch.s,hit.s,hit.i))>launch.distance*1.3+65;i=hit.i;s=hit.s;n=hit.n;p=add(hit.p,mul(n,R));ground=true;jumps=twirls=0;roll=twist=0;if(shortcut){dir=auto(s,i,dir);notice=crossed?'渡り成功':'SHORTCUT';noticeUntil=time+1.5}mark(s,s,i);prev=launch=null}else{p=q;n=unit(sub(p,loops[i].c))}}const coverage = ratio();
  if (!ready && coverage >= .7) {
    ready = true;
  }
  const target = surf(goal, goalI);
  const distance = sub(p, target.p);
  if (ready && Math.abs(dot(distance, target.t)) < 20 &&
      dot(distance, target.n) >= -R && dot(distance, target.n) <= RANGE) {
    finish(coverage);
  }
}


const STEP = 1 / 240;
function finish(coverage) {
  result = {clearTick:runTick, coverage};
  run = false;
}
const terrain = decodeTerrain(buffer);
({mask,loops,total,startI,goalI,start,goal} = terrain);
mode = selectedMode;
reset();
run = true;
let index = 0;
for (let tick = 1; run && tick <= maxTick; tick++) {
  runTick = tick;
  while (index < inputs.length && inputs[index][0] === tick) action(inputs[index++][1]);
  step(STEP);
}
return result;
}

export function createReplayCursor(terrain, selectedMode, inputs, maxTick, onCoverage, onBoost, onAction) {
const V=(x,y)=>({x,y}),add=(a,b)=>V(a.x+b.x,a.y+b.y),sub=(a,b)=>V(a.x-b.x,a.y-b.y),mul=(a,k)=>V(a.x*k,a.y*k),dot=(a,b)=>a.x*b.x+a.y*b.y,L=a=>Math.hypot(a.x,a.y),unit=a=>mul(a,1/(L(a)||1)),clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const R=12,G=950,SPEED=341,RANGE=155,N=1000;let page='home',letter='',mode='boost',loops=[],total=0,mask,glyph,startI,goalI,start,goal;let s,i,p,v,n,dir,ground,jumps,twirls,time,run=false,ready=false,prev,launch,cam,boost,spinAt,jumpAt,notice,noticeUntil,roll=0,twist=0,stride=0,best=Infinity;
let runTick = 0, result = null;
function wrap(s,i){let l=loops[i].length;return(s%l+l)%l}function diff(a,b,i){let l=loops[i].length,d=b-a;return Math.abs(d)>l/2?d-Math.sign(d)*l:d}function surf(s,i){s=wrap(s,i);let es=loops[i].edges,a=0,b=es.length-1;while(a<b){let m=(a+b)>>1;if(es[m].s+es[m].l<=s)a=m+1;else b=m}let e=es[a];return{p:add(e.a,mul(e.t,s-e.s)),t:e.t,n:e.n,s,i}}function near(p){let best=null,bd=Infinity;loops.forEach((o,i)=>{for(let e of o.edges){let u=clamp(dot(sub(p,e.a),e.t),0,e.l),q=add(e.a,mul(e.t,u)),d=dot(sub(p,q),sub(p,q));if(d<bd){bd=d;best={p:q,t:e.t,n:e.n,s:wrap(e.s+u,i),i}}}});best.d=Math.sqrt(bd);return best}function idx(s,i){let o=loops[i];return Math.min(o.visited.length-1,Math.floor(wrap(s,i)/o.length*o.visited.length))}function mark(a,b,i){let d=diff(a,b,i),k=Math.max(1,Math.ceil(Math.abs(d)/2));for(let j=0;j<=k;j++)loops[i].visited[idx(a+d*j/k,i)]=1}function ratio(){return loops.reduce((sum,o)=>sum+o.visited.reduce((a,b)=>a+b,0)/o.visited.length*o.length,0)/total}
function reset(){i=startI;s=start;let a=surf(s,i);p=add(a.p,mul(a.n,R));n=a.n;v=V(0,0);dir=1;ground=true;jumps=twirls=0;time=runTick=0;run=ready=false;prev=launch=null;cam={...p};boost=[0,0,0];spinAt=jumpAt=-100;notice='';noticeUntil=0;roll=twist=stride=0;loops.forEach(o=>o.visited.fill(0));}
function mult(){return mode==='normal'?1:boost.reduce((m,t,j)=>m*(t>time?[1.5,1.2,1.2][j]:1),1)}function activate(j,d){if(mode==='boost'){boost[j]=time+d;if(onBoost)onBoost(j,runTick,p,d,mult())}}function auto(s,i,d){let scores=[-1,1].map(k=>{let q=0;for(let a=16;a<=96;a+=4)q+=1-loops[i].visited[idx(s+k*a,i)];return q});return scores[0]>scores[1]?-1:scores[1]>scores[0]?1:d}function takeoff(){launch={s,i,distance:0};ground=false;jumps=1;twirls=0;prev=near(p)}
function action(k){if(!run)return;let t=ground?surf(s,i).t:V(-n.y,n.x);if(k==='turn'){onAction?.(k);dir*=-1;if(!ground)v=add(v,mul(t,-2*dot(v,t)));return}if(k==='jump'){if(ground){let a=surf(s-20,i),b=surf(s+20,i);if(dot(a.t,b.t)<.9)activate(0,1.8);v=add(mul(t,dir*SPEED*mult()),mul(n,440));takeoff()}else if(jumps<2){let up=unit(sub(p,loops[i].c));v=add(v,mul(up,220-dot(v,up)));jumps++}else return;onAction?.(k);jumpAt=time;if(time-spinAt<=.5){activate(1,1.2);if(mode==='boost')v=add(v,mul(t,dir*SPEED*.2));spinAt=-100}}if(k==='spin'&&ground){onAction?.(k);let old=s;s=wrap(s-dir*20,i);mark(old,s,i);let a=surf(s,i);n=a.n;p=add(a.p,mul(n,R));v=add(mul(a.t,dir*SPEED*mult()*1.85),mul(n,310));takeoff();spinAt=time;jumpAt=-100;roll=.35}if(k==='twirl'&&!ground&&twirls<2){onAction?.(k);twirls++;twist=.25;let up=unit(sub(p,loops[i].c));if(time-jumpAt<=.3){let q=dot(v,up);v=add(v,mul(up,Math.min(q,-80)-q));activate(2,1.2);if(mode==='boost')v=add(v,mul(t,dir*SPEED*.2));jumpAt=-100;notice='MINI JUMP';noticeUntil=time+1}else{v=add(v,mul(t,dir*115));let q=dot(v,up);if(q<100)v=add(v,mul(up,100-q))}}}
function step(dt){if(!run)return;time+=dt;roll=Math.max(0,roll-dt);twist=Math.max(0,twist-dt);if(ground){let old=s,ds=dir*SPEED*mult()*dt;s=wrap(s+ds,i);stride+=Math.abs(ds);let a=surf(s,i);p=add(a.p,mul(a.n,R));n=a.n;mark(old,s,i)}else{let other=i,dist=L(sub(p,loops[i].c));for(let j=0;j<loops.length;j++){let d=L(sub(p,loops[j].c));if(d<dist){dist=d;other=j}}if(other!==i&&dist+8<L(sub(p,loops[i].c)))i=other;v=add(v,mul(unit(sub(loops[i].c,p)),G*dt));let q=add(p,mul(v,dt)),hit=near(q);launch.distance+=L(sub(q,p));if(hit.d<=RANGE){if(prev&&prev.i===hit.i&&prev.d<=RANGE&&Math.abs(diff(prev.s,hit.s,hit.i))<=Math.max(10,L(v)*dt*4))mark(prev.s,hit.s,hit.i);else mark(hit.s,hit.s,hit.i)}prev=hit;let x=Math.floor(q.x),y=Math.floor(q.y),inside=x>=0&&x<N&&y>=0&&y<N&&mask[y*N+x];if((hit.d<=R&&dot(v,hit.n)<0)||inside){let crossed=launch.i!==hit.i,shortcut=crossed||Math.abs(diff(launch.s,hit.s,hit.i))>launch.distance*1.3+65;i=hit.i;s=hit.s;n=hit.n;p=add(hit.p,mul(n,R));ground=true;jumps=twirls=0;roll=twist=0;if(shortcut){dir=auto(s,i,dir);notice=crossed?'渡り成功':'SHORTCUT';noticeUntil=time+1.5}mark(s,s,i);prev=launch=null}else{p=q;n=unit(sub(p,loops[i].c))}}const coverage = ratio();
  onCoverage?.(coverage,runTick);
  if (!ready && coverage >= .7) {
    ready = true;
  }
  const target = surf(goal, goalI);
  const distance = sub(p, target.p);
  if (ready && Math.abs(dot(distance, target.t)) < 20 &&
      dot(distance, target.n) >= -R && dot(distance, target.n) <= RANGE) {
    finish(coverage);
  }
}


const STEP = 1/240;
function finish(coverage) {
  result = {clearTick:runTick,coverage};
  onCoverage?.(coverage,runTick,true);
  run = false;
}
({mask,total,startI,goalI,start,goal} = terrain);
loops = terrain.loops.map(loop=>({...loop,visited:new Uint8Array(loop.visited.length)}));
mode = selectedMode;
reset();
run = true;
let index = 0;
return {
  get tick() { return runTick; },
  get done() { return !run || runTick>=maxTick; },
  get result() { return result; },
  visits() { return loops.map(loop=>loop.visited); },
  analysis() { return {coverage:ratio(),remaining:boost.map(end=>Math.max(0,end-time))}; },
  checkpoint() {
    return {state:structuredClone({runTick,index,result,s,i,p,v,n,dir,ground,jumps,twirls,time,run,ready,
      prev,launch,boost,spinAt,jumpAt,notice,noticeUntil,roll,twist,stride}),
      visited:loops.map(loop=>loop.visited.slice())};
  },
  restore(checkpoint) {
    ({runTick,index,result,s,i,p,v,n,dir,ground,jumps,twirls,time,run,ready,
      prev,launch,boost,spinAt,jumpAt,notice,noticeUntil,roll,twist,stride}=structuredClone(checkpoint.state));
    loops.forEach((loop,k)=>loop.visited.set(checkpoint.visited[k]));
  },
  advance(target) {
    const end = Math.min(target,maxTick);
    while (run && runTick<end) {
      runTick++;
      while (index<inputs.length && inputs[index][0]===runTick) action(inputs[index++][1]);
      step(STEP);
    }
  },
  sample() { return {p,n,dir,ground,roll,twist,stride,loop:i,m:mult()}; }
};
}

export function noteMilestones(ticks,coverage,tick) {
  if (ticks[6]) return;
  for (let i=0;i<7;i++) if (!ticks[i] && coverage>=(i+1)/10) ticks[i]=tick;
}
