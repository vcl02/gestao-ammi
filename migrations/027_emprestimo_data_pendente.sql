-- Empréstimo novo lido do extrato entra sem data de finalização (pendente). O app passa a
-- gravar essa data na própria dívida, então precisa de UPDATE só nessa coluna.
-- Grant é idempotente: rodar de novo não muda nada.
grant update (data_vencimento) on table public.emprestimo_lancamentos to authenticated;
