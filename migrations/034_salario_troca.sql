-- Troca: Pix que a gerente manda à loja em troca de dinheiro vivo (ou de outra conta dela).
-- Não mexe no devido nem nas vendas, só no Saldo da InfinitePay. Nasce como devolução pelo
-- extrato e o Victor marca como troca no painel (decisão de 08/12/2026).
alter table salario_lancamentos drop constraint if exists salario_lancamentos_tipo_check;
alter table salario_lancamentos add constraint salario_lancamentos_tipo_check
  check (tipo in ('venda', 'pagamento', 'devolucao', 'troca'));
