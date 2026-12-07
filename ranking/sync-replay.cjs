// Build the Worker verifier from the game's current physics.
const fs = require('node:fs');
const path = require('node:path');
const gamePath = path.join(__dirname, '..', 'index.html');
const replayPath = path.join(__dirname, 'replay.mjs');
const html = fs.readFileSync(gamePath, 'utf8').replace(/\r\n/g, '\n');

function section(first, last) {
  const start = html.indexOf(first);
  const end = html.indexOf(last, start);
  if (start === -1 || end === -1) throw Error('Missing game code: ' + first);
  return html.slice(start, end);
}

const vectors = section('V=(x,y)', '\nconst R=');
const state = section('const R=12', '\nconst GAME_VERSION');
const decode = section('function decodeTerrain(buffer)', 'function wrap(')
  .replace(/  const glyph = document\.createElement[\s\S]*?  const mask =/, '  const mask =')
  .replace("  context.fillStyle = '#dce6ed';\n", '')
  .replace('    context.fillRect(first,y,end-first,1);\n', '')
  .replace('return {glyph,mask', 'return {mask');
const reset = section('function reset()', 'best=recordBook')
  .replace("$('ready').hidden=true;", '') + '}\n';
const physics = section('function wrap(', 'function reset()') + reset
  + section('function mult()', 'function finish(coverage)')
    .replace("    $('ready').hidden = false;\n", '')
    .replace('  noteMilestones(splitTicks,coverage,runTick);\n','');

const tail = `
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
`;
const cursor = `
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
`;
const source = '// Physics extracted from index.html. Verify replay parity before changing either copy.\n'
  + 'export function replay(buffer, selectedMode, inputs, maxTick) {\nconst '
  + vectors + '\n' + state + '\nlet runTick = 0, result = null;\n' + decode + physics + tail
  + '\nexport function createReplayCursor(terrain, selectedMode, inputs, maxTick, onCoverage, onBoost, onAction) {\nconst '
  + vectors + '\n' + state + '\nlet runTick = 0, result = null;\n'
  + physics.replace('const coverage = ratio();','const coverage = ratio();\n  onCoverage?.(coverage,runTick);')
    .replace("if(mode==='boost')boost[j]=time+d","if(mode==='boost'){boost[j]=time+d;if(onBoost)onBoost(j,runTick,p,d,mult())}")
    .replace("if(k==='turn'){dir*=-1;","if(k==='turn'){onAction?.(k);dir*=-1;")
    .replace('else return;jumpAt=time;','else return;onAction?.(k);jumpAt=time;')
    .replace("if(k==='spin'&&ground){","if(k==='spin'&&ground){onAction?.(k);")
    .replace("if(k==='twirl'&&!ground&&twirls<2){","if(k==='twirl'&&!ground&&twirls<2){onAction?.(k);")
  + cursor + '\nexport ' + section('function noteMilestones(', 'function show(id)').trimEnd() + '\n';
if (process.argv.includes('--check')) {
  if (fs.readFileSync(replayPath, 'utf8').replace(/\r\n/g, '\n') !== source) {
    throw Error('Regenerate replay.mjs with node ranking/sync-replay.cjs before deployment.');
  }
} else {
  fs.writeFileSync(replayPath, source);
}
