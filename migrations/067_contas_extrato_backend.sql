-- Migration 067: Contas a Pagar pagas pelo extrato no backend .NET (papel ammi_backend).
--
-- 14/12: o Aluguel pago pelo Pix ao dono do imóvel e as outras contas pagas pelas saídas do extrato (boletos) saem do
-- navegador e vão para o backend. Um escritor só, decidido pela linha 'contas_extrato' de ip_sincronizacao:
--   'edge'    = o app paga, como sempre (com as listas 'aluguel' e 'saidas' da leitura do extrato). O backend só
--               guarda em contas_extrato_sombra o que ELE faria, logo antes de o app agir (modo sombra).
--   'backend' = o backend paga sozinho (também pelo job do extrato, com o app fechado) e manda as listas vazias.
--   ligar:  update public.ip_sincronizacao set dono = 'backend', alterado_em = now() where tabela = 'contas_extrato';
--   voltar: o mesmo update com dono = 'edge'.
-- O backend só escreve o que o app escrevia nessas automações: a marca do movimento, o pagamento da ocorrência (com
-- origem Saldo) e o novo valor dela (ajuste ou parcela) quando a saída pagou diferente. Nunca apaga nada.

insert into public.ip_sincronizacao (tabela) values ('contas_extrato') on conflict (tabela) do nothing;

grant select on public.contas_pagar, public.contas_pagar_exdates, public.contas_pagar_parcelas,
  public.contas_pagar_pagamentos, public.contas_pagar_ajustes, public.contas_pagar_remarcacoes,
  public.contas_pagar_pix_aluguel, public.contas_pagar_extrato
  to ammi_backend;
grant insert on public.contas_pagar_pix_aluguel, public.contas_pagar_extrato to ammi_backend;
grant insert, update (valor_pago, valor_caixa, valor_roberta) on public.contas_pagar_pagamentos to ammi_backend;
grant insert, update (valor) on public.contas_pagar_ajustes to ammi_backend;
grant update (valor) on public.contas_pagar_parcelas to ammi_backend;

do $$
declare tabela text;
begin
  foreach tabela in array array['contas_pagar', 'contas_pagar_exdates', 'contas_pagar_parcelas', 'contas_pagar_pagamentos',
    'contas_pagar_ajustes', 'contas_pagar_remarcacoes', 'contas_pagar_pix_aluguel', 'contas_pagar_extrato']
  loop
    execute format('drop policy if exists %I on public.%I', tabela || '_ammi_backend_leitura', tabela);
    execute format('create policy %I on public.%I for select to ammi_backend using (true)', tabela || '_ammi_backend_leitura', tabela);
  end loop;
  foreach tabela in array array['contas_pagar_pix_aluguel', 'contas_pagar_extrato', 'contas_pagar_pagamentos', 'contas_pagar_ajustes']
  loop
    execute format('drop policy if exists %I on public.%I', tabela || '_ammi_backend_escrita', tabela);
    execute format('create policy %I on public.%I for insert to ammi_backend with check (true)', tabela || '_ammi_backend_escrita', tabela);
  end loop;
  foreach tabela in array array['contas_pagar_pagamentos', 'contas_pagar_ajustes', 'contas_pagar_parcelas']
  loop
    execute format('drop policy if exists %I on public.%I', tabela || '_ammi_backend_atualizacao', tabela);
    execute format('create policy %I on public.%I for update to ammi_backend using (true) with check (true)', tabela || '_ammi_backend_atualizacao', tabela);
  end loop;
end $$;

-- Sombra: o que o backend faria com cada movimento (o Pix ao Fernando entra nas duas listas, por isso do_aluguel na chave) (a última previsão antes de o app gravar a marca dele).
-- conta_id/data nulos = o backend não pagaria nenhuma conta com ele.
create table if not exists public.contas_extrato_sombra (
  movimento_id    text not null,
  do_aluguel      boolean not null,
  conta_id        uuid,
  conta_descricao text,
  data            date,
  valor_pago      numeric(12,2),
  novo_valor      numeric(12,2),
  previsto_em     timestamptz not null default now(),
  primary key (movimento_id, do_aluguel)
);

alter table public.contas_extrato_sombra enable row level security;
revoke all on public.contas_extrato_sombra from public, anon, authenticated;
grant select, insert, update on public.contas_extrato_sombra to ammi_backend;

drop policy if exists contas_extrato_sombra_ammi_backend on public.contas_extrato_sombra;
create policy contas_extrato_sombra_ammi_backend on public.contas_extrato_sombra
  for all to ammi_backend using (true) with check (true);
