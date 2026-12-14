-- Migration 065: o backend .NET (papel ammi_backend) lê vendas_balcao.
--
-- 14/12: passo 5 do plano (venda do dia do Salário no backend, modo sombra). O líquido do dia soma o dinheiro do
-- carrinho que não está na InfinitePay, então o backend precisa ler as vendas do balcão. Só leitura.

grant select on public.vendas_balcao to ammi_backend;
drop policy if exists vendas_balcao_ammi_backend_leitura on public.vendas_balcao;
create policy vendas_balcao_ammi_backend_leitura on public.vendas_balcao for select to ammi_backend using (true);
