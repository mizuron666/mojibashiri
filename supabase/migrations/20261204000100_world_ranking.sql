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
