-- Read-only. Run in a new SQL Editor query after bootstrap.sql succeeds.
with application_tables as (
  select c.oid,c.relname,c.relrowsecurity
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind='r' and c.relname ~ '^(ranking|competitor|operator)_'
), application_rpcs as (
  select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname ~ '^(ranking|competitor|operator)_'
)
select
  (select count(*) from application_tables) as app_tables_expected_18,
  (select count(*) from application_tables where not relrowsecurity) as rls_disabled_expected_0,
  (select count(*) from application_tables t cross join (values ('anon'), ('authenticated')) r(role_name)
     where has_table_privilege(r.role_name,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) as browser_table_grants_expected_0,
  (select count(*) from application_rpcs f cross join (values ('anon'), ('authenticated')) r(role_name)
     where has_function_privilege(r.role_name,f.oid,'EXECUTE')) as browser_rpc_grants_expected_0,
  has_function_privilege('service_role','public.ranking_submit(uuid,text,integer,text,integer,double precision,jsonb,uuid)','EXECUTE')
    as worker_submit_expected_true,
  (select count(*) from public.ranking_players) as players_expected_0,
  (select count(*) from public.ranking_bests) as world_bests_expected_0,
  (select count(*) from public.ranking_daily_bests) as daily_bests_expected_0,
  (select count(*) from public.competitor_titles) as titles_expected_0;
