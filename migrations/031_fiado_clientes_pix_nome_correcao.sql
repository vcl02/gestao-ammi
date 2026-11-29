-- Migration 031: corrige e completa o nome do Pix das clientes do Fiado.
--
-- A 030 gravou VANESSA TEODORO DE ASSUNCAO só pela semelhança do nome. O
-- extrato mais antigo mostrou que é VANESSA TEODORO DE SOUZA: os Pix de
-- R$ 49,30 (21/10) e R$ 40,00 (24/10) somam o pagamento de fiado de 29/10.
-- A Alessandra entra pelo Pix de R$ 28,90 de 22/10. Conferido pelo Victor em
-- 29/11/2026 (aplicado direto no banco no mesmo dia).

update public.fiado_clientes set pix_nome = 'ALESSANDRA TEODORO DE SOUZA COSTA' where infinitepay_id = 7729057;
update public.fiado_clientes set pix_nome = 'VANESSA TEODORO DE SOUZA' where infinitepay_id = 10675357;
