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
