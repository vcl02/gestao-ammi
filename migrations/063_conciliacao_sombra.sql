-- Migration 063: modo sombra do extrato no backend .NET (papel ammi_backend).
--
-- 14/12: passo 2 do plano "Salário, Fiado e Empréstimo no backend". O backend passa a LER o extrato espelhado e as
-- tabelas que a leitura do extrato alimenta (Salário, Fiado, Empréstimo), roda as mesmas regras da Edge Function e
-- guarda só as diferenças em conciliacao_sombra. NADA muda de dono e o backend NÃO escreve nas tabelas dos módulos:
-- aqui só há SELECT nelas. A Edge Function continua sendo quem grava (ip_sincronizacao.dono do ip_extrato = 'edge').

grant select on public.ip_extrato, public.salario_lancamentos, public.salario_descontos_extrato,
  public.fiado_lancamentos, public.fiado_pix_pendentes, public.fiado_clientes, public.emprestimo_lancamentos
  to ammi_backend;

do $$
declare tabela text;
begin
  foreach tabela in array array['ip_extrato', 'salario_lancamentos', 'salario_descontos_extrato', 'fiado_lancamentos',
    'fiado_pix_pendentes', 'fiado_clientes', 'emprestimo_lancamentos']
  loop
    execute format('drop policy if exists %I on public.%I', tabela || '_ammi_backend_leitura', tabela);
    execute format('create policy %I on public.%I for select to ammi_backend using (true)', tabela || '_ammi_backend_leitura', tabela);
  end loop;
end $$;

-- Diferenças abertas: some quando volta a bater. previsto = o que o backend gravaria; gravado = o que existe.
create table if not exists public.conciliacao_sombra (
  efeito       text not null,
  chave        text not null,
  movimento_id text not null,
  movimento_em timestamptz,
  previsto     text,
  gravado      text,
  primeira_vez timestamptz not null default now(),
  ultima_vez   timestamptz not null default now(),
  primary key (efeito, chave)
);

-- Última rodada de cada efeito; ligada_em marca o começo da sombra (diferença de movimento anterior = histórico).
create table if not exists public.conciliacao_sombra_estado (
  efeito     text primary key,
  ligada_em  timestamptz not null default now(),
  rodou_em   timestamptz,
  comparadas integer not null default 0,
  diferencas integer not null default 0,
  erro       text
);

alter table public.conciliacao_sombra enable row level security;
alter table public.conciliacao_sombra_estado enable row level security;
revoke all on public.conciliacao_sombra, public.conciliacao_sombra_estado from public, anon, authenticated;
grant select, insert, update, delete on public.conciliacao_sombra, public.conciliacao_sombra_estado to ammi_backend;

drop policy if exists "conciliacao_sombra_ammi_backend" on public.conciliacao_sombra;
create policy "conciliacao_sombra_ammi_backend" on public.conciliacao_sombra
  for all to ammi_backend using (true) with check (true);
drop policy if exists "conciliacao_sombra_estado_ammi_backend" on public.conciliacao_sombra_estado;
create policy "conciliacao_sombra_estado_ammi_backend" on public.conciliacao_sombra_estado
  for all to ammi_backend using (true) with check (true);
