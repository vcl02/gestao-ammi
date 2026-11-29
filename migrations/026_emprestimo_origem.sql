-- Marca de origem dos abatimentos do Empréstimo gravados sozinhos pelo app:
-- 'extrato:<id do extrato>' para cada pagamento "Empréstimo Inteligente" lido no
-- extrato da InfinitePay. O índice único impede gravar o mesmo pagamento duas vezes.
-- Movimentos manuais (Atualizar valor atual, checkbox de quitar) ficam com origem nula
-- e servem de âncora: só pagamentos feitos depois do último manual são abatidos.
alter table public.emprestimo_lancamentos add column if not exists origem text;
create unique index if not exists emprestimo_lancamentos_origem_unico on public.emprestimo_lancamentos (origem);
