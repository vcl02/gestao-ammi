-- Migration 038: Pix de cliente que não é venda.
--
-- No Fiado, o Pix pendente ganha a situação 'nao_venda' (botão Não É Venda): além de não
-- abater o fiado, o valor sai do líquido de vendas daquele dia (e do salário da gerente),
-- como os Pix da AMMI. Ex.: R$ 50 da Bruna pela metade da Internet (Victor, 10/12/2026).

alter table public.fiado_pix_pendentes drop constraint if exists fiado_pix_pendentes_situacao_check;
alter table public.fiado_pix_pendentes add constraint fiado_pix_pendentes_situacao_check
  check (situacao in ('pendente', 'confirmado', 'ignorado', 'nao_venda'));
