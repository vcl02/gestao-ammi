-- Migration 057: heartbeat do backend .NET (repo vcl02/ammi-backend) e papel de banco só dele.
-- Já aplicada pelo MCP em 13/12; a cópia aqui é para manter a numeração e o histórico.
--
-- 13/12: o backend grava uma linha a cada 5 min para provar que está vivo e que os jobs
-- rodam com o app fechado. O app (anon/authenticated) não enxerga esta tabela.
-- O papel ammi_backend nasce SEM senha (não consegue entrar ainda): o Victor define a senha
-- no SQL Editor do Supabase com: alter role ammi_backend with password '...';
-- Ele não é dono de nada, não ignora RLS e só recebe acesso ao que cada módulo precisar.

create table if not exists public.backend_heartbeat (
  id         bigint generated always as identity primary key,
  criado_em  timestamptz not null default now(),
  instancia  text not null,
  versao     text not null
);

create index if not exists backend_heartbeat_criado_em_idx on public.backend_heartbeat (criado_em desc);

alter table public.backend_heartbeat enable row level security;
revoke all on public.backend_heartbeat from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ammi_backend') then
    create role ammi_backend with login noinherit nocreatedb nocreaterole nobypassrls connection limit 5;
  end if;
end
$$;

alter role ammi_backend set statement_timeout = '30s';
grant usage on schema public to ammi_backend;
grant select, insert on public.backend_heartbeat to ammi_backend;
grant usage on sequence public.backend_heartbeat_id_seq to ammi_backend;

drop policy if exists "backend_heartbeat_ammi_backend" on public.backend_heartbeat;
create policy "backend_heartbeat_ammi_backend" on public.backend_heartbeat
  for all to ammi_backend using (true) with check (true);
