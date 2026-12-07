const DAY = 86_400_000;
const JAPAN_OFFSET = 9 * 3_600_000;
const EPOCH = Date.UTC(2026,11,5);
const ranges = [[0x3041,0x3096],[0x30a1,0x30fa],[0x30fc,0x30fc],
  [65,90],[97,122],[48,57],[0x203b,0x203b]];
export const letters = ranges.flatMap(([first,last]) =>
  Array.from({length:last-first+1},(_,i)=>String.fromCodePoint(first+i)));

export function challengeForDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const day = Date.parse(date+'T00:00:00Z');
  if (!Number.isFinite(day) || day < EPOCH || new Date(day).toISOString().slice(0,10) !== date) return null;
  const offset = (day-EPOCH)/DAY;
  // 73 is coprime with 240, so each cycle visits every supported letter once.
  return {date,letter:letters[(offset*73+29)%letters.length]};
}

export function challengeAt(serverNow) {
  const japanDay = Math.floor((serverNow+JAPAN_OFFSET)/DAY)*DAY;
  const date = new Date(japanDay).toISOString().slice(0,10);
  const challenge = challengeForDate(date);
  return challenge && {...challenge,serverNow,nextAt:japanDay+DAY-JAPAN_OFFSET};
}
