-- Migration 050: um pagamento da InfinitePay (Pix do extrato ou venda da maquininha) paga no máximo
-- uma venda do balcão, mesmo com dois aparelhos casando ao mesmo tempo. O segundo update falha.

create unique index if not exists vendas_balcao_infinitepay_venda_id_unico
  on public.vendas_balcao (infinitepay_venda_id) where infinitepay_venda_id is not null;
