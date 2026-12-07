// Offline audit using the same race code as the ranking verifier.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {replay} from '../ranking/replay.mjs';

const source = replay.toString()
  .replace('inputs, maxTick','probe, maxTick')
  .replace('let index = 0;', `let maxCoverage=0, lowestY=Infinity, highestY=-Infinity, longestFlight=0, flight=0;
const surfaces=new Set([startI]), touched=new Set([startI]);
let nonFinite=false;`)
  .replace('  while (index < inputs.length && inputs[index][0] === tick) action(inputs[index++][1]);',`
  for (const key of probe(tick,{ground,jumps,twirls,i})) action(key);
`)
  .replace('  step(STEP);',`  step(STEP);
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) { nonFinite=true; break; }
  touched.add(i);
  if (ground) { surfaces.add(i); flight=0; } else longestFlight=Math.max(longestFlight,++flight);
  lowestY=Math.min(lowestY,p.y);
  highestY=Math.max(highestY,p.y);
  if (tick%30===0 || !run || tick===maxTick) maxCoverage=Math.max(maxCoverage,ratio());`)
  .replace('return result;','return {result,maxCoverage,longestFlight,surfaces:surfaces.size,touched:touched.size,lowestY,highestY,nonFinite};');
const inspect = new Function('return ('+source.slice(source.indexOf('function'))+')')();
const base = new URL('../terrain/noto-jp-bold-v1/',import.meta.url);
const expected = [[0x3041,0x3096],[0x30a1,0x30fa],[0x30fc,0x30fc],
  [65,90],[97,122],[48,57],[0x203b,0x203b]].flatMap(([start,end])=>
  Array.from({length:end-start+1},(_,i)=>start+i));

function check(buffer) {
  const data = new DataView(buffer);
  let index = 0;
  const uint = () => { const v=data.getUint32(index,true); index+=4; return v; };
  const float = () => { const v=data.getFloat64(index,true); index+=8; assert(Number.isFinite(v)); return v; };
  assert.equal(uint(),0x31544a4d);
  const rows=uint(), count=uint(), startI=uint(), goalI=uint(), start=float(), goal=float(), total=float();
  assert(rows>0 && count>0 && startI<count && goalI<count && total>0);
  let sum=0;
  const centers=[];
  for (let i=0;i<count;i++) {
    const cx=float(),cy=float(),length=float(),visited=uint(),edges=uint();
    assert(cx>=0 && cx<=1000 && cy>=0 && cy<=1000 && length>0 && edges>=3);
    assert.equal(visited,Math.ceil(length/4));
    centers.push(cy);
    sum+=length;
    let along=0, first, previousEnd, startY, goalY, minY=Infinity,maxY=-Infinity;
    for(let e=0;e<edges;e++){
      const x=float(),y=float(),tx=float(),ty=float(),nx=float(),ny=float(),s=float(),len=float();
      assert(x>=0 && x<=1000 && y>=0 && y<=1000 && len>0);
      assert(Math.abs(Math.hypot(tx,ty)-1)<1e-9 && nx===ty && ny===-tx);
      assert(Math.abs(s-along)<1e-8);
      if (previousEnd) assert(Math.hypot(previousEnd[0]-x,previousEnd[1]-y)<1e-8);
      first ||= [x,y];
      previousEnd=[x+tx*len,y+ty*len];
      if (s===start) startY=y;
      if (s===goal) goalY=y;
      minY=Math.min(minY,y);maxY=Math.max(maxY,y);
      along+=len;
    }
    assert(Math.hypot(previousEnd[0]-first[0],previousEnd[1]-first[1])<1e-8);
    assert(Math.abs(along-length)<1e-8);
    if (i===startI) assert.equal(startY,maxY);
    if (i===goalI) assert.equal(goalY,minY);
  }
  assert.equal(centers[goalI],Math.min(...centers));
  assert(Math.abs(sum-total)<1e-8);
  let lastRow=-1,lastEnd=0;
  for(let i=0;i<rows;i++){
    const packed=uint(), y=packed>>>20, left=(packed>>>10)&1023, end=packed&1023;
    assert(y>=lastRow && y<1000 && left<end && end<=1000 && (y!==lastRow || left>=lastEnd));
    lastRow=y;lastEnd=end;
  }
  assert.equal(index,buffer.byteLength);
  return count;
}

function strategy(seed) {
  if (!seed) return ()=>[];
  let next=seed*11;
  let state=seed;
  const choose = limit => {
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return Math.floor(state/2**32*limit);
  };
  return (tick,run) => {
    if (tick<next) return [];
    next=tick+(run.ground?34:20)+choose(run.ground?260:105);
    const options=run.ground?['jump','jump','spin','turn','turn']:['jump','twirl','twirl','turn','turn'];
    return [options[choose(options.length)]];
  };
}

function recoveryProbes(buffer, mode) {
  const cases=[];
  for(let seed=1;seed<=12;seed++){
    const next=strategy(seed);
    let airborne=0,stop=0,recovered=0;
    const result=inspect(buffer,mode,(tick,state)=>{
      airborne=state.ground?0:airborne+1;
      if(!stop && airborne>=1920) stop=tick;
      if(stop){
        if(!recovered && state.ground) recovered=tick;
        return [];
      }
      return tick<9600?next(tick,state):[];
    },28800);
    if(stop) cases.push({seed,stop,recovered,longestFlightTicks:result.longestFlight,clearTick:result.result?.clearTick});
  }
  return cases;
}

const actual = (await readdir(base)).filter(file=>file.endsWith('.bin')).sort();
assert.deepEqual(actual,expected.map(cp=>cp.toString(16)+'.bin').sort());
const dataOnly = process.argv.includes('--data-only');
const quick = process.argv.includes('--quick');
const recovery = process.argv.includes('--recovery');
const results = [];
for (const cp of expected) {
  if (recovery && ![0x3065,0x41,0x203b].includes(cp)) continue;
  const file=await readFile(new URL(cp.toString(16)+'.bin',base));
  const buffer=file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength);
  const entry={letter:String.fromCodePoint(cp),components:null,modes:{}};
  try { entry.components=check(buffer); }
  catch (error) { entry.error=error.message; results.push(entry); continue; }
  for (const mode of dataOnly?[]:['normal','boost']) {
    if (recovery) {
      entry.modes[mode]=recoveryProbes(buffer,mode);
      continue;
    }
    let best=0, longest=0, crossed=0, nonFinite=false, clear=null;
    const seeds=quick?1:entry.components>1?12:4;
    for(let seed=0;seed<=seeds;seed++){
      const observation=inspect(buffer,mode,strategy(seed),seed===0?7200:quick?2400:9600);
      best=Math.max(best,observation.maxCoverage);
      longest=Math.max(longest,observation.longestFlight);
      crossed=Math.max(crossed,observation.surfaces);
      nonFinite ||= observation.nonFinite;
      if (observation.result && !clear) clear={seed,ticks:observation.result.clearTick};
      // Check jump/recovery after an easy no-input clear too.
      if (clear && seed>=1 && (entry.components===1 || crossed>1 || seed>=3)) break;
    }
    entry.modes[mode]={clear,maxCoverage:best,longestFlightTicks:longest,surfacesReached:crossed,nonFinite};
  }
  results.push(entry);
}
console.log(JSON.stringify(results,null,2));
