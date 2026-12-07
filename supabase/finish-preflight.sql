-- Supabase SQL Editor / mojibashiri. Close the preflight Worker first.
-- Deletes only anonymous test accounts matched to the reserved name or isolated season.
begin;

create temporary table moji_cleanup_ids on commit drop as
select p.id,p.auth_user_id
from public.ranking_players p
join auth.users u on u.id=p.auth_user_id
where u.is_anonymous
  and (p.display_name='公開前検証047' or exists (
    select 1 from public.competitor_verified_runs r where r.player_id=p.id
      and r.season='preflight-0.0.47:noto-jp-bold-v1:fixed-240-v1:speed110-v2'))
  and not exists (
    select 1 from public.competitor_verified_runs r where r.player_id=p.id
      and r.season<>'preflight-0.0.47:noto-jp-bold-v1:fixed-240-v1:speed110-v2')
  and not exists (
    select 1 from public.ranking_bests b where b.player_id=p.id
      and b.season<>'preflight-0.0.47:noto-jp-bold-v1:fixed-240-v1:speed110-v2')
  and not exists (
    select 1 from public.ranking_daily_bests b where b.player_id=p.id
      and b.season<>'preflight-0.0.47:noto-jp-bold-v1:fixed-240-v1:speed110-v2')
  and not exists (select 1 from public.competitor_titles t where t.player_id=p.id);

create temporary table moji_cleanup_before on commit drop as
select
  (select count(*) from moji_cleanup_ids) as test_accounts_found,
  (select count(*) from public.competitor_verified_runs r join moji_cleanup_ids t on t.id=r.player_id
   where r.season='preflight-0.0.47:noto-jp-bold-v1:fixed-240-v1:speed110-v2' and not r.invalidated) as verified_test_finishes,
  (select count(*) from public.ranking_bests b join moji_cleanup_ids t on t.id=b.player_id
   where b.season='preflight-0.0.47:noto-jp-bold-v1:fixed-240-v1:speed110-v2') as test_world_entries;

delete from public.ranking_players p using moji_cleanup_ids t where p.id=t.id;
delete from auth.users u using moji_cleanup_ids t where u.id=t.auth_user_id and u.is_anonymous;

select b.*,
  (select count(*) from public.ranking_bests where season='preflight-0.0.47:noto-jp-bold-v1:fixed-240-v1:speed110-v2') as test_entries_remaining,
  (select count(*) from public.competitor_verified_runs where season='preflight-0.0.47:noto-jp-bold-v1:fixed-240-v1:speed110-v2') as test_runs_remaining,
  (select count(*) from public.ranking_players where display_name='公開前検証047') as reserved_test_names_remaining,
  (select count(*) from public.ranking_bests where season='noto-jp-bold-v1:fixed-240-v1:speed110-v2') as official_world_entries,
  (select count(*) from auth.users u where u.is_anonymous
   and not exists(select 1 from public.ranking_players p where p.auth_user_id=u.id)) as unlinked_anon_users_to_review
from moji_cleanup_before b;

commit;
