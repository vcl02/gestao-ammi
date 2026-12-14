-- Migration 064: o backend .NET (papel ammi_backend) pode ser o dono do extrato.
--
-- 14/12: passo 4 do plano "Salário, Fiado e Empréstimo no backend". Com ip_sincronizacao.dono = 'backend' no
-- ip_extrato, o backend lê o extrato, espelha em ip_extrato e grava SÓ as linhas automáticas (origem pix:/extrato:)
-- de Salário, Fiado e Empréstimo; a Edge Function para de ler e gravar. Esta migration só dá as permissões: o dono
-- continua 'edge' até o update abaixo (comentado), que é o que liga.
--   update public.ip_sincronizacao set dono = 'backend', alterado_em = now() where tabela = 'ip_extrato';
--   voltar: o mesmo update com dono = 'edge'.

grant insert, update on public.ip_extrato to ammi_backend;
grant insert on public.salario_lancamentos, public.fiado_lancamentos, public.fiado_pix_pendentes,
  public.emprestimo_lancamentos to ammi_backend;
grant select on public.vendas_pagadores, public.vendas_pix_data to ammi_backend;

drop policy if exists ip_extrato_ammi_backend_escrita on public.ip_extrato;
create policy ip_extrato_ammi_backend_escrita on public.ip_extrato for insert to ammi_backend with check (true);
drop policy if exists ip_extrato_ammi_backend_atualizacao on public.ip_extrato;
create policy ip_extrato_ammi_backend_atualizacao on public.ip_extrato for update to ammi_backend using (true) with check (true);

do $$
declare tabela text;
begin
  foreach tabela in array array['salario_lancamentos', 'fiado_lancamentos', 'fiado_pix_pendentes', 'emprestimo_lancamentos']
  loop
    execute format('drop policy if exists %I on public.%I', tabela || '_ammi_backend_escrita', tabela);
    execute format('create policy %I on public.%I for insert to ammi_backend with check (true)', tabela || '_ammi_backend_escrita', tabela);
  end loop;
  foreach tabela in array array['vendas_pagadores', 'vendas_pix_data']
  loop
    execute format('drop policy if exists %I on public.%I', tabela || '_ammi_backend_leitura', tabela);
    execute format('create policy %I on public.%I for select to ammi_backend using (true)', tabela || '_ammi_backend_leitura', tabela);
  end loop;
end $$;
