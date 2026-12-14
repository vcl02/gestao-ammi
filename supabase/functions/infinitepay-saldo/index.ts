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
// (sales-index): o Atualizar do Salário quando o backend não é o dono da venda do dia, e o aviso de dias
// sem venda.
// Desde 14/12/2026 o backend .NET (vcl02/ammi-backend) faz o extrato (Salário, Fiado, Empréstimo, Contas,
// Aluguel, Pix do balcão), as vendas da maquininha (ip_vendas) e o catálogo (ip_produtos): as ações
// 'pagamentos_pix', 'vendas_cartao' e 'produtos' só respondem { estado: 'no_backend' }.
// A ação 'clientes' copia, uma vez por dia, os clientes cadastrados na InfinitePay para fiado_clientes
// (sugestões de nome no Fiado).
// A ação 'trocar_categoria' grava na InfinitePay só as categorias de um produto (mesmo PUT da baixa).
// A ação 'baixar_estoque' grava na InfinitePay: regrava os produtos das vendas pagas
// do balcão com a quantidade menos a vendida (ver baixarEstoqueDasVendas) e devolve a quantidade das
// vendas canceladas depois de baixadas (ver devolverEstoqueDasVendas).
//
// Corpo aceito (POST):
//   { acao: 'saldo', manual? }  (manual: Atualizar do app; relê a fatura do cartão se tiver mais de 10 min)
//   { acao: 'vendas', data: 'AAAA-MM-DD' }  resposta: { estado, data, liquido?, bruto?, quantidade?, status_ignorados? }
//   { acao: 'clientes' }  resposta: { estado, sincronizados?, ja_sincronizado? }
//   { acao: 'baixar_estoque' }  resposta: { estado, baixados?: [{ produto_id, variacao_id, quantidade }], falha? }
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


// Clientes cadastrados na InfinitePay (mesmo JWT), 100 por página; resposta { data[], pagination.total_pages }
// conferida em 2026-11-29.
const CLIENTES_URL = 'https://infinitepay-sales.services.production.infinitepay.io/v1/customers';
const TABELA_CLIENTES = 'fiado_clientes';
// Catálogo de produtos (mesmo host e JWT dos clientes). Mesmos parâmetros do painel (cURL do Victor,
// 12/12/2026), que pagina de 20 em 20 por offset. Preços em centavos; quantity da variação vem como texto.
const PRODUTOS_URL = 'https://infinitepay-sales.services.production.infinitepay.io/v1/products';
const TABELA_CATEGORIAS = 'ip_categorias';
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

const ACOES_NO_BACKEND = new Set(['pagamentos_pix', 'produtos', 'vendas_cartao']);

Deno.serve(async (requisicao) => {
  if (requisicao.method === 'OPTIONS') return new Response('ok', { headers: cabecalhosCors });

  // Só usuários logados no app (o gateway já valida o JWT; aqui confirmamos o usuário).
  const token = (requisicao.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return new Response('Não autorizado', { status: 401, headers: cabecalhosCors });

  try {
    const corpo = await requisicao.json().catch(() => ({}));
    if (corpo.acao === 'vendas') return responder(await buscarVendasDoDia(corpo.data));
    // Extrato (Salário, Fiado, Empréstimo, Contas, Aluguel, Pix do balcão), vendas da maquininha e catálogo passaram
    // para o backend .NET (14/12/2026); estas ações não fazem mais nada aqui.
    if (ACOES_NO_BACKEND.has(corpo.acao)) return responder({ estado: 'no_backend' });
    if (corpo.acao === 'clientes') return responder(await sincronizarClientes());
    // Com dono 'backend' em vendas_balcao_estoque quem baixa é o backend .NET (um escritor só).
    if (corpo.acao === 'baixar_estoque') return responder((await donoDoEspelho('vendas_balcao_estoque')).dono === 'backend' ? { estado: 'ignorado_dono_backend' } : await baixarEstoqueDasVendas());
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
