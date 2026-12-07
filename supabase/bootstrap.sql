-- 文字走り Ver.0.0.47 / 新規Supabaseプロジェクト専用
-- このファイル全体を SQL Editor に貼り付け、postgres で一度だけ実行する。
-- 既存プロジェクトの更新には supabase/migrations の個別ファイルを使用する。
begin;

do $bootstrap$
begin
  if to_regclass('auth.users') is null then
    raise exception 'Run this file in the target Supabase project SQL Editor.';
  end if;
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname ~ '^(ranking|competitor|operator)_'
  ) or exists (
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname ~ '^(ranking|competitor|operator)_'
  ) then
    raise exception 'Mojibashiri objects already exist. Use the verification query or migrations.';
  end if;
end
$bootstrap$;

-- 20261204000100_world_ranking.sql
create table public.ranking_players (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique references auth.users(id) on delete set null,
  display_name text not null check (char_length(display_name) between 1 and 20),
  recovery_hash text check (recovery_hash ~ '^[0-9a-f]{64}$')
);

create table public.ranking_bests (
  player_id uuid not null references public.ranking_players(id) on delete cascade,
  season text not null,
  codepoint integer not null,
  mode text not null check (mode in ('normal', 'boost')),
  clear_tick integer not null check (clear_tick > 0),
  coverage double precision not null check (coverage between 0.7 and 1.0000001),
  inputs jsonb not null check (jsonb_typeof(inputs) = 'array'),
  submission_id uuid not null,
  prior_rank bigint,
  primary key (season, codepoint, mode, player_id)
);

create index ranking_bests_board on public.ranking_bests
  (season, codepoint, mode, clear_tick, player_id);

alter table public.ranking_players enable row level security;
alter table public.ranking_bests enable row level security;
revoke all on public.ranking_players, public.ranking_bests from public, anon, authenticated;
grant select, insert, update on public.ranking_players, public.ranking_bests to service_role;

create function public.ranking_register(p_auth uuid, p_name text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare player uuid;
begin
  insert into public.ranking_players (auth_user_id, display_name) values (p_auth, p_name)
  on conflict (auth_user_id) do nothing returning id into player;
  if player is null then
    select id into player from public.ranking_players where auth_user_id = p_auth;
  end if;
  return player;
end;
$$;

create function public.ranking_issue_recovery(p_auth uuid, p_hash text)
returns uuid language sql security invoker set search_path = '' as $$
  update public.ranking_players set recovery_hash = p_hash where auth_user_id = p_auth returning id;
$$;

create function public.ranking_restore(p_auth uuid, p_player uuid, p_hash text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update public.ranking_players set auth_user_id = p_auth
  where id = p_player and recovery_hash = p_hash;
  return found;
exception when unique_violation then
  return false;
end;
$$;

create function public.ranking_board(
  p_season text, p_codepoint integer, p_mode text, p_auth uuid
) returns jsonb language sql stable security invoker set search_path = '' as $$
  with top_entries as (
    select b.player_id, b.clear_tick, p.display_name,
           rank() over (order by b.clear_tick) as rank
    from public.ranking_bests b
    join public.ranking_players p on p.id = b.player_id
    where b.season = p_season and b.codepoint = p_codepoint and b.mode = p_mode
    order by b.clear_tick, b.player_id
    limit 100
  ), mine as (
    select b.clear_tick from public.ranking_bests b
    where b.season = p_season and b.codepoint = p_codepoint and b.mode = p_mode
      and b.player_id = (select id from public.ranking_players where auth_user_id = p_auth)
  )
  select jsonb_build_object(
    'entries', coalesce((select jsonb_agg(
      jsonb_build_object('rank', rank, 'name', display_name, 'clearTick', clear_tick)
      order by clear_tick, player_id
    ) from top_entries), '[]'::jsonb),
    'participants', (select count(*) from public.ranking_bests
      where season = p_season and codepoint = p_codepoint and mode = p_mode),
    'mine', (select jsonb_build_object('clearTick', mine.clear_tick, 'rank',
      (select 1 + count(*) from public.ranking_bests b
       where b.season = p_season and b.codepoint = p_codepoint and b.mode = p_mode
         and b.clear_tick < mine.clear_tick)
    ) from mine)
  );
$$;

create function public.ranking_submit(
  p_auth uuid, p_season text, p_codepoint integer, p_mode text,
  p_tick integer, p_coverage double precision, p_inputs jsonb, p_submission uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  existing public.ranking_bests%rowtype;
  p_player uuid;
  previous_rank bigint;
  current_rank bigint;
  improved boolean;
begin
  -- Serialize submissions for one player without holding a global ranking lock.
  select id into p_player from public.ranking_players where auth_user_id = p_auth for no key update;
  if not found then return null; end if;
  select * into existing from public.ranking_bests
    where season = p_season and codepoint = p_codepoint and mode = p_mode and player_id = p_player;
  if existing.clear_tick is not null then
    select 1 + count(*) into previous_rank from public.ranking_bests
      where season = p_season and codepoint = p_codepoint and mode = p_mode
        and clear_tick < existing.clear_tick;
  end if;
  improved := existing.clear_tick is null or p_tick < existing.clear_tick;
  if existing.submission_id = p_submission then
    improved := true;
    current_rank := previous_rank;
    previous_rank := existing.prior_rank;
  elsif improved then
    insert into public.ranking_bests
      (player_id, season, codepoint, mode, clear_tick, coverage, inputs, submission_id, prior_rank)
    values (p_player, p_season, p_codepoint, p_mode, p_tick, p_coverage, p_inputs, p_submission, previous_rank)
    on conflict (season, codepoint, mode, player_id) do update set
      clear_tick = excluded.clear_tick, coverage = excluded.coverage, inputs = excluded.inputs,
      submission_id = excluded.submission_id, prior_rank = excluded.prior_rank;
    select 1 + count(*) into current_rank from public.ranking_bests
      where season = p_season and codepoint = p_codepoint and mode = p_mode and clear_tick < p_tick;
  else
    current_rank := previous_rank;
  end if;
  return jsonb_build_object('improved', improved, 'previousRank', previous_rank,
    'rank', current_rank, 'clearTick', least(p_tick, existing.clear_tick));
end;
$$;

revoke execute on function public.ranking_board(text, integer, text, uuid) from public, anon, authenticated;
revoke execute on function public.ranking_register(uuid, text),
  public.ranking_issue_recovery(uuid, text), public.ranking_restore(uuid, uuid, text)
  from public, anon, authenticated;
revoke execute on function public.ranking_submit(uuid, text, integer, text, integer, double precision, jsonb, uuid)
  from public, anon, authenticated;
grant execute on function public.ranking_board(text, integer, text, uuid) to service_role;
grant execute on function public.ranking_register(uuid, text),
  public.ranking_issue_recovery(uuid, text), public.ranking_restore(uuid, uuid, text) to service_role;
grant execute on function public.ranking_submit(uuid, text, integer, text, integer, double precision, jsonb, uuid)
  to service_role;

-- 20261205000100_daily_ranking.sql
create table public.ranking_daily_bests (
  challenge_day date not null,
  player_id uuid not null references public.ranking_players(id) on delete cascade,
  season text not null,
  mode text not null check (mode in ('normal','boost')),
  clear_tick integer not null check (clear_tick > 0),
  primary key (season, challenge_day, mode, player_id)
);

create index ranking_daily_order on public.ranking_daily_bests
  (season, challenge_day, mode, clear_tick, player_id);
alter table public.ranking_daily_bests enable row level security;
revoke all on public.ranking_daily_bests from public, anon, authenticated;
grant select, insert, update on public.ranking_daily_bests to service_role;

create function public.ranking_daily_participants(p_season text,p_day date)
returns bigint language sql stable security invoker set search_path = '' as $$
  select count(distinct player_id) from public.ranking_daily_bests
  where season=p_season and challenge_day=p_day;
$$;

create function public.ranking_daily_board(p_season text,p_day date,p_mode text,p_auth uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with leaders as (
    select b.clear_tick,b.player_id,p.display_name,rank() over(order by b.clear_tick) as rank
    from public.ranking_daily_bests b join public.ranking_players p on p.id=b.player_id
    where b.season=p_season and b.challenge_day=p_day and b.mode=p_mode
    order by b.clear_tick,b.player_id limit 100
  ), mine as (
    select clear_tick from public.ranking_daily_bests
    where season=p_season and challenge_day=p_day and mode=p_mode
      and player_id=(select id from public.ranking_players where auth_user_id=p_auth)
  )
  select jsonb_build_object(
    'entries',coalesce((select jsonb_agg(
      jsonb_build_object('rank',rank,'name',display_name,'clearTick',clear_tick)
      order by clear_tick,player_id) from leaders),'[]'::jsonb),
    'participants',(select count(*) from public.ranking_daily_bests
      where season=p_season and challenge_day=p_day and mode=p_mode),
    'mine',(select jsonb_build_object('clearTick',mine.clear_tick,'rank',1+(select count(*)
      from public.ranking_daily_bests where season=p_season and challenge_day=p_day
      and mode=p_mode and clear_tick<mine.clear_tick)) from mine)
  );
$$;

create function public.ranking_submit_daily(
  p_auth uuid,p_season text,p_codepoint integer,p_mode text,p_tick integer,
  p_coverage double precision,p_inputs jsonb,p_submission uuid,p_day date
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  world_result jsonb;
  player uuid;
  daily_tick integer;
  daily_rank bigint;
begin
  world_result := public.ranking_submit(p_auth,p_season,p_codepoint,p_mode,p_tick,p_coverage,p_inputs,p_submission);
  if world_result is null then return null; end if;
  select id into player from public.ranking_players where auth_user_id=p_auth;
  insert into public.ranking_daily_bests(season,challenge_day,mode,player_id,clear_tick)
  values(p_season,p_day,p_mode,player,p_tick)
  on conflict(season,challenge_day,mode,player_id) do update set clear_tick=excluded.clear_tick
  where ranking_daily_bests.clear_tick>excluded.clear_tick;
  select clear_tick into daily_tick from public.ranking_daily_bests
  where season=p_season and challenge_day=p_day and mode=p_mode and player_id=player;
  select 1+count(*) into daily_rank from public.ranking_daily_bests
  where season=p_season and challenge_day=p_day and mode=p_mode and clear_tick<daily_tick;
  return world_result || jsonb_build_object('daily',
    jsonb_build_object('date',p_day,'rank',daily_rank,'clearTick',daily_tick));
end;
$$;

revoke execute on function public.ranking_daily_participants(text,date),
  public.ranking_daily_board(text,date,text,uuid),
  public.ranking_submit_daily(uuid,text,integer,text,integer,double precision,jsonb,uuid,date)
  from public,anon,authenticated;
grant execute on function public.ranking_daily_participants(text,date),
  public.ranking_daily_board(text,date,text,uuid),
  public.ranking_submit_daily(uuid,text,integer,text,integer,double precision,jsonb,uuid,date)
  to service_role;

-- 20261206000100_competitors.sql
alter table public.ranking_players add column renamed_at timestamptz;
alter table public.ranking_players add column favorite_letters integer[] not null default '{}';
alter table public.ranking_players add column title_codepoint integer;
alter table public.ranking_players add column title_mode text;

create table public.competitor_holds (
  season text not null, codepoint integer not null, mode text not null,
  player_id uuid not null references public.ranking_players(id) on delete cascade,
  started_at timestamptz not null, due_at timestamptz not null, ended_at timestamptz,
  primary key(season,codepoint,mode,player_id,started_at)
);
create unique index competitor_active_holds on public.competitor_holds(season,codepoint,mode,player_id)
  where ended_at is null;
create index competitor_due on public.competitor_holds(season,due_at) where ended_at is null;
create index competitor_holds_player on public.competitor_holds(player_id,season);
create table public.competitor_titles (
  player_id uuid not null references public.ranking_players(id) on delete cascade,
  codepoint integer not null, mode text not null, awarded_at timestamptz not null,
  primary key(player_id,codepoint,mode)
);
create table public.competitor_events (
  event_id bigint generated always as identity primary key,
  submission_id uuid not null unique, player_id uuid not null references public.ranking_players(id) on delete cascade,
  season text not null, codepoint integer not null, mode text not null,
  clear_tick integer not null, coverage double precision not null, inputs jsonb not null,
  accepted_at timestamptz not null, invalidated_at timestamptz
);
create index competitor_event_division on public.competitor_events(season,codepoint,mode,event_id);
create index competitor_event_player on public.competitor_events(player_id,season);
create table public.competitor_verified_runs (
  submission_id uuid primary key, player_id uuid not null references public.ranking_players(id) on delete cascade,
  season text not null, codepoint integer not null, mode text not null,
  clear_tick integer not null, invalidated boolean not null default false
);
create index competitor_verified_player on public.competitor_verified_runs(player_id,season) where not invalidated;
alter table public.competitor_verified_runs enable row level security;
revoke all on public.competitor_verified_runs from public,anon,authenticated;
grant select,insert,update on public.competitor_verified_runs to service_role;
create table public.competitor_rivals (
  owner_id uuid not null references public.ranking_players(id) on delete cascade,
  rival_id uuid not null references public.ranking_players(id) on delete cascade,
  check(owner_id<>rival_id), primary key(owner_id,rival_id)
);

alter table public.competitor_holds enable row level security;
alter table public.competitor_titles enable row level security;
alter table public.competitor_events enable row level security;
alter table public.competitor_rivals enable row level security;
revoke all on public.competitor_holds,public.competitor_titles,public.competitor_events,public.competitor_rivals from public,anon,authenticated;
grant select,insert,update,delete on public.competitor_holds,public.competitor_titles,public.competitor_events,public.competitor_rivals to service_role;

create function public.competitor_now() returns timestamptz language sql volatile as $$ select clock_timestamp() $$;

create function public.competitor_lock(p_season text,p_codepoint integer,p_mode text)
returns void language sql security invoker set search_path='' as $$
  select pg_advisory_xact_lock(hashtextextended('competitor:'||p_codepoint||':'||p_mode,0));
$$;

create function public.competitor_set_leaders(p_season text,p_codepoint integer,p_mode text,p_at timestamptz,p_leaders uuid[])
returns void language plpgsql security invoker set search_path='' as $$
begin
  insert into public.competitor_titles(player_id,codepoint,mode,awarded_at)
    select player_id,codepoint,mode,due_at from public.competitor_holds
    where season=p_season and codepoint=p_codepoint and mode=p_mode and ended_at is null and due_at<=p_at
    on conflict(player_id,codepoint,mode) do update
    set awarded_at=least(competitor_titles.awarded_at,excluded.awarded_at);
  update public.competitor_holds set ended_at=p_at
    where season=p_season and codepoint=p_codepoint and mode=p_mode and ended_at is null
      and not(player_id=any(p_leaders));
  insert into public.competitor_holds(season,codepoint,mode,player_id,started_at,due_at)
    select p_season,p_codepoint,p_mode,player,p_at,p_at+interval '24 hours' from unnest(p_leaders) player
    on conflict do nothing;
end;
$$;

create function public.competitor_reconcile(p_season text,p_codepoint integer,p_mode text,p_at timestamptz)
returns void language sql security invoker set search_path='' as $$
  select public.competitor_set_leaders(p_season,p_codepoint,p_mode,p_at,array(
    select player_id from public.ranking_bests
    where season=p_season and codepoint=p_codepoint and mode=p_mode and clear_tick=(
      select min(clear_tick) from public.ranking_bests where season=p_season and codepoint=p_codepoint and mode=p_mode)));
$$;

create function public.competitor_track_best() returns trigger language plpgsql security invoker set search_path='' as $$
declare at_time timestamptz;
begin
  perform public.competitor_lock(new.season,new.codepoint,new.mode);
  at_time:=public.competitor_now();
  insert into public.competitor_events(submission_id,player_id,season,codepoint,mode,clear_tick,coverage,inputs,accepted_at)
    values(new.submission_id,new.player_id,new.season,new.codepoint,new.mode,new.clear_tick,new.coverage,new.inputs,at_time)
    on conflict(submission_id) do nothing;
  if found then perform public.competitor_reconcile(new.season,new.codepoint,new.mode,at_time); end if;
  return new;
end;
$$;

-- Record existing bests at migration time. Their earlier holding time is unknown.
insert into public.competitor_events(submission_id,player_id,season,codepoint,mode,clear_tick,coverage,inputs,accepted_at)
  select submission_id,player_id,season,codepoint,mode,clear_tick,coverage,inputs,statement_timestamp()
  from public.ranking_bests on conflict(submission_id) do nothing;
select public.competitor_reconcile(season,codepoint,mode,statement_timestamp())
from (select distinct season,codepoint,mode from public.ranking_bests) boards;
create trigger competitor_best_event after insert or update of submission_id on public.ranking_bests
  for each row execute function public.competitor_track_best();

alter function public.ranking_submit(uuid,text,integer,text,integer,double precision,jsonb,uuid) rename to ranking_submit_core;
create function public.ranking_submit(p_auth uuid,p_season text,p_codepoint integer,p_mode text,p_tick integer,
  p_coverage double precision,p_inputs jsonb,p_submission uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare player public.ranking_players%rowtype; current_run public.competitor_verified_runs%rowtype; result jsonb;
begin
  perform pg_advisory_xact_lock_shared(hashtextextended('competitor-season:'||p_season,0));
  if exists(select 1 from public.competitor_closed_seasons where season=p_season) then return null; end if;
  perform public.competitor_lock(p_season,p_codepoint,p_mode);
  select * into player from public.ranking_players where auth_user_id=p_auth for no key update;
  if not found then return null; end if;
  insert into public.competitor_verified_runs(submission_id,player_id,season,codepoint,mode,clear_tick)
    values(p_submission,player.id,p_season,p_codepoint,p_mode,p_tick) on conflict do nothing;
  if not found then
    select * into current_run from public.competitor_verified_runs where submission_id=p_submission;
    if (current_run.player_id,current_run.season,current_run.codepoint,current_run.mode,current_run.clear_tick)
        is distinct from (player.id,p_season,p_codepoint,p_mode,p_tick) or current_run.invalidated then return null; end if;
  end if;
  result:=public.ranking_submit_core(p_auth,p_season,p_codepoint,p_mode,p_tick,p_coverage,p_inputs,p_submission);
  return result || jsonb_build_object('title',case when player.title_codepoint is not null then
    jsonb_build_object('codepoint',player.title_codepoint,'mode',player.title_mode) end);
end;
$$;
revoke execute on function public.ranking_submit(uuid,text,integer,text,integer,double precision,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.ranking_submit(uuid,text,integer,text,integer,double precision,jsonb,uuid) to service_role;

create function public.competitor_award_due(p_season text)
returns integer language plpgsql security invoker set search_path='' as $$
declare changed integer:=0; added integer; board record; at_time timestamptz:=public.competitor_now();
begin
  for board in select distinct h.codepoint,h.mode from public.competitor_holds h
    where h.season=p_season and h.ended_at is null and h.due_at<=at_time
      and not exists(select 1 from public.competitor_titles t where t.player_id=h.player_id and t.codepoint=h.codepoint and t.mode=h.mode)
  loop
    if not pg_try_advisory_xact_lock(hashtextextended('competitor:'||board.codepoint||':'||board.mode,0)) then continue; end if;
    insert into public.competitor_titles(player_id,codepoint,mode,awarded_at)
      select h.player_id,h.codepoint,h.mode,h.due_at from public.competitor_holds h
      where h.season=p_season and h.codepoint=board.codepoint and h.mode=board.mode
        and h.ended_at is null and h.due_at<=at_time
      on conflict do nothing;
    get diagnostics added=row_count;
    changed:=changed+added;
  end loop;
  return changed;
end;
$$;

create function public.competitor_close_season(p_season text)
returns void language plpgsql security invoker set search_path='' as $$
begin
  perform public.competitor_award_due(p_season);
  update public.competitor_holds set ended_at=public.competitor_now() where season=p_season and ended_at is null;
end;
$$;

create function public.competitor_invalidate(p_submission uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare bad public.competitor_events%rowtype; entry record; at_time timestamptz; closed_time timestamptz;
begin
  select * into bad from public.competitor_events where submission_id=p_submission and invalidated_at is null;
  if not found then return false; end if;
  perform public.competitor_lock(bad.season,bad.codepoint,bad.mode);
  at_time:=public.competitor_now();
  update public.competitor_events set invalidated_at=at_time where submission_id=p_submission and invalidated_at is null;
  if not found then return false; end if;
  update public.competitor_verified_runs set invalidated=true where submission_id=p_submission;
  delete from public.ranking_bests where submission_id=p_submission;
  insert into public.ranking_bests(player_id,season,codepoint,mode,clear_tick,coverage,inputs,submission_id)
    select player_id,season,codepoint,mode,clear_tick,coverage,inputs,submission_id from public.competitor_events
    where player_id=bad.player_id and season=bad.season and codepoint=bad.codepoint and mode=bad.mode and invalidated_at is null
    order by clear_tick,event_id limit 1
    on conflict(season,codepoint,mode,player_id) do nothing;
  delete from public.competitor_holds where season=bad.season and codepoint=bad.codepoint and mode=bad.mode;
  delete from public.competitor_titles where codepoint=bad.codepoint and mode=bad.mode;
  for entry in select distinct accepted_at from public.competitor_events
    where season=bad.season and codepoint=bad.codepoint and mode=bad.mode and invalidated_at is null
    order by accepted_at
  loop
    perform public.competitor_set_leaders(bad.season,bad.codepoint,bad.mode,entry.accepted_at,array(
      select player_id from public.competitor_events
      where season=bad.season and codepoint=bad.codepoint and mode=bad.mode and invalidated_at is null
        and accepted_at<=entry.accepted_at and clear_tick=(
          select min(clear_tick) from public.competitor_events
          where season=bad.season and codepoint=bad.codepoint and mode=bad.mode and invalidated_at is null
            and accepted_at<=entry.accepted_at)));
  end loop;
  select closed_at into closed_time from public.competitor_closed_seasons where season=bad.season;
  if closed_time is not null then
    update public.competitor_holds set ended_at=closed_time
      where season=bad.season and codepoint=bad.codepoint and mode=bad.mode and ended_at is null;
  end if;
  insert into public.competitor_titles(player_id,codepoint,mode,awarded_at)
    select player_id,codepoint,mode,min(due_at) from public.competitor_holds
    where codepoint=bad.codepoint and mode=bad.mode and due_at<=coalesce(ended_at,at_time)
    group by player_id,codepoint,mode
    on conflict(player_id,codepoint,mode) do update set awarded_at=excluded.awarded_at;
  update public.ranking_players p set title_codepoint=null,title_mode=null
    where title_codepoint=bad.codepoint and title_mode=bad.mode and not exists(
      select 1 from public.competitor_titles t where t.player_id=p.id and t.codepoint=bad.codepoint and t.mode=bad.mode);
  return true;
end;
$$;

create table public.competitor_closed_seasons(season text primary key,closed_at timestamptz not null);
alter table public.competitor_closed_seasons enable row level security;
revoke all on public.competitor_closed_seasons from public,anon,authenticated;
grant select,insert,update on public.competitor_closed_seasons to service_role;
create or replace function public.competitor_close_season(p_season text)
returns void language plpgsql security invoker set search_path='' as $$
declare at_time timestamptz; board record;
begin
  perform pg_advisory_xact_lock(hashtextextended('competitor-season:'||p_season,0));
  for board in select distinct codepoint,mode from public.competitor_holds where season=p_season order by codepoint,mode
  loop
    perform public.competitor_lock(p_season,board.codepoint,board.mode);
  end loop;
  at_time:=public.competitor_now();
  insert into public.competitor_closed_seasons values(p_season,at_time) on conflict do nothing;
  update public.competitor_holds set ended_at=at_time where season=p_season and ended_at is null;
  insert into public.competitor_titles(player_id,codepoint,mode,awarded_at)
    select player_id,codepoint,mode,min(due_at) from public.competitor_holds
    where season=p_season and due_at<=ended_at group by player_id,codepoint,mode on conflict do nothing;
end;
$$;

revoke execute on function public.competitor_now(),public.competitor_lock(text,integer,text),
  public.competitor_set_leaders(text,integer,text,timestamptz,uuid[]),
  public.competitor_reconcile(text,integer,text,timestamptz),public.competitor_track_best(),
  public.competitor_award_due(text),public.competitor_close_season(text),public.competitor_invalidate(uuid)
  from public,anon,authenticated;
grant execute on function public.competitor_now(),public.competitor_lock(text,integer,text),
  public.competitor_set_leaders(text,integer,text,timestamptz,uuid[]),
  public.competitor_reconcile(text,integer,text,timestamptz),public.competitor_track_best(),
  public.competitor_award_due(text),public.competitor_close_season(text),public.competitor_invalidate(uuid)
  to service_role;
grant delete on public.ranking_bests to service_role;

create function public.competitor_profile(p_season text,p_player uuid,p_auth uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select jsonb_build_object('id',p.id,'name',p.display_name,
    'equipped',case when p.title_codepoint is not null then jsonb_build_object('codepoint',p.title_codepoint,'mode',p.title_mode) end,
    'serverNow',public.competitor_now(),
    'bests',coalesce((select jsonb_agg(jsonb_build_object('codepoint',b.codepoint,'mode',b.mode,'clearTick',b.clear_tick))
      from public.ranking_bests b where b.player_id=p.id and b.season=p_season),'[]'),
    'firstCount',(select count(*) from public.competitor_holds h where h.player_id=p.id and h.season=p_season and h.ended_at is null),
    'firstTotal',(select count(*) from public.competitor_holds h where h.player_id=p.id),
    'verified',(select jsonb_build_object('finishCount',count(*),'ticks',coalesce(sum(v.clear_tick),0))
      from public.competitor_verified_runs v where v.player_id=p.id and v.season=p_season and not v.invalidated),
    'verifiedImproved',(select count(*) from public.competitor_events e
      where e.player_id=p.id and e.season=p_season and e.invalidated_at is null),
    'titleCount',(select count(*) from public.competitor_titles t where t.player_id=p.id),
    'titles',coalesce((select jsonb_agg(jsonb_build_object('codepoint',t.codepoint,'mode',t.mode,'at',t.awarded_at))
      from public.competitor_titles t where t.player_id=p.id),'[]'),
    'holds',coalesce((select jsonb_agg(jsonb_build_object('codepoint',h.codepoint,'mode',h.mode,'at',h.started_at,'due',h.due_at,'clearTick',b.clear_tick))
      from public.competitor_holds h join public.ranking_bests b using(player_id,season,codepoint,mode)
      where h.player_id=p.id and h.season=p_season and h.ended_at is null),'[]'))
    || case when p.auth_user_id=p_auth then jsonb_build_object('favorites',p.favorite_letters,
      'rivals',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'name',q.display_name,
        'equipped',case when q.title_codepoint is not null then jsonb_build_object('codepoint',q.title_codepoint,'mode',q.title_mode) end,
        'bests',(select count(*) from public.ranking_bests b where b.player_id=q.id and b.season=p_season),
        'firstCount',(select count(*) from public.competitor_holds h where h.player_id=q.id and h.season=p_season and h.ended_at is null)))
        from public.competitor_rivals r join public.ranking_players q on q.id=r.rival_id where r.owner_id=p.id),'[]'))
      else '{}'::jsonb end
  from public.ranking_players p where p.id=p_player or (p_player is null and p.auth_user_id=p_auth);
$$;

create function public.competitor_settings(p_auth uuid,p_name text,p_favorites integer[],p_equip boolean,p_codepoint integer,p_mode text)
returns text language plpgsql security invoker set search_path='' as $$
declare p public.ranking_players%rowtype; at_time timestamptz:=public.competitor_now();
begin
  select * into p from public.ranking_players where auth_user_id=p_auth for no key update;
  if not found then return 'registration_required'; end if;
  if p_name is not null and p_name<>p.display_name and p.renamed_at>at_time-interval '60 seconds' then return 'rename_limited'; end if;
  if p_equip and p_codepoint is not null and not exists(select 1 from public.competitor_titles
    where player_id=p.id and codepoint=p_codepoint and mode=p_mode) then return 'title_not_owned'; end if;
  update public.ranking_players set display_name=coalesce(p_name,p.display_name),
    renamed_at=case when p_name<>p.display_name then at_time else p.renamed_at end,
    favorite_letters=coalesce(p_favorites,p.favorite_letters),
    title_codepoint=case when p_equip then p_codepoint else p.title_codepoint end,
    title_mode=case when p_equip then p_mode else p.title_mode end where id=p.id;
  return 'ok';
end;
$$;

create function public.competitor_rival(p_auth uuid,p_rival uuid,p_add boolean)
returns boolean language plpgsql security invoker set search_path='' as $$
declare owner uuid;
begin
  select id into owner from public.ranking_players where auth_user_id=p_auth for no key update;
  if owner is null or owner=p_rival or not exists(select 1 from public.ranking_players where id=p_rival) then return false; end if;
  if p_add then insert into public.competitor_rivals values(owner,p_rival) on conflict do nothing;
  else delete from public.competitor_rivals where owner_id=owner and rival_id=p_rival; end if;
  return true;
end;
$$;

create function public.competitor_replay(p_season text,p_player uuid,p_codepoint integer,p_mode text)
returns jsonb language sql security invoker set search_path='' as $$
  select jsonb_build_object('clearTick',clear_tick,'coverage',coverage,'inputs',inputs)
  from public.ranking_bests where season=p_season and player_id=p_player and codepoint=p_codepoint and mode=p_mode;
$$;

revoke execute on function public.competitor_profile(text,uuid,uuid),public.competitor_settings(uuid,text,integer[],boolean,integer,text),
  public.competitor_rival(uuid,uuid,boolean),public.competitor_replay(text,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.competitor_profile(text,uuid,uuid),public.competitor_settings(uuid,text,integer[],boolean,integer,text),
  public.competitor_rival(uuid,uuid,boolean),public.competitor_replay(text,uuid,integer,text) to service_role;

create or replace function public.ranking_board(
  p_season text, p_codepoint integer, p_mode text, p_auth uuid
) returns jsonb language sql stable security invoker set search_path = '' as $$
  with top_entries as (
    select b.player_id, b.clear_tick, p.display_name,p.title_codepoint,p.title_mode,
           rank() over (order by b.clear_tick) as rank
    from public.ranking_bests b
    join public.ranking_players p on p.id = b.player_id
    where b.season = p_season and b.codepoint = p_codepoint and b.mode = p_mode
    order by b.clear_tick, b.player_id
    limit 100
  ), mine as (
    select b.clear_tick from public.ranking_bests b
    where b.season = p_season and b.codepoint = p_codepoint and b.mode = p_mode
      and b.player_id = (select id from public.ranking_players where auth_user_id = p_auth)
  )
  select jsonb_build_object(
    'entries', coalesce((select jsonb_agg(
      jsonb_build_object('rank', rank, 'name',display_name,'playerId',player_id,'title',case when title_codepoint is not null then jsonb_build_object('codepoint',title_codepoint,'mode',title_mode) end, 'clearTick', clear_tick)
      order by clear_tick, player_id
    ) from top_entries), '[]'::jsonb),
    'participants', (select count(*) from public.ranking_bests
      where season = p_season and codepoint = p_codepoint and mode = p_mode),
    'mine', (select jsonb_build_object('clearTick', mine.clear_tick, 'rank',
      (select 1 + count(*) from public.ranking_bests b
       where b.season = p_season and b.codepoint = p_codepoint and b.mode = p_mode
         and b.clear_tick < mine.clear_tick)
    ) from mine)
  );
$$;

create or replace function public.ranking_daily_board(p_season text,p_day date,p_mode text,p_auth uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with leaders as (
    select b.clear_tick,b.player_id,p.display_name,p.title_codepoint,p.title_mode,rank() over(order by b.clear_tick) as rank
    from public.ranking_daily_bests b join public.ranking_players p on p.id=b.player_id
    where b.season=p_season and b.challenge_day=p_day and b.mode=p_mode
    order by b.clear_tick,b.player_id limit 100
  ), mine as (
    select clear_tick from public.ranking_daily_bests
    where season=p_season and challenge_day=p_day and mode=p_mode
      and player_id=(select id from public.ranking_players where auth_user_id=p_auth)
  )
  select jsonb_build_object(
    'entries',coalesce((select jsonb_agg(
      jsonb_build_object('rank',rank,'name',display_name,'playerId',player_id,'title',case when title_codepoint is not null then jsonb_build_object('codepoint',title_codepoint,'mode',title_mode) end,'clearTick',clear_tick)
      order by clear_tick,player_id) from leaders),'[]'::jsonb),
    'participants',(select count(*) from public.ranking_daily_bests
      where season=p_season and challenge_day=p_day and mode=p_mode),
    'mine',(select jsonb_build_object('clearTick',mine.clear_tick,'rank',1+(select count(*)
      from public.ranking_daily_bests where season=p_season and challenge_day=p_day
      and mode=p_mode and clear_tick<mine.clear_tick)) from mine)
  );
$$;

-- 20261206000200_operations.sql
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

-- 20261206000300_api_permissions.sql
-- RPCs used internally by the Worker-facing RPCs must stay outside PostgREST's public schema.
create schema mojibashiri_private;
revoke all on schema mojibashiri_private from public,anon,authenticated;
grant usage on schema mojibashiri_private to service_role;

alter function public.ranking_submit_core(uuid,text,integer,text,integer,double precision,jsonb,uuid)
  set schema mojibashiri_private;
alter function public.ranking_submit_guarded_core(uuid,text,integer,text,integer,double precision,jsonb,uuid)
  set schema mojibashiri_private;

-- Existing invoker functions still need EXECUTE on their internal dependencies.
do $$
declare signature regprocedure; definition text;
begin
  foreach signature in array array[
    'public.ranking_submit(uuid,text,integer,text,integer,double precision,jsonb,uuid)'::regprocedure,
    'mojibashiri_private.ranking_submit_guarded_core(uuid,text,integer,text,integer,double precision,jsonb,uuid)'::regprocedure
  ] loop
    definition:=pg_get_functiondef(signature);
    execute replace(replace(definition,'public.ranking_submit_guarded_core(','mojibashiri_private.ranking_submit_guarded_core('),
      'public.ranking_submit_core(','mojibashiri_private.ranking_submit_core(');
  end loop;
end;
$$;

-- Identity sequences are separate objects with independent Supabase default grants.
do $$
declare target record;
begin
  for target in
    select ns.nspname,c.relname from pg_class c join pg_namespace ns on ns.oid=c.relnamespace
    where ns.nspname='public' and c.relkind='S' and c.relname ~ '^(ranking|competitor|operator)_'
  loop
    execute format('revoke all on sequence %I.%I from public,anon,authenticated',target.nspname,target.relname);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
