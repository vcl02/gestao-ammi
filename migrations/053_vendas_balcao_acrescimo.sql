-- Migration 053: acréscimo na venda do balcão.
--
-- O carrinho tem um seletor + / − (o mesmo do Caixa Casa) ao lado do valor de ajuste: − é desconto
-- (coluna desconto, migration 042) e + é acréscimo. O total já vem com o ajuste; aqui fica só quanto
-- foi acrescentado, para conferência. Uma venda tem um ou outro, nunca os dois.

alter table public.vendas_balcao
  add column if not exists acrescimo numeric(12, 2) not null default 0 check (acrescimo >= 0);
