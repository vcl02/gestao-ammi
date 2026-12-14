-- Linhas por tabela (public e audit_private) + logins e histórico de migrations. Só leitura.
select format('%s.%s', schemaname, tablename) as tabela,
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', schemaname, tablename), false, true, '')))[1]::text as linhas
from pg_tables where schemaname in ('public', 'audit_private')
union all select 'auth.users', count(*)::text from auth.users
union all select 'auth.identities', count(*)::text from auth.identities
union all select 'supabase_migrations.schema_migrations', count(*)::text from supabase_migrations.schema_migrations
order by 1;
