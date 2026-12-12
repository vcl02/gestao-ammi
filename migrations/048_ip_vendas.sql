-- Migration 048: espelho das vendas da maquininha/PDV da InfinitePay (/v1/orders/reports/sales).
--
-- A Edge Function infinitepay-saldo relê as vendas aprovadas de ontem e hoje a cada rodada do app
-- (~5 min, só com o app aberto) e grava aqui pelo id da InfinitePay. O app só lê (casamento das
-- vendas no cartão do balcão). `dados` guarda a venda como veio, para usos futuros.

create table if not exists public.ip_vendas (
  id            text primary key,
  data_hora     timestamptz not null,
  valor         numeric not null,
  tipo          text,
  status        text,
  origem        text,
  dados         jsonb,
  atualizado_em timestamptz not null default now()
);

create index if not exists ip_vendas_data_hora on public.ip_vendas (data_hora desc);

alter table public.ip_vendas enable row level security;
revoke all on public.ip_vendas from public, anon, authenticated;
grant select on public.ip_vendas to authenticated;

drop policy if exists "auth_read" on public.ip_vendas;
create policy "auth_read" on public.ip_vendas
  for select to authenticated using (true);
