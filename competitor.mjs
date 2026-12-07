import {letters} from './daily.mjs';

export const divisions = letters.flatMap(letter => ['normal','boost'].map(mode => ({
  letter, mode, codepoint:letter.codePointAt(0), key:mode+':'+letter
})));
export const titleName = (codepoint,mode) =>
  '「'+String.fromCodePoint(codepoint)+'」の'+(mode==='boost'?'覇者':'極者');

export function collectionLetter(value) {
  const letter=value.trim()
    .replace(/[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]+|[\uFF66-\uFF9F]+/g,part=>part.normalize('NFKC'))
    .normalize('NFC');
  return letters.includes(letter)?letter:null;
}

export function playerName(value) {
  if (typeof value!=='string' || /[\p{Cc}\p{Cf}]/u.test(value)) return null;
  const name=value.normalize('NFC').trim();
  if (!/^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー々〆A-Za-z0-9Ａ-Ｚａ-ｚ０-９ ]{1,16}$/u.test(name)) return null;
  if (/^(?:admin|administrator|system|moderator|公式|運営|管理者)$/iu.test(name.normalize('NFKC').replaceAll(' ',''))) return null;
  return name;
}

export function compareBests(mine,theirs) {
  const times=new Map(mine.map(row=>[row.codepoint+':'+row.mode,row.clearTick]));
  const result={ahead:0,behind:0,tied:0,letters:[]};
  const common=new Set();
  for (const row of theirs) {
    const own=times.get(row.codepoint+':'+row.mode);
    if (own===undefined) continue;
    common.add(String.fromCodePoint(row.codepoint));
    result[own<row.clearTick?'ahead':own>row.clearTick?'behind':'tied']++;
  }
  result.letters=[...common];
  return result;
}
