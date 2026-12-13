-- Migration 054: categorias dos produtos da InfinitePay.
--
-- ip_categorias espelha as categorias do catálogo (as que vêm nos produtos e, se der, a lista
-- /v1/categories, que traz também as vazias). ip_produtos.categoria_ids guarda os ids de todas as
-- categorias do produto (categoria segue com o nome da primeira). Só a Edge Function infinitepay-saldo
-- grava, na releitura do catálogo e quando o app troca a categoria de um produto (PUT na InfinitePay).

create table if not exists public.ip_categorias (
  id            bigint primary key,
  nome          text not null,
  atualizado_em timestamptz not null default now()
);

alter table public.ip_categorias enable row level security;
revoke all on public.ip_categorias from public, anon, authenticated;
grant select on public.ip_categorias to authenticated;

drop policy if exists "auth_read" on public.ip_categorias;
create policy "auth_read" on public.ip_categorias
  for select to authenticated using (true);

alter table public.ip_produtos
  add column if not exists categoria_ids bigint[] not null default '{}';
