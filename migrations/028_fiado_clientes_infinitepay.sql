-- Migration 028: clientes da InfinitePay como sugestões de nome no Fiado.
--
-- A Edge Function infinitepay-saldo lê a lista de clientes cadastrados na
-- InfinitePay (/v1/customers) uma vez por dia e grava aqui: id da InfinitePay,
-- nome e telefone. O app só lê a tabela, para sugerir os nomes no campo Pessoa.
-- Os lançamentos do Fiado continuam guardando o nome em pessoa_nome e não
-- dependem desta tabela; nenhum cliente é apagado na sincronização.
--
-- clientes_sincronizados_em (na tabela protegida da sessão) guarda o dia da
-- última sincronização boa, para a InfinitePay ser consultada só uma vez por dia.

create table if not exists public.fiado_clientes (
  infinitepay_id bigint primary key,
  nome           text not null check (nome = btrim(nome) and nome <> ''),
  telefone       text,
  ativo          boolean not null default true,
  atualizado_em  timestamptz not null default now()
);

alter table public.fiado_clientes enable row level security;
revoke all on public.fiado_clientes from public, anon, authenticated;
grant select on public.fiado_clientes to authenticated;

drop policy if exists "auth_read" on public.fiado_clientes;
create policy "auth_read" on public.fiado_clientes
  for select to authenticated using (true);

alter table public.infinitepay_sessao
  add column if not exists clientes_sincronizados_em date;
