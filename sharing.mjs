const GAME_URL = 'https://mizuron666.github.io/mojibashiri/';
const SUPPORTED = /^[\u3041-\u3096\u30A1-\u30FAーA-Za-z0-9※]$/u;
const validLetter = value => typeof value === 'string' && [...value].length === 1 && SUPPORTED.test(value);

export function readChallenge(url) {
  const {searchParams} = new URL(url);
  const letters = searchParams.getAll('char'), modes = searchParams.getAll('boost');
  if (letters.length !== 1 || modes.length !== 1) return null;
  const letter = letters[0].normalize('NFC'), boost = modes[0];
  if (!validLetter(letter) || (boost !== 'on' && boost !== 'off')) return null;
  const dates = searchParams.getAll('daily');
  const day = dates.length === 1 ? challengeForDate(dates[0]) : null;
  return {letter,mode:boost === 'on' ? 'boost' : 'normal',dailyDate:day?.letter===letter?day.date:null};
}

export function makeShare(record, newRecord, worldRank, dailyRank, equipped) {
  const {letter,mode,clearTime} = record;
  const url = new URL(GAME_URL);
  url.searchParams.set('char',letter);
  url.searchParams.set('boost',mode === 'boost' ? 'on' : 'off');
  const time = clearTime.toFixed(4) + ' 秒';
  const boost = mode === 'boost' ? 'ブースト有り' : 'ブースト無し';
  const rank = Number.isSafeInteger(worldRank) && worldRank > 0 ? '世界 ' + worldRank + ' 位' : '';
  const dailyDate = challengeForDate(record.dailyDate)?.letter===letter ? record.dailyDate : '';
  const daily = dailyDate && '今日の一文字 ' + dailyDate;
  const dailyPlace = daily && Number.isSafeInteger(dailyRank) && dailyRank>0 ? 'デイリー '+dailyRank+' 位' : '';
  if (daily) url.searchParams.set('daily',dailyDate);
  const recordLabel = newRecord ? '自己ベスト更新！' : '自己ベスト更新なし';
  const message = ['文字走り「'+letter+'」をクリア！', time+' / '+boost, rank, daily, dailyPlace, recordLabel]
    .filter(Boolean).join('\n');
  const text = message+'\n'+url.href+'\n#文字走り';
  const intent = new URL('https://twitter.com/intent/tweet');
  intent.searchParams.set('text',message);
  intent.searchParams.set('url',url.href);
  intent.searchParams.set('hashtags','文字走り');
  const titleGlyph=Number.isInteger(equipped?.codepoint) && equipped.codepoint>=0 && equipped.codepoint<=0x10ffff
    ? String.fromCodePoint(equipped.codepoint) : '';
  const title=validLetter(titleGlyph) && ['normal','boost'].includes(equipped.mode)
    ? {label:'「'+titleGlyph+'」の'+(equipped.mode==='boost'?'覇者':'極者'),mode:equipped.mode} : null;
  return {letter,time,boost,rank,daily,dailyPlace,recordLabel,newRecord,title,url:url.href,text,intent:intent.href};
}

function glyphBounds(glyph) {
  const {width,height} = glyph;
  const pixels = glyph.getContext('2d').getImageData(0,0,width,height).data;
  let left=width, top=height, right=-1, bottom=-1;
  for (let y=0; y<height; y++) {
    for (let x=0; x<width; x++) {
      if (!pixels[(y*width+x)*4+3]) continue;
      left=Math.min(left,x); top=Math.min(top,y); right=Math.max(right,x); bottom=Math.max(bottom,y);
    }
  }
  return right < left ? null : [left,top,right-left+1,bottom-top+1];
}

export function renderShareImage(data, glyph) {
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 630;
  const g = canvas.getContext('2d');
  const background = g.createRadialGradient(310,270,20,310,270,800);
  background.addColorStop(0,'#14394a');
  background.addColorStop(1,'#071522');
  g.fillStyle = background;
  g.fillRect(0,0,1200,630);
  g.strokeStyle = '#183c4e';
  g.beginPath();
  for(let x=24;x<1200;x+=48){g.moveTo(x,0);g.lineTo(x,630);}
  for(let y=26;y<630;y+=48){g.moveTo(0,y);g.lineTo(1200,y);}
  g.stroke();
  g.fillStyle = '#0b202e';
  g.fillRect(557,46,602,538);
  g.strokeStyle = data.newRecord ? '#ffdf70' : '#4c9ba9';
  g.lineWidth = 3;
  g.strokeRect(41,46,1118,538);
  g.fillStyle = '#5ce5c5';
  g.fillRect(41,46,8,538);
  g.textBaseline = 'middle';
  g.fillStyle = '#5ce5c5';
  g.font = 'bold 42px system-ui, sans-serif';
  g.fillText('文字走り',75,104);
  const bounds = glyph && glyphBounds(glyph);
  if (bounds) {
    const [x,y,w,h] = bounds;
    const scale = Math.min(402/w,355/h);
    g.shadowBlur = 25;
    g.shadowColor = '#4acfc8';
    g.drawImage(glyph,x,y,w,h,300-w*scale/2,325-h*scale/2,w*scale,h*scale);
    g.shadowBlur = 0;
  } else {
    g.font = 'bold 260px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText(data.letter,300,325,402);
    g.textAlign = 'left';
  }
  g.fillStyle = '#a6c5d1';
  g.font = 'bold 26px system-ui, sans-serif';
  g.fillText('#文字走り',75,540);
  g.fillText('クリアタイム',606,153);
  g.fillStyle = '#e9faff';
  g.font = 'bold 76px monospace';
  const digits = data.time.replace(' 秒','');
  const digitWidth = Math.min(g.measureText(digits).width,472);
  g.fillText(digits,606,232,472);
  g.font = 'bold 30px system-ui, sans-serif';
  g.fillText('秒',616+digitWidth,244);
  g.font = 'bold 34px system-ui, sans-serif';
  g.fillText(data.boost,606,322,490);
  if (data.rank) g.fillText(data.rank,606,384,490);
  if (data.daily) {
    g.font = 'bold 24px system-ui, sans-serif';
    g.fillText(data.daily,606,437,490);
    if (data.dailyPlace) g.fillText(data.dailyPlace,606,471,490);
  }
  g.fillStyle = data.newRecord ? '#ffdf70' : '#a6c5d1';
  g.font = 'bold 34px system-ui, sans-serif';
  g.fillText(data.recordLabel,606,data.daily?528:476,490);
  if (data.title) {
    g.fillStyle=data.title.mode==='boost'?'#ffdf70':'#b6e3ff';
    g.font='bold 28px system-ui, sans-serif';
    g.fillText(data.title.label,606,103,490);
  }
  return canvas;
}

async function copy(value, field) {
  try { await navigator.clipboard.writeText(value); return true; }
  catch {
    field.value = value;
    field.hidden = false;
    field.focus();
    field.select();
    try { return document.execCommand('copy'); } catch { return false; }
  }
}

export function attachSharing(panel, record, newRecord, glyph, current) {
  const element = name => panel.querySelector('[data-share="'+name+'"]');
  const status = element('status'), preview = element('preview'), download = element('download');
  const intent = element('intent'), field = element('fallback'), imageShare = element('image-share');
  let data, thumbnailUrl, file, revision = 0;

  function clearImage() {
    revision++;
    if (thumbnailUrl) URL.revokeObjectURL(thumbnailUrl);
    thumbnailUrl = file = null;
    preview.hidden = download.hidden = imageShare.hidden = true;
    preview.removeAttribute('src');
    download.removeAttribute('href');
  }

  function updateRank(rank, dailyRank, equipped) {
    const replaceImage = Boolean(thumbnailUrl);
    data = makeShare(record,newRecord,rank,dailyRank,equipped);
    intent.href = data.intent;
    field.hidden = true;
    clearImage();
    status.textContent = replaceImage ? '最新の順位・称号を反映した画像を作り直せます。' : '';
  }

  updateRank();
  element('native').hidden = typeof navigator.share !== 'function';
  element('native').onclick = async () => {
    try { await navigator.share({text:data.text}); }
    catch(error) { if (current() && error.name !== 'AbortError') status.textContent = '端末の共有を開けませんでした。'; }
  };
  for(const [key, property] of [['copy-url','url'],['copy-text','text']]) {
    element(key).onclick = async () => {
      const success = await copy(data[property],field);
      if (current()) status.textContent = success ? 'コピーしました。' : '選択した内容を手動でコピーしてください。';
    };
  }
  element('image').onclick = () => {
    const job = ++revision;
    status.textContent = '画像を作成中…';
    try {
      renderShareImage(data,glyph).toBlob(blob=>{
        if (!current() || job !== revision) return;
        if (!blob) { status.textContent = '画像を作成できませんでした。'; return; }
        clearImage();
        thumbnailUrl = URL.createObjectURL(blob);
        file = new File([blob],'mojibashiri-'+record.letter.codePointAt(0).toString(16)+'.png',{type:'image/png'});
        preview.src = download.href = thumbnailUrl;
        download.download = file.name;
        preview.hidden = download.hidden = false;
        imageShare.hidden = !(navigator.share && navigator.canShare?.({files:[file]}));
        status.textContent = '記録画像を作成しました。';
      },'image/png');
    } catch { status.textContent = '画像を作成できませんでした。'; }
  };
  imageShare.onclick = async () => {
    try { if (file) await navigator.share({files:[file],text:data.text}); }
    catch(error) { if (current() && error.name !== 'AbortError') status.textContent = '記録画像を共有できませんでした。'; }
  };
  return {updateRank, dispose:clearImage};
}
import {challengeForDate} from './daily.mjs';
