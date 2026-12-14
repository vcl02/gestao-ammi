-- Migration 062: o backend .NET (papel ammi_backend) passa a poder escrever e ler o histórico de leituras (ip_leituras).
--
-- 14/12: Etapa 1 da migração, terceiro espelho. Quem escreve ip_leituras é decidido por ip_sincronizacao.dono
-- ('edge' ou 'backend', hoje 'edge'): só um escritor por tabela. Esta migration só dá ao backend as
-- permissões; NADA muda de dono aqui. Para ligar o backend (depois de testar):
--   update public.ip_sincronizacao set dono = 'backend', alterado_em = now() where tabela = 'ip_leituras';
-- e para voltar para a Edge Function, o mesmo update com 'edge'.
-- O backend lê a última leitura para reaproveitar o cartão (cache de 1 h) e como reserva quando a leitura falha.

grant select, insert on public.ip_leituras to ammi_backend;

drop policy if exists "ip_leituras_ammi_backend" on public.ip_leituras;
create policy "ip_leituras_ammi_backend" on public.ip_leituras
  for all to ammi_backend using (true) with check (true);
