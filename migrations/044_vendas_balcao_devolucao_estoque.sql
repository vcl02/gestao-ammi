-- Migration 044: devolução ao estoque da InfinitePay das vendas do balcão canceladas depois de pagas.
--
-- Cancelar uma venda paga cuja baixa já foi feita faz a Edge Function somar as unidades de volta no
-- catálogo. A venda é reservada (estoque_devolvido_em preenchido) antes do PUT e volta a vazio se ele
-- falhar, para nunca devolver duas vezes.

alter table public.vendas_balcao
  add column if not exists estoque_devolvido_em timestamptz;
