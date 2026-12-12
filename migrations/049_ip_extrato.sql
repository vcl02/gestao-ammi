-- Migration 049: espelho do extrato da InfinitePay (cloudwalk-statement-api, 100 movimentos mais recentes).
--
-- A Edge Function infinitepay-saldo grava aqui, pelo id do movimento, tudo o que lê do extrato a cada
-- rodada do app (~5 min, só com o app aberto). O app só lê. `dados` guarda o movimento como veio.

create table if not exists public.ip_extrato (
  id            text primary key,
  data_hora     timestamptz not null,
  direcao       text,
  tipo          text,
  titulo        text,
  valor         numeric,
  riscado       boolean not null default false,
  dados         jsonb,
  atualizado_em timestamptz not null default now()
);

create index if not exists ip_extrato_data_hora on public.ip_extrato (data_hora desc);

alter table public.ip_extrato enable row level security;
revoke all on public.ip_extrato from public, anon, authenticated;
grant select on public.ip_extrato to authenticated;

drop policy if exists "auth_read" on public.ip_extrato;
create policy "auth_read" on public.ip_extrato
  for select to authenticated using (true);
