-- Migration 052: itens das vendas feitas no PDV da InfinitePay (com pedido/order_id).
--
-- Para cada venda nova com pedido, a Edge Function lê o detalhe da venda uma única vez e guarda os
-- itens ([{ produto_id, variacao_id, nome, quantidade, preco }]) em pedido_itens; pedido_lido_em marca
-- que já foi lido (mesmo sem itens), para não consultar de novo.

alter table public.ip_vendas
  add column if not exists pedido_itens jsonb,
  add column if not exists pedido_lido_em timestamptz;
