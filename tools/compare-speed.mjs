import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {replay} from '../ranking/replay.mjs';

function instrument(speed) {
  let source = replay.toString()
    .replace('inputs, maxTick','inputs, maxTick, observe')
    .replace('SPEED=341,','SPEED='+speed+',')
    .replace('run = true;',`run = true;
      const emit=(tick,event)=>{
        const surface=surf(s,i);
        observe(tick,event,{p,v,s,i,ground,n,boost:[...boost],
          tangent:surface.t,surfacePoint:surface.p,multiplier:mult()});
      };
      emit(0,'start');`)
    .replace('while (index < inputs.length && inputs[index][0] === tick) action(inputs[index++][1]);',
      `while (index < inputs.length && inputs[index][0] === tick) {
        const key=inputs[index++][1]; action(key); emit(tick,key);
      }`)
    .replace('  step(STEP);','  step(STEP); emit(tick,"step");');
  source=source.slice(source.indexOf('function'));
  return new Function('return ('+source+')')();
}

const file = await readFile(new URL('../terrain/noto-jp-bold-v1/49.bin',import.meta.url));
const buffer = file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength);
const distance = (a,b,axis) => (a.x-b.x)*axis.x+(a.y-b.y)*axis.y;
const results = [];
for (const speed of [310,341]) {
  const trial=instrument(speed);
  for (const mode of ['normal','boost']) {
    let start, first, takeoff, landed, maxRise=0, furthest=0;
    trial(buffer,mode,[[2,'jump']],2400,(tick,event,state)=>{
      if (event==='start') start=state;
      if (event==='step' && tick===1) first=state;
      if (event==='jump') takeoff=state;
      if (event==='step' && takeoff && !landed) {
        if (state.ground) landed={tick,state};
        else {
          maxRise=Math.max(maxRise,distance(state.p,takeoff.p,takeoff.n));
          furthest=Math.max(furthest,distance(state.p,takeoff.p,takeoff.tangent));
        }
      }
    });
    const groundStep=Math.hypot(first.p.x-start.p.x,first.p.y-start.p.y);
    const outwardImpulse=distance(takeoff.v,{x:0,y:0},takeoff.n);
    assert(Math.abs(outwardImpulse-440)<1e-9);
    assert(landed && Number.isFinite(furthest));
    const contactOffset=Math.hypot(landed.state.p.x-landed.state.surfacePoint.x,
      landed.state.p.y-landed.state.surfacePoint.y);
    assert(Math.abs(contactOffset-12)<1e-8);
    assert.equal(first.multiplier,1);
    assert(Math.abs((first.s-start.s)-speed/240)<1e-9);

    let spinImpulse, chain;
    trial(buffer,mode,[[1,'spin'],[2,'jump']],8,(tick,event,state)=>{
      if (event==='spin') spinImpulse=distance(state.v,{x:0,y:0},state.n);
      if (event==='jump') chain=state.multiplier;
    });
    assert(Math.abs(spinImpulse-310)<1e-9);
    assert.equal(chain,mode==='boost'?1.2:1);

    const corner = [];
    for (let at=1;at<=90;at+=2) {
      trial(buffer,mode,[[at,'jump']],at,(tick,event,state)=>{
        if(event==='jump' && state.boost[0]>0) corner.push({at,duration:state.boost[0]-(at-1)/240});
      });
    }
    if (mode==='normal') assert.equal(corner.length,0);
    else assert(corner.length && corner.every(x=>Math.abs(x.duration-1.8)<1e-10));
    results.push({speed,mode,groundStep,outwardImpulse,spinImpulse,chain,maxRise,furthest,landingTick:landed.tick,
      contactOffset,landingLoop:landed.state.i,
      cornerBoostTicks:corner.map(x=>x.at)});
  }
}
console.log(JSON.stringify(results,null,2));
