import {letters} from './daily.mjs';
import {divisions,titleName,compareBests,playerName,collectionLetter} from './competitor.mjs';

const dateFormat=new Intl.DateTimeFormat('ja-JP',{dateStyle:'medium',timeStyle:'medium',timeZone:'Asia/Tokyo'});
const time=tick=>(tick/240).toFixed(4)+' 秒';
const key=entry=>entry.mode+':'+String.fromCodePoint(entry.codepoint);
const modeName=mode=>mode==='boost'?'有り':'無し';
const category=letter=>/^[ぁ-ゖ]$/u.test(letter)?'ひらがな':/^[ァ-ヺー]$/u.test(letter)?'カタカナ':
  /^[A-Za-z]$/.test(letter)?'アルファベット':/^\d$/.test(letter)?'数字':'その他';

function node(parent,tag,value) {
  const element=document.createElement(tag);
  if (value!==undefined) element.textContent=value;
  parent.append(element);
  return element;
}
function button(parent,label,action) {
  const element=node(parent,'button',label);
  element.type='button';element.onclick=action;
  return element;
}
function select(parent,label,options,change) {
  const field=node(parent,'label',label+' ');
  const control=node(field,'select');
  for (const option of options) node(control,'option',option);
  control.onchange=change;
  return control;
}
function details(parent,label) {
  const element=node(parent,'details');
  node(element,'summary',label);
  return element;
}
function letterLookup(parent,label,render) {
  const form=node(parent,'form');
  form.className='collection-entry';
  const brackets=node(form,'label','「');
  const input=node(brackets,'input');
  input.placeholder='あ';
  input.setAttribute('aria-label',label+'で確認する文字');
  input.autocomplete='off';
  input.autocapitalize='off';
  input.spellcheck=false;
  input.enterKeyHint='search';
  brackets.append('」');
  node(form,'button','確認').type='submit';
  const feedback=node(parent,'small');
  feedback.setAttribute('role','status');
  const output=node(parent,'div');
  let composing=false,current=null;
  input.addEventListener('compositionstart',()=>{composing=true;});
  input.addEventListener('compositionend',()=>{composing=false;});
  function update() {
    output.replaceChildren();
    if (current) render(output,divisions.filter(row=>row.letter===current));
  }
  form.onsubmit=event=>{
    event.preventDefault();
    if (composing) return;
    current=collectionLetter(input.value);
    feedback.textContent=current?'「'+current+'」のブースト有り・無し':'対応している文字を1つ入力してください。';
    input.setAttribute('aria-invalid',String(!current));
    if (current) input.value=current;
    update();
  };
  return update;
}
function titleLabel(parent,entry) {
  const element=node(parent,'span',titleName(entry.codepoint,entry.mode));
  element.className='competitor-title '+entry.mode;
}
function duration(seconds) {
  const value=Math.max(0,Math.floor(seconds));
  return [Math.floor(value/3600),Math.floor(value/60)%60,value%60].map(n=>String(n).padStart(2,'0')).join(':');
}

export async function mountCompetitor(root,id,options) {
  const {active,client,local,actions}=options;
  const isOwn=!id;
  let mine,profile;
  root.replaceChildren();
  const status=node(root,'p');
  status.setAttribute('role','status');
  if (client?.competitorEnabled && (id || client.registeredPlayer())) {
    status.textContent='プロフィールを読み込み中…';
    try {
      profile=await client.getCompetitor(id);
      if (isOwn) mine=profile;
      else if (client.registeredPlayer()) mine=await client.getCompetitor().catch(()=>null);
      status.textContent='';
    } catch { status.textContent='オンラインプロフィールを取得できませんでした。'; }
  }
  if (!active() || (!isOwn && !profile)) return ()=>{};
  const serverAt=Date.parse(profile?.serverNow);
  const receivedAt=performance.now();
  const favorites=new Set(!isOwn?[]:mine?mine.favorites.map(cp=>String.fromCodePoint(cp)):local.favorites());
  const records=new Map((isOwn?local.records():[]).map(record=>[record.mode+':'+record.letter,record]));
  const verified=new Map((profile?.bests||[]).map(entry=>[key(entry),entry]));
  const holds=new Map((profile?.holds||[]).map(entry=>[key(entry),entry]));
  const titles=new Map((profile?.titles||[]).map(entry=>[key(entry),entry]));
  const cleared=row=>records.has(row.key)||verified.has(row.key);
  const clearedLetters=new Set(divisions.filter(cleared).map(row=>row.letter));
  node(root,'h3',profile?.name||'未登録');
  if (profile) node(root,'p','プレイヤーID '+profile.id).className='competitor-id';
  if (profile?.equipped) titleLabel(root,profile.equipped);
  node(root,'p','攻略 '+clearedLetters.size+' / 240文字・'+divisions.filter(cleared).length+' / 480部門');
  node(root,'p',['normal','boost'].map(mode=>'ブースト'+modeName(mode)+' '+divisions.filter(row=>row.mode===mode&&cleared(row)).length+' / 240').join('・'));
  if (profile) node(root,'p','世界1位保持中 '+profile.firstCount+'部門・獲得 '+profile.firstTotal+'回');
  if (profile) node(root,'p','現行条件の検証済み完走 '+profile.verified.finishCount+'回 / 完走タイム合計 '+
    duration(profile.verified.ticks/240)+' / 世界自己ベスト登録・更新 '+profile.verifiedImproved+'回');
  const report=async(task,refresh=true)=>{
    status.textContent='保存中…';
    try { await task(); if (active()) {status.textContent='保存しました。';if(refresh)actions.refresh();} }
    catch(error) { if(active())status.textContent=error.message==='rename_limited'?'名前の変更は60秒お待ちください。':'保存できませんでした。通信やアカウントをご確認ください。'; }
  };
  if (isOwn) {
    const stats=details(root,'プレイ統計（この端末）');
    const data=local.stats();
    const group=data.official||{};
    node(stats,'p','タイムアタック　挑戦 '+(group.starts||0)+'回 / 完走 '+(group.clears||0)+'回 / '+duration((group.ticks||0)/240));
    node(stats,'p','自己ベスト更新 '+(data.official?.updates||0)+'回（Ver.0.0.46以降）');
    const account=details(root,'アカウント・引き継ぎ');
    if (client?.competitorEnabled) {
      const form=node(account,'form');
      const input=node(node(form,'label','プレイヤーネーム '),'input');
      input.required=true;input.value=profile?.name||'';input.autocomplete='off';
      const submit=node(form,'button',profile?'名前を変更':'登録');
      const captcha=node(account,'div');
      form.onsubmit=async event=>{
        event.preventDefault();
        const name=playerName(input.value);
        if (!name) {status.textContent='名前は日本語・英数字で1〜16文字にしてください。';return;}
        submit.disabled=true;
        await report(async()=>{
          if (profile) await client.updateCompetitor({name});
          else {
            await client.registerCompetitor(name,captcha,active);
            if (favorites.size) await client.updateCompetitor({favorites:[...favorites]});
          }
        });
        submit.disabled=false;
      };
    } else node(account,'p','オンライン登録は準備中です。');
    button(account,'アカウントの引き継ぎ',actions.recovery);
    const random=node(root,'div');random.className='competitor-actions';
    const unplayed=letters.filter(letter=>!clearedLetters.has(letter));
    for (const [label,pool] of [['未攻略から選ぶ',unplayed],['ランダムに選ぶ',letters]]) {
      button(random,label,()=>actions.pick(pool[Math.floor(Math.random()*pool.length)])).disabled=!pool.length;
    }
  } else if (mine && mine.id!==id) {
    const rival=mine.rivals.some(entry=>entry.id===id);
    button(root,rival?'ライバル解除':'ライバル登録',()=>report(()=>client.updateRival(id,!rival)));
    const comparison=compareBests(mine.bests,profile.bests);
    node(root,'p','記録比較　勝ち '+comparison.ahead+' / 負け '+comparison.behind+' / 同タイム '+comparison.tied);
    if (comparison.letters.length) node(root,'p','共通部門の文字 '+comparison.letters.join(' '));
  }
  if (mine && isOwn) {
    const rivals=details(root,'ライバル（'+mine.rivals.length+'人）');
    for (const rival of mine.rivals) {
      const row=node(rivals,'p');
      button(row,rival.name,()=>actions.public(rival.id));
      if (rival.equipped) titleLabel(row,rival.equipped);
      node(row,'small',' 攻略 '+rival.bests+'部門・世界1位 '+rival.firstCount+'部門');
    }
  }
  const progress=new Set();
  const count=mode=>[...titles.values()].filter(row=>row.mode===mode).length;
  const titlePanel=details(root,'称号コレクション '+(profile?titles.size:'—')+' / 480');
  if (profile) node(titlePanel,'p','覇者 '+count('boost')+' / 240・極者 '+count('normal')+' / 240');
  else node(titlePanel,'p','世界ランキング接続後に獲得状況を表示します。');
  letterLookup(titlePanel,'称号コレクション',renderTitles);
  if (mine && isOwn) {
    const options=['装着なし',...[...titles.values()].map(row=>titleName(row.codepoint,row.mode))];
    const equipment=select(titlePanel,'装着称号',options,()=>{
      const row=[...titles.values()][equipment.selectedIndex-1];
      void report(()=>client.updateCompetitor({title:row?{letter:String.fromCodePoint(row.codepoint),mode:row.mode}:null}));
    });
    if (mine.equipped) equipment.value=titleName(mine.equipped.codepoint,mine.equipped.mode);
    const pending=[...titles.values()].filter(row=>!local.titleSeen(profile.id,key(row),row.at));
    if (pending.length) {
      const banner=node(root,'p','称号獲得！ '+pending.map(row=>titleName(row.codepoint,row.mode)).join('、'));
      banner.className='competitor-award';
      banner.setAttribute('role','status');
    }
  }
  const titleList=details(titlePanel,'全480称号を見る');
  const grid=node(titleList,'div');
  titleList.ontoggle=()=>{
    if (titleList.open && !grid.childElementCount) renderTitles(grid,divisions);
  };
  function renderTitles(container,rows) {
    for (const row of rows) {
      const line=node(container,'p');
      titleLabel(line,row);
      const award=titles.get(row.key), hold=holds.get(row.key);
      if (award) node(line,'small',' 獲得済み '+dateFormat.format(new Date(award.at)));
      else if (hold) {
        node(line,'small',' 保持中 '+time(hold.clearTick)+' / '+dateFormat.format(new Date(hold.at))+' 開始');
        const gauge=node(line,'progress');gauge.max=86400;
        const label=node(line,'small');
        progress.add({gauge,label,due:Date.parse(hold.due)});
      } else node(line,'small',profile?' 未獲得':' 獲得状況なし');
    }
    refreshProgress();
  }
  let checkedDue=false;
  function refreshProgress() {
    const serverNow=serverAt+performance.now()-receivedAt;
    for (const entry of progress) {
      const {gauge,label,due}=entry;
      if (!gauge.isConnected) {progress.delete(entry);continue;}
      const remaining=Math.max(0,Math.ceil((due-serverNow)/1000));
      gauge.value=86400-remaining;
      label.textContent=' 保持 '+duration(86400-remaining)+' / 残り '+duration(remaining);
      if (!remaining && !checkedDue && Number.isFinite(serverAt)) {
        checkedDue=true;
        setTimeout(()=>{if(active())actions.refresh();},60_000);
      }
    }
  }
  const interval=holds.size?setInterval(()=>{if(titlePanel.open)refreshProgress();},1000):null;
  const pb=details(root,isOwn?'攻略コレクション':'公開自己ベスト');
  const updateLookup=letterLookup(pb,'攻略コレクション',renderRecords);
  const recordsList=details(pb,'部門一覧・絞り込み');
  const controls=node(recordsList,'div');controls.className='competitor-actions';
  const kinds=select(controls,'文字',['すべて','ひらがな','カタカナ','アルファベット','数字','その他'],reset);
  const modes=select(controls,'ブースト',['すべて','有り','無し'],reset);
  const filters=select(controls,'状態',isOwn?['すべて','攻略済み','未攻略','お気に入り','世界1位保持中','称号獲得済み']:
    ['攻略済み','世界1位保持中','称号獲得済み'],reset);
  const counts=node(recordsList,'p');
  const list=node(recordsList,'div');
  const pages=node(recordsList,'div');pages.className='competitor-actions';
  let index=0;
  const back=button(pages,'前へ',()=>{index--;render();});
  const next=button(pages,'次へ',()=>{index++;render();});
  function reset() {index=0;render();}
  function render() {
    const statuses={'攻略済み':cleared,'未攻略':row=>!cleared(row),'お気に入り':row=>favorites.has(row.letter),
      '世界1位保持中':row=>holds.has(row.key),'称号獲得済み':row=>titles.has(row.key)};
    const result=divisions.filter(row=>(!kinds.selectedIndex || category(row.letter)===kinds.value) &&
      (!modes.selectedIndex || modeName(row.mode)===modes.value) &&
      (!statuses[filters.value] || statuses[filters.value](row)));
    const size=16;
    index=Math.max(0,Math.min(index,Math.ceil(result.length/size)-1));
    list.replaceChildren();
    counts.textContent=result.length+'部門'+(result.length?' / '+(index+1)+'ページ':'');
    back.disabled=index===0;next.disabled=(index+1)*size>=result.length;
    renderRecords(list,result.slice(index*size,(index+1)*size));
  }
  function renderRecords(container,rows) {
    for (const row of rows) {
      const record=records.get(row.key), world=verified.get(row.key);
      const card=node(container,'div');card.className='competitor-card';
      const label=node(card,'strong','「'+row.letter+'」 ブースト'+modeName(row.mode)+' / '+(record||world?time((record||world).clearTick):'未攻略'));
      if (isOwn) {
        label.title='タイムアタック '+local.letter(row.letter);
        const star=button(card,favorites.has(row.letter)?'★':'☆',()=>{
          if (favorites.has(row.letter)) favorites.delete(row.letter); else favorites.add(row.letter);
          local.setFavorites([...favorites]);
          updateLookup();
          if (recordsList.open) render();
          if (mine) void report(()=>actions.syncFavorites([...favorites]),false);
        });
        star.setAttribute('aria-label','「'+row.letter+'」のお気に入りを切り替え');
        star.setAttribute('aria-pressed',String(favorites.has(row.letter)));
      }
      const links=node(card,'div');links.className='competitor-actions';
      button(links,'挑戦',()=>actions.launch(row));
      if (isOwn && record && local.canReplay(record)) button(links,'リプレイ',()=>actions.replay(record));
      if (isOwn && record && local.hasHistory(record)) button(links,'更新履歴',()=>actions.history(record));
      if (!isOwn && world) {
        button(links,'リプレイ',()=>actions.remote(id,row,false,status));
        button(links,'ゴーストと対戦',()=>actions.remote(id,row,true,status));
      }
      button(links,'ランキング',()=>actions.ranking(row));
    }
  }
  recordsList.ontoggle=()=>{if (recordsList.open) render();};
  return ()=>clearInterval(interval);
}
