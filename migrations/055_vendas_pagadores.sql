-- Migration 055: De/Para de pagadores de Pix recebido (pelo nome do pagador).
--
-- venda = false: o Pix nunca é venda da loja (sai de Vendas, gráfico e Salário). Antes ficava fixo
-- no código da Edge Function (AMMI PLASTICOS LTDA, desde 29/11). A gerente continua no código.
-- venda = true com descricao: o Pix é venda e aparece no Histórico da tela Vendas com essa descrição
-- (13/12: AMMI STORE EMBALAGENS = conta do Victor no Mercado Pago, que repassa vendas em boleto).
-- O nome é comparado com o título do extrato ("Pix <nome>") e com o comprador das vendas Pix da
-- InfinitePay, sem acento e sem diferença de maiúsculas; aceita sufixo (" LTDA ME"), o nome sem
-- "LTDA" e CNPJ antes do nome.
-- Aplicada em produção em 13/12 em dois passos (criada como vendas_pagadores_fora e renomeada).

create table if not exists public.vendas_pagadores (
  nome      text primary key,
  venda     boolean not null default false,
  descricao text,
  criado_em timestamptz not null default now()
);

alter table public.vendas_pagadores enable row level security;
revoke all on public.vendas_pagadores from public, anon, authenticated;
grant select on public.vendas_pagadores to authenticated;

drop policy if exists "auth_read" on public.vendas_pagadores;
create policy "auth_read" on public.vendas_pagadores
  for select to authenticated using (true);

insert into public.vendas_pagadores (nome, venda, descricao) values
  ('AMMI PLASTICOS LTDA', false, null),
  ('AMMI STORE EMBALAGENS', true, 'Boleto CONDOMINIO PACO IMPERIAL - Sacos de lixo')
on conflict (nome) do nothing;
