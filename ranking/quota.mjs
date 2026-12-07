const fields=['requests','cpuMs','egressGb','cachedGb','mau','p95Ms','periodStart','periodEnd','asOf'];
function day(value) {
  return typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
}
export function quotaSnapshot(value) {
  if (!value || typeof value!=='object' || !fields.slice(-3).every(key=>day(value[key])) ||
      value.periodStart>value.asOf || value.asOf>value.periodEnd ||
      Date.parse(value.periodEnd)-Date.parse(value.periodStart)>45*864e5) return null;
  const result={};
  for (const key of fields) {
    const amount=value[key];
    if (!key.endsWith('Start') && !key.endsWith('End') && key!=='asOf' &&
        amount!==null && (!Number.isFinite(amount) || amount<0 || amount>1e13 ||
          (['requests','cpuMs','mau'].includes(key) && !Number.isInteger(amount)))) return null;
    result[key]=amount;
  }
  return result;
}

export function quotaUsage(snapshot,dbBytes) {
  const plan={requests:10000000,cpuMs:30000000,egressGb:5,cachedGb:5,mau:50000,dbBytes:500000000};
  const values={...snapshot,dbBytes};
  const ratios=Object.fromEntries(Object.entries(plan).map(([key,limit])=>[key,
    Number.isFinite(values[key])?values[key]/limit:null]));
  const estimate=(requests,cpu)=>5+Math.max(0,requests-plan.requests)*.30/1e6+
    Math.max(0,cpu-plan.cpuMs)*.02/1e6;
  let accrued=null,forecast=null;
  if (Number.isFinite(values.requests) && Number.isFinite(values.cpuMs)) {
    const day=864e5;
    const elapsed=1+(Date.parse(snapshot.asOf)-Date.parse(snapshot.periodStart))/day;
    const total=1+(Date.parse(snapshot.periodEnd)-Date.parse(snapshot.periodStart))/day;
    accrued=estimate(values.requests,values.cpuMs);
    if (elapsed>=2) forecast=estimate(values.requests*total/elapsed,values.cpuMs*total/elapsed);
  }
  return {plan,ratios,accrued,forecast};
}
