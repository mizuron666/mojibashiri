import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import worker from './worker.mjs';
import {replay} from './replay.mjs';
import {challengeAt,challengeForDate} from '../daily.mjs';
import {makeShare,readChallenge} from '../sharing.mjs';
import {playerName,divisions,compareBests} from '../competitor.mjs';
import {cleanTelemetry,operatorIdentity} from './operator.mjs';
import {quotaSnapshot,quotaUsage} from './quota.mjs';

test('Free and Paid quota display distinguishes missing data and estimates Workers overages',()=>{
  assert.equal(quotaUsage(null,250000000).ratios.dbBytes,.5);
  assert.equal(quotaUsage(null,250000000).accrued,null);
  const sample={periodStart:'2026-12-01',periodEnd:'2026-12-30',asOf:'2026-12-15',
    requests:12000000,cpuMs:45000000,egressGb:2,cachedGb:null,mau:1000,p95Ms:125};
  const result=quotaUsage(quotaSnapshot(sample),250000000);
  assert.equal(result.accrued.toFixed(2),'5.90');
  assert.equal(result.forecast.toFixed(2),'10.40');
  assert.equal(result.ratios.egressGb,.4);
  assert.equal(result.ratios.cachedGb,null);
  assert.equal(quotaSnapshot({...sample,asOf:'2026-12-31'}),null);
  assert.equal(quotaSnapshot({...sample,cpuMs:-1}),null);
});

test('operator access requires a valid signed JWT, configured audience and approved subject',async()=>{
  const encoder=new TextEncoder();
  const b64=bytes=>Buffer.from(bytes).toString('base64url');
  const encode=value=>b64(encoder.encode(JSON.stringify(value)));
  const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'local'};
  const env={OPERATOR_ISSUER:'https://moji-test.cloudflareaccess.com',OPERATOR_AUD:'board',OPERATOR_SUBJECTS:crypto.randomUUID()};
  const claims={iss:env.OPERATOR_ISSUER,aud:['board'],sub:env.OPERATOR_SUBJECTS,exp:Math.floor(Date.now()/1000)+60};
  const issue=async(overrides={})=>{
    const basis=encode({alg:'RS256',kid:'local'})+'.'+encode({...claims,...overrides});
    return basis+'.'+b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,encoder.encode(basis)));
  };
  const loader=async()=>Response.json({keys:[jwk]});
  assert.equal(await operatorIdentity(null,env,loader),null);
  const token=await issue();
  assert.equal(await operatorIdentity(token,env,loader),claims.sub);
  assert.equal(await operatorIdentity(token.slice(0,-12)+'aaaaaaaaaaaa',env,loader),null);
  assert.equal(await operatorIdentity(await issue({exp:1}),env,loader),null);
  assert.equal(await operatorIdentity(await issue({aud:['other']}),env,loader),null);
  assert.equal(await operatorIdentity(await issue({sub:crypto.randomUUID()}),env,loader),null);
  const request=new Request('https://operator.test/operator');
  assert.equal((await worker.fetch(request,{...env,RANKING_PAUSED:'true'})).status,403);
  assert.equal((await worker.fetch(new Request('https://operator.test/operator',{headers:{'Cf-Access-Jwt-Assertion':token}}),env)).status,200);
});

test('operator aggregates distinct browsers, excludes background tabs and audits moderation',async()=>{
  const db=new PGlite();
  const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0]||{})[0];
  try {
    await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);');
    const bootstrap=await readFile(new URL('../supabase/bootstrap.sql',import.meta.url),'utf8');
    await db.exec(bootstrap);
    const verification=await readFile(new URL('../supabase/verify-bootstrap.sql',import.meta.url),'utf8');
    assert.deepEqual((await db.query(verification)).rows[0],{
      app_tables_expected_18:18,rls_disabled_expected_0:0,browser_table_grants_expected_0:0,browser_rpc_grants_expected_0:0,
      worker_submit_expected_true:true,players_expected_0:0,world_bests_expected_0:0,daily_bests_expected_0:0,titles_expected_0:0
    });
    await assert.rejects(db.exec(bootstrap),/Mojibashiri objects already exist/);
    await db.exec('rollback');
    const tab=crypto.randomUUID(), other=crypto.randomUUID(), browser='a'.repeat(64), actor=crypto.randomUUID();
    const event={id:crypto.randomUUID(),kind:'start',cp:65,mode:'normal'};
    const user=crypto.randomUUID();
    await db.query('insert into auth.users values($1)',[user]);
    const player=await scalar("select public.ranking_register($1,'運営試験')",[user]);
    await db.exec('set role service_role');
    const ingest=(which,state,events=[])=>scalar("select public.operator_ingest($1,$2,$3,'challenge','mobile',$4)",
      [browser,which,state,JSON.stringify(events)]);
    await ingest(tab,'running',[event]);
    await ingest(other,'lobby',[event]);
    await scalar('select public.operator_tick()');
    const report=()=>scalar("select public.operator_report('current','today',null,null,null,'all')");
    let data=await report();
    assert(data.dbBytes>0);
    assert.equal(data.live.site,1);
    assert.equal(data.live.playing,1);
    assert.equal(data.glyphs[0].starts,1);
    assert.equal(data.retention[0].eligible,0);
    assert.equal(data.peak.site,1);
    await ingest(tab,'hidden');
    data=await report();
    assert.equal(data.live.site,1);
    assert.equal(data.live.playing,0);
    assert.equal(data.players,1);
    assert.equal((await scalar("select public.operator_action($1,'restrict',$2,'確認試験','true')",[actor,player])).ok,true);
    assert.equal(await scalar('select public.operator_gate($1)',[user]),'restricted');
    assert.equal(await scalar("select public.ranking_submit($1,'current',65,'normal',100,1,'[]',$2)",[user,crypto.randomUUID()]),null);
    assert.equal((await scalar("select public.operator_action($1,'restrict',$2,'試験解除','false')",[actor,player])).ok,true);
    assert.equal((await scalar("select public.ranking_submit($1,'current',65,'normal',100,1,'[]',$2)",[user,crypto.randomUUID()])).rank,1);
    assert.equal((await scalar("select public.operator_action($1,'pause',null,'確認試験','true')",[actor])).ok,true);
    assert.equal(await scalar('select public.operator_gate(null)'),'paused');
    assert.equal((await report()).audit[0].actor,actor);
    assert.equal(await scalar("select has_function_privilege('anon','public.operator_report(text,text,date,date,integer,text)','EXECUTE')"),false);
    assert.equal(await scalar("select has_table_privilege('authenticated','public.operator_audit','SELECT')"),false);
    assert.equal(await scalar("select has_table_privilege('service_role','public.operator_audit','DELETE')"),false);
    const sanitized=cleanTelemetry({browser:crypto.randomUUID(),tab,state:'running',source:'private-url',
      events:[{id:event.id,kind:'start',letter:'A',mode:'normal',token:'secret'}]});
    assert.equal(sanitized.source,'direct');
    assert.equal(sanitized.events[0].cp,65);
    assert(!JSON.stringify(sanitized).includes('secret'));
  } finally {await db.close();}
});

test('profile names, 480 distinct divisions and integer rival comparison',()=>{
  assert.equal(divisions.length,480);
  assert.equal(new Set(divisions.map(row=>row.key)).size,480);
  assert.equal(playerName('  ヌ競技者Ａ1  '),'ヌ競技者Ａ1');
  assert.equal(playerName('ぬ'.repeat(16)),'ぬ'.repeat(16));
  for (const name of ['ぬ'.repeat(17),'<script>','ＡＤＭＩＮ','A\u200dB','A\nB','']) assert.equal(playerName(name),null);
  const row=(codepoint,mode,clearTick)=>({codepoint,mode,clearTick});
  assert.deepEqual(compareBests([row(65,'boost',1),row(65,'normal',3),row(66,'normal',1)],
    [row(65,'boost',2),row(65,'normal',2),row(66,'normal',1),row(67,'normal',1)]),
    {ahead:1,behind:1,tied:1,letters:['A','B']});
});

test('title holds use database time and survive ties, interruption, recovery and moderation',async()=>{
  const db=new PGlite();
  const scalar=async(sql,params=[])=>Object.values((await db.query(sql,params)).rows[0]||{})[0];
  const epoch=Date.parse('2026-12-06T00:00:00Z');
  const iso=seconds=>new Date(epoch+seconds*1000).toISOString();
  const date=seconds=>scalar("select set_config('moji.test_clock',$1,false)",[iso(seconds)]);
  const auth=Array.from({length:3},()=>crypto.randomUUID());
  const season='test-rules';
  try {
    await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);');
    for (const migration of ['20261204000100_world_ranking','20261205000100_daily_ranking','20261206000100_competitors']) {
      await db.exec(await readFile(new URL('../supabase/migrations/'+migration+'.sql',import.meta.url),'utf8'));
    }
    await db.exec("create or replace function public.competitor_now() returns timestamptz language sql volatile as $$ select current_setting('moji.test_clock')::timestamptz $$;");
    for (const id of auth) await db.query('insert into auth.users values($1)',[id]);
    const [a,b]=await Promise.all(auth.slice(0,2).map(id=>scalar("select public.ranking_register($1,'同名')",[id])));
    const submit=async(account,letter,ticks,board=season,mode='boost')=>{
      const submission=crypto.randomUUID();
      const result=await scalar("select public.ranking_submit($1,$2,$3,$4,$5,1,'[]',$6)",
        [auth[account],board,letter.charCodeAt(0),mode,ticks,submission]);
      return {submission,result};
    };
    const awards=async()=> (await db.query('select player_id,codepoint,awarded_at from public.competitor_titles order by codepoint,player_id')).rows;
    const due=()=>scalar('select public.competitor_award_due($1)',[season]);
    await date(0);
    await submit(0,'A',100);await submit(0,'B',100);await submit(0,'C',100);
    await date(10);
    await submit(0,'A',90);
    await submit(1,'A',90);
    await date(20);
    await submit(0,'G',100);await submit(1,'G',100);
    await date(30);
    await submit(0,'G',90); // A tied holder becomes the sole leader without restarting its own clock.
    const hash='a'.repeat(64);
    await scalar('select public.ranking_issue_recovery($1,$2)',[auth[0],hash]);
    assert.equal(await scalar('select public.ranking_restore($1,$2,$3)',[auth[2],a,hash]),true);
    await date(86399);
    await submit(1,'B',90);
    await due();
    assert.equal((await awards()).length,0);
    await date(86400);
    assert.equal(await due(),2);
    let earned=await awards();
    assert(earned.every(row=>row.player_id===a && row.awarded_at.toISOString()===iso(86400)));
    assert.deepEqual(earned.map(row=>row.codepoint),[65,67]);
    assert.equal(await due(),0);
    await date(86401);
    const invalid=await submit(1,'C',90);
    const own=await scalar('select public.competitor_profile($1,null,$2)',[season,auth[2]]);
    assert.equal(own.id,a);
    assert.equal(own.holds.find(row=>row.codepoint===65).at,'2026-12-06T00:00:00+00:00');
    await date(86470);
    assert.equal(await due(),2);
    assert((await awards()).some(row=>row.player_id===b && row.codepoint===65 && row.awarded_at.toISOString()===iso(86410)));
    assert((await awards()).some(row=>row.player_id===a && row.codepoint===71 && row.awarded_at.toISOString()===iso(86420)));
    assert.equal(await scalar('select public.competitor_invalidate($1)',[invalid.submission]),true);
    assert((await awards()).some(row=>row.player_id===a && row.codepoint===67));
    await date(90000);
    const fabricated=await submit(2,'D',100);
    await date(176401);await due();
    assert((await awards()).some(row=>row.codepoint===68));
    assert.equal(await scalar('select public.competitor_invalidate($1)',[fabricated.submission]),true);
    assert(!(await awards()).some(row=>row.codepoint===68));
    await submit(2,'E',100);
    const late=await submit(2,'F',100);
    await date(262803);
    await submit(1,'F',90);
    assert((await awards()).some(row=>row.player_id===a && row.codepoint===70 && row.awarded_at.toISOString()===iso(262801)));
    assert(late.result);
    await submit(2,'H',100);
    await scalar('select public.competitor_close_season($1)',[season]);
    assert.equal((await submit(2,'H',90)).result,null);
    await submit(2,'H',100,'next-rules');
    await date(262805);
    assert.equal(await scalar("select public.competitor_award_due('next-rules')"),0);
    assert((await awards()).some(row=>row.codepoint===69));
    assert(!(await awards()).some(row=>row.codepoint===72));
    assert.equal(await scalar("select has_function_privilege('anon','public.competitor_profile(text,uuid,uuid)','EXECUTE')"),false);
    assert.equal(await scalar("select has_table_privilege('authenticated','public.competitor_rivals','SELECT')"),false);
  } finally {await db.close();}
});

test('JST rollover, complete rotation, and daily sharing', () => {
  const start = Date.parse('2026-12-04T15:00:00Z');
  assert.equal(challengeAt(start-1),null);
  assert.equal(challengeAt(start).date,'2026-12-05');
  const day = 86_400_000;
  const rotation = Array.from({length:240},(_,i)=>challengeAt(start+i*day).letter);
  assert.equal(new Set(rotation).size,240);
  const terrain = /^[\u3041-\u3096\u30a1-\u30faーA-Za-z0-9※]$/u;
  assert(rotation.every(letter=>terrain.test(letter)));
  assert.equal(challengeAt(start+240*day).letter,rotation[0]);
  assert.equal(challengeAt(start+day-1).date,'2026-12-05');
  assert.equal(challengeAt(start+day).date,'2026-12-06');
  assert.equal(challengeForDate('2027-02-30'),null);
  const record = {letter:rotation[0],mode:'boost',clearTime:10,dailyDate:'2026-12-05'};
  const share = makeShare(record,true,2,4);
  assert.match(share.text,/2026-12-05/);
  assert.equal(share.dailyPlace,'デイリー 4 位');
  assert.equal(makeShare(record,true).dailyPlace,'');
  assert.deepEqual(readChallenge(share.url),{letter:record.letter,mode:'boost',dailyDate:record.dailyDate});
});

test('Worker, PostgreSQL and terrain replay without external services', async () => {
  const db = new PGlite();
  const fetchBefore = globalThis.fetch;
  const cachesBefore = globalThis.caches;
  const originalDateNow = Date.now;
  const tokens = Object.fromEntries(['first','second','third','fourth'].map(key=>[key,crypto.randomUUID()]));
  try {
    await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);');
    await db.exec(await readFile(new URL('../supabase/migrations/20261204000100_world_ranking.sql',import.meta.url),'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261205000100_daily_ranking.sql',import.meta.url),'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261206000100_competitors.sql',import.meta.url),'utf8'));
    for (const id of Object.values(tokens)) await db.query('insert into auth.users values ($1)',[id]);
    const publishableKey='sb_publishable_local_fixture';
    const secretKey='sb_secret_local_fixture';
    globalThis.fetch = async (url, options) => {
      const path = new URL(url).pathname;
      if (path === '/auth/v1/user') {
        assert.equal(options.headers.apikey,publishableKey);
        assert.match(options.headers.Authorization,/^Bearer /);
        const id = tokens[options.headers.Authorization.slice(7)];
        return id ? Response.json({id}) : Response.json({}, {status:401});
      }
      assert.equal(options.headers.apikey,secretKey);
      assert.equal(options.headers.Authorization,undefined);
      assert.match(path,/^\/rest\/v1\/rpc\/(?:ranking_(?:register|issue_recovery|restore|board|submit|daily_participants|daily_board|submit_daily)|competitor_(?:profile|settings|rival|replay|award_due))$/);
      const params = Object.entries(JSON.parse(options.body));
      const args = params.map(([key],i)=>key+' => $'+(i+1)).join(',');
      const {rows} = await db.query('select public.'+path.split('/').at(-1)+'('+args+') as result',
        params.map(([key,value])=>key==='p_inputs'?JSON.stringify(value):value));
      return Response.json(rows[0].result);
    };
    globalThis.caches = {default:{match:async()=>undefined,put:async()=>{}}};
    const allow = {limit:async()=>({success:true})};
    const terrain = await readFile(new URL('../terrain/noto-jp-bold-v1/49.bin',import.meta.url));
    const env = {
      SUPABASE_URL:'https://database.test',SUPABASE_PUBLISHABLE_KEY:publishableKey,SUPABASE_SECRET_KEY:secretKey,
      GAME_ORIGIN:'https://game.test',READ_LIMIT:allow,WRITE_IP_LIMIT:allow,
      WRITE_PLAYER_LIMIT:allow,REGISTER_LIMIT:allow,RECOVERY_LIMIT:allow,
      TERRAIN_ASSETS:{fetch:async request=>{
        assert.equal(new URL(request.url).pathname,'/noto-jp-bold-v1/49.bin');
        return new Response(terrain);
      }}
    };
    const ctx = {waitUntil:promise=>promise};
    const endpoint = async (path, account, body) => {
      const headers = {Origin:env.GAME_ORIGIN};
      if (account) headers.Authorization = 'Bearer '+account;
      if (body) headers['Content-Type'] = 'application/json';
      const response = await worker.fetch(new Request('https://worker.test'+path,{
        headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined
      }),env,ctx);
      return {status:response.status,data:await response.json()};
    };
    const register = async account => {
      const response = await endpoint('/v1/players',account,{name:'Test '+account});
      assert.equal(response.status,200);
      return response.data.playerId;
    };
    const fixture = {
      gameVersion:'0.0.45',runMode:'time-attack',startTick:0,physicsVersion:'moji-physics-341-v1',terrainVersion:'noto-jp-bold-v1',timingVersion:'fixed-240-v1',
      rulesVersion:'speed110-v2',letter:'I',mode:'normal',clearTick:2205,clearTime:2205/240,tickRate:240,
      coverage:1,inputs:[[49,'turn'],[64,'turn'],[73,'jump'],[87,'twirl'],[106,'jump'],[481,'spin']]
    };
    const submit = (account,overrides={}) => endpoint('/v1/runs',account,
      {...fixture,submissionId:crypto.randomUUID(),...overrides});
    const playerId = await register('first');
    assert.notEqual(playerId,tokens.first);
    const otherId = await register('second');
    assert.equal((await submit('first',{playerId:otherId})).data.rank,1);
    assert.equal((await submit('second',{gameVersion:'0.0.42',physicsVersion:undefined})).data.rank,1);
    assert.equal((await submit('second',{practice:true})).data.error,'unranked_run');
    assert.equal((await submit('second',{runMode:'practice'})).data.error,'unranked_run');
    assert.equal((await submit('second',{startTick:30})).data.error,'unranked_run');
    assert.equal((await submit('second',{runMode:undefined,startTick:undefined})).data.error,'unranked_run');
    assert.equal((await submit('second',{gameVersion:'0.0.41',rulesVersion:undefined})).status,400);
    assert.equal((await submit('second',{rulesVersion:'old'})).status,400);
    const oldSeason = 'noto-jp-bold-v1:fixed-240-v1';
    await db.query("insert into public.ranking_bests(player_id,season,codepoint,mode,clear_tick,coverage,inputs,submission_id) values($1,$2,73,'normal',100,1,'[]',$3)",
      [otherId,oldSeason,crypto.randomUUID()]);
    const board = '/v1/rankings?letter=I&mode=normal';
    const original = await endpoint(board,'first');
    assert.equal(original.data.participants,2);
    assert.deepEqual(original.data.entries.map(row=>row.rank),[1,1]);
    assert.equal(original.data.mine.rank,1);
    assert(original.data.entries.some(row=>row.playerId===playerId));
    assert.equal((await endpoint('/v1/players','third',{name:'<b>test</b>'})).status,400);
    const privatePath='/v1/profile';
    assert.equal((await endpoint(privatePath,'first',{name:'競技者9',favorites:['ぬ','A']})).status,200);
    assert.equal((await endpoint(privatePath,'first',{name:'競技者8'})).status,429);
    assert.equal((await endpoint(privatePath,'first',{title:{letter:'I',mode:'normal'}})).status,409);
    assert.equal((await endpoint('/v1/rivals','first',{playerId:otherId,add:true})).status,200);
    const own=(await endpoint(privatePath,'first')).data;
    const publicly=(await endpoint(privatePath+'?playerId='+playerId)).data;
    assert.equal(publicly.name,'競技者9');
    assert.equal(own.rivals[0].id,otherId);
    assert.deepEqual(own.favorites,[12396,65]);
    assert(!('favorites' in publicly || 'rivals' in publicly || 'recovery_hash' in publicly || 'auth_user_id' in publicly));
    assert.equal((await endpoint('/v1/replays?playerId='+playerId+'&letter=I&mode=normal')).data.clearTick,fixture.clearTick);
    assert.equal((await submit('first',{clearTick:2204,clearTime:2204/240})).status,422);
    assert.equal((await submit('first',{clearTick:2341,clearTime:2341/240})).status,422);
    assert.equal((await submit('first',{terrainVersion:'old'})).status,400);

    const issued = await endpoint('/v1/recovery/issue','first',{});
    assert.equal(issued.status,200);
    assert.equal(issued.data.playerId,playerId);
    assert.match(issued.data.recoveryCode,/^[0-9a-f]{64}$/);
    const hashes = await db.query('select recovery_hash from public.ranking_players where id=$1',[playerId]);
    assert.notEqual(hashes.rows[0].recovery_hash,issued.data.recoveryCode);
    const restore = (account,data) => endpoint('/v1/recovery/restore',account,data);
    assert.equal((await restore('third',{...issued.data,recoveryCode:'0'.repeat(64)})).status,403);
    assert.equal((await restore('third',{...issued.data,playerId:otherId})).status,403);
    assert.equal((await restore('second',issued.data)).status,403);
    assert.equal((await restore('third',issued.data)).status,200);
    const renamedBoard=await endpoint(board,'third');
    assert.deepEqual(renamedBoard.data.mine,original.data.mine);
    assert.equal((await endpoint(privatePath,'third')).data.rivals[0].id,otherId);
    assert.equal((await endpoint(privatePath,'first')).status,404);
    assert.equal((await endpoint(board,'first')).data.mine,null);
    assert.equal((await submit('first')).status,409);
    assert.equal((await endpoint('/v1/recovery/issue','first',{})).status,409);
    const rotated = await endpoint('/v1/recovery/issue','third',{});
    assert.equal(rotated.data.playerId,playerId);
    assert.equal((await restore('fourth',issued.data)).status,403);
    assert.equal((await restore('fourth',rotated.data)).status,200);
    assert.deepEqual(await endpoint(board,'fourth'),renamedBoard);

    const day = 86_400_000;
    const epoch = Date.parse('2026-12-04T15:00:00Z');
    const firstI = Array.from({length:240},(_,i)=>epoch+i*day).find(t=>challengeAt(t).letter==='I');
    Date.now = () => firstI+day-1;
    const active = (await endpoint('/v1/daily')).data;
    assert.deepEqual(active,{...challengeAt(Date.now()),participants:0});
    const dailyDate = active.date;
    const dailyBoard = '/v1/daily/rankings?date='+dailyDate+'&mode=normal';
    const eligible = {dailyDate};
    assert.equal((await submit('fourth',eligible)).data.daily.rank,1);
    assert.equal((await submit('second',eligible)).data.daily.rank,1);
    const results = await endpoint(dailyBoard,'fourth');
    assert.equal(results.data.participants,2);
    assert.deepEqual(results.data.entries.map(x=>x.rank),[1,1]);
    const slowerInputs = [...fixture.inputs,[600,'turn'],[900,'turn']];
    const slower = replay(await new Response(terrain).arrayBuffer(),'normal',slowerInputs,28800);
    assert(slower.clearTick>fixture.clearTick);
    assert.equal((await submit('fourth',{...eligible,...slower,clearTime:slower.clearTick/240,
      inputs:slowerInputs})).data.daily.clearTick,fixture.clearTick);
    const boost = replay(await new Response(terrain).arrayBuffer(),'boost',[],28800);
    assert.equal((await submit('fourth',{...eligible,...boost,clearTime:boost.clearTick/240,
      mode:'boost',inputs:[]})).data.daily.rank,1);
    assert.equal((await endpoint('/v1/daily')).data.participants,2);
    assert.equal((await endpoint(dailyBoard.replace('normal','boost'))).data.participants,1);
    Date.now = () => firstI+day;
    assert.notEqual((await endpoint('/v1/daily')).data.letter,'I');
    assert.equal((await submit('second',{...eligible,mode:'boost',...boost,clearTime:boost.clearTick/240,inputs:[]})).data.daily,undefined);
    const worldAfterMidnight = await endpoint(board.replace('normal','boost'),'second');
    assert.equal(worldAfterMidnight.data.mine.clearTick,boost.clearTick);
    assert.equal((await endpoint(dailyBoard.replace('normal','boost'),'second')).data.mine,null);
    assert.deepEqual(await endpoint(dailyBoard,'fourth'),results);
    assert.equal((await endpoint('/v1/daily/rankings?date=2099-12-05&mode=normal')).status,400);
    env.RANKING_PAUSED = 'true';
    assert.deepEqual(await endpoint(board),{status:503,data:{error:'ranking_paused'}});
    assert.equal((await submit('fourth')).status,503);
    env.RANKING_PAUSED = 'false';
    assert.equal((await endpoint(board,'fourth')).status,200);
    env.RANKING_TEST_AUTH=tokens.fourth;
    assert.equal((await endpoint(board)).status,401);
    assert.equal((await submit('second')).status,403);
    assert.equal((await endpoint(board,'fourth')).status,200);
    delete env.RANKING_TEST_AUTH;

    await db.exec('set role authenticated');
    await assert.rejects(db.query('select recovery_hash from public.ranking_players'),/permission denied/);
    await assert.rejects(db.query("select public.ranking_restore(null,null,'')"),/permission denied/);
  } finally {
    globalThis.fetch = fetchBefore;
    globalThis.caches = cachesBefore;
    Date.now = originalDateNow;
    await db.close();
  }
});
