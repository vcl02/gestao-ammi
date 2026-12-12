-- Migration 045: venda do balcão zerada (100% de desconto, só baixa o estoque) e forma Fiado.
--
-- O total passa a aceitar zero e a forma ganha 'fiado' (venda que vira dívida no Fiado).

alter table public.vendas_balcao drop constraint vendas_balcao_total_check,
  add constraint vendas_balcao_total_check check (total >= 0);

alter table public.vendas_balcao drop constraint vendas_balcao_forma_check,
  add constraint vendas_balcao_forma_check check (forma = any (array['pix', 'cartao', 'dinheiro', 'fiado']));
