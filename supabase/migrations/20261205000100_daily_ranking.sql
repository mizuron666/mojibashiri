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
