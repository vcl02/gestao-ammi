-- Migration 058: painel de rastreabilidade (log de chamadas externas e formatos das respostas),
-- pausa do 429 no banco e dono de cada espelho ip_*.
--
-- 13/12: Etapa 1 da migração para o backend .NET (repo vcl02/ammi-backend).
-- - rastreio_chamadas: uma linha por chamada a serviço externo (InfinitePay hoje), feita pelo backend
--   ou pela Edge Function infinitepay-saldo. Só metadados: caminho SEM query string e com ids trocados
--   por :id, status, duração, resultado e a assinatura do formato da resposta. Nunca cabeçalhos,
--   cookies, tokens nem valores.
-- - rastreio_formatos: cada formato (assinatura) já visto por endpoint, com a lista de campos
--   (caminho:tipo, sem valores). Formato nunca visto = alerta "Formato Novo" no painel.
-- - ip_controle: pausa das chamadas automáticas depois de um 429, valendo para backend e Edge
--   Function (antes ficava só no navegador). Uma linha só (id = 1).
-- - ip_sincronizacao: quem faz a sincronização de cada espelho ip_* ('edge' ou 'backend'). Garante um
--   escritor só por tabela; trocar de dono é um update e volta na hora. Só o dono muda pelo SQL
--   (o backend não tem update em `dono`).
-- O app (anon/authenticated) não enxerga nenhuma delas; a Edge Function usa a service role.

create table if not exists public.rastreio_chamadas (
  id           bigint generated always as identity primary key,
  criado_em    timestamptz not null default now(),
  origem       text not null check (origem in ('backend', 'edge')),
  servico      text not null,
  metodo       text not null,
  host         text not null,
  caminho      text not null,
  status       integer,
  duracao_ms   integer not null,
  resultado    text not null,
  formato      text,
  bytes        integer
);

create index if not exists rastreio_chamadas_criado_em_idx on public.rastreio_chamadas (criado_em desc);

create table if not exists public.rastreio_formatos (
  endpoint      text not null,
  assinatura    text not null,
  campos        jsonb not null,
  primeira_vez  timestamptz not null default now(),
  ultima_vez    timestamptz not null default now(),
  vezes         integer not null default 1,
  primary key (endpoint, assinatura)
);

create table if not exists public.ip_controle (
  id             smallint primary key default 1 check (id = 1),
  pausado_ate    timestamptz,
  pausa_ms       integer not null default 0,
  motivo         text,
  atualizado_em  timestamptz not null default now()
);

insert into public.ip_controle (id) values (1) on conflict (id) do nothing;

create table if not exists public.ip_sincronizacao (
  tabela         text primary key,
  dono           text not null default 'edge' check (dono in ('edge', 'backend')),
  alterado_em    timestamptz not null default now(),
  -- Última sincronização feita pelo backend (a Edge Function segue com as colunas dela).
  sincronizado_em timestamptz,
  resultado       text
);

insert into public.ip_sincronizacao (tabela) values
  ('ip_produtos'), ('ip_categorias'), ('ip_vendas'), ('ip_extrato'), ('ip_leituras')
on conflict (tabela) do nothing;

alter table public.rastreio_chamadas enable row level security;
alter table public.rastreio_formatos enable row level security;
alter table public.ip_controle enable row level security;
alter table public.ip_sincronizacao enable row level security;
revoke all on public.rastreio_chamadas, public.rastreio_formatos, public.ip_controle, public.ip_sincronizacao
  from public, anon, authenticated;

grant select, insert, delete on public.rastreio_chamadas to ammi_backend;
grant usage on sequence public.rastreio_chamadas_id_seq to ammi_backend;
grant select, insert, update on public.rastreio_formatos to ammi_backend;
grant select, update on public.ip_controle to ammi_backend;
grant select, update (sincronizado_em, resultado) on public.ip_sincronizacao to ammi_backend;

drop policy if exists "rastreio_chamadas_ammi_backend" on public.rastreio_chamadas;
create policy "rastreio_chamadas_ammi_backend" on public.rastreio_chamadas
  for all to ammi_backend using (true) with check (true);
drop policy if exists "rastreio_formatos_ammi_backend" on public.rastreio_formatos;
create policy "rastreio_formatos_ammi_backend" on public.rastreio_formatos
  for all to ammi_backend using (true) with check (true);
drop policy if exists "ip_controle_ammi_backend" on public.ip_controle;
create policy "ip_controle_ammi_backend" on public.ip_controle
  for all to ammi_backend using (true) with check (true);
drop policy if exists "ip_sincronizacao_ammi_backend" on public.ip_sincronizacao;
create policy "ip_sincronizacao_ammi_backend" on public.ip_sincronizacao
  for all to ammi_backend using (true) with check (true);

-- Registra um formato visto (ou soma uma vez ao já conhecido). Devolve true se for novo.
-- Usada pela Edge Function (service role) e pelo backend, para o upsert ser igual nos dois.
create or replace function public.rastreio_registrar_formato(p_endpoint text, p_assinatura text, p_campos jsonb)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  novo boolean;
begin
  insert into public.rastreio_formatos (endpoint, assinatura, campos)
  values (p_endpoint, p_assinatura, p_campos)
  on conflict (endpoint, assinatura) do update
    set ultima_vez = now(), vezes = public.rastreio_formatos.vezes + 1
  returning (xmax = 0) into novo;
  return novo;
end;
$$;

revoke all on function public.rastreio_registrar_formato(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.rastreio_registrar_formato(text, text, jsonb) to ammi_backend, service_role;
