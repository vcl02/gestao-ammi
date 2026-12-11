-- Migration 039: meta de vendas do mês no banco (antes ficava só no aparelho, em localStorage).
--
-- Uma linha por mês ('AAAA-MM'). O app lê a do mês atual e desenha o progresso na linha do
-- gráfico de Vendas; salvar faz upsert, apagar o valor remove a linha. Igual no PC e no celular.

create table if not exists public.vendas_metas (
  mes         text primary key check (mes ~ '^[0-9]{4}-[0-9]{2}$'),
  valor       numeric(12, 2) not null check (valor > 0),
  updated_at  timestamptz not null default now()
);

alter table public.vendas_metas enable row level security;
revoke all on table public.vendas_metas from anon;
grant select, insert, update, delete on table public.vendas_metas to authenticated;

drop policy if exists "auth_all" on public.vendas_metas;
create policy "auth_all" on public.vendas_metas
  for all to authenticated using (true) with check (true);
