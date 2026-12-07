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
