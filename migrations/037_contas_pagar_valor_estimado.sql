-- Migration 037: conta com valor estimado (ex.: Luz).
--
-- A conta entra nas projeções com o valor previsto (Luz: R$ 100). Quando a saída do extrato
-- casa pelo nome/De-Para, paga a 1ª ocorrência em aberto com o valor real, sem a tolerância de
-- R$ 3 nem a janela de 10 dias, e a ocorrência é ajustada para o valor pago (Victor, 10/12/2026).

alter table public.contas_pagar
  add column if not exists valor_estimado boolean not null default false;

update public.contas_pagar
   set valor = 100, valor_estimado = true
 where id = '6e16610f-b58b-42e1-bd0b-c61ae6937f0a'; -- Luz (ENEL;ELETROPAULO)
