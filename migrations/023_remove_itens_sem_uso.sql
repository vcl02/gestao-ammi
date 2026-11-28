-- Migration 023: remove do banco o que o app não usa mais.
--
-- Backup dos dados em /mnt/project-files/backups/2026-11-28-banco-sem-uso.json
-- (pasta do projeto) e histórico das linhas em auditoria_db.
--
-- - calculadora_config: a calculadora de preço saiu em 2026-11-15.
-- - contas_pagar.categoria: classificação que só a calculadora usava.
-- - cartao_credito_lancamentos: o Cartão agora vem só leitura da InfinitePay
--   (PR #15); os 2 movimentos manuais não foram migrados para outra tabela.
-- - salario_lancamentos.conta_pagar_id / data_ocorrencia: sobra das contas
--   pessoais (migration 016), sempre nulas. A FK para contas_pagar_pagamentos
--   sai junto com as colunas.

drop table if exists public.calculadora_config;

alter table public.contas_pagar
  drop column if exists categoria;

drop table if exists public.cartao_credito_lancamentos;

alter table public.salario_lancamentos
  drop constraint if exists salario_conta_pessoal_pagamento_fkey,
  drop column if exists conta_pagar_id,
  drop column if exists data_ocorrencia;
