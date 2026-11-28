-- Migration 022: última fatura do cartão lida da InfinitePay.
--
-- A Edge Function infinitepay-saldo lê a fatura em aberto do cartão de crédito
-- (/api/credit/summary) e guarda aqui a última leitura boa: valor em reais,
-- vencimento (AAAA-MM-DD), situação da fatura e quando foi lida. Se a sessão da
-- InfinitePay cair, o app continua mostrando esse valor, marcado como antigo,
-- em vez de tirar o cartão das contas da semana.
--
-- Fica na mesma tabela protegida da sessão (RLS sem policy, fora da
-- auditoria): o app só recebe o valor pela função.

alter table public.infinitepay_sessao
  add column if not exists cartao_cache jsonb;
