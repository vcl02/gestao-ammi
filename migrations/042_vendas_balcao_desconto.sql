-- Migration 042: desconto na venda do balcão.
--
-- O total da venda já é o valor com desconto (o que o QR do Pix cobra e o que se espera da
-- maquininha); aqui fica só quanto foi descontado, para conferência. Os itens guardam o preço cheio.

alter table public.vendas_balcao
  add column if not exists desconto numeric(12, 2) not null default 0 check (desconto >= 0);
