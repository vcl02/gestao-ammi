-- Migration 040: simulação de compra de Contas no banco (antes ficava só no aparelho, em localStorage).
--
-- Uma linha só (id = 1): se está ligada e os boletos [{ "data": "AAAA-MM-DD", "valor": 833.33 }, ...].
-- Fica separada das contas reais: nada daqui entra em contas_pagar. Descartar apaga a linha.

create table if not exists public.contas_simulacao (
  id          smallint primary key default 1 check (id = 1),
  ligada      boolean not null default true,
  parcelas    jsonb not null check (jsonb_typeof(parcelas) = 'array'),
  updated_at  timestamptz not null default now()
);

alter table public.contas_simulacao enable row level security;
revoke all on table public.contas_simulacao from anon;
grant select, insert, update, delete on table public.contas_simulacao to authenticated;

drop policy if exists "auth_all" on public.contas_simulacao;
create policy "auth_all" on public.contas_simulacao
  for all to authenticated using (true) with check (true);
