-- Migration 061: o backend .NET (papel ammi_backend) passa a poder escrever o espelho das vendas (ip_vendas).
--
-- 14/12: Etapa 1 da migração, segundo espelho. Quem escreve ip_vendas é decidido por ip_sincronizacao.dono
-- ('edge' ou 'backend', hoje 'edge'): só um escritor por tabela. Esta migration só dá ao backend as
-- permissões; NADA muda de dono aqui. Para ligar o backend (depois de testar):
--   update public.ip_sincronizacao set dono = 'backend', alterado_em = now() where tabela = 'ip_vendas';
-- e para voltar para a Edge Function, o mesmo update com 'edge'.
-- O backend também relê o produto vendido no PDV (ip_produtos), que ele já pode escrever (migration 060).

grant select, insert, update on public.ip_vendas to ammi_backend;

drop policy if exists "ip_vendas_ammi_backend" on public.ip_vendas;
create policy "ip_vendas_ammi_backend" on public.ip_vendas
  for all to ammi_backend using (true) with check (true);
