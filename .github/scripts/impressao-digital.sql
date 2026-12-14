-- Impressão digital do schema (cópia de ammi-db/scripts/impressao-digital.sql). Só leitura.
with l as (
select 'col '||n.nspname||'.'||c.relname||'.'||a.attname||' '||format_type(a.atttypid,a.atttypmod)||case when a.attnotnull then ' nn' else '' end||coalesce(' d='||pg_get_expr(d.adbin,d.adrelid),'') as x
from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
where n.nspname in ('public','audit_private') and c.relkind in ('r','v','m','p') and a.attnum>0 and not a.attisdropped
union all select 'rel '||n.nspname||'.'||c.relname||' k='||c.relkind::text||' rls='||c.relrowsecurity||' force='||c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','audit_private') and c.relkind in ('r','v','m','p','S')
union all select 'con '||conrelid::regclass||' '||conname||' '||pg_get_constraintdef(oid) from pg_constraint where connamespace in ('public'::regnamespace,'audit_private'::regnamespace)
union all select 'idx '||indexdef from pg_indexes where schemaname in ('public','audit_private')
union all select 'pol '||tablename||' '||policyname||' '||permissive::text||' '||roles::text||' '||cmd||' u='||coalesce(qual,'')||' c='||coalesce(with_check,'') from pg_policies where schemaname in ('public','audit_private')
union all select 'fn '||p.oid::regprocedure||' md5='||md5(pg_get_functiondef(p.oid))||' secdef='||p.prosecdef||' cfg='||coalesce(p.proconfig::text,'') from pg_proc p where p.pronamespace in ('public'::regnamespace,'audit_private'::regnamespace) and p.prokind in ('f','p')
union all select 'trg '||tgrelid::regclass||' '||pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid=t.tgrelid where c.relnamespace in ('public'::regnamespace,'audit_private'::regnamespace) and not t.tgisinternal
union all select 'view '||viewname||' md5='||md5(definition) from pg_views where schemaname in ('public','audit_private')
union all select 'grant '||table_name||' '||grantee||' '||string_agg(privilege_type,',' order by privilege_type) from information_schema.role_table_grants where table_schema in ('public','audit_private') and grantee in ('anon','authenticated','service_role','ammi_backend','public') group by table_name,grantee
union all select 'colgrant '||table_name||'.'||column_name||' '||grantee||' '||privilege_type from information_schema.column_privileges where table_schema in ('public','audit_private') and grantee='ammi_backend' and not exists (select 1 from information_schema.role_table_grants g where g.table_schema in ('public','audit_private') and g.table_name=column_privileges.table_name and g.grantee='ammi_backend' and g.privilege_type=column_privileges.privilege_type)
union all select 'fngrant '||p.oid::regprocedure||' '||coalesce(p.proacl::text,'default') from pg_proc p where p.pronamespace in ('public'::regnamespace,'audit_private'::regnamespace)
union all select 'role '||rolname||' login='||rolcanlogin||' bypass='||rolbypassrls from pg_roles where rolname='ammi_backend'
union all select 'evt '||evtname||' '||evtevent||' '||evtfoid::regproc::text||' '||coalesce(evttags::text,'') from pg_event_trigger where evtname='ensure_rls'
union all select 'ext '||extname from pg_extension where extname not in ('plpgsql')
)
select x from l order by x;
