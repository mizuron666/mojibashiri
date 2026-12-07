import {readdir,readFile,writeFile} from 'node:fs/promises';

const directory=new URL('./migrations/',import.meta.url);
const output=new URL('./bootstrap.sql',import.meta.url);
const names=(await readdir(directory)).filter(name=>/^\d{14}_[a-z_]+\.sql$/.test(name)).sort();
const migrations=await Promise.all(names.map(async name=>
  '-- '+name+'\n'+(await readFile(new URL(name,directory),'utf8')).replace(/\r\n/g,'\n').trim()));
const sql=`-- 文字走り Ver.0.0.47 / 新規Supabaseプロジェクト専用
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

${migrations.join('\n\n')}

notify pgrst, 'reload schema';
commit;
`;
if (process.argv.includes('--check')) {
  if ((await readFile(output,'utf8')).replace(/\r\n/g,'\n')!==sql) {
    throw Error('bootstrap.sql is out of date. Run node supabase/build-bootstrap.mjs.');
  }
} else await writeFile(output,sql,'utf8');
