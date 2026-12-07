import {compatibleGhost,splitDelta} from './ghost.mjs';
import {actions,boosts,createAnalysis,HZ,lowerBound,paceColors} from './replay-analysis.mjs';

const seconds=tick=>(tick/HZ).toFixed(4);
const delay=()=>new Promise(resolve=>setTimeout(resolve,0));

export function mountReplay(panel,{primary,secondary,secondaryLabel,division,terrain,paintRunner}) {
  const get=id=>panel.querySelector('#'+id), canvas=get('replayCanvas'), g=canvas.getContext('2d');
  const seek=get('replaySeek'), play=get('replayPlay'), compare=get('replayCompare');
  let alive=true,playing=false,frames,tick=0,target=0,fraction=0,lastFrame=0,request=0;
  let main, other, tracks=[], duration=0;
  const cleanups=[];
  function listen(element,event,handler) {
    element.addEventListener(event,handler);
    cleanups.push(()=>element.removeEventListener(event,handler));
  }
  function status(value) { get('replayStatus').textContent=value; }
  function paused() { playing=false;play.textContent='再生'; }
  function startPlayback() {
    playing=true;fraction=0;lastFrame=performance.now();
    play.textContent='一時停止';
    wake();
  }
  function jump(destination) {
    paused();fraction=0;
    target=Math.max(0,Math.min(duration,Math.trunc(destination)));
    wake();
  }
  function wake() {
    if(!frames && alive)frames=requestAnimationFrame(frame);
  }
  function frame(now) {
    frames=null;
    if(!main || !alive)return;
    if(playing) {
      const speed=Number(get('replaySpeed').value);
      fraction+=Math.min(now-lastFrame,100)*HZ*speed/1000;
      const whole=Math.floor(fraction);
      target=Math.min(duration,target+whole);
      fraction-=whole;
    }
    lastFrame=now;
    const reached=tracks.map(track=>track.playback.seek(target)).every(Boolean);
    if(reached) {
      tick=target;
      if(tick>=duration)paused();
      paint();
    }
    if(playing || !reached)wake();
  }
  function builtPaths(trail) {
    const paths=paceColors.map(()=>new Path2D());
    const {points,bands,length}=trail;
    let previous=-1,left=0,top=0,right=1000,bottom=1000;
    for(let i=0;i<length;i++){
      const x=points[2*i],y=points[2*i+1];
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      if(!i)continue;
      const band=bands[i-1], route=paths[band];
      if(band!==previous)route.moveTo(points[2*i-2],points[2*i-1]);
      route.lineTo(x,y);
      previous=band;
    }
    return {paths,left,top,right,bottom};
  }
  async function prepare(record,label,valid) {
    if (!compatibleGhost(record,division))throw Error('incompatible');
    const data=createAnalysis(terrain,record);
    while(valid() && !data.scan())await delay();
    if(!valid())return null;
    if(!data.valid())throw Error('nonmatching');
    return {record,label,data,playback:data.playback(),shape:builtPaths(data.trail),
      boostEvents:data.markers.map(marker=>[marker.tick,marker])};
  }
  async function loadSecondary() {
    const revision=++request, shouldCompare=compare.checked;
    paused();other=null;
    if(!main)return;
    configure();
    if(!shouldCompare)return;
    status('比較記録を準備中…');
    try {
      const comparison=await prepare(secondary,'B',()=>alive&&request===revision);
      if(!comparison)return;
      other=comparison;configure();
    } catch {
      if(!alive||revision!==request)return;
      compare.checked=false;
      status('比較記録を再現できませんでした。');
    }
  }
  function configure(){
    tracks=other?[main,other]:[main];
    duration=Math.max(...tracks.map(track=>track.record.clearTick));
    seek.max=duration;seek.disabled=false;play.disabled=false;
    target=Math.min(target,duration);
    status(tracks.some(track=>track.data.reduced)?'長い記録のため一部の軌跡・発動地点を間引いて表示しています。':'');
    renderTotals();
    wake();
  }
  function visited(track) {
    const groups=track.playback.view.visits();
    g.beginPath();
    terrain.loops.forEach((loop,k)=>{
      const values=groups[k];let index=0;
      values.forEach((isVisited,j)=>{
        if(!isVisited)return;
        const along=j/values.length*loop.length;
        while(index+1<loop.edges.length&&loop.edges[index].s+loop.edges[index].l<=along)index++;
        const e=loop.edges[index],x=e.a.x+e.t.x*(along-e.s),y=e.a.y+e.t.y*(along-e.s);
        g.moveTo(x-e.t.x*2.5,y-e.t.y*2.5);g.lineTo(x+e.t.x*2.5,y+e.t.y*2.5);
      });
    });
    g.strokeStyle=track===main?'#a6c5d1':'#b6a9d1';g.lineWidth=track===main?7:4;
    g.globalAlpha=.7;g.stroke();g.globalAlpha=1;
  }
  function overlays(track){
    const isMain=track===main;
    g.globalAlpha=isMain?.85:.65;
    if(get('replayTrail').checked){
      g.lineWidth=isMain?6:4;
      g.setLineDash(isMain?[]:[8,5]);
      track.shape.paths.forEach((path,band)=>{g.strokeStyle=paceColors[band];g.stroke(path);});
      g.setLineDash([]);
    }
    for (const marker of track.data.markers) {
      g.strokeStyle=paceColors[marker.band];
      g.lineWidth=2;g.beginPath();g.arc(marker.x,marker.y,isMain?10:15,0,Math.PI*2);g.stroke();
    }
    g.globalAlpha=1;
  }
  function paint(){
    const width=canvas.clientWidth,height=canvas.clientHeight,dpr=Math.min(devicePixelRatio||1,2);
    if(!width||!height)return;
    if(canvas.width!==Math.round(width*dpr)||canvas.height!==Math.round(height*dpr)){
      canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
    }
    const here=main.playback.view.sample();
    const overview=get('replayCamera').value==='whole';
    const shapes=tracks.map(track=>track.shape);
    const left=Math.min(...shapes.map(s=>s.left)),right=Math.max(...shapes.map(s=>s.right));
    const top=Math.min(...shapes.map(s=>s.top)),bottom=Math.max(...shapes.map(s=>s.bottom));
    const center=overview?{x:(left+right)/2,y:(top+bottom)/2}:here.p;
    const zoom=overview?Math.min(width/(right-left+90),height/(bottom-top+90)):.77;
    g.setTransform(dpr,0,0,dpr,0,0);g.fillStyle='#071522';g.fillRect(0,0,width,height);
    g.save();g.translate(width/2,height/2);g.scale(zoom,zoom);g.translate(-center.x,-center.y);
    g.globalAlpha=.5;g.drawImage(terrain.glyph,0,0);g.globalAlpha=1;
    tracks.forEach(track=>{visited(track);overlays(track);});
    if(other)paintRunner(other.playback.view.sample(),.65,true,g);
    paintRunner(here,1,false,g);
    g.font='bold 16px system-ui';g.fillStyle='#e9faff';
    tracks.forEach(track=>{
      const p=track.playback.view.sample().p;
      g.fillText(track.label,p.x+(track===main?-21:23),p.y-24);
    });
    g.restore();
    seek.value=tick;
    get('replayTime').textContent=seconds(tick)+' / '+seconds(duration)+' 秒';
    get('replayReadouts').textContent=tracks.map(track=>{
      const {coverage,remaining}=track.playback.view.analysis();
      const {m}=track.playback.view.sample();
      const active=remaining.flatMap((value,i)=>value>0?[boosts[i]+' '+value.toFixed(2)+'秒']:[]);
      const at=track.playback.view.tick;
      const clock=seconds(at)+'秒'+(at===track.record.clearTick?' GOAL':'');
      return track.label+' '+clock+' / '+(coverage*100).toFixed(1)+'％ ×'+m.toFixed(2)+
        (active.length?' / '+active.join('、'):'');
    }).join('\n');
    const nearby=events=>{
      const near=lowerBound(events,tick+1);
      return events.slice(Math.max(0,near-2),near+2);
    };
    if(get('replayEvents').open){
      get('replayInputs').textContent=tracks.map(track=>{
        const inputs=nearby(track.record.inputs).map(([at,key])=>seconds(at)+' '+actions[key]).join(' / ');
        const events=nearby(track.boostEvents).map(([at,marker])=>
          seconds(at)+' '+boosts[marker.type]+'（'+marker.duration.toFixed(1)+'秒）').join(' / ');
        return track.label+' 操作 '+(inputs||'—')+'\n'+track.label+' 発動 '+(events||'—');
      }).join('\n');
    }
  }
  function renderTotals(){
    get('replayTotals').textContent=tracks.map(({label,data})=>{
      const frequencies=boosts.map((name,i)=>name+' '+data.boostCounts[i]+'回').join(' / ');
      const keys=Object.entries(actions).map(([key,name])=>name+' '+data.actionCounts[key]+'回').join(' / ');
      return label+'　最大 ×'+data.maximum.toFixed(2)+' / ブースト走行 '+(data.boostFraction*100).toFixed(1)+'％\n'+frequencies+'\n'+keys;
    }).join('\n\n');
    const body=get('replaySplits');body.replaceChildren();
    const table=get('replayBreakdown');
    table.classList.toggle('solo',!other);
    for(let i=0;i<9;i++){
      const row=body.insertRow(), a=main.data.splitTicks,b=other?.data.splitTicks;
      const t=i===8?a[7]-a[6]:a[i], ref=b && (i===8?b[7]-b[6]:b[i]);
      const button=document.createElement('button');button.type='button';
      button.textContent=i===8?'70％→ゴール':i===7?'ゴール':(i+1)*10+'％';
      button.onclick=()=>jump(a[Math.min(i,7)]);
      row.insertCell().append(button);
      for(const [split,all] of [[t,a],[ref,b]]) {
        const cell=row.insertCell();
        cell.textContent=all?seconds(split):'—';
        if(all&&i<7){
          const interval=document.createElement('small');
          interval.className='replay-interval';
          interval.textContent='区間 '+seconds(all[i]-(all[i-1]||0));
          cell.append(interval);
        }
      }
      const delta=row.insertCell();delta.textContent=b?splitDelta(t-ref):'—';
      if(b)delta.dataset.pace=t<ref?'faster':t>ref?'slower':'even';
    }
  }
  get('replayTitle').textContent='リプレイ「'+primary.letter+'」';
  get('replayMode').textContent=primary.mode==='boost'?'ブースト有り':'ブースト無し';
  get('replayA').textContent='A '+(primary.clearTime??primary.clearTick/HZ).toFixed(4)+'秒';
  get('replayB').textContent=secondary?'B '+secondaryLabel+' '+(secondary.clearTime??secondary.clearTick/HZ).toFixed(4)+'秒':'';
  compare.checked=false;compare.disabled=!secondary;
  get('replayCompareLabel').hidden=!secondary;
  seek.disabled=play.disabled=true;seek.value=0;
  get('replaySpeed').value='1';get('replayCamera').value='whole';get('replayTrail').checked=true;
  get('replayTime').textContent='';get('replayReadouts').textContent='';
  get('replayInputs').textContent='';get('replayTotals').textContent='';get('replaySplits').replaceChildren();
  get('replayStats').open=false;get('replayEvents').open=false;paused();
  status('走行を再現中…');
  listen(compare,'change',loadSecondary);
  listen(play,'click',()=>{
    if(!main)return;
    if(playing)paused();
    else {
      if(tick>=duration)target=0;
      startPlayback();
    }
  });
  listen(seek,'input',()=>jump(Number(seek.value)));
  listen(get('replayFirst'),'click',()=>{
    if(!main)return;
    target=0;
    startPlayback();
  });
  listen(get('replayPrev'),'click',()=>jump(target-1));
  listen(get('replayNext'),'click',()=>jump(target+1));
  listen(get('replayPrevInput'),'click',()=>{const at=lowerBound(primary.inputs,target)-1;if(at>=0)jump(primary.inputs[at][0]);});
  listen(get('replayNextInput'),'click',()=>{const at=lowerBound(primary.inputs,target+1);if(at<primary.inputs.length)jump(primary.inputs[at][0]);});
  listen(get('replayPrevBoost'),'click',()=>{
    const events=main?.boostEvents || [], at=lowerBound(events,target)-1;
    if(at>=0)jump(events[at][0]);
  });
  listen(get('replayNextBoost'),'click',()=>{
    const events=main?.boostEvents || [], at=lowerBound(events,target+1);
    if(at<events.length)jump(events[at][0]);
  });
  listen(get('replayEvents'),'toggle',wake);
  for(const id of ['replayCamera','replayTrail'])listen(get(id),'change',wake);
  listen(window,'resize',wake);
  void prepare(primary,'A',()=>alive).then(track=>{if(track){main=track;configure();}}).catch(()=>{
    if(alive)status('この記録を再現できませんでした。');
  });
  return ()=>{
    alive=false;request++;
    if(frames)cancelAnimationFrame(frames);
    cleanups.forEach(remove=>remove());
    // Drop the handlers installed for each analysis row and the old canvas buffer.
    get('replaySplits').replaceChildren();canvas.width=0;
  };
}
