-- Migration 046: forma 'gratis' (botão De Graça do carrinho): venda zerada que só baixa o estoque.

alter table public.vendas_balcao drop constraint vendas_balcao_forma_check,
  add constraint vendas_balcao_forma_check check (forma = any (array['pix', 'cartao', 'dinheiro', 'fiado', 'gratis']));
