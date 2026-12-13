-- Migration 060: o backend .NET (papel ammi_backend) passa a poder escrever o espelho do catálogo.
--
-- 13/12: Etapa 1 da migração. Quem escreve ip_produtos/ip_categorias é decidido por ip_sincronizacao.dono
-- ('edge' ou 'backend', hoje 'edge'): só um escritor por tabela. Esta migration só dá ao backend as
-- permissões; NADA muda de dono aqui. Para ligar o backend, depois de conferir a sessão dele no /painel:
--   update public.ip_sincronizacao set dono = 'backend', alterado_em = now() where tabela = 'ip_produtos';
-- e para voltar para a Edge Function, o mesmo update com 'edge'.

grant select, insert, update, delete on public.ip_produtos to ammi_backend;
grant select, insert, update, delete on public.ip_categorias to ammi_backend;

drop policy if exists "ip_produtos_ammi_backend" on public.ip_produtos;
create policy "ip_produtos_ammi_backend" on public.ip_produtos
  for all to ammi_backend using (true) with check (true);

drop policy if exists "ip_categorias_ammi_backend" on public.ip_categorias;
create policy "ip_categorias_ammi_backend" on public.ip_categorias
  for all to ammi_backend using (true) with check (true);
