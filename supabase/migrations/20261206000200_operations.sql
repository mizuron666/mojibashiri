create table public.operator_visitors (
  browser text primary key, first_seen timestamptz not null, last_seen timestamptz not null,
  state text not null, source text not null, device text not null
);
create index operator_visitors_live on public.operator_visitors(last_seen desc);
create table public.operator_presence (
  tab uuid primary key, browser text not null, last_seen timestamptz not null, state text not null
);
create index operator_presence_live on public.operator_presence(last_seen);
alter table public.ranking_players add column registered_at timestamptz;
alter table public.ranking_players alter column registered_at set default clock_timestamp();
create index operator_registered_at on public.ranking_players(registered_at);
create table public.operator_activity (
  day date not null, browser text not null, played boolean not null default false, source text not null,
  primary key(day,browser)
);
create index operator_activity_retention on public.operator_activity(browser,day);
create table public.operator_hourly (
  hour timestamptz not null, browser text not null, played boolean not null default false, primary key(hour,browser)
);
create table public.operator_events (
  id uuid primary key, at timestamptz not null, browser text not null, kind text not null,
  codepoint integer, mode text, tick integer, coverage double precision, ghost text, turn_mode text,
  pb boolean not null, daily boolean not null
);
create index operator_events_report on public.operator_events(at,codepoint,mode);
create table public.operator_peaks (
  day date primary key, site integer not null, playing integer not null
);
create table public.operator_control (
  singleton boolean primary key check(singleton), paused boolean not null default false,
  notice text not null default '', last_cron timestamptz, usage_snapshot jsonb
);
insert into public.operator_control(singleton) values(true);
create table public.operator_restrictions (
  player uuid primary key references public.ranking_players(id) on delete cascade
);
create table public.operator_audit (
  id bigint generated always as identity primary key, at timestamptz not null default clock_timestamp(),
  actor uuid not null, action text not null, target text, reason text not null,
  before_value jsonb, after_value jsonb
);

do $$
declare rel text;
begin
  foreach rel in array array['visitors','presence','activity','hourly','events','peaks','control','restrictions','audit'] loop
    execute format('alter table public.operator_%I enable row level security',rel);
    execute format('revoke all on public.operator_%I from public,anon,authenticated',rel);
    execute format('grant select,insert,update,delete on public.operator_%I to service_role',rel);
  end loop;
end;
$$;
revoke update,delete,truncate on public.operator_audit from service_role;

create function public.operator_ingest(p_browser text,p_tab uuid,p_state text,p_source text,p_device text,p_events jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare stamp timestamptz:=clock_timestamp(); day_jst date:=(stamp at time zone 'Asia/Tokyo')::date;
  hour_jst timestamptz:=date_trunc('hour',stamp,'Asia/Tokyo'); played_now boolean;
begin
  if p_browser !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_events)<>'array' or jsonb_array_length(p_events)>20 then return; end if;
  played_now:=p_state='running' or exists(select 1 from jsonb_array_elements(p_events) e where e->>'kind' in ('start','clear'));
  insert into public.operator_visitors values(p_browser,stamp,stamp,p_state,p_source,p_device)
    on conflict(browser) do update set last_seen=excluded.last_seen,state=excluded.state;
  if p_state='hidden' then
    delete from public.operator_presence where tab=p_tab and browser=p_browser;
  else
    insert into public.operator_presence values(p_tab,p_browser,stamp,p_state)
      on conflict(tab) do update set last_seen=excluded.last_seen,state=excluded.state
      where operator_presence.browser=excluded.browser;
  end if;
  insert into public.operator_activity values(day_jst,p_browser,played_now,p_source)
    on conflict(day,browser) do update set played=true where excluded.played and not operator_activity.played;
  insert into public.operator_hourly values(hour_jst,p_browser,played_now)
    on conflict(hour,browser) do update set played=true where excluded.played and not operator_hourly.played;
  insert into public.operator_events
    select e.id,stamp,p_browser,e.kind,e.cp,e.mode,e.tick,e.coverage,e.ghost,e.turn,
      coalesce(e.pb,false),coalesce(e.daily,false)
    from jsonb_to_recordset(p_events) as e(id uuid,kind text,cp integer,mode text,tick integer,coverage double precision,ghost text,turn text,pb boolean,daily boolean)
    on conflict(id) do nothing;
end;
$$;

create function public.operator_gate(p_auth uuid)
returns text language sql stable security invoker set search_path='' as $$
  select case when exists(select 1 from public.operator_restrictions r join public.ranking_players p on p.id=r.player
    where p.auth_user_id=p_auth) then 'restricted' when paused then 'paused' else 'ok' end
  from public.operator_control where singleton;
$$;

create function public.operator_notice()
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('notice',notice) from public.operator_control where singleton;
$$;

alter function public.ranking_submit(uuid,text,integer,text,integer,double precision,jsonb,uuid) rename to ranking_submit_guarded_core;
create function public.ranking_submit(p_auth uuid,p_season text,p_codepoint integer,p_mode text,p_tick integer,
  p_coverage double precision,p_inputs jsonb,p_submission uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from public.operator_control where singleton for share;
  if public.operator_gate(p_auth)<>'ok' then return null; end if;
  return public.ranking_submit_guarded_core(p_auth,p_season,p_codepoint,p_mode,p_tick,p_coverage,p_inputs,p_submission);
end;
$$;
revoke execute on function public.ranking_submit(uuid,text,integer,text,integer,double precision,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.ranking_submit(uuid,text,integer,text,integer,double precision,jsonb,uuid) to service_role;

create function public.operator_tick()
returns void language plpgsql security invoker set search_path='' as $$
declare stamp timestamptz:=clock_timestamp(); today date:=(stamp at time zone 'Asia/Tokyo')::date;
begin
  insert into public.operator_peaks select today,count(distinct browser),count(distinct browser) filter(where state='running')
    from public.operator_presence where last_seen>=stamp-interval '105 seconds'
    on conflict(day) do update set site=greatest(operator_peaks.site,excluded.site),
      playing=greatest(operator_peaks.playing,excluded.playing);
  update public.operator_control set last_cron=stamp where singleton;
  delete from public.operator_presence where last_seen<stamp-interval '105 seconds';
  if extract(hour from stamp at time zone 'Asia/Tokyo')=4 and extract(minute from stamp)<5 then
    delete from public.operator_events where at<stamp-interval '35 days';
    delete from public.operator_hourly where hour<stamp-interval '35 days';
    delete from public.operator_activity where day<today-90;
    delete from public.operator_visitors where last_seen<stamp-interval '365 days';
  end if;
end;
$$;

create function public.operator_action(p_actor uuid,p_kind text,p_target text,p_reason text,p_value jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare previous jsonb; next_value jsonb:=p_value; target_id uuid;
begin
  if p_actor is null or length(trim(p_reason)) not between 3 and 250 then return jsonb_build_object('ok',false); end if;
  if p_kind in ('invalidate','rename','restrict') then target_id:=p_target::uuid; end if;
  case p_kind
  when 'invalidate' then
    select jsonb_build_object('player',player_id,'clearTick',clear_tick,'season',season,'codepoint',codepoint,'mode',mode)
      into previous from public.competitor_events where submission_id=target_id and invalidated_at is null;
    if not public.competitor_invalidate(target_id) then return jsonb_build_object('ok',false); end if;
    next_value:='{"invalidated":true}'::jsonb;
  when 'rename' then
    select to_jsonb(display_name) into previous from public.ranking_players where id=target_id for no key update;
    if not found then return jsonb_build_object('ok',false); end if;
    update public.ranking_players set display_name=p_value#>>'{}',renamed_at=clock_timestamp() where id=target_id;
  when 'restrict' then
    perform 1 from public.ranking_players where id=target_id for no key update;
    if not found then return jsonb_build_object('ok',false); end if;
    select to_jsonb(exists(select 1 from public.operator_restrictions where player=target_id)) into previous;
    if p_value='true' then insert into public.operator_restrictions values(target_id) on conflict do nothing;
    else delete from public.operator_restrictions where player=target_id; end if;
  when 'pause' then
    select to_jsonb(paused) into previous from public.operator_control where singleton for update;
    update public.operator_control set paused=p_value='true' where singleton;
  when 'notice' then
    select to_jsonb(notice) into previous from public.operator_control where singleton for update;
    update public.operator_control set notice=p_value#>>'{}' where singleton;
  when 'usage' then
    select usage_snapshot into previous from public.operator_control where singleton for update;
    update public.operator_control set usage_snapshot=p_value where singleton;
  else return jsonb_build_object('ok',false);
  end case;
  insert into public.operator_audit(actor,action,target,reason,before_value,after_value)
    values(p_actor,p_kind,p_target,p_reason,previous,next_value);
  return jsonb_build_object('ok',true);
end;
$$;

create function public.operator_find(p_season text,p_query text)
returns jsonb language sql security invoker set search_path='' as $$
  select coalesce(jsonb_agg(entry),'[]') from (
    select public.competitor_profile(p_season,p.id,null) || jsonb_build_object('restricted',
      exists(select 1 from public.operator_restrictions r where r.player=p.id),'submissions',
      coalesce((select jsonb_agg(jsonb_build_object('id',b.submission_id,'tick',b.clear_tick,'cp',b.codepoint,'mode',b.mode))
        from public.ranking_bests b where b.player_id=p.id and b.season=p_season),'[]')) as entry
    from public.ranking_players p where p.id::text=lower(p_query) or strpos(lower(p.display_name),lower(p_query))>0
    order by p.display_name,p.id limit 20
  ) results;
$$;

create function public.operator_report(p_season text,p_period text,p_from date,p_to date,p_codepoint integer,p_mode text)
returns jsonb language sql security invoker set search_path='' as $$
with clock as (select now() as stamp,(now() at time zone 'Asia/Tokyo')::date as today),
bounds as (
  select stamp,today,case p_period when 'yesterday' then today-1 when 'week' then today-6 when 'month' then today-29
    when 'all' then date '2000-01-01' when 'range' then p_from else today end as first_day,
    case p_period when 'yesterday' then today-1 when 'range' then p_to else today end as last_day from clock
), visits as (
  select a.browser,bool_or(a.played) as played from public.operator_activity a,bounds b
  where a.day between b.first_day and b.last_day group by a.browser
), events as materialized (
  select e.* from public.operator_events e,bounds b
  where e.at >= (b.first_day::timestamp at time zone 'Asia/Tokyo') and e.at < ((b.last_day+1)::timestamp at time zone 'Asia/Tokyo')
    and (p_codepoint is null or e.codepoint=p_codepoint) and (p_mode='all' or e.mode=p_mode)
), cohorts as (
  select a.device,a.source,a.browser,(a.first_seen at time zone 'Asia/Tokyo')::date as first_day
  from public.operator_visitors a,bounds b where (a.first_seen at time zone 'Asia/Tokyo')::date between b.first_day and b.last_day
), glyphs as (
  select codepoint as cp,count(distinct browser) filter(where kind='start') as players,
    count(*) filter(where kind='start') as starts,count(distinct browser) filter(where kind='clear') as finishers,
    count(*) filter(where kind='clear') as clears,count(*) filter(where kind='clear' and pb) as pbs,
    count(*) filter(where kind='start' and ghost is not null) as ghosts,count(*) filter(where kind='replay') as replays,
    avg(tick)/240 as mean_seconds,percentile_cont(.5) within group(order by tick)/240 as median_seconds,avg(coverage) as coverage
  from events where codepoint is not null group by codepoint
), verified as (
  select e.*,min(clear_tick) over(partition by codepoint,mode order by event_id rows between unbounded preceding and 1 preceding) prior
  from public.competitor_events e where e.season=p_season and e.invalidated_at is null
), official as (
  select v.* from verified v,bounds b where (v.accepted_at at time zone 'Asia/Tokyo')::date between b.first_day and b.last_day
    and (p_codepoint is null or codepoint=p_codepoint) and (p_mode='all' or mode=p_mode) and (prior is null or clear_tick<prior)
), trend as (
  select e.codepoint cp,
    count(distinct e.browser) filter(where e.at>=b.today::timestamp at time zone 'Asia/Tokyo') as day_players,
    count(distinct e.browser) filter(where e.at<(b.today::timestamp at time zone 'Asia/Tokyo')
      and e.at>=(b.today-1)::timestamp at time zone 'Asia/Tokyo') as prior_day,
    count(distinct e.browser) filter(where e.at>=(b.today-6)::timestamp at time zone 'Asia/Tokyo') as week_players,
    count(distinct e.browser) filter(where e.at<(b.today-6)::timestamp at time zone 'Asia/Tokyo') as prior_week
  from public.operator_events e,bounds b where e.kind='start' and e.codepoint is not null
    and e.at>=(b.today-13)::timestamp at time zone 'Asia/Tokyo'
    and (p_codepoint is null or e.codepoint=p_codepoint) and (p_mode='all' or e.mode=p_mode) group by e.codepoint
), glyph_records as (select codepoint cp,count(*) world_updates from official group by codepoint),
glyph_titles as (
  select t.codepoint cp,count(distinct t.player_id) titles from public.competitor_titles t,bounds b
  where (t.awarded_at at time zone 'Asia/Tokyo')::date between b.first_day and b.last_day
    and (p_codepoint is null or t.codepoint=p_codepoint) and (p_mode='all' or t.mode=p_mode) group by t.codepoint
), glyph_report as (
  select cp,g.players,g.starts,g.finishers,g.clears,g.pbs,g.ghosts,g.replays,g.mean_seconds,g.median_seconds,g.coverage,
    t.day_players,t.prior_day,t.week_players,t.prior_week,w.world_updates,a.titles
  from glyphs g full join trend t using(cp) full join glyph_records w using(cp) full join glyph_titles a using(cp)
)
select jsonb_build_object(
  'from',b.first_day,'to',b.last_day,'clock',b.stamp,
  'dbBytes',pg_database_size(current_database()),
  'live',(select jsonb_build_object('site',count(distinct browser),'playing',count(distinct browser) filter(where state='running'),
    'lobby',count(distinct browser) filter(where state='lobby'),'ranking',count(distinct browser) filter(where state='ranking'),
    'replay',count(distinct browser) filter(where state='replay')) from public.operator_presence
    where last_seen>=b.stamp-interval '105 seconds'),
  'visits',(select count(*) from visits),'players',(select count(*) from visits where played),
  'newVisitors',(select count(*) from cohorts),
  'returningPlayers',(select count(*) from visits v join public.operator_visitors a using(browser)
    where v.played and (a.first_seen at time zone 'Asia/Tokyo')::date<b.first_day),
  'uniqueRetained',(select count(*) from public.operator_visitors),
  'registrations',(select count(*) from public.ranking_players),
  'newRegistrations',(select count(*) from public.ranking_players p
    where (p.registered_at at time zone 'Asia/Tokyo')::date between b.first_day and b.last_day),
  'peak',(select jsonb_build_object('site',max(site),'playing',max(playing))
    from public.operator_peaks where day between b.first_day and b.last_day),
  'hours',(select coalesce(jsonb_agg(h order by h.hour),'[]') from (
    select hour,count(*) visits,count(*) filter(where played) players from public.operator_hourly
    where hour>=greatest(b.first_day,b.today-34)::timestamp at time zone 'Asia/Tokyo'
      and hour<(b.last_day+1)::timestamp at time zone 'Asia/Tokyo' group by hour) h),
  'retention',(select jsonb_agg(r order by r.days) from (
    select days,count(*) filter(where c.first_day+days<b.today) eligible,
      count(*) filter(where c.first_day+days<b.today and a.browser is not null) returned
    from unnest(array[1,3,7,30]) days left join cohorts c on true
    left join public.operator_activity a on a.day=c.first_day+days and a.browser=c.browser
    group by days) r),
  'funnel',(select coalesce(jsonb_object_agg(kind,n),'{}') from (select kind,count(distinct browser) n from events group by kind) f),
  'features',(select coalesce(jsonb_agg(f),'[]') from (
    select kind,mode,ghost,turn_mode,count(*) as total,count(distinct browser) as browsers from events group by kind,mode,ghost,turn_mode) f),
  'sources',(select coalesce(jsonb_agg(s),'[]') from (
    select a.source,count(distinct a.browser) visits,count(distinct a.browser) filter(where a.played) players
    from public.operator_activity a where a.day between b.first_day and b.last_day group by a.source) s),
  'devices',(select coalesce(jsonb_agg(d),'[]') from (
    select v.device,count(*) total from visits join public.operator_visitors v using(browser) group by v.device) d),
  'glyphs',(select coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(g)) order by g.players desc nulls last,g.cp),'[]') from glyph_report g),
  'glyphSeries',(select coalesce(jsonb_agg(t order by t.day),'[]') from (
    select (at at time zone 'Asia/Tokyo')::date as day,count(distinct browser) players
    from events where kind='start' and p_codepoint is not null group by 1) t),
  'totals',(select jsonb_build_object('starts',count(*) filter(where kind='start'),'clears',count(*) filter(where kind='clear'),
    'pbs',count(*) filter(where kind='clear' and pb),'dailyStarts',count(*) filter(where kind='start' and daily),
    'dailyPlayers',count(distinct browser) filter(where kind='start' and daily)) from events),
  'worldUpdates',(select count(*) from official),
  'worldHistory',(select coalesce(jsonb_agg(r),'[]') from (
    select codepoint,mode,clear_tick,player_id,accepted_at from official order by accepted_at desc limit 50) r),
  'worldLeaders',(select coalesce(jsonb_agg(r),'[]') from (
    select h.codepoint,h.mode,h.player_id,h.started_at,h.due_at,p.display_name,t.clear_tick,
      a.awarded_at from public.competitor_holds h join public.ranking_players p on p.id=h.player_id
      join public.ranking_bests t on (t.season,t.codepoint,t.mode,t.player_id)=(h.season,h.codepoint,h.mode,h.player_id)
      left join public.competitor_titles a on (a.player_id,a.codepoint,a.mode)=(h.player_id,h.codepoint,h.mode)
    where h.season=p_season and h.ended_at is null and (p_codepoint is null or h.codepoint=p_codepoint)
      and (p_mode='all' or h.mode=p_mode) order by h.due_at limit 100) r),
  'leadingPlayers',(select count(distinct player_id) from public.competitor_holds where season=p_season and ended_at is null),
  'titlesTotal',(select count(*) from public.competitor_titles),
  'titlesPeriod',(select count(*) from public.competitor_titles where (awarded_at at time zone 'Asia/Tokyo')::date between b.first_day and b.last_day),
  'titleHistory',(select coalesce(jsonb_agg(r),'[]') from (
    select * from public.competitor_titles order by awarded_at desc limit 50) r),
  'emptyBoards',480-(select count(distinct (codepoint,mode)) from public.ranking_bests where season=p_season),
  'emptyTitles',480-(select count(distinct (codepoint,mode)) from public.competitor_titles),
  'controls',(select to_jsonb(c)-'singleton' from public.operator_control c where c.singleton),
  'audit',(select coalesce(jsonb_agg(r),'[]') from (select * from public.operator_audit order by id desc limit 50) r)
) from bounds b;
$$;

revoke execute on function public.operator_ingest(text,uuid,text,text,text,jsonb),public.operator_gate(uuid),public.operator_tick(),
  public.operator_action(uuid,text,text,text,jsonb),public.operator_find(text,text),public.operator_report(text,text,date,date,integer,text),public.operator_notice()
  from public,anon,authenticated;
grant execute on function public.operator_ingest(text,uuid,text,text,text,jsonb),public.operator_gate(uuid),public.operator_tick(),
  public.operator_action(uuid,text,text,text,jsonb),public.operator_find(text,text),public.operator_report(text,text,date,date,integer,text),public.operator_notice()
  to service_role;
