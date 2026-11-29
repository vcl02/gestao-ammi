-- Migration 033: Pix enviados ao dono do imóvel que já foram usados no Aluguel.
--
-- O app lê do extrato da InfinitePay os Pix enviados ao Fernando Silva e paga o
-- Aluguel em aberto com eles (origem Saldo). Cada Pix tratado fica aqui, para não
-- pagar duas vezes nem voltar se o pagamento for desmarcado. conta_id e data nulos
-- = Pix visto que não tinha aluguel para pagar (fica de fora).

create table if not exists public.contas_pagar_pix_aluguel (
  id          text primary key,
  conta_id    uuid references public.contas_pagar (id) on delete cascade,
  data        date,
  valor       numeric(12,2) not null check (valor > 0),
  created_at  timestamptz not null default now()
);

alter table public.contas_pagar_pix_aluguel enable row level security;
revoke all on table public.contas_pagar_pix_aluguel from anon;
grant select, insert, update, delete on table public.contas_pagar_pix_aluguel to authenticated;

drop policy if exists "auth_all" on public.contas_pagar_pix_aluguel;
create policy "auth_all" on public.contas_pagar_pix_aluguel
  for all to authenticated using (true) with check (true);
