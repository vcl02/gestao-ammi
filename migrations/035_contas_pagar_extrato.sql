-- Migration 035: saídas do extrato da InfinitePay que já foram usadas nas Contas a Pagar.
--
-- O app lê do extrato as saídas (boletos pagos etc.) e paga a conta cujo nome aparece no
-- título, se o valor bater com até R$ 3 de diferença. Cada saída tratada fica aqui, para não
-- pagar duas vezes nem voltar se o pagamento for desmarcado. conta_id e data nulos = saída
-- vista que não casou com nenhuma conta (fica de fora). conta_id + data preenchidos dão o ✓
-- de "Pago Pelo Extrato" na ocorrência.

create table if not exists public.contas_pagar_extrato (
  id          text primary key,
  conta_id    uuid references public.contas_pagar (id) on delete cascade,
  data        date,
  valor       numeric(12,2) not null check (valor > 0),
  created_at  timestamptz not null default now()
);

alter table public.contas_pagar_extrato enable row level security;
revoke all on table public.contas_pagar_extrato from anon;
grant select, insert, update, delete on table public.contas_pagar_extrato to authenticated;

drop policy if exists "auth_all" on public.contas_pagar_extrato;
create policy "auth_all" on public.contas_pagar_extrato
  for all to authenticated using (true) with check (true);
