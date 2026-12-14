-- Rodado em PROD (só leitura): gera o SQL que deixa os grants de tabela de anon e
-- authenticated no schema public iguais aos de PROD. Num projeto novo, os privilégios
-- padrão do Supabase dão a esses papéis direitos que o pg_dump não revoga (o dump só
-- emite GRANT relativo ao dono), então eles sobram no destino.
select format('revoke all on table %I.%I from anon, authenticated;', schemaname, tablename)
from pg_tables where schemaname = 'public'
union all
select format('grant %s on table %I.%I to %I;', string_agg(privilege_type, ', ' order by privilege_type),
              table_schema, table_name, grantee)
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon', 'authenticated')
group by table_schema, table_name, grantee;
