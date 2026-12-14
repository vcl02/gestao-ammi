-- Migration 066: o backend .NET (papel ammi_backend) pode gravar a venda do dia do Salário.
--
-- 14/12: passo 5 do plano "Salário, Fiado e Empréstimo no backend". Um escritor só, decidido pela linha
-- 'salario_vendas_dia' de ip_sincronizacao: 'edge' = o app grava, como sempre; 'backend' = o backend grava e o app não.
-- O backend só atualiza linhas automáticas da venda do dia (origem vendas:AAAA-MM-DD).
--   ligar:  update public.ip_sincronizacao set dono = 'backend', alterado_em = now() where tabela = 'salario_vendas_dia';
--   voltar: o mesmo update com dono = 'edge'.

insert into public.ip_sincronizacao (tabela) values ('salario_vendas_dia') on conflict (tabela) do nothing;

grant update (valor, venda_base, descricao) on public.salario_lancamentos to ammi_backend;
drop policy if exists salario_lancamentos_ammi_backend_vendas on public.salario_lancamentos;
create policy salario_lancamentos_ammi_backend_vendas on public.salario_lancamentos for update to ammi_backend
  using (origem like 'vendas:%') with check (origem like 'vendas:%');
