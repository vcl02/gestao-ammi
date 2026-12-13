-- Migration 059: sessão da InfinitePay só do backend .NET (repo vcl02/ammi-backend).
--
-- 13/12: decisão do Victor: o backend tem sessão própria (a Edge Function segue com a dela em
-- infinitepay_sessao, que o backend NÃO enxerga). O app entrega ao backend o cookie que a extensão
-- do Chrome lê; o backend guarda o cookie e o JWT do read-token CRIPTOGRAFADOS (AES-GCM, chave na
-- variável SESSAO_CHAVE do Railway, que nunca passa pelo banco nem pelo repositório).
-- `modelo` é a requisição do read-token SEM cookie (url, método, corpo e cabeçalhos do navegador),
-- copiada uma única vez da sessão da Edge Function aqui embaixo, no próprio banco, para nenhum valor
-- passar pelo chat ou pelo repositório. sentry-trace e baggage ficam de fora (são por requisição).
-- Uma linha só (id = 1). O app (anon/authenticated) não enxerga a tabela.

create table if not exists public.ip_sessao_backend (
  id              smallint primary key default 1 check (id = 1),
  modelo          jsonb not null,
  cookie_cifrado  text,
  jwt_cifrado     text,
  jwt_expira_em   timestamptz,
  estado          text not null default 'sem_sessao',
  recebida_em     timestamptz,
  atualizado_em   timestamptz not null default now()
);

insert into public.ip_sessao_backend (id, modelo)
select 1, jsonb_build_object(
  'url', requisicao_read_token->>'url',
  'metodo', requisicao_read_token->>'metodo',
  'corpo', requisicao_read_token->'corpo',
  'headers', (requisicao_read_token->'headers') - 'cookie' - 'sentry-trace' - 'baggage')
from public.infinitepay_sessao
where id = 1 and requisicao_read_token is not null
on conflict (id) do nothing;

alter table public.ip_sessao_backend enable row level security;
revoke all on public.ip_sessao_backend from public, anon, authenticated;
grant select, update on public.ip_sessao_backend to ammi_backend;

drop policy if exists "ip_sessao_backend_ammi_backend" on public.ip_sessao_backend;
create policy "ip_sessao_backend_ammi_backend" on public.ip_sessao_backend
  for all to ammi_backend using (true) with check (true);
