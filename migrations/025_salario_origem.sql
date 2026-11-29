-- Marca de origem dos lançamentos do Salário gravados sozinhos pelo app:
-- 'pix:<id do extrato>' para Pix enviados à gerente e 'vendas:AAAA-MM-DD' para
-- a venda do dia. O índice único impede gravar o mesmo Pix (ou o mesmo dia) duas vezes.
-- Lançamentos manuais ficam com origem nula.
alter table salario_lancamentos add column if not exists origem text;
create unique index if not exists salario_lancamentos_origem_unico on salario_lancamentos (origem);
