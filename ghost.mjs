import {createReplayCursor,noteMilestones} from './ranking/replay.mjs';

const actions = new Set(['turn','jump','spin','twirl']);
export function compatibleGhost(record, division) {
  if (!record || !['letter','mode','rulesVersion','timingVersion','terrainVersion']
    .every(key=>record[key]===division[key])) return null;
  if (record.physicsVersion!==division.physicsVersion &&
      !(record.gameVersion==='0.0.42' && record.physicsVersion===undefined &&
        division.physicsVersion==='moji-physics-341-v1')) return null;
  const {clearTick,tickRate,coverage,inputs,splitTicks} = record;
  if (!Number.isSafeInteger(clearTick) || clearTick<1 || tickRate!==240 ||
      !Number.isFinite(coverage) || coverage<.7 || coverage>1.0000001 || !Array.isArray(inputs)) return null;
  let last=0;
  for (const event of inputs) {
    if (!Array.isArray(event) || event.length!==2 || !Number.isSafeInteger(event[0]) ||
        event[0]<1 || event[0]<last || event[0]>clearTick || !actions.has(event[1])) return null;
    last=event[0];
  }
  const known = Array.isArray(splitTicks) && splitTicks.length===8 && splitTicks[7]===clearTick &&
    splitTicks.every((tick,index)=>Number.isSafeInteger(tick) && tick>=1 && tick<=(splitTicks[index+1]??clearTick));
  return {record, reference:known ? splitTicks.slice() : [0,0,0,0,0,0,0,clearTick], known};
}

// Future leaderboard adapters return the same validated run shape here.
export function selectGhost(source, division, {best,previous,remote}) {
  const record = source==='best' ? best : source==='previous' ? previous
    : ['world','player','daily'].includes(source) ? remote?.[source] : null;
  return compatibleGhost(record,division);
}

export function replayGhost(terrain, ghost) {
  const {record} = ghost;
  const observed = Array(8).fill(0);
  const cursor = createReplayCursor(terrain,record.mode,record.inputs,record.clearTick,
    (coverage,tick,finished)=>{
      if (finished) observed[7]=tick;
      else noteMilestones(observed,coverage,tick);
    });
  return {
    cursor,
    observed,
    validFinish() {
      const result = cursor.result;
      return result?.clearTick===record.clearTick && Math.abs(result.coverage-record.coverage)<1e-9;
    }
  };
}

export function splitDelta(ticks) {
  if (!Number.isSafeInteger(ticks)) return '—';
  const sign = ticks<0 ? '−' : ticks>0 ? '＋' : '±';
  return sign+(Math.abs(ticks)/240).toFixed(4);
}

export function splitRows(ticks, reference) {
  const rows = Array.from({length:8},(_,index)=>({
    label:index===7 ? 'ゴール' : (index+1)*10+'％',
    tick:ticks[index] || null,
    delta:ticks[index] && reference?.[index] ? ticks[index]-reference[index] : null
  }));
  const playerFinal = ticks[7] && ticks[6] ? ticks[7]-ticks[6] : null;
  const ghostFinal = reference?.[7] && reference[6] ? reference[7]-reference[6] : null;
  rows.push({label:'70％からゴール',tick:playerFinal,
    delta:playerFinal!==null && ghostFinal!==null ? playerFinal-ghostFinal : null});
  return rows;
}
