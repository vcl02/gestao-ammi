-- Migration 036: De/Para das saídas do extrato que viram desconto no Salário.
--
-- Cada linha liga um título do extrato da InfinitePay (ex.: PRODATA, a recarga do metrô da
-- gerente) à descrição do desconto lançado no Salário (ex.: Metrô). A Edge Function lê esta
-- tabela na mesma leitura do extrato e grava um pagamento por saída, com origem
-- 'extrato:<id>'. desde: só saídas a partir dali entram (as anteriores já foram lançadas à mão).
-- Sem tela: o Victor informa o nome e ele é gravado direto aqui.

create table if not exists public.salario_descontos_extrato (
  titulo      text primary key,
  descricao   text not null,
  desde       timestamptz not null default now(),
  created_at  timestamptz not null default now()
);

alter table public.salario_descontos_extrato enable row level security;
revoke all on table public.salario_descontos_extrato from anon;
grant select, insert, update, delete on table public.salario_descontos_extrato to authenticated;

drop policy if exists "auth_all" on public.salario_descontos_extrato;
create policy "auth_all" on public.salario_descontos_extrato
  for all to authenticated using (true) with check (true);

-- PRODATA = metrô da gerente (Victor, 08/12/2026), a partir do começo de 08/12.
insert into public.salario_descontos_extrato (titulo, descricao, desde)
values ('PRODATA', 'Metrô', '2026-12-08T00:00:00-03:00')
on conflict (titulo) do nothing;
