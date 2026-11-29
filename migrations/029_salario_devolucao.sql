-- Devolução: Pix que a gerente manda de volta (pago a mais). Soma ao devido, como a venda,
-- mas não é comissão. Entra sozinha pelo extrato da InfinitePay (origem 'pix:<id>').
alter table salario_lancamentos drop constraint salario_lancamentos_tipo_check;
alter table salario_lancamentos add constraint salario_lancamentos_tipo_check
  check (tipo in ('venda', 'pagamento', 'devolucao'));
