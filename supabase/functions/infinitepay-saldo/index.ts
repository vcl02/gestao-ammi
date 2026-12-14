// Edge Function infinitepay-saldo: busca o saldo da conta InfinitePay.
//
// A InfinitePay não tem API pública para isso; reproduzimos as mesmas
// requisições do painel web (app.infinitepay.io), copiadas pelo usuário no
// DevTools como cURL e coladas no app. Elas ficam só na tabela
// infinitepay_sessao (sem acesso pelo navegador) e nunca voltam na resposta:
// o app recebe só o saldo e as datas de expiração.
//
// Fluxo: cURL do read-token (cookie) → JWT (~30 min, guardado em cache) →
// cURL do balance com o Bearer trocado pelo JWT atual. Com o mesmo JWT, busca
// também o valor a receber nos próximos dias (payments_overview) e a fatura do
// cartão de crédito (credit/summary). A última fatura lida com sucesso fica em
// cache na tabela, para o app continuar mostrando o cartão se a sessão cair.
// A ação 'vendas' usa o mesmo JWT para buscar o total vendido em um dia
// (sales-index), que o Salário usa para registrar a comissão do dia. A ação
// 'pagamentos_pix' lê o extrato e grava os Pix enviados à gerente como pagamento; a mesma leitura
// grava como desconto no Salário as saídas do De/Para salario_descontos_extrato (ex.: PRODATA → Metrô); a mesma leitura
// lança no Empréstimo os movimentos "Empréstimo Inteligente" (pagamentos e créditos) feitos depois do último ajuste manual.
// A mesma leitura devolve os Pix enviados ao dono do imóvel, que o app usa para pagar o Aluguel,
// e as outras saídas (boletos pagos), que o app casa com as Contas a Pagar pelo nome.
// A mesma leitura também lança no Fiado os Pix recebidos das clientes que devem (ou deixa para confirmar).
// A ação 'clientes' copia, uma vez por dia, os clientes cadastrados na InfinitePay para fiado_clientes
// (sugestões de nome no Fiado).
// A ação 'produtos' mantém o espelho ip_produtos do catálogo da InfinitePay (relê no máximo a cada 2 h
// ou com forcar), que a tela Vendas lê.
// A ação 'trocar_categoria' grava na InfinitePay só as categorias de um produto (mesmo PUT da baixa).
// A ação 'baixar_estoque' grava na InfinitePay: regrava os produtos das vendas pagas
// do balcão com a quantidade menos a vendida (ver baixarEstoqueDasVendas) e devolve a quantidade das
// vendas canceladas depois de baixadas (ver devolverEstoqueDasVendas).
//
// Corpo aceito (POST):
//   { acao: 'saldo', manual? }  (manual: Atualizar do app; relê a fatura do cartão se tiver mais de 10 min)
//   { acao: 'vendas', data: 'AAAA-MM-DD' }  resposta: { estado, data, liquido?, bruto?, quantidade?, status_ignorados? }
//   { acao: 'pagamentos_pix' }  resposta: { estado, encontrados?, emprestimo?, fora_das_vendas?, extras_das_vendas?, fiado?, aluguel?, saidas?, pix_recebidos? }
//   { acao: 'clientes' }  resposta: { estado, sincronizados?, ja_sincronizado? }
//   { acao: 'vendas_cartao' }  resposta: { estado, vendas?: [{ id, valor, data_hora }] }  (maquininha, ontem e hoje)
//   { acao: 'baixar_estoque' }  resposta: { estado, baixados?: [{ produto_id, variacao_id, quantidade }], falha? }
//   { acao: 'produtos' }  resposta: { estado, produtos?: [{ id, nome, sku, categoria, variacoes: [...] }] }
//   { acao: 'trocar_categoria', produto_id, categoria_ids: [ids] }  resposta: { estado }  (PUT do produto na InfinitePay)
//   { acao: 'salvar', curl }  um ou os dois cURLs no mesmo texto (bash ou cmd)
//   { acao: 'salvar_cookie', cookie }  só o cookie novo, mandado pela extensão do Chrome (extensao-chrome/)
//
// Resposta: { estado, saldo?, a_receber?, cartao?, validades?, erros?, chaves? }, com estado em
//   ok | sem_sessao | curl_invalido | sessao_expirada | bloqueado_cloudflare | limite | formato_desconhecido | erro
//   (limite = a InfinitePay respondeu 429, excesso de chamadas)
//
// Para não ser bloqueado: as chamadas à InfinitePay saem uma de cada vez, com um intervalo mínimo
// entre elas (chamarApi); o JWT é reaproveitado até perto de vencer; 401/403/429 nunca são repetidos
// (só o 401 de uma API de dados troca o JWT uma vez); a fatura do cartão é relida no máximo a cada
// CARTAO_CACHE_MS; e todas as chamadas levam o user-agent e os cabeçalhos do navegador do cURL colado.

import { createClient } from 'npm:@supabase/supabase-js@2';

const INFINITEPAY_HOST = 'app.infinitepay.io';
const CAMINHO_READ_TOKEN = '/api/session/read-token';
const CAMINHO_BALANCE = '/api/balance';
const CAMINHO_CARTAO = '/api/credit/summary';
const RECEBIVEIS_URL = 'https://infinitepay-api-v2.services.production.infinitepay.io/transaction_payments/payments_overview';
const RECEBIVEIS_DIAS = 4;
const VENDAS_URL = 'https://infinitepay-sales-indexer.services.production.infinitepay.io/sales-index/v1/sales/counted';
// Status somados no líquido. paid + approved = R$ 407,23, o "Valor líquido" do painel em 28/11/2026.
const VENDAS_STATUS_SOMADOS = new Set(['paid', 'approved']);
// Extrato da conta (o mesmo do painel); a 1ª página traz os 100 movimentos mais recentes.
// SUPOSIÇÃO: aceita o mesmo JWT do read-token, como o sales-index.
const EXTRATO_URL = 'https://cloudwalk-statement-api.services.production.infinitepay.io/api/statements?limit=100';
// Pix enviados a este nome viram pagamento do Salário. Só a partir de PIX_GERENTE_DESDE: o que veio
// antes já foi lançado à mão (o último lançamento manual é de 29/11/2026 às 11:57).
const PIX_GERENTE_NOME = 'Isabella Rodrigues de Barros';
const PIX_GERENTE_DESDE = '2026-11-29T11:58:00-03:00';
// Pix recebidos da gerente a partir daqui são devolução (sobe o devido de volta). Os de antes
// continuam ignorados (decisão do Victor, 29/11/2026).
const PIX_DEVOLUCAO_DESDE = '2026-11-29T14:45:00-03:00';
// De/Para das saídas do extrato que viram desconto no Salário (ex.: PRODATA → Metrô).
const TABELA_SALARIO_DESCONTOS = 'salario_descontos_extrato';
// Pix recebidos destes pagadores não são venda da loja: o app tira o valor do líquido do dia
// antes de calcular o salário. A lista fica no banco (vendas_pagadores com venda = false, migration
// 055: AMMI PLASTICOS LTDA desde 29/11) mais a própria gerente, cujo Pix é devolução ou troca, nunca
// venda (08/12/2026). Se a tabela não puder ser lida, vale a reserva.
const TABELA_PAGADORES = 'vendas_pagadores';
const PIX_FORA_DAS_VENDAS_RESERVA = ['AMMI PLASTICOS LTDA'];

// Pix destes pagadores (vendas_pagadores com venda = true) SÃO venda, mas a InfinitePay não os
// conta (13/12: os 2 Pix da AMMI SHADAY EMBALAGENS não vieram na lista de vendas nem no total do
// dia). Somados por dia em extras_das_vendas; o app soma ao líquido. Se algum vier também na lista de
// vendas (ip_vendas, Pix de mesmo valor a até 3 min), não entra, para não contar duas vezes.
async function pixExtrasDasVendasPorDia(itens: any[]) {
  const { data: pagadores } = await admin.from(TABELA_PAGADORES).select('nome').eq('venda', true);
  const nomes = (pagadores ?? []).map((linha: any) => String(linha.nome));
  if (!nomes.length) return {};
  const candidatos = itens.filter((item: any) => item?.direction === 'in' && item?.type === 'Pix' && !item?.striked
    && tituloDePagadorFora(item?.title, nomes) && Number.isFinite(Number(item?.rawAmount)) && Number(item.rawAmount) > 0);
  if (!candidatos.length) return {};
  const desde = new Date(Math.min(...candidatos.map((item: any) => Date.parse(item.dateTime))) - 5 * 60 * 1000).toISOString();
  const { data: listadas } = await admin.from('ip_vendas').select('valor, data_hora').eq('tipo', 'pix').gte('data_hora', desde);
  const porDia: Record<string, number> = {};
  for (const item of candidatos) {
    const centavos = Math.round(Number(item.rawAmount));
    const jaNaLista = (listadas ?? []).some((venda: any) => Math.round(Number(venda.valor) * 100) === centavos
      && Math.abs(Date.parse(venda.data_hora) - Date.parse(item.dateTime)) <= 3 * 60 * 1000);
    if (jaNaLista) continue;
    const dia = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(item.dateTime));
    porDia[dia] = Math.round(((porDia[dia] ?? 0) + centavos / 100) * 100) / 100;
  }
  return porDia;
}

// Nomes cujo Pix recebido nunca é venda: os do banco e a gerente.
async function pagadoresForaDasVendas() {
  const { data, error } = await admin.from(TABELA_PAGADORES).select('nome').eq('venda', false);
  const doBanco = error || !data ? PIX_FORA_DAS_VENDAS_RESERVA : data.map((linha: any) => String(linha.nome));
  return [...doBanco, PIX_GERENTE_NOME];
}
// Pix enviados a este nome são pagamento do Aluguel com o Saldo (decisão do Victor, 29/11/2026).
// O título pode trazer o sobrenome completo, então basta começar com "Pix Fernando Silva".
// Conta desde o começo de 29/11/2026, para pegar o Pix do aluguel daquela manhã (teste do Victor).
const PIX_ALUGUEL_NOME = 'Fernando Silva';
const PIX_ALUGUEL_DESDE = '2026-11-29T00:00:00-03:00';
// Saídas do extrato (boletos pagos etc.) a partir daqui pagam sozinhas as Contas a Pagar
// (pedido do Victor, 08/12/2026, começando pelo boleto da Junco daquele dia).
const SAIDAS_CONTAS_DESDE = '2026-12-08T00:00:00-03:00';
// Pix recebidos de clientes do Fiado (fiado_clientes.pix_nome) feitos a partir daqui abatem a dívida
// (decisão do Victor, 29/11/2026); os de antes já foram lançados à mão.
const FIADO_PIX_DESDE = '2026-11-29T11:00:00-03:00';
// Pix de quem não deve só vai para conferir a partir daqui (10/12/2026), para não trazer de
// volta os Pix antigos que já passaram como compra.
const FIADO_PIX_SEM_DIVIDA_DESDE = '2026-12-10T15:45:00-03:00';
const TABELA_FIADO = 'fiado_lancamentos';
const TABELA_FIADO_PENDENTES = 'fiado_pix_pendentes';
const TABELA_SALARIO = 'salario_lancamentos';
// Pagamentos do empréstimo da InfinitePay aparecem no extrato com este tipo, saindo da conta.
const EMPRESTIMO_TIPO_EXTRATO = 'Emprestimo Inteligente';
const TABELA_EMPRESTIMO = 'emprestimo_lancamentos';
// Clientes cadastrados na InfinitePay (mesmo JWT), 100 por página; resposta { data[], pagination.total_pages }
// conferida em 2026-11-29.
const CLIENTES_URL = 'https://infinitepay-sales.services.production.infinitepay.io/v1/customers';
const TABELA_CLIENTES = 'fiado_clientes';
// Catálogo de produtos (mesmo host e JWT dos clientes). Mesmos parâmetros do painel (cURL do Victor,
// 12/12/2026), que pagina de 20 em 20 por offset. Preços em centavos; quantity da variação vem como texto.
const PRODUTOS_URL = 'https://infinitepay-sales.services.production.infinitepay.io/v1/products';
const PRODUTOS_POR_PAGINA = 20;
// Lista de categorias (mesmo host e JWT; vista no HAR de 12/12, formato da resposta ainda não visto).
const CATEGORIAS_URL = 'https://infinitepay-sales.services.production.infinitepay.io/v1/categories';
const TABELA_CATEGORIAS = 'ip_categorias';
const PRODUTOS_POR_PAGINA_TENTATIVA = 100;
// Lista de vendas aprovadas (cURL do Victor, 12/12/2026): [{ id, order_id, datetime (UTC), type, amount
// e net_amount em centavos, method, origin ... }]. Dinheiro lançado no PDV vem com type 'money'.
const VENDAS_LISTA_URL = 'https://infinitepay-sales.services.production.infinitepay.io/v1/orders/reports/sales';
// Trava contra laço infinito se a API ignorar o offset: 100 páginas = 2.000 produtos.
const PRODUTOS_PAGINAS_MAXIMAS = 100;
const FUSO = 'America/Sao_Paulo';
const TABELA = 'infinitepay_sessao';
const TAMANHO_MAXIMO_CURL = 100_000;
// Intervalo mínimo entre duas chamadas à InfinitePay (na mesma instância da função) e tempo máximo de cada uma.
const INTERVALO_ENTRE_CHAMADAS_MS = 300;
const TEMPO_MAXIMO_CHAMADA_MS = 15_000;
// A fatura do cartão muda pouco: a leitura boa vale por 1 hora antes de pedir de novo.
const CARTAO_CACHE_MS = 60 * 60 * 1000;
// No Atualizar manual ({ acao: 'saldo', manual: true }) a fatura é relida se a última leitura tiver mais
// de 10 min (no máximo 1 chamada a mais por Atualizar; as consultas automáticas seguem com 1 hora).
const CARTAO_CACHE_MANUAL_MS = 10 * 60 * 1000;
// Cabeçalhos do navegador copiados do cURL colado e repetidos em todas as chamadas.
const CABECALHOS_DO_NAVEGADOR = ['user-agent', 'accept-language', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform'];

const cabecalhosCors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Cabeçalhos que o fetch do servidor calcula sozinho ou que quebrariam a resposta.
const CABECALHOS_IGNORADOS = new Set(['host', 'content-length', 'connection', 'accept-encoding']);

// Opções do curl que consomem o próximo argumento.
const OPCOES_COM_ARGUMENTO = new Set([
  '-H', '--header', '-b', '--cookie', '-X', '--request', '-d', '--data', '--data-raw', '--data-binary',
  '--data-ascii', '-A', '--user-agent', '-e', '--referer', '--url', '-o', '--output', '-u', '--user',
]);

type Requisicao = { url: string; metodo: string; headers: Record<string, string>; corpo: string | null };

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

// Uma chamada à InfinitePay por vez, com INTERVALO_ENTRE_CHAMADAS_MS entre elas: evita rajadas.
let filaDeChamadas: Promise<unknown> = Promise.resolve();
let ultimaChamadaMs = 0;
function chamarApi(url: string, opcoes: RequestInit = {}): Promise<Response> {
  const vez = filaDeChamadas.then(async () => {
    const espera = ultimaChamadaMs + INTERVALO_ENTRE_CHAMADAS_MS - Date.now();
    if (espera > 0) await new Promise((resolver) => setTimeout(resolver, espera));
    ultimaChamadaMs = Date.now();
    const inicio = Date.now();
    try {
      const resposta = await fetch(url, { ...opcoes, signal: AbortSignal.timeout(TEMPO_MAXIMO_CHAMADA_MS) });
      emSegundoPlano(rastrearChamada(url, opcoes.method ?? 'GET', inicio, resposta.clone()));
      return resposta;
    } catch (erro) {
      emSegundoPlano(rastrearChamada(url, opcoes.method ?? 'GET', inicio, null));
      throw erro;
    }
  });
  filaDeChamadas = vez.catch(() => null);
  return vez;
}

// ===== Rastreio (painel de rastreabilidade do backend, migration 058) =====
// Cada chamada à InfinitePay vira uma linha em rastreio_chamadas (só metadados: caminho sem query e com
// ids trocados por :id, status, duração, resultado) e o formato da resposta (campos caminho:tipo, sem
// valores) vai para rastreio_formatos. O mesmo algoritmo existe no backend .NET (Rastreio/Formato.cs):
// mudar um exige mudar o outro, senão o painel acusa "Formato Novo" sem ter mudado nada.
// Falha aqui nunca derruba a chamada: só vai para o log.
const RASTREIO_PROFUNDIDADE_MAXIMA = 8;
const RASTREIO_ITENS_POR_LISTA = 200;
const RASTREIO_CAMPOS_MAXIMOS = 3000;
// Pausa das automáticas depois de um 429, igual à do app: 10 min, dobrando até 1 h.
const PAUSA_INICIAL_MS = 10 * 60 * 1000;
const PAUSA_MAXIMA_MS = 60 * 60 * 1000;

// Deixa o rastreio terminar depois da resposta ao app, sem atrasá-la.
function emSegundoPlano(tarefa: Promise<unknown>) {
  const segura = tarefa.catch((erro) => console.error('rastreio', (erro as Error)?.message ?? erro));
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(segura);
}

// Caminho com ids trocados por :id (só números, uuid ou código longo com dígitos).
function caminhoModelo(caminho: string) {
  return caminho.split('/').map((parte) => (
    /^\d+$/.test(parte) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parte)
      || (parte.length >= 16 && /\d/.test(parte) && /^[A-Za-z0-9_-]+$/.test(parte)) ? ':id' : parte
  )).join('/');
}

// Lista ordenada dos campos de um JSON, como caminho:tipo ($.data[].price:number). Nulos não entram,
// listas juntam os campos de todos os itens (até RASTREIO_ITENS_POR_LISTA).
function camposDoFormato(valor: unknown, caminho = '$', profundidade = 0, saida = new Set<string>()) {
  if (saida.size >= RASTREIO_CAMPOS_MAXIMOS || valor === null || valor === undefined) return saida;
  if (Array.isArray(valor)) {
    saida.add(`${caminho}:array`);
    if (profundidade < RASTREIO_PROFUNDIDADE_MAXIMA) {
      valor.slice(0, RASTREIO_ITENS_POR_LISTA).forEach((item) => camposDoFormato(item, `${caminho}[]`, profundidade + 1, saida));
    }
  } else if (typeof valor === 'object') {
    saida.add(`${caminho}:object`);
    if (profundidade < RASTREIO_PROFUNDIDADE_MAXIMA) {
      Object.entries(valor as Record<string, unknown>).forEach(([chave, item]) => camposDoFormato(item, `${caminho}.${chave}`, profundidade + 1, saida));
    }
  } else if (['string', 'number', 'boolean'].includes(typeof valor)) {
    saida.add(`${caminho}:${typeof valor}`);
  }
  return saida;
}

// Ordena como o backend (ordinal, por código UTF-16) para a assinatura bater.
function ordenarOrdinal(lista: string[]) {
  return lista.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function assinaturaDosCampos(campos: string[]) {
  const bytes = new TextEncoder().encode(campos.join('\n'));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash.slice(0, 8)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function resultadoDaResposta(resposta: Response | null) {
  if (!resposta) return 'falha_rede';
  if (bloqueioCloudflare(resposta)) return 'bloqueado_cloudflare';
  if (resposta.status === 429) return 'limite';
  if (resposta.status === 401 || resposta.status === 403) return 'sessao_expirada';
  return resposta.ok ? 'ok' : 'erro';
}

async function rastrearChamada(url: string, metodo: string, inicioMs: number, resposta: Response | null) {
  const endereco = new URL(url);
  const caminho = caminhoModelo(endereco.pathname);
  const resultado = resultadoDaResposta(resposta);
  let formato: string | null = null;
  let bytes: number | null = null;
  if (resposta) {
    const texto = await resposta.text().catch(() => '');
    bytes = new TextEncoder().encode(texto).length;
    if ((resposta.headers.get('content-type') ?? '').includes('json') && texto) {
      try {
        const campos = ordenarOrdinal([...camposDoFormato(JSON.parse(texto))]);
        formato = await assinaturaDosCampos(campos);
        const endpoint = `${metodo.toUpperCase()} ${endereco.host}${caminho}`;
        const { error } = await admin.rpc('rastreio_registrar_formato', { p_endpoint: endpoint, p_assinatura: formato, p_campos: campos });
        if (error) console.error('rastreio formato', error.message);
      } catch {
        formato = null;
      }
    }
  }
  const { error } = await admin.from('rastreio_chamadas').insert({
    origem: 'edge', servico: 'infinitepay', metodo: metodo.toUpperCase(), host: endereco.host, caminho,
    status: resposta?.status ?? null, duracao_ms: Date.now() - inicioMs, resultado, formato, bytes,
  });
  if (error) console.error('rastreio chamada', error.message);
  if (resultado === 'limite') await pausarPorLimite();
}

// 429: grava a pausa no banco, que o backend respeita (o app segue com a pausa dele no navegador).
async function pausarPorLimite() {
  const { data } = await admin.from('ip_controle').select('pausa_ms').eq('id', 1).maybeSingle();
  const pausa = data?.pausa_ms ? Math.min(data.pausa_ms * 2, PAUSA_MAXIMA_MS) : PAUSA_INICIAL_MS;
  const agora = Date.now();
  await admin.from('ip_controle').update({
    pausado_ate: new Date(agora + pausa).toISOString(), pausa_ms: pausa, motivo: 'limite (edge)', atualizado_em: new Date(agora).toISOString(),
  }).eq('id', 1);
}

// Quem faz a sincronização de um espelho (ip_sincronizacao, migration 058). Sem a tabela, vale 'edge'.
async function donoDoEspelho(tabela: string): Promise<{ dono: string; sincronizado_em: string | null }> {
  const { data } = await admin.from('ip_sincronizacao').select('dono, sincronizado_em').eq('tabela', tabela).maybeSingle();
  return { dono: data?.dono ?? 'edge', sincronizado_em: data?.sincronizado_em ?? null };
}

// Cabeçalhos do navegador do Victor (user-agent etc.), tirados do cURL do read-token ou do balance.
function cabecalhosDoNavegador(sessao: Record<string, any>) {
  const origem = { ...(sessao.requisicao_read_token?.headers ?? {}), ...(sessao.requisicao_balance?.headers ?? {}) };
  return Object.fromEntries(CABECALHOS_DO_NAVEGADOR.filter((nome) => origem[nome]).map((nome) => [nome, origem[nome]]));
}

// Estado de uma resposta recusada, ou null se ela veio boa.
function estadoDaRecusa(resposta: Response): { estado: string; status: number } | null {
  if (bloqueioCloudflare(resposta)) return { estado: 'bloqueado_cloudflare', status: resposta.status };
  if (resposta.status === 429) return { estado: 'limite', status: 429 };
  if (resposta.status === 401 || resposta.status === 403) return { estado: 'sessao_expirada', status: resposta.status };
  if (!resposta.ok) return { estado: 'erro', status: resposta.status };
  return null;
}

// Devolve JSON com os cabeçalhos de CORS do app.
function responder(corpo: Record<string, unknown>) {
  return new Response(JSON.stringify(corpo), {
    headers: { ...cabecalhosCors, 'content-type': 'application/json' },
  });
}

// Quebra o texto colado em argumentos, como o shell faria (aspas simples, $'...', aspas duplas).
// O formato cmd do Chrome (^" e ^ no fim da linha) é convertido antes.
function tokenizarCurl(textoOriginal: string): string[] {
  let texto = textoOriginal;
  if (/\^"|\^\r?\n/.test(texto)) texto = texto.replace(/\^\r?\n/g, ' ').replace(/\^(.)/g, '$1');
  texto = texto.replace(/\\\r?\n/g, ' ');

  const tokens: string[] = [];
  let i = 0;
  const fimSemAspas = () => { throw new Error('aspas sem fechar no cURL'); };
  while (i < texto.length) {
    if (/\s/.test(texto[i])) { i += 1; continue; }
    let atual = '';
    while (i < texto.length && !/\s/.test(texto[i])) {
      const c = texto[i];
      if (c === "'") {
        const fim = texto.indexOf("'", i + 1);
        if (fim < 0) fimSemAspas();
        atual += texto.slice(i + 1, fim);
        i = fim + 1;
      } else if (c === '$' && texto[i + 1] === "'") {
        i += 2;
        while (i < texto.length && texto[i] !== "'") {
          if (texto[i] === '\\') {
            const proximo = texto[i + 1];
            atual += ({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[proximo] ?? proximo;
            i += 2;
          } else {
            atual += texto[i];
            i += 1;
          }
        }
        if (i >= texto.length) fimSemAspas();
        i += 1;
      } else if (c === '"') {
        i += 1;
        while (i < texto.length && texto[i] !== '"') {
          if (texto[i] === '\\' && '"\\$`'.includes(texto[i + 1])) {
            atual += texto[i + 1];
            i += 2;
          } else {
            atual += texto[i];
            i += 1;
          }
        }
        if (i >= texto.length) fimSemAspas();
        i += 1;
      } else if (c === '\\') {
        atual += texto[i + 1] ?? '';
        i += 2;
      } else {
        atual += c;
        i += 1;
      }
    }
    tokens.push(atual);
  }
  return tokens;
}

// Monta URL, método, cabeçalhos e corpo a partir dos argumentos de um curl.
function interpretarCurl(argumentos: string[]): Requisicao {
  let url = '';
  let metodo = '';
  let corpo: string | null = null;
  const headers: Record<string, string> = {};
  const cookies: string[] = [];

  for (let i = 0; i < argumentos.length; i += 1) {
    const argumento = argumentos[i];
    if (OPCOES_COM_ARGUMENTO.has(argumento)) {
      const valor = argumentos[i + 1] ?? '';
      i += 1;
      if (argumento === '-H' || argumento === '--header') {
        const separador = valor.indexOf(':');
        if (separador > 0) headers[valor.slice(0, separador).trim().toLowerCase()] = valor.slice(separador + 1).trim();
      } else if (argumento === '-b' || argumento === '--cookie') cookies.push(valor);
      else if (argumento === '-X' || argumento === '--request') metodo = valor.toUpperCase();
      else if (argumento.startsWith('-d') || argumento.startsWith('--data')) corpo = valor;
      else if (argumento === '-A' || argumento === '--user-agent') headers['user-agent'] = valor;
      else if (argumento === '-e' || argumento === '--referer') headers.referer = valor;
      else if (argumento === '--url') url = valor;
    } else if (!argumento.startsWith('-') && !url) {
      url = argumento;
    }
  }

  if (cookies.length) headers.cookie = [headers.cookie, ...cookies].filter(Boolean).join('; ');
  for (const nome of Object.keys(headers)) {
    if (CABECALHOS_IGNORADOS.has(nome) || nome.startsWith(':')) delete headers[nome];
  }
  return { url, metodo: metodo || (corpo === null ? 'GET' : 'POST'), headers, corpo };
}

// Separa os cURLs colados, identifica qual é o read-token e qual é o balance, e valida o básico.
function lerCurlsColados(texto: string) {
  const erros: string[] = [];
  const resultado: { readToken?: Requisicao; balance?: Requisicao } = {};
  if (texto.length > TAMANHO_MAXIMO_CURL) return { erros: ['Texto grande demais.'], resultado };

  let tokens: string[];
  try {
    tokens = tokenizarCurl(texto);
  } catch (erro) {
    return { erros: [(erro as Error).message], resultado };
  }

  const blocos: string[][] = [];
  for (const token of tokens) {
    if (/^curl(\.exe)?$/i.test(token)) blocos.push([]);
    else if (blocos.length) blocos[blocos.length - 1].push(token);
  }
  if (!blocos.length) return { erros: ['Nenhum comando curl encontrado.'], resultado };

  for (const bloco of blocos) {
    const requisicao = interpretarCurl(bloco);
    let url: URL;
    try {
      url = new URL(requisicao.url);
    } catch {
      erros.push('cURL sem URL válida.');
      continue;
    }
    if (url.protocol !== 'https:' || url.hostname !== INFINITEPAY_HOST) {
      erros.push(`URL fora da InfinitePay: ${url.hostname}`);
    } else if (url.pathname === CAMINHO_READ_TOKEN) {
      resultado.readToken = requisicao;
    } else if (url.pathname === CAMINHO_BALANCE) {
      resultado.balance = requisicao;
    } else {
      erros.push(`cURL não reconhecido: ${url.pathname}`);
    }
  }

  const readToken = resultado.readToken;
  if (readToken) {
    // Desde 08/12 o painel manda o read-token sem corpo (antes era { user_id }); os dois valem.
    if (!readToken.headers.cookie) erros.push('O cURL do read-token está sem cookie.');
  }
  const bearer = resultado.balance?.headers.authorization;
  if (resultado.balance && !/^Bearer\s+\S+/i.test(bearer ?? '')) erros.push('O cURL do balance está sem Bearer.');
  if (!readToken && !resultado.balance) erros.push('Cole o cURL do read-token e/ou do balance.');
  return { erros, resultado };
}

// Lê a data de expiração (exp) de um JWT, sem validar assinatura.
function expiracaoDoJwt(jwt: string | null | undefined): string | null {
  try {
    const parte = jwt!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(parte));
    return typeof exp === 'number' ? new Date(exp * 1000).toISOString() : null;
  } catch {
    return null;
  }
}

// Valor de um cookie dentro do cabeçalho "a=1; b=2".
function valorCookie(cabecalho: string, nome: string): string | null {
  for (const parte of cabecalho.split(';')) {
    const [chave, ...resto] = parte.trim().split('=');
    if (chave === nome) return resto.join('=');
  }
  return null;
}

// Datas de expiração da sessão, para o app mostrar com cores.
// SUPOSIÇÕES: ifp_token_exp é um timestamp (segundos ou ms) ou data ISO; o
// ipdashboard_session segue o formato Iron (Fe26.2*…), cujo 6º campo é a expiração em ms.
function validadesDaSessao(cookie: string, jwtExpiraEm: string | null) {
  const paraIso = (valor: string | null) => {
    if (!valor) return null;
    const numero = Number(valor);
    const data = Number.isFinite(numero) && numero > 0 ? new Date(numero < 1e12 ? numero * 1000 : numero) : new Date(valor);
    return Number.isNaN(data.getTime()) ? null : data.toISOString();
  };
  let iron: string | null = null;
  try {
    const partes = decodeURIComponent(valorCookie(cookie, 'ipdashboard_session') ?? '').split('*');
    if (partes[0] === 'Fe26.2') iron = paraIso(partes[5] || null);
  } catch {
    iron = null;
  }
  let tokenExp: string | null = null;
  try {
    tokenExp = paraIso(decodeURIComponent(valorCookie(cookie, 'ifp_token_exp') ?? ''));
  } catch {
    tokenExp = null;
  }
  return { ifp_token_exp: tokenExp, ipdashboard_session: iron, jwt: jwtExpiraEm };
}

// Diz se a recusa veio da Cloudflare (página HTML de desafio) e não da InfinitePay.
function bloqueioCloudflare(resposta: Response) {
  return resposta.headers.has('cf-mitigated')
    || (!resposta.ok && (resposta.headers.get('content-type') ?? '').includes('text/html'));
}

// O /api/balance devolve { total, free, premint, frozen, restricted, ... } em
// centavos; o saldo disponível (o "Seu saldo" do painel) é o free. Confirmado
// no teste real: free 47901 = R$ 479,01. O app recebe em reais.
function extrairSaldo(corpo: Record<string, any>): number | null {
  const free = typeof corpo?.free === 'string' ? Number(corpo.free) : corpo?.free;
  if (typeof free !== 'number' || !Number.isFinite(free)) return null;
  return Math.round(free) / 100;
}

// Período do "a receber": de amanhã até amanhã + 3 (4 dias corridos), no fuso de
// São Paulo. No pior caso, a venda de sexta cai 3 dias depois.
// SUPOSIÇÃO: o until da API inclui o último dia.
function periodoAReceber(agora = new Date()) {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(agora); // AAAA-MM-DD
  const somarDias = (dias: number) => {
    const data = new Date(`${hoje}T12:00:00Z`);
    data.setUTCDate(data.getUTCDate() + dias);
    return data.toISOString().slice(0, 10);
  };
  return { since: somarDias(1), until: somarDias(RECEBIVEIS_DIAS), dias: Array.from({ length: RECEBIVEIS_DIAS }, (_, i) => somarDias(i + 1)) };
}

// Descreve o formato da resposta (chaves e tipos, sem valores) para ajustar a leitura depois.
function estrutura(valor: unknown, profundidade = 0): unknown {
  if (Array.isArray(valor)) return profundidade > 2 ? 'array' : [valor.length ? estrutura(valor[0], profundidade + 1) : 'vazio'];
  if (valor && typeof valor === 'object') {
    if (profundidade > 2) return 'objeto';
    return Object.fromEntries(Object.entries(valor).map(([chave, item]) => [chave, estrutura(item, profundidade + 1)]));
  }
  return typeof valor;
}

// O payments_overview devolve { yesterday, today, tomorrow, custom }; custom é o
// período pedido (since..until). O valor é custom.net_amount (líquido), já em
// reais decimais (ex.: 81.27), diferente do /api/balance, que vem em centavos.
// Confirmado com a resposta real de 2026-11-28.
function extrairAReceber(corpo: Record<string, any>): number | null {
  const liquido = typeof corpo?.custom?.net_amount === 'string' ? Number(corpo.custom.net_amount) : corpo?.custom?.net_amount;
  if (typeof liquido !== 'number' || !Number.isFinite(liquido)) return null;
  return Math.round(liquido * 100) / 100;
}

// Busca o total a receber no período, com o mesmo JWT do saldo. Nunca derruba o saldo.
// Também devolve o acumulado até cada dia (since = amanhã, until = o dia), para
// Contas a Pagar saber quanto já terá entrado até o vencimento de cada conta.
async function buscarAReceber(jwt: string, navegador: Record<string, string>) {
  const periodo = periodoAReceber();
  const headers: Record<string, string> = {
    ...navegador,
    accept: '*/*',
    origin: `https://${INFINITEPAY_HOST}`,
    referer: `https://${INFINITEPAY_HOST}/`,
    authorization: `Bearer ${jwt}`,
  };
  try {
    const url = `${RECEBIVEIS_URL}?since=${periodo.since}&until=${periodo.until}`;
    const resposta = await chamarApi(url, { headers });
    const recusa = estadoDaRecusa(resposta);
    if (recusa) return { ...recusa, periodo };
    const corpo = await resposta.json();
    const valor = extrairAReceber(corpo);
    if (valor === null) {
      const formato = estrutura(corpo);
      console.log('payments_overview formato', JSON.stringify(formato));
      return { estado: 'formato_desconhecido', formato, periodo };
    }
    // Só com o total bom vale pedir o acumulado por dia (as chamadas seguintes, uma por vez).
    const acumulado = await buscarAReceberAcumulado(periodo.dias.slice(0, -1), periodo.since, headers);
    // O último dia do período é o próprio total; sem algum dia, o acumulado não vai.
    const acumuladoCompleto = acumulado ? { ...acumulado, [periodo.until]: valor } : null;
    return { estado: 'ok', valor, periodo, ...(acumuladoCompleto ? { acumulado: acumuladoCompleto } : {}) };
  } catch (erro) {
    console.error('payments_overview', erro);
    return { estado: 'erro', periodo };
  }
}

// Acumulado a receber de amanhã até cada dia pedido: { 'AAAA-MM-DD': valor }.
// Se o until da API não incluir o último dia, o valor sai menor que o real (nunca maior).
// Qualquer falha devolve null, e o app não conta com dinheiro a receber por dia.
async function buscarAReceberAcumulado(dias: string[], since: string, headers: Record<string, string>) {
  try {
    const acumulado: Record<string, number> = {};
    for (const dia of dias) {
      const resposta = await chamarApi(`${RECEBIVEIS_URL}?since=${since}&until=${dia}`, { headers });
      // Qualquer recusa (inclusive 429) para aqui: as outras chamadas não saem.
      const valor = resposta.ok ? extrairAReceber(await resposta.json()) : null;
      if (valor === null) return null;
      acumulado[dia] = valor;
    }
    return acumulado;
  } catch (erro) {
    console.error('payments_overview acumulado', erro);
    return null;
  }
}

// O /api/credit/summary devolve a fatura em invoice: total_due em centavos
// (26196 = R$ 261,96, conferido com o painel em 2026-11-28) e due_date em
// AAAA-MM-DD. O app recebe em reais.
function extrairCartao(corpo: Record<string, any>) {
  const fatura = corpo?.invoice;
  const totalDue = typeof fatura?.total_due === 'string' ? Number(fatura.total_due) : fatura?.total_due;
  const vencimento = fatura?.due_date;
  if (typeof totalDue !== 'number' || !Number.isFinite(totalDue)) return null;
  if (typeof vencimento !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(vencimento)) return null;
  return { valor: Math.round(totalDue) / 100, vencimento, situacao: typeof fatura.status === 'string' ? fatura.status : null };
}

// Busca a fatura do cartão com o mesmo JWT do saldo e guarda a leitura boa em cache.
// Se a última leitura boa tem menos de CARTAO_CACHE_MS, usa ela sem chamar a InfinitePay.
async function buscarCartao(jwt: string, cabecalhos: Record<string, string>, cache: Record<string, any> | null, validadeMs = CARTAO_CACHE_MS) {
  if (cache?.lido_em && Date.now() - Date.parse(cache.lido_em) < validadeMs) return { estado: 'ok', ...cache };
  try {
    const resposta = await chamarApi(`https://${INFINITEPAY_HOST}${CAMINHO_CARTAO}`, {
      headers: { ...cabecalhos, accept: '*/*', authorization: `Bearer ${jwt}` },
    });
    const recusa = estadoDaRecusa(resposta);
    if (recusa) return recusa;
    const corpo = await resposta.json();
    const cartao = extrairCartao(corpo);
    if (!cartao) {
      const formato = estrutura(corpo);
      console.log('credit/summary formato', JSON.stringify(formato));
      return { estado: 'formato_desconhecido', formato };
    }
    const lido = { ...cartao, lido_em: new Date().toISOString() };
    const { error } = await admin.from(TABELA).update({ cartao_cache: lido }).eq('id', 1);
    if (error) console.error('cartao_cache', error.message);
    return { estado: 'ok', ...lido };
  } catch (erro) {
    console.error('credit/summary', erro);
    return { estado: 'erro' };
  }
}

// Sem leitura nova do cartão, devolve a última boa (estado "cache") junto com o motivo.
async function comCartaoEmCache(resultado: Record<string, any>) {
  if (resultado.cartao?.estado === 'ok') return resultado;
  const motivo = resultado.cartao?.estado ?? resultado.estado;
  const { data } = await admin.from(TABELA).select('cartao_cache').eq('id', 1).maybeSingle();
  const cache = data?.cartao_cache;
  resultado.cartao = cache ? { estado: 'cache', motivo, ...cache } : { estado: motivo };
  return resultado;
}

// Início e fim de um dia de São Paulo em UTC, como o painel pede (28/11 → 03:00Z a 02:59:59.999Z do dia 29).
// O Brasil não tem horário de verão desde 2019, então o fuso é sempre −03:00.
function periodoDoDia(data: string) {
  const inicio = new Date(`${data}T00:00:00.000-03:00`);
  const fim = new Date(inicio.getTime() + 24 * 60 * 60 * 1000 - 1);
  return { from: inicio.toISOString(), to: fim.toISOString() };
}

// O sales-index/counted devolve statuses[] com count, total e net_amount em centavos.
// Soma só os status de venda concluída; os outros voltam em status_ignorados para o app avisar.
function extrairVendas(corpo: Record<string, any>) {
  if (!Array.isArray(corpo?.statuses)) return null;
  let liquido = 0;
  let bruto = 0;
  let quantidade = 0;
  const ignorados: { status: string; liquido: number }[] = [];
  for (const item of corpo.statuses) {
    const netAmount = Number(item?.net_amount);
    if (!Number.isFinite(netAmount)) return null;
    if (VENDAS_STATUS_SOMADOS.has(item.status)) {
      liquido += netAmount;
      bruto += Number(item.total) || 0;
      quantidade += Number(item.count) || 0;
    } else {
      ignorados.push({ status: String(item.status), liquido: netAmount / 100 });
    }
  }
  return { liquido: liquido / 100, bruto: bruto / 100, quantidade, status_ignorados: ignorados };
}

// GET autenticado numa API da InfinitePay com o JWT em cache; renova uma vez se ele estiver
// vencido ou for recusado. Devolve { corpo } ou { estado } com o motivo da falha.
async function buscarComSessao(url: string): Promise<{ corpo?: any; estado?: string; status?: number }> {
  const { data: sessao, error } = await admin.from(TABELA).select('*').eq('id', 1).maybeSingle();
  if (error) return { estado: 'erro' };
  if (!sessao) return { estado: 'sem_sessao' };

  const readToken: Requisicao | null = sessao.requisicao_read_token;
  const headers: Record<string, string> = {
    ...cabecalhosDoNavegador(sessao),
    accept: '*/*',
    origin: `https://${INFINITEPAY_HOST}`,
    referer: `https://${INFINITEPAY_HOST}/`,
  };

  let jwt = sessao.jwt && sessao.jwt_expira_em && Date.parse(sessao.jwt_expira_em) > Date.now() + 60_000 ? sessao.jwt : null;
  for (let tentativa = 0; tentativa < 2; tentativa += 1) {
    if (!jwt) {
      if (!readToken) return { estado: 'sessao_expirada' };
      const renovacao = await renovarJwt(readToken);
      if (!renovacao.jwt) return renovacao as { estado: string; status?: number };
      jwt = renovacao.jwt;
    }
    const resposta = await chamarApi(url, { headers: { ...headers, authorization: `Bearer ${jwt}` } });
    // 401 com JWT ainda válido: ele pode ter sido trocado em outra chamada; pede um novo uma única vez.
    if (resposta.status === 401 && tentativa === 0 && !bloqueioCloudflare(resposta)) {
      jwt = null;
      continue;
    }
    const recusa = estadoDaRecusa(resposta);
    if (recusa) return recusa;
    return { corpo: await resposta.json() };
  }
  return { estado: 'sessao_expirada' };
}

// Busca as vendas de um dia (sales-index) com a sessão guardada.
async function buscarVendasDoDia(data: unknown) {
  if (typeof data !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data)) return { estado: 'erro' };
  const { from, to } = periodoDoDia(data);
  const url = `${VENDAS_URL}?${new URLSearchParams({ from_date: from, to_date: to, send_email: 'false', includes: 'history' })}`;
  const { corpo, ...falha } = await buscarComSessao(url);
  if (!corpo) return falha;
  const vendas = extrairVendas(corpo);
  if (!vendas) {
    const formato = estrutura(corpo);
    console.log('sales-index formato', JSON.stringify(formato));
    return { estado: 'formato_desconhecido', formato };
  }
  return { estado: 'ok', data, ...vendas };
}

// Nome sem acento, em minúsculas e com espaços simples, para comparar o título do extrato.
function normalizarNome(texto: unknown) {
  return String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Pix da gerente no extrato: { id, tipo, valor, data }. Enviados a ela a partir de PIX_GERENTE_DESDE
// viram pagamento; recebidos dela a partir de PIX_DEVOLUCAO_DESDE viram devolução.
// O extrato devolve data[] com rawAmount em centavos e dateTime com fuso (-03:00), conferido
// na resposta real de 2026-11-29. SUPOSIÇÃO: striked = movimento cancelado/estornado; fica de fora.
function extrairPixDaGerente(corpo: Record<string, any>) {
  if (!Array.isArray(corpo?.data)) return null;
  const titulo = normalizarNome(`Pix ${PIX_GERENTE_NOME}`);
  const desde = { out: Date.parse(PIX_GERENTE_DESDE), in: Date.parse(PIX_DEVOLUCAO_DESDE) } as Record<string, number>;
  return corpo.data
    .filter((item: any) => (item?.direction === 'out' || item?.direction === 'in') && item?.type === 'Pix' && !item?.striked
      && normalizarNome(item?.title) === titulo && Date.parse(item?.dateTime) >= desde[item.direction]
      && Number.isFinite(Number(item?.rawAmount)) && Number(item.rawAmount) > 0)
    .map((item: any) => ({
      id: String(item.id),
      tipo: item.direction === 'out' ? 'pagamento' : 'devolucao',
      valor: Math.round(Number(item.rawAmount)) / 100,
      data: new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(item.dateTime)),
    }));
}

// Diz se o título do extrato ("Pix <pagador>") é de um dos nomes: aceita sufixo (" LTDA ME"), o nome
// sem o "LTDA" e um CNPJ/CPF antes do nome (como "Pix 58.042.620 NOME" das MEI).
function tituloDePagadorFora(titulo: unknown, nomes: string[]) {
  const normalizado = normalizarNome(titulo);
  if (!normalizado.startsWith('pix ')) return false;
  const pagador = normalizado.slice(4).replace(/^[\d./-]+\s+/, '');
  return nomes.some((nome) => {
    const inicio = normalizarNome(nome.replace(/\s+ltda$/i, ''));
    return pagador === inicio || pagador.startsWith(`${inicio} `);
  });
}

// Pix recebidos dos pagadores fora das vendas (pagadoresForaDasVendas), somados por dia: { 'AAAA-MM-DD': valor }.
// Aceita o nome com sufixo (ex.: "AMMI PLASTICOS LTDA ME") e sem o "LTDA", caso o extrato varie.
// Só cobre os dias da 1ª página do extrato (os 100 movimentos mais recentes).
// Também entram os Pix de vendas_pix_data (venda de outro dia): saem do dia em que caíram.
function pixForaDasVendasPorDia(itens: any[], foraDasVendas: string[], deOutroDia: Set<string> = new Set()) {
  const porDia: Record<string, number> = {};
  for (const item of itens) {
    if (item?.direction !== 'in' || item?.type !== 'Pix' || item?.striked) continue;
    if (!tituloDePagadorFora(item?.title, foraDasVendas) && !deOutroDia.has(String(item?.id))) continue;
    const centavos = Number(item?.rawAmount);
    if (!Number.isFinite(centavos) || centavos <= 0) continue;
    const dia = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(item.dateTime));
    porDia[dia] = Math.round(((porDia[dia] ?? 0) + centavos / 100) * 100) / 100;
  }
  return porDia;
}

// Pix enviados ao dono do imóvel a partir de PIX_ALUGUEL_DESDE, do mais antigo ao mais novo:
// [{ id, valor, data }]. O app é quem paga o Aluguel com eles (sabe qual ocorrência está em aberto).
function pixDoAluguel(itens: any[]) {
  const titulo = normalizarNome(`Pix ${PIX_ALUGUEL_NOME}`);
  const desde = Date.parse(PIX_ALUGUEL_DESDE);
  return itens
    .filter((item: any) => item?.direction === 'out' && item?.type === 'Pix' && !item?.striked
      && (normalizarNome(item?.title) === titulo || normalizarNome(item?.title).startsWith(`${titulo} `))
      && Date.parse(item?.dateTime) >= desde
      && Number.isFinite(Number(item?.rawAmount)) && Number(item.rawAmount) > 0)
    .sort((a: any, b: any) => Date.parse(a.dateTime) - Date.parse(b.dateTime))
    .map((item: any) => ({
      id: String(item.id),
      valor: Math.round(Number(item.rawAmount)) / 100,
      data: new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(item.dateTime)),
    }));
}

// Pix recebidos recentes, com uma linha no log (só a quantidade) para conferir o casamento do balcão.
function pixRecebidosDoExtrato(itens: any[], foraDasVendas: string[]) {
  const recebidos = pixRecebidosRecentes(itens, foraDasVendas);
  console.log('pix recebidos 24h', recebidos.length);
  return recebidos;
}

// Pix recebidos nas últimas 24 h, para o app casar com as vendas Pix do balcão: [{ id, valor, data_hora }].
// Ficam de fora os pagadores fora das vendas (gerente, AMMI PLASTICOS), que nunca são venda.
function pixRecebidosRecentes(itens: any[], foraDasVendas: string[]) {
  const desde = Date.now() - 24 * 60 * 60 * 1000;
  return itens
    .filter((item: any) => item?.direction === 'in' && item?.type === 'Pix' && !item?.striked
      && Date.parse(item?.dateTime) >= desde
      && !tituloDePagadorFora(item?.title, foraDasVendas)
      && Number.isFinite(Number(item?.rawAmount)) && Number(item.rawAmount) > 0)
    .map((item: any) => ({ id: String(item.id), valor: Math.round(Number(item.rawAmount)) / 100, data_hora: new Date(item.dateTime).toISOString() }));
}

// Saídas do extrato a partir de SAIDAS_CONTAS_DESDE, do mais antigo ao mais novo: [{ id, titulo, valor, data }].
// Não filtra pelo tipo (o tipo do boleto no extrato não foi conferido); o app só usa as que trazem
// no título o nome de uma conta. Pagamentos do Empréstimo ficam de fora (já abatem o Empréstimo).
function saidasDoExtrato(itens: any[]) {
  const desde = Date.parse(SAIDAS_CONTAS_DESDE);
  return itens
    .filter((item: any) => item?.direction === 'out' && !item?.striked
      && normalizarNome(item?.type) !== normalizarNome(EMPRESTIMO_TIPO_EXTRATO)
      && Date.parse(item?.dateTime) >= desde
      && Number.isFinite(Number(item?.rawAmount)) && Number(item.rawAmount) > 0)
    .sort((a: any, b: any) => Date.parse(a.dateTime) - Date.parse(b.dateTime))
    .map((item: any) => ({
      id: String(item.id),
      titulo: String(item.title ?? ''),
      valor: Math.round(Number(item.rawAmount)) / 100,
      data: new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(item.dateTime)),
    }));
}

// Linhas do Salário (pagamento com a descrição do De/Para, origem 'extrato:<id>') para as saídas
// cujo título está em salario_descontos_extrato, feitas a partir do 'desde' de cada linha.
async function linhasDeDescontos(itens: any[]) {
  const { data: descontos, error } = await admin.from(TABELA_SALARIO_DESCONTOS).select('titulo, descricao, desde');
  if (error) {
    console.error('salario descontos', error.message);
    return [];
  }
  const linhas = [];
  for (const item of itens) {
    if (item?.direction !== 'out' || item?.striked) continue;
    const centavos = Number(item?.rawAmount);
    if (!Number.isFinite(centavos) || centavos <= 0) continue;
    const titulo = normalizarNome(item?.title);
    const desconto = (descontos ?? []).find((linha: any) => {
      const nome = normalizarNome(linha.titulo);
      return (titulo === nome || titulo.startsWith(`${nome} `)) && Date.parse(item?.dateTime) >= Date.parse(linha.desde);
    });
    if (!desconto) continue;
    linhas.push({
      tipo: 'pagamento',
      valor: Math.round(centavos) / 100,
      data: new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(item.dateTime)),
      descricao: desconto.descricao,
      origem: `extrato:${item.id}`,
    });
  }
  return linhas;
}

// Lê a 1ª página do extrato e grava como pagamento do Salário os Pix enviados à gerente.
// O índice único em origem ('pix:<id>') faz o mesmo Pix nunca entrar duas vezes.
// Espelho ip_extrato: grava pelo id todos os movimentos lidos (valor em reais, sinal pela direção
// fica em `direcao`). Uma falha aqui só vai para o log e não derruba o resto da leitura.
async function espelharExtrato(itens: any[]) {
  const agora = new Date().toISOString();
  const linhas = itens.filter((item: any) => item?.id != null && item?.dateTime).map((item: any) => ({
    id: String(item.id), data_hora: new Date(item.dateTime).toISOString(), direcao: item.direction ?? null, tipo: item.type ?? null,
    titulo: item.title ?? null, valor: Number.isFinite(Number(item.rawAmount)) ? Math.round(Number(item.rawAmount)) / 100 : null,
    riscado: Boolean(item.striked), dados: item, atualizado_em: agora,
  }));
  if (!linhas.length) return;
  const { error } = await admin.from('ip_extrato').upsert(linhas);
  if (error) console.error('ip_extrato', error.message);
}

async function sincronizarPixDaGerente() {
  // Um escritor só: com o backend .NET dono do ip_extrato, a Edge não lê nem grava (o app chama o backend).
  if ((await donoDoEspelho('ip_extrato')).dono === 'backend') return { estado: 'ignorado_dono_backend' };
  const { corpo, ...falha } = await buscarComSessao(EXTRATO_URL);
  if (!corpo) return falha;
  const pix = extrairPixDaGerente(corpo);
  if (!pix) {
    const formato = estrutura(corpo);
    console.log('statements formato', JSON.stringify(formato));
    return { estado: 'formato_desconhecido', formato };
  }
  await espelharExtrato(corpo.data);
  const emprestimo = await abaterEmprestimoPeloExtrato(corpo.data);
  const fiado = await lancarPixDoFiado(corpo.data);
  const linhas = [
    ...pix.map((item: { id: string; tipo: string; valor: number; data: string }) => ({
      tipo: item.tipo,
      valor: item.valor,
      data: item.data,
      descricao: item.tipo === 'pagamento' ? 'Pagamento' : 'Devolução',
      origem: `pix:${item.id}`,
    })),
    ...await linhasDeDescontos(corpo.data),
  ];
  if (linhas.length) {
    const { error } = await admin.from(TABELA_SALARIO).upsert(linhas, { onConflict: 'origem', ignoreDuplicates: true });
    if (error) {
      console.error('salario pix', error.message);
      return { estado: 'erro' };
    }
  }
  const foraDasVendas = await pagadoresForaDasVendas();
  const { data: deOutroDia } = await admin.from('vendas_pix_data').select('pix_id');
  const idsDeOutroDia = new Set((deOutroDia ?? []).map((linha: any) => String(linha.pix_id)));
  return { estado: 'ok', encontrados: pix.length, emprestimo, fiado, fora_das_vendas: pixForaDasVendasPorDia(corpo.data, foraDasVendas, idsDeOutroDia), extras_das_vendas: await pixExtrasDasVendasPorDia(corpo.data), aluguel: pixDoAluguel(corpo.data), saidas: saidasDoExtrato(corpo.data), pix_recebidos: pixRecebidosDoExtrato(corpo.data, foraDasVendas) };
}

// O que fazer com um Pix de cliente do Fiado, pelo saldo devido antes dele (regra do Victor):
// quitou exato abate sozinho; qualquer outro valor (redondo ou com centavos) espera o Victor
// confirmar ou ignorar (09/12: valor quebrado deixou de abater sozinho). Quem não deve também
// vai conferir, qualquer valor, para poder virar Não É Venda (ex.: a metade da Internet da Bruna; 10/12).
function destinoPixDoFiado(centavos: number, saldo: number, semDividaConfere = true) {
  const saldoCentavos = Math.round(saldo * 100);
  if (saldoCentavos <= 0) return semDividaConfere ? 'confirmar' : null;
  if (centavos === saldoCentavos) return 'abater';
  return 'confirmar';
}

// Lê os Pix recebidos de clientes do Fiado (por pix_nome) feitos a partir de FIADO_PIX_DESDE, em
// ordem de data: grava o pagamento (origem 'pix:<id>') ou o pendente para o Victor confirmar.
// Pix já vistos (em fiado_pix_pendentes, em qualquer situação) nunca são tratados de novo.
// Devolve quantos Pix novos foram tratados; uma falha aqui não derruba os Pix do Salário.
async function lancarPixDoFiado(itens: any[]) {
  const { data: clientes, error } = await admin.from(TABELA_CLIENTES).select('nome, pix_nome').not('pix_nome', 'is', null);
  if (error) {
    console.error('fiado clientes', error.message);
    return 'erro';
  }
  const nomePorTitulo = new Map((clientes ?? []).map((cliente: any) => [normalizarNome(`Pix ${cliente.pix_nome}`), cliente.nome]));
  const desde = Date.parse(FIADO_PIX_DESDE);
  const pix = itens
    .filter((item: any) => item?.direction === 'in' && item?.type === 'Pix' && !item?.striked
      && nomePorTitulo.has(normalizarNome(item?.title)) && Date.parse(item?.dateTime) >= desde
      && Number.isFinite(Number(item?.rawAmount)) && Number(item.rawAmount) > 0)
    .sort((a: any, b: any) => Date.parse(a.dateTime) - Date.parse(b.dateTime));
  if (!pix.length) return 0;

  const [lancados, pendentes] = await Promise.all([
    admin.from(TABELA_FIADO).select('pessoa_nome, tipo, valor, origem'),
    admin.from(TABELA_FIADO_PENDENTES).select('id'),
  ]);
  if (lancados.error || pendentes.error) {
    console.error('fiado leitura', lancados.error?.message ?? pendentes.error?.message);
    return 'erro';
  }
  const linhasLancadas: any[] = lancados.data ?? [];
  const vistos = new Set([
    ...linhasLancadas.filter((linha: any) => linha.origem).map((linha: any) => linha.origem),
    ...(pendentes.data ?? []).map((linha: any) => `pix:${linha.id}`),
  ]);
  // Saldo e grafia de cada pessoa, pela chave em minúsculas (a mesma do app).
  const saldos = new Map<string, number>();
  const grafias = new Map<string, string>();
  for (const linha of linhasLancadas) {
    const chave = linha.pessoa_nome.trim().toLowerCase();
    saldos.set(chave, (saldos.get(chave) ?? 0) + (linha.tipo === 'venda' ? 1 : -1) * Number(linha.valor));
    if (!grafias.has(chave)) grafias.set(chave, linha.pessoa_nome);
  }

  let tratados = 0;
  for (const item of pix) {
    const origem = `pix:${item.id}`;
    if (vistos.has(origem)) continue;
    const nome: string = nomePorTitulo.get(normalizarNome(item.title));
    const chave = nome.trim().toLowerCase();
    const centavos = Math.round(Number(item.rawAmount));
    const destino = destinoPixDoFiado(centavos, saldos.get(chave) ?? 0, Date.parse(item.dateTime) >= Date.parse(FIADO_PIX_SEM_DIVIDA_DESDE));
    if (!destino) continue;
    const linha = {
      pessoa_nome: grafias.get(chave) ?? nome,
      valor: centavos / 100,
      data: new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(item.dateTime)),
    };
    // Todo Pix tratado fica em fiado_pix_pendentes (o automático já como 'confirmado'): assim, se o
    // Victor apagar o pagamento, o Pix não volta na próxima leitura.
    let { error: erroGravar } = await admin.from(TABELA_FIADO_PENDENTES).upsert(
      { ...linha, id: String(item.id), situacao: destino === 'abater' ? 'confirmado' : 'pendente' },
      { onConflict: 'id', ignoreDuplicates: true },
    );
    if (!erroGravar && destino === 'abater') {
      ({ error: erroGravar } = await admin.from(TABELA_FIADO).upsert(
        { ...linha, tipo: 'pagamento', descricao: 'Pagamento', origem },
        { onConflict: 'origem', ignoreDuplicates: true },
      ));
    }
    if (erroGravar) {
      console.error('fiado pix', erroGravar.message);
      return 'erro';
    }
    if (destino === 'abater') saldos.set(chave, (saldos.get(chave) ?? 0) - centavos / 100);
    tratados += 1;
  }
  return tratados;
}

// Lança no Empréstimo cada movimento "Empréstimo Inteligente" do extrato feito depois do último
// movimento manual (a âncora: o valor que o Victor informou): saída = pagamento (abatimento),
// entrada = empréstimo novo creditado na conta (dívida). Origem 'extrato:<id>' evita repetir.
// Falha aqui não derruba os Pix do Salário: só volta 'erro' no campo emprestimo.
async function abaterEmprestimoPeloExtrato(itens: any[]) {
  const { data: ancora, error } = await admin.from(TABELA_EMPRESTIMO).select('created_at')
    .is('origem', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error || !ancora) {
    if (error) console.error('emprestimo ancora', error.message);
    return error ? 'erro' : 0;
  }
  const desde = Date.parse(ancora.created_at);
  const tipo = normalizarNome(EMPRESTIMO_TIPO_EXTRATO);
  const linhas = itens
    .filter((item: any) => ['in', 'out'].includes(item?.direction) && normalizarNome(item?.type) === tipo && !item?.striked
      && Date.parse(item?.dateTime) > desde
      && Number.isFinite(Number(item?.rawAmount)) && Number(item.rawAmount) > 0)
    .map((item: any) => ({
      tipo: item.direction === 'in' ? 'divida' : 'abatimento',
      valor: Math.round(Number(item.rawAmount)) / 100,
      data: new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(item.dateTime)),
      origem: `extrato:${item.id}`,
    }));
  if (!linhas.length) return 0;
  const { error: erroGravar } = await admin.from(TABELA_EMPRESTIMO).upsert(linhas, { onConflict: 'origem', ignoreDuplicates: true });
  if (erroGravar) {
    console.error('emprestimo extrato', erroGravar.message);
    return 'erro';
  }
  return linhas.length;
}

// Copia os clientes da InfinitePay para fiado_clientes (upsert pelo id; nada é apagado), no máximo
// uma vez por dia: o dia da última cópia boa fica em infinitepay_sessao.clientes_sincronizados_em.
// As páginas são pedidas uma de cada vez e a primeira recusa encerra tudo, sem gravar nada.
async function sincronizarClientes() {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date());
  const { data: sessao, error } = await admin.from(TABELA).select('clientes_sincronizados_em').eq('id', 1).maybeSingle();
  if (error) return { estado: 'erro' };
  if (!sessao) return { estado: 'sem_sessao' };
  if (sessao.clientes_sincronizados_em === hoje) return { estado: 'ok', ja_sincronizado: true };

  const linhas: Record<string, unknown>[] = [];
  for (let pagina = 1; ; pagina += 1) {
    const url = `${CLIENTES_URL}?${new URLSearchParams({ order_by: 'asc', limit: '100', page: String(pagina) })}`;
    const { corpo, ...falha } = await buscarComSessao(url);
    if (!corpo) return falha;
    if (!Array.isArray(corpo.data)) {
      const formato = estrutura(corpo);
      console.log('customers formato', JSON.stringify(formato));
      return { estado: 'formato_desconhecido', formato };
    }
    corpo.data
      .filter((cliente: any) => Number.isInteger(cliente?.id) && String(cliente?.name ?? '').trim())
      .forEach((cliente: any) => linhas.push({
        infinitepay_id: cliente.id,
        nome: String(cliente.name).trim().replace(/\s+/g, ' '),
        telefone: cliente.phone_number || null,
        ativo: cliente.is_active !== false,
        atualizado_em: new Date().toISOString(),
      }));
    if (pagina >= Number(corpo.pagination?.total_pages ?? 1)) break;
  }

  if (linhas.length) {
    const { error: erroGravar } = await admin.from(TABELA_CLIENTES).upsert(linhas, { onConflict: 'infinitepay_id' });
    if (erroGravar) {
      console.error('clientes', erroGravar.message);
      return { estado: 'erro' };
    }
  }
  await admin.from(TABELA).update({ clientes_sincronizados_em: hoje }).eq('id', 1);
  return { estado: 'ok', sincronizados: linhas.length };
}

// Vendas aprovadas ontem e hoje (fuso de SP): grava todas no espelho ip_vendas e devolve as do cartão
// ([{ id, valor, data_hora }], sem dinheiro 'money'), que o app casa com as vendas do balcão.
async function buscarVendasCartao() {
  // Com o backend como dono de ip_vendas, a Edge Function não chama a InfinitePay nem grava o espelho.
  if ((await donoDoEspelho('ip_vendas')).dono === 'backend') return { estado: 'ok', vendas: [], espelhadas: 0 };
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date());
  const ontem = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const url = `${VENDAS_LISTA_URL}?${new URLSearchParams({ from_date: ontem, to_date: hoje, status: 'approved', limit: '100', pg: 'false' })}`;
  const { corpo, ...falha } = await buscarComSessao(url);
  if (!corpo) return falha;
  if (!Array.isArray(corpo)) {
    const formato = estrutura(corpo);
    console.log('sales lista formato', JSON.stringify(formato));
    return { estado: 'formato_desconhecido', formato };
  }
  // Espelho ip_vendas: todas as vendas da lista (dinheiro incluído), pelo id da InfinitePay.
  const agora = new Date().toISOString();
  const linhas = corpo.filter((venda: any) => venda?.id != null && venda?.datetime && Number.isFinite(Number(venda?.amount))).map((venda: any) => ({
    id: String(venda.id), data_hora: new Date(venda.datetime).toISOString(), valor: Math.round(Number(venda.amount)) / 100,
    tipo: venda.type ?? null, status: venda.status ?? null, origem: venda.origin ?? null, dados: venda, atualizado_em: agora,
  }));
  if (linhas.length) {
    const { error } = await admin.from('ip_vendas').upsert(linhas);
    if (error) console.error('ip_vendas', error.message);
    else await lerItensDosPedidos();
  }
  const vendas = linhas
    .filter((venda) => !venda.dados?.order_id && venda.tipo !== 'money' && venda.status === 'approved' && venda.valor > 0)
    .map((venda) => ({ id: venda.id, valor: venda.valor, data_hora: venda.data_hora }));
  return { estado: 'ok', vendas, espelhadas: linhas.length };
}

// Itens das vendas do PDV da InfinitePay (com order_id): lê o detalhe de até PEDIDOS_POR_RODADA vendas
// novas das últimas 24 h, uma única vez cada, e atualiza o espelho ip_produtos dos produtos vendidos
// (o PDV já baixou o estoque lá). O painel mostra os itens a partir de `pdv_order.items` do detalhe da
// venda. Confirmado no 2º HAR do Victor (12/12): GET /v1/orders/<order_id> devolve o pedido com
// items[{ description, quantity, sold_price (centavos), product { id, name }, variation { id } }]
// (e order_items com product_id/variation_id).
const PEDIDOS_POR_RODADA = 3;
const VENDAS_DETALHE_URL = 'https://infinitepay-sales.services.production.infinitepay.io/v1/orders';
async function lerItensDosPedidos() {
  const desde = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data: pendentes, error } = await admin.from('ip_vendas').select('id, dados')
    .is('pedido_lido_em', null).not('dados->>order_id', 'is', null).gte('data_hora', desde).order('data_hora').limit(PEDIDOS_POR_RODADA);
  if (error || !pendentes?.length) return;
  for (const venda of pendentes) {
    let corpo: any = null;
    for (const url of [`${VENDAS_DETALHE_URL}/${venda.dados.order_id}`]) {
      const leitura = await buscarComSessao(url);
      if (leitura.corpo) {
        corpo = leitura.corpo;
        break;
      }
      // Sessão, limite ou bloqueio: para tudo e tenta na próxima rodada.
      if (['sessao_expirada', 'sem_sessao', 'limite', 'bloqueado_cloudflare'].includes(leitura.estado ?? '')) return;
    }
    const pedido = corpo?.pdv_order ?? corpo;
    const brutos = Array.isArray(pedido?.items) ? pedido.items : Array.isArray(pedido?.order_items) ? pedido.order_items : null;
    if (!brutos) console.log('pedido formato', JSON.stringify(estrutura(corpo)));
    const itens = (brutos ?? []).map((item: any) => ({
      produto_id: Number(item?.product?.id ?? item?.product_id) || null,
      variacao_id: Number(item?.variation?.id ?? item?.variation_id) || null,
      nome: String(item?.description ?? item?.product?.name ?? item?.name ?? '').trim() || null,
      quantidade: Number(item?.quantity) || 1,
      preco: reaisDeCentavos(item?.sold_price),
    }));
    await admin.from('ip_vendas').update({ pedido_itens: brutos ? itens : null, pedido_lido_em: new Date().toISOString() }).eq('id', venda.id);
    // O PDV já baixou o estoque na InfinitePay: relê esses produtos para o espelho ficar igual.
    for (const produtoId of new Set(itens.map((item: any) => item.produto_id).filter(Boolean))) {
      const leitura = await buscarComSessao(`${PRODUTOS_URL}/${produtoId}`);
      const produto = Array.isArray(leitura.corpo?.variations) ? leitura.corpo : leitura.corpo?.data;
      if (produto?.variations) await espelharProduto(produto);
      else if (['sessao_expirada', 'sem_sessao', 'limite', 'bloqueado_cloudflare'].includes(leitura.estado ?? '')) return;
    }
  }
}

// Produto da InfinitePay no formato que a tela Vendas usa.
function produtoResumido(produto: any) {
  return {
    id: produto?.id ?? null,
    nome: String(produto?.name ?? '').trim(),
    sku: produto?.sku || null,
    categoria: produto?.categories?.[0]?.name ?? null,
    categoria_ids: idsDasCategorias(produto),
    // Categorias com nome (vêm como objetos na lista com includes=categories; no PUT vêm só os ids).
    categorias: (Array.isArray(produto?.categories) ? produto.categories : [])
      .filter((categoria: any) => typeof categoria === 'object' && categoria !== null && Number.isInteger(Number(categoria.id)) && categoria.name)
      .map((categoria: any) => ({ id: Number(categoria.id), nome: String(categoria.name).trim() })),
    variacoes: (Array.isArray(produto?.variations) ? produto.variations : []).map((variacao: any) => ({
      id: variacao?.id ?? null,
      nome: String(variacao?.variation ?? '').trim(),
      preco: reaisDeCentavos(variacao?.price),
      preco_promocional: reaisDeCentavos(variacao?.promotional_price),
      quantidade: Number.isFinite(Number(variacao?.quantity)) ? Number(variacao.quantity) : null,
      controla_estoque: variacao?.stock_control === true,
      disponivel: variacao?.available !== false,
      codigo_barras: variacao?.barcode || null,
    })),
  };
}

// Linhas do espelho ip_produtos (uma por variação) de um produto resumido.
function linhasDoEspelho(produto: ReturnType<typeof produtoResumido>) {
  const agora = new Date().toISOString();
  const variacoes = produto.variacoes.length ? produto.variacoes : [null];
  return variacoes.map((variacao: any) => ({
    chave: `${produto.id}:${variacao?.id ?? ''}`,
    produto_id: produto.id,
    variacao_id: variacao?.id ?? null,
    produto_nome: produto.nome || 'Sem Nome',
    variacao_nome: variacao?.nome || null,
    sku: produto.sku,
    categoria: produto.categoria,
    categoria_ids: produto.categoria_ids,
    preco: variacao?.preco ?? null,
    preco_promocional: variacao?.preco_promocional ?? null,
    quantidade: variacao?.quantidade ?? null,
    controla_estoque: variacao?.controla_estoque ?? false,
    disponivel: variacao?.disponivel ?? true,
    codigo_barras: variacao?.codigo_barras ?? null,
    atualizado_em: agora,
  }));
}

// Regrava no espelho as linhas de um produto (depois de uma baixa ou devolução, ou de um GET).
async function espelharProduto(produto: any) {
  const resumido = produtoResumido(produto);
  if (resumido.id == null) return;
  // Resposta do PUT traz as categorias só como ids: o nome vem do espelho ip_categorias.
  if (!resumido.categoria && resumido.categoria_ids.length) {
    const { data } = await admin.from(TABELA_CATEGORIAS).select('nome').eq('id', resumido.categoria_ids[0]).maybeSingle();
    resumido.categoria = data?.nome ?? null;
  }
  const linhas = linhasDoEspelho(resumido);
  await admin.from(TABELA_PRODUTOS).upsert(linhas);
  await admin.from(TABELA_PRODUTOS).delete().eq('produto_id', resumido.id).not('chave', 'in', `(${linhas.map((linha) => `"${linha.chave}"`).join(',')})`);
}

// Espelho do catálogo: relê tudo da InfinitePay se a última releitura boa tiver mais de
// PRODUTOS_ESPELHO_MS (ou se forcar), grava em ip_produtos e apaga o que sumiu de lá. Só apaga com a
// leitura completa; qualquer recusa deixa o espelho como estava. O app lê sempre da tabela.
const TABELA_PRODUTOS = 'ip_produtos';
const PRODUTOS_ESPELHO_MS = 2 * 60 * 60 * 1000;
async function sincronizarProdutos(forcar: boolean) {
  // Com o backend como dono do catálogo, a Edge Function não chama a InfinitePay nem grava o espelho.
  const espelho = await donoDoEspelho(TABELA_PRODUTOS);
  if (espelho.dono === 'backend') return { estado: 'ok', sincronizado_em: espelho.sincronizado_em, releu: false };
  const { data: sessao } = await admin.from(TABELA).select('produtos_sincronizados_em').eq('id', 1).maybeSingle();
  const ultima = sessao?.produtos_sincronizados_em ? Date.parse(sessao.produtos_sincronizados_em) : 0;
  if (!forcar && Date.now() - ultima < PRODUTOS_ESPELHO_MS) return { estado: 'ok', sincronizado_em: sessao?.produtos_sincronizados_em ?? null, releu: false };
  const leitura: any = await buscarProdutos();
  if (leitura.estado !== 'ok') return { ...leitura, sincronizado_em: sessao?.produtos_sincronizados_em ?? null, releu: false };
  const linhas = leitura.produtos.filter((produto: any) => produto.id != null).flatMap(linhasDoEspelho);
  for (let inicio = 0; inicio < linhas.length; inicio += 500) {
    const { error } = await admin.from(TABELA_PRODUTOS).upsert(linhas.slice(inicio, inicio + 500));
    if (error) return { estado: 'erro', sincronizado_em: sessao?.produtos_sincronizados_em ?? null, releu: false };
  }
  const inicioDaLeitura = linhas[0]?.atualizado_em;
  if (inicioDaLeitura) await admin.from(TABELA_PRODUTOS).delete().lt('atualizado_em', inicioDaLeitura);
  await espelharCategorias(leitura.produtos.flatMap((produto: any) => produto.categorias ?? []));
  const agora = new Date().toISOString();
  await admin.from(TABELA).update({ produtos_sincronizados_em: agora }).eq('id', 1);
  console.log('produtos espelhados', linhas.length);
  return { estado: 'ok', sincronizado_em: agora, releu: true };
}

// Espelha as categorias em ip_categorias: as que vieram nos produtos e, se der, a lista /v1/categories
// (uma chamada a mais a cada releitura do catálogo, ~2 h; traz também as categorias vazias). Só apaga
// do espelho o que sumiu quando a lista veio inteira.
async function espelharCategorias(dosProdutos: { id: number; nome: string }[]) {
  const nomes = new Map(dosProdutos.map((categoria) => [categoria.id, categoria.nome]));
  const { corpo } = await buscarComSessao(CATEGORIAS_URL);
  // SUPOSIÇÃO: lista, { data: [...] } ou { categories: [...] } com { id, name }; formato ainda não visto.
  const itens = Array.isArray(corpo) ? corpo : Array.isArray(corpo?.data) ? corpo.data : Array.isArray(corpo?.categories) ? corpo.categories : null;
  if (corpo && !itens) console.log('categories formato', JSON.stringify(estrutura(corpo)));
  (itens ?? []).forEach((categoria: any) => {
    const id = Number(categoria?.id);
    const nome = String(categoria?.name ?? '').trim();
    if (Number.isInteger(id) && nome) nomes.set(id, nome);
  });
  if (!nomes.size) return;
  const agora = new Date().toISOString();
  const { error } = await admin.from(TABELA_CATEGORIAS).upsert([...nomes].map(([id, nome]) => ({ id, nome, atualizado_em: agora })));
  if (!error && itens?.length) await admin.from(TABELA_CATEGORIAS).delete().lt('atualizado_em', agora);
  console.log('categorias espelhadas', nomes.size, 'lista', itens?.length ?? 'sem');
}

// Troca as categorias de um produto na InfinitePay: relê o produto, pede o write-token e regrava o
// produto inteiro igual, só com category_ids novos (a quantidade fica como está). O espelho é
// regravado pela resposta do PUT.
async function trocarCategoria(produtoId: unknown, categoriaIds: unknown) {
  const id = Number(produtoId);
  const ids = Array.isArray(categoriaIds) ? categoriaIds.map(Number) : null;
  if (!Number.isInteger(id) || !ids || ids.some((cada) => !Number.isInteger(cada))) return { estado: 'erro' };
  const obterWrite = async (): Promise<WriteToken | string> => {
    const pedido = await pedirWriteToken();
    return 'token' in pedido ? pedido as WriteToken : pedido.estado ?? 'erro';
  };
  const motivo = await baixarProduto(id, {}, obterWrite, ids);
  return { estado: motivo ?? 'ok' };
}

// Converte centavos (número ou texto) em reais; vazio ou inválido vira null.
function reaisDeCentavos(valor: unknown): number | null {
  const numero = typeof valor === 'string' ? Number(valor) : valor;
  return typeof numero === 'number' && Number.isFinite(numero) ? numero / 100 : null;
}

// Lê o catálogo inteiro da InfinitePay, de 20 em 20, e devolve só o que a tela Vendas mostra.
// Só leitura na InfinitePay (quem grava o espelho é sincronizarProdutos).
async function buscarProdutos() {
  const produtos: Record<string, unknown>[] = [];
  // Tenta 100 por página (o painel usa 20). Se a InfinitePay recusar (erro comum, não 401/403/429) ou
  // devolver só 20 na primeira página, volta para 20, que é o que o painel usa.
  let tamanho = PRODUTOS_POR_PAGINA_TENTATIVA;
  let offset = 0;
  let chamadas = 0;
  for (let pagina = 0; pagina < PRODUTOS_PAGINAS_MAXIMAS; pagina += 1) {
    const url = `${PRODUTOS_URL}?${new URLSearchParams({
      origin: 'social_commerce', includes: 'categories', sort_by: 'created_at', order_by: 'desc',
      offset: String(offset), limit: String(tamanho),
    })}`;
    const { corpo, ...falha } = await buscarComSessao(url);
    chamadas += 1;
    if (!corpo) {
      if (pagina === 0 && tamanho !== PRODUTOS_POR_PAGINA && falha.estado === 'erro') {
        console.log('produtos limit', tamanho, 'recusado', falha.status);
        tamanho = PRODUTOS_POR_PAGINA;
        pagina = -1;
        continue;
      }
      return falha;
    }
    // SUPOSIÇÃO: a resposta é uma lista ou { data: [...] }; o formato real ainda não foi visto.
    const itens = Array.isArray(corpo) ? corpo : Array.isArray(corpo?.data) ? corpo.data : Array.isArray(corpo?.products) ? corpo.products : null;
    if (!itens) {
      const formato = estrutura(corpo);
      console.log('products formato', JSON.stringify(formato));
      return { estado: 'formato_desconhecido', formato };
    }
    if (offset === 0 && tamanho !== PRODUTOS_POR_PAGINA && itens.length === PRODUTOS_POR_PAGINA) tamanho = PRODUTOS_POR_PAGINA;
    itens.forEach((produto: any) => produtos.push(produtoResumido(produto)));
    offset += itens.length;
    if (itens.length < tamanho) break;
  }
  console.log('produtos lidos', produtos.length, 'por pagina', tamanho, 'chamadas', chamadas);
  return { estado: 'ok', produtos };
}

// ===== Baixa de estoque das vendas do balcão =====
// A InfinitePay não tem "dar baixa": o painel regrava o produto inteiro (PUT /v1/products/<id>) com a
// quantidade final de cada variação (cURL do Victor, 12/12/2026). Para cada item de venda paga ainda
// sem baixa: reserva o item no banco (nunca baixa duas vezes), relê o produto logo antes, grava o
// produto com a quantidade menos a vendida e, se o PUT falhar, solta a reserva. O PUT pede o
// write-token (POST /api/session/write-token com o mesmo cookie do read-token), só com os escopos de
// produtos.
const CAMINHO_WRITE_TOKEN = '/api/session/write-token';
const ESCOPOS_PRODUTOS = ['dashboard/social_commerce/read/write', 'dashboard/social_commerce/write'];
// Só vendas criadas a partir daqui baixam estoque (a do teste do Pix das 17:27 fica fora). Era 17:40
// e deixou de fora a primeira venda de teste da baixa (Moranguete, 17:38).
const BAIXA_ESTOQUE_DESDE = '2026-12-12T17:30:00-03:00';
const TABELA_VENDAS_BALCAO = 'vendas_balcao';
const TABELA_VENDAS_BALCAO_ITENS = 'vendas_balcao_itens';

// Campo user_id do JWT (o read-token traz o id da conta).
function usuarioDoJwt(jwt: string | null | undefined): number | null {
  try {
    const { user_id } = JSON.parse(atob(jwt!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return Number.isInteger(user_id) ? user_id : null;
  } catch {
    return null;
  }
}

// Pede o write-token (vale poucos minutos) só com os escopos de produtos. Nunca é repetido.
async function pedirWriteToken() {
  const { data: sessao } = await admin.from(TABELA).select('*').eq('id', 1).maybeSingle();
  const readToken: Requisicao | null = sessao?.requisicao_read_token ?? null;
  const usuario = usuarioDoJwt(sessao?.jwt);
  if (!readToken || !usuario) return { estado: 'sessao_expirada' };
  const url = `https://${INFINITEPAY_HOST}${CAMINHO_WRITE_TOKEN}`;
  const resposta = await chamarApi(url, {
    method: 'POST',
    headers: { ...readToken.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ user_id: usuario, scopes: ESCOPOS_PRODUTOS }),
  });
  const recusa = estadoDaRecusa(resposta);
  if (recusa) return recusa;
  const corpo = await resposta.json();
  const token = corpo?.token ?? corpo?.jwtWriteToken;
  if (typeof token !== 'string') return { estado: 'formato_desconhecido', chaves: Object.keys(corpo ?? {}) };
  return { token, cabecalhos: cabecalhosDoNavegador(sessao) };
}

// Ids numéricos das categorias do produto. A InfinitePay recusa o PUT ('"[0]" must be a number', 12/12)
// quando vai algo que não é número; o GET pode trazer category_ids ou categories como objetos.
function idsDasCategorias(produto: any): number[] {
  const origem = Array.isArray(produto?.category_ids) ? produto.category_ids : Array.isArray(produto?.categories) ? produto.categories : [];
  return origem
    .map((categoria: any) => Number(typeof categoria === 'object' && categoria !== null ? categoria.id ?? categoria.category_id : categoria))
    .filter((id: number) => Number.isInteger(id));
}

// Monta o corpo do PUT no mesmo formato do painel, a partir do produto lido agora, trocando só a
// quantidade das variações vendidas ({ id da variação: unidades vendidas }). Nunca fica abaixo de zero.
// categoriaIds, quando vem, troca as categorias do produto (ação trocar_categoria).
function corpoDoProdutoComBaixa(produto: any, vendidas: Record<string, number>, categoriaIds?: number[]) {
  return {
    sales_channels: produto.sales_channels,
    product_type: produto.product_type,
    category_ids: categoriaIds ?? idsDasCategorias(produto),
    name: produto.name,
    sku: produto.sku,
    variations: (produto.variations ?? []).map((variacao: any) => {
      // Item sem variação gravada (null) vale para a única variação do produto.
      const unica = (produto.variations ?? []).length === 1 ? vendidas.null ?? 0 : 0;
      const vendida = variacao.stock_control === false ? 0 : vendidas[String(variacao.id)] ?? unica;
      const atual = Number(variacao.quantity);
      return {
        // Número, como o painel manda (HAR de 12/12).
        quantity: vendida ? Math.max((Number.isFinite(atual) ? atual : 0) - vendida, 0) : (Number.isFinite(atual) ? atual : variacao.quantity),
        stock_control: variacao.stock_control,
        price: variacao.price,
        down_payment_price: variacao.down_payment_price ?? null,
        promotional_price: variacao.promotional_price ?? null,
        set_promotional_price: variacao.set_promotional_price ?? variacao.promotional_price ?? null,
        description: variacao.description ?? '',
        variation: variacao.variation,
        status: variacao.status,
        available: variacao.available,
        id: variacao.id,
        dimensions: variacao.dimensions ?? { weight: 0, length: 0, height: 0, width: 0 },
        barcode: variacao.barcode ?? null,
      };
    }),
  };
}

type WriteToken = { token: string; cabecalhos: Record<string, string> };

// Baixa um produto: relê (o que também renova o JWT, se preciso), pede o write-token se ainda não
// houver e grava. Devolve null se deu certo, ou o motivo.
async function baixarProduto(produtoId: number, vendidas: Record<string, number>, obterWrite: () => Promise<WriteToken | string>, categoriaIds?: number[]) {
  const { corpo, ...falha } = await buscarComSessao(`${PRODUTOS_URL}/${produtoId}`);
  if (!corpo) return falha.estado ?? 'erro';
  // SUPOSIÇÃO: o GET de um produto devolve o produto ou { data: produto }; o formato ainda não foi visto.
  const produto = Array.isArray(corpo?.variations) ? corpo : Array.isArray(corpo?.data?.variations) ? corpo.data : null;
  if (!produto) {
    console.log('product formato', JSON.stringify(estrutura(corpo)));
    return 'formato_desconhecido';
  }
  const write = await obterWrite();
  if (typeof write === 'string') return write;
  const resposta = await chamarApi(`${PRODUTOS_URL}/${produtoId}`, {
    method: 'PUT',
    headers: {
      ...write.cabecalhos,
      accept: '*/*',
      'content-type': 'application/json',
      origin: `https://${INFINITEPAY_HOST}`,
      referer: `https://${INFINITEPAY_HOST}/`,
      authorization: `Bearer ${write.token}`,
    },
    body: JSON.stringify(corpoDoProdutoComBaixa(produto, vendidas, categoriaIds)),
  });
  const recusa = estadoDaRecusa(resposta);
  if (recusa) {
    console.error('PUT produto', produtoId, resposta.status, (await resposta.text()).slice(0, 300),
      'categorias', JSON.stringify(estrutura({ category_ids: produto?.category_ids, categories: produto?.categories })));
    return recusa.estado;
  }
  // Gravou na InfinitePay: o PUT devolve o produto inteiro (HAR de 12/12), que vai para o espelho.
  const gravado = await resposta.json().catch(() => null);
  if (Array.isArray(gravado?.variations)) await espelharProduto(gravado);
  return null;
}

// Recusas passageiras: a venda tenta de novo sozinha na próxima rodada. Qualquer outra falha grava
// estoque_erro e só volta a tentar quando o Victor tocar em Tentar De Novo (o app limpa o erro).
const BAIXA_FALHAS_PASSAGEIRAS = ['sessao_expirada', 'sem_sessao', 'limite', 'bloqueado_cloudflare'];

// Baixa o estoque de todas as vendas pagas desde BAIXA_ESTOQUE_DESDE que ainda não baixaram e não
// têm erro. Para na primeira recusa da InfinitePay, sem repetir.
async function baixarEstoqueDasVendas() {
  const { data: vendas, error } = await admin.from(TABELA_VENDAS_BALCAO)
    .select('id, vendas_balcao_itens(id, produto_id, variacao_id, quantidade, estoque_baixado_em)')
    .eq('situacao', 'paga').is('estoque_baixado_em', null).is('estoque_erro', null).gte('criada_em', BAIXA_ESTOQUE_DESDE)
    .order('criada_em');
  if (error) return { estado: 'erro' };

  let write: WriteToken | null = null;
  const obterWrite = async (): Promise<WriteToken | string> => {
    if (write) return write;
    const pedido = await pedirWriteToken();
    if (!('token' in pedido)) return pedido.estado;
    write = pedido as WriteToken;
    return write;
  };
  const baixados: { produto_id: number; variacao_id: number | null; quantidade: number }[] = [];
  for (const venda of vendas ?? []) {
    const pendentes = (venda.vendas_balcao_itens ?? []).filter((item: any) => !item.estoque_baixado_em);
    let motivo: string | null = null;
    // Um PUT por produto (soma as variações do mesmo produto).
    const porProduto = new Map<number, any[]>();
    pendentes.forEach((item: any) => porProduto.set(item.produto_id, [...(porProduto.get(item.produto_id) ?? []), item]));
    for (const [produtoId, itens] of porProduto) {
      // Reserva os itens; se outro aparelho já reservou, pula.
      const { data: reservados } = await admin.from(TABELA_VENDAS_BALCAO_ITENS)
        .update({ estoque_baixado_em: new Date().toISOString() })
        .in('id', itens.map((item: any) => item.id)).is('estoque_baixado_em', null).select('id');
      if ((reservados?.length ?? 0) !== itens.length) {
        // Outro aparelho pegou parte: solta o que esta chamada reservou e deixa para a próxima.
        if (reservados?.length) await admin.from(TABELA_VENDAS_BALCAO_ITENS).update({ estoque_baixado_em: null }).in('id', reservados.map((item: any) => item.id));
        motivo = 'em_andamento';
        break;
      }
      const vendidas: Record<string, number> = {};
      itens.forEach((item: any) => { vendidas[String(item.variacao_id)] = (vendidas[String(item.variacao_id)] ?? 0) + item.quantidade; });
      motivo = await baixarProduto(produtoId, vendidas, obterWrite);
      if (motivo) {
        await admin.from(TABELA_VENDAS_BALCAO_ITENS).update({ estoque_baixado_em: null }).in('id', itens.map((item: any) => item.id));
        break;
      }
      itens.forEach((item: any) => baixados.push({ produto_id: produtoId, variacao_id: item.variacao_id, quantidade: item.quantidade }));
    }
    if (motivo === 'em_andamento') continue;
    if (!motivo) await admin.from(TABELA_VENDAS_BALCAO).update({ estoque_baixado_em: new Date().toISOString() }).eq('id', venda.id);
    else if (!BAIXA_FALHAS_PASSAGEIRAS.includes(motivo)) await admin.from(TABELA_VENDAS_BALCAO).update({ estoque_erro: motivo }).eq('id', venda.id);
    if (motivo) return { estado: BAIXA_FALHAS_PASSAGEIRAS.includes(motivo) ? motivo : 'ok', baixados, falha: motivo };
  }
  return await devolverEstoqueDasVendas(obterWrite, baixados);
}

// Devolve ao estoque as vendas canceladas depois de baixadas (Cancelar numa venda paga): mesmo PUT da
// baixa com a quantidade somada de volta. A venda é reservada por estoque_devolvido_em antes do PUT e
// volta a vazio se ele falhar. Os devolvidos entram em `baixados` com quantidade negativa.
async function devolverEstoqueDasVendas(obterWrite: () => Promise<WriteToken | string>, baixados: { produto_id: number; variacao_id: number | null; quantidade: number }[]) {
  const { data: vendas, error } = await admin.from(TABELA_VENDAS_BALCAO)
    .select('id, vendas_balcao_itens(produto_id, variacao_id, quantidade)')
    .eq('situacao', 'cancelada').not('estoque_baixado_em', 'is', null).is('estoque_devolvido_em', null).is('estoque_erro', null)
    .gte('criada_em', BAIXA_ESTOQUE_DESDE).order('criada_em');
  if (error) return { estado: 'erro', baixados };
  for (const venda of vendas ?? []) {
    const { data: reservada } = await admin.from(TABELA_VENDAS_BALCAO)
      .update({ estoque_devolvido_em: new Date().toISOString() })
      .eq('id', venda.id).is('estoque_devolvido_em', null).select('id');
    if (!reservada?.length) continue;
    const porProduto = new Map<number, Record<string, number>>();
    (venda.vendas_balcao_itens ?? []).forEach((item: any) => {
      const devolvidas = porProduto.get(item.produto_id) ?? {};
      // Quantidade negativa: a baixa "tira" -N, ou seja, soma N.
      devolvidas[String(item.variacao_id)] = (devolvidas[String(item.variacao_id)] ?? 0) - item.quantidade;
      porProduto.set(item.produto_id, devolvidas);
    });
    let motivo: string | null = null;
    const feitos: typeof baixados = [];
    for (const [produtoId, devolvidas] of porProduto) {
      motivo = await baixarProduto(produtoId, devolvidas, obterWrite);
      if (motivo) break;
      Object.entries(devolvidas).forEach(([variacao, quantidade]) => feitos.push({ produto_id: produtoId, variacao_id: variacao === 'null' ? null : Number(variacao), quantidade }));
    }
    // SUPOSIÇÃO aceitável: com 1 produto por venda (o caso comum) a falha não deixa devolução pela metade.
    if (motivo) {
      if (!feitos.length) await admin.from(TABELA_VENDAS_BALCAO).update({ estoque_devolvido_em: null }).eq('id', venda.id);
      if (!BAIXA_FALHAS_PASSAGEIRAS.includes(motivo) || feitos.length) await admin.from(TABELA_VENDAS_BALCAO).update({ estoque_erro: motivo }).eq('id', venda.id);
      baixados.push(...feitos);
      return { estado: BAIXA_FALHAS_PASSAGEIRAS.includes(motivo) ? motivo : 'ok', baixados, falha: motivo };
    }
    baixados.push(...feitos);
  }
  return { estado: 'ok', baixados };
}

// Reproduz o cURL do read-token guardado e salva o JWT novo no cache.
async function renovarJwt(readToken: Requisicao) {
  // Reproduz o cURL colado exatamente (cookie, user-agent e demais cabeçalhos). Nunca é repetido.
  const resposta = await chamarApi(readToken.url, { method: readToken.metodo, headers: readToken.headers, body: readToken.corpo });
  const recusa = estadoDaRecusa(resposta);
  if (recusa) return recusa;

  const corpo = await resposta.json();
  // O read-token devolve { token }; jwtReadToken fica como alternativa.
  const jwt = corpo?.token ?? corpo?.jwtReadToken;
  if (typeof jwt !== 'string') return { estado: 'formato_desconhecido', chaves: Object.keys(corpo ?? {}) };

  const jwtExpiraEm = expiracaoDoJwt(jwt);
  await admin.from(TABELA).update({ jwt, jwt_expira_em: jwtExpiraEm }).eq('id', 1);
  return { jwt, jwtExpiraEm };
}

// Consulta o saldo usando o JWT em cache; renova uma vez se ele estiver vencido ou for recusado.
async function buscarSaldo(manual = false) {
  const { data: sessao, error } = await admin.from(TABELA).select('*').eq('id', 1).maybeSingle();
  if (error) return { estado: 'erro' };
  if (!sessao) return { estado: 'sem_sessao' };

  const readToken: Requisicao | null = sessao.requisicao_read_token;
  // Sem o cURL do balance, monta a chamada com os cabeçalhos do navegador do read-token.
  const navegador = cabecalhosDoNavegador(sessao);
  const balance: Requisicao = sessao.requisicao_balance ?? {
    url: `https://${INFINITEPAY_HOST}${CAMINHO_BALANCE}`,
    metodo: 'GET',
    headers: { ...navegador, accept: 'application/json', referer: `https://${INFINITEPAY_HOST}/` },
    corpo: null,
  };
  let jwtExpiraEm: string | null = sessao.jwt_expira_em;
  const validades = () => validadesDaSessao(readToken?.headers.cookie ?? '', jwtExpiraEm);

  const margem = Date.now() + 60_000;
  let jwt = sessao.jwt && jwtExpiraEm && Date.parse(jwtExpiraEm) > margem ? sessao.jwt : null;

  for (let tentativa = 0; tentativa < 2; tentativa += 1) {
    if (!jwt) {
      if (!readToken) return { estado: 'sessao_expirada', validades: validades() };
      const renovacao = await renovarJwt(readToken);
      if (!renovacao.jwt) return { ...renovacao, validades: validades() };
      ({ jwt, jwtExpiraEm } = renovacao);
    }

    const resposta = await chamarApi(balance.url, {
      method: balance.metodo,
      headers: { ...balance.headers, authorization: `Bearer ${jwt}` },
    });
    if (resposta.status === 401 && tentativa === 0 && !bloqueioCloudflare(resposta)) {
      jwt = null;
      continue;
    }
    const recusa = estadoDaRecusa(resposta);
    if (recusa) return { ...recusa, validades: validades() };

    const corpo = await resposta.json();
    const saldo = extrairSaldo(corpo);
    if (saldo === null) return { estado: 'formato_desconhecido', chaves: Object.keys(corpo ?? {}), validades: validades() };
    // Uma de cada vez; com 429 no A receber, o cartão não é pedido (fica o cache).
    const aReceber = await buscarAReceber(jwt, navegador);
    const cartao = aReceber.estado === 'limite' ? { estado: 'limite' } : await buscarCartao(jwt, balance.headers, sessao.cartao_cache, manual ? CARTAO_CACHE_MANUAL_MS : CARTAO_CACHE_MS);
    // Espelho ip_leituras: guarda cada leitura boa (falha só vai para o log).
    // Com o backend como dono de ip_leituras, a Edge não grava o histórico (um escritor só).
    if ((await donoDoEspelho('ip_leituras')).dono !== 'backend') {
      const { error: erroLeitura } = await admin.from('ip_leituras').insert({ saldo, a_receber: aReceber, cartao });
      if (erroLeitura) console.error('ip_leituras', erroLeitura.message);
    }
    return { estado: 'ok', saldo, a_receber: aReceber, cartao, validades: validades() };
  }
  return { estado: 'sessao_expirada', validades: validades() };
}

// Valida e grava os cURLs colados; o que não for colado mantém o valor anterior.
async function salvarSessao(corpo: Record<string, unknown>) {
  const { erros, resultado } = lerCurlsColados(typeof corpo.curl === 'string' ? corpo.curl : '');
  if (erros.length) return { estado: 'curl_invalido', erros };

  const { data: atual } = await admin.from(TABELA).select('id').eq('id', 1).maybeSingle();
  if (!atual && !resultado.readToken) return { estado: 'curl_invalido', erros: ['Na primeira vez, cole também o cURL do read-token.'] };

  const linha: Record<string, unknown> = { id: 1, atualizado_em: new Date().toISOString() };
  if (resultado.readToken) Object.assign(linha, { requisicao_read_token: resultado.readToken, jwt: null, jwt_expira_em: null });
  if (resultado.balance) {
    // O Bearer do cURL do balance vira o JWT em cache; o guardado sai sem ele.
    const jwt = resultado.balance.headers.authorization.replace(/^Bearer\s+/i, '');
    delete resultado.balance.headers.authorization;
    Object.assign(linha, { requisicao_balance: resultado.balance, jwt, jwt_expira_em: expiracaoDoJwt(jwt) });
  }

  const { error } = await admin.from(TABELA).upsert(linha);
  if (error) {
    console.error(error);
    return { estado: 'erro' };
  }
  return buscarSaldo();
}

// Troca só o cookie do read-token guardado, mantendo user_id, user-agent e demais cabeçalhos.
// Vem da extensão do Chrome, que lê o cookie HttpOnly da sessão sem DevTools.
async function salvarCookie(corpo: Record<string, unknown>) {
  const cookie = typeof corpo.cookie === 'string' ? corpo.cookie.trim() : '';
  if (!valorCookie(cookie, 'ipdashboard_session')) return { estado: 'curl_invalido', erros: ['Entre Na InfinitePay E Clique De Novo.'] };

  const { data: sessao } = await admin.from(TABELA).select('requisicao_read_token').eq('id', 1).maybeSingle();
  const readToken: Requisicao | null = sessao?.requisicao_read_token ?? null;
  if (!readToken) return { estado: 'curl_invalido', erros: ['Na primeira vez, cole o cURL do read-token.'] };

  const { error } = await admin.from(TABELA).update({
    requisicao_read_token: { ...readToken, headers: { ...readToken.headers, cookie } },
    jwt: null,
    jwt_expira_em: null,
    atualizado_em: new Date().toISOString(),
  }).eq('id', 1);
  if (error) {
    console.error(error);
    return { estado: 'erro' };
  }
  return buscarSaldo();
}

Deno.serve(async (requisicao) => {
  if (requisicao.method === 'OPTIONS') return new Response('ok', { headers: cabecalhosCors });

  // Só usuários logados no app (o gateway já valida o JWT; aqui confirmamos o usuário).
  const token = (requisicao.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return new Response('Não autorizado', { status: 401, headers: cabecalhosCors });

  try {
    const corpo = await requisicao.json().catch(() => ({}));
    if (corpo.acao === 'vendas') return responder(await buscarVendasDoDia(corpo.data));
    if (corpo.acao === 'pagamentos_pix') return responder(await sincronizarPixDaGerente());
    if (corpo.acao === 'clientes') return responder(await sincronizarClientes());
    if (corpo.acao === 'produtos') return responder(await sincronizarProdutos(corpo.forcar === true));
    if (corpo.acao === 'vendas_cartao') return responder(await buscarVendasCartao());
    if (corpo.acao === 'baixar_estoque') return responder(await baixarEstoqueDasVendas());
    if (corpo.acao === 'trocar_categoria') return responder(await trocarCategoria(corpo.produto_id, corpo.categoria_ids));
    const resultado = corpo.acao === 'salvar' ? await salvarSessao(corpo)
      : corpo.acao === 'salvar_cookie' ? await salvarCookie(corpo)
      : await buscarSaldo(corpo.manual === true);
    // cURL inválido não consultou nada: não há o que completar com o cache.
    return responder(resultado.estado === 'curl_invalido' ? resultado : await comCartaoEmCache(resultado));
  } catch (erro) {
    console.error(erro);
    return responder({ estado: 'erro' });
  }
});
