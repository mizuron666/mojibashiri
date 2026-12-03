// Original contour tracer, run only by the offline asset generator.
const V=(x,y)=>({x,y}),add=(a,b)=>V(a.x+b.x,a.y+b.y),sub=(a,b)=>V(a.x-b.x,a.y-b.y),mul=(a,k)=>V(a.x*k,a.y*k),dot=(a,b)=>a.x*b.x+a.y*b.y,L=a=>Math.hypot(a.x,a.y),unit=a=>mul(a,1/(L(a)||1)),clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const N=1000;
let glyph,mask,loops,total,startI,goalI,start,goal;
function generate(ch){glyph=document.createElement('canvas');glyph.width=glyph.height=N;let gg=glyph.getContext('2d',{willReadFrequently:true});gg.font='bold 900px CanonicalNoto';gg.textAlign='center';gg.textBaseline='middle';gg.fillStyle='#dce6ed';gg.fillText(ch,500,500,920);let rgba=gg.getImageData(0,0,N,N).data;mask=new Uint8Array(N*N);let out=new Uint8Array(N*N),queue=new Int32Array(N*N);for(let k=0;k<mask.length;k++)mask[k]=rgba[k*4+3]>100?1:0;let head=0,tail=0;function push(x,y){if(x<0||x>=N||y<0||y>=N)return;let k=y*N+x;if(mask[k]||out[k])return;out[k]=1;queue[tail++]=k}push(0,0);while(head<tail){let k=queue[head++],x=k%N,y=k/N|0;push(x-1,y);push(x+1,y);push(x,y-1);push(x,y+1)}let raw=[],map=new Map();function outside(x,y){return x<0||x>=N||y<0||y>=N||out[y*N+x]}function edge(x,y,a,b){let k=raw.length;raw.push([x,y,a,b]);let key=x+','+y;if(!map.has(key))map.set(key,[]);map.get(key).push(k)}for(let y=0;y<N;y++)for(let x=0;x<N;x++)if(mask[y*N+x]){if(outside(x,y-1))edge(x,y,x+1,y);if(outside(x+1,y))edge(x+1,y,x+1,y+1);if(outside(x,y+1))edge(x+1,y+1,x,y+1);if(outside(x-1,y))edge(x,y+1,x,y)}let used=new Uint8Array(raw.length),paths=[];for(let k=0;k<raw.length;k++)if(!used[k]){let a=[],j=k;while(j!==undefined&&!used[j]){used[j]=1;let e=raw[j];a.push(V(e[0],e[1]));j=(map.get(e[2]+','+e[3])||[]).find(k=>!used[k])}if(a.length>60)paths.push(a)}paths.sort((a,b)=>b.length-a.length);if(!paths.length)throw Error('empty');loops=paths.map(a=>{let c=V(a.reduce((s,p)=>s+p.x,0)/a.length,a.reduce((s,p)=>s+p.y,0)/a.length),p=a.filter((_,i)=>i%7===0);p=p.map((v,i)=>mul(add(add(p[(i+p.length-1)%p.length],mul(v,2)),p[(i+1)%p.length]),.25));let edges=[],length=0;for(let i=0;i<p.length;i++){let a=p[i],b=p[(i+1)%p.length],l=L(sub(b,a));if(l<.01)continue;let t=unit(sub(b,a));edges.push({a,t,n:V(t.y,-t.x),s:length,l});length+=l}return{c,edges,length,visited:new Uint8Array(Math.ceil(length/4))}});total=loops.reduce((a,b)=>a+b.length,0);startI=0;goalI=loops.reduce((a,b,j)=>loops[a].c.y<b.c.y?a:j,0);start=loops[startI].edges.reduce((a,b)=>a.a.y>b.a.y?a:b).s;goal=loops[goalI].edges.reduce((a,b)=>a.a.y<b.a.y?a:b).s}

function buildTerrain(codepoint) {
  generate(String.fromCodePoint(codepoint));
  const runs = [];
  for (let y=0; y<N; y++) {
    let x=0;
    while (x<N) {
      if (!mask[y*N+x]) { x++; continue; }
      const start = x++;
      while (x<N && mask[y*N+x]) x++;
      runs.push(y*1048576 + start*1024 + x);
    }
  }

  const size = 44 + runs.length*4 + loops.reduce((sum,loop)=>sum+32+loop.edges.length*64,0);
  const result = new DataView(new ArrayBuffer(size));
  let offset = 0;
  function uint(n) { result.setUint32(offset,n,true); offset+=4; }
  function double(n) { result.setFloat64(offset,n,true); offset+=8; }
  uint(0x31544a4d);
  uint(runs.length);
  uint(loops.length);
  uint(startI);
  uint(goalI);
  double(start);
  double(goal);
  double(total);
  for (const loop of loops) {
    double(loop.c.x);
    double(loop.c.y);
    double(loop.length);
    uint(loop.visited.length);
    uint(loop.edges.length);
    for (const edge of loop.edges) {
      for (const n of [edge.a.x,edge.a.y,edge.t.x,edge.t.y,edge.n.x,edge.n.y,edge.s,edge.l]) double(n);
    }
  }
  for (const run of runs) uint(run);
  if (offset !== size) throw Error('Unexpected encoded size');
  const bytes = new Uint8Array(result.buffer);
  let text = '';
  for (let i=0; i<bytes.length; i+=8192) text += String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(text);
}
