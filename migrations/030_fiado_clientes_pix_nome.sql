-- Migration 030: nome com que cada cliente do Fiado aparece no Pix do extrato.
--
-- Guarda o nome do pagador (como vem no extrato da InfinitePay, sem o "Pix "
-- do título) para, mais tarde, reconhecer os Pix de cada cliente. A cópia
-- diária dos clientes da InfinitePay não envia esta coluna, então ela não é
-- sobrescrita. Os quatro nomes abaixo foram conferidos pelo Victor em 29/11/2026.

alter table public.fiado_clientes
  add column if not exists pix_nome text;

update public.fiado_clientes as cliente
set pix_nome = mapa.pix_nome
from (values
  (10675447, 'SIMONE APARECIDA RODRIGUES FRAMESCHI'),
  (7729036,  'BRUNA STEFANI FRAMESCHI'),
  (10675357, 'VANESSA TEODORO DE ASSUNCAO'),
  (10675404, 'Samara Lidia Vieira Cavalcanti')
) as mapa (infinitepay_id, pix_nome)
where cliente.infinitepay_id = mapa.infinitepay_id;
