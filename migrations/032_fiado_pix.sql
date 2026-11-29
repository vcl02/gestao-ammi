-- Migration 032: pagamentos de fiado lidos dos Pix do extrato da InfinitePay.
--
-- origem em fiado_lancamentos ('pix:<id do extrato>') marca o pagamento que veio
-- de um Pix (o app mostra o ícone de conciliado) e impede o mesmo Pix de entrar
-- duas vezes. Lançamentos manuais ficam com origem nula.
--
-- fiado_pix_pendentes guarda todo Pix de cliente que já foi tratado. Os que não
-- abatem sozinhos (valor redondo que não quita a dívida) ficam 'pendente' até o
-- Victor confirmar ou ignorar no app; os automáticos entram como 'confirmado',
-- para não voltarem se o pagamento for apagado. A Edge Function grava; o app lê
-- e só muda a situação.

alter table public.fiado_lancamentos add column if not exists origem text;
create unique index if not exists fiado_lancamentos_origem_unico on public.fiado_lancamentos (origem);

create table if not exists public.fiado_pix_pendentes (
  id          text primary key,
  pessoa_nome text not null,
  valor       numeric(12,2) not null check (valor > 0),
  data        date not null,
  situacao    text not null default 'pendente' check (situacao in ('pendente', 'confirmado', 'ignorado')),
  created_at  timestamptz not null default now()
);

alter table public.fiado_pix_pendentes enable row level security;
revoke all on public.fiado_pix_pendentes from public, anon, authenticated;
grant select, update (situacao) on public.fiado_pix_pendentes to authenticated;

drop policy if exists "auth_all" on public.fiado_pix_pendentes;
create policy "auth_all" on public.fiado_pix_pendentes
  for all to authenticated using (true) with check (true);
