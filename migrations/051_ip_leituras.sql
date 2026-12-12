-- Migration 051: histórico das leituras de saldo, a receber e fatura do cartão da InfinitePay.
--
-- A Edge Function infinitepay-saldo grava uma linha a cada leitura boa do saldo (ação 'saldo',
-- ~5 min com o app aberto). O app só lê. Os blocos do topo continuam mostrando a leitura da hora
-- (e o erro quando a sessão cai, que é o aviso para renovar).

create table if not exists public.ip_leituras (
  id        bigint generated always as identity primary key,
  lido_em   timestamptz not null default now(),
  saldo     numeric not null,
  a_receber jsonb,
  cartao    jsonb
);

create index if not exists ip_leituras_lido_em on public.ip_leituras (lido_em desc);

alter table public.ip_leituras enable row level security;
revoke all on public.ip_leituras from public, anon, authenticated;
grant select on public.ip_leituras to authenticated;

drop policy if exists "auth_read" on public.ip_leituras;
create policy "auth_read" on public.ip_leituras
  for select to authenticated using (true);
