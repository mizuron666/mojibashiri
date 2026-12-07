import {createReplayCursor,noteMilestones} from './ranking/replay.mjs';

export const HZ = 240;
export const boosts = ['コーナージャンプ','スピン→ジャンプ','ミニジャンプ'];
export const actions = {jump:'ジャンプ',twirl:'クルン',spin:'スピンジャンプ',turn:'反転'};
const MAX_POINTS=8192, MAX_MARKERS=2048;
export const paceBand = m => m>=2?3:m>=1.4?2:m>=1.2?1:0;
export const paceColors = ['#5ce5c5','#ffdf35','#ff4141','#b04cff'];

export function lowerBound(list,tick) {
  let low=0, high=list.length;
  while(low<high){
    const mid=(low+high)>>1;
    if(list[mid][0]<tick)low=mid+1;
    else high=mid;
  }
  return low;
}

export function createAnalysis(terrain,record) {
  const {mode,inputs,clearTick}=record;
  const splitTicks=Array(8).fill(0), boostCounts=[0,0,0], markers=[];
  const actionCounts=Object.fromEntries(Object.keys(actions).map(key=>[key,0]));
  const points=new Float32Array(MAX_POINTS*2), bands=new Uint8Array(MAX_POINTS);
  const checkpoints=[];
  const checkpointEvery=Math.max(480,Math.ceil(clearTick/63));
  let stride=Math.max(4,Math.ceil(clearTick/4090)), length=0, maximum=1, boosted=0, reduced=false;
  const cursor=createReplayCursor(terrain,mode,inputs,clearTick,(coverage,tick,finished)=>{
    if(finished) splitTicks[7]=tick;
    else noteMilestones(splitTicks,coverage,tick);
  },(type,tick,p,duration,multiplier)=>{
    boostCounts[type]++;
    if(markers.length<MAX_MARKERS)markers.push({type,tick,x:p.x,y:p.y,duration,band:paceBand(multiplier)});
    else reduced=true;
  },key=>{actionCounts[key]++;});
  function push(p,band) {
    if(length===MAX_POINTS) {
      for(let i=1;i<length/2;i++){
        points[i*2]=points[i*4];points[i*2+1]=points[i*4+1];bands[i]=bands[i*2];
      }
      length/=2;
      stride*=2;
      reduced=true;
    }
    points[length*2]=p.x;points[length*2+1]=p.y;bands[length++]=band;
  }
  push(cursor.sample().p,0);
  checkpoints.push(cursor.checkpoint());
  return {
    cursor, splitTicks, markers, boostCounts, actionCounts,
    get trail() {return {points,bands,length};},
    get maximum() {return maximum;},
    get boostFraction() {return boosted/clearTick;},
    get reduced() {return reduced;},
    get checkpointCount() {return checkpoints.length;},
    get estimatedBufferBytes() {
      return points.byteLength+bands.byteLength+checkpoints.reduce((sum,item)=>
        sum+item.visited.reduce((bytes,visit)=>bytes+visit.byteLength,0),0);
    },
    scan(budget=8) {
      const deadline=performance.now()+budget;
      do {
        const initial=cursor.tick;
        const end=Math.min(initial+24,clearTick);
        for(let tick=initial+1;tick<=end&&!cursor.done;tick++){
          cursor.advance(tick);
          const {p,m}=cursor.sample(),band=paceBand(m);
          if(m>1)boosted++;
          maximum=Math.max(maximum,m);
          if(tick%stride===0 || band!==bands[length-1] || cursor.done)push(p,band);
          if(tick%checkpointEvery===0 || cursor.done)checkpoints.push(cursor.checkpoint());
        }
      }while(!cursor.done&&performance.now()<deadline);
      return cursor.done;
    },
    valid() {
      return cursor.result?.clearTick===clearTick && Math.abs(cursor.result.coverage-record.coverage)<1e-9;
    },
    playback() {
      // A fresh cursor leaves the analysis totals immutable when rewinding.
      const view=createReplayCursor(terrain,mode,inputs,clearTick);
      return {
        view,
        seek(tick, maxAdvance=240) {
          const target=Math.max(0,Math.min(clearTick,Math.trunc(tick)));
          const checkpoint=checkpoints[Math.min(checkpoints.length-1,Math.floor(target/checkpointEvery))];
          if(target<view.tick || checkpoint.state.runTick>view.tick) view.restore(checkpoint);
          view.advance(Math.min(target,view.tick+maxAdvance));
          return view.tick===target;
        }
      };
    }
  };
}
