-- Migration 024: mudar a data de UMA ocorrência de conta mensal.
--
-- Ex.: o aluguel vence dia 10, mas este mês vai ser pago dia 15. A regra da
-- conta (dia_vencimento) e as outras ocorrências não mudam.
--
-- data_original é a data calculada pela regra; data é a data nova. A partir
-- da remarcação, a ocorrência passa a ser identificada pela data nova nas
-- outras tabelas (ajuste, pagamento), como qualquer ocorrência. Pular continua
-- gravando a data_original em contas_pagar_exdates.
--
-- Conta parcelada não usa esta tabela: a data da parcela é alterada direto em
-- contas_pagar_parcelas.

create table if not exists public.contas_pagar_remarcacoes (
  conta_id       uuid not null references public.contas_pagar (id) on delete cascade,
  data_original  date not null,
  data           date not null,
  primary key (conta_id, data_original),
  constraint contas_pagar_remarcacoes_data_unica unique (conta_id, data),
  constraint contas_pagar_remarcacoes_data_diferente check (data <> data_original)
);

alter table public.contas_pagar_remarcacoes enable row level security;

revoke all on table public.contas_pagar_remarcacoes from anon;
grant select, insert, update, delete on table public.contas_pagar_remarcacoes to authenticated;

drop policy if exists "auth_all" on public.contas_pagar_remarcacoes;
create policy "auth_all" on public.contas_pagar_remarcacoes
  for all to authenticated using (true) with check (true);

drop trigger if exists auditoria_linha on public.contas_pagar_remarcacoes;
create trigger auditoria_linha
  after insert or update or delete on public.contas_pagar_remarcacoes
  for each row execute function audit_private.registrar_auditoria_linha();
