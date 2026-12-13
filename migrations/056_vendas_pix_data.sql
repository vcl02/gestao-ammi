-- Migration 056: Pix recebido que é venda de OUTRO dia (data da venda sobrescrita pelo id do Pix).
--
-- 13/12 (pedido do Victor): dois Pix da conta Mercado Pago (AMMI STORE EMBALAGENS) pagam o boleto do
-- CONDOMINIO PACO IMPERIAL vendido em 02/12. O Pix entra em Vendas no dia em que cai; com uma linha
-- aqui ele sai do dia em que caiu (soma em fora_das_vendas desse dia, como a AMMI PLASTICOS) e a
-- venda entra no dia data_venda por uma linha à mão em salario_lancamentos (origem 'pix-data:<id>').
-- pix_id = id do movimento no extrato (ip_extrato.id). Regra geral de boleto fica para depois.

create table if not exists public.vendas_pix_data (
  pix_id     text primary key,
  data_venda date not null,
  descricao  text,
  criado_em  timestamptz not null default now()
);

alter table public.vendas_pix_data enable row level security;
revoke all on public.vendas_pix_data from public, anon, authenticated;
grant select on public.vendas_pix_data to authenticated;

drop policy if exists "auth_read" on public.vendas_pix_data;
create policy "auth_read" on public.vendas_pix_data
  for select to authenticated using (true);
