-- Migration 043: controle da baixa de estoque na InfinitePay das vendas do balcão.
--
-- Cada item é "reservado" (estoque_baixado_em preenchido) antes do PUT do produto e volta a vazio
-- se o PUT falhar; assim dois aparelhos nunca baixam o mesmo item duas vezes. A venda ganha
-- estoque_baixado_em quando todos os itens baixaram, e estoque_erro com o motivo da última falha.

alter table public.vendas_balcao_itens
  add column if not exists estoque_baixado_em timestamptz;

alter table public.vendas_balcao
  add column if not exists estoque_erro text;
