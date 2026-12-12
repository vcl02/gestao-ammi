-- Migration 047: espelho do catálogo de produtos da InfinitePay.
--
-- Uma linha por variação (chave = '<produto_id>:<variacao_id>', variação vazia em produto sem
-- variação). Só a Edge Function infinitepay-saldo grava (releitura completa no máximo a cada 2 h ou
-- no Atualizar da tela Vendas, e a linha do produto na hora de cada baixa ou devolução de estoque).
-- O app só lê. produtos_sincronizados_em (na tabela protegida da sessão) guarda a última releitura
-- completa boa.

create table if not exists public.ip_produtos (
  chave             text primary key,
  produto_id        bigint not null,
  variacao_id       bigint,
  produto_nome      text not null,
  variacao_nome     text,
  sku               text,
  categoria         text,
  preco             numeric,
  preco_promocional numeric,
  quantidade        numeric,
  controla_estoque  boolean not null default false,
  disponivel        boolean not null default true,
  codigo_barras     text,
  atualizado_em     timestamptz not null default now()
);

create index if not exists ip_produtos_produto_id on public.ip_produtos (produto_id);

alter table public.ip_produtos enable row level security;
revoke all on public.ip_produtos from public, anon, authenticated;
grant select on public.ip_produtos to authenticated;

drop policy if exists "auth_read" on public.ip_produtos;
create policy "auth_read" on public.ip_produtos
  for select to authenticated using (true);

alter table public.infinitepay_sessao
  add column if not exists produtos_sincronizados_em timestamptz;
