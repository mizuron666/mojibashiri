import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createReplayCursor,noteMilestones,replay} from './replay.mjs';
import {compatibleGhost,replayGhost,selectGhost,splitDelta,splitRows} from '../ghost.mjs';
import {createAnalysis,paceBand} from '../replay-analysis.mjs';

const versions={rulesVersion:'speed110-v2',timingVersion:'fixed-240-v1',
  terrainVersion:'noto-jp-bold-v1',physicsVersion:'moji-physics-341-v1'};
const source=replay.toString();
const decode=new Function("const N=1000,V=(x,y)=>({x,y});"+
  source.slice(source.indexOf('function decodeTerrain('),source.indexOf('function wrap('))+'return decodeTerrain;')();
async function ground(letter) {
  const file=await readFile(new URL('../terrain/noto-jp-bold-v1/'+letter.codePointAt(0).toString(16)+'.bin',import.meta.url));
  const buffer=file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength);
  return {buffer,terrain:decode(buffer)};
}
function record(letter,mode,inputs,clearTick) {
  return {...versions,gameVersion:'0.0.43',letter,mode,inputs,clearTick,tickRate:240,coverage:1};
}

test('milestones, equal ticks, finish segment and invalid ghost data',()=>{
  const ticks=Array(8).fill(0);
  noteMilestones(ticks,.32,52);
  noteMilestones(ticks,.79,164);
  noteMilestones(ticks,1,170);
  ticks[7]=220;
  assert.deepEqual(ticks,[52,52,52,164,164,164,164,220]);
  assert.equal(splitDelta(-1),'−0.0042');
  assert.equal(splitDelta(84),'＋0.3500');
  assert.equal(splitDelta(0),'±0.0000');
  assert.deepEqual(splitRows(ticks,[50,51,62,163,164,165,166,225]).at(-1),
    {label:'70％からゴール',tick:56,delta:-3});
  assert.equal(splitRows(ticks)[0].delta,null);
  assert.equal(splitRows([52,52,52,164,164,164,220,220]).at(-1).tick,0);
  const candidate={...record('I','normal',[],220),splitTicks:ticks};
  assert.equal(selectGhost('best',candidate,{best:candidate}).known,true);
  assert.equal(selectGhost('previous',candidate,{previous:candidate}).record,candidate);
  assert.equal(selectGhost('world',candidate,{}),null);
  assert.equal(selectGhost('player',candidate,{remote:{player:candidate}}).record,candidate);
  for(const invalid of [{inputs:null},{inputs:[[221,'jump']]},{inputs:[[3,'bad']]},{rulesVersion:'old'},
    {mode:'boost'},{physicsVersion:'old'},{letter:'A'},{clearTick:-1}]) {
    assert.equal(compatibleGhost({...candidate,...invalid},candidate),null);
  }
  assert.equal(compatibleGhost({...candidate,gameVersion:'0.0.42',physicsVersion:undefined,
    splitTicks:undefined},candidate).known,false);
});

test('ghost parity, simultaneous boosts and identical player result with a ghost',async()=>{
  const {buffer,terrain}=await ground('I');
  const inputs=[[1,'spin'],[2,'jump'],[3,'twirl']];
  const faster=record('I','boost',inputs,1552), slower=record('I','boost',[],1668);
  assert.deepEqual(replay(buffer,'boost',inputs,1552),{clearTick:1552,coverage:1});
  let sample;
  for(const hz of [60,90,120,144]){
    const ghost=replayGhost(terrain,compatibleGhost(faster,faster));
    const runner=replayGhost(terrain,compatibleGhost(slower,slower));
    ghost.cursor.advance(4);
    assert.equal(ghost.cursor.sample().m,1.44);
    for(let frame=1;!runner.cursor.done;frame++){
      const tick=Math.floor(frame*240/hz);
      runner.cursor.advance(tick);
      ghost.cursor.advance(tick);
      if (ghost.cursor.done && !runner.cursor.done) assert(ghost.validFinish());
    }
    assert(ghost.validFinish() && runner.validFinish());
    const observed=JSON.stringify([ghost.observed,runner.observed,runner.cursor.sample()]);
    if(sample)assert.equal(observed,sample);
    sample=observed;
    assert.deepEqual(runner.cursor.result,replay(buffer,'boost',[],1668));
    assert.equal(splitRows(ghost.observed,runner.observed)[7].delta,-116);
    assert.equal(splitRows(runner.observed,ghost.observed)[7].delta,116);
    assert(terrain.loops.every(loop=>!loop.visited.some(Boolean)));
  }
  for(let times=0;times<20;times++){
    const retry=replayGhost(terrain,compatibleGhost(faster,faster));
    assert.equal(retry.cursor.tick,0);
    assert.equal(retry.cursor.sample().m,1);
    retry.cursor.advance(3);
    assert.equal(retry.cursor.sample().m,1.44);
  }
  const failed=replayGhost(terrain,compatibleGhost({...faster,clearTick:1551},faster));
  failed.cursor.advance(1551);
  assert(failed.cursor.done && !failed.validFinish());
});

test('multi-contour stage replay matches every recorded tick',async()=>{
  const {buffer,terrain}=await ground('じ');
  const inputs=[];
  const cursor=createReplayCursor(terrain,'normal',inputs,9600);
  let next=11,state=1;
  function choose(limit) {
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return Math.floor(state/2**32*limit);
  }
  const contours=new Set();
  while(!cursor.done){
    const tick=cursor.tick+1, current=cursor.sample();
    if(current.ground)contours.add(current.loop);
    if(tick>=next){
      next=tick+(current.ground?34:20)+choose(current.ground?260:105);
      const choices=current.ground?['jump','jump','spin','turn','turn']:['jump','twirl','twirl','turn','turn'];
      inputs.push([tick,choices[choose(choices.length)]]);
    }
    cursor.advance(tick);
  }
  assert.equal(contours.size,3);
  assert.equal(cursor.result.clearTick,8857);
  const captured={...record('じ','normal',inputs,8857),coverage:cursor.result.coverage};
  const ghost=replayGhost(terrain,compatibleGhost(captured,captured));
  ghost.cursor.advance(8857);
  assert(ghost.validFinish());
  assert.deepEqual(ghost.cursor.sample(),cursor.sample());
  assert.deepEqual(cursor.result,replay(buffer,'normal',inputs,8857));
  const analysis=createAnalysis(terrain,captured);
  while(!analysis.scan()) {}
  assert(analysis.valid());
  const playback=analysis.playback();
  const straight=createReplayCursor(terrain,'normal',inputs,8857);
  for(const target of [1,500,481,485,1580,1579,4900,7201,8857,2222]){
    while(!playback.seek(target)) {}
    const reference=target>=straight.tick?straight:createReplayCursor(terrain,'normal',inputs,8857);
    reference.advance(target);
    assert.deepEqual(playback.view.sample(),reference.sample());
    assert.deepEqual(playback.view.visits(),reference.visits());
    assert.deepEqual(playback.view.analysis(),reference.analysis());
  }
});

test('replay analysis captures boost durations, colors, counts and exact seeks',async()=>{
  const {terrain}=await ground('I');
  const inputs=[[1,'spin'],[2,'jump'],[3,'twirl']];
  const run=record('I','boost',inputs,1552);
  const analysis=createAnalysis(terrain,run);
  while(!analysis.scan()) {}
  assert(analysis.valid());
  assert.equal(analysis.maximum,1.44);
  assert.deepEqual(analysis.boostCounts,[0,1,1]);
  assert.deepEqual(analysis.markers.map(({type,tick,duration})=>[type,tick,duration]),
    [[1,2,1.2],[2,3,1.2]]);
  assert.deepEqual(analysis.actionCounts,{jump:1,twirl:1,spin:1,turn:0});
  const rejectedActions=createAnalysis(terrain,record('I','boost',[[1,'twirl'],...inputs,[4,'spin']],1552));
  while(!rejectedActions.scan()) {}
  assert(rejectedActions.valid());
  assert.deepEqual(rejectedActions.actionCounts,analysis.actionCounts);
  assert.deepEqual([1,1.2,1.4,2].map(paceBand),[0,1,2,3]);
  assert(analysis.trail.bands.subarray(0,analysis.trail.length).includes(2));
  assert(analysis.trail.bands.subarray(0,analysis.trail.length).includes(1));
  const playback=analysis.playback();
  const live=createReplayCursor(terrain,'boost',inputs,1552);
  let boosted=0;
  for(let tick=1;tick<=1552;tick++){
    live.advance(tick);
    if(live.sample().m>1)boosted++;
  }
  assert.equal(analysis.boostFraction,boosted/1552);
  for(const target of [0,3,481,600,599,600,1552,3,0]){
    while(!playback.seek(target)) {}
    const canonical=createReplayCursor(terrain,'boost',inputs,1552);
    canonical.advance(target);
    assert.deepEqual(playback.view.sample(),canonical.sample());
    assert.deepEqual(playback.view.analysis(),canonical.analysis());
  }
  assert.equal(analysis.splitTicks[7],1552);
  const second=createAnalysis(terrain,record('I','boost',[],1668));
  while(!second.scan()) {}
  const other=second.playback();
  for(const target of [3,1545,1552,1600,1668]) {
    while(!playback.seek(target)) {}
    while(!other.seek(target)) {}
    assert.equal(playback.view.tick,Math.min(target,1552));
    assert.equal(other.view.tick,target);
  }
});

test('long replays keep bounded checkpoint and trail buffers',async()=>{
  const {terrain}=await ground('I');
  const inputs=Array.from({length:960},(_,i)=>[30*(i+1),'turn']);
  const candidate=createReplayCursor(terrain,'normal',inputs,36000);
  candidate.advance(36000);
  assert(candidate.result.clearTick>28800);
  const run={...record('I','normal',inputs,candidate.result.clearTick),coverage:candidate.result.coverage};
  const analysis=createAnalysis(terrain,run);
  const started=performance.now();
  while(!analysis.scan()) {}
  const scanMs=performance.now()-started;
  assert(analysis.valid());
  assert(analysis.checkpointCount<=65);
  assert(analysis.trail.length<=8192);
  assert(analysis.estimatedBufferBytes<150000);
  const rewind=analysis.playback();
  while(!rewind.seek(29000)) {}
  while(!rewind.seek(22000)) {}
  const reference=createReplayCursor(terrain,'normal',inputs,36000);
  reference.advance(22000);
  assert.deepEqual(rewind.view.sample(),reference.sample());
  console.log(JSON.stringify({longReplayTicks:run.clearTick,analysisMs:Math.round(scanMs),
    points:analysis.trail.length,checkpoints:analysis.checkpointCount,bufferBytes:analysis.estimatedBufferBytes}));
});
