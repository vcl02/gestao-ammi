-- Migration 041: vendas no balcão (carrinho do app), passo 2 da venda com estoque.
--
-- Cada venda guarda os itens escolhidos no app (cópia do nome e do preço do catálogo da
-- InfinitePay naquele momento) e a forma de pagamento. Pix e cartão nascem 'aguardando' e viram
-- 'paga' quando casarem com o extrato ou com a lista de vendas (passos 3 e 4); dinheiro já nasce
-- 'paga'. infinitepay_venda_id guarda o que casou (id da venda ou do movimento), sem repetir.
-- estoque_baixado_em fica vazio até existir a baixa na InfinitePay (passo 5).

create table if not exists public.vendas_balcao (
  id                    uuid primary key default gen_random_uuid(),
  criada_em             timestamptz not null default now(),
  forma                 text not null check (forma in ('pix', 'cartao', 'dinheiro')),
  total                 numeric(12, 2) not null check (total > 0),
  situacao              text not null default 'aguardando' check (situacao in ('aguardando', 'paga', 'cancelada')),
  paga_em               timestamptz,
  infinitepay_venda_id  text unique,
  estoque_baixado_em    timestamptz
);

create table if not exists public.vendas_balcao_itens (
  id           uuid primary key default gen_random_uuid(),
  venda_id     uuid not null references public.vendas_balcao (id) on delete cascade,
  produto_id   bigint not null,
  variacao_id  bigint,
  nome         text not null,
  preco        numeric(12, 2) not null check (preco >= 0),
  quantidade   integer not null check (quantidade > 0)
);

create index if not exists vendas_balcao_itens_venda_id on public.vendas_balcao_itens (venda_id);

alter table public.vendas_balcao enable row level security;
alter table public.vendas_balcao_itens enable row level security;
revoke all on table public.vendas_balcao from anon;
revoke all on table public.vendas_balcao_itens from anon;
grant select, insert, update, delete on table public.vendas_balcao to authenticated;
grant select, insert, update, delete on table public.vendas_balcao_itens to authenticated;

drop policy if exists "auth_all" on public.vendas_balcao;
create policy "auth_all" on public.vendas_balcao
  for all to authenticated using (true) with check (true);
drop policy if exists "auth_all" on public.vendas_balcao_itens;
create policy "auth_all" on public.vendas_balcao_itens
  for all to authenticated using (true) with check (true);

drop trigger if exists auditoria_linha on public.vendas_balcao;
create trigger auditoria_linha
  after insert or update or delete on public.vendas_balcao
  for each row execute function audit_private.registrar_auditoria_linha();
drop trigger if exists auditoria_linha on public.vendas_balcao_itens;
create trigger auditoria_linha
  after insert or update or delete on public.vendas_balcao_itens
  for each row execute function audit_private.registrar_auditoria_linha();
