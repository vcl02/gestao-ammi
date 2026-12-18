import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

// ===================== CONFIG =====================

// A chave abaixo é pública (anon/publishable) e fica exposta de propósito: o
// repositório é público e a proteção real é o RLS no Supabase. Não é vazamento
// e não deve ir para variável de ambiente (não há build para injetá-la).
const SUPABASE_URL ='https://inqxxororzwpbkncjalr.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_bt_AzD3qJe4K8mP4bv-BsQ_VE_Cv8PU';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const CAIXA_CASA_TABELA = 'caixa_casa_lancamentos';
const SALARIO_TABELA = 'salario_lancamentos';
const CONTAS_PAGAR_TABELA = 'contas_pagar';
const CONTAS_PAGAR_EXDATES_TABELA = 'contas_pagar_exdates';
const CONTAS_PAGAR_PARCELAS_TABELA = 'contas_pagar_parcelas';
const CONTAS_PAGAR_PAGAMENTOS_TABELA = 'contas_pagar_pagamentos';
const CONTAS_PAGAR_AJUSTES_TABELA = 'contas_pagar_ajustes';
const CONTAS_PAGAR_REMARCACOES_TABELA = 'contas_pagar_remarcacoes';
const CONTAS_PAGAR_PIX_ALUGUEL_TABELA = 'contas_pagar_pix_aluguel';
const CONTAS_PAGAR_EXTRATO_TABELA = 'contas_pagar_extrato';
const VENDAS_BALCAO_TABELA = 'vendas_balcao';
const VENDAS_BALCAO_ITENS_TABELA = 'vendas_balcao_itens';
const EMPRESTIMO_TABLE = 'emprestimo_lancamentos';
// Marca a linha do Cartão (vem da InfinitePay, não de uma tabela do app).
const CARTAO_INFINITEPAY = 'cartao-infinitepay';
const ROBERTA_TABLE = 'roberta_lancamentos';
const FIADO_TABELA = 'fiado_lancamentos';
// Clientes copiados da InfinitePay pela Edge Function; o app só lê, para sugerir nomes no Fiado.
const FIADO_CLIENTES_TABELA = 'fiado_clientes';
// Pix de clientes que devem e não quitam, gravados pela Edge Function para o Victor confirmar ou ignorar.
const FIADO_PIX_PENDENTES_TABELA = 'fiado_pix_pendentes';
const PERCENTUAL_COMISSAO = 0.15;
// Teto mensal de comissão: custos da Isabella (~R$ 593) mais uma folga para ela.
const TETO_COMISSAO_MES = 800;
// Novembro/2026 começou com comissão de 25%; o teto só passa a valer em dezembro.
const TETO_COMISSAO_INICIO = '2026-12-01';
const modoTestes = new URLSearchParams(window.location.search).has('testes');

// ===================== HELPERS: dinheiro / data =====================

// Converte texto tipo "1.234,56" ou "1234,56" ou "1234.56" em número.
// Com vírgula, o ponto é milhar. Sem vírgula, ponto + 1 ou 2 dígitos é decimal
// ("77.62" = 77,62); ponto + 3 dígitos é milhar ("1.234" = 1234).
function parseMoney(text) {
  if (typeof text !== 'string') return NaN;
  const valor = text.trim();
  if (!valor) return NaN;
  if (valor.includes(',')) return parseFloat(valor.replace(/\./g, '').replace(',', '.'));

  const partes = valor.split('.');
  if (partes.length === 2 && /^\d{1,2}$/.test(partes[1])) return parseFloat(valor);
  return parseFloat(valor.replace(/\./g, ''));
}

// Desabilita o botão de submit do form enquanto o handler roda, evitando
// clique duplo/duplo envio. Reabilita mesmo se o handler lançar erro.
// Última fração de cada barrinha (só no aparelho): confete quando uma que estava incompleta enche.
const progressoAnterior = new Map();
const CORES_CONFETE = { contas: '--alerta', 'caixa-casa': '--sucesso', fiado: '--primaria', salario: '--primaria-clara' };

// Saldos do Fiado da leitura anterior (confete quando alguém quita); null antes da primeira.
let fiadoSaldosAnteriores = null;

function bloquearDuranteSubmit(form, handler) {
  form.addEventListener('submit', async (e) => {
    const botao = form.querySelector('button[type="submit"]');
    botao.disabled = true;
    try {
      await handler(e);
    } finally {
      botao.disabled = false;
    }
  });
}

// Aviso flutuante (toast): balãozinho embaixo da tela que some sozinho. tipo 'ok' (verde) ou 'erro'
// (vermelho); com desfazer, mostra o botão Desfazer e chama a função se tocado antes de sumir.
let avisoTimer = null;
const mostrarAvisoErro = (texto) => mostrarAviso(texto, { tipo: 'erro', duracaoMs: 5000 });
function mostrarAviso(texto, { tipo = 'ok', desfazer = null, duracaoMs = desfazer ? 6000 : 2600 } = {}) {
  if (texto === 'Salvo') fecharFolhas();
  let aviso = document.getElementById('aviso-flutuante');
  if (!aviso) {
    aviso = document.createElement('div');
    aviso.id = 'aviso-flutuante';
    aviso.className = 'aviso-flutuante';
    aviso.setAttribute('role', 'status');
    aviso.setAttribute('aria-live', 'polite');
    document.body.appendChild(aviso);
  }
  clearTimeout(avisoTimer);
  aviso.className = `aviso-flutuante aviso-${tipo}`;
  aviso.innerHTML = '<span class="aviso-texto"></span>';
  aviso.querySelector('.aviso-texto').textContent = texto;
  const esconder = () => aviso.classList.remove('aviso-visivel');
  if (desfazer) {
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'aviso-desfazer';
    botao.textContent = 'Desfazer';
    botao.addEventListener('click', async () => {
      botao.disabled = true;
      esconder();
      await desfazer();
    }, { once: true });
    aviso.appendChild(botao);
  }
  requestAnimationFrame(() => aviso.classList.add('aviso-visivel'));
  avisoTimer = setTimeout(esconder, duracaoMs);
}

// Aplica máscara de dinheiro (ex: "123456" -> "1.234,56") enquanto o usuário digita.
function aplicarMascaraMoney(input) {
  input.addEventListener('input', () => {
    let digits = input.value.replace(/\D/g, '');
    if (!digits) {
      input.value = '';
      return;
    }
    digits = digits.replace(/^0+(?=\d)/, '');
    const cents = digits.slice(-2).padStart(2, '0');
    const reais = digits.slice(0, -2) || '0';
    const reaisFormatado = reais.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    input.value = `${reaisFormatado},${cents}`;
  });
}

function formatMoney(value) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value || 0);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function calcularSaldoCaixa(lancamentos) {
  return round2(lancamentos.reduce((acc, item) => {
    return acc + (item.tipo === 'entrada' ? Number(item.valor) : -Number(item.valor));
  }, 0));
}

// 15% da venda, limitado ao que falta para o teto do mês da venda.
function calcularComissao(valorVenda, comissaoJaNoMes, data) {
  if (data < TETO_COMISSAO_INICIO) return round2(valorVenda * PERCENTUAL_COMISSAO);
  const restanteNoMes = Math.max(round2(TETO_COMISSAO_MES - comissaoJaNoMes), 0);
  return round2(Math.min(valorVenda * PERCENTUAL_COMISSAO, restanteNoMes));
}

function somarComissoesPorMes(lancamentos) {
  const porMes = new Map();
  lancamentos.filter((item) => item.tipo === 'venda').forEach((item) => {
    const mes = item.data.slice(0, 7);
    porMes.set(mes, round2((porMes.get(mes) || 0) + Number(item.valor)));
  });
  return porMes;
}

function ultimoDiaDoMesISO(isoDate) {
  const [ano, mes] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
}

async function buscarComissaoDoMes(data) {
  const { data: vendas, error } = await supabase.from(SALARIO_TABELA)
    .select('valor')
    .eq('tipo', 'venda')
    .gte('data', `${data.slice(0, 7)}-01`)
    .lte('data', ultimoDiaDoMesISO(data));
  if (error) return { error };
  return { comissao: round2(vendas.reduce((total, venda) => total + Number(venda.valor), 0)) };
}

function dadosVendaSalario(vendaBase, data, descricao = null, comissaoJaNoMes = 0) {
  return {
    tipo: 'venda',
    valor: calcularComissao(vendaBase, comissaoJaNoMes, data),
    venda_base: vendaBase,
    descricao,
    data,
  };
}

// Venda esquecida com valor 0 sinaliza que a loja não abriu naquele dia.
function dadosVendaEsquecida(vendaBase, data, comissaoJaNoMes = 0) {
  return vendaBase === 0
    ? dadosVendaSalario(0, data, 'Loja fechada')
    : dadosVendaSalario(vendaBase, data, null, comissaoJaNoMes);
}

function valorVendaEsquecidaValido(vendaBase) {
  return Number.isFinite(vendaBase) && vendaBase >= 0;
}

// Lançamentos de um dia no "Registrar pagamento": a venda (com a comissão) e o pagamento
// à gerente na mesma data. Dia sem vendas vira "Loja fechada"; pagamento 0 não é gravado.
function lancamentosPagamentoDoDia(vendaBase, data, comissaoJaNoMes, valorPago, descricao = DESCRICAO_PADRAO_PAGAMENTO_SALARIO) {
  const lancamentos = [dadosVendaEsquecida(vendaBase, data, comissaoJaNoMes)];
  if (vendaBase > 0 && valorPago > 0) {
    lancamentos.push({ tipo: 'pagamento', valor: round2(valorPago), data, descricao: descricao || DESCRICAO_PADRAO_PAGAMENTO_SALARIO });
  }
  return lancamentos;
}

// Saldo devido à gerente: comissões (vendas) e devoluções (Pix que ela devolveu) menos pagamentos.
// Troca (Pix dela em troca de dinheiro vivo) não entra. Negativo = pago adiantado.
function calcularSaldoSalario(lancamentos) {
  return round2(lancamentos.reduce((acc, item) => {
    if (item.tipo === 'troca') return acc;
    return acc + (item.tipo === 'pagamento' ? -Number(item.valor) : Number(item.valor));
  }, 0));
}

// Líquido do dia que conta como venda da loja: tira os Pix recebidos de quem não é venda
// (AMMI PLASTICOS LTDA e a gerente, lidos no extrato) e soma os Pix que são venda mas a InfinitePay
// não conta (vendas_pagadores com venda = true, ex.: AMMI SHADAY EMBALAGENS). Nunca negativo.
function liquidoContadoDoDia(liquido, foraDasVendas, data, extrasDasVendas = {}) {
  return Math.max(0, round2(liquido - Number(foraDasVendas?.[data] || 0) + Number(extrasDasVendas?.[data] || 0)));
}

// Venda em dinheiro do carrinho (tela Vendas) não chega na InfinitePay, então soma às Vendas e ao
// Salário pelo app. Se a mesma venda também foi lançada na maquininha como dinheiro (mesmo valor,
// até 60 min de diferença), conta uma vez só: cada venda da maquininha casa com uma do carrinho.
const DINHEIRO_BALCAO_JANELA_MS = 60 * 60 * 1000;

// Casa as vendas em dinheiro do carrinho com as em dinheiro da maquininha (ip_vendas tipo money).
// Devolve os ids da maquininha casados e as vendas do carrinho que ficaram sem par.
function casarDinheiroDoBalcao(doApp, daMaquininha) {
  const casadas = new Set();
  const soltas = doApp
    .filter((venda) => venda.forma === 'dinheiro' && venda.situacao === 'paga')
    .sort((a, b) => Date.parse(a.criada_em) - Date.parse(b.criada_em))
    .filter((venda) => {
      const par = daMaquininha.find((cada) => cada.tipo === 'money' && cada.status === 'approved' && !casadas.has(cada.id)
        && Math.round(Number(cada.valor) * 100) === Math.round(Number(venda.total) * 100)
        && Math.abs(Date.parse(cada.data_hora) - Date.parse(venda.criada_em)) <= DINHEIRO_BALCAO_JANELA_MS);
      if (par) casadas.add(par.id);
      return !par;
    });
  return { casadas, soltas };
}

// Dinheiro do carrinho que ainda não está na InfinitePay, por dia ({ 'AAAA-MM-DD': valor }).
function dinheiroDoBalcaoPorDia(doApp, daMaquininha) {
  const porDia = {};
  casarDinheiroDoBalcao(doApp, daMaquininha).soltas.forEach((venda) => {
    const dia = diaEmSaoPaulo(venda.criada_em);
    porDia[dia] = round2((porDia[dia] || 0) + Number(venda.total));
  });
  return porDia;
}

// Lê do banco as vendas em dinheiro do carrinho e as em dinheiro da maquininha desde o dia dado e
// devolve o dinheiro do carrinho por dia (vazio se a leitura falhar).
async function carregarDinheiroDoBalcao(desde) {
  const inicio = `${desde}T00:00:00-03:00`;
  const [{ data: doApp, error }, { data: daMaquininha }] = await Promise.all([
    supabase.from(VENDAS_BALCAO_TABELA).select('id, criada_em, forma, total, situacao').eq('forma', 'dinheiro').gte('criada_em', inicio),
    supabase.from('ip_vendas').select('id, data_hora, valor, tipo, status').eq('tipo', 'money').gte('data_hora', inicio),
  ]);
  if (error) return {};
  return dinheiroDoBalcaoPorDia(doApp ?? [], daMaquininha ?? []);
}

// Junta aos Pix fora das vendas do extrato ({ dia: valor }) os Pix marcados Não Venda no Fiado.
function somarPixNaoVenda(foraDasVendas, pixNaoVenda) {
  const total = { ...foraDasVendas };
  pixNaoVenda.forEach((pix) => { total[pix.data] = round2((total[pix.data] || 0) + Number(pix.valor)); });
  return total;
}

// Pix da gerente só pode alternar entre Troca e Devolução até 7 dias depois da data (decisão
// do Victor, 08/12/2026): depois disso a escolha fica travada.
function podeAlternarTroca(lancamento, hoje) {
  if (!(lancamento.tipo === 'devolucao' || lancamento.tipo === 'troca') || !lancamento.origem?.startsWith('pix:')) return false;
  let limite = hoje;
  for (let i = 0; i < 7; i += 1) limite = dataAnteriorISO(limite);
  return lancamento.data >= limite;
}

// Venda do dia que o backend já gravou (resposta do /extrato/sincronizar com vendas_do_dia): { estado, liquido?, status? }
// no formato da ação 'vendas', ou null quando quem grava é o app (sem o campo, ou resposta da Edge).
function vendasDoDiaPeloBackend(resposta) {
  const vendas = resposta?.vendas_do_dia;
  if (!vendas || typeof vendas !== 'object') return null;
  return vendas.estado === 'ok' ? { estado: 'ok', liquido: Number(vendas.liquido) || 0 } : { estado: vendas.estado || 'erro', status: vendas.status };
}

// Venda automática de um dia: uma linha só por data (origem 'vendas:AAAA-MM-DD'), com o líquido
// da InfinitePay menos o que já foi lançado à mão nesse dia. Null quando não há nada a gravar.
// Dia passado sem venda nenhuma vira "Loja fechada"; hoje sem venda ainda espera.
function vendaAutomaticaDoDia(liquido, vendasDoDia, comissaoDoMes, data, hoje) {
  const origem = `vendas:${data}`;
  const automatica = vendasDoDia.find((venda) => venda.origem === origem);
  const manuais = vendasDoDia.filter((venda) => venda.origem !== origem);
  const baseManual = round2(manuais.reduce((acc, venda) => acc + Number(venda.venda_base || 0), 0));
  const base = Math.max(0, round2(liquido - baseManual));
  if (!automatica && base === 0 && (manuais.length || data === hoje)) return null;
  const comissaoForaDesteDia = round2(comissaoDoMes - Number(automatica?.valor || 0));
  const descricao = base === 0 && !manuais.length ? 'Loja fechada' : 'Vendas do dia';
  const linha = { ...dadosVendaSalario(base, data, descricao, comissaoForaDesteDia), origem };
  const igual = automatica && Number(automatica.venda_base) === linha.venda_base
    && Number(automatica.valor) === linha.valor && automatica.descricao === linha.descricao;
  return igual ? null : linha;
}

// Aviso vermelho do painel Pagamento quando a leitura da InfinitePay falha: a mesma mensagem curta do
// Saldo e do A receber (ex.: sessão expirada), sem repetir quando o Pix e as vendas falham igual.
function avisoSincronizacaoSalario(mensagens) {
  const unicas = [...new Set(mensagens)];
  return unicas.join(' · ');
}

// Datas cuja venda o app grava sozinho, até hoje: refaz o último dia com venda automática (pode ter
// vendido mais depois) ou começa no dia seguinte à última venda manual. No máximo os últimos 14 dias.
function diasParaSincronizarVendas(vendas, hoje) {
  const ultima = (lista) => lista.map((venda) => venda.data).sort().at(-1);
  const ultimaAutomatica = ultima(vendas.filter((venda) => venda.origem?.startsWith('vendas:')));
  const ultimaManual = ultima(vendas.filter((venda) => !venda.origem));
  let limite = hoje;
  for (let i = 0; i < 13; i += 1) limite = dataAnteriorISO(limite);
  let data = ultimaAutomatica || (ultimaManual ? dataSeguinteISO(ultimaManual) : hoje);
  if (data < limite) data = limite;
  const dias = [];
  for (; data <= hoje; data = dataSeguinteISO(data)) dias.push(data);
  return dias;
}

// Total pago à gerente numa data (Pix e lançamentos manuais), para o "Pago hoje" do painel.
// Com tipo 'devolucao', o total que ela devolveu, para o "Devolvido hoje".
function totalPagoNoDia(lancamentos, data, tipo = 'pagamento') {
  return round2(lancamentos
    .filter((lancamento) => lancamento.tipo === tipo && lancamento.data === data)
    .reduce((acc, lancamento) => acc + Number(lancamento.valor), 0));
}

// Texto de uma consulta de vendas da InfinitePay que não deu certo (sessão vencida, erro...).
function textoErroVendasInfinitepay(resposta) {
  return INFINITEPAY_MENSAGENS[resposta?.estado] || INFINITEPAY_MENSAGENS.erro;
}

function limitarValorPagoConta(valorPago, valorTotal) {
  return Math.min(Math.max(round2(Number(valorPago) || 0), 0), Number(valorTotal));
}

function calcularSaldoConta(valorTotal, valorPago) {
  return Math.max(round2(Number(valorTotal) - limitarValorPagoConta(valorPago, valorTotal)), 0);
}

function dadosPagamentoConta(contaId, data, valorPago, valorCaixa = 0, valorRoberta = 0) {
  return {
    conta_id: contaId,
    data,
    valor_pago: valorPago,
    valor_caixa: valorCaixa,
    valor_roberta: valorRoberta,
  };
}

// origem: 'proprio' | 'caixa' | 'roberta'. Cada parte acumula só o que saiu dela.
function calcularNovoPagamentoConta(anterior, valor, origem) {
  return {
    valorPago: round2(anterior.valorPago + valor),
    valorCaixa: round2(anterior.valorCaixa + (origem === 'caixa' ? valor : 0)),
    valorRoberta: round2(anterior.valorRoberta + (origem === 'roberta' ? valor : 0)),
  };
}

// Pagamento acima do restante (juros, valor anotado errado) atualiza a
// ocorrência para o total pago. Retorna null quando o valor cabe no restante.
function calcularValorOcorrenciaAposPagamento(valorOcorrencia, valorPagoAnterior, valorPagamento) {
  const totalPago = round2(Number(valorPagoAnterior) + Number(valorPagamento));
  return totalPago > round2(Number(valorOcorrencia)) ? totalPago : null;
}

function gravarValorOcorrencia(contaId, data, tipo, valor) {
  return tipo === 'parcelado'
    ? supabase.from(CONTAS_PAGAR_PARCELAS_TABELA).update({ valor }).eq('conta_id', contaId).eq('data', data)
    : supabase.from(CONTAS_PAGAR_AJUSTES_TABELA).upsert({ conta_id: contaId, data, valor });
}

// Troca a data de cada ocorrência mensal remarcada (só aquela ocorrência).
// Guarda a data da regra em dataOriginal, que é a que o "pular" grava.
function aplicarRemarcacoesConta(contaId, datas, remarcacoesRows) {
  const remarcacoes = new Map(remarcacoesRows
    .filter((remarcacao) => remarcacao.conta_id === contaId)
    .map((remarcacao) => [remarcacao.data_original, remarcacao.data]));
  return datas.map((data) => ({ data: remarcacoes.get(data) ?? data, dataOriginal: data }));
}

// Diz se a data nova já é de outra ocorrência da mesma conta: duas
// ocorrências no mesmo dia teriam a mesma chave (conta_id, data) no banco.
function dataOcorrenciaOcupada(conta, data, dataOriginal, dataNova, { exdatesRows, parcelasRows, remarcacoesRows }) {
  if (dataNova === data) return false;
  if (conta.tipo === 'parcelado') {
    return parcelasRows.some((parcela) => parcela.conta_id === conta.id && parcela.data === dataNova);
  }
  const outrasRemarcacoes = remarcacoesRows
    .filter((remarcacao) => remarcacao.conta_id === conta.id && remarcacao.data_original !== dataOriginal);
  if (outrasRemarcacoes.some((remarcacao) => remarcacao.data === dataNova)) return true;
  const [ano, mes] = dataNova.split('-').map(Number);
  const dataDaRegra = montarDataOcorrencia(ano, mes - 1, conta.dia_vencimento);
  return dataDaRegra === dataNova
    && dataDaRegra !== dataOriginal
    && dataDaRegra >= conta.data_inicio
    && !exdatesRows.some((exdate) => exdate.conta_id === conta.id && exdate.data === dataDaRegra)
    && !outrasRemarcacoes.some((remarcacao) => remarcacao.data_original === dataDaRegra);
}

// Grava o que o lápis editou (valor e/ou data) numa só ocorrência. A regra
// da conta e as outras ocorrências não mudam.
async function gravarEdicaoOcorrencia(conta, data, dataOriginal, dataNova, novoValor, valorAtual) {
  if (conta.tipo === 'parcelado') {
    return supabase.from(CONTAS_PAGAR_PARCELAS_TABELA)
      .update({ data: dataNova, valor: novoValor })
      .eq('conta_id', conta.id)
      .eq('data', data);
  }
  if (dataNova === data) {
    return novoValor === valorAtual ? { error: null } : gravarValorOcorrencia(conta.id, data, conta.tipo, novoValor);
  }

  const { error: erroData } = dataNova === dataOriginal
    ? await supabase.from(CONTAS_PAGAR_REMARCACOES_TABELA).delete().eq('conta_id', conta.id).eq('data_original', dataOriginal)
    : await supabase.from(CONTAS_PAGAR_REMARCACOES_TABELA).upsert(
      { conta_id: conta.id, data_original: dataOriginal, data: dataNova },
      { onConflict: 'conta_id,data_original' }
    );
  if (erroData) return { error: erroData };

  // O ajuste de valor vai junto para a data nova.
  const { error: erroAjuste } = await supabase.from(CONTAS_PAGAR_AJUSTES_TABELA).delete().eq('conta_id', conta.id).eq('data', data);
  if (erroAjuste) return { error: erroAjuste };
  return novoValor === Number(conta.valor) ? { error: null } : gravarValorOcorrencia(conta.id, dataNova, conta.tipo, novoValor);
}

function dadosDividaRobertaDaConta(contaId, valor, data, descricao) {
  return {
    tipo: 'divida',
    valor,
    data,
    descricao,
    conta_pagar_id: contaId,
    data_ocorrencia: data,
  };
}

function dadosSaidaCaixaDaConta(contaId, valor, data, descricao) {
  return {
    tipo: 'saida',
    valor,
    data,
    descricao,
    conta_pagar_id: contaId,
    data_ocorrencia: data,
  };
}

function ehAluguel(conta) {
  return conta.descricao.trim().toLocaleLowerCase('pt-BR') === 'aluguel';
}

function alvoExclusaoLancamento(tabela, lancamento) {
  if (lancamento.conta_pagar_id && lancamento.data_ocorrencia) {
    return {
      tabela: CONTAS_PAGAR_PAGAMENTOS_TABELA,
      filtros: { conta_id: lancamento.conta_pagar_id, data: lancamento.data_ocorrencia },
      vinculado: true,
    };
  }
  return { tabela, filtros: { id: lancamento.id }, vinculado: false };
}

async function excluirLancamentoFinanceiro(tabela, lancamento) {
  const alvo = alvoExclusaoLancamento(tabela, lancamento);
  let consulta = supabase.from(alvo.tabela).delete();
  Object.entries(alvo.filtros).forEach(([campo, valor]) => {
    consulta = consulta.eq(campo, valor);
  });
  const { error } = await consulta;
  return { error, vinculado: alvo.vinculado };
}

function somarValoresSelecionados(itens) {
  return round2(itens.reduce((total, item) => total + Number(item.valor), 0));
}

// Retorna os dias não-domingo sem venda entre a primeira venda e a data-limite.
function datasSemVendaEmDiasUteis(vendas, hoje) {
  const datasVendas = new Set(vendas
    .map((venda) => venda.data)
    .filter((data) => data <= hoje));
  const primeiraData = [...datasVendas].sort()[0];
  if (!primeiraData) return [];

  const [ano, mes, dia] = primeiraData.split('-').map(Number);
  const dataAtual = new Date(ano, mes - 1, dia);
  const faltantes = [];

  while (true) {
    const data = `${dataAtual.getFullYear()}-${String(dataAtual.getMonth() + 1).padStart(2, '0')}-${String(dataAtual.getDate()).padStart(2, '0')}`;
    if (data > hoje) break;
    if (dataAtual.getDay() !== 0 && !datasVendas.has(data)) faltantes.push(data);
    dataAtual.setDate(dataAtual.getDate() + 1);
  }

  return faltantes;
}

function calcularSaldoFiado(lancamentos) {
  return round2(lancamentos.reduce((saldo, item) => {
    return saldo + (item.tipo === 'venda' ? Number(item.valor) : -Number(item.valor));
  }, 0));
}

// Quanto a pessoa já pagou desde a última vez que ficou quitada (saldo zero ou a favor dela), na ordem
// em que os lançamentos aconteceram. Base da barrinha do Fiado no Início.
function pagoDesdeUltimaQuitacaoFiado(lancamentos) {
  const ordenados = [...lancamentos].sort((a, b) => (a.data + (a.created_at || '')).localeCompare(b.data + (b.created_at || '')));
  let saldo = 0;
  let pago = 0;
  ordenados.forEach((item) => {
    const valor = Number(item.valor);
    if (item.tipo === 'venda') {
      if (saldo <= 0) pago = 0; // nova dívida depois de quitada: começa outra rodada
      saldo = round2(saldo + valor);
    } else {
      saldo = round2(saldo - valor);
      pago = round2(pago + valor);
    }
  });
  return saldo > 0 ? pago : 0;
}

// Frase do card do Fiado com quantas pessoas devem (saldo positivo).
function textoPessoasDevendoFiado(saldos) {
  const quantidade = saldos.filter((saldo) => saldo > 0).length;
  if (quantidade === 0) return 'Nenhum Devedor';
  return quantidade === 1 ? '1 Devedor' : `${quantidade} Devedores`;
}

// Saldo negativo é crédito do cliente com a loja.
function rotuloSaldoFiado(saldo) {
  return formatMoney(Math.abs(saldo));
}

function chavePessoaFiado(nome) {
  return nome.trim().toLocaleLowerCase('pt-BR');
}

function nomesDistintosFiado(lancamentos) {
  const nomes = new Map();
  lancamentos.forEach((lancamento) => {
    const chave = chavePessoaFiado(lancamento.pessoa_nome);
    if (!nomes.has(chave)) nomes.set(chave, lancamento.pessoa_nome);
  });
  return [...nomes.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

// Sugestões do campo Pessoa: nomes já usados no Fiado e clientes ativos da InfinitePay, sem
// repetir; quando o nome já existe no Fiado, vale a grafia de lá.
function sugestoesPessoaFiado(lancamentos, clientes) {
  const nomesClientes = clientes.filter((cliente) => cliente.ativo).map((cliente) => ({ pessoa_nome: cliente.nome }));
  return nomesDistintosFiado([...lancamentos, ...nomesClientes]);
}

// ✓ verde ao lado do que entrou sozinho pela InfinitePay (extrato ou vendas), o mesmo em todo o app.
function marcaAutomatico(automatico) {
  return automatico
    ? '<span class="marca-automatico" title="Automático" aria-label="Automático">✓</span>'
    : '';
}

function calcularSaldoAposAluguel(saldoCaixa, valorAluguel) {
  return Math.max(round2(saldoCaixa - (valorAluguel || 0)), 0);
}

function calcularAbatimentoAluguel(saldoCaixa, valorAluguel) {
  return Math.min(Math.max(round2(saldoCaixa), 0), Number(valorAluguel));
}

function calcularSaldoDivida(lancamentos) {
  return round2(lancamentos.reduce((saldo, lancamento) => {
    const valor = Number(lancamento.valor);
    return lancamento.tipo === 'divida' ? saldo + valor : saldo - valor;
  }, 0));
}

function limitarAbatimentoDivida(valor, saldoAtual) {
  return Math.min(round2(Number(valor)), Math.max(round2(Number(saldoAtual)), 0));
}

function dadosLancamentoDivida(tipo, valor, data = hojeISO()) {
  return { tipo, valor: round2(Number(valor)), data };
}

// Primeiro valor preenchido de `campo` nos movimentos, que já vêm do mais
// recente para o mais antigo. Serve para achar o vencimento vigente.
function vencimentoMaisRecente(lancamentos, campo) {
  const lancamento = lancamentos.find((item) => item[campo] !== null && item[campo] !== undefined);
  return lancamento ? lancamento[campo] : null;
}

// Juros diários estimados do Empréstimo: a InfinitePay não expõe o valor em aberto no painel web.
// Tirado de R$ 403,16 em 29/11 → R$ 326,78 em 08/12/2026 (valor do app da InfinitePay). É estimativa.
const EMPRESTIMO_JUROS_DIA = 0.0041;

// Saldo do Empréstimo com juros estimados: parte da âncora (movimento manual mais recente), soma os
// movimentos do extrato de cada dia e aplica EMPRESTIMO_JUROS_DIA ao fim de cada dia até hoje.
// Devolve { saldo, juros }, com juros = quanto a estimativa somou ao saldo sem juros.
function calcularSaldoEmprestimo(lancamentos, hoje = hojeISO()) {
  const semJuros = calcularSaldoDivida(lancamentos);
  const ancora = lancamentos.filter((lancamento) => !lancamento.origem)
    .reduce((maisRecente, lancamento) => (!maisRecente || lancamento.created_at > maisRecente.created_at ? lancamento : maisRecente), null);
  if (!ancora) return { saldo: semJuros, juros: 0 };
  const depois = lancamentos.filter((lancamento) => lancamento.created_at > ancora.created_at);
  const movimentoDoDia = (filtro) => calcularSaldoDivida(depois.filter((lancamento) => filtro(lancamento.data)));
  let saldo = calcularSaldoDivida(lancamentos.filter((lancamento) => lancamento.created_at <= ancora.created_at))
    + movimentoDoDia((data) => data <= ancora.data);
  for (let dia = ancora.data; dia < hoje;) {
    const proximo = new Date(`${dia}T12:00:00Z`);
    proximo.setUTCDate(proximo.getUTCDate() + 1);
    dia = proximo.toISOString().slice(0, 10);
    saldo += movimentoDoDia((data) => data === dia);
    if (saldo > 0) saldo *= 1 + EMPRESTIMO_JUROS_DIA;
  }
  return { saldo: round2(saldo), juros: round2(saldo - semJuros) };
}

// Empréstimo novo lido do extrato que ainda espera a data de finalização: a dívida mais recente
// veio do extrato ('extrato:<id>') sem data_vencimento. Enquanto pendente, o valor pode ser ajustado.
function emprestimoPendente(lancamentos) {
  const ultimaDivida = lancamentos.find((lancamento) => lancamento.tipo === 'divida');
  return ultimaDivida?.origem?.startsWith('extrato:') && !ultimaDivida.data_vencimento ? ultimaDivida : null;
}

// Empréstimo e Cartão em aberto viram uma linha nas Ocorrências e entram nos
// cards semanais: o saldo inteiro cai na data de vencimento. Sem vencimento
// preenchido (ou com o Empréstimo novo ainda pendente), não entram. O Cartão vem da InfinitePay: { valor, vencimento }.
function pendenciasDividasNoResumoSemanal({ emprestimoLancamentos, emprestimoSaldo, cartao, hoje = hojeISO() }) {
  const pendencias = [];
  const dataEmprestimo = emprestimoPendente(emprestimoLancamentos) ? null : vencimentoMaisRecente(emprestimoLancamentos, 'data_vencimento');
  if (emprestimoSaldo > 0 && dataEmprestimo) {
    pendencias.push({ data: dataEmprestimo, valor: round2(emprestimoSaldo), tabela: EMPRESTIMO_TABLE, titulo: 'Empréstimo' });
  }
  if (cartao?.valor > 0 && cartao.vencimento) {
    pendencias.push({ data: cartao.vencimento, valor: round2(cartao.valor), tabela: CARTAO_INFINITEPAY, titulo: 'Cartão de Crédito' });
  }
  return pendencias;
}

// Bloco do Empréstimo ou da Roberta. Com somenteLeitura (Empréstimo), não há botões nem lixeira:
// o saldo só muda pelos movimentos lidos do extrato da InfinitePay.
function renderizarDividaEspecial({ grupo, classe, titulo, tabela, lancamentos, saldo, somenteLeitura = false, juros = 0 }) {
  const aberto = contasPagarGruposAlteradosManualmente.get(grupo) ?? false;
  const movimentos = lancamentos.map((lancamento) => {
    const divida = lancamento.tipo === 'divida';
    // Movimentos lidos do extrato (origem 'extrato:<id>') aparecem como crédito ou pagamento da InfinitePay.
    const doExtrato = lancamento.origem?.startsWith('extrato:');
    const rotulo = divida
      ? (doExtrato ? 'Crédito InfinitePay' : 'Dívida Adicionada')
      : (doExtrato ? 'Pagamento InfinitePay' : 'Abatimento');
    return `
      <li class="lancamento-item">
        <div class="lancamento-info">
          <span class="lancamento-desc">${lancamento.descricao ? `${rotulo} · ${lancamento.descricao}` : rotulo}${marcaAutomatico(doExtrato)}</span>
          <span class="lancamento-data">${formatDataBR(lancamento.data)}${lancamento.data_vencimento ? ` · vence ${formatDataBR(lancamento.data_vencimento)}` : ''}</span>
        </div>
        <span class="lancamento-valor ${divida ? 'negativo' : 'positivo'}">${divida ? '+' : '−'} ${formatMoney(lancamento.valor)}</span>
        ${somenteLeitura ? '' : `<button type="button" class="botao-icone divida-excluir-botao" data-id="${lancamento.id}" data-tabela="${tabela}" data-nome="${titulo}" data-conta-id="${lancamento.conta_pagar_id || ''}" data-data-ocorrencia="${lancamento.data_ocorrencia || ''}" aria-label="Excluir movimento do ${titulo}" title="Excluir movimento">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4h6v2"></path>
          </svg>
        </button>`}
      </li>`;
  }).join('') || estadoVazio('contas');

  const pendente = somenteLeitura ? emprestimoPendente(lancamentos) : null;
  const botoes = somenteLeitura
    ? (pendente ? `<button type="button" class="botao-icone botao-icone-neutro emprestimo-completar-botao" data-id="${pendente.id}" aria-label="Informar data e valor do Empréstimo" title="Informar data e valor">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
              <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
            </svg>
          </button>` : '')
    : `<button type="button" class="botao-icone botao-aporte divida-movimento-botao" data-tabela="${tabela}" data-tipo="divida" data-nome="${titulo}" aria-label="Adicionar dívida no ${titulo}" title="Adicionar dívida">+</button>
          <button type="button" class="botao-icone botao-abater divida-movimento-botao" data-tabela="${tabela}" data-tipo="abatimento" data-nome="${titulo}" aria-label="Abater ${titulo}" title="Abater dívida"${saldo <= 0 ? ' disabled' : ''}>−</button>`;

  return `
    <li class="semana-grupo ${classe}">
      <details class="contas-pagar-grupo-details" data-grupo="${grupo}"${aberto ? ' open' : ''}>
        <summary class="semana-grupo-titulo">
          <span>${titulo}</span>
          <span class="semana-grupo-total">${formatMoney(saldo)}</span>
        </summary>
        <ul class="lancamentos">
          <li class="lancamento-item cartao-credito-resumo">
            <div class="lancamento-info">
              <span class="lancamento-desc">Saldo devedor</span>
              <span class="lancamento-data">${pendente ? '<span class="tag-atrasada">Data Pendente</span> Informe Data E Valor' : somenteLeitura ? (juros > 0 ? `Extrato + ${formatMoney(juros)} De Juros Estimados` : 'Pelo Extrato Da InfinitePay') : '+ Aumenta · − Abate'}</span>
            </div>
            <span class="lancamento-valor negativo">${formatMoney(saldo)}</span>
            ${botoes}
          </li>
          ${movimentos}
        </ul>
      </details>
    </li>`;
}

// Linha de Empréstimo ou Cartão dentro da semana do vencimento. As duas são só leitura:
// o Cartão vem da InfinitePay e o Empréstimo é abatido pelo extrato.
function renderizarItemDividaOcorrencia({ data, valor, titulo }, hoje = hojeISO()) {
  const atrasada = data < hoje;
  return `
    <li class="lancamento-item divida-somente-leitura${atrasada ? ' lancamento-atrasada' : ''}">
      <div class="lancamento-info">
        <div class="lancamento-nome-tags"><span>${titulo}</span>${atrasada ? ' <span class="tag-atrasada">Atrasada</span>' : ''}</div>
        <span class="lancamento-data">${formatDataBR(data)} · InfinitePay</span>
      </div>
      <span class="lancamento-valor negativo">${formatMoney(valor)}</span>
    </li>`;
}

// Bloco do Cartão nas Ocorrências: só leitura, com a fatura em aberto da
// InfinitePay. `cartao` é a resposta da função (ok, cache ou um erro).
// Não abre nem fecha: tudo numa linha só (título, vencimento e valor).
function renderizarCartaoCredito(cartao) {
  const temValor = typeof cartao?.valor === 'number';
  let detalhe;
  if (cartao?.estado === 'ok') detalhe = `· ${formatDataBR(cartao.vencimento)}`;
  else if (temValor) detalhe = `· ${formatDataBR(cartao.vencimento)} · lido em ${formatarDataHoraCurta(cartao.lido_em)} (${INFINITEPAY_MENSAGENS[cartao.motivo] || INFINITEPAY_MENSAGENS.erro})`;
  else if (cartao) detalhe = INFINITEPAY_MENSAGENS[cartao.estado] || INFINITEPAY_MENSAGENS.erro;
  else detalhe = 'Buscando na InfinitePay…';
  const valor = temValor ? formatMoney(cartao.valor) : '—';
  return `
    <li class="semana-grupo cartao-credito-grupo divida-somente-leitura">
      <div class="semana-grupo-titulo cartao-credito-titulo">
        <span>Cartão de Crédito <span class="lancamento-data cartao-credito-detalhe${temValor && cartao.estado !== 'ok' ? ' cartao-credito-antigo' : ''}">${detalhe}</span></span>
        <span class="semana-grupo-total">${valor}</span>
      </div>
    </li>`;
}

function renderizarEmprestimo(lancamentos, saldo, juros = 0) {
  return renderizarDividaEspecial({
    grupo: 'emprestimo', classe: 'emprestimo-grupo', titulo: 'Empréstimo',
    tabela: EMPRESTIMO_TABLE, lancamentos, saldo, somenteLeitura: true, juros,
  });
}

function renderizarRoberta(lancamentos, saldo) {
  return renderizarDividaEspecial({
    grupo: 'roberta', classe: 'roberta-grupo', titulo: 'Roberta',
    tabela: ROBERTA_TABLE, lancamentos, saldo,
  });
}

function valorExibidoOcorrencia(ocorrencia) {
  const valorBase = ocorrencia.paga && ocorrencia.valorOriginal !== undefined
    ? ocorrencia.valorOriginal
    : ocorrencia.valor;
  return round2(valorBase - (ocorrencia.abatimentoCaixa || 0));
}

// Etiqueta "−R$ X Do Caixa Casa" na ocorrência do aluguel que recebeu o abatimento do caixa.
function etiquetaAbatimentoCaixaOcorrencia(ocorrencia) {
  if (!(ocorrencia.abatimentoCaixa > 0)) return '';
  return ` <span class="contas-pagar-abatimento-caixa">−${formatMoney(ocorrencia.abatimentoCaixa)} Do Caixa Casa</span>`;
}

function entraNoResumoSemanal(ocorrencia) {
  return !ocorrencia.paga;
}

function totalAtrasadasNoResumoSemanal(ocorrencias, hoje) {
  return round2(ocorrencias
    .filter((ocorrencia) => entraNoResumoSemanal(ocorrencia) && ocorrencia.data < hoje)
    .reduce((total, ocorrencia) => total + valorExibidoOcorrencia(ocorrencia), 0));
}

// Pendências do primeiro card: atrasadas + as da semana mostrada. Uma atrasada que
// cai na própria semana mostrada entra uma vez só, como atrasada.
function pendenciasPrimeiroCardContasPagar(ocorrencias, itensDaSemana, hoje) {
  return [...new Set(ocorrencias.filter((ocorrencia) => ocorrencia.data < hoje).concat(itensDaSemana))]
    .filter(entraNoResumoSemanal)
    .map((ocorrencia) => ({ data: ocorrencia.data, valor: valorExibidoOcorrencia(ocorrencia) }));
}

// Data de hoje (YYYY-MM-DD) no fuso America/Sao_Paulo. Use sempre esta função,
// nunca `new Date()` direto: o fuso do aparelho pode mudar o "hoje".
// Datas são comparadas como string YYYY-MM-DD.
function hojeISO() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

function dataAnteriorISO(isoDate) {
  const [ano, mes, dia] = isoDate.split('-').map(Number);
  const data = new Date(ano, mes - 1, dia - 1);
  return `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}-${String(data.getDate()).padStart(2, '0')}`;
}

// Dia seguinte (YYYY-MM-DD), para percorrer um intervalo de datas.
function dataSeguinteISO(isoDate) {
  const [ano, mes, dia] = isoDate.split('-').map(Number);
  const data = new Date(ano, mes - 1, dia + 1);
  return `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}-${String(data.getDate()).padStart(2, '0')}`;
}

function formatDataBR(isoDate) {
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

// Quantos dias antes do dia 1 do mês a semana (domingo) já tinha começado.
// Ex: se o mês começa numa terça, offset = 2 (o domingo foi 2 dias antes
// do dia 1).
function offsetAteDomingo(ano, mes) {
  return new Date(ano, mes - 1, 1).getDay(); // 0=domingo..6=sábado
}

// Índice da semana (1-based) dentro do mês da própria data, com semanas de
// calendário real começando no domingo. A "semana 1" pode ter menos de 7
// dias se o mês não começar num domingo.
function semanaDoMes(isoDate) {
  const [ano, mes, dia] = isoDate.split('-').map(Number);
  return Math.ceil((dia + offsetAteDomingo(ano, mes)) / 7);
}

// Dada uma data, retorna a identidade do próximo domingo — usado para
// "andar" de semana em semana cruzando meses sem depender dos grupos já
// calculados. Mesmo quando a referência cai no meio da semana, o avanço deve
// alcançar a próxima semana de calendário, não somente a mesma data + 7.
function chaveSemanaSeguinte(isoDate) {
  const [ano, mes, dia] = isoDate.split('-').map(Number);
  const dataAtual = new Date(ano, mes - 1, dia);
  const diasAteProximoDomingo = 7 - dataAtual.getDay();
  const data = new Date(ano, mes - 1, dia + diasAteProximoDomingo);
  const anoSeguinte = data.getFullYear();
  const mesSeguinte = data.getMonth() + 1;
  const diaSeguinte = data.getDate();
  const isoSeguinte = `${anoSeguinte}-${String(mesSeguinte).padStart(2, '0')}-${String(diaSeguinte).padStart(2, '0')}`;
  return { ano: anoSeguinte, mes: mesSeguinte, semana: semanaDoMes(isoSeguinte), data: isoSeguinte };
}

// Agrupa ocorrências (já ordenadas por data) em blocos "Mês / Semana N".
// Cada mês fecha suas próprias semanas — a última pode ter poucos dias
// (ex: só 1-3 dias), e ainda assim aparece como bloco próprio. Não existe
// fusão da semana curta com a anterior: foi removida por decisão do usuário,
// que prefere a semana curta separada a perder uma ocorrência de vista.
function agruparPorSemana(ocorrencias) {
  const grupos = [];
  const chaveGrupo = (ano, mes, semana) => `${ano}-${mes}-${semana}`;
  const porChave = new Map();

  ocorrencias.forEach((oc) => {
    const [ano, mes] = oc.data.split('-').map(Number);
    const semana = semanaDoMes(oc.data);
    const chave = chaveGrupo(ano, mes, semana);

    if (!porChave.has(chave)) {
      const grupo = { ano, mes, semana, itens: [] };
      porChave.set(chave, grupo);
      grupos.push(grupo);
    }
    porChave.get(chave).itens.push(oc);
  });

  return grupos;
}

const NOMES_MES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];
const contasPagarOcorrenciasSelecionadas = new Map();

// ===================== NAVEGAÇÃO ENTRE VIEWS =====================

const views = {
  login: document.getElementById('view-login'),
  home: document.getElementById('view-home'),
  'caixa-casa': document.getElementById('view-caixa-casa'),
  salario: document.getElementById('view-salario'),
  'contas-pagar': document.getElementById('view-contas-pagar'),
  fiado: document.getElementById('view-fiado'),
  estoque: document.getElementById('view-estoque'),
  testes: document.getElementById('view-testes'),
};

const gradeDesktopElemento = document.getElementById('grade-desktop');
const desktopInicioElemento = document.getElementById('desktop-inicio');

// Início do desktop: cada [data-espelho] copia o texto (e o vermelho de negativo) do elemento do
// módulo com aquele id, sempre que ele muda. Assim os cards mostram os mesmos números dos módulos.
document.querySelectorAll('[data-espelho]').forEach((copia) => {
  const original = document.getElementById(copia.dataset.espelho);
  const copiar = () => {
    copia.textContent = original.textContent;
    copia.classList.toggle('negativo', original.classList.contains('negativo'));
    copia.classList.toggle('valor-coberto', original.classList.contains('valor-coberto'));
  };
  copiar();
  new MutationObserver(copiar).observe(original, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
});

// Números que contam: quando um valor dos cards do Início/Home ou dos blocos da InfinitePay muda, ele
// sobe ou desce até o novo número (~0,6 s) e pisca verde (subiu) ou vermelho (desceu). Só nesses
// elementos de exibição: ninguém lê o texto deles, então os números intermediários não afetam contas.
const SELETOR_NUMERO_ANIMADO = '.inicio-card-valor, .menu-valor, .infinitepay-saldo-valor, .infinitepay-receber-valor';
const numeroAnimadoEscrito = new WeakMap();
const numeroAnimadoQuadro = new WeakMap();

function lerReais(texto) {
  const casamento = /^([-−])?\s*R\$\s*([\d.]+,\d{2})$/.exec((texto || '').replace(/\u00a0/g, ' ').trim());
  if (!casamento) return null;
  const numero = Number(casamento[2].replace(/\./g, '').replace(',', '.'));
  return casamento[1] ? -numero : numero;
}

// Odômetro: cada dígito é uma fita de 0 a 9 que rola do dígito antigo até o novo (com mola),
// alinhado pela direita. Terminada a rolagem, o elemento volta a ter só o texto final.
const odometroTimer = new WeakMap();
function montarOdometro(elemento, textoAntes, textoFinal) {
  const largura = Math.max(textoAntes.length, textoFinal.length);
  const antes = textoAntes.padStart(largura, ' ');
  const depois = textoFinal.padStart(largura, ' ');
  const fita = '<span class="odometro-fita">0<br>1<br>2<br>3<br>4<br>5<br>6<br>7<br>8<br>9</span>';
  const html = [...depois].map((caractere, indice) => {
    if (!/\d/.test(caractere)) return caractere === ' ' ? '' : `<span class="odometro-fixo">${caractere}</span>`;
    const de = /\d/.test(antes[indice]) ? Number(antes[indice]) : 0;
    return `<span class="odometro-digito" data-de="${de}" data-para="${caractere}">${fita}</span>`;
  }).join('');
  numeroAnimadoEscrito.set(elemento, null);
  elemento.innerHTML = `<span class="odometro" aria-hidden="true">${html}</span><span class="somente-leitor-de-tela">${textoFinal}</span>`;
  numeroAnimadoEscrito.set(elemento, elemento.textContent);
  const digitos = [...elemento.querySelectorAll('.odometro-digito')];
  digitos.forEach((digito) => { digito.firstChild.style.transform = `translateY(-${digito.dataset.de}em)`; });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    digitos.forEach((digito, indice) => {
      digito.firstChild.style.transitionDelay = `${(digitos.length - 1 - indice) * 25}ms`;
      digito.firstChild.style.transform = `translateY(-${digito.dataset.para}em)`;
    });
  }));
  clearTimeout(odometroTimer.get(elemento));
  odometroTimer.set(elemento, setTimeout(() => {
    numeroAnimadoEscrito.set(elemento, textoFinal);
    elemento.textContent = textoFinal;
  }, 1100));
}

function animarNumero(elemento, de, para, textoFinal) {
  cancelAnimationFrame(numeroAnimadoQuadro.get(elemento));
  // Brilho verde só quando o valor zera (estava maior que zero e chegou a zero ou menos): é coisa boa.
  // Nas outras mudanças o número só conta, sem cor.
  if (de !== null && de > 0 && para <= 0 && elemento.matches('.inicio-card-valor, .menu-valor')) {
    elemento.classList.remove('valor-zerou');
    void elemento.offsetWidth; // reinicia o brilho se zerar de novo
    elemento.classList.add('valor-zerou');
  }
  // Com valor anterior em reais, os dígitos rolam (odômetro); sem ele (primeira carga), conta do zero.
  if (de !== null) {
    montarOdometro(elemento, formatMoney(de), textoFinal);
    return;
  }
  const inicio = performance.now();
  const duracao = 600;
  const partida = de ?? 0;
  const quadro = (agora) => {
    const t = Math.min((agora - inicio) / duracao, 1);
    const suave = 1 - (1 - t) ** 3;
    const texto = t < 1 ? formatMoney(round2(partida + (para - partida) * suave)) : textoFinal;
    numeroAnimadoEscrito.set(elemento, texto);
    elemento.textContent = texto;
    if (t < 1) numeroAnimadoQuadro.set(elemento, requestAnimationFrame(quadro));
  };
  numeroAnimadoQuadro.set(elemento, requestAnimationFrame(quadro));
}

if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const anteriores = new WeakMap();
  document.querySelectorAll(SELETOR_NUMERO_ANIMADO).forEach((elemento) => anteriores.set(elemento, elemento.textContent));
  new MutationObserver((mudancas) => {
    const vistos = new Set();
    mudancas.forEach((mudanca) => {
      const alvo = mudanca.target.nodeType === Node.TEXT_NODE ? mudanca.target.parentElement : mudanca.target;
      const elemento = alvo?.closest?.(SELETOR_NUMERO_ANIMADO);
      if (elemento) vistos.add(elemento);
    });
    vistos.forEach((elemento) => {
      const texto = elemento.textContent;
      if (numeroAnimadoEscrito.get(elemento) === texto) return; // fomos nós
      const antes = anteriores.get(elemento);
      anteriores.set(elemento, texto);
      const para = lerReais(texto);
      if (para === null || antes === texto) return;
      animarNumero(elemento, lerReais(antes), para, texto);
    });
  }).observe(document.body, { childList: true, characterData: true, subtree: true });
}

// Rotas: a tela atual fica no endereço (?tela=fiado; ?tela=gastos é o nome antigo do Salário), para o recarregar e o Voltar do navegador
// manterem a tela. O GitHub Pages entrega sempre o mesmo index.html; o # fica para a extensão.
const TELAS_POR_ROTA = { fiado: 'fiado', 'caixa-casa': 'caixa-casa', contas: 'contas-pagar', salario: 'salario', gastos: 'salario', estoque: 'estoque' };
let telaAtual = null;
// Última tela e rolagem, salvas no aparelho para reabrir onde parou (ver telaAoAbrir).
const ULTIMA_TELA_CHAVE = 'ultimaTela';
const ULTIMA_ROLAGEM_CHAVE = 'ultimaRolagem';
const TELAS_LEMBRADAS = ['home', 'fiado', 'caixa-casa', 'contas-pagar', 'salario', 'estoque'];

// Tela pedida no endereço (o search, ex.: "?tela=contas"); sem rota conhecida, a Home.
function telaDoEndereco(search) {
  return TELAS_POR_ROTA[new URLSearchParams(search).get('tela')] ?? 'home';
}

// Rota da tela no endereço, ou null para a Home (e telas sem rota).
function rotaDaTela(tela) {
  return Object.keys(TELAS_POR_ROTA).find((rota) => TELAS_POR_ROTA[rota] === tela) ?? null;
}

// Abre a tela pelo clique (aba, card, menu, sininho), grava no endereço e volta ao topo.
function navegarPara(tela) {
  trocarTelaComTransicao(tela, () => {
    showView(tela);
    window.scrollTo(0, 0);
  });
  const rota = rotaDaTela(tela);
  const endereco = window.location.pathname + (rota ? `?tela=${rota}` : '');
  if (endereco !== window.location.pathname + window.location.search) history.pushState(null, '', endereco);
}

// Transição entre telas, como app nativo: abrir um módulo desliza da direita; voltar ao Início desliza
// para a direita. Usa a View Transitions do navegador; sem ela (ou com menos movimento), troca direto.
function trocarTelaComTransicao(tela, trocar) {
  const semAnimacao = !document.startViewTransition
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    || tela === telaAtual;
  if (semAnimacao) {
    trocar();
    return;
  }
  document.documentElement.dataset.direcao = direcaoDoDeslize ?? (tela === 'home' ? 'voltar' : 'avancar');
  document.startViewTransition(trocar).finished.finally(() => {
    delete document.documentElement.dataset.direcao;
  });
}

// Voltar/Avançar do navegador: mostra a tela do endereço, se mudou (logado e fora dos testes).
window.addEventListener('popstate', () => {
  const tela = telaDoEndereco(window.location.search);
  if (!gradeDesktopElemento.hidden && tela !== telaAtual) trocarTelaComTransicao(tela, () => showView(tela));
});

// Atalhos de teclado (desktop): 1–5 abrem Fiado, Caixa Casa, Contas, Salário e Estoque; 0 ou Esc voltam ao Início;
// N põe o cursor no Valor do formulário aberto. Não valem digitando num campo, com janela aberta ou deslogado.
const TELAS_POR_ATALHO = { 1: 'fiado', 2: 'caixa-casa', 3: 'contas-pagar', 4: 'salario', 5: 'estoque', 0: 'home' };

function atalhoIgnorado(evento) {
  const alvo = evento.target;
  return evento.ctrlKey || evento.metaKey || evento.altKey
    || gradeDesktopElemento.hidden
    || document.querySelector('dialog[open]')
    || alvo.isContentEditable
    || ['INPUT', 'TEXTAREA', 'SELECT'].includes(alvo.tagName);
}

// Dígitos e N esperam um instante: se outra tecla chegar logo (leitor de código de barras bipando),
// não era atalho e nada acontece. A espera cobre leitores cujo intervalo passa de 80 ms.
document.addEventListener('keydown', (evento) => {
  if (atalhoIgnorado(evento)) return;
  const tela = evento.key === 'Escape' ? 'home' : TELAS_POR_ATALHO[evento.key];
  const ehN = evento.key.toLowerCase() === 'n' && telaAtual !== 'home';
  if (!tela && !ehN) return;
  evento.preventDefault();
  const momento = performance.now();
  const executar = () => {
    if (tela) {
      if (tela !== telaAtual) navegarPara(tela);
      return;
    }
    const campo = [...document.querySelectorAll(`#view-${telaAtual} form input[inputmode="decimal"]`)]
      .find((elemento) => elemento.offsetParent !== null);
    campo?.focus();
  };
  if (evento.key === 'Escape') {
    executar();
    return;
  }
  setTimeout(() => {
    if (leitorUltimaTeclaMs <= momento) executar();
  }, LEITOR_PAUSA_MS + 60);
});

// Busca rápida (Ctrl+K ou lupa): procura nas listas dos módulos; escolher abre o módulo e pisca o item.
const MODULOS_DA_BUSCA = [['fiado', 'Fiado'], ['caixa-casa', 'Caixa Casa'], ['contas-pagar', 'Contas'], ['salario', 'Salário'], ['estoque', 'Vendas']];
const buscaElemento = document.getElementById('busca');
const buscaCampo = document.getElementById('busca-campo');
const buscaResultados = document.getElementById('busca-resultados');
let buscaItens = [];

function textoDeBusca(texto) {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function abrirBusca() {
  if (gradeDesktopElemento.hidden || buscaElemento.open) return;
  buscaItens = MODULOS_DA_BUSCA.flatMap(([tela, nome]) =>
    [...document.querySelectorAll(`#view-${tela} ul.lancamentos > li`)].map((item) => {
      const texto = item.textContent.replace(/\s+/g, ' ').trim();
      return { tela, nome, item, texto, chave: textoDeBusca(texto) };
    }).filter(({ texto }) => texto));
  buscaCampo.value = '';
  mostrarResultadosBusca();
  buscaElemento.showModal();
  buscaCampo.focus();
}

function mostrarResultadosBusca() {
  const termos = textoDeBusca(buscaCampo.value).split(' ').filter(Boolean);
  buscaResultados.replaceChildren();
  if (!termos.length) return;
  buscaItens.filter(({ chave }) => termos.every((termo) => chave.includes(termo))).slice(0, 30)
    .forEach((achado, posicao) => {
      const linha = document.createElement('li');
      const botao = document.createElement('button');
      botao.type = 'button';
      botao.className = 'busca-resultado';
      if (posicao === 0) botao.classList.add('busca-resultado-ativo');
      const modulo = document.createElement('span');
      modulo.className = `busca-modulo busca-modulo-${achado.tela}`;
      modulo.textContent = achado.nome;
      const texto = document.createElement('span');
      texto.className = 'busca-texto';
      texto.textContent = achado.texto;
      botao.append(modulo, texto);
      botao.addEventListener('click', () => irParaAchado(achado));
      linha.append(botao);
      buscaResultados.append(linha);
    });
  if (!buscaResultados.children.length) {
    const vazio = document.createElement('li');
    vazio.className = 'busca-vazio';
    vazio.textContent = 'Nada Encontrado';
    buscaResultados.append(vazio);
  }
}

function irParaAchado({ tela, item }) {
  buscaElemento.close();
  if (tela !== telaAtual) navegarPara(tela);
  setTimeout(() => {
    for (let pai = item.parentElement; pai; pai = pai.parentElement) {
      if (pai.tagName === 'DETAILS') pai.open = true;
    }
    mostrarItemAdiado(item);
    item.scrollIntoView({ block: 'center', behavior: 'smooth' });
    item.classList.remove('busca-achado');
    void item.offsetWidth;
    item.classList.add('busca-achado');
    setTimeout(() => item.classList.remove('busca-achado'), 2000);
  }, 350);
}

buscaCampo.addEventListener('input', mostrarResultadosBusca);
buscaCampo.addEventListener('keydown', (evento) => {
  const botoes = [...buscaResultados.querySelectorAll('.busca-resultado')];
  const atual = botoes.findIndex((botao) => botao.classList.contains('busca-resultado-ativo'));
  if (evento.key === 'Enter') {
    evento.preventDefault();
    botoes[Math.max(atual, 0)]?.click();
    return;
  }
  const passo = { ArrowDown: 1, ArrowUp: -1 }[evento.key];
  if (!passo || !botoes.length) return;
  evento.preventDefault();
  const proximo = (atual + passo + botoes.length) % botoes.length;
  botoes[atual]?.classList.remove('busca-resultado-ativo');
  botoes[proximo].classList.add('busca-resultado-ativo');
  botoes[proximo].scrollIntoView({ block: 'nearest' });
});
buscaElemento.addEventListener('click', (evento) => {
  if (evento.target === buscaElemento) buscaElemento.close();
});
document.querySelectorAll('.busca-botao').forEach((botao) => botao.addEventListener('click', abrirBusca));
document.addEventListener('keydown', (evento) => {
  if ((evento.ctrlKey || evento.metaKey) && evento.key.toLowerCase() === 'k') {
    evento.preventDefault();
    abrirBusca();
  }
});

// Calendário de Contas: este mês e os dois seguintes, numa faixa arrastável. Cada dia com conta ganha
// bolinhas (vermelha atrasada, roxa em aberto, verde paga); tocar ou passar o mouse lista as contas do dia.
const MESES_CALENDARIO = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
let contasCalendarioPorDia = new Map();

function situacaoCalendario(ocorrencia, hoje) {
  if (ocorrencia.paga) return 'paga';
  return ocorrencia.data < hoje ? 'atrasada' : 'aberta';
}

function nomeOcorrenciaCalendario(ocorrencia) {
  return ocorrencia.conta?.descricao ?? ocorrencia.titulo ?? 'Conta';
}

function renderizarCalendarioContas(ocorrencias, hoje) {
  const calendario = document.getElementById('contas-calendario');
  if (!calendario) return;
  contasCalendarioPorDia = new Map();
  ocorrencias.forEach((ocorrencia) => {
    const lista = contasCalendarioPorDia.get(ocorrencia.data) ?? [];
    lista.push({ nome: nomeOcorrenciaCalendario(ocorrencia), valor: valorExibidoOcorrencia(ocorrencia), situacao: situacaoCalendario(ocorrencia, hoje) });
    contasCalendarioPorDia.set(ocorrencia.data, lista);
  });
  const [anoHoje, mesHoje] = hoje.split('-').map(Number);
  let html = '';
  for (let passo = 0; passo < 3; passo += 1) {
    const ano = anoHoje + Math.floor((mesHoje - 1 + passo) / 12);
    const mes = ((mesHoje - 1 + passo) % 12) + 1;
    const diasNoMes = new Date(ano, mes, 0).getDate();
    const primeiroDiaSemana = new Date(ano, mes - 1, 1).getDay();
    let dias = '<span class="contas-calendario-vazio"></span>'.repeat(primeiroDiaSemana);
    for (let dia = 1; dia <= diasNoMes; dia += 1) {
      const data = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
      const contas = contasCalendarioPorDia.get(data) ?? [];
      const bolinhas = contas.slice(0, 3).map((conta) => `<i class="contas-calendario-bolinha bolinha-${conta.situacao}"></i>`).join('');
      const classes = ['contas-calendario-dia-botao'];
      if (data === hoje) classes.push('contas-calendario-hoje');
      if (contas.length) classes.push('contas-calendario-com-conta');
      dias += `<button type="button" class="${classes.join(' ')}" data-data="${data}"><span>${dia}</span><span class="contas-calendario-bolinhas">${bolinhas}</span></button>`;
    }
    html += `<div class="contas-calendario-mes"><strong class="contas-calendario-titulo">${MESES_CALENDARIO[mes - 1]} ${ano}</strong>
      <div class="contas-calendario-grade">${['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((letra) => `<span class="contas-calendario-semana">${letra}</span>`).join('')}${dias}</div></div>`;
  }
  calendario.innerHTML = html;
  const selecionado = document.querySelector('.contas-calendario-selecionado')?.dataset.data;
  mostrarDiaCalendarioContas(selecionado ?? hoje);
  atualizarHojeInicio();
}

function mostrarDiaCalendarioContas(data) {
  const detalhe = document.getElementById('contas-calendario-dia');
  document.querySelectorAll('.contas-calendario-selecionado').forEach((dia) => dia.classList.remove('contas-calendario-selecionado'));
  document.querySelector(`.contas-calendario-dia-botao[data-data="${data}"]`)?.classList.add('contas-calendario-selecionado');
  const [ano, mes, dia] = data.split('-');
  const contas = contasCalendarioPorDia.get(data) ?? [];
  detalhe.replaceChildren();
  const titulo = document.createElement('strong');
  titulo.textContent = `${dia}/${mes}/${ano}`;
  detalhe.append(titulo);
  if (!contas.length) {
    detalhe.append(' · Sem Contas');
    return;
  }
  contas.forEach((conta) => {
    const linha = document.createElement('span');
    linha.className = `contas-calendario-linha linha-${conta.situacao}`;
    linha.textContent = `${conta.nome} ${formatMoney(conta.valor)}`;
    detalhe.append(linha);
  });
}

{
  const calendario = document.getElementById('contas-calendario');
  const escolher = (evento) => {
    const dia = evento.target.closest('.contas-calendario-dia-botao');
    if (dia) mostrarDiaCalendarioContas(dia.dataset.data);
  };
  calendario?.addEventListener('click', escolher);
  calendario?.addEventListener('mouseover', (evento) => {
    if (window.matchMedia('(hover: hover)').matches) escolher(evento);
  });
}

// Hoje no Início: chips com as contas de hoje e de amanhã (cor da situação) e o pago à Isabella hoje.
// Usa os dados que o calendário de Contas e o Salário já têm; sem nada para hoje ou amanhã, some.
function itensHojeInicio(porDia, pagoHoje, hoje) {
  const [ano, mes, dia] = hoje.split('-').map(Number);
  const depois = new Date(ano, mes - 1, dia + 1);
  const amanha = `${depois.getFullYear()}-${String(depois.getMonth() + 1).padStart(2, '0')}-${String(depois.getDate()).padStart(2, '0')}`;
  const itens = [];
  if (pagoHoje > 0) itens.push({ quando: 'Hoje', texto: 'Pago À Isabella', valor: pagoHoje, situacao: 'paga' });
  [[hoje, 'Hoje'], [amanha, 'Amanhã']].forEach(([data, quando]) => {
    (porDia.get(data) ?? []).forEach((conta) => itens.push({ quando, texto: conta.nome, valor: conta.valor, situacao: conta.situacao }));
  });
  return itens;
}

function atualizarHojeInicio() {
  const itens = itensHojeInicio(contasCalendarioPorDia, salarioPagoHoje, hojeISO());
  document.querySelectorAll('.inicio-hoje').forEach((faixa) => {
    faixa.hidden = itens.length === 0;
    faixa.replaceChildren(...itens.map(({ quando, texto, valor, situacao }) => {
      const item = document.createElement('span');
      item.className = `inicio-hoje-item linha-${situacao}`;
      item.innerHTML = '<span class="inicio-hoje-quando"></span><span class="inicio-hoje-texto"></span><strong class="inicio-hoje-valor"></strong>';
      item.querySelector('.inicio-hoje-quando').textContent = quando;
      item.querySelector('.inicio-hoje-texto').textContent = texto;
      item.querySelector('.inicio-hoje-valor').textContent = formatMoney(valor);
      return item;
    }));
  });
}

// Exportar Mês (CSV): baixa as linhas do mês atual de Salário ou Contas (separador ";" e vírgula decimal,
// que o Excel em português abre direto).
let salarioLancamentosTodos = [];

function csvDoMes(linhas) {
  const aspas = (texto) => `"${String(texto).replace(/"/g, '""')}"`;
  return '﻿' + linhas.map((linha) => linha.map(aspas).join(';')).join('\r\n');
}

function linhasSalarioDoMes(lancamentos, hoje) {
  const mes = hoje.slice(0, 7);
  return [['Data', 'Tipo', 'Descrição', 'Valor']].concat(
    [...lancamentos]
      .filter((lancamento) => lancamento.data.startsWith(mes))
      .sort((a, b) => a.data.localeCompare(b.data))
      .map((lancamento) => [formatDataBR(lancamento.data), lancamento.tipo, lancamento.descricao ?? '', String(lancamento.valor).replace('.', ',')]));
}

function linhasContasDoMes(porDia, hoje) {
  const mes = hoje.slice(0, 7);
  const linhas = [['Data', 'Conta', 'Situação', 'Valor']];
  [...porDia.keys()].filter((data) => data.startsWith(mes)).sort().forEach((data) => {
    porDia.get(data).forEach((conta) => linhas.push([formatDataBR(data), conta.nome, conta.situacao, String(conta.valor).replace('.', ',')]));
  });
  return linhas;
}

function baixarCsv(nome, linhas) {
  const url = URL.createObjectURL(new Blob([csvDoMes(linhas)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = nome;
  link.click();
  URL.revokeObjectURL(url);
}

document.querySelectorAll('.exportar-mes').forEach((botao) => botao.addEventListener('click', () => {
  const hoje = hojeISO();
  const linhas = botao.dataset.exportar === 'salario' ? linhasSalarioDoMes(salarioLancamentosTodos, hoje) : linhasContasDoMes(contasCalendarioPorDia, hoje);
  baixarCsv(`${botao.dataset.exportar}-${hoje.slice(0, 7)}.csv`, linhas);
  mostrarAviso('Exportado');
}));

// Deslizar entre telas (como app de cartas): no celular, arrastar o dedo para o lado; no computador, deslizar
// dois dedos no touchpad (ou as setas ← →). Ordem: Início, Fiado, Caixa Casa, Contas, Salário, Estoque.
// Não vale começando num campo, numa faixa que rola para o lado ou num item que desliza para apagar.
const ORDEM_TELAS = ['home', 'fiado', 'caixa-casa', 'contas-pagar', 'salario', 'estoque'];
let direcaoDoDeslize = null;

function telaVizinha(atual, passo) {
  const indice = ORDEM_TELAS.indexOf(atual);
  if (indice === -1) return null;
  return ORDEM_TELAS[indice + passo] ?? null;
}

function deslizarParaTela(passo) {
  const tela = telaVizinha(telaAtual, passo);
  if (!tela || gradeDesktopElemento.hidden || document.querySelector('dialog[open]')) return;
  direcaoDoDeslize = passo > 0 ? 'avancar' : 'voltar';
  navegarPara(tela);
  direcaoDoDeslize = null;
}

function deslizeIgnorado(alvo) {
  if (!(alvo instanceof Element)) return true;
  if (alvo.closest('input, textarea, select, [contenteditable], dialog')) return true;
  if (document.documentElement.classList.contains('folha-aberta-na-tela')) return true;
  // Tela com zoom de pinça (trackpad ou dedo): arrastar para o lado é para olhar o detalhe, não trocar de módulo.
  if (window.visualViewport && window.visualViewport.scale > 1.01) return true;
  if (alvo.closest('li')?.querySelector(SELETOR_APAGAR_LANCAMENTO)) return true;
  for (let elemento = alvo; elemento && elemento !== document.body; elemento = elemento.parentElement) {
    const overflow = getComputedStyle(elemento).overflowX;
    if ((overflow === 'auto' || overflow === 'scroll') && elemento.scrollWidth > elemento.clientWidth + 2) return true;
  }
  return false;
}

{
  let inicio = null;
  document.addEventListener('touchstart', (evento) => {
    inicio = evento.touches.length === 1 && !deslizeIgnorado(evento.target)
      ? { x: evento.touches[0].clientX, y: evento.touches[0].clientY, t: Date.now() }
      : null;
  }, { passive: true });
  document.addEventListener('touchend', (evento) => {
    if (!inicio) return;
    const toque = evento.changedTouches[0];
    const dx = toque.clientX - inicio.x;
    const dy = toque.clientY - inicio.y;
    const rapido = Date.now() - inicio.t < 700;
    inicio = null;
    if (rapido && Math.abs(dx) > 80 && Math.abs(dx) > Math.abs(dy) * 2) deslizarParaTela(dx < 0 ? 1 : -1);
  }, { passive: true });

  let acumulado = 0;
  let travadoAte = 0;
  document.addEventListener('wheel', (evento) => {
    if (Math.abs(evento.deltaX) <= Math.abs(evento.deltaY) || deslizeIgnorado(evento.target)) {
      acumulado = 0;
      return;
    }
    if (Date.now() < travadoAte) return;
    acumulado += evento.deltaX;
    if (Math.abs(acumulado) < 120) return;
    deslizarParaTela(acumulado > 0 ? 1 : -1);
    acumulado = 0;
    travadoAte = Date.now() + 900;
  }, { passive: true });

  document.addEventListener('keydown', (evento) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(evento.key) || atalhoIgnorado(evento)) return;
    evento.preventDefault();
    deslizarParaTela(evento.key === 'ArrowRight' ? 1 : -1);
  });
}

// Celular: o título do módulo começa grande e encolhe para a barra fina quando a tela rola (como no iPhone).
window.addEventListener('scroll', () => {
  document.documentElement.classList.toggle('tela-rolou', window.scrollY > 24);
}, { passive: true });

// Celular: o formulário do módulo vira uma folha que sobe de baixo (botão + no canto). Fecha tocando
// fora, puxando para baixo, depois de salvar ou trocando de tela.
const SELETOR_FOLHA = '.painel > form.bloco, .painel > .abas-paineis, .painel > .salario-formularios';

function fecharFolhas() {
  document.querySelectorAll('.painel.folha-aberta').forEach((painel) => painel.classList.remove('folha-aberta'));
  document.querySelectorAll('.folha-cheia').forEach((folha) => folha.classList.remove('folha-cheia'));
  document.documentElement.classList.remove('folha-aberta-na-tela');
}

function abrirFolha(painel) {
  painel.classList.add('folha-aberta');
  // Carrinho das Vendas já abre na tela cheia (mais espaço para os itens e o pagamento).
  if (painel.id === 'view-estoque') painel.querySelector('form.estoque-carrinho')?.classList.add('folha-cheia');
  document.documentElement.classList.add('folha-aberta-na-tela');
}

document.querySelectorAll('.novo-lancamento-botao').forEach((botao) => {
  botao.addEventListener('click', () => abrirFolha(botao.closest('.painel')));
});
document.querySelectorAll('.painel').forEach((painel) => {
  // O fundo escurecido é do próprio painel: o toque nele (fora da folha) fecha.
  painel.addEventListener('click', (evento) => {
    if (painel.classList.contains('folha-aberta') && evento.target === painel) fecharFolhas();
  });
});
document.querySelectorAll(SELETOR_FOLHA).forEach((folha) => {
  let inicio = null;
  folha.addEventListener('touchstart', (evento) => {
    inicio = folha.scrollTop <= 0 && evento.touches.length === 1 ? evento.touches[0].clientY : null;
  }, { passive: true });
  folha.addEventListener('touchmove', (evento) => {
    if (inicio === null) return;
    const descida = Math.max(evento.touches[0].clientY - inicio, 0);
    folha.style.transform = descida ? `translateY(${descida}px)` : '';
  }, { passive: true });
  // Duas alturas, como nos mapas: puxar para cima abre a tela cheia; puxar para baixo volta
  // à metade e, da metade, fecha.
  folha.addEventListener('touchend', (evento) => {
    if (inicio === null) return;
    const descida = evento.changedTouches[0].clientY - inicio;
    inicio = null;
    folha.style.transform = '';
    if (descida < -50) folha.classList.add('folha-cheia');
    else if (descida > 90 && folha.classList.contains('folha-cheia')) folha.classList.remove('folha-cheia');
    else if (descida > 90) fecharFolhas();
  }, { passive: true });
});

// Telas vazias: um ícone e uma frase curta e bem-humorada do contexto. A frase muda
// de um dia para o outro, mas fica a mesma o dia todo (não pisca a cada Atualizar).
const FRASES_VAZIAS = {
  fiado: ['Caderninho Limpinho', 'Ninguém Pendurado Por Aqui', 'Fiado Zerado, Paz Na Terra', 'Todo Mundo Em Dia, Que Milagre', 'Nem Um Real Na Conta'],
  'fiado-pessoa': ['Nada Anotado Ainda', 'Ficha Em Branco', 'Cliente Exemplar Até Agora', 'Sem Rabisco No Caderno'],
  caixa: ['Cofrinho Esperando O Primeiro Real', 'Silêncio No Caixa', 'O Aluguel Agradece Qualquer Ajuda', 'Bora Começar A Juntar', 'Caixa Em Modo Zen'],
  contas: ['Nenhum Boleto, Que Sonho', 'Boletos Tirando Folga', 'Nada Para Pagar Por Aqui', 'Contas De Férias', 'Calendário Livre De Boletos'],
  semanas: ['Nenhuma Semana Fechada Ainda', 'O Passado Está Limpo', 'Histórico Em Branco'],
  salario: ['Tudo Calmo No Salário', 'Nada Lançado Ainda', 'Aguardando A Primeira Venda', 'Ninguém Mexeu Aqui Hoje'],
  estoque: ['Prateleira Vazia', 'Nenhum Produto Por Aqui', 'Catálogo Em Branco'],
  vendas: ['Nenhuma Venda No Período', 'Balcão Em Silêncio', 'Caixa Esperando O Primeiro Cliente'],
  pendencias: ['Nada Pendente, Vai Tomar Um Café', 'Zero Pendências, Pode Respirar', 'Sino Quietinho Hoje', 'Nenhum Pepino À Vista', 'Tudo Em Ordem Por Aqui'],
};

function fraseVazia(contexto, data = new Date()) {
  const frases = FRASES_VAZIAS[contexto] ?? FRASES_VAZIAS.pendencias;
  const dia = Math.floor(Date.UTC(data.getFullYear(), data.getMonth(), data.getDate()) / 86400000);
  const deslocamento = [...contexto].reduce((soma, letra) => soma + letra.charCodeAt(0), 0);
  return frases[(dia + deslocamento) % frases.length];
}

function estadoVazio(contexto) {
  return `<li class="estado-vazio estado-vazio-alegre"><svg class="estado-vazio-icone" viewBox="0 0 24 24" width="40" height="40" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M8.5 14.5c.9 1.2 2.1 1.8 3.5 1.8s2.6-.6 3.5-1.8"></path><path d="M9 9.5h.01M15 9.5h.01"></path></svg><span>${fraseVazia(contexto)}</span></li>`;
}

// Filtros rápidos (Hoje, 7 Dias, Mês, Tudo) no topo das listas de lançamentos do Caixa Casa e do
// Salário. A data vem do próprio item (DD/MM/AAAA). Com filtro, a lista mostra todos os que batem.
const LISTAS_COM_FILTRO = ['caixa-casa-lista-lancamentos', 'salario-lista-lancamentos'];
const FILTROS_PERIODO = [['hoje', 'Hoje'], ['semana', '7 Dias'], ['mes', 'Mês'], ['tudo', 'Tudo']];

function dataDoItem(item) {
  const casamento = /(\d{2})\/(\d{2})\/(\d{4})/.exec(item.querySelector('.lancamento-data')?.textContent || '');
  return casamento ? `${casamento[3]}-${casamento[2]}-${casamento[1]}` : null;
}

function itemNoPeriodo(data, filtro, hoje) {
  if (filtro === 'tudo') return true;
  if (!data) return false;
  if (filtro === 'hoje') return data === hoje;
  if (filtro === 'mes') return data.slice(0, 7) === hoje.slice(0, 7);
  const limite = new Date(`${hoje}T12:00:00Z`);
  limite.setUTCDate(limite.getUTCDate() - 6);
  return data >= limite.toISOString().slice(0, 10) && data <= hoje;
}

function aplicarFiltroPeriodo(lista) {
  const filtro = lista.dataset.filtro || 'tudo';
  const hoje = hojeISO();
  [...lista.children].forEach((item) => {
    item.classList.toggle('item-filtrado', !item.classList.contains('estado-vazio') && !itemNoPeriodo(dataDoItem(item), filtro, hoje));
  });
}

LISTAS_COM_FILTRO.forEach((id) => {
  const lista = document.getElementById(id);
  if (!lista) return;
  const barra = document.createElement('div');
  barra.className = 'filtro-periodo';
  barra.setAttribute('role', 'group');
  barra.setAttribute('aria-label', 'Período');
  barra.innerHTML = FILTROS_PERIODO.map(([valor, rotulo]) => `<button type="button" data-filtro="${valor}" aria-pressed="${valor === 'tudo'}">${rotulo}</button>`).join('');
  lista.before(barra);
  barra.addEventListener('click', (evento) => {
    const botao = evento.target.closest('button[data-filtro]');
    if (!botao) return;
    lista.dataset.filtro = botao.dataset.filtro;
    barra.querySelectorAll('button').forEach((cada) => cada.setAttribute('aria-pressed', String(cada === botao)));
    aplicarFiltroPeriodo(lista);
    limitarItensVisiveis(lista, Number(lista.dataset.visiveis || ITENS_POR_VEZ));
  });
  new MutationObserver(() => aplicarFiltroPeriodo(lista)).observe(lista, { childList: true });
});

// Listas longas carregam aos poucos: mostram 30 itens e, quando o último aparece na tela
// ao rolar, mostram mais 30. Os itens escondidos continuam na página (a busca os acha).
const ITENS_POR_VEZ = 30;
const LISTAS_AOS_POUCOS = ['caixa-casa-lista-lancamentos', 'salario-lista-lancamentos', 'contas-pagar-lista-semanas-fechadas', 'estoque-lista-produtos'];
const observadorFimDaLista = 'IntersectionObserver' in window
  ? new IntersectionObserver((entradas) => {
    entradas.forEach((entrada) => {
      if (!entrada.isIntersecting) return;
      observadorFimDaLista.unobserve(entrada.target);
      mostrarMaisItens(entrada.target.parentElement);
    });
  }, { rootMargin: '300px 0px' })
  : null;

// Mostra até `limite` itens da lista (os demais ficam com a classe item-adiado) e vigia o último visível.
function limitarItensVisiveis(lista, limite) {
  const itens = [...lista.children];
  lista.dataset.visiveis = String(limite);
  // Com filtro de período ativo, mostra todos os que batem (sem carregar aos poucos).
  const filtrando = lista.dataset.filtro && lista.dataset.filtro !== 'tudo';
  itens.forEach((item, indice) => item.classList.toggle('item-adiado', !filtrando && indice >= limite));
  if (observadorFimDaLista && itens.length > limite) observadorFimDaLista.observe(itens[limite - 1]);
}

function mostrarMaisItens(lista) {
  if (!lista) return;
  limitarItensVisiveis(lista, Number(lista.dataset.visiveis || ITENS_POR_VEZ) + ITENS_POR_VEZ);
}

// Achado da busca escondido: mostra a lista até ele.
function mostrarItemAdiado(item) {
  if (!item.classList.contains('item-adiado')) return;
  const lista = item.parentElement;
  limitarItensVisiveis(lista, [...lista.children].indexOf(item) + ITENS_POR_VEZ);
}

LISTAS_AOS_POUCOS.forEach((id) => {
  const lista = document.getElementById(id);
  if (!lista) return;
  // Lista redesenhada (Atualizar, novo lançamento): mantém quantos já estavam à vista.
  new MutationObserver(() => limitarItensVisiveis(lista, Number(lista.dataset.visiveis || ITENS_POR_VEZ)))
    .observe(lista, { childList: true });
});

// Ao reabrir o app sem tela no endereço, volta à última tela usada e, quando os dados carregam,
// à mesma posição de rolagem (se a pessoa ainda não rolou). Fica salvo no aparelho.
function telaAoAbrir(search) {
  if (new URLSearchParams(search).has('tela') || modoTestes) return telaDoEndereco(search);
  const salva = localStorage.getItem(ULTIMA_TELA_CHAVE);
  return TELAS_LEMBRADAS.includes(salva) ? salva : 'home';
}
function voltarRolagemSalva(tela) {
  let salva = null;
  try { salva = JSON.parse(localStorage.getItem(ULTIMA_ROLAGEM_CHAVE)); } catch { salva = null; }
  if (!salva || salva.tela !== tela || !(salva.y > 0)) return;
  [900, 2200].forEach((espera) => setTimeout(() => {
    if (telaAtual === tela && window.scrollY < 8) window.scrollTo(0, salva.y);
  }, espera));
}
let rolagemTimer = null;
window.addEventListener('scroll', () => {
  clearTimeout(rolagemTimer);
  rolagemTimer = setTimeout(() => {
    if (TELAS_LEMBRADAS.includes(telaAtual)) localStorage.setItem(ULTIMA_ROLAGEM_CHAVE, JSON.stringify({ tela: telaAtual, y: Math.round(window.scrollY) }));
  }, 300);
}, { passive: true });

function abrirTelaInicialAposLogin() {
  const cookie = tirarCookieInfinitepayDoEndereco();
  const tela = telaAoAbrir(window.location.search);
  showView(tela);
  voltarRolagemSalva(tela);
  if (cookie) salvarCookieInfinitepay(cookie);
  else verificarSessaoDoBackend();
}

// Salva o cookie da extensão com a tela travada (blur e "Atualizando Sessão") até a resposta.
// A sessão é só do backend .NET (a Edge Function não guarda mais cookie nem cURL, 14/12/2026).
async function salvarCookieInfinitepay(cookie) {
  const carregandoElemento = document.getElementById('infinitepay-carregando');
  carregandoElemento.showModal();
  let estado;
  try {
    estado = await entregarCookieAoBackend(cookie);
  } finally {
    carregandoElemento.close();
  }
  if (estado === 'ok') {
    infinitepayJanelaElemento.close();
    // Com a sessão nova, o saldo, as vendas e os Pix vêm agora (com a nova tentativa, se faltar).
    infinitepayUltimaConsultaMs = Date.now();
    consultarInfinitepayComNovaTentativa(['saldo', 'vendas']);
    return;
  }
  exibirErrosInfinitepay([INFINITEPAY_MENSAGENS[estado] || INFINITEPAY_MENSAGENS.erro]);
  if (!infinitepayJanelaElemento.open) infinitepayJanelaElemento.showModal();
}

// ===== Sessão própria do backend .NET (repo vcl02/ammi-backend) =====
// O backend tem a sessão dele na InfinitePay (decisão do Victor, 13/12): o app entrega o cookie que a
// extensão lê e o backend guarda criptografado. Nada aqui trava a tela nem mostra erro: falha só vai
// para o console.
const BACKEND_URL = 'https://ammi-backend-production.up.railway.app';
const BACKEND_ESTADOS_PEDIR_COOKIE = new Set(['sem_sessao', 'sessao_expirada']);
let backendSessaoVerificada = false;

async function chamarBackend(caminho, opcoes = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return null;
  const resposta = await fetch(`${BACKEND_URL}${caminho}`, {
    ...opcoes,
    headers: { authorization: `Bearer ${session.access_token}`, 'content-type': 'application/json', ...(opcoes.headers ?? {}) },
  });
  if (!resposta.ok) throw new Error(`backend ${caminho}: ${resposta.status}`);
  return resposta.json();
}

// Devolve o estado da sessão do backend depois do cookie ('ok' = JWT novo em mãos) ou 'erro'.
async function entregarCookieAoBackend(cookie) {
  try {
    const resposta = await chamarBackend('/infinitepay/sessao', { method: 'POST', body: JSON.stringify({ cookie }) });
    console.info('Sessão do backend:', resposta?.estado);
    return resposta?.estado ?? 'erro';
  } catch (erro) {
    console.warn('Sessão do backend não entregue', erro);
    return 'erro';
  }
}

// Uma vez por carregamento: se o backend estiver sem sessão (ou com ela vencida), pede o cookie à
// extensão e entrega só a ele. Nunca durante a pausa do 429.
async function verificarSessaoDoBackend() {
  if (backendSessaoVerificada || Date.now() < infinitepayPausaAteMs) return;
  backendSessaoVerificada = true;
  try {
    const estado = await chamarBackend('/infinitepay/sessao');
    if (!BACKEND_ESTADOS_PEDIR_COOKIE.has(estado?.estado)) return;
    const cookie = await pedirCookieAExtensaoInfinitepay();
    if (cookie) await entregarCookieAoBackend(cookie);
  } catch (erro) {
    console.warn('Sessão do backend não verificada', erro);
  }
}

// O Esc não fecha a tela de carregamento.
document.getElementById('infinitepay-carregando').addEventListener('cancel', (evento) => evento.preventDefault());

// Tira o cookie da extensão do endereço (e do histórico) e segura a consulta automática até o salvar.
function tirarCookieInfinitepayDoEndereco() {
  const cookie = cookieInfinitepayDoEndereco(window.location.hash);
  if (!cookie) return null;
  history.replaceState(null, '', window.location.pathname + window.location.search);
  infinitepayUltimaConsultaMs = Date.now();
  return cookie;
}

// Com o app já aberto, a extensão só troca o endereço da aba: salva o cookie novo se estiver logado.
window.addEventListener('hashchange', async () => {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return;
  const cookie = tirarCookieInfinitepayDoEndereco();
  if (cookie) salvarCookieInfinitepay(cookie);
});

// Cookie da sessão InfinitePay que a extensão do Chrome manda no endereço (#infinitepay-cookie=…).
function cookieInfinitepayDoEndereco(hash) {
  return new URLSearchParams(hash.replace(/^#/, '')).get('infinitepay-cookie')?.trim() || null;
}

// A InfinitePay é consultada ao abrir o app, ao trocar de tela e ao voltar para a aba, mas no máximo
// uma vez a cada 5 minutos, para não ser bloqueado por excesso de chamadas. O botão de atualizar
// sempre consulta.
const INFINITEPAY_INTERVALO_MINIMO_MS = 5 * 60 * 1000;
let infinitepayUltimaConsultaMs = null;

// Diz se já passou o intervalo mínimo desde a última consulta (ou se nunca consultou).
function infinitepayPodeConsultar(ultimaConsultaMs, agoraMs) {
  return ultimaConsultaMs === null || agoraMs - ultimaConsultaMs >= INFINITEPAY_INTERVALO_MINIMO_MS;
}

// Se o Saldo, o A receber ou as vendas não trouxerem dados por falha de rede ou do servidor
// (estado "erro" sem 4xx), a consulta é repetida uma vez, 3 s depois, só para o que faltou.
// Sessão expirada (401/403), bloqueio, limite (429) e sem sessão nunca são repetidos.
const INFINITEPAY_ESPERA_NOVA_TENTATIVA_MS = 3000;

// Estados em que insistir não adianta e só arrisca o bloqueio: para tudo até a próxima consulta.
const INFINITEPAY_ESTADOS_PARAR = new Set(['sem_sessao', 'sessao_expirada', 'bloqueado_cloudflare', 'limite']);
function infinitepayDeveParar(estado) {
  return INFINITEPAY_ESTADOS_PARAR.has(estado);
}

// Diz se uma falha merece a nova tentativa: só "erro" de rede ou 5xx.
function infinitepayFalhaRepetivel(falha) {
  return falha?.estado === 'erro' && !(falha.status >= 400 && falha.status < 500);
}

// Partes ('saldo', 'vendas') que não trouxeram dados e merecem a nova tentativa.
function partesInfinitepaySemDados(saldo, sincronizacao) {
  const partes = [];
  const saldoRepete = infinitepayFalhaRepetivel(saldo) || (saldo?.estado === 'ok' && infinitepayFalhaRepetivel(saldo.a_receber));
  if (saldoRepete) partes.push('saldo');
  if (sincronizacao && !sincronizacao.ok && infinitepayFalhaRepetivel(sincronizacao)) partes.push('vendas');
  return partes;
}

// Id fixo da extensão do Chrome (extensao-chrome/, campo "key" do manifest).
const INFINITEPAY_EXTENSAO_ID = 'lncbjkokpogaadlkecmlmoclbdmjjlnj';
let infinitepayRenovacaoAutomaticaTentada = false;
// Último estado do Saldo e hora do último pedido à extensão, para o botão de atualizar.
let infinitepayUltimoEstadoSaldo = null;
let infinitepayUltimaRenovacaoMs = null;
const INFINITEPAY_INTERVALO_RENOVACAO_MS = 30 * 1000;

// O botão de atualizar só pede o cookie à extensão com a sessão caída, fora da pausa do 429
// e com 30 s desde o último pedido, para não insistir no read-token.
function infinitepayPodeRenovarPelaExtensao(estado, ultimaRenovacaoMs, agoraMs, pausaAteMs) {
  if (estado !== 'sessao_expirada' || agoraMs < pausaAteMs) return false;
  return ultimaRenovacaoMs === null || agoraMs - ultimaRenovacaoMs >= INFINITEPAY_INTERVALO_RENOVACAO_MS;
}

// Pede à extensão o cookie da sessão InfinitePay; null se ela não estiver instalada ou não houver sessão.
async function pedirCookieAExtensaoInfinitepay() {
  if (!window.chrome?.runtime?.sendMessage) return null;
  infinitepayUltimaRenovacaoMs = Date.now();
  try {
    const resposta = await chrome.runtime.sendMessage(INFINITEPAY_EXTENSAO_ID, { tipo: 'cookie-infinitepay' });
    return resposta?.cookie || null;
  } catch {
    return null;
  }
}

// Consulta as partes pedidas uma depois da outra (nunca em rajada) e repete uma vez, 3 s depois,
// as que falharam por rede ou servidor. Se o saldo já mostrou a sessão caída, as vendas nem são pedidas.
// manual (botão Atualizar): a fatura do cartão é relida se tiver mais de 10 min (automático: 1 hora).
async function consultarInfinitepayComNovaTentativa(partes = ['saldo', 'vendas'], { manual = false } = {}) {
  const consultar = async (lista) => {
    const saldo = lista.includes('saldo') ? await carregarSaldoInfinitepay(manual) : null;
    const parouNoSaldo = infinitepayDeveParar(saldo?.estado) ? saldo : null;
    const sincronizacao = lista.includes('vendas') ? await sincronizarSalarioComInfinitepay(parouNoSaldo) : null;
    return [saldo, sincronizacao];
  };
  const [saldo, sincronizacao] = await consultar(partes);
  // Sessão caída: pede o cookie à extensão do Chrome, uma vez por carregamento da página.
  if (saldo?.estado === 'sessao_expirada' && !infinitepayRenovacaoAutomaticaTentada) {
    infinitepayRenovacaoAutomaticaTentada = true;
    const cookie = await pedirCookieAExtensaoInfinitepay();
    if (cookie) {
      await salvarCookieInfinitepay(cookie);
      return;
    }
  }
  await sincronizarClientesFiadoSePrecisar(saldo);
  const faltando = partesInfinitepaySemDados(saldo, sincronizacao);
  if (!faltando.length) return;
  await new Promise((resolver) => setTimeout(resolver, INFINITEPAY_ESPERA_NOVA_TENTATIVA_MS));
  await consultar(faltando);
}

// Dia em que os clientes da InfinitePay já foram copiados nesta aba (o servidor também só copia 1x/dia).
let fiadoClientesSincronizadosEm = null;

// No primeiro acesso do dia, pede ao backend a cópia dos clientes da InfinitePay para o Fiado.
// Não chama se o saldo já mostrou sessão caída, bloqueio ou limite.
// Clientes da InfinitePay: o backend .NET copia 1x por dia (resposta { estado, sincronizados?, ja_sincronizado? }).
async function sincronizarClientesInfinitepay() {
  try {
    marcarConsultaInfinitepay(1);
    const resposta = await chamarBackend('/infinitepay/clientes/sincronizar', { method: 'POST', body: '{}' })
      .finally(() => marcarConsultaInfinitepay(-1));
    registrarLimiteInfinitepay(resposta);
    return resposta;
  } catch (erro) {
    console.warn('Backend não copiou os clientes', erro);
    return { estado: 'erro' };
  }
}

// Líquido de um dia (sales-index): pelo backend .NET, mesma resposta que a ação 'vendas' da Edge tinha.
async function lerVendasDoDiaInfinitepay(data) {
  try {
    marcarConsultaInfinitepay(1);
    const resposta = await chamarBackend('/infinitepay/vendas/dia', { method: 'POST', body: JSON.stringify({ data }) })
      .finally(() => marcarConsultaInfinitepay(-1));
    registrarLimiteInfinitepay(resposta);
    return resposta;
  } catch (erro) {
    console.warn('Backend não leu as vendas do dia', erro);
    return { estado: 'erro' };
  }
}

async function sincronizarClientesFiadoSePrecisar(saldo) {
  if (fiadoClientesSincronizadosEm === hojeISO() || infinitepayDeveParar(saldo?.estado)) return;
  const resposta = await sincronizarClientesInfinitepay();
  if (resposta?.estado !== 'ok') return;
  fiadoClientesSincronizadosEm = hojeISO();
  if (resposta.sincronizados > 0) carregarFiado();
}

// Pausa das consultas automáticas depois de um 429 (limite): 10 min, dobrando a cada novo 429
// até 1 hora; volta ao normal na primeira resposta boa. O botão de atualizar continua consultando.
const INFINITEPAY_PAUSA_INICIAL_MS = 10 * 60 * 1000;
const INFINITEPAY_PAUSA_MAXIMA_MS = 60 * 60 * 1000;
let infinitepayPausaAteMs = 0;
let infinitepayProximaPausaMs = INFINITEPAY_PAUSA_INICIAL_MS;

// Diz se alguma parte da resposta veio com 429.
function respostaComLimiteInfinitepay(resposta) {
  return [resposta?.estado, resposta?.a_receber?.estado, resposta?.cartao?.estado, resposta?.cartao?.motivo].includes('limite');
}

// Próxima pausa depois de um 429: o dobro da anterior, até o máximo.
function proximaPausaInfinitepay(pausaMs) {
  return Math.min(pausaMs * 2, INFINITEPAY_PAUSA_MAXIMA_MS);
}

// Registra o resultado de uma chamada: 429 pausa as automáticas; resposta boa zera a pausa.
function registrarLimiteInfinitepay(resposta, agoraMs = Date.now()) {
  if (respostaComLimiteInfinitepay(resposta)) {
    infinitepayPausaAteMs = agoraMs + infinitepayProximaPausaMs;
    infinitepayProximaPausaMs = proximaPausaInfinitepay(infinitepayProximaPausaMs);
  } else if (resposta?.estado === 'ok') {
    infinitepayPausaAteMs = 0;
    infinitepayProximaPausaMs = INFINITEPAY_PAUSA_INICIAL_MS;
  }
}

// Consulta saldo e sincroniza o Salário, se a última consulta já tiver mais de 5 minutos
// e não houver pausa por 429.
function consultarInfinitepaySePrecisar() {
  if (Date.now() < infinitepayPausaAteMs) return;
  if (!infinitepayPodeConsultar(infinitepayUltimaConsultaMs, Date.now())) return;
  infinitepayUltimaConsultaMs = Date.now();
  consultarInfinitepayComNovaTentativa();
}

function showView(name) {
  telaAtual = name;
  if (TELAS_LEMBRADAS.includes(name) && !modoTestes) localStorage.setItem(ULTIMA_TELA_CHAVE, name);
  fecharFolhas();
  Object.entries(views).forEach(([key, el]) => {
    el.hidden = key !== name;
  });

  const logado = name !== 'login' && name !== 'testes';
  gradeDesktopElemento.hidden = !logado;
  // No desktop, a Home é o Início; a aba da tela atual fica destacada.
  desktopInicioElemento.hidden = name !== 'home';
  document.querySelectorAll('.desktop-aba, .aba-celular').forEach((aba) => {
    aba.setAttribute('aria-current', aba.dataset.nav === name ? 'page' : 'false');
  });
  if (!logado) limparSelecaoContasPagar();
  // Depois de sair, o próximo login consulta de novo.
  if (name === 'login') infinitepayUltimaConsultaMs = null;

  if (name === 'caixa-casa' || name === 'home') carregarCaixaCasa();
  if (name === 'salario' || name === 'home') carregarSalario();
  // A faixa de semanas de Contas só tem tamanho com a tela visível; recalcula as que cabem.
  if (name === 'contas-pagar') esconderSemanasExtrasQueNaoCabem();
  if (name === 'fiado') esconderItensQueNaoCabem('fiado-devedores');
  if (name === 'salario') esconderItensQueNaoCabem('salario-dias');
  if (name === 'contas-pagar' || name === 'home') carregarContasPagar();
  // Vendas também carrega o Fiado: o campo Cliente da forma Fiado usa as mesmas sugestões de nome.
  if (name === 'fiado' || name === 'home' || name === 'estoque') carregarFiado();
  if (name === 'estoque') {
    carregarEstoque();
    carregarVendasBalcao();
  }
  if (logado) consultarInfinitepaySePrecisar();
}

// Ao voltar para a aba (ou reabrir o app instalado), consulta de novo se já passou o intervalo.
document.addEventListener('visibilitychange', () => {
  // A grade só aparece com alguém logado (fora do login e dos testes).
  if (document.visibilityState === 'visible' && !gradeDesktopElemento.hidden) consultarInfinitepaySePrecisar();
});

document.querySelectorAll('[data-nav]').forEach((el) => {
  el.addEventListener('click', () => navegarPara(el.dataset.nav));
});

document.getElementById('botao-sair-desktop').addEventListener('click', async () => {
  await supabase.auth.signOut();
  showView('login');
});

// ===================== AUTENTICAÇÃO =====================

// Primeiro nome do e-mail do login ("isabella.251200@..." vira "Isabella"), usado na saudação do Início.
let saudacaoNome = '';
function primeiroNomeDoEmail(email) {
  const nome = (email ?? '').split('@')[0].split(/[^\p{L}]/u)[0];
  return nome ? nome[0].toUpperCase() + nome.slice(1).toLowerCase() : '';
}
function definirNomeDaSaudacao(session) {
  saudacaoNome = primeiroNomeDoEmail(session?.user?.email);
  // A bolinha do menu mostra a inicial de quem está logado.
  if (saudacaoNome) document.querySelector('.avatar-botao').textContent = saudacaoNome[0];
  if (typeof atualizarSaudacao === 'function') atualizarSaudacao();
}

// O token guardado continua "válido" no aparelho mesmo depois de o usuário ser apagado no Supabase.
// Perguntar ao servidor pega isso; erro de rede (offline) não derruba o login.
async function sessaoRecusadaPeloServidor() {
  const { error } = await supabase.auth.getUser();
  return Boolean(error) && [401, 403].includes(error.status);
}

async function checkSession() {
  const { data: { session } } = await supabase.auth.getSession();
  definirNomeDaSaudacao(session);
  if (session && await sessaoRecusadaPeloServidor()) {
    await supabase.auth.signOut();
    showView('login');
    return;
  }
  if (session) abrirTelaInicialAposLogin();
  else showView('login');
}

supabase.auth.onAuthStateChange((_event, session) => {
  definirNomeDaSaudacao(session);
  if (!session && !modoTestes) showView('login');
});

const loginFormulario = document.getElementById('login-formulario');
const loginErroElemento = document.getElementById('login-erro');

bloquearDuranteSubmit(loginFormulario, async (e) => {
  e.preventDefault();
  loginErroElemento.hidden = true;

  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-senha').value;

  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    loginErroElemento.textContent = 'E-mail ou senha inválidos.';
    loginErroElemento.hidden = false;
    return;
  }

  loginFormulario.reset();
  abrirTelaInicialAposLogin();
});

// Login com Google (Supabase Auth). Só entra quem tem e-mail na lista permitida; a volta do Google
// cai de novo no app e o supabase-js troca o código pela sessão sozinho.
document.getElementById('login-google').addEventListener('click', async () => {
  loginErroElemento.hidden = true;
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin + window.location.pathname },
  });
  if (error) {
    loginErroElemento.textContent = 'Não Foi Possível Entrar Com Google.';
    loginErroElemento.hidden = false;
  }
});

document.getElementById('botao-sair').addEventListener('click', async () => {
  await supabase.auth.signOut();
  showView('login');
});

// ===================== PENDÊNCIAS =====================
// O sininho do topo junta o que pede ação de alguém. Cada módulo informa as suas ao carregar.

const PENDENCIAS_ORDEM = ['fiado', 'contas-pagar', 'salario'];
const pendenciasPorModulo = new Map();
const pendenciasJanelaElemento = document.getElementById('pendencias-janela');
const pendenciasListaElemento = document.getElementById('pendencias-lista');
const pendenciasListasElementos = document.querySelectorAll('.pendencias-lista');

// Pix do Fiado que esperam Venda, Não Venda ou Abatimento.
function pendenciasFiado(pixPendentes) {
  const quantidade = pixPendentes.length;
  return quantidade ? [{ quantidade, texto: `${quantidade} Pix Para Conferir` }] : [];
}

// Contas (e Empréstimo/Cartão) vencidas sem baixa e Empréstimo novo ainda sem data.
function pendenciasContasPagar(ocorrencias, emprestimoLancamentos, hoje) {
  const atrasadas = ocorrencias.filter((ocorrencia) => entraNoResumoSemanal(ocorrencia) && ocorrencia.data < hoje).length;
  const pendencias = [];
  if (atrasadas) pendencias.push({ quantidade: atrasadas, texto: atrasadas === 1 ? '1 Conta Atrasada' : `${atrasadas} Contas Atrasadas` });
  const [ano, mes, dia] = hoje.split('-').map(Number);
  const depois = new Date(ano, mes - 1, dia + 1);
  const amanha = `${depois.getFullYear()}-${String(depois.getMonth() + 1).padStart(2, '0')}-${String(depois.getDate()).padStart(2, '0')}`;
  const vencemAmanha = ocorrencias.filter((ocorrencia) => entraNoResumoSemanal(ocorrencia) && ocorrencia.data === amanha).length;
  if (vencemAmanha) pendencias.push({ quantidade: vencemAmanha, texto: vencemAmanha === 1 ? '1 Conta Vence Amanhã' : `${vencemAmanha} Contas Vencem Amanhã` });
  if (emprestimoPendente(emprestimoLancamentos)) pendencias.push({ quantidade: 1, texto: 'Empréstimo Sem Data' });
  return pendencias;
}

// Dias úteis sem pagamento registrado da gerente (o aviso Pagamentos Não Registrados).
function pendenciasSalario(diasSemPagamento) {
  const quantidade = diasSemPagamento.length;
  return quantidade ? [{ quantidade, texto: quantidade === 1 ? '1 Dia Sem Pagamento' : `${quantidade} Dias Sem Pagamento` }] : [];
}

// Guarda as pendências do módulo e atualiza o número do sininho e a lista.
function atualizarPendencias(modulo, pendencias) {
  pendenciasPorModulo.set(modulo, pendencias);
  const itens = PENDENCIAS_ORDEM.flatMap((nome) => (pendenciasPorModulo.get(nome) ?? []).map((pendencia) => ({ ...pendencia, modulo: nome })));
  const total = itens.reduce((soma, item) => soma + item.quantidade, 0);
  document.querySelectorAll('.pendencias-numero').forEach((elemento) => {
    elemento.hidden = total === 0;
    elemento.textContent = total;
  });
  // Número no ícone do app instalado (Android/PC; no iPhone só com notificações permitidas).
  if ('setAppBadge' in navigator) {
    (total > 0 ? navigator.setAppBadge(total) : navigator.clearAppBadge()).catch(() => {});
  }
  const html = itens
    .map((item) => `<li><button type="button" class="pendencias-item pendencias-item-${item.modulo}" data-modulo="${item.modulo}">${item.texto}</button></li>`)
    .join('') || estadoVazio('pendencias');
  pendenciasListasElementos.forEach((lista) => { lista.innerHTML = html; });
}

// Abre a lista logo abaixo do sino tocado (alinhada pela direita, sem sair da tela), como notificação:
// sem botão de fechar; fecha tocando de novo no sino, fora da lista ou no Esc.
function abrirPendencias(botao) {
  if (pendenciasJanelaElemento.open) {
    pendenciasJanelaElemento.close();
    return;
  }
  const caixa = botao.getBoundingClientRect();
  const largura = Math.min(340, window.innerWidth - 16);
  const esquerda = Math.min(Math.max(caixa.right - largura, 8), window.innerWidth - largura - 8);
  pendenciasJanelaElemento.style.width = `${largura}px`;
  pendenciasJanelaElemento.style.left = `${esquerda}px`;
  pendenciasJanelaElemento.style.top = `${caixa.bottom + 10}px`;
  pendenciasJanelaElemento.style.setProperty('--seta', `${caixa.left + caixa.width / 2 - esquerda}px`);
  pendenciasJanelaElemento.show();
}

document.querySelectorAll('.pendencias-botao').forEach((botao) => {
  botao.addEventListener('click', (evento) => {
    evento.stopPropagation();
    abrirPendencias(botao);
  });
});
document.addEventListener('click', (evento) => {
  if (pendenciasJanelaElemento.open && !pendenciasJanelaElemento.contains(evento.target)) pendenciasJanelaElemento.close();
});
document.addEventListener('keydown', (evento) => {
  if (evento.key === 'Escape' && pendenciasJanelaElemento.open) pendenciasJanelaElemento.close();
});
window.addEventListener('resize', () => pendenciasJanelaElemento.close());

// Menu do avatar (PC): guarda CNPJ, tema, olhinho e Sair. Abre embaixo do círculo;
// fecha tocando de novo, fora dele ou no Esc. O CNPJ e as chavinhas não fecham o menu.
// Altura real do cabeçalho do PC (cresce quando os dados carregam): a coluna de pendências fica sempre abaixo dele.
const cabecalhoDesktopElemento = document.querySelector('.desktop-cabecalho');
if (cabecalhoDesktopElemento && 'ResizeObserver' in window) {
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--altura-cabecalho', `${cabecalhoDesktopElemento.offsetHeight}px`);
  }).observe(cabecalhoDesktopElemento);
}
const avatarBotaoElemento = document.querySelector('.avatar-botao');
const avatarMenuElemento = document.querySelector('.avatar-menu');
function alternarMenuAvatar(abrir) {
  avatarMenuElemento.hidden = !abrir;
  avatarBotaoElemento.setAttribute('aria-expanded', String(abrir));
}
avatarBotaoElemento.addEventListener('click', (evento) => {
  evento.stopPropagation();
  alternarMenuAvatar(avatarMenuElemento.hidden);
});
document.addEventListener('click', (evento) => {
  if (!avatarMenuElemento.hidden && !avatarMenuElemento.contains(evento.target)) alternarMenuAvatar(false);
});
document.addEventListener('keydown', (evento) => {
  if (evento.key === 'Escape' && !avatarMenuElemento.hidden) alternarMenuAvatar(false);
});
document.querySelector('.pendencias-voltar').addEventListener('click', () => pendenciasJanelaElemento.close());
// Item da lista: fecha a janela e leva ao módulo, do topo. Dias sem
// pagamento abrem direto o aviso Pagamentos Não Registrados.
pendenciasListasElementos.forEach((lista) => lista.addEventListener('click', (e) => {
  const botao = e.target.closest('.pendencias-item');
  if (!botao) return;
  if (pendenciasJanelaElemento.open) pendenciasJanelaElemento.close();
  if (botao.dataset.modulo === 'salario') {
    abrirAvisoDiasSemVenda();
    return;
  }
  navegarPara(botao.dataset.modulo);
}));

// ===================== CAIXA CASA =====================

const caixaCasaSaldoAposAluguelElemento = document.getElementById('caixa-casa-saldo-apos-aluguel');
const caixaCasaAbatimentoAluguelElemento = document.getElementById('caixa-casa-abatimento-aluguel');

// Mostra o saldo do caixa após o aluguel aberto e, na etiqueta, quanto do aluguel foi descontado.
function exibirSaldoAposAluguelCaixaCasa(saldoCaixa, valorAluguel) {
  // Barrinha do Caixa Casa no Início: quanto do aluguel em aberto o caixa já junta (cheia quando bate).
  definirProgressoInicio('caixa-casa', valorAluguel > 0 ? Math.max(saldoCaixa, 0) / valorAluguel : null);
  const aposAluguel = calcularSaldoAposAluguel(saldoCaixa, valorAluguel);
  caixaCasaSaldoAposAluguelElemento.textContent = formatMoney(aposAluguel);
  // Regra do Victor: o Total é sempre o destaque (grande à esquerda, o que o card do Início copia).
  // Após Aluguel só aparece, menor à direita, quando é maior que zero e difere do Total. Sem etiqueta.
  const mostrarApos = valorAluguel > 0 && aposAluguel > 0.005 && Math.abs(aposAluguel - saldoCaixa) > 0.005;
  caixaCasaSaldoAposAluguelElemento.closest('.saldo-semana-item').hidden = !mostrarApos;
  const destaqueElemento = document.getElementById('caixa-casa-destaque');
  destaqueElemento.textContent = formatMoney(saldoCaixa);
  destaqueElemento.classList.toggle('negativo', saldoCaixa < 0);
  caixaCasaAbatimentoAluguelElemento.hidden = true;
}
const caixaCasaSaldoTotalElemento = document.getElementById('caixa-casa-saldo-total');
const caixaCasaListaLancamentosElemento = document.getElementById('caixa-casa-lista-lancamentos');
const caixaCasaFormularioElemento = document.getElementById('caixa-casa-formulario');
const caixaCasaFormularioErroElemento = document.getElementById('caixa-casa-formulario-erro');
const caixaCasaDescricaoCampo = document.getElementById('caixa-casa-descricao');
const caixaCasaDescricaoObrigatoriaElemento = document.getElementById('caixa-casa-descricao-obrigatoria');
const caixaCasaDataCampo = document.getElementById('caixa-casa-data');
aplicarMascaraMoney(document.getElementById('caixa-casa-valor'));

const CAIXA_CASA_DESCRICAO_PADRAO = {
  entrada: 'Suprimento',
  saida: null,
};

const caixaCasaTipoBotaoElemento = document.getElementById('caixa-casa-tipo-botao');

// Tipo escolhido no botão + / − do formulário: 'entrada' ou 'saida'.
function tipoCaixaCasa() {
  return caixaCasaTipoBotaoElemento.dataset.tipo;
}

function atualizarObrigatoriedadeDescricaoCaixaCasa() {
  const obrigatorio = tipoCaixaCasa() === 'saida';
  caixaCasaDescricaoCampo.required = obrigatorio;
  caixaCasaDescricaoObrigatoriaElemento.hidden = !obrigatorio;
}

// Cada toque alterna entre entrada (+ verde) e saída (− vermelho) e sobrescreve a descrição.
caixaCasaTipoBotaoElemento.addEventListener('click', () => {
  const tipo = tipoCaixaCasa() === 'entrada' ? 'saida' : 'entrada';
  caixaCasaTipoBotaoElemento.dataset.tipo = tipo;
  caixaCasaTipoBotaoElemento.textContent = tipo === 'entrada' ? '+' : '−';
  caixaCasaTipoBotaoElemento.title = tipo === 'entrada' ? 'Entrada' : 'Saída';
  caixaCasaTipoBotaoElemento.setAttribute('aria-label', tipo === 'entrada'
    ? 'Entrada (toque para mudar para saída)'
    : 'Saída (toque para mudar para entrada)');
  atualizarObrigatoriedadeDescricaoCaixaCasa();
  caixaCasaDescricaoCampo.value = CAIXA_CASA_DESCRICAO_PADRAO[tipo];
});

async function carregarCaixaCasa() {
  caixaCasaDataCampo.value = caixaCasaDataCampo.value || hojeISO();
  if (!caixaCasaDescricaoCampo.value) {
    caixaCasaDescricaoCampo.value = CAIXA_CASA_DESCRICAO_PADRAO[tipoCaixaCasa()];
  }
  atualizarObrigatoriedadeDescricaoCaixaCasa();

  const [
    { data, error },
    { data: contas, error: errContas },
    { data: exdatesRows, error: errEx },
    { data: parcelasRows, error: errParc },
    { data: pagos, error: errPag },
    { data: ajustesRows, error: errAjustes },
    { data: remarcacoesRows, error: errRemarcacoes },
    { data: caixaSaldoRows, error: errCaixaSaldo },
  ] = await Promise.all([
    supabase.from(CAIXA_CASA_TABELA)
      .select('*')
      .order('data', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(50),
    supabase.from(CONTAS_PAGAR_TABELA).select('*').order('data_inicio', { ascending: true }),
    supabase.from(CONTAS_PAGAR_EXDATES_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_PARCELAS_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_PAGAMENTOS_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_AJUSTES_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_REMARCACOES_TABELA).select('*'),
    // O saldo soma o histórico inteiro; só a lista fica nos 50 mais recentes.
    supabase.from(CAIXA_CASA_TABELA).select('tipo, valor'),
  ]);

  if (error || errContas || errEx || errParc || errPag || errAjustes || errRemarcacoes || errCaixaSaldo) {
    caixaCasaListaLancamentosElemento.innerHTML = `<li class="estado-vazio">Erro ao carregar lançamentos.</li>`;
    return;
  }

  const saldo = calcularSaldoCaixa(caixaSaldoRows);
  const aluguelAberto = encontrarPrimeiroAluguelAberto(contas, exdatesRows, parcelasRows, pagos, ajustesRows, remarcacoesRows);
  exibirSaldoAposAluguelCaixaCasa(saldo, aluguelAberto?.valor);
  caixaCasaSaldoTotalElemento.textContent = formatMoney(saldo);
  caixaCasaSaldoTotalElemento.classList.toggle('negativo', saldo < 0);

  if (data.length === 0) {
    caixaCasaListaLancamentosElemento.innerHTML = estadoVazio('caixa');
    return;
  }

  caixaCasaListaLancamentosElemento.innerHTML = data.map((l) => {
    const positivo = l.tipo === 'entrada';
    const sinal = positivo ? '+' : '-';
    return `
      <li class="lancamento-item">
        <div class="lancamento-info">
          <span class="lancamento-desc">${l.descricao || (positivo ? 'Entrada' : 'Saída')}</span>
          <span class="lancamento-data">${formatDataBR(l.data)}</span>
        </div>
        <span class="lancamento-valor ${positivo ? 'positivo' : 'negativo'}">${sinal} ${formatMoney(l.valor)}</span>
        <button type="button" class="botao-icone caixa-casa-excluir-lancamento" data-id="${l.id}" data-conta-id="${l.conta_pagar_id || ''}" data-data-ocorrencia="${l.data_ocorrencia || ''}" aria-label="Excluir lançamento" title="Excluir lançamento">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          </svg>
        </button>
      </li>
    `;
  }).join('');
}

caixaCasaListaLancamentosElemento.addEventListener('click', async (e) => {
  const botao = e.target.closest('.caixa-casa-excluir-lancamento');
  if (!botao) return;
  const lancamento = {
    id: botao.dataset.id,
    conta_pagar_id: botao.dataset.contaId || null,
    data_ocorrencia: botao.dataset.dataOcorrencia || null,
  };
  const vinculado = Boolean(lancamento.conta_pagar_id && lancamento.data_ocorrencia);
  const mensagem = vinculado
    ? 'Excluir este lançamento e desfazer o pagamento da conta vinculada?'
    : 'Excluir este lançamento do Caixa Casa?';
  if (!confirm(mensagem)) return;

  botao.disabled = true;
  const { error } = await excluirLancamentoFinanceiro(CAIXA_CASA_TABELA, lancamento);
  if (error) {
    mostrarAvisoErro('Não foi possível excluir o lançamento.');
    botao.disabled = false;
    return;
  }
  await Promise.all([carregarCaixaCasa(), carregarContasPagar(), carregarSalario()]);
});

bloquearDuranteSubmit(caixaCasaFormularioElemento, async (e) => {
  e.preventDefault();
  caixaCasaFormularioErroElemento.hidden = true;

  const tipo = tipoCaixaCasa();
  const valor = parseMoney(document.getElementById('caixa-casa-valor').value);
  const data = caixaCasaDataCampo.value;
  const descricao = caixaCasaDescricaoCampo.value.trim();

  if (!valor || valor <= 0) {
    caixaCasaFormularioErroElemento.textContent = 'Informe um valor válido.';
    caixaCasaFormularioErroElemento.hidden = false;
    return;
  }

  if (tipo === 'saida' && !descricao) {
    caixaCasaFormularioErroElemento.textContent = 'Descrição é obrigatória para saídas.';
    caixaCasaFormularioErroElemento.hidden = false;
    return;
  }

  const { error } = await supabase.from(CAIXA_CASA_TABELA).insert({
    tipo,
    valor,
    data,
    descricao: descricao || null,
  });

  if (error) {
    caixaCasaFormularioErroElemento.textContent = 'Erro ao salvar. Tente novamente.';
    caixaCasaFormularioErroElemento.hidden = false;
    return;
  }

  caixaCasaFormularioElemento.reset();
  mostrarAviso('Salvo');
  caixaCasaDataCampo.value = hojeISO();
  caixaCasaDescricaoCampo.value = CAIXA_CASA_DESCRICAO_PADRAO[tipo];
  atualizarObrigatoriedadeDescricaoCaixaCasa();
  await carregarCaixaCasa();
  await carregarContasPagar();
});

// ===================== SALÁRIO =====================

const salarioVendasHojeBlocos = document.querySelectorAll('.infinitepay-vendas-hoje');
const salarioAvisoDiasSemVendaElemento = document.getElementById('salario-aviso-dias-sem-venda');
const salarioAvisoDiasSemVendaFecharElemento = document.getElementById('salario-aviso-dias-sem-venda-fechar');
const salarioAvisoDiasSemVendaProgressoElemento = document.getElementById('salario-aviso-dias-sem-venda-progresso');
const salarioAvisoDiasSemVendaFormularioElemento = document.getElementById('salario-aviso-dias-sem-venda-formulario');
const salarioAvisoDiasSemVendaDataElemento = document.getElementById('salario-aviso-dias-sem-venda-data');
const salarioAvisoDiasSemVendaVendasElemento = document.getElementById('salario-aviso-dias-sem-venda-vendas');
const salarioAvisoDiasSemVendaPagamentoElemento = document.getElementById('salario-aviso-dias-sem-venda-pagamento');
const salarioAvisoDiasSemVendaValorCampo = document.getElementById('salario-aviso-dias-sem-venda-valor');
const salarioAvisoDiasSemVendaSalvarElemento = document.getElementById('salario-aviso-dias-sem-venda-salvar');
const salarioAvisoDiasSemVendaErroElemento = document.getElementById('salario-aviso-dias-sem-venda-erro');
// Dias sem pagamento achados na última sincronização; o aviso só abre pelo sininho.
let diasSemVendaFaltantes = [];
let diasSemVendaPendentes = [];
let totalDiasSemVenda = 0;
// Vendas do dia mostrado no aviso ({ data, liquido }); null enquanto busca ou se a busca falhou.
let vendaEsquecidaAtual = null;
aplicarMascaraMoney(salarioAvisoDiasSemVendaValorCampo);

const salarioHojeValorElemento = document.getElementById('salario-hoje-valor');
const salarioHojeAvisoElemento = document.getElementById('salario-hoje-aviso');
const salarioHojeDevolvidoElemento = document.getElementById('salario-hoje-devolvido');
const salarioHojeAdiantadoElemento = document.getElementById('salario-hoje-adiantado');
const salarioListaLancamentosElemento = document.getElementById('salario-lista-lancamentos');

const salarioPagamentoFormularioElemento = document.getElementById('salario-pagamento-formulario');
const salarioPagamentoValorCampo = document.getElementById('salario-pagamento-valor');
const salarioPagamentoDataCampo = document.getElementById('salario-pagamento-data');
const salarioPagamentoDescricaoCampo = document.getElementById('salario-pagamento-descricao');
const salarioPagamentoErroElemento = document.getElementById('salario-pagamento-erro');
aplicarMascaraMoney(salarioPagamentoValorCampo);

const DESCRICAO_PADRAO_PAGAMENTO_SALARIO = 'Pagamento';
// Descrição que vem no formulário manual do painel Pagamento (descontos que não são Pix).
const DESCRICAO_PADRAO_DESCONTO_SALARIO = 'Almoço';
let salarioComissaoPorMes = new Map();
// Resposta da InfinitePay com as vendas de hoje; null até a primeira consulta.
let salarioVendasHoje = null;
// Vendas do Salário já gravadas (manuais e automáticas), para o aviso de dias sem venda.
let salarioVendasHistoricas = [];
// Saldo devido à gerente em todo o histórico (comissões − pagamentos); negativo é pagamento adiantado.
let salarioSaldoAtual = 0;
// Quanto foi pago à gerente hoje (Pix e manual).
let salarioPagoHoje = 0;
let salarioDevolvidoHoje = 0;
// Problema na última leitura da InfinitePay (texto do aviso amarelo), ou '' se deu certo.
let salarioAvisoSincronizacao = '';
// Sincronização em andamento, para não rodar duas ao mesmo tempo.
let salarioSincronizacaoAtual = null;
// Pix que não são venda (AMMI), por dia, da última leitura do extrato: o aviso de dia esquecido
// também os desconta, sem ler o extrato de novo.
let salarioForaDasVendas = {};
let salarioExtrasDasVendas = {};
// Dinheiro do carrinho (tela Vendas) fora da InfinitePay, por dia, lido a cada sincronização do Salário.
let salarioDinheiroDoBalcao = {};

function formatarValorCampo(valor) {
  return Number(valor).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Clique no CNPJ copia o número para a área de transferência e mostra "Copiado!" por um instante.
document.querySelectorAll('.empresa-cnpj').forEach((botao) => {
  const cnpj = botao.textContent;
  botao.addEventListener('click', async () => {
    await navigator.clipboard.writeText(cnpj);
    botao.blur();
    // Trava a largura para o "Copiado" (mais curto) não mexer o resto do cabeçalho.
    botao.style.width = `${botao.getBoundingClientRect().width}px`;
    botao.textContent = 'Copiado';
    botao.classList.add('cnpj-copiado');
    setTimeout(() => {
      botao.textContent = cnpj;
      botao.classList.remove('cnpj-copiado');
      botao.style.width = '';
    }, 1500);
  });
});

// Troca de aba nos painéis com abas (Fiado). Cada formulário tem seu seletor,
// então os seletores dos dois formulários são marcados juntos.
document.querySelectorAll('.aba-botao').forEach((botao) => {
  botao.addEventListener('click', () => {
    const abaEscolhida = botao.dataset.aba;
    const painelElemento = botao.closest('.painel');
    painelElemento.querySelectorAll('.aba-painel').forEach((painel) => {
      painel.classList.toggle('aba-painel-ativo', painel.dataset.abaPainel === abaEscolhida);
    });
    painelElemento.querySelectorAll(`.aba-botao[data-aba="${abaEscolhida}"]`).forEach((rotulo) => {
      document.getElementById(rotulo.htmlFor).checked = true;
    });
  });
});

// Mostra no topo o líquido vendido hoje (Vendas hoje).
function exibirVendasHojeNoTopo() {
  const ok = salarioVendasHoje?.estado === 'ok';
  const textoErro = salarioVendasHoje ? textoErroVendasInfinitepay(salarioVendasHoje) : '…';
  salarioVendasHojeBlocos.forEach((bloco) => {
    bloco.querySelector('.infinitepay-receber-valor').textContent = ok ? formatMoney(salarioVendasHoje.liquido) : textoErro;
    bloco.classList.toggle('infinitepay-vendas-hoje-alerta', Boolean(salarioVendasHoje) && !ok);
  });  desenharGraficoVendas();
}

// Mini gráfico no bloco Vendas: linha das vendas dos últimos 7 dias (base das vendas do Salário,
// a mesma usada na comissão; hoje usa o líquido da InfinitePay quando já chegou). Só desenho, sem números.
function vendasUltimosDias(vendas, hoje, liquidoHoje, dias = 7) {
  const porDia = new Map();
  vendas.forEach((venda) => porDia.set(venda.data, round2((porDia.get(venda.data) || 0) + Number(venda.venda_base || 0))));
  const lista = [];
  for (let i = dias - 1; i >= 0; i -= 1) {
    const dia = new Date(`${hoje}T12:00:00Z`);
    dia.setUTCDate(dia.getUTCDate() - i);
    const chave = dia.toISOString().slice(0, 10);
    lista.push(i === 0 && liquidoHoje !== null ? liquidoHoje : (porDia.get(chave) || 0));
  }
  return lista;
}

// Variação das vendas: 7 dias fechados até ontem contra os 7 anteriores (hoje fica de fora por estar pela metade).
// null sem venda na semana anterior.
function variacaoVendasSemana(vendas, hoje) {
  const quatorze = vendasUltimosDias(vendas, hoje, null, 15).slice(0, 14);
  const anterior = quatorze.slice(0, 7).reduce((total, valor) => total + valor, 0);
  const ultima = quatorze.slice(7).reduce((total, valor) => total + valor, 0);
  if (anterior <= 0) return null;
  return Math.round(((ultima - anterior) / anterior) * 100);
}

// Meta de vendas do mês: fica no banco (vendas_metas, uma linha por mês 'AAAA-MM'), igual em todo aparelho.
// O aparelho guarda uma cópia (localStorage) só para desenhar rápido antes do banco responder.
// A linha do gráfico de Vendas mostra o quanto do mês já foi vendido (dias do mês até ontem + o líquido de hoje).
const META_VENDAS_CHAVE = 'metaVendas';
let metaVendasAtual = Number(localStorage.getItem(META_VENDAS_CHAVE)) || 0;

function guardarMetaNoAparelho(valor) {
  metaVendasAtual = valor > 0 ? round2(valor) : 0;
  if (metaVendasAtual > 0) localStorage.setItem(META_VENDAS_CHAVE, String(metaVendasAtual));
  else localStorage.removeItem(META_VENDAS_CHAVE);
}

// Lê a meta do mês no banco. Sem linha no mês e com meta antiga só no aparelho, leva ela para o banco.
async function carregarMetaVendas() {
  const mes = hojeISO().slice(0, 7);
  const { data, error } = await supabase.from('vendas_metas').select('valor').eq('mes', mes).maybeSingle();
  if (error) return;
  if (data) guardarMetaNoAparelho(Number(data.valor));
  else if (metaVendasAtual > 0) {
    const { error: erroGravar } = await supabase.from('vendas_metas').upsert({ mes, valor: metaVendasAtual });
    if (erroGravar) return;
  } else guardarMetaNoAparelho(0);
  metaVendasCampo.value = metaVendasAtual > 0 ? formatarValorCampo(metaVendasAtual) : '';
  desenharGraficoVendas();
}

function vendidoNoMes(vendas, hoje, liquidoHoje) {
  const mes = hoje.slice(0, 7);
  const antesDeHoje = vendas
    .filter((venda) => venda.data.startsWith(mes) && venda.data < hoje)
    .reduce((total, venda) => total + Number(venda.venda_base || 0), 0);
  const hojeRegistrado = vendas
    .filter((venda) => venda.data === hoje)
    .reduce((total, venda) => total + Number(venda.venda_base || 0), 0);
  return round2(antesDeHoje + (liquidoHoje !== null ? liquidoHoje : hojeRegistrado));
}

// Meta do mês na própria linha do gráfico de Vendas: a linha fica forte até a fração vendida
// do mês e apagada depois dela. Sem meta, a linha é toda forte.
function desenharMetaVendas(liquidoHoje) {
  const meta = metaVendasAtual;
  const fracao = meta > 0 ? Math.min(vendidoNoMes(salarioVendasHistoricas, hojeISO(), liquidoHoje) / meta, 1) : 1;
  salarioVendasHojeBlocos.forEach((bloco, indice) => {
    const grafico = bloco.querySelector('.vendas-grafico');
    if (!grafico) return;
    let gradiente = grafico.querySelector('linearGradient');
    if (!gradiente) {
      grafico.insertAdjacentHTML('afterbegin', `<defs><linearGradient id="vendas-meta-${indice}" gradientUnits="userSpaceOnUse" x1="0" x2="100" y1="0" y2="0"><stop class="vendas-meta-feito"></stop><stop class="vendas-meta-feito"></stop><stop class="vendas-meta-falta"></stop><stop class="vendas-meta-falta" offset="1"></stop></linearGradient></defs>`);
      gradiente = grafico.querySelector('linearGradient');
      grafico.querySelector('.vendas-grafico-linha').style.stroke = `url(#vendas-meta-${indice})`;
    }
    const paradas = gradiente.querySelectorAll('stop');
    paradas[0].setAttribute('offset', '0');
    paradas[1].setAttribute('offset', String(fracao));
    paradas[2].setAttribute('offset', String(fracao));
    grafico.classList.toggle('vendas-grafico-com-meta', meta > 0);
    grafico.querySelector('title')?.remove();
    if (meta > 0) grafico.insertAdjacentHTML('afterbegin', `<title>Meta do mês: ${Math.round(fracao * 100)}%</title>`);
  });
}

const metaVendasCampo = document.getElementById('meta-vendas-valor');
aplicarMascaraMoney(metaVendasCampo);
if (metaVendasAtual > 0) metaVendasCampo.value = formatarValorCampo(metaVendasAtual);
document.getElementById('meta-vendas-formulario').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const valor = round2(parseMoney(metaVendasCampo.value) || 0);
  const mes = hojeISO().slice(0, 7);
  const { error } = valor > 0
    ? await supabase.from('vendas_metas').upsert({ mes, valor })
    : await supabase.from('vendas_metas').delete().eq('mes', mes);
  if (error) {
    mostrarAviso('Não foi possível salvar a meta.', { tipo: 'erro' });
    return;
  }
  guardarMetaNoAparelho(valor);
  desenharGraficoVendas();
  mostrarAviso(valor > 0 ? 'Meta Salva' : 'Meta Removida');
});

function desenharGraficoVendas() {
  const liquidoHoje = salarioVendasHoje?.estado === 'ok' ? Number(salarioVendasHoje.liquido) : null;
  const valores = vendasUltimosDias(salarioVendasHistoricas, hojeISO(), liquidoHoje);
  const percentual = variacaoVendasSemana(salarioVendasHistoricas, hojeISO());
  const maximo = Math.max(...valores);
  const largura = 100;
  const altura = 30;
  const pontos = valores.map((valor, indice) => {
    const x = (indice / (valores.length - 1)) * largura;
    const y = maximo > 0 ? altura - 2 - (valor / maximo) * (altura - 4) : altura - 2;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const linha = pontos.join(' ');
  const area = `0,${altura} ${linha} ${largura},${altura}`;
  salarioVendasHojeBlocos.forEach((bloco) => {
    let grafico = bloco.querySelector('.vendas-grafico');
    if (!grafico) {
      bloco.insertAdjacentHTML('beforeend', '<svg class="vendas-grafico" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polygon class="vendas-grafico-area"></polygon><polyline class="vendas-grafico-linha"></polyline></svg>');
      grafico = bloco.querySelector('.vendas-grafico');
    }
    grafico.hidden = maximo <= 0;
    let variacao = bloco.querySelector('.vendas-variacao');
    if (!variacao) {
      bloco.insertAdjacentHTML('beforeend', '<span class="vendas-variacao" title="Últimos 7 Dias (Até Ontem) Vs Os 7 Anteriores"></span>');
      variacao = bloco.querySelector('.vendas-variacao');
    }
    variacao.hidden = percentual === null;
    variacao.classList.toggle('vendas-variacao-baixa', percentual < 0);
    variacao.innerHTML = percentual === null ? '' : `${percentual >= 0 ? '+' : '−'}${Math.abs(percentual)}%<span class="vendas-variacao-sufixo"> Vs 7 Dias Antes</span>`;
    grafico.querySelector('.vendas-grafico-area').setAttribute('points', area);
    grafico.querySelector('.vendas-grafico-linha').setAttribute('points', linha);
    bloco.dataset.vendasDias = JSON.stringify(valores);
  });
  desenharMetaVendas(liquidoHoje);
}

// Passar o mouse ou o dedo no gráfico de Vendas mostra o dia e o valor do ponto mais perto.
const DIAS_SEMANA_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
function rotuloDiaGrafico(indice, total, hoje = hojeISO()) {
  const atras = total - 1 - indice;
  if (atras === 0) return 'Hoje';
  if (atras === 1) return 'Ontem';
  const dia = new Date(`${hoje}T12:00:00Z`);
  dia.setUTCDate(dia.getUTCDate() - atras);
  return `${DIAS_SEMANA_CURTOS[dia.getUTCDay()]} ${String(dia.getUTCDate()).padStart(2, '0')}`;
}
// A dica é uma só, solta na página (fora do bloco, que corta o que passa da borda): aparece logo
// abaixo do bloco, sobre o ponto mais perto, e nunca sai da tela.
const vendasGraficoDica = document.createElement('span');
vendasGraficoDica.className = 'vendas-grafico-dica';
vendasGraficoDica.hidden = true;
document.body.appendChild(vendasGraficoDica);
window.addEventListener('scroll', () => { vendasGraficoDica.hidden = true; }, { passive: true });
salarioVendasHojeBlocos.forEach((bloco) => {
  const esconderDica = () => { vendasGraficoDica.hidden = true; };
  const mostrarDica = (evento) => {
    const grafico = bloco.querySelector('.vendas-grafico');
    if (!grafico || grafico.hidden || document.documentElement.classList.contains('valores-ocultos')) return;
    const caixa = grafico.getBoundingClientRect();
    if (evento.clientX < caixa.left - 8 || evento.clientX > caixa.right + 8 || evento.clientY < caixa.top - 12 || evento.clientY > caixa.bottom + 12) {
      esconderDica();
      return;
    }
    let valores = [];
    try { valores = JSON.parse(bloco.dataset.vendasDias || '[]'); } catch { valores = []; }
    if (valores.length < 2) return;
    const indice = Math.round(Math.min(Math.max((evento.clientX - caixa.left) / caixa.width, 0), 1) * (valores.length - 1));
    vendasGraficoDica.textContent = `${rotuloDiaGrafico(indice, valores.length)} · ${formatMoney(valores[indice])}`;
    vendasGraficoDica.hidden = false;
    const metade = vendasGraficoDica.offsetWidth / 2;
    const x = caixa.left + (indice / (valores.length - 1)) * caixa.width;
    vendasGraficoDica.style.left = `${Math.min(Math.max(x, metade + 8), window.innerWidth - metade - 8)}px`;
    vendasGraficoDica.style.top = `${bloco.getBoundingClientRect().bottom + 6}px`;
  };
  // O bloco é um botão quase sempre desabilitado (só clica com erro na sessão), e botão desabilitado
  // não recebe eventos de mouse. Por isso o movimento é lido na página e conferido pela posição.
  let dentro = false;
  const conferir = (evento) => {
    if (!bloco.offsetParent) return;
    const caixa = bloco.getBoundingClientRect();
    const agoraDentro = evento.clientX >= caixa.left && evento.clientX <= caixa.right && evento.clientY >= caixa.top && evento.clientY <= caixa.bottom;
    if (agoraDentro) mostrarDica(evento);
    else if (dentro) esconderDica();
    dentro = agoraDentro;
  };
  document.addEventListener('pointermove', conferir, { passive: true });
  document.addEventListener('pointerdown', conferir, { passive: true });
  document.addEventListener('pointerup', (evento) => { if (dentro && evento.pointerType !== 'mouse') setTimeout(esconderDica, 1500); });
});

// Painel Pagamento: o valor grande é o que está devido agora (negativo = pago adiantado), com
// quanto já foi pago hoje e o aviso amarelo se a leitura da InfinitePay falhou.
function exibirSalarioHoje() {
  // Barrinha do card de Salário no Início: quanto do devido de hoje já foi pago.
  const devidoComPagoHoje = salarioPagoHoje + Math.max(salarioSaldoAtual, 0);
  definirProgressoInicio('salario', devidoComPagoHoje > 0 ? salarioPagoHoje / devidoComPagoHoje : null);
  atualizarHojeInicio();
  // Dia todo pago: o destaque mostra o salário de hoje em verde com check (em vez de R$ 0,00).
  const comissaoHoje = round2(salarioLancamentosTodos
    .filter((lancamento) => lancamento.tipo === 'venda' && lancamento.data === hojeISO())
    .reduce((total, lancamento) => total + Number(lancamento.valor || 0), 0));
  const adiantado = salarioSaldoAtual < -0.005 ? Math.abs(salarioSaldoAtual) : 0;
  const quitadoHoje = salarioSaldoAtual <= 0.005 && salarioSaldoAtual >= -0.005 && comissaoHoje > 0;
  salarioHojeValorElemento.textContent = formatMoney(quitadoHoje ? comissaoHoje : salarioSaldoAtual);
  salarioHojeValorElemento.classList.toggle('valor-coberto', quitadoHoje);
  // Saldo negativo = pagamos mais do que as comissões (adiantado): o próprio valor fica vermelho, no
  // painel e no card do Início (que copia a classe), e não há subtítulo. Zero ou positivo não é vermelho.
  salarioHojeValorElemento.classList.toggle('negativo', adiantado > 0);
  salarioHojeAdiantadoElemento.hidden = true;
  // Só aparece quando a gerente devolveu algo hoje (Pix dela).
  salarioHojeDevolvidoElemento.textContent = `Devolvido Hoje: ${formatMoney(salarioDevolvidoHoje)}`;
  salarioHojeDevolvidoElemento.hidden = !(salarioDevolvidoHoje > 0);
  salarioHojeAvisoElemento.textContent = salarioAvisoSincronizacao;
  salarioHojeAvisoElemento.hidden = !salarioAvisoSincronizacao;
  // O devido à gerente entra na projeção de Contas a Pagar.
  atualizarAbatimentoInfinitepayContasPagar();
}

// Lê a InfinitePay e grava sozinho o que falta no Salário: os Pix enviados à gerente (pela Edge
// Function) e a venda de cada dia desde a última registrada. Depois recarrega o painel.
// Com falhaDoSaldo (a sessão já caiu no saldo), não chama a InfinitePay: só mostra o mesmo erro.
function sincronizarSalarioComInfinitepay(falhaDoSaldo = null) {
  salarioSincronizacaoAtual ||= (async () => {
    const hoje = hojeISO();
    // Sessão já caída no saldo: Vendas fica vermelho na hora, sem esperar os lançamentos.
    if (falhaDoSaldo) {
      salarioVendasHoje = falhaDoSaldo;
      exibirVendasHojeNoTopo();
    }
    const [pix, lidos, { data: pixNaoVenda }] = await Promise.all([
      falhaDoSaldo ?? lerExtratoInfinitepay(true),
      carregarLancamentosSalario(),
      supabase.from(FIADO_PIX_PENDENTES_TABELA).select('data, valor').eq('situacao', 'nao_venda'),
    ]);
    const avisos = [];
    // Primeira falha ({ estado, status }), para saber se vale a nova tentativa.
    let falha = pix?.estado !== 'ok' ? { estado: pix?.estado || 'erro', status: pix?.status } : null;
    if (pix?.estado !== 'ok') avisos.push(textoErroVendasInfinitepay(pix));
    if (lidos.error) return { ok: false, estado: 'erro' };
    // A mesma leitura do extrato pode ter abatido pagamentos do Empréstimo.
    if (pix?.emprestimo > 0) carregarContasPagar();
    // E pode ter lançado (ou deixado para confirmar) Pix das clientes do Fiado.
    if (pix?.fiado > 0) carregarFiado();
    // E trazer Pix ao dono do imóvel, que pagam o Aluguel em aberto com o Saldo.
    if (pix?.estado === 'ok' && await pagarAluguelComPix(pix.aluguel) > 0) {
      carregarContasPagar();
      carregarCaixaCasa();
    }
    // E as outras saídas (boletos pagos), que pagam as Contas a Pagar com o mesmo nome.
    if (pix?.estado === 'ok' && await pagarContasComExtrato(pix.saidas) > 0) carregarContasPagar();
    // Backend dono de Contas pelo extrato (ammi-db 20261214170917): ele já pagou e manda as listas vazias; só recarrega.
    if (pix?.contas > 0) {
      carregarContasPagar();
      carregarCaixaCasa();
    }
    // E os Pix recebidos, que pagam as vendas Pix do balcão que estão aguardando.
    if (pix?.estado === 'ok' && await conferirVendasDoBalcao('pix', pix.pix_recebidos, null, pix.balcao?.pagas) > 0) carregarVendasBalcao();
    // E o espelho das vendas da maquininha, que paga as vendas no cartão do balcão que aguardam.
    if (pix?.estado === 'ok' && await conferirCartaoDoBalcao() > 0) carregarVendasBalcao();
    // E dá baixa no estoque da InfinitePay das vendas do balcão já pagas.
    if (pix?.estado === 'ok') baixarEstoqueDoBalcao();
    // Sessão caída, bloqueio ou limite: as vendas dariam o mesmo erro, então nem são pedidas.
    // Sem o extrato, também não: sem ele não dá para tirar os Pix que não são venda (AMMI).
    const parar = pix?.estado !== 'ok';
    if (!parar) salarioForaDasVendas = somarPixNaoVenda(pix.fora_das_vendas || {}, pixNaoVenda || []);
    if (!parar) salarioExtrasDasVendas = pix.extras_das_vendas || {};
    if (parar) {
      salarioVendasHoje = pix;
      exibirVendasHojeNoTopo();
    }

    // Backend dono da venda do dia: ele já gravou e mandou o líquido de hoje; o app não grava (um escritor só).
    const peloBackend = parar ? null : vendasDoDiaPeloBackend(pix);
    if (peloBackend) {
      salarioVendasHoje = peloBackend;
      exibirVendasHojeNoTopo();
      if (peloBackend.estado !== 'ok') {
        falha ||= { estado: peloBackend.estado, status: peloBackend.status };
        avisos.push(textoErroVendasInfinitepay(peloBackend));
      }
    }
    const vendas = lidos.data.filter((lancamento) => lancamento.tipo === 'venda');
    const comissaoPorMes = somarComissoesPorMes(vendas);
    const diasParaSincronizar = parar || peloBackend ? [] : diasParaSincronizarVendas(vendas, hoje);
    // Dinheiro do carrinho que não está na InfinitePay soma às vendas do dia (e ao Salário).
    if (diasParaSincronizar.length) salarioDinheiroDoBalcao = await carregarDinheiroDoBalcao(dataAnteriorISO(diasParaSincronizar[0]));
    for (const data of diasParaSincronizar) {
      const lida = await lerVendasDoDiaInfinitepay(data);
      const resposta = lida?.estado === 'ok'
        ? { ...lida, liquido: round2(liquidoContadoDoDia(lida.liquido, salarioForaDasVendas, data, salarioExtrasDasVendas) + (salarioDinheiroDoBalcao[data] || 0)) }
        : lida;
      if (data === hoje) {
        salarioVendasHoje = resposta;
        exibirVendasHojeNoTopo();
      }
      if (resposta?.estado !== 'ok') {
        falha ||= { estado: resposta?.estado || 'erro', status: resposta?.status };
        avisos.push(textoErroVendasInfinitepay(resposta));
        break;
      }
      const mes = data.slice(0, 7);
      const linha = vendaAutomaticaDoDia(resposta.liquido, vendas.filter((venda) => venda.data === data), comissaoPorMes.get(mes) || 0, data, hoje);
      if (!linha) continue;
      const { error } = await supabase.from(SALARIO_TABELA).upsert(linha, { onConflict: 'origem' });
      if (error) {
        falha ||= { estado: 'erro' };
        avisos.push('Erro ao gravar as vendas do dia.');
        break;
      }
      // Atualiza a comissão do mês para o teto dos próximos dias.
      const anterior = vendas.find((venda) => venda.origem === linha.origem);
      comissaoPorMes.set(mes, round2((comissaoPorMes.get(mes) || 0) - Number(anterior?.valor || 0) + linha.valor));
    }
    salarioAvisoSincronizacao = avisoSincronizacaoSalario(avisos);
    await carregarSalario();
    // Só depois de gravar as vendas automáticas, para não perguntar de dias que já foram preenchidos.
    atualizarDiasSemVenda(salarioVendasHistoricas);
    return { ok: avisos.length === 0, ...falha };
  })().finally(() => { salarioSincronizacaoAtual = null; });
  return salarioSincronizacaoAtual;
}

// Grava a venda do dia (com a comissão) e o pagamento à gerente, numa só requisição (aviso de
// dias sem venda). Devolve a mensagem de erro, ou null se deu certo.
async function registrarPagamentoDoDia(vendaBase, data, valorPago, descricao) {
  const { comissao: comissaoJaNoMes, error: erroComissao } = await buscarComissaoDoMes(data);
  if (erroComissao) return 'Erro ao conferir a comissão do mês. Tente novamente.';
  const { error } = await supabase.from(SALARIO_TABELA).insert(lancamentosPagamentoDoDia(vendaBase, data, comissaoJaNoMes, valorPago, descricao));
  return error ? 'Erro ao salvar. Tente novamente.' : null;
}

// Lançamento manual no painel Pagamento: um pagamento ou desconto que não foi Pix (almoço, metrô...).
// Os Pix à gerente e as vendas entram sozinhos.
bloquearDuranteSubmit(salarioPagamentoFormularioElemento, async (e) => {
  e.preventDefault();
  salarioPagamentoErroElemento.hidden = true;

  const valor = parseMoney(salarioPagamentoValorCampo.value);
  if (!(valor > 0)) {
    salarioPagamentoErroElemento.textContent = 'Informe o valor pago.';
    salarioPagamentoErroElemento.hidden = false;
    return;
  }
  const data = salarioPagamentoDataCampo.value || hojeISO();
  const descricao = salarioPagamentoDescricaoCampo.value.trim() || DESCRICAO_PADRAO_DESCONTO_SALARIO;
  const { error } = await supabase.from(SALARIO_TABELA).insert({ tipo: 'pagamento', valor: round2(valor), data, descricao });
  if (error) {
    salarioPagamentoErroElemento.textContent = 'Erro ao salvar. Tente novamente.';
    salarioPagamentoErroElemento.hidden = false;
    return;
  }
  salarioPagamentoValorCampo.value = '';
  mostrarAviso('Salvo');
  salarioPagamentoDescricaoCampo.value = DESCRICAO_PADRAO_DESCONTO_SALARIO;
  await carregarSalario();
});

// Repetir Último: o último desconto lançado à mão (pagamento sem origem automática) vira um botão que
// preenche valor e descrição do formulário.
function ultimoDescontoManualSalario(lancamentos) {
  return ultimosLancamentosSalario(lancamentos.filter((lancamento) => lancamento.tipo === 'pagamento' && !lancamento.origem), 1)[0] ?? null;
}

let salarioUltimoDescontoManual = null;

function atualizarRepetirUltimoSalario(lancamentos) {
  const botao = document.getElementById('salario-repetir-ultimo');
  salarioUltimoDescontoManual = ultimoDescontoManualSalario(lancamentos);
  botao.hidden = !salarioUltimoDescontoManual;
  if (salarioUltimoDescontoManual) {
    botao.querySelector('.repetir-ultimo-texto').textContent = `${salarioUltimoDescontoManual.descricao} · ${formatMoney(Number(salarioUltimoDescontoManual.valor))}`;
    botao.title = `Repetir ${botao.querySelector('.repetir-ultimo-texto').textContent}`;
  }
}

document.getElementById('salario-repetir-ultimo').addEventListener('click', () => {
  if (!salarioUltimoDescontoManual) return;
  salarioPagamentoValorCampo.value = formatarValorCampo(salarioUltimoDescontoManual.valor);
  salarioPagamentoDescricaoCampo.value = salarioUltimoDescontoManual.descricao;
  salarioPagamentoDataCampo.value = hojeISO();
  salarioPagamentoValorCampo.focus();
});

// Limpar: esvazia valor e descrição e volta a data para hoje.
document.getElementById('salario-limpar').addEventListener('click', () => {
  document.getElementById('salario-pagamento-formulario').reset();
  salarioPagamentoDescricaoCampo.value = '';
  salarioPagamentoDataCampo.value = hojeISO();
  document.getElementById('salario-pagamento-erro').hidden = true;
  salarioPagamentoValorCampo.focus();
});

// Busca as vendas do dia mostrado no aviso e prepara o pagamento (pré-preenchido com o salário).
async function buscarVendasDoDiaEsquecido() {
  const data = diasSemVendaPendentes[0];
  vendaEsquecidaAtual = null;
  salarioAvisoDiasSemVendaPagamentoElemento.hidden = true;
  salarioAvisoDiasSemVendaVendasElemento.textContent = '';
  salarioAvisoDiasSemVendaSalvarElemento.disabled = true;
  salarioAvisoDiasSemVendaSalvarElemento.textContent = 'Buscando Vendas…';

  const resposta = await lerVendasDoDiaInfinitepay(data);
  if (diasSemVendaPendentes[0] !== data) return;
  salarioAvisoDiasSemVendaSalvarElemento.disabled = false;
  if (resposta?.estado !== 'ok') {
    salarioAvisoDiasSemVendaVendasElemento.textContent = textoErroVendasInfinitepay(resposta);
    salarioAvisoDiasSemVendaSalvarElemento.textContent = 'Buscar De Novo';
    return;
  }

  const dinheiro = (await carregarDinheiroDoBalcao(dataAnteriorISO(data)))[data] || 0;
  if (diasSemVendaPendentes[0] !== data) return;
  const liquido = round2(liquidoContadoDoDia(resposta.liquido, salarioForaDasVendas, data, salarioExtrasDasVendas) + dinheiro);
  vendaEsquecidaAtual = { data, liquido };
  if (liquido <= 0) {
    salarioAvisoDiasSemVendaVendasElemento.textContent = 'Sem Vendas Na InfinitePay';
    salarioAvisoDiasSemVendaSalvarElemento.textContent = 'Registrar Loja Fechada';
    return;
  }
  const salario = calcularComissao(liquido, salarioComissaoPorMes.get(data.slice(0, 7)) || 0, data);
  salarioAvisoDiasSemVendaVendasElemento.textContent = `Vendas ${formatMoney(liquido)} · Salário ${formatMoney(salario)}`;
  salarioAvisoDiasSemVendaValorCampo.value = formatarValorCampo(salario);
  salarioAvisoDiasSemVendaPagamentoElemento.hidden = false;
  atualizarRotuloBotaoSalvarVendaEsquecida();
}

function atualizarVendaEsquecidaAtual() {
  const data = diasSemVendaPendentes[0];
  if (!data) {
    salarioAvisoDiasSemVendaElemento.close();
    return;
  }

  const numeroAtual = totalDiasSemVenda - diasSemVendaPendentes.length + 1;
  salarioAvisoDiasSemVendaProgressoElemento.textContent = `Dia ${numeroAtual} De ${totalDiasSemVenda}`;
  salarioAvisoDiasSemVendaDataElemento.textContent = formatDataBR(data);
  salarioAvisoDiasSemVendaErroElemento.hidden = true;
  buscarVendasDoDiaEsquecido();
}

// O botão do aviso mostra quanto será registrado como pagamento.
function atualizarRotuloBotaoSalvarVendaEsquecida() {
  if (!vendaEsquecidaAtual || vendaEsquecidaAtual.liquido <= 0) return;
  const valor = parseMoney(salarioAvisoDiasSemVendaValorCampo.value);
  salarioAvisoDiasSemVendaSalvarElemento.textContent = valor > 0 ? `Registrar Pagamento — ${formatMoney(valor)}` : 'Registrar Sem Pagamento';
}

salarioAvisoDiasSemVendaValorCampo.addEventListener('input', atualizarRotuloBotaoSalvarVendaEsquecida);

// Guarda os dias úteis sem pagamento e mostra no sininho, sem abrir o aviso sozinho.
function atualizarDiasSemVenda(vendas) {
  diasSemVendaFaltantes = datasSemVendaEmDiasUteis(vendas, dataAnteriorISO(hojeISO()));
  atualizarPendencias('salario', pendenciasSalario(diasSemVendaFaltantes));
}

// Abre o aviso Pagamentos Não Registrados (pelo sininho), começando pelo dia mais antigo.
function abrirAvisoDiasSemVenda() {
  if (diasSemVendaFaltantes.length === 0) return;
  diasSemVendaPendentes = [...diasSemVendaFaltantes];
  totalDiasSemVenda = diasSemVendaPendentes.length;
  salarioAvisoDiasSemVendaElemento.showModal();
  atualizarVendaEsquecidaAtual();
}

salarioAvisoDiasSemVendaFecharElemento.addEventListener('click', () => salarioAvisoDiasSemVendaElemento.close());

bloquearDuranteSubmit(salarioAvisoDiasSemVendaFormularioElemento, async (e) => {
  e.preventDefault();
  salarioAvisoDiasSemVendaErroElemento.hidden = true;

  const data = diasSemVendaPendentes[0];
  if (vendaEsquecidaAtual?.data !== data) {
    await buscarVendasDoDiaEsquecido();
    return;
  }
  const vendaBase = vendaEsquecidaAtual.liquido;
  const valorPago = vendaBase > 0 ? parseMoney(salarioAvisoDiasSemVendaValorCampo.value) : 0;
  if (!valorVendaEsquecidaValido(valorPago)) {
    salarioAvisoDiasSemVendaErroElemento.textContent = 'Informe o valor pago, ou 0 se não pagou.';
    salarioAvisoDiasSemVendaErroElemento.hidden = false;
    return;
  }

  const erro = await registrarPagamentoDoDia(vendaBase, data, valorPago);
  if (erro) {
    salarioAvisoDiasSemVendaErroElemento.textContent = erro;
    salarioAvisoDiasSemVendaErroElemento.hidden = false;
    return;
  }

  diasSemVendaPendentes.shift();
  diasSemVendaFaltantes = [...diasSemVendaPendentes];
  atualizarPendencias('salario', pendenciasSalario(diasSemVendaFaltantes));
  atualizarVendaEsquecidaAtual();
  await carregarSalario();
});

async function carregarLancamentosSalario() {
  const tamanhoPagina = 1000;
  let inicio = 0;
  const lancamentos = [];

  while (true) {
    const { data, error } = await supabase
      .from(SALARIO_TABELA)
      .select('*')
      .order('id', { ascending: true })
      .range(inicio, inicio + tamanhoPagina - 1);

    if (error) return { error };

    lancamentos.push(...data);
    if (data.length < tamanhoPagina) return { data: lancamentos };
    inicio += tamanhoPagina;
  }
}

// Últimos lançamentos do Salário, do mais recente para o mais antigo, para a lista do painel.
function ultimosLancamentosSalario(lancamentos, quantidade = 50) {
  return [...lancamentos]
    .sort((a, b) => b.data.localeCompare(a.data) || String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, quantidade);
}

// Monta a lista "Últimos lançamentos" do painel do Salário.
function exibirListaSalario(lancamentos) {
  if (lancamentos.length === 0) {
    salarioListaLancamentosElemento.innerHTML = estadoVazio('salario');
    return;
  }
  salarioListaLancamentosElemento.innerHTML = lancamentos.map((l) => {
    // Venda e devolução somam ao devido; pagamento tira; troca não mexe.
    const positivo = l.tipo !== 'pagamento';
    const troca = l.tipo === 'troca';
    const sinal = troca ? '' : (positivo ? '+ ' : '- ');
    const desc = troca ? 'Troca'
      : l.tipo === 'venda'
        ? (l.descricao || `Comissão · Venda ${formatMoney(l.venda_base)}`)
        : (l.descricao || (l.tipo === 'devolucao' ? 'Devolução' : 'Pagamento'));
    // Pix recebido da gerente: seletor Devolução (soma ao devido) | Troca (não mexe), com o atual marcado.
    const alternar = podeAlternarTroca(l, hojeISO())
      ? `<span class="salario-troca-alternador" role="group" aria-label="Tipo Do Pix">${[['devolucao', 'Devolução'], ['troca', 'Troca']].map(([tipo, rotulo]) => {
        const ativo = (tipo === 'troca') === troca;
        return `<button type="button" class="salario-troca-botao${ativo ? ' ativo' : ''}" data-id="${l.id}" data-tipo="${tipo}"${ativo ? ' disabled aria-pressed="true"' : ' aria-pressed="false"'}>${rotulo}</button>`;
      }).join('')}</span>`
      : '';
    return `
      <li class="lancamento-item">
        <div class="lancamento-info">
          <span class="lancamento-desc">${desc}${marcaAutomatico(Boolean(l.origem))}</span>
          <span class="lancamento-data">${formatDataBR(l.data)}</span>
        </div>
        ${alternar}
        <span class="lancamento-valor ${troca ? '' : (positivo ? 'positivo' : 'negativo')}">${sinal}${formatMoney(l.valor)}</span>
        <button type="button" class="botao-icone salario-excluir-lancamento" data-id="${l.id}" aria-label="Excluir lançamento" title="Excluir lançamento">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          </svg>
        </button>
      </li>
    `;
  }).join('');
}

// Lê o histórico do Salário para o painel Pagamento (lista, saldo devido e o que já foi pago hoje)
// e o teto do mês.
async function carregarSalario() {
  salarioPagamentoDataCampo.value = salarioPagamentoDataCampo.value || hojeISO();
  carregarMetaVendas();
  const { data: lancamentos, error } = await carregarLancamentosSalario();
  if (error) {
    salarioListaLancamentosElemento.innerHTML = `<li class="estado-vazio">Erro ao carregar lançamentos.</li>`;
    return;
  }

  salarioComissaoPorMes = somarComissoesPorMes(lancamentos);
  salarioSaldoAtual = calcularSaldoSalario(lancamentos);
  salarioPagoHoje = totalPagoNoDia(lancamentos, hojeISO());
  salarioDevolvidoHoje = totalPagoNoDia(lancamentos, hojeISO(), 'devolucao');
  exibirListaSalario(ultimosLancamentosSalario(lancamentos));
  atualizarRepetirUltimoSalario(lancamentos);

  salarioLancamentosTodos = lancamentos;
  salarioVendasHistoricas = lancamentos.filter((lancamento) => lancamento.tipo === 'venda');
  desenharGraficoVendas();
  renderizarPrevisaoContas();
  renderizarSalarioDias(salarioPorDia(lancamentos), hojeISO());
  exibirSalarioHoje();
}

// Salário (comissão das vendas) somado por dia, do dia mais recente para trás.
function salarioPorDia(lancamentos) {
  const porDia = new Map();
  lancamentos.filter((item) => item.tipo === 'venda').forEach((item) => {
    porDia.set(item.data, round2((porDia.get(item.data) || 0) + Number(item.valor)));
  });
  return [...porDia.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([data, valor]) => ({ data, valor }));
}

// Ao lado do devido, a comissão de cada dia já fechado (Ontem, DD/MM), na faixa arrastável.
function renderizarSalarioDias(dias, hoje) {
  const faixa = document.getElementById('salario-dias');
  if (!faixa) return;
  const ontem = new Date(`${hoje}T12:00:00`);
  ontem.setDate(ontem.getDate() - 1);
  const ontemIso = `${ontem.getFullYear()}-${String(ontem.getMonth() + 1).padStart(2, '0')}-${String(ontem.getDate()).padStart(2, '0')}`;
  const rotulo = (data) => (data === hoje ? 'Hoje' : data === ontemIso ? 'Ontem' : formatDataBR(data).slice(0, 5));
  // Hoje ainda está correndo: a faixa começa em Ontem.
  // Só os últimos 7 dias (pedido do Victor): a faixa não carrega o histórico todo.
  // Dia com comissão zero não aparece no resumo.
  // Hoje fica de fora: já paga, ele aparece no destaque (verde); senão, ainda está correndo.
  faixa.innerHTML = dias.filter((dia) => dia.data < hoje && Math.abs(dia.valor) >= 0.005).slice(0, 7).map((dia) => `
    <span class="saldo-semana-item">
      <span class="saldo-valor-secundario">${formatMoney(dia.valor)}</span>
      <span class="saldo-rotulo">${rotulo(dia.data)}</span>
    </span>`).join('');
  esconderItensQueNaoCabem('salario-dias');
}

salarioListaLancamentosElemento.addEventListener('click', async (e) => {
  // Marca um Pix recebido da gerente como Troca ou Devolução. A sincronização não desfaz:
  // o extrato só grava Pix que ainda não estão na tabela.
  const alternar = e.target.closest('.salario-troca-botao');
  if (alternar) {
    alternar.disabled = true;
    const { error } = await supabase.from(SALARIO_TABELA).update({ tipo: alternar.dataset.tipo }).eq('id', alternar.dataset.id);
    if (error) {
      mostrarAvisoErro('Não foi possível alterar o lançamento.');
      alternar.disabled = false;
      return;
    }
    await carregarSalario();
    return;
  }
  const botao = e.target.closest('.salario-excluir-lancamento');
  if (!botao) return;
  // Lançamentos do Salário não têm vínculo com contas: excluir apaga só a linha.
  const lancamento = { id: botao.dataset.id };

  botao.disabled = true;
  // Sem pergunta: apaga e oferece Desfazer (recoloca a mesma linha, mesmo id).
  const { data: linha } = await supabase.from(SALARIO_TABELA).select('*').eq('id', lancamento.id).maybeSingle();
  const { error } = await excluirLancamentoFinanceiro(SALARIO_TABELA, lancamento);
  if (error) {
    mostrarAvisoErro('Não foi possível excluir o lançamento.');
    botao.disabled = false;
    return;
  }
  await Promise.all([carregarSalario(), carregarContasPagar(), carregarCaixaCasa()]);
  mostrarAviso('Lançamento Excluído', {
    desfazer: linha ? async () => {
      const { error: erroDesfazer } = await supabase.from(SALARIO_TABELA).insert(linha);
      if (erroDesfazer) mostrarAvisoErro('Não foi possível desfazer.');
      await Promise.all([carregarSalario(), carregarContasPagar(), carregarCaixaCasa()]);
    } : null,
  });
});

// ===================== CONTAS A PAGAR =====================

const contasPagarTotalMesPagoElemento = document.getElementById('contas-pagar-total-mes-pago');
const contasPagarTotalMesGeralElemento = document.getElementById('contas-pagar-total-mes-geral');
const contasPagarTotalSemanaAtualElemento = document.getElementById('contas-pagar-total-semana-atual');
// Valor bruto do primeiro card (atrasadas + semana), antes do desconto do Saldo InfinitePay.
let contasPagarTotalPrimeiroCard = null;
// Pendências do primeiro card ({ data, valor } já com o Caixa Casa no aluguel), para o check de contas cobertas.
let contasPagarPendenciasPrimeiroCard = [];
// Todas as ocorrências em aberto (vencidas e futuras), para achar a primeira sem dinheiro no Início.
let contasPagarPendenciasTodas = [];
// Valor bruto do segundo card, antes do desconto da sobra.
let contasPagarTotalSegundoCard = 0;
// Desktop: semanas da projeção depois da próxima ({ total, rotulo }) e a sobra que passou da Próxima Semana.
let contasPagarSemanasExtras = [];
let contasPagarSobraAposSegundoCard = 0;
// Total e quanto falta de Esta Semana e da Próxima (para a barrinha do card de Contas no Início).
let contasPagarCoberturaDuasPrimeiras = [];
let contasPagarCoberturaExtras = [];
const contasPagarTotalProximaSemanaElemento = document.getElementById('contas-pagar-total-proxima-semana');
const contasPagarRotuloSemanaAtualElemento = document.getElementById('contas-pagar-rotulo-semana-atual');
const contasPagarRotuloProximaSemanaElemento = document.getElementById('contas-pagar-rotulo-proxima-semana');
const contasPagarListaOcorrenciasElemento = document.getElementById('contas-pagar-lista-ocorrencias');
const contasPagarListaDividasElemento = document.getElementById('contas-pagar-lista-dividas');
const contasPagarListaSemanasFechadasElemento = document.getElementById('contas-pagar-lista-semanas-fechadas');
// As três listas têm as mesmas linhas e botões, então recebem os mesmos eventos.
const contasPagarListasComOcorrenciasElementos = [contasPagarListaOcorrenciasElemento, contasPagarListaDividasElemento, contasPagarListaSemanasFechadasElemento];
const contasPagarListaContasCadastradasElemento = document.getElementById('contas-pagar-lista-contas-cadastradas');
const contasPagarSelecaoBarraElemento = document.getElementById('contas-pagar-selecao-barra');
const contasPagarSelecaoResumoElemento = document.getElementById('contas-pagar-selecao-resumo');
const contasPagarSelecaoLimparElemento = document.getElementById('contas-pagar-selecao-limpar');
const contasPagarGruposAlteradosManualmente = new Map();
const contasPagarPagamentoJanelaElemento = document.getElementById('contas-pagar-pagamento-janela');
const contasPagarPagamentoTituloElemento = document.getElementById('contas-pagar-pagamento-titulo');
const contasPagarPagamentoResumoElemento = document.getElementById('contas-pagar-pagamento-resumo');
const contasPagarPagamentoFormularioElemento = document.getElementById('contas-pagar-pagamento-formulario');
const contasPagarPagamentoValorCampo = document.getElementById('contas-pagar-pagamento-valor');
const contasPagarPagamentoErroElemento = document.getElementById('contas-pagar-pagamento-erro');
const contasPagarPagamentoAvisoElemento = document.getElementById('contas-pagar-pagamento-aviso');
let emprestimoSaldoAtual = 0;
let robertaSaldoAtual = 0;
let contasPagarPagamentoPendente = null;
// Linhas da última carga, usadas pelo lápis para validar a data nova.
let contasPagarDadosCarregados = { contas: [], exdatesRows: [], parcelasRows: [], remarcacoesRows: [] };

aplicarMascaraMoney(contasPagarPagamentoValorCampo);
contasPagarPagamentoValorCampo.addEventListener('input', () => atualizarAvisoPagamentoConta());

function valorPagamentoContaValido(valor) {
  return Number.isFinite(valor) && round2(valor) > 0;
}

function atualizarAvisoPagamentoConta() {
  if (!contasPagarPagamentoPendente) return;
  const { valorTotal, valorJaPago } = contasPagarPagamentoPendente;
  const novoValor = calcularValorOcorrenciaAposPagamento(valorTotal, valorJaPago, parseMoney(contasPagarPagamentoValorCampo.value) || 0);
  contasPagarPagamentoAvisoElemento.hidden = novoValor === null;
  if (novoValor !== null) {
    contasPagarPagamentoAvisoElemento.textContent = `Acima do valor da conta: ela passa de ${formatMoney(valorTotal)} para ${formatMoney(novoValor)} e fica quitada.`;
  }
}

// Resolve com { valor, origem } ou null se o usuário cancelar.
function pedirPagamentoConta({ descricao, valorTotal, valorJaPago, origemPadrao }) {
  const valorRestante = calcularSaldoConta(valorTotal, valorJaPago);
  contasPagarPagamentoTituloElemento.textContent = descricao;
  contasPagarPagamentoResumoElemento.textContent = `Falta Pagar ${formatMoney(valorRestante)}`;
  contasPagarPagamentoValorCampo.value = valorRestante.toFixed(2).replace('.', ',');
  contasPagarPagamentoFormularioElemento.elements['contas-pagar-pagamento-origem'].value = origemPadrao;
  contasPagarPagamentoErroElemento.hidden = true;
  contasPagarPagamentoAvisoElemento.hidden = true;
  contasPagarPagamentoJanelaElemento.showModal();
  return new Promise((resolve) => {
    contasPagarPagamentoPendente = { resolve, valorTotal, valorJaPago };
  });
}

function concluirPagamentoConta(resultado) {
  const pendente = contasPagarPagamentoPendente;
  contasPagarPagamentoPendente = null;
  if (contasPagarPagamentoJanelaElemento.open) contasPagarPagamentoJanelaElemento.close();
  pendente?.resolve(resultado);
}

// Janela de valor com máscara, no lugar do prompt() do navegador.
const valorJanelaElemento = document.getElementById('valor-janela');
const valorJanelaTituloElemento = document.getElementById('valor-janela-titulo');
const valorJanelaRotuloElemento = document.getElementById('valor-janela-rotulo');
const valorJanelaCampo = document.getElementById('valor-janela-campo');
const valorJanelaErroElemento = document.getElementById('valor-janela-erro');
const valorJanelaDataOcorrenciaElemento = document.getElementById('valor-janela-data-ocorrencia');
const valorJanelaDataOcorrenciaCampo = document.getElementById('valor-janela-data-ocorrencia-campo');
let valorJanelaPendente = null;

aplicarMascaraMoney(valorJanelaCampo);

function valorInformadoValido(valor, permitirZero) {
  return Number.isFinite(valor) && (permitirZero ? valor >= 0 : round2(valor) > 0);
}

// Resolve com o número digitado ou null se cancelar. Com `dataInicial`, mostra também o campo
// de data (lápis de Contas a Pagar) e resolve com { valor, data };
// `validarData` devolve a mensagem de erro da data, ou null.
function pedirValor({ titulo, rotulo = 'Valor', valorInicial = null, permitirZero = false, dataInicial = null, validarData = null }) {
  valorJanelaTituloElemento.textContent = titulo;
  valorJanelaRotuloElemento.textContent = rotulo;
  valorJanelaCampo.value = valorInicial === null ? '' : formatarValorCampo(valorInicial);
  valorJanelaDataOcorrenciaElemento.hidden = dataInicial === null;
  valorJanelaDataOcorrenciaCampo.value = dataInicial ?? '';
  valorJanelaErroElemento.hidden = true;
  valorJanelaPendente = { resolve: null, permitirZero, pedeDataOcorrencia: dataInicial !== null, validarData };
  valorJanelaElemento.showModal();
  valorJanelaCampo.focus({ preventScroll: true });
  return new Promise((resolve) => {
    valorJanelaPendente.resolve = resolve;
  });
}

function concluirPedidoValor(resultado) {
  const pendente = valorJanelaPendente;
  valorJanelaPendente = null;
  if (valorJanelaElemento.open) valorJanelaElemento.close();
  pendente?.resolve(resultado);
}

document.getElementById('valor-janela-formulario').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!valorJanelaPendente) return;
  const valor = parseMoney(valorJanelaCampo.value);
  if (!valorInformadoValido(valor, valorJanelaPendente.permitirZero)) {
    valorJanelaErroElemento.textContent = valorJanelaPendente.permitirZero ? 'Informe um valor (pode ser 0,00).' : 'Informe um valor a partir de R$ 0,01.';
    valorJanelaErroElemento.hidden = false;
    return;
  }
  if (valorJanelaPendente.pedeDataOcorrencia) {
    const data = valorJanelaDataOcorrenciaCampo.value;
    const erroData = data ? valorJanelaPendente.validarData?.(data) : 'Informe a data.';
    if (erroData) {
      valorJanelaErroElemento.textContent = erroData;
      valorJanelaErroElemento.hidden = false;
      return;
    }
    concluirPedidoValor({ valor: round2(valor), data });
    return;
  }
  concluirPedidoValor(round2(valor));
});
document.getElementById('valor-janela-fechar').addEventListener('click', () => concluirPedidoValor(null));
valorJanelaElemento.addEventListener('close', () => concluirPedidoValor(null));

contasPagarPagamentoFormularioElemento.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!contasPagarPagamentoPendente) return;
  const valor = parseMoney(contasPagarPagamentoValorCampo.value);
  if (!valorPagamentoContaValido(valor)) {
    contasPagarPagamentoErroElemento.textContent = 'Informe um valor a partir de R$ 0,01.';
    contasPagarPagamentoErroElemento.hidden = false;
    return;
  }
  concluirPagamentoConta({ valor: round2(valor), origem: contasPagarPagamentoFormularioElemento.elements['contas-pagar-pagamento-origem'].value });
});
document.getElementById('contas-pagar-pagamento-fechar').addEventListener('click', () => concluirPagamentoConta(null));
contasPagarPagamentoJanelaElemento.addEventListener('close', () => concluirPagamentoConta(null));

function limparSelecaoContasPagar() {
  contasPagarOcorrenciasSelecionadas.clear();
  const barra = document.getElementById('contas-pagar-selecao-barra');
  if (barra) barra.hidden = true;
  contasPagarListasComOcorrenciasElementos.forEach((lista) => lista?.querySelectorAll('.contas-pagar-ocorrencia-selecionada')
    .forEach((item) => item.classList.remove('contas-pagar-ocorrencia-selecionada')));
}

function textoResumoSelecaoContasPagar(selecionadas) {
  const total = somarValoresSelecionados(selecionadas);
  return selecionadas.length === 1
    ? `Selecionada: ${selecionadas[0].nome} — ${formatMoney(total)}`
    : `${selecionadas.length} Itens — ${formatMoney(total)}`;
}

function atualizarBarraSelecaoContasPagar() {
  const selecionadas = [...contasPagarOcorrenciasSelecionadas.values()];
  contasPagarSelecaoBarraElemento.hidden = selecionadas.length === 0;
  if (selecionadas.length === 0) return;

  contasPagarSelecaoResumoElemento.textContent = textoResumoSelecaoContasPagar(selecionadas);
  contasPagarSelecaoLimparElemento.hidden = selecionadas.length < 2;
}

// Semana aberta ao carregar: a destacada como atual sempre; as outras só se
// tiverem pendência e forem do mês de hoje ou do seguinte. `mesesAbertos`
// são as chaves "ano-mes" desses dois meses (vazio = sem limite de mês).
function abrirGrupoPorPadrao(itens, ehSemanaAtual = false, grupo = null, mesesAbertos = []) {
  if (ehSemanaAtual) return true;
  if (grupo && mesesAbertos.length && !mesesAbertos.includes(`${grupo.ano}-${grupo.mes}`)) return false;
  return itens.some((item) => !item.paga);
}

// Chaves "ano-mes" do mês de hoje e do seguinte, que começam abertos nas Ocorrências.
function mesesAbertosPorPadraoContasPagar(hoje = hojeISO()) {
  const [ano, mes] = hoje.split('-').map(Number);
  return [`${ano}-${mes}`, mes === 12 ? `${ano + 1}-1` : `${ano}-${mes + 1}`];
}

// Semana já terminada (anterior à de hoje) com todas as ocorrências pagas: sai
// das Ocorrências e vai para "Semanas fechadas". Linhas de Empréstimo e Cartão
// não têm `paga`, então seguram a semana aberta.
function semanaFechadaContasPagar(grupo, hoje = hojeISO()) {
  const [ano, mes] = hoje.split('-').map(Number);
  const semana = semanaDoMes(hoje);
  const anterior = grupo.ano !== ano ? grupo.ano < ano
    : grupo.mes !== mes ? grupo.mes < mes
      : grupo.semana < semana;
  return anterior && grupo.itens.every((item) => item.paga);
}

// Junta as semanas fechadas (já ordenadas) por mês, para a seção "Semanas fechadas".
function agruparSemanasFechadasPorMes(grupos) {
  const meses = [];
  grupos.forEach((grupo) => {
    const ultimo = meses[meses.length - 1];
    if (ultimo && ultimo.ano === grupo.ano && ultimo.mes === grupo.mes) ultimo.semanas.push(grupo);
    else meses.push({ ano: grupo.ano, mes: grupo.mes, semanas: [grupo] });
  });
  return meses;
}

contasPagarListasComOcorrenciasElementos.forEach((lista) => lista.addEventListener('click', (e) => {
  const selecionarBotao = e.target.closest('.contas-pagar-selecionar-botao');
  if (selecionarBotao) {
    const chave = `${selecionarBotao.dataset.contaId}|${selecionarBotao.dataset.data}`;
    if (contasPagarOcorrenciasSelecionadas.has(chave)) {
      contasPagarOcorrenciasSelecionadas.delete(chave);
    } else {
      contasPagarOcorrenciasSelecionadas.set(chave, {
        nome: selecionarBotao.dataset.nome,
        valor: Number(selecionarBotao.dataset.valor),
      });
    }
    selecionarBotao.closest('.lancamento-item').classList.toggle('contas-pagar-ocorrencia-selecionada', contasPagarOcorrenciasSelecionadas.has(chave));
    atualizarBarraSelecaoContasPagar();
    return;
  }

  const summary = e.target.closest('summary');
  const details = summary?.parentElement;
  if (!details?.classList.contains('contas-pagar-grupo-details')) return;
  contasPagarGruposAlteradosManualmente.set(details.dataset.grupo, !details.open);
}));

contasPagarSelecaoLimparElemento.addEventListener('click', () => {
  limparSelecaoContasPagar();
});

const contasPagarFormularioElemento = document.getElementById('contas-pagar-formulario');
const contasPagarFormularioErroElemento = document.getElementById('contas-pagar-formulario-erro');
const contasPagarDescricaoCampo = document.getElementById('contas-pagar-descricao');
const contasPagarValorCampo = document.getElementById('contas-pagar-valor');
const contasPagarDataInicioCampo = document.getElementById('contas-pagar-data-inicio');
const contasPagarCampoDataUnicaElemento = document.getElementById('contas-pagar-campo-data-unica');
const contasPagarQuantidadeParcelasCampo = document.getElementById('contas-pagar-quantidade-parcelas');
const contasPagarDatasParcelasElemento = document.getElementById('contas-pagar-datas-parcelas');
aplicarMascaraMoney(contasPagarValorCampo);

// Modo escolhido no seletor ao lado do Valor: 'repetir', 'dividir' ou 'mensal'.
function modoContaPagar() {
  return document.querySelector('input[name="contas-pagar-valor-modo"]:checked').value;
}

// Ajusta o formulário ao modo: Mensal trava Parcelas em ∞ (só exibição) e usa uma data só;
// Repetir e Dividir liberam a quantidade e geram uma data por parcela.
function atualizarCamposTipoContaPagar() {
  const mensal = modoContaPagar() === 'mensal';
  const vinhaDoMensal = contasPagarQuantidadeParcelasCampo.readOnly;
  contasPagarCampoDataUnicaElemento.hidden = !mensal;
  contasPagarDataInicioCampo.required = mensal;
  contasPagarDatasParcelasElemento.hidden = mensal;
  contasPagarQuantidadeParcelasCampo.readOnly = mensal;
  if (mensal) {
    contasPagarQuantidadeParcelasCampo.value = '∞';
    contasPagarDatasParcelasElemento.innerHTML = '';
  } else if (vinhaDoMensal) {
    contasPagarQuantidadeParcelasCampo.value = '';
  }
}

document.querySelectorAll('input[name="contas-pagar-valor-modo"]').forEach((el) => {
  el.addEventListener('change', () => {
    atualizarCamposTipoContaPagar();
  });
});

contasPagarQuantidadeParcelasCampo.addEventListener('input', () => {
  if (contasPagarQuantidadeParcelasCampo.readOnly) return;
  contasPagarQuantidadeParcelasCampo.value = contasPagarQuantidadeParcelasCampo.value.replace(/\D/g, '');
  const qtde = limitarQuantidadeParcelas(contasPagarQuantidadeParcelasCampo.value);

  const existentes = contasPagarDatasParcelasElemento.querySelectorAll('input[type="date"]');
  if (qtde < existentes.length) {
    existentes.forEach((el, i) => { if (i >= qtde) el.closest('.campo-parcela').remove(); });
    return;
  }

  for (let i = existentes.length; i < qtde; i++) {
    const wrapper = document.createElement('div');
    wrapper.className = 'campo-parcela';
    wrapper.innerHTML = `
      <label>Data da parcela ${i + 1}</label>
      <input type="date" class="contas-pagar-data-parcela" required>
    `;
    contasPagarDatasParcelasElemento.appendChild(wrapper);
  }
});

function limitarQuantidadeParcelas(valor) {
  return Math.min(Number(valor) || 0, 24);
}

// "repetir": valor digitado se repete em cada parcela.
// "dividir": valor digitado é o total, dividido em partes iguais — o
// resto de centavos (por arredondamento) vai pra última parcela, pra
// soma bater exatamente com o total.
function calcularValoresParcelas(valor, qtde, modo) {
  if (modo === 'repetir') {
    return new Array(qtde).fill(round2(valor));
  }

  const partes = new Array(qtde).fill(round2(Math.floor((valor / qtde) * 100) / 100));
  const somaParcial = round2(partes.reduce((acc, v) => acc + v, 0));
  partes[qtde - 1] = round2(partes[qtde - 1] + (valor - somaParcial));
  return partes;
}

// Último dia válido do mês/ano para um dia_vencimento que pode não existir
// em todo mês (ex: dia 31 em abril vira 30).
function ultimoDiaDoMes(ano, mesIndex) {
  return new Date(ano, mesIndex + 1, 0).getDate();
}

// Monta a data de uma ocorrência mensal. Só a ocorrência é reduzida ao último
// dia do mês; o dia_vencimento da conta continua 31, então o mês seguinte
// de 31 dias volta a cair no dia 31.
function montarDataOcorrencia(ano, mesIndex, diaVencimento) {
  const dia = Math.min(diaVencimento, ultimoDiaDoMes(ano, mesIndex));
  const mm = String(mesIndex + 1).padStart(2, '0');
  const dd = String(dia).padStart(2, '0');
  return `${ano}-${mm}-${dd}`;
}

// Gera todas as datas de vencimento de uma conta recorrente, de
// data_inicio até `ate` (inclusive), pulando datas em exdates.
function gerarOcorrenciasRecorrenteAte(conta, exdates, ate) {
  const [anoIni, mesIni] = conta.data_inicio.split('-').map(Number);

  const ocorrencias = [];
  let ano = anoIni;
  let mesIndex = mesIni - 1;

  while (true) {
    const data = montarDataOcorrencia(ano, mesIndex, conta.dia_vencimento);
    if (data > ate) break;

    if (data >= conta.data_inicio && !exdates.has(data)) {
      ocorrencias.push(data);
    }

    mesIndex += 1;
    if (mesIndex > 11) {
      mesIndex = 0;
      ano += 1;
    }
  }

  return ocorrencias;
}

// Todas as ocorrências vencidas (< hoje) de uma conta recorrente, mais as
// próximas `qtdeFuturas` a partir de hoje (inclusive). As pagas permanecem
// visíveis para preservar o histórico e permitir desfazer uma baixa.
function gerarOcorrenciasRecorrenteParaExibir(conta, exdates, qtdeFuturas, hoje = hojeISO()) {
  const vencidas = gerarOcorrenciasRecorrenteAte(conta, exdates, hoje)
    .filter((data) => data < hoje);

  const futuras = [];
  const [anoIni, mesIni] = hoje.split('-').map(Number);
  let ano = anoIni;
  let mesIndex = mesIni - 1;

  while (futuras.length < qtdeFuturas) {
    const data = montarDataOcorrencia(ano, mesIndex, conta.dia_vencimento);
    if (data >= hoje && data >= conta.data_inicio && !exdates.has(data)) {
      futuras.push(data);
    }
    mesIndex += 1;
    if (mesIndex > 11) {
      mesIndex = 0;
      ano += 1;
    }
  }

  return [...vencidas, ...futuras];
}

// Ocorrências ainda em aberto das contas dadas, da mais antiga à mais nova: { contaId, tipo,
// descricao, extratoNome, valorEstimado, data, valorOcorrencia, valor } (valor = o que falta pagar).
function ocorrenciasAbertasContas(contas, exdatesRows, parcelasRows, pagos, ajustesRows, remarcacoesRows = []) {
  const pagamentosMap = new Map(pagos.map((pagamento) => [`${pagamento.conta_id}|${pagamento.data}`, pagamento]));
  const ajustesMap = new Map(ajustesRows.map((ajuste) => [`${ajuste.conta_id}|${ajuste.data}`, Number(ajuste.valor)]));
  const abertas = [];

  contas.forEach((conta) => {
    let ocorrencias;
    if (conta.tipo === 'parcelado') {
      ocorrencias = parcelasRows
        .filter((parcela) => parcela.conta_id === conta.id)
        .map((parcela) => ({ data: parcela.data, valor: Number(parcela.valor) }));
    } else {
      const exdates = new Set(
        exdatesRows.filter((exdate) => exdate.conta_id === conta.id).map((exdate) => exdate.data)
      );
      const datas = gerarOcorrenciasRecorrenteParaExibir(conta, exdates, pagos.length + 1);
      ocorrencias = aplicarRemarcacoesConta(conta.id, datas, remarcacoesRows)
        .map(({ data }) => ({
          data,
          valor: ajustesMap.get(`${conta.id}|${data}`) ?? Number(conta.valor),
        }));
    }

    ocorrencias.forEach((ocorrencia) => {
      const pagamento = pagamentosMap.get(`${conta.id}|${ocorrencia.data}`);
      const valorRestante = calcularSaldoConta(ocorrencia.valor, pagamento?.valor_pago);
      if (valorRestante > 0) {
        abertas.push({
          contaId: conta.id, tipo: conta.tipo, descricao: conta.descricao, extratoNome: conta.extrato_nome,
          valorEstimado: Boolean(conta.valor_estimado), data: ocorrencia.data, valorOcorrencia: ocorrencia.valor, valor: valorRestante,
        });
      }
    });
  });

  return abertas.sort((a, b) => a.data.localeCompare(b.data));
}

function encontrarPrimeiroAluguelAberto(contas, exdatesRows, parcelasRows, pagos, ajustesRows, remarcacoesRows = []) {
  const [primeiro] = ocorrenciasAbertasContas(contas.filter(ehAluguel), exdatesRows, parcelasRows, pagos, ajustesRows, remarcacoesRows);
  return primeiro ? { data: primeiro.data, valor: primeiro.valor, contaId: primeiro.contaId } : null;
}

// De onde saiu o que já foi pago numa ocorrência, ex.: "R$ 500,00 Caixa + R$ 350,00 Saldo".
// O que não veio do Caixa nem da Roberta é Saldo.
function textoOrigensPagamentoConta(valorPago, valorCaixa, valorRoberta) {
  const saldo = round2(valorPago - valorCaixa - valorRoberta);
  return [[valorCaixa, 'Caixa'], [valorRoberta, 'Roberta'], [saldo, 'Saldo']]
    .filter(([valor]) => valor > 0)
    .map(([valor, nome]) => `${formatMoney(valor)} ${nome}`)
    .join(' + ');
}

// Linha de pagamento do aluguel em aberto depois de um Pix ao dono do imóvel, pago com o Saldo.
// O Pix entra só até o que falta: o que passar disso não muda o valor do aluguel.
function pagamentoAluguelComPix(aluguelAberto, pagamentoAnterior, valorPix) {
  const anterior = {
    valorPago: Number(pagamentoAnterior?.valor_pago || 0),
    valorCaixa: Number(pagamentoAnterior?.valor_caixa || 0),
    valorRoberta: Number(pagamentoAnterior?.valor_roberta || 0),
  };
  const novo = calcularNovoPagamentoConta(anterior, round2(Math.min(valorPix, aluguelAberto.valor)), 'proprio');
  return dadosPagamentoConta(aluguelAberto.contaId, aluguelAberto.data, novo.valorPago, novo.valorCaixa, novo.valorRoberta);
}

// Um Pix ao dono do imóvel só paga o aluguel em aberto que vence até 10 dias depois dele (ou já
// venceu). Assim, um Pix de um aluguel já marcado à mão não paga o do mês seguinte.
const ALUGUEL_PIX_DIAS_ANTES = 10;
function aluguelAceitaPix(aluguelAberto, dataPix) {
  if (!aluguelAberto) return false;
  return (Date.parse(aluguelAberto.data) - Date.parse(dataPix)) / 86_400_000 <= ALUGUEL_PIX_DIAS_ANTES;
}

// Paga o primeiro Aluguel em aberto com cada Pix novo enviado ao dono do imóvel (lido do extrato).
// Cada Pix entra uma vez só: o id fica em contas_pagar_pix_aluguel, mesmo se o pagamento for
// desmarcado depois. Devolve quantos Pix foram usados.
async function pagarAluguelComPix(pixAluguel) {
  if (!pixAluguel?.length) return 0;
  const { data: vistos, error: erroVistos } = await supabase.from(CONTAS_PAGAR_PIX_ALUGUEL_TABELA)
    .select('id').in('id', pixAluguel.map((pix) => pix.id));
  if (erroVistos) return 0;
  const idsVistos = new Set(vistos.map((linha) => linha.id));
  let usados = 0;
  for (const pix of pixAluguel.filter((item) => !idsVistos.has(item.id))) {
    const leituras = await Promise.all([
      supabase.from(CONTAS_PAGAR_TABELA).select('*'),
      supabase.from(CONTAS_PAGAR_EXDATES_TABELA).select('*'),
      supabase.from(CONTAS_PAGAR_PARCELAS_TABELA).select('*'),
      supabase.from(CONTAS_PAGAR_PAGAMENTOS_TABELA).select('*'),
      supabase.from(CONTAS_PAGAR_AJUSTES_TABELA).select('*'),
      supabase.from(CONTAS_PAGAR_REMARCACOES_TABELA).select('*'),
    ]);
    if (leituras.some((leitura) => leitura.error)) return usados;
    const [contas, exdates, parcelas, pagos, ajustes, remarcacoes] = leituras.map((leitura) => leitura.data);
    const encontrado = encontrarPrimeiroAluguelAberto(contas, exdates, parcelas, pagos, ajustes, remarcacoes);
    const aberto = aluguelAceitaPix(encontrado, pix.data) ? encontrado : null;
    // Marca o Pix antes de pagar: se outro aparelho já marcou, não volta nenhuma linha e ele é pulado.
    // Sem aluguel que aceite o Pix, ele fica marcado sem conta, para não ser conferido de novo.
    const { data: marcado, error: erroMarcar } = await supabase.from(CONTAS_PAGAR_PIX_ALUGUEL_TABELA)
      .upsert({ id: pix.id, conta_id: aberto?.contaId ?? null, data: aberto?.data ?? null, valor: pix.valor }, { onConflict: 'id', ignoreDuplicates: true })
      .select('id');
    if (erroMarcar) return usados;
    if (!marcado.length || !aberto) continue;
    const anterior = pagos.find((pagamento) => pagamento.conta_id === aberto.contaId && pagamento.data === aberto.data);
    const { error: erroPagar } = await supabase.from(CONTAS_PAGAR_PAGAMENTOS_TABELA)
      .upsert(pagamentoAluguelComPix(aberto, anterior, pix.valor));
    if (erroPagar) {
      await supabase.from(CONTAS_PAGAR_PIX_ALUGUEL_TABELA).delete().eq('id', pix.id);
      return usados;
    }
    usados += 1;
  }
  return usados;
}

// Uma saída do extrato (boleto pago etc.) paga a conta cujo nome aparece no título, se o valor
// bater com o que falta com até R$ 3 de diferença (pedido do Victor, 08/12/2026). Como no
// Aluguel, só vale para ocorrência vencida ou que vence até 10 dias depois da saída.
const CONTAS_PAGAR_EXTRATO_TOLERANCIA = 3;
const CONTAS_PAGAR_EXTRATO_DIAS_ANTES = 10;

// Texto sem acento, em minúsculas, só com letras e números separados por espaço simples.
function normalizarNomeContaExtrato(texto) {
  return String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

// Diz se o nome da conta aparece como palavra inteira no título do extrato.
// Ex.: "Junco" casa com "JUNCO-INDUSTRIA E COMERCIO LTDA".
function contaApareceNoTituloExtrato(descricao, titulo) {
  const nome = normalizarNomeContaExtrato(descricao);
  return Boolean(nome) && ` ${normalizarNomeContaExtrato(titulo)} `.includes(` ${nome} `);
}

// Primeira ocorrência em aberto que a saída paga (nome da conta ou um dos nomes do De/Para,
// separados por ";", no título, valor
// dentro da tolerância, data até 10 dias depois da saída), ou null. Conta de valor estimado
// (Luz) ignora valor e data: o extrato traz o valor real. O Aluguel fica de fora: ele tem o Pix próprio.
function ocorrenciaPagaPelaSaida(abertas, saida) {
  return abertas.find((ocorrencia) => !ehAluguel(ocorrencia)
    && [ocorrencia.descricao, ...String(ocorrencia.extratoNome ?? '').split(';')]
      .some((nome) => contaApareceNoTituloExtrato(nome, saida.titulo))
    && (ocorrencia.valorEstimado
      || (Math.abs(round2(saida.valor - ocorrencia.valor)) <= CONTAS_PAGAR_EXTRATO_TOLERANCIA
        && (Date.parse(ocorrencia.data) - Date.parse(saida.data)) / 86_400_000 <= CONTAS_PAGAR_EXTRATO_DIAS_ANTES))) ?? null;
}

// Pagamento (com o Saldo) da ocorrência pela saída do extrato. Se o valor pago diferiu do que
// faltava, valorOcorrencia traz o novo valor da ocorrência, para ela ficar quitada; senão é null.
function pagamentoContaPelaSaida(ocorrencia, pagamentoAnterior, valorSaida) {
  const anterior = {
    valorPago: Number(pagamentoAnterior?.valor_pago || 0),
    valorCaixa: Number(pagamentoAnterior?.valor_caixa || 0),
    valorRoberta: Number(pagamentoAnterior?.valor_roberta || 0),
  };
  const novo = calcularNovoPagamentoConta(anterior, round2(valorSaida), 'proprio');
  return {
    pagamento: dadosPagamentoConta(ocorrencia.contaId, ocorrencia.data, novo.valorPago, novo.valorCaixa, novo.valorRoberta),
    valorOcorrencia: round2(valorSaida) === ocorrencia.valor ? null : round2(ocorrencia.valorOcorrencia - ocorrencia.valor + valorSaida),
  };
}

// Paga as Contas a Pagar com as saídas novas do extrato (lidas pela Edge Function). Cada saída
// entra uma vez só: o id fica em contas_pagar_extrato, mesmo sem conta que case (conta nula) ou
// se o pagamento for desmarcado depois. Devolve quantas contas foram pagas.
async function pagarContasComExtrato(saidas) {
  if (!saidas?.length) return 0;
  const { data: vistas, error: erroVistas } = await supabase.from(CONTAS_PAGAR_EXTRATO_TABELA)
    .select('id').in('id', saidas.map((saida) => saida.id));
  if (erroVistas) return 0;
  const idsVistos = new Set(vistas.map((linha) => linha.id));
  const novas = saidas.filter((saida) => !idsVistos.has(saida.id));
  if (!novas.length) return 0;

  const leituras = await Promise.all([
    supabase.from(CONTAS_PAGAR_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_EXDATES_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_PARCELAS_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_PAGAMENTOS_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_AJUSTES_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_REMARCACOES_TABELA).select('*'),
  ]);
  if (leituras.some((leitura) => leitura.error)) return 0;
  const [contas, exdates, parcelas, pagos, ajustes, remarcacoes] = leituras.map((leitura) => leitura.data);
  let abertas = ocorrenciasAbertasContas(contas, exdates, parcelas, pagos, ajustes, remarcacoes);
  let pagas = 0;
  for (const saida of novas) {
    const ocorrencia = ocorrenciaPagaPelaSaida(abertas, saida);
    // Marca a saída antes de pagar: se outro aparelho já marcou, não volta nenhuma linha e ela é pulada.
    const { data: marcada, error: erroMarcar } = await supabase.from(CONTAS_PAGAR_EXTRATO_TABELA)
      .upsert({ id: saida.id, conta_id: ocorrencia?.contaId ?? null, data: ocorrencia?.data ?? null, valor: saida.valor, titulo: saida.titulo }, { onConflict: 'id', ignoreDuplicates: true })
      .select('id');
    if (erroMarcar) return pagas;
    if (!marcada.length || !ocorrencia) continue;
    const anterior = pagos.find((pagamento) => pagamento.conta_id === ocorrencia.contaId && pagamento.data === ocorrencia.data);
    const { pagamento, valorOcorrencia } = pagamentoContaPelaSaida(ocorrencia, anterior, saida.valor);
    const erroValor = valorOcorrencia === null ? null
      : (await gravarValorOcorrencia(ocorrencia.contaId, ocorrencia.data, ocorrencia.tipo, valorOcorrencia)).error;
    const erroPagar = erroValor ?? (await supabase.from(CONTAS_PAGAR_PAGAMENTOS_TABELA).upsert(pagamento)).error;
    if (erroPagar) {
      await supabase.from(CONTAS_PAGAR_EXTRATO_TABELA).delete().eq('id', saida.id);
      return pagas;
    }
    // A ocorrência paga sai da lista, para a próxima saída igual pagar a seguinte.
    abertas = abertas.filter((aberta) => aberta !== ocorrencia);
    pagas += 1;
  }
  return pagas;
}

async function carregarContasPagar() {
  contasPagarDataInicioCampo.value = contasPagarDataInicioCampo.value || hojeISO();

  const [
    { data: contas, error: errContas },
    { data: exdatesRows, error: errEx },
    { data: parcelasRows, error: errParc },
    { data: pagos, error: errPag },
    { data: ajustesRows, error: errAjustes },
    { data: remarcacoesRows, error: errRemarcacoes },
    { data: caixaRows, error: errCaixa },
    { data: emprestimoRows, error: errEmprestimo },
    { data: robertaRows, error: errRoberta },
    { data: extratoRows },
    { data: pixAluguelRows },
    { data: simulacaoLinha, error: errSimulacao },
  ] = await Promise.all([
    supabase.from(CONTAS_PAGAR_TABELA).select('*').order('data_inicio', { ascending: true }),
    supabase.from(CONTAS_PAGAR_EXDATES_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_PARCELAS_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_PAGAMENTOS_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_AJUSTES_TABELA).select('*'),
    supabase.from(CONTAS_PAGAR_REMARCACOES_TABELA).select('*'),
    supabase.from(CAIXA_CASA_TABELA).select('tipo, valor'),
    supabase.from(EMPRESTIMO_TABLE).select('*').order('data', { ascending: false }).order('created_at', { ascending: false }),
    supabase.from(ROBERTA_TABLE).select('*').order('data', { ascending: false }).order('created_at', { ascending: false }),
    // Ocorrências pagas sozinhas pelo extrato (ganham o ✓). Sem a migration 035, só não aparece o ✓.
    supabase.from(CONTAS_PAGAR_EXTRATO_TABELA).select('conta_id, data').not('conta_id', 'is', null),
    // Aluguel pago pelo Pix ao dono do imóvel também ganha o ✓.
    supabase.from(CONTAS_PAGAR_PIX_ALUGUEL_TABELA).select('conta_id, data').not('conta_id', 'is', null),
    // Simulação de compra (migration 040). Sem a tabela, fica só a cópia do aparelho.
    supabase.from('contas_simulacao').select('ligada, parcelas').eq('id', 1).maybeSingle(),
  ]);
  if (!errSimulacao) sincronizarSimulacaoCompraComBanco(simulacaoLinha);
  const pagasPeloExtrato = new Set([...(extratoRows ?? []), ...(pixAluguelRows ?? [])].map((linha) => `${linha.conta_id}|${linha.data}`));

  if (errContas || errEx || errParc || errPag || errAjustes || errRemarcacoes || errCaixa || errEmprestimo || errRoberta) {
    contasPagarListaOcorrenciasElemento.innerHTML = `<li class="estado-vazio">${errEmprestimo ? 'Aplique a migration 012 para habilitar o Empréstimo.' : errRoberta ? 'Aplique a migration 014 para habilitar o Dinheiro Roberta.' : errRemarcacoes ? 'Aplique a migration 024 para habilitar a mudança de data.' : 'Erro ao carregar contas a pagar.'}</li>`;
    contasPagarListaDividasElemento.innerHTML = '';
    contasPagarListaSemanasFechadasElemento.innerHTML = '';
    contasPagarListaContasCadastradasElemento.innerHTML = '';
    return;
  }

  const ajustesMap = new Map(ajustesRows.map((a) => [`${a.conta_id}|${a.data}`, Number(a.valor)]));
  contasPagarDadosCarregados = { contas, exdatesRows, parcelasRows, remarcacoesRows };

  const pagamentosMap = new Map(pagos.map((p) => [`${p.conta_id}|${p.data}`, p]));
  const emprestimo = calcularSaldoEmprestimo(emprestimoRows);
  emprestimoSaldoAtual = emprestimo.saldo;
  // Cartão: só leitura, vem da InfinitePay (leitura nova ou a última guardada).
  const cartaoInfinitepay = typeof infinitepayCartaoAtual?.valor === 'number' ? infinitepayCartaoAtual : null;
  robertaSaldoAtual = calcularSaldoDivida(robertaRows);
  const emprestimoHtml = renderizarEmprestimo(emprestimoRows, emprestimoSaldoAtual, emprestimo.juros);
  const cartaoCreditoHtml = renderizarCartaoCredito(infinitepayCartaoAtual);
  const robertaHtml = renderizarRoberta(robertaRows, robertaSaldoAtual);
  contasPagarListaDividasElemento.innerHTML = cartaoCreditoHtml + emprestimoHtml + robertaHtml;
  const saldoCaixa = calcularSaldoCaixa(caixaRows);
  const aluguelAbertoCaixa = encontrarPrimeiroAluguelAberto(contas, exdatesRows, parcelasRows, pagos, ajustesRows, remarcacoesRows);
  exibirSaldoAposAluguelCaixaCasa(saldoCaixa, aluguelAbertoCaixa?.valor);
  caixaCasaSaldoTotalElemento.textContent = formatMoney(saldoCaixa);
  caixaCasaSaldoTotalElemento.classList.toggle('negativo', saldoCaixa < 0);

  if (contas.length === 0) {
    contasPagarListaOcorrenciasElemento.innerHTML = estadoVazio('contas');
    contasPagarListaSemanasFechadasElemento.innerHTML = estadoVazio('semanas');
    contasPagarListaContasCadastradasElemento.innerHTML = estadoVazio('contas');
    contasPagarTotalMesPagoElemento.textContent = formatMoney(0);
    contasPagarTotalMesGeralElemento.textContent = formatMoney(0);
    contasPagarTotalSemanaAtualElemento.textContent = formatMoney(0);
    contasPagarTotalPrimeiroCard = 0;
    contasPagarPendenciasPrimeiroCard = [];
    contasPagarPendenciasTodas = [];
    contasPagarTotalSegundoCard = 0;
    contasPagarSemanasExtras = [];
    atualizarAbatimentoInfinitepayContasPagar();
    contasPagarRotuloSemanaAtualElemento.textContent = 'Esta Semana';
    contasPagarRotuloProximaSemanaElemento.textContent = 'Próxima Semana';
    return;
  }

  const hoje = hojeISO();
  const mesAtual = hoje.slice(0, 7);
  const ocorrenciasParaExibir = [];

  contas.forEach((conta) => {
    let ocorrencias;

    if (conta.tipo === 'parcelado') {
      ocorrencias = parcelasRows
        .filter((p) => p.conta_id === conta.id)
        .map((p) => ({ data: p.data, dataOriginal: p.data, valor: Number(p.valor) }));
    } else {
      const exdatesDaConta = new Set(
        exdatesRows.filter((e) => e.conta_id === conta.id).map((e) => e.data)
      );
      const datas = gerarOcorrenciasRecorrenteParaExibir(conta, exdatesDaConta, 3);
      ocorrencias = aplicarRemarcacoesConta(conta.id, datas, remarcacoesRows)
        .map(({ data, dataOriginal }) => ({
          data,
          dataOriginal,
          valor: ajustesMap.get(`${conta.id}|${data}`) ?? Number(conta.valor),
        }));
    }

    ocorrencias.forEach(({ data, dataOriginal, valor }) => {
      const valorOriginal = valor;
      const chave = `${conta.id}|${data}`;
      const pagamento = pagamentosMap.get(chave);
      const valorPago = limitarValorPagoConta(pagamento?.valor_pago, valorOriginal);
      const valorRestante = calcularSaldoConta(valorOriginal, valorPago);
      const paga = valorRestante === 0;
      const atrasada = data < hoje && !paga;
      ocorrenciasParaExibir.push({
        conta,
        data,
        dataOriginal,
        valor: valorRestante,
        valorOriginal,
        valorPago,
        valorCaixaPago: Number(pagamento?.valor_caixa || 0),
        valorRobertaPago: Number(pagamento?.valor_roberta || 0),
        paga,
        atrasada,
      });
    });
  });

  ocorrenciasParaExibir.sort((a, b) => a.data.localeCompare(b.data));

  const primeiroAluguelAberto = ocorrenciasParaExibir.find((ocorrencia) => {
    return !ocorrencia.paga && ehAluguel(ocorrencia.conta);
  });
  if (primeiroAluguelAberto && saldoCaixa > 0) {
    primeiroAluguelAberto.abatimentoCaixa = calcularAbatimentoAluguel(saldoCaixa, primeiroAluguelAberto.valor);
  }

  const ocorrenciasMesAtual = ocorrenciasParaExibir.filter((ocorrencia) => ocorrencia.data.slice(0, 7) === mesAtual);
  const totalMesPago = ocorrenciasMesAtual.reduce((acc, ocorrencia) => acc + ocorrencia.valorPago, 0);
  const totalMesNaoPago = ocorrenciasMesAtual
    .filter((ocorrencia) => !ocorrencia.paga)
    .reduce((acc, ocorrencia) => acc + valorExibidoOcorrencia(ocorrencia), 0);

  const totalMesGeral = round2(totalMesPago + totalMesNaoPago);
  contasPagarTotalMesPagoElemento.textContent = formatMoney(totalMesPago);
  contasPagarTotalMesGeralElemento.textContent = formatMoney(totalMesGeral);

  // Empréstimo e Cartão entram na lista de semanas e nos dois cards, mas não
  // no resumo do mês.
  let ocorrenciasResumoSemanal = ocorrenciasParaExibir.concat(pendenciasDividasNoResumoSemanal({
    emprestimoLancamentos: emprestimoRows,
    emprestimoSaldo: emprestimoSaldoAtual,
    cartao: cartaoInfinitepay,
    hoje,
  })).sort((a, b) => a.data.localeCompare(b.data));
  atualizarPendencias('contas-pagar', pendenciasContasPagar(ocorrenciasResumoSemanal, emprestimoRows, hoje));
  renderizarCalendarioContas(ocorrenciasResumoSemanal, hoje);
  // Simulação de compra ligada: os boletos entram nas semanas e nos cards, mas não no sininho, no calendário nem no CSV.
  ocorrenciasResumoSemanal = ocorrenciasResumoSemanal
    .concat(ocorrenciasSimulacaoCompra(simulacaoCompra, hoje))
    .sort((a, b) => a.data.localeCompare(b.data));
  const gruposSemanaTodos = agruparPorSemana(ocorrenciasResumoSemanal);

  function totalPendenteDaSemana(ano, mes, semana) {
    const grupo = gruposSemanaTodos.find((g) => g.ano === ano && g.mes === mes && g.semana === semana);
    if (!grupo) return null;
    const pendentes = grupo.itens.filter(entraNoResumoSemanal);
    if (pendentes.length === 0) return null;
    return pendentes.reduce((acc, i) => acc + valorExibidoOcorrencia(i), 0);
  }

  // Acha a primeira semana (a partir de `dataRef`, que já está `saltos`
  // semanas à frente de hoje) que ainda tem alguma ocorrência não paga. Se
  // a semana já está toda paga (ou vazia), avança semana a semana até
  // achar uma com pendência — sem limite.
  function acharSemanaComPendencia(dataRef, saltos) {
    const datasPendentes = ocorrenciasResumoSemanal
      .filter(entraNoResumoSemanal)
      .map((ocorrencia) => ocorrencia.data)
      .sort();
    const ultimaDataPendente = datasPendentes[datasPendentes.length - 1];

    while (true) {
      const [ano, mes] = dataRef.split('-').map(Number);
      const semana = semanaDoMes(dataRef);
      const total = totalPendenteDaSemana(ano, mes, semana);

      if (total !== null) {
        return { ano, mes, semana, dataRef, saltos, total };
      }

      if (!ultimaDataPendente || dataRef > ultimaDataPendente) {
        return { ano, mes, semana, dataRef, saltos, total: 0 };
      }

      dataRef = chaveSemanaSeguinte(dataRef).data;
      saltos += 1;
    }
  }

  // Primeiro dia (domingo) da semana da data, em DD/MM/AAAA.
  function inicioSemanaBR(isoData) {
    const [ano, mes, dia] = isoData.split('-').map(Number);
    const domingo = new Date(ano, mes - 1, dia - new Date(ano, mes - 1, dia).getDay());
    return `${String(domingo.getDate()).padStart(2, '0')}/${String(domingo.getMonth() + 1).padStart(2, '0')}/${domingo.getFullYear()}`;
  }
  // Semanas a partir de 2 à frente aparecem pela data ("Semana 28/12"); a distância
  // ("Em 3 Semanas") fica na dica ao passar o mouse. Esta Semana e Próxima Semana seguem com o nome.
  // Sem o ano, no celular e no PC: "Semana 28/12" (regra do Victor).
  const rotuloSemana = (semana) => (semana.saltos >= 2 ? `Semana ${inicioSemanaBR(semana.dataRef).slice(0, 5)}` : rotuloDistanciaSemana(semana.saltos));
  const dicaSemana = (semana) => (semana.saltos >= 2 ? rotuloDistanciaSemana(semana.saltos) : semana.saltos === 1 ? `A Partir De ${inicioSemanaBR(semana.dataRef)}` : '');

  function rotuloDistanciaSemana(saltos) {
    if (saltos === 0) return 'Esta Semana';
    if (saltos === 1) return 'Próxima Semana';
    return `Em ${saltos} Semanas`;
  }

  const semanaAtual = acharSemanaComPendencia(hoje, 0);
  const proximaSemana = acharSemanaComPendencia(chaveSemanaSeguinte(semanaAtual.dataRef).data, semanaAtual.saltos + 1);
  const totalAtrasadas = totalAtrasadasNoResumoSemanal(ocorrenciasResumoSemanal, hoje);

  const grupoPrimeiroCard = gruposSemanaTodos.find((g) => g.ano === semanaAtual.ano && g.mes === semanaAtual.mes && g.semana === semanaAtual.semana);
  contasPagarPendenciasPrimeiroCard = pendenciasPrimeiroCardContasPagar(ocorrenciasResumoSemanal, grupoPrimeiroCard?.itens ?? [], hoje);
  contasPagarPendenciasTodas = pendenciasPrimeiroCardContasPagar(ocorrenciasResumoSemanal, ocorrenciasResumoSemanal, hoje);
  contasPagarTotalPrimeiroCard = round2(contasPagarPendenciasPrimeiroCard.reduce((total, pendencia) => total + pendencia.valor, 0));
  contasPagarTotalSegundoCard = round2(proximaSemana.total);
  atualizarAbatimentoInfinitepayContasPagar();
  contasPagarRotuloSemanaAtualElemento.textContent = totalAtrasadas > 0
    ? `Atrasadas + ${rotuloSemana(semanaAtual)}`
    : rotuloSemana(semanaAtual);
  contasPagarRotuloProximaSemanaElemento.textContent = rotuloSemana(proximaSemana);
  contasPagarRotuloSemanaAtualElemento.title = dicaSemana(semanaAtual);
  contasPagarRotuloProximaSemanaElemento.title = dicaSemana(proximaSemana);

  // Projeção das semanas seguintes com conta, depois da próxima (até 13 semanas à frente, uns 3 meses), numa faixa que se arrasta.
  const semanasExtras = [];
  let semanaAnterior = proximaSemana;
  while (semanasExtras.length < 26 && semanaAnterior.total > 0) {
    const seguinte = acharSemanaComPendencia(chaveSemanaSeguinte(semanaAnterior.dataRef).data, semanaAnterior.saltos + 1);
    // Só até daqui 13 semanas: cobre uma simulação de 30/60/90 dias (pedido do Victor; antes eram 8).
    if (seguinte.total <= 0 || seguinte.saltos > 13) break;
    semanasExtras.push(seguinte);
    semanaAnterior = seguinte;
  }
  contasPagarSemanasExtras = semanasExtras.map((semana) => ({ total: round2(semana.total), rotulo: rotuloSemana(semana), dica: dicaSemana(semana), domingo: domingoDaSemanaISO(semana.dataRef) }));
  contasPagarDomingosCards = [domingoDaSemanaISO(semanaAtual.dataRef), domingoDaSemanaISO(proximaSemana.dataRef)];
  renderizarSemanasExtrasContasPagar();

  const anoHoje = semanaAtual.ano;
  const mesHoje = semanaAtual.mes;
  const semanaHoje = semanaAtual.semana;

  function ehGrupoDaSemanaAtual(grupo) {
    return grupo.ano === anoHoje && grupo.mes === mesHoje && grupo.semana === semanaHoje;
  }

  function renderizarItemOcorrencia(ocorrencia) {
    const { conta, data, dataOriginal, valor, valorOriginal, valorPago, valorCaixaPago, valorRobertaPago, paga, atrasada } = ocorrencia;
    const valorExibido = valorExibidoOcorrencia(ocorrencia);
    const parcial = valorPago > 0 && !paga;
    const botoesAcao = (paga || valorPago > 0) ? '' : `
        <button type="button" class="botao-icone botao-icone-neutro contas-pagar-editar-botao" data-conta-id="${conta.id}" data-data="${data}" data-data-original="${dataOriginal}" data-tipo="${conta.tipo}" data-valor="${valorOriginal}" data-descricao="${conta.descricao}" aria-label="Editar valor ou data" title="Editar valor ou data">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
            <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
          </svg>
        </button>
        <button type="button" class="botao-icone contas-pagar-pular-botao" data-conta-id="${conta.id}" data-data="${data}" data-data-original="${dataOriginal}" data-tipo="${conta.tipo}" aria-label="Pular esta ocorrência" title="Pular esta ocorrência">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>`;

    const chaveSelecao = `${conta.id}|${data}`;
    const selecionada = contasPagarOcorrenciasSelecionadas.has(chaveSelecao);

    return `
      <li class="lancamento-item${atrasada ? ' lancamento-atrasada' : ''}${selecionada ? ' contas-pagar-ocorrencia-selecionada' : ''}">
        <div class="lancamento-checkbox">
          <input type="checkbox" data-conta-id="${conta.id}" data-data="${data}" data-valor="${valorOriginal}" data-valor-pago="${valorPago}" data-valor-caixa="${valorCaixaPago}" data-valor-roberta="${valorRobertaPago}" data-descricao="${conta.descricao}" data-tipo="${conta.tipo}" data-aluguel="${ehAluguel(conta) ? 'true' : 'false'}" data-parcial="${parcial ? 'true' : 'false'}" class="contas-pagar-pago-checkbox" aria-label="${parcial ? 'Adicionar pagamento em' : 'Marcar'} ${conta.descricao}" ${paga ? 'checked' : ''}>
          <div class="lancamento-info">
            <div class="lancamento-nome-tags"><button type="button" class="contas-pagar-selecionar-botao" data-conta-id="${conta.id}" data-data="${data}" data-nome="${conta.descricao}" data-valor="${valorExibido}">${conta.descricao}</button>${parcial ? ' <span class="tag-parcial">Parcial</span>' : ''}${atrasada ? ' <span class="tag-atrasada">Atrasada</span>' : ''}${marcaAutomatico(valorPago > 0 && pagasPeloExtrato.has(chaveSelecao))}</div>
            <span class="lancamento-data">${formatDataBR(data)}${valorPago > 0 ? ` · ${parcial ? 'Pago ' : ''}${textoOrigensPagamentoConta(valorPago, valorCaixaPago, valorRobertaPago)}` : ''}${etiquetaAbatimentoCaixaOcorrencia(ocorrencia)}</span>
          </div>
        </div>
        <span class="lancamento-valor negativo">${formatMoney(valorExibido)}</span>${botoesAcao}
      </li>
    `;
  }

  function renderizarGruposSemana(grupos) {
    return grupos.map((grupo) => {
      const ehSemanaAtual = ehGrupoDaSemanaAtual(grupo);
      const itensHtml = grupo.itens
        .map((item) => (item.simulacao ? renderizarItemSimulacaoCompra(item) : item.tabela ? renderizarItemDividaOcorrencia(item, hoje) : renderizarItemOcorrencia(item)))
        .join('');
      const rotuloSemana = `Semana ${grupo.semana}`;
      const totalGrupo = grupo.itens.reduce((acc, item) => acc + valorExibidoOcorrencia(item), 0);
      const chaveSemana = `${grupo.ano}-${grupo.mes}-${grupo.semana}`;
      const aberta = contasPagarGruposAlteradosManualmente.get(chaveSemana) ?? abrirGrupoPorPadrao(grupo.itens, ehSemanaAtual, grupo, mesesAbertosPorPadraoContasPagar(hoje));

      return `
        <li class="semana-grupo">
          <details class="contas-pagar-grupo-details" data-grupo="${chaveSemana}"${aberta ? ' open' : ''}>
            <summary class="semana-grupo-titulo${ehSemanaAtual ? ' semana-atual' : ''}">
              <span>${NOMES_MES[grupo.mes - 1]} — ${rotuloSemana}${ehSemanaAtual ? '<span class="semana-atual-dot"></span>' : ''}</span>
              <span class="semana-grupo-total">${formatMoney(totalGrupo)}</span>
            </summary>
            <ul class="lancamentos">${itensHtml}</ul>
          </details>
        </li>
      `;
    }).join('');
  }

  // Cada mês das semanas fechadas vira um bloco, fechado ao abrir, com as semanas dentro.
  function renderizarMesesSemanasFechadas(meses) {
    return meses.map(({ ano, mes, semanas }) => {
      const chaveMes = `semanas-fechadas-${ano}-${mes}`;
      const aberto = contasPagarGruposAlteradosManualmente.get(chaveMes) ?? false;
      const totalMes = semanas.reduce((acc, grupo) => acc + grupo.itens.reduce((soma, item) => soma + valorExibidoOcorrencia(item), 0), 0);
      return `
        <li class="semana-grupo">
          <details class="contas-pagar-grupo-details" data-grupo="${chaveMes}"${aberto ? ' open' : ''}>
            <summary class="semana-grupo-titulo">
              <span>${NOMES_MES[mes - 1]} ${ano}</span>
              <span class="semana-grupo-total">${formatMoney(totalMes)}</span>
            </summary>
            <ul class="lancamentos contas-pagar-semanas-fechadas-do-mes">${renderizarGruposSemana(semanas)}</ul>
          </details>
        </li>
      `;
    }).join('');
  }

  const gruposSemana = agruparPorSemana(ocorrenciasResumoSemanal);
  const ehSemanaFechada = (grupo) => semanaFechadaContasPagar(grupo, hoje);
  contasPagarListaOcorrenciasElemento.innerHTML = renderizarGruposSemana(gruposSemana.filter((grupo) => !ehSemanaFechada(grupo)))
    || estadoVazio('contas');
  contasPagarListaSemanasFechadasElemento.innerHTML = renderizarMesesSemanasFechadas(agruparSemanasFechadasPorMes(gruposSemana.filter(ehSemanaFechada)))
    || estadoVazio('semanas');
  contasPagarListaOcorrenciasElemento.querySelectorAll('.contas-pagar-pago-checkbox[data-parcial="true"]').forEach((checkbox) => {
    checkbox.indeterminate = true;
  });
  const chavesDisponiveis = new Set(ocorrenciasParaExibir.map((ocorrencia) => `${ocorrencia.conta.id}|${ocorrencia.data}`));
  contasPagarOcorrenciasSelecionadas.forEach((_ocorrencia, chave) => {
    if (!chavesDisponiveis.has(chave)) contasPagarOcorrenciasSelecionadas.delete(chave);
  });
  atualizarBarraSelecaoContasPagar();

  contasPagarListaContasCadastradasElemento.innerHTML = contas.map((conta) => {
    const valorExibido = conta.tipo === 'parcelado'
      ? parcelasRows.filter((p) => p.conta_id === conta.id).reduce((acc, p) => acc + Number(p.valor), 0)
      : Number(conta.valor);

    return `
    <li class="lancamento-item">
      <div class="lancamento-info">
        <span class="lancamento-desc">${conta.descricao}</span>
        <span class="lancamento-data">${conta.tipo === 'parcelado' ? 'Parcelado' : `Mensal — Dia ${conta.dia_vencimento}`}</span>
      </div>
      <span class="lancamento-valor negativo">${formatMoney(valorExibido)}</span>
      <button type="button" class="botao-icone contas-pagar-remover-botao" data-conta-id="${conta.id}" aria-label="Remover conta" title="Remover conta">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
        </svg>
      </button>
    </li>
  `;
  }).join('');
}

async function alternarPagoContasPagar(e) {
  if (!e.target.classList.contains('contas-pagar-pago-checkbox')) return;
  const checkbox = e.target;
  const contaId = checkbox.dataset.contaId;
  const data = checkbox.dataset.data;
  const aluguel = checkbox.dataset.aluguel === 'true';
  const valor = Number(checkbox.dataset.valor);
  const anterior = {
    valorPago: Number(checkbox.dataset.valorPago || 0),
    valorCaixa: Number(checkbox.dataset.valorCaixa || 0),
    valorRoberta: Number(checkbox.dataset.valorRoberta || 0),
  };
  const descricao = checkbox.dataset.descricao;
  const tipoConta = checkbox.dataset.tipo;

  checkbox.disabled = true;

  if (checkbox.checked) {
    const escolha = await pedirPagamentoConta({
      descricao,
      valorTotal: valor,
      valorJaPago: anterior.valorPago,
      origemPadrao: aluguel ? 'caixa' : 'proprio',
    });
    if (!escolha) {
      await carregarContasPagar();
      return;
    }

    const novoValorOcorrencia = calcularValorOcorrenciaAposPagamento(valor, anterior.valorPago, escolha.valor);
    if (novoValorOcorrencia !== null) {
      const { error: erroValor } = await gravarValorOcorrencia(contaId, data, tipoConta, novoValorOcorrencia);
      if (erroValor) {
        mostrarAvisoErro('Não foi possível atualizar o valor da conta. Nada foi pago.');
        await carregarContasPagar();
        return;
      }
    }
    const restaurarValorOcorrencia = () => (novoValorOcorrencia === null
      ? Promise.resolve({ error: null })
      : gravarValorOcorrencia(contaId, data, tipoConta, valor));

    const { origem } = escolha;
    const novo = calcularNovoPagamentoConta(anterior, escolha.valor, origem);
    const vinculoOrigem = {
      caixa: { tabela: CAIXA_CASA_TABELA, nome: 'o Caixa Casa', dados: (v) => dadosSaidaCaixaDaConta(contaId, v, data, descricao) },
      roberta: { tabela: ROBERTA_TABLE, nome: 'a dívida da Roberta', dados: (v) => dadosDividaRobertaDaConta(contaId, v, data, descricao) },
    }[origem];
    const valorAnteriorOrigem = origem === 'caixa' ? anterior.valorCaixa : anterior.valorRoberta;
    const valorNovoOrigem = origem === 'caixa' ? novo.valorCaixa : novo.valorRoberta;

    const restaurarPagamentoAnterior = async () => {
      const { error: erroValor } = await restaurarValorOcorrencia();
      if (erroValor) return { error: erroValor };

      if (anterior.valorPago === 0) {
        return supabase.from(CONTAS_PAGAR_PAGAMENTOS_TABELA).delete().eq('conta_id', contaId).eq('data', data);
      }

      const { error: erroPagamento } = await supabase.from(CONTAS_PAGAR_PAGAMENTOS_TABELA).upsert(
        dadosPagamentoConta(contaId, data, anterior.valorPago, anterior.valorCaixa, anterior.valorRoberta)
      );
      if (erroPagamento) return { error: erroPagamento };

      if (!vinculoOrigem) return { error: null };
      if (valorAnteriorOrigem > 0) {
        return supabase.from(vinculoOrigem.tabela).upsert(
          vinculoOrigem.dados(valorAnteriorOrigem),
          { onConflict: 'conta_pagar_id,data_ocorrencia' }
        );
      }
      return supabase.from(vinculoOrigem.tabela)
        .delete()
        .eq('conta_pagar_id', contaId)
        .eq('data_ocorrencia', data);
    };

    const falharEDesfazer = async (mensagem) => {
      const { error: erroDesfazerPagamento } = await restaurarPagamentoAnterior();
      mostrarAvisoErro(erroDesfazerPagamento
        ? 'O pagamento ficou incompleto. Ajuste os registros no banco.'
        : mensagem);
      await carregarContasPagar();
    };

    const { error: erroPagamento } = await supabase.from(CONTAS_PAGAR_PAGAMENTOS_TABELA).upsert(
      dadosPagamentoConta(contaId, data, novo.valorPago, novo.valorCaixa, novo.valorRoberta)
    );
    if (erroPagamento) {
      const { error: erroDesfazerValor } = await restaurarValorOcorrencia();
      mostrarAvisoErro(erroDesfazerValor
        ? 'O pagamento falhou e o valor da conta ficou alterado. Ajuste o valor pelo lápis.'
        : 'Não foi possível registrar o pagamento.');
      await carregarContasPagar();
      return;
    }

    if (vinculoOrigem) {
      const { error: erroOrigem } = await supabase.from(vinculoOrigem.tabela).upsert(
        vinculoOrigem.dados(valorNovoOrigem),
        { onConflict: 'conta_pagar_id,data_ocorrencia' }
      );
      if (erroOrigem) {
        await falharEDesfazer(`Não foi possível atualizar ${vinculoOrigem.nome}. O pagamento anterior foi preservado.`);
        return;
      }
    }
  } else {
    const { error } = await supabase
      .from(CONTAS_PAGAR_PAGAMENTOS_TABELA)
      .delete()
      .eq('conta_id', contaId)
      .eq('data', data);
    if (error) mostrarAvisoErro('Não foi possível desmarcar o pagamento.');
  }
  await Promise.all([carregarContasPagar(), carregarSalario(), carregarCaixaCasa()]);
}

contasPagarListasComOcorrenciasElementos.forEach((lista) => {
  lista.addEventListener('change', alternarPagoContasPagar);
});

contasPagarListasComOcorrenciasElementos.forEach((lista) => lista.addEventListener('click', async (e) => {
  const emprestimoCompletarBotao = e.target.closest('.emprestimo-completar-botao');
  if (emprestimoCompletarBotao) {
    // Empréstimo novo pendente: grava a data de finalização na dívida do extrato e, se o valor
    // total mudou (juros), um movimento manual com a diferença, que vira a nova âncora.
    const saldoAtual = emprestimoSaldoAtual;
    const resposta = await pedirValor({
      titulo: 'Novo Empréstimo',
      rotulo: 'Valor Total',
      valorInicial: saldoAtual,
      dataInicial: '',
      validarData: (data) => (data < hojeISO() ? 'A data de finalização não pode estar no passado.' : null),
    });
    if (resposta === null) return;
    const { error } = await supabase.from(EMPRESTIMO_TABLE).update({ data_vencimento: resposta.data }).eq('id', emprestimoCompletarBotao.dataset.id);
    const diferenca = round2(resposta.valor - saldoAtual);
    const { error: erroDiferenca } = !error && diferenca !== 0
      ? await supabase.from(EMPRESTIMO_TABLE).insert(dadosLancamentoDivida(diferenca > 0 ? 'divida' : 'abatimento', Math.abs(diferenca)))
      : {};
    if (error || erroDiferenca) mostrarAvisoErro('Erro ao salvar o Empréstimo. Confira se a migration 027 foi aplicada.');
    await carregarContasPagar();
    return;
  }

  const dividaExcluirBotao = e.target.closest('.divida-excluir-botao');
  if (dividaExcluirBotao) {
    const nome = dividaExcluirBotao.dataset.nome;
    const doNome = nome === 'Roberta' ? 'da Roberta' : `do ${nome}`;
    const lancamento = {
      id: dividaExcluirBotao.dataset.id,
      conta_pagar_id: dividaExcluirBotao.dataset.contaId || null,
      data_ocorrencia: dividaExcluirBotao.dataset.dataOcorrencia || null,
    };
    const vinculado = Boolean(lancamento.conta_pagar_id && lancamento.data_ocorrencia);
    const mensagem = vinculado
      ? 'Excluir este movimento e desfazer o pagamento da conta vinculada?'
      : `Excluir este movimento ${doNome}?`;
    if (!confirm(mensagem)) return;
    const { error } = await excluirLancamentoFinanceiro(dividaExcluirBotao.dataset.tabela, lancamento);
    if (error) mostrarAvisoErro(`Não foi possível excluir o movimento ${doNome}.`);
    await Promise.all([carregarContasPagar(), carregarSalario(), carregarCaixaCasa()]);
    return;
  }

  const dividaMovimentoBotao = e.target.closest('.divida-movimento-botao');
  if (dividaMovimentoBotao) {
    // Só a Roberta tem os botões + e −.
    const abatimento = dividaMovimentoBotao.dataset.tipo === 'abatimento';
    const saldoAtual = robertaSaldoAtual;
    const valorInformado = await pedirValor({
      titulo: abatimento ? 'Abater Da Roberta' : 'Adicionar À Roberta',
      rotulo: abatimento ? 'Valor A Abater' : 'Valor A Adicionar',
      valorInicial: abatimento ? saldoAtual : null,
    });
    if (valorInformado === null) return;

    const valor = abatimento
      ? limitarAbatimentoDivida(valorInformado, saldoAtual)
      : valorInformado;
    if (!valor) {
      mostrarAvisoErro('Não há saldo para abater.');
      return;
    }

    const { error } = await supabase.from(ROBERTA_TABLE).insert(
      dadosLancamentoDivida(dividaMovimentoBotao.dataset.tipo, valor)
    );
    if (error) {
      mostrarAvisoErro('Erro ao registrar o movimento. Confira se a migration 014 foi aplicada.');
      return;
    }
    await carregarContasPagar();
    return;
  }

  const pularBotao = e.target.closest('.contas-pagar-pular-botao');
  if (pularBotao) {
    if (pularBotao.dataset.tipo === 'parcelado') {
      await supabase.from(CONTAS_PAGAR_PARCELAS_TABELA).delete().eq('conta_id', pularBotao.dataset.contaId).eq('data', pularBotao.dataset.data);
    } else {
      // Pular uma ocorrência remarcada grava a data da regra, não a nova.
      await supabase.from(CONTAS_PAGAR_EXDATES_TABELA).insert({ conta_id: pularBotao.dataset.contaId, data: pularBotao.dataset.dataOriginal });
    }
    await carregarContasPagar();
    return;
  }

  const editarBotao = e.target.closest('.contas-pagar-editar-botao');
  if (editarBotao) {
    const { contaId, data, dataOriginal, valor, descricao } = editarBotao.dataset;
    const conta = contasPagarDadosCarregados.contas.find((item) => item.id === contaId);
    const resposta = await pedirValor({
      titulo: `Editar ${descricao}`,
      rotulo: 'Valor',
      valorInicial: Number(valor),
      dataInicial: data,
      validarData: (dataNova) => (dataOcorrenciaOcupada(conta, data, dataOriginal, dataNova, contasPagarDadosCarregados)
        ? 'Esta conta já tem uma ocorrência nessa data.'
        : null),
    });
    if (resposta === null) return;

    const { error } = await gravarEdicaoOcorrencia(conta, data, dataOriginal, resposta.data, resposta.valor, Number(valor));
    if (error) mostrarAvisoErro('Não foi possível salvar a ocorrência.');
    await carregarContasPagar();
  }
}));

contasPagarListaContasCadastradasElemento.addEventListener('click', async (e) => {
  const botao = e.target.closest('.contas-pagar-remover-botao');
  if (!botao) return;
  if (!confirm('Remover esta conta e todo o seu histórico de pagamentos/parcelas/exceções?')) return;
  await supabase.from(CONTAS_PAGAR_TABELA).delete().eq('id', botao.dataset.contaId);
  await carregarContasPagar();
});

bloquearDuranteSubmit(contasPagarFormularioElemento, async (e) => {
  e.preventDefault();
  contasPagarFormularioErroElemento.hidden = true;

  const descricao = contasPagarDescricaoCampo.value.trim();
  const valor = parseMoney(contasPagarValorCampo.value);
  const modo = modoContaPagar();
  const tipo = modo === 'mensal' ? 'recorrente' : 'parcelado';

  if (!valor || valor <= 0) {
    contasPagarFormularioErroElemento.textContent = 'Informe um valor válido.';
    contasPagarFormularioErroElemento.hidden = false;
    return;
  }

  if (tipo === 'recorrente') {
    const dataInicio = contasPagarDataInicioCampo.value;
    if (!dataInicio) {
      contasPagarFormularioErroElemento.textContent = 'Informe a data.';
      contasPagarFormularioErroElemento.hidden = false;
      return;
    }

    const dia = Number(dataInicio.split('-')[2]);
    const { error } = await supabase.from(CONTAS_PAGAR_TABELA).insert({
      descricao,
      valor,
      tipo: 'recorrente',
      dia_vencimento: dia,
      data_inicio: dataInicio,
    });

    if (error) {
      contasPagarFormularioErroElemento.textContent = 'Erro ao salvar. Tente novamente.';
      contasPagarFormularioErroElemento.hidden = false;
      return;
    }
  } else {
    const datasParcelas = Array.from(contasPagarDatasParcelasElemento.querySelectorAll('.contas-pagar-data-parcela')).map((el) => el.value);

    if (datasParcelas.length === 0 || datasParcelas.some((d) => !d)) {
      contasPagarFormularioErroElemento.textContent = 'Informe a quantidade de parcelas e preencha todas as datas.';
      contasPagarFormularioErroElemento.hidden = false;
      return;
    }

    const valoresParcelas = calcularValoresParcelas(valor, datasParcelas.length, modo);
    const dataInicio = [...datasParcelas].sort()[0];

    const { data: contaCriada, error } = await supabase.from(CONTAS_PAGAR_TABELA).insert({
      descricao,
      tipo: 'parcelado',
      data_inicio: dataInicio,
    }).select().single();

    if (error) {
      contasPagarFormularioErroElemento.textContent = 'Erro ao salvar. Tente novamente.';
      contasPagarFormularioErroElemento.hidden = false;
      return;
    }

    const { error: errParcelas } = await supabase.from(CONTAS_PAGAR_PARCELAS_TABELA).insert(
      datasParcelas.map((data, i) => ({ conta_id: contaCriada.id, data, valor: valoresParcelas[i] }))
    );

    if (errParcelas) {
      contasPagarFormularioErroElemento.textContent = 'Conta criada, mas houve erro ao salvar as parcelas.';
      contasPagarFormularioErroElemento.hidden = false;
      return;
    }
  }

  contasPagarFormularioElemento.reset();
  mostrarAviso('Salvo');
  contasPagarDataInicioCampo.value = hojeISO();
  document.getElementById('contas-pagar-valor-modo-mensal').checked = true;
  atualizarCamposTipoContaPagar();
  await carregarContasPagar();
});

// ===================== PREVISÃO E SIMULAÇÃO DE COMPRA (Contas) =====================
// Previsão: badge em cima de cada semana do resumo com o que deve sobrar ou faltar contando o Saldo, o A Receber e as vendas
// esperadas (média dos mesmos dias da semana), já sem os 15% do salário. Simulação de compra: boletos
// de mentira guardados só no aparelho, que entram nas semanas de Contas enquanto a chavinha está ligada.

// 15 semanas: cobre as semanas do resumo, que vão até 13 à frente de hoje.
const PREVISAO_SEMANAS = 15;
let contasPrevisaoPorDomingo = new Map();
let contasPagarDomingosCards = [];
const PREVISAO_SEMANAS_MEDIA = 4;
const PREVISAO_PARTE_DA_LOJA = 0.85;
const SIMULACAO_COMPRA_CHAVE = 'simulacaoCompra';
const SIMULACAO_NO_BANCO_CHAVE = 'simulacaoCompraNoBanco';
const CONTAS_SIMULACAO_TABELA = 'contas_simulacao';
let simulacaoCompra = lerSimulacaoCompraDoAparelho();

const contasSimulacaoBarraElemento = document.getElementById('contas-simulacao-barra');
const contasSimulacaoResumoElemento = document.getElementById('contas-simulacao-resumo');
const contasSimulacaoChaveElemento = document.getElementById('contas-simulacao-chave');
const contasSimulacaoNovoElemento = document.getElementById('contas-simulacao-novo');
const contasSimulacaoJanelaElemento = document.getElementById('contas-simulacao-janela');
const contasSimulacaoFormularioElemento = document.getElementById('contas-simulacao-formulario');
const contasSimulacaoValorCampo = document.getElementById('contas-simulacao-valor');
// Máscara antes do montarParcelasSimulacao (registrado mais abaixo), para ele já ler o valor formatado.
aplicarMascaraMoney(contasSimulacaoValorCampo);
const contasSimulacaoPrazosCampo = document.getElementById('contas-simulacao-prazos');
const contasSimulacaoParcelasElemento = document.getElementById('contas-simulacao-parcelas');
const contasSimulacaoErroElemento = document.getElementById('contas-simulacao-erro');

// Lê a simulação guardada no aparelho; qualquer coisa estranha vira "sem simulação".
function lerSimulacaoCompraDoAparelho() {
  try {
    const simulacao = JSON.parse(localStorage.getItem(SIMULACAO_COMPRA_CHAVE));
    return Array.isArray(simulacao?.parcelas) && simulacao.parcelas.length ? simulacao : null;
  } catch {
    return null;
  }
}

// Cópia da simulação no aparelho, só para desenhar rápido antes do banco responder.
function guardarSimulacaoNoAparelho(simulacao) {
  if (simulacao) localStorage.setItem(SIMULACAO_COMPRA_CHAVE, JSON.stringify(simulacao));
  else localStorage.removeItem(SIMULACAO_COMPRA_CHAVE);
}

// Salva (ou apaga, com null) a simulação no banco (contas_simulacao, uma linha só, igual em todo
// aparelho), guarda a cópia no aparelho e redesenha Contas.
async function guardarSimulacaoCompra(simulacao) {
  simulacaoCompra = simulacao;
  guardarSimulacaoNoAparelho(simulacao);
  const { error } = simulacao
    ? await supabase.from(CONTAS_SIMULACAO_TABELA).upsert({ id: 1, ligada: Boolean(simulacao.ligada), parcelas: simulacao.parcelas, updated_at: new Date().toISOString() })
    : await supabase.from(CONTAS_SIMULACAO_TABELA).delete().eq('id', 1);
  if (error) mostrarAvisoErro('Não foi possível salvar a simulação.');
  else localStorage.setItem(SIMULACAO_NO_BANCO_CHAVE, '1');
  carregarContasPagar();
}

// Acerta a simulação com a linha do banco ao carregar Contas. Sem linha: se o aparelho tem uma
// simulação de antes do banco (nunca sincronizou), leva ela para o banco; senão, foi descartada em outro aparelho.
function sincronizarSimulacaoCompraComBanco(linha) {
  if (linha) {
    simulacaoCompra = { ligada: Boolean(linha.ligada), parcelas: (linha.parcelas || []).map((parcela) => ({ data: parcela.data, valor: Number(parcela.valor) })) };
    guardarSimulacaoNoAparelho(simulacaoCompra);
    localStorage.setItem(SIMULACAO_NO_BANCO_CHAVE, '1');
    return;
  }
  if (simulacaoCompra && !localStorage.getItem(SIMULACAO_NO_BANCO_CHAVE)) {
    supabase.from(CONTAS_SIMULACAO_TABELA).upsert({ id: 1, ligada: Boolean(simulacaoCompra.ligada), parcelas: simulacaoCompra.parcelas })
      .then(({ error }) => { if (!error) localStorage.setItem(SIMULACAO_NO_BANCO_CHAVE, '1'); });
    return;
  }
  simulacaoCompra = null;
  guardarSimulacaoNoAparelho(null);
}

// Data ISO somada de N dias (N pode ser negativo).
function somarDiasISO(isoDate, dias) {
  const [ano, mes, dia] = isoDate.split('-').map(Number);
  const data = new Date(ano, mes - 1, dia + dias);
  return `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}-${String(data.getDate()).padStart(2, '0')}`;
}

// Dia da semana de uma data ISO (0 = domingo).
function diaDaSemanaISO(isoDate) {
  const [ano, mes, dia] = isoDate.split('-').map(Number);
  return new Date(ano, mes - 1, dia).getDay();
}

// Boletos da simulação no formato das ocorrências de Contas. Desligada, nenhum; boleto que já passou sai.
function ocorrenciasSimulacaoCompra(simulacao, hoje) {
  if (!simulacao?.ligada) return [];
  const total = simulacao.parcelas.length;
  return simulacao.parcelas
    .map((parcela, indice) => ({
      simulacao: true,
      conta: { descricao: `Compra ${indice + 1}/${total}` },
      data: parcela.data,
      valor: round2(parcela.valor),
      valorOriginal: round2(parcela.valor),
      paga: false,
      atrasada: false,
    }))
    .filter((ocorrencia) => ocorrencia.data >= hoje);
}

// Média de venda por dia da semana (índice 0 = domingo), olhando as últimas N semanas antes de hoje.
// Dia sem venda registrada conta como zero (ex.: domingo fechado).
function mediaVendasPorDiaDaSemana(vendas, hoje, semanas = PREVISAO_SEMANAS_MEDIA) {
  const porDia = new Map();
  vendas.forEach((venda) => porDia.set(venda.data, (porDia.get(venda.data) || 0) + Number(venda.venda_base || 0)));
  const somas = new Array(7).fill(0);
  for (let i = 1; i <= semanas * 7; i += 1) {
    const dia = somarDiasISO(hoje, -i);
    somas[diaDaSemanaISO(dia)] += porDia.get(dia) || 0;
  }
  return somas.map((soma) => round2(soma / semanas));
}

// Previsão semana a semana (domingo a sábado), a partir desta. Vendas esperadas contam de amanhã em
// diante; as contas em aberto (atrasadas entram na primeira semana) saem do acumulado, que começa no dinheiro de hoje.
function previsaoSemanasContas({ hoje, pendencias, medias, inicio, semanas = PREVISAO_SEMANAS }) {
  const lista = [];
  let acumulado = inicio;
  let domingo = somarDiasISO(hoje, -diaDaSemanaISO(hoje));
  for (let indice = 0; indice < semanas; indice += 1) {
    const sabado = somarDiasISO(domingo, 6);
    let vendas = 0;
    for (let dia = domingo; dia <= sabado; dia = somarDiasISO(dia, 1)) {
      if (dia > hoje) vendas += medias[diaDaSemanaISO(dia)];
    }
    const contas = pendencias
      .filter((pendencia) => pendencia.data <= sabado && (indice === 0 || pendencia.data >= domingo))
      .reduce((total, pendencia) => total + pendencia.valor, 0);
    acumulado = round2(acumulado + vendas * PREVISAO_PARTE_DA_LOJA - contas);
    lista.push({ domingo, vendas: round2(vendas), contas: round2(contas), resultado: acumulado });
    domingo = somarDiasISO(domingo, 7);
  }
  return lista;
}

// Domingo da semana de uma data ISO (as semanas da previsão vão de domingo a sábado).
function domingoDaSemanaISO(isoDate) {
  return somarDiasISO(isoDate, -diaDaSemanaISO(isoDate));
}

// Badge da previsão em cima de uma semana: "Sobra R$ X" verde ou "Falta R$ X" vermelho.
// Sem previsão para aquele domingo (ou ainda sem contas carregadas), não aparece.
function badgePrevisaoSemana(domingo) {
  const semana = contasPrevisaoPorDomingo.get(domingo);
  if (!semana) return '';
  const sobra = semana.resultado >= 0;
  const dica = `${sobra ? 'Deve Sobrar' : 'Deve Faltar'} No Fim Da Semana · Vendas ${formatMoney(semana.vendas)} · Contas ${formatMoney(semana.contas)}`;
  return `<span class="contas-previsao-badge ${sobra ? 'contas-previsao-sobra' : 'contas-previsao-falta'}" title="${dica}">Previsão ${sobra ? '+' : '−'}${formatMoney(Math.abs(semana.resultado))}</span>`;
}

// Calcula a previsão das semanas, põe o badge em cima de cada semana do resumo de Contas
// e atualiza a faixa da simulação (quando existe uma).
function renderizarPrevisaoContas() {
  if (contasPagarTotalPrimeiroCard === null) return;
  const hoje = hojeISO();
  const inicio = Math.max(infinitepaySaldoAtual ?? 0, 0)
    + (infinitepayAReceberAcumulado ? calcularSobraContasPagar(0, 0, infinitepayAReceberAcumulado) : 0)
    - Math.max(salarioSaldoAtual, 0);
  const semanas = previsaoSemanasContas({
    hoje,
    pendencias: contasPagarPendenciasTodas,
    medias: mediaVendasPorDiaDaSemana(salarioVendasHistoricas, hoje),
    inicio: round2(inicio),
  });
  contasPrevisaoPorDomingo = new Map(semanas.map((semana) => [semana.domingo, semana]));
  ['contas-pagar-previsao-semana-atual', 'contas-pagar-previsao-proxima-semana'].forEach((id, indice) => {
    const elemento = document.getElementById(id);
    const html = badgePrevisaoSemana(contasPagarDomingosCards[indice]);
    elemento.hidden = !html;
    if (html) elemento.outerHTML = html.replace('<span ', `<span id="${id}" `);
  });
  renderizarSemanasExtrasContasPagar();

  contasSimulacaoBarraElemento.hidden = !simulacaoCompra;
  contasSimulacaoNovoElemento.hidden = Boolean(simulacaoCompra);
  if (!simulacaoCompra) return;
  const total = round2(simulacaoCompra.parcelas.reduce((soma, parcela) => soma + parcela.valor, 0));
  const quantidade = simulacaoCompra.parcelas.length;
  contasSimulacaoResumoElemento.textContent = `Simulação · ${formatMoney(total)} · ${quantidade} ${quantidade === 1 ? 'Boleto' : 'Boletos'}`;
  contasSimulacaoChaveElemento.setAttribute('aria-checked', String(Boolean(simulacaoCompra.ligada)));
  contasSimulacaoChaveElemento.title = simulacaoCompra.ligada ? 'Desligar Simulação' : 'Ligar Simulação';
  contasSimulacaoBarraElemento.classList.toggle('contas-simulacao-desligada', !simulacaoCompra.ligada);
}

// Boleto da simulação dentro da semana: tracejado, sem checkbox nem botões, com a etiqueta "Simulação".
function renderizarItemSimulacaoCompra(ocorrencia) {
  return `
      <li class="lancamento-item contas-simulacao-item">
        <div class="lancamento-info">
          <div class="lancamento-nome-tags"><span>${ocorrencia.conta.descricao}</span> <span class="tag-simulacao">Simulação</span></div>
          <span class="lancamento-data">${formatDataBR(ocorrencia.data)}</span>
        </div>
        <span class="lancamento-valor negativo">${formatMoney(ocorrencia.valor)}</span>
      </li>`;
}

// Lê o campo de prazos: números são dias a partir de hoje ("15 30 45"); DD/MM ou DD/MM/AAAA são datas
// (DD/MM que já passou este ano vai para o ano seguinte). Devolve as datas ISO ou null se algo não fizer sentido.
function datasDosPrazosSimulacao(texto, hoje) {
  const partes = texto.split(/[\s,;]+/).filter(Boolean);
  if (!partes.length) return null;
  const datas = partes.map((parte) => {
    if (/^\d{1,3}$/.test(parte)) return somarDiasISO(hoje, Number(parte));
    const data = parte.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
    if (!data) return null;
    const [, dia, mes, ano] = data;
    let iso = `${ano || hoje.slice(0, 4)}-${mes.padStart(2, '0')}-${dia.padStart(2, '0')}`;
    if (!ano && iso < hoje) iso = `${Number(hoje.slice(0, 4)) + 1}${iso.slice(4)}`;
    const [a, m, d] = iso.split('-').map(Number);
    const conferida = new Date(a, m - 1, d);
    return conferida.getMonth() === m - 1 && conferida.getDate() === d ? iso : null;
  });
  return datas.includes(null) ? null : datas;
}

// Recria as linhas de boleto (data + valor) a partir do Valor Total e dos prazos, dividindo igual.
function montarParcelasSimulacao() {
  const total = parseMoney(contasSimulacaoValorCampo.value);
  const datas = datasDosPrazosSimulacao(contasSimulacaoPrazosCampo.value, hojeISO());
  if (!datas || !(total > 0)) {
    contasSimulacaoParcelasElemento.innerHTML = '';
    return;
  }
  const valores = calcularValoresParcelas(total, datas.length, 'dividir');
  preencherParcelasSimulacao(datas.map((data, indice) => ({ data, valor: valores[indice] })));
}

// Desenha as linhas de boleto editáveis da janela.
function preencherParcelasSimulacao(parcelas) {
  contasSimulacaoParcelasElemento.innerHTML = parcelas.map((parcela, indice) => `
    <div class="contas-simulacao-parcela">
      <span>${indice + 1}</span>
      <input type="date" value="${parcela.data}" aria-label="Data Do Boleto ${indice + 1}">
      <input type="text" inputmode="decimal" value="${formatarValorCampo(parcela.valor)}" aria-label="Valor Do Boleto ${indice + 1}">
    </div>`).join('');
}

// Abre a janela; com simulação existente, vem preenchida com os boletos dela.
function abrirJanelaSimulacaoCompra() {
  contasSimulacaoErroElemento.hidden = true;
  if (simulacaoCompra) {
    const total = simulacaoCompra.parcelas.reduce((soma, parcela) => soma + parcela.valor, 0);
    contasSimulacaoValorCampo.value = formatarValorCampo(total);
    contasSimulacaoPrazosCampo.value = simulacaoCompra.parcelas.map((parcela) => formatDataBR(parcela.data).slice(0, 5)).join(' ');
    preencherParcelasSimulacao(simulacaoCompra.parcelas);
  } else {
    contasSimulacaoFormularioElemento.reset();
    contasSimulacaoParcelasElemento.innerHTML = '';
  }
  contasSimulacaoJanelaElemento.showModal();
  contasSimulacaoValorCampo.focus({ preventScroll: true });
}

contasSimulacaoValorCampo.addEventListener('input', montarParcelasSimulacao);
contasSimulacaoPrazosCampo.addEventListener('input', montarParcelasSimulacao);
contasSimulacaoNovoElemento.addEventListener('click', abrirJanelaSimulacaoCompra);
document.getElementById('contas-simulacao-editar').addEventListener('click', abrirJanelaSimulacaoCompra);
document.getElementById('contas-simulacao-fechar').addEventListener('click', () => contasSimulacaoJanelaElemento.close());
contasSimulacaoChaveElemento.addEventListener('click', () => {
  guardarSimulacaoCompra({ ...simulacaoCompra, ligada: !simulacaoCompra.ligada });
});
document.getElementById('contas-simulacao-descartar').addEventListener('click', () => {
  const anterior = simulacaoCompra;
  guardarSimulacaoCompra(null);
  mostrarAviso('Simulação Descartada', { desfazer: () => guardarSimulacaoCompra(anterior) });
});

contasSimulacaoFormularioElemento.addEventListener('submit', (e) => {
  e.preventDefault();
  const hoje = hojeISO();
  const parcelas = [...contasSimulacaoParcelasElemento.querySelectorAll('.contas-simulacao-parcela')].map((linha) => {
    const [dataCampo, valorCampo] = linha.querySelectorAll('input');
    return { data: dataCampo.value, valor: round2(parseMoney(valorCampo.value)) };
  });
  const erro = !parcelas.length ? 'Informe o Valor Total e os prazos (ex.: 15 30 45).'
    : parcelas.some((parcela) => !parcela.data || parcela.data < hoje) ? 'Toda data precisa ser de hoje em diante.'
      : parcelas.some((parcela) => !(parcela.valor > 0)) ? 'Todo boleto precisa de valor.' : '';
  if (erro) {
    contasSimulacaoErroElemento.textContent = erro;
    contasSimulacaoErroElemento.hidden = false;
    return;
  }
  contasSimulacaoJanelaElemento.close();
  guardarSimulacaoCompra({ ligada: true, parcelas: parcelas.sort((a, b) => a.data.localeCompare(b.data)) });
});

// Detalhamento de vendas (toque no bloco Vendas do topo): semanas passadas com o vendido de cada dia e
// semanas à frente com a previsão (média do mesmo dia da semana nas últimas 4 semanas). Só leitura.
const vendasDetalheJanelaElemento = document.getElementById('vendas-detalhe-janela');

// Monta as semanas (domingo a sábado) de `passadas` semanas atrás até `futuras` à frente, da mais nova
// para a mais antiga. Dia até hoje usa o vendido (hoje, o líquido da InfinitePay quando já chegou); depois de hoje, a média.
function semanasDetalheVendas(vendas, hoje, liquidoHoje, medias, passadas = 8, futuras = 3) {
  const porDia = new Map();
  vendas.forEach((venda) => porDia.set(venda.data, round2((porDia.get(venda.data) || 0) + Number(venda.venda_base || 0))));
  const domingoAtual = domingoDaSemanaISO(hoje);
  const semanas = [];
  for (let passo = futuras; passo >= -passadas; passo -= 1) {
    const domingo = somarDiasISO(domingoAtual, passo * 7);
    const dias = [];
    for (let i = 0; i < 7; i += 1) {
      const data = somarDiasISO(domingo, i);
      const previsto = data > hoje;
      const valor = previsto ? medias[i] : data === hoje && liquidoHoje !== null ? liquidoHoje : (porDia.get(data) || 0);
      dias.push({ data, valor: round2(valor), previsto });
    }
    semanas.push({ domingo, passo, dias, total: round2(dias.reduce((total, dia) => total + dia.valor, 0)) });
  }
  return semanas;
}

// Valor curto para gráficos: reais sem centavos ("R$ 1.353").
function formatMoneyCurto(valor) {
  return `R$ ${Math.round(valor).toLocaleString('pt-BR')}`;
}

// Diferença em % de um valor contra uma referência ("+12%", "−8%"); vazio sem referência.
function textoVariacaoVendas(valor, referencia) {
  if (!(referencia > 0)) return '';
  const percentual = Math.round(((valor - referencia) / referencia) * 100);
  return `${percentual >= 0 ? '+' : '−'}${Math.abs(percentual)}%`;
}

// % da semana contra a anterior comparando só os dias já vendidos (na semana atual, de domingo até hoje
// contra os mesmos dias da anterior). Semana prevista não tem %.
function variacaoSemanaDetalheVendas(semana, anterior) {
  if (!anterior || semana.passo > 0) return '';
  const vendidos = semana.dias.map((dia, indice) => (dia.previsto ? null : indice)).filter((indice) => indice !== null);
  const soma = (dias) => vendidos.reduce((total, indice) => total + dias[indice].valor, 0);
  return textoVariacaoVendas(soma(semana.dias), soma(anterior.dias));
}

// Abre a janela Vendas: gráfico da média por dia da semana e as semanas com um mini gráfico dos dias,
// total e variação contra a semana anterior. Abrir uma semana mostra cada dia com barra e % contra a média do dia.
function abrirDetalhamentoVendas() {
  const hoje = hojeISO();
  const liquidoHoje = salarioVendasHoje?.estado === 'ok' ? Number(salarioVendasHoje.liquido) : null;
  const medias = mediaVendasPorDiaDaSemana(salarioVendasHistoricas, hoje);
  const diaHoje = diaDaSemanaISO(hoje);
  const maiorMedia = Math.max(...medias, 1);
  document.getElementById('vendas-detalhe-medias').innerHTML = medias.map((media, indice) => `
    <span class="vendas-barra-coluna${indice === diaHoje ? ' vendas-barra-hoje' : ''}">
      <span class="vendas-barra-valor vendas-detalhe-valor">${formatMoneyCurto(media)}</span>
      <span class="vendas-barra-trilho"><span class="vendas-barra" style="height:${Math.max((media / maiorMedia) * 100, 3)}%"></span></span>
      <span class="vendas-barra-dia">${DIAS_SEMANA_CURTOS[indice]}</span>
    </span>`).join('');

  const semanas = semanasDetalheVendas(salarioVendasHistoricas, hoje, liquidoHoje, medias);
  const maiorDia = Math.max(...semanas.flatMap((semana) => semana.dias.map((dia) => dia.valor)), 1);
  const rotulo = (passo, domingo) => (passo === 0 ? 'Esta Semana' : passo === 1 ? 'Próxima Semana' : passo === -1 ? 'Semana Passada' : `Semana ${formatDataBR(domingo).slice(0, 5)}`);
  document.getElementById('vendas-detalhe-semanas').innerHTML = semanas.map((semana, indice) => {
    const variacao = variacaoSemanaDetalheVendas(semana, semanas[indice + 1]);
    const miniBarras = semana.dias.map((dia) => `<i class="${dia.previsto ? 'vendas-mini-prevista' : ''}" style="height:${Math.max((dia.valor / maiorDia) * 100, 4)}%"></i>`).join('');
    const diasHtml = semana.dias.map((dia, posicao) => {
      // % contra o mesmo dia da semana anterior (sem média). Sem venda naquele dia, não há %.
      const mesmoDiaAntes = semanas[indice + 1]?.dias[posicao];
      const percentual = !dia.previsto && mesmoDiaAntes ? textoVariacaoVendas(dia.valor, mesmoDiaAntes.valor) : '';
      const versus = dia.previsto ? 'Previsão' : percentual ? `${percentual} Vs ${formatDataBR(mesmoDiaAntes.data).slice(0, 5)}` : '';
      const classeVersus = percentual ? (dia.valor >= mesmoDiaAntes.valor ? ' vendas-acima' : ' vendas-abaixo') : '';
      return `
      <li class="vendas-detalhe-dia${dia.previsto ? ' vendas-detalhe-previsto' : ''}${dia.data === hoje ? ' vendas-detalhe-hoje' : ''}">
        <span class="vendas-detalhe-dia-nome">${DIAS_SEMANA_CURTOS[diaDaSemanaISO(dia.data)]} ${formatDataBR(dia.data).slice(0, 5)}</span>
        <span class="vendas-detalhe-dia-trilho" title="Tamanho Vs Maior Dia (${formatMoney(maiorDia)})"><span style="width:${Math.max((dia.valor / maiorDia) * 100, 1)}%"></span></span>
        <span class="vendas-detalhe-valor">${formatMoney(dia.valor)}</span>
        <span class="vendas-detalhe-versus${classeVersus}" title="${percentual ? `${DIAS_SEMANA_CURTOS[diaDaSemanaISO(mesmoDiaAntes.data)]} ${formatDataBR(mesmoDiaAntes.data).slice(0, 5)}: ${formatMoney(mesmoDiaAntes.valor)}` : ''}">${versus}</span>
      </li>`;
    }).join('');
    return `
      <li>
        <details class="vendas-detalhe-semana${semana.passo > 0 ? ' vendas-semana-prevista' : ''}${semana.passo === 0 ? ' vendas-semana-atual' : ''}"${semana.passo === 0 ? ' open' : ''}>
          <summary>
            <span class="vendas-semana-nome">${rotulo(semana.passo, semana.domingo)}${semana.passo > 0 ? '<span class="vendas-semana-tag">Previsão</span>' : ''}</span>
            <span class="vendas-mini" aria-hidden="true">${miniBarras}</span>
            <span class="vendas-semana-total"><span class="vendas-detalhe-valor">${formatMoney(semana.total)}</span>${variacao ? `<span class="vendas-semana-variacao ${variacao.startsWith('+') ? 'vendas-acima' : 'vendas-abaixo'}" title="${semana.passo === 0 ? 'Domingo Até Hoje Vs Os Mesmos Dias Da Semana Anterior' : 'Vs Semana Anterior'}">${variacao} Vs ${semana.passo === 0 ? 'Passada' : 'Anterior'}</span>` : ''}</span>
          </summary>
          <ul>${diasHtml}</ul>
        </details>
      </li>`;
  }).join('');
  vendasDetalheJanelaElemento.showModal();
}

// Toda janela fecha ao tocar fora dela (no fundo escurecido), além do X. O clique cai no próprio
// <dialog>; só fecha se foi fora do retângulo dele (o espaço interno também é o <dialog>).
// A de "Atualizando Sessão" fica de fora, porque some sozinha.
document.addEventListener('click', (evento) => {
  const janela = evento.target;
  if (!(janela instanceof HTMLDialogElement) || !janela.open || janela.id === 'infinitepay-carregando') return;
  const caixa = janela.getBoundingClientRect();
  const fora = evento.clientX < caixa.left || evento.clientX > caixa.right || evento.clientY < caixa.top || evento.clientY > caixa.bottom;
  if (fora) janela.close();
});

// ===================== FIADO =====================

const fiadoTotalElemento = document.getElementById('fiado-total');
const fiadoPessoasDevendoElemento = document.getElementById('fiado-pessoas-devendo');
const fiadoListaPessoasElemento = document.getElementById('fiado-lista-pessoas');
const fiadoPessoasDatalistElemento = document.getElementById('fiado-pessoas-datalist');
const fiadoPixPendentesListaElemento = document.getElementById('fiado-pix-pendentes-lista');
const fiadoPagamentoFormularioElemento = document.getElementById('fiado-pagamento-formulario');
const fiadoPagamentoErroElemento = document.getElementById('fiado-pagamento-erro');
const fiadoPagamentoPessoaSeletorElemento = document.getElementById('fiado-pagamento-pessoa');
const fiadoPagamentoValorCampo = document.getElementById('fiado-pagamento-valor');
const fiadoPagamentoDataCampo = document.getElementById('fiado-pagamento-data');
const fiadoPagamentoDescricaoCampo = document.getElementById('fiado-pagamento-descricao');
aplicarMascaraMoney(fiadoPagamentoValorCampo);

async function carregarFiado() {
  fiadoPagamentoDataCampo.value = fiadoPagamentoDataCampo.value || hojeISO();

  const [{ data: lancamentos, error }, { data: clientes }, { data: pixPendentes }] = await Promise.all([
    supabase.from(FIADO_TABELA).select('*').order('data', { ascending: false }).order('created_at', { ascending: false }),
    supabase.from(FIADO_CLIENTES_TABELA).select('nome, ativo'),
    supabase.from(FIADO_PIX_PENDENTES_TABELA).select('*').eq('situacao', 'pendente').order('data'),
  ]);
  exibirPixPendentesFiado(pixPendentes || []);

  if (error) {
    fiadoListaPessoasElemento.innerHTML = `<li class="estado-vazio">Erro ao carregar fiado.</li>`;
    return;
  }

  const pessoas = nomesDistintosFiado(lancamentos);
  fiadoPessoasDatalistElemento.innerHTML = sugestoesPessoaFiado(lancamentos, clientes || [])
    .map((nome) => `<option value="${nome}">`).join('');

  if (pessoas.length === 0) {
    fiadoListaPessoasElemento.innerHTML = estadoVazio('fiado');
    fiadoTotalElemento.textContent = formatMoney(0);
    fiadoPessoasDevendoElemento.textContent = textoPessoasDevendoFiado([]);
    renderizarDevedoresFiado([]);
    fiadoPagamentoPessoaSeletorElemento.innerHTML = `<option value="">Nenhuma Pessoa</option>`;
    return;
  }

  const saldosPorPessoa = new Map(pessoas.map((nome) => {
    const chave = chavePessoaFiado(nome);
    const lancamentosDaPessoa = lancamentos.filter((lancamento) => chavePessoaFiado(lancamento.pessoa_nome) === chave);
    return [chave, calcularSaldoFiado(lancamentosDaPessoa)];
  }));

  const pessoaSelecionada = fiadoPagamentoPessoaSeletorElemento.value;
  fiadoPagamentoPessoaSeletorElemento.innerHTML = `
    <option value="">Escolha A Pessoa</option>
    ${pessoas.map((nome) => `<option value="${nome}">${nome} — ${rotuloSaldoFiado(saldosPorPessoa.get(chavePessoaFiado(nome)))}</option>`).join('')}
  `;
  fiadoPagamentoPessoaSeletorElemento.value = pessoaSelecionada;

  let totalGeral = 0;

  // Ordem da lista: quem tem saldo (devendo ou com crédito) primeiro, do maior valor para o menor;
  // os zerados no fim, em ordem alfabética e com fonte menor.
  const pessoasNaLista = ordenarPessoasFiado(pessoas, (nome) => saldosPorPessoa.get(chavePessoaFiado(nome)) ?? 0);

  fiadoListaPessoasElemento.innerHTML = pessoasNaLista.map((nome) => {
    const chave = chavePessoaFiado(nome);
    const lancamentosDaPessoa = lancamentos.filter((lancamento) => chavePessoaFiado(lancamento.pessoa_nome) === chave);
    const saldoPessoa = saldosPorPessoa.get(chave);
    totalGeral += saldoPessoa;

    const lancamentosHtml = lancamentosDaPessoa.length === 0
      ? estadoVazio('fiado-pessoa')
      : lancamentosDaPessoa.map((lancamento) => {
        const pagamento = lancamento.tipo === 'pagamento';
        const descricao = lancamento.descricao || (pagamento ? 'Pagamento' : 'Sem Descrição');
        const rotuloRemover = pagamento ? 'Remover pagamento' : 'Remover venda';
        return `
        <li class="lancamento-item">
          <div class="lancamento-info">
            <span class="lancamento-desc">${descricao}${marcaAutomatico(Boolean(lancamento.origem))}</span>
            <span class="lancamento-data">${formatDataBR(lancamento.data)}</span>
          </div>
          <span class="lancamento-valor ${pagamento ? 'positivo' : 'negativo'}">${pagamento ? '− ' : ''}${formatMoney(lancamento.valor)}</span>
          <button type="button" class="botao-icone fiado-remover-lancamento-botao" data-id="${lancamento.id}" data-tipo="${lancamento.tipo}" aria-label="${rotuloRemover}" title="${rotuloRemover}">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </li>
      `;
      }).join('');

    return `
      <li class="semana-grupo${Math.abs(saldoPessoa) < 0.005 ? ' fiado-pessoa-zerada' : ''}">
        <details class="fiado-pessoa-details">
          <summary class="fiado-pessoa-summary">
            ${avatarFiado(nome)}<span class="fiado-pessoa-nome">${nome}</span>
            <span class="lancamento-valor ${saldoPessoa > 0 ? 'negativo' : 'positivo'}">${rotuloSaldoFiado(saldoPessoa)}</span>
          </summary>
          <ul class="lancamentos">${lancamentosHtml}</ul>
        </details>
      </li>
    `;
  }).join('');

  // Confete quando alguém que devia ficou quitado desde a última leitura (não na primeira).
  const quitou = fiadoSaldosAnteriores && pessoas.some((nome) => {
    const chave = chavePessoaFiado(nome);
    return (fiadoSaldosAnteriores.get(chave) || 0) > 0 && saldosPorPessoa.get(chave) <= 0;
  });
  fiadoSaldosAnteriores = new Map(saldosPorPessoa);
  if (quitou) soltarConfete('--primaria');
  // Barrinha do Fiado no Início: quanto do que está em aberto já voltou, desde a última quitação de cada um.
  let pagoNaRodada = 0;
  let devendo = 0;
  pessoas.forEach((nome) => {
    const chave = chavePessoaFiado(nome);
    const saldoPessoa = saldosPorPessoa.get(chave);
    if (saldoPessoa <= 0) return;
    devendo += saldoPessoa;
    pagoNaRodada += pagoDesdeUltimaQuitacaoFiado(lancamentos.filter((lancamento) => chavePessoaFiado(lancamento.pessoa_nome) === chave));
  });
  definirProgressoInicio('fiado', devendo > 0 ? pagoNaRodada / (pagoNaRodada + devendo) : null);
  fiadoTotalElemento.textContent = formatMoney(round2(totalGeral));
  fiadoPessoasDevendoElemento.textContent = textoPessoasDevendoFiado([...saldosPorPessoa.values()]);
  renderizarDevedoresFiado(pessoas.map((nome) => ({ nome, saldo: saldosPorPessoa.get(chavePessoaFiado(nome)) })));
}

// Quem deve (saldo positivo), do maior para o menor; empate pelo nome.
function devedoresFiadoOrdenados(pessoas) {
  return pessoas
    .filter((pessoa) => pessoa.saldo > 0)
    .sort((a, b) => b.saldo - a.saldo || a.nome.localeCompare(b.nome, 'pt-BR'));
}

// Lista de pessoas do Fiado: primeiro quem tem crédito (maior crédito primeiro), depois quem deve
// (do maior para o menor) e os zerados no fim, em ordem alfabética.
function ordenarPessoasFiado(pessoas, saldoDe) {
  const zerado = (nome) => Math.abs(saldoDe(nome)) < 0.005;
  const credito = pessoas.filter((nome) => !zerado(nome) && saldoDe(nome) < 0).sort((a, b) => saldoDe(a) - saldoDe(b));
  const devendo = pessoas.filter((nome) => !zerado(nome) && saldoDe(nome) > 0).sort((a, b) => saldoDe(b) - saldoDe(a));
  const zerados = pessoas.filter(zerado).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  return [...credito, ...devendo, ...zerados];
}

// Avatar do Fiado: iniciais (primeiro e último nome) num círculo com cor fixa por nome (mesma pessoa, mesma cor).
function iniciaisFiado(nome) {
  const partes = String(nome).trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return '?';
  const primeira = partes[0][0];
  const ultima = partes.length > 1 ? partes[partes.length - 1][0] : (partes[0][1] ?? '');
  return (primeira + ultima).toUpperCase();
}

function corAvatarFiado(nome) {
  let soma = 0;
  for (const letra of textoSemAcentoAvatar(nome)) soma = (soma * 31 + letra.charCodeAt(0)) % 360;
  return soma;
}

function textoSemAcentoAvatar(texto) {
  return String(texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function avatarFiado(nome) {
  return `<span class="avatar-fiado" style="--avatar-matiz: ${corAvatarFiado(nome)}" aria-hidden="true">${iniciaisFiado(nome)}</span>`;
}

// Desktop: ao lado do total, cada devedor com o valor, até onde couber na linha.
function renderizarDevedoresFiado(pessoas) {
  const faixa = document.getElementById('fiado-devedores');
  if (!faixa) return;
  // Quem tem crédito com a loja vem primeiro, em verde; depois os devedores.
  const comCredito = pessoas.filter((pessoa) => pessoa.saldo < -0.005).sort((a, b) => a.saldo - b.saldo);
  faixa.innerHTML = [...comCredito, ...devedoresFiadoOrdenados(pessoas)].map((pessoa) => `
    <span class="saldo-semana-item">
      <span class="saldo-valor-secundario${pessoa.saldo < 0 ? ' valor-credito' : ''}">${formatMoney(Math.abs(pessoa.saldo))}</span>
      <span class="saldo-rotulo">${avatarFiado(pessoa.nome)}${pessoa.nome}</span>
    </span>`).join('');
  esconderItensQueNaoCabem('fiado-devedores');
}

// Lista os Pix que esperam confirmação, com os botões Venda, Não Venda e Abatimento.
function exibirPixPendentesFiado(pendentes) {
  atualizarPendencias('fiado', pendenciasFiado(pendentes));
  fiadoPixPendentesListaElemento.hidden = pendentes.length === 0;
  fiadoPixPendentesListaElemento.innerHTML = pendentes.map((pix) => `
    <li class="fiado-pix-pendente">
      <div class="lancamento-info">
        <span class="lancamento-desc">Pix de ${pix.pessoa_nome}</span>
        <span class="lancamento-data">${formatDataBR(pix.data)} · é pagamento do fiado?</span>
      </div>
      <span class="lancamento-valor positivo">${formatMoney(pix.valor)}</span>
      <div class="fiado-pix-pendente-botoes">
        <button type="button" class="fiado-pix-ignorar-botao" data-id="${pix.id}" data-situacao="ignorado">Venda</button>
        <button type="button" class="fiado-pix-ignorar-botao" data-id="${pix.id}" data-situacao="nao_venda">Não Venda</button>
        <button type="button" class="fiado-pix-abater-botao" data-id="${pix.id}">Abatimento</button>
      </div>
    </li>
  `).join('');
}

// Abatimento grava o pagamento (com a origem do Pix, que dá o ✓) e marca o Pix como confirmado;
// Venda (situação ignorado) só marca, para ele não voltar a aparecer; Não Venda marca e, na próxima leitura
// da InfinitePay, tira o valor das vendas do dia.
fiadoPixPendentesListaElemento.addEventListener('click', async (e) => {
  const botao = e.target.closest('.fiado-pix-abater-botao, .fiado-pix-ignorar-botao');
  if (!botao) return;
  botao.disabled = true;
  const abater = botao.classList.contains('fiado-pix-abater-botao');
  const { data: pix, error: erroBusca } = await supabase.from(FIADO_PIX_PENDENTES_TABELA).select('*').eq('id', botao.dataset.id).single();
  let error = erroBusca;
  if (!error && abater) {
    ({ error } = await supabase.from(FIADO_TABELA).insert({
      pessoa_nome: pix.pessoa_nome, tipo: 'pagamento', valor: pix.valor, data: pix.data, descricao: 'Pagamento', origem: `pix:${pix.id}`,
    }));
  }
  if (!error) {
    ({ error } = await supabase.from(FIADO_PIX_PENDENTES_TABELA).update({ situacao: abater ? 'confirmado' : botao.dataset.situacao }).eq('id', pix.id));
  }
  if (error) mostrarAvisoErro('Erro ao salvar. Tente novamente.');
  await carregarFiado();
  if (!error && botao.dataset.situacao === 'nao_venda') consultarInfinitepaySePrecisar();
});

fiadoListaPessoasElemento.addEventListener('click', async (e) => {
  const removerBotao = e.target.closest('.fiado-remover-lancamento-botao');
  if (removerBotao) {
    // Guarda a linha antes de apagar, para o Desfazer recolocar igual (mesmo id).
    const { data: linha } = await supabase.from(FIADO_TABELA).select('*').eq('id', removerBotao.dataset.id).maybeSingle();
    const { error } = await supabase.from(FIADO_TABELA).delete().eq('id', removerBotao.dataset.id);
    if (error) {
      mostrarAvisoErro('Erro ao remover o lançamento. Tente novamente.');
      return;
    }
    await carregarFiado();
    mostrarAviso('Lançamento Removido', {
      desfazer: linha ? async () => {
        const { error: erroDesfazer } = await supabase.from(FIADO_TABELA).insert(linha);
        if (erroDesfazer) mostrarAvisoErro('Não foi possível desfazer.');
        await carregarFiado();
      } : null,
    });
  }
});

bloquearDuranteSubmit(fiadoPagamentoFormularioElemento, async (e) => {
  e.preventDefault();
  fiadoPagamentoErroElemento.hidden = true;

  const pessoaNome = fiadoPagamentoPessoaSeletorElemento.value;
  const valor = parseMoney(fiadoPagamentoValorCampo.value);
  const data = fiadoPagamentoDataCampo.value;
  const descricao = fiadoPagamentoDescricaoCampo.value.trim() || 'Pagamento';

  if (!pessoaNome) {
    fiadoPagamentoErroElemento.textContent = 'Escolha a pessoa que realizou o pagamento.';
    fiadoPagamentoErroElemento.hidden = false;
    return;
  }

  if (!valor || valor <= 0) {
    fiadoPagamentoErroElemento.textContent = 'Informe um valor válido.';
    fiadoPagamentoErroElemento.hidden = false;
    return;
  }

  const { error } = await supabase.from(FIADO_TABELA).insert({
    tipo: 'pagamento',
    pessoa_nome: pessoaNome,
    valor,
    data,
    descricao,
  });

  if (error) {
    fiadoPagamentoErroElemento.textContent = 'Erro ao salvar. Tente novamente.';
    fiadoPagamentoErroElemento.hidden = false;
    return;
  }

  fiadoPagamentoFormularioElemento.reset();
  mostrarAviso('Salvo');
  fiadoPagamentoDataCampo.value = hojeISO();
  fiadoPagamentoDescricaoCampo.value = 'Pagamento';
  await carregarFiado();
});

// ===================== ESTOQUE =====================
// Catálogo de produtos da InfinitePay, só leitura. A Edge Function (ação 'produtos') lê tudo ao abrir a
// tela, no máximo a cada 5 min e nunca durante a pausa por 429; o Atualizar com a tela aberta lê de novo.

const estoqueListaProdutosElemento = document.getElementById('estoque-lista-produtos');
const estoqueBuscaCampo = document.getElementById('estoque-busca-campo');
const estoqueBuscaPrecoCampo = document.getElementById('estoque-busca-preco');
// Mesma máscara dos outros valores: 500 vira 5,00 (redondo = faixa) e 620 vira 6,20 (exato).
aplicarMascaraMoney(estoqueBuscaPrecoCampo);
const estoqueTotalProdutosElemento = document.getElementById('estoque-total-produtos');
const estoqueSemEstoqueElemento = document.getElementById('estoque-sem-estoque');
let estoqueLinhas = [];
let estoqueUltimaLeituraMs = null;
let estoqueCarregando = false;

// Mensagem da lista quando a leitura falha e ainda não há produtos na tela.
const ESTOQUE_MENSAGENS_ERRO = {
  sem_sessao: 'Sessão InfinitePay Vencida',
  sessao_expirada: 'Sessão InfinitePay Vencida',
  limite: 'InfinitePay Pediu Uma Pausa',
  formato_desconhecido: 'Resposta Nova Da InfinitePay',
  pausado: 'InfinitePay Pediu Uma Pausa',
  bloqueado_cloudflare: 'InfinitePay Bloqueou Por Agora',
};

// Escapa texto vindo de fora (nome de produto) antes de pôr no HTML.
function escaparHtml(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, (letra) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[letra]);
}

// Uma linha por variação vendável, em ordem alfabética. O nome da variação só entra quando difere do
// produto; o preço é o promocional quando ele existe e é menor que o cheio.
function estoqueLinhasDosProdutos(produtos) {
  return produtos.flatMap((produto) => {
    const variacoes = produto.variacoes?.length ? produto.variacoes : [{}];
    return variacoes.map((variacao) => {
      const promocional = variacao.preco_promocional > 0 && (variacao.preco == null || variacao.preco_promocional < variacao.preco);
      return {
        chave: `${produto.id}:${variacao.id ?? ''}`,
        produtoId: produto.id,
        variacaoId: variacao.id ?? null,
        nome: variacao.nome && variacao.nome !== produto.nome ? `${produto.nome} · ${variacao.nome}` : produto.nome,
        sku: produto.sku || '',
        codigoBarras: variacao.codigo_barras || '',
        preco: promocional ? variacao.preco_promocional : variacao.preco ?? null,
        precoCheio: promocional ? variacao.preco ?? null : null,
        quantidade: variacao.quantidade ?? null,
        controlaEstoque: variacao.controla_estoque === true,
        categoria: produto.categoria || '',
        categoriaIds: produto.categoriaIds ?? [],
      };
    });
  }).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

// Diz se a linha está sem estoque: só vale para quem controla estoque.
function estoqueZerado(linha) {
  return linha.controlaEstoque && !(linha.quantidade > 0);
}

// Preço digitado na busca ("5", "5,00", "6,20", "4.45"; até 2 casas). Redondo (sem centavos) procura
// numa faixa em volta (10% abaixo a 20% acima: 5 → 4,50 a 6,00); com centavos procura o valor exato.
function estoquePrecoDaBusca(termo) {
  if (!/^\d+([.,]\d{1,2})?$/.test(termo)) return null;
  const valor = Number(termo.replace(',', '.'));
  if (!(valor > 0)) return null;
  const redondo = Number.isInteger(valor);
  return { valor, redondo, minimo: redondo ? round2(valor * 0.9) : valor, maximo: redondo ? round2(valor * 1.2) : valor, comSeparador: /[.,]/.test(termo) };
}

// O preço da linha cabe no preço digitado (faixa no redondo, exato com centavos)?
function estoquePrecoBate(linha, preco) {
  return linha.preco != null && linha.preco >= preco.minimo - 0.001 && linha.preco <= preco.maximo + 0.001;
}

// Filtra pela busca: cada palavra precisa aparecer no nome, no SKU, no código de barras ou na categoria (sem acento).
// Número vale também como preço: com vírgula ou ponto ("5,00") é só preço; inteiro ("5", "789") vale
// pelo preço ou pelo texto (SKU, código de barras).
function estoqueFiltrar(linhas, busca, precoDigitado = '') {
  const termos = textoDeBusca(busca).split(' ').filter(Boolean);
  // Campo Preço (ao lado da busca): só preço, combinado com o que estiver no campo do nome.
  const preco = estoquePrecoDaBusca(precoDigitado.trim().replace(/^r\$\s*/i, '').replace(/\./g, ''));
  if (preco) linhas = linhas.filter((linha) => estoquePrecoBate(linha, preco));
  if (!termos.length) return linhas;
  return linhas.filter((linha) => {
    const chave = textoDeBusca(`${linha.nome} ${linha.sku} ${linha.codigoBarras} ${linha.categoria ?? ''}`);
    return termos.every((termo) => {
      const preco = estoquePrecoDaBusca(termo);
      if (preco && estoquePrecoBate(linha, preco)) return true;
      return !preco?.comSeparador && chave.includes(termo);
    });
  });
}

// Filtro por categoria: '' = todas, 'sem' = sem categoria, senão o id da categoria.
function estoqueFiltrarPorCategoria(linhas, filtro) {
  if (!filtro) return linhas;
  if (filtro === 'sem') return linhas.filter((linha) => !linha.categoriaIds?.length);
  return linhas.filter((linha) => linha.categoriaIds?.includes(Number(filtro)));
}

// Com preço na busca, quem tem o preço exato vem primeiro, depois os mais perto dele; quem só bateu
// pelo texto vai para o fim. Empate mantém a ordem escolhida (Nome, Estoque, Preço).
function estoqueOrdenarPelaBusca(linhas, busca, precoDigitado = '') {
  const preco = estoquePrecoDaBusca(precoDigitado.trim().replace(/^r\$\s*/i, '').replace(/\./g, ''))
    ?? textoDeBusca(busca).split(' ').map(estoquePrecoDaBusca).filter(Boolean).at(-1);
  if (!preco) return linhas;
  const distancia = (linha) => (estoquePrecoBate(linha, preco) ? Math.abs(linha.preco - preco.valor) : Infinity);
  return [...linhas].sort((a, b) => distancia(a) - distancia(b));
}

// Ordem da lista do Estoque ({ criterio: 'nome' | 'estoque' | 'preco', crescente }), salva no aparelho.
const ESTOQUE_ORDEM_CHAVE = 'estoqueOrdem';
// Padrão: Mais Vendidos (pedido do Victor, 13/12), do mais vendido para o menos.
let estoqueOrdem = { criterio: 'vendidos', crescente: false };
try {
  const salva = JSON.parse(localStorage.getItem(ESTOQUE_ORDEM_CHAVE) || 'null');
  if (['vendidos', 'nome', 'estoque', 'preco'].includes(salva?.criterio)) estoqueOrdem = { criterio: salva.criterio, crescente: salva.crescente !== false };
} catch { /* ordem padrão */ }

// Ordena as linhas por nome, quantidade em estoque ou preço. Sem valor (sem controle de estoque,
// sem preço) vai sempre para o fim; empate desempata pelo nome.
function estoqueOrdenar(linhas, { criterio, crescente }) {
  const valor = (linha) => (criterio === 'vendidos' ? linha.vendidos ?? 0 : criterio === 'estoque' ? (linha.controlaEstoque ? linha.quantidade ?? 0 : null) : linha.preco);
  const porNome = (a, b) => a.nome.localeCompare(b.nome, 'pt-BR');
  return [...linhas].sort((a, b) => {
    if (criterio === 'nome') return crescente ? porNome(a, b) : porNome(b, a);
    const [va, vb] = [valor(a), valor(b)];
    if (va === null || vb === null) return va === vb ? porNome(a, b) : va === null ? 1 : -1;
    return (crescente ? va - vb : vb - va) || porNome(a, b);
  });
}

// Marca o botão da ordem atual com a seta da direção.
function exibirOrdemEstoque() {
  document.querySelectorAll('#estoque-ordem button').forEach((botao) => {
    const ativo = botao.dataset.ordem === estoqueOrdem.criterio;
    botao.setAttribute('aria-pressed', String(ativo));
    botao.dataset.seta = ativo ? (estoqueOrdem.crescente ? '↑' : '↓') : '';
  });
}

document.getElementById('estoque-ordem').addEventListener('click', (evento) => {
  const botao = evento.target.closest('button[data-ordem]');
  if (!botao) return;
  const criterio = botao.dataset.ordem;
  // Mesmo critério inverte; critério novo começa no que mais interessa (nome A–Z, menos estoque, menor preço).
  // Mais Vendidos começa do mais vendido (decrescente).
  estoqueOrdem = { criterio, crescente: criterio === estoqueOrdem.criterio ? !estoqueOrdem.crescente : criterio !== 'vendidos' };
  if (!modoTestes) localStorage.setItem(ESTOQUE_ORDEM_CHAVE, JSON.stringify(estoqueOrdem));
  exibirOrdemEstoque();
  if (estoqueLinhas.length) exibirEstoque();
});
exibirOrdemEstoque();

// Desenha o resumo e a lista (filtrada pela busca e na ordem escolhida).
function exibirEstoque() {
  estoqueTotalProdutosElemento.textContent = String(estoqueLinhas.length);
  estoqueSemEstoqueElemento.textContent = String(estoqueLinhas.filter(estoqueZerado).length);
  if (!estoqueLinhas.length) {
    estoqueListaProdutosElemento.innerHTML = estadoVazio('estoque');
    return;
  }
  const filtradas = estoqueFiltrarPorCategoria(estoqueFiltrar(estoqueLinhas, estoqueBuscaCampo.value, estoqueBuscaPrecoCampo.value), estoqueCategoriaFiltroCampo.value);
  const linhas = estoqueOrdenarPelaBusca(estoqueOrdenar(filtradas, estoqueOrdem), estoqueBuscaCampo.value, estoqueBuscaPrecoCampo.value);
  if (!linhas.length) {
    estoqueListaProdutosElemento.innerHTML = '<li class="estado-vazio">Nada Encontrado</li>';
    return;
  }
  estoqueListaProdutosElemento.innerHTML = linhas.map((linha) => {
    const detalhe = [linha.sku, linha.codigoBarras].filter(Boolean).join(' · ');
    const quantidade = linha.controlaEstoque ? `${linha.quantidade ?? 0} Un` : 'Sem Controle';
    const noCarrinho = estoqueCarrinho.find((item) => item.chave === linha.chave)?.quantidade ?? 0;
    return `
      <li class="lancamento-item estoque-item${noCarrinho ? ' estoque-item-no-carrinho' : ''}" data-chave="${escaparHtml(linha.chave)}" role="button" tabindex="0" title="Pôr No Carrinho">
        <div class="lancamento-info">
          <span class="lancamento-desc">${escaparHtml(linha.nome)}</span>
          ${detalhe ? `<span class="lancamento-data">${escaparHtml(detalhe)}</span>` : ''}
          <button type="button" class="estoque-categoria${linha.categoria ? '' : ' estoque-categoria-vazia'}" data-produto="${linha.produtoId}" title="Trocar Categoria">${escaparHtml(linha.categoria || 'Sem Categoria')}</button>
        </div>
        ${noCarrinho ? `<span class="estoque-no-carrinho">${noCarrinho}×</span>` : ''}
        <span class="estoque-quantidade${estoqueZerado(linha) ? ' estoque-quantidade-zerada' : ''}">${quantidade}</span>
        <span class="lancamento-valor estoque-preco">${linha.precoCheio ? `<s class="estoque-preco-cheio">${formatMoney(linha.precoCheio)}</s>` : ''}${linha.preco == null ? '—' : formatMoney(linha.preco)}</span>
      </li>
    `;
  }).join('');
}

// Lê o catálogo pela Edge Function. Sem forcar, respeita o intervalo de 5 min e a pausa por 429.
async function carregarEstoque(forcar = false) {
  if (estoqueCarregando || modoTestes) return;
  estoqueCarregando = true;
  try {
    if (!estoqueLinhas.length) estoqueListaProdutosElemento.innerHTML = '<li class="estado-vazio">Carregando…</li>';
    await lerEspelhoDeProdutos();
    // Pede ao backend .NET (ou, se a Edge Function ainda for a dona do espelho, a ela) para atualizar o
    // espelho: só relê a InfinitePay se passou de 2 h ou com forcar.
    const podeConsultar = Date.now() >= infinitepayPausaAteMs && (forcar || infinitepayPodeConsultar(estoqueUltimaLeituraMs, Date.now()));
    if (!podeConsultar) {
      if (forcar) mostrarAvisoErro('InfinitePay Em Pausa, Tente Mais Tarde');
      return;
    }
    estoqueUltimaLeituraMs = Date.now();
    const resposta = await sincronizarProdutosInfinitepay(forcar);
    if (resposta?.sincronizado_em) estoqueSincronizadoEm = resposta.sincronizado_em;
    if (resposta?.releu) await lerEspelhoDeProdutos();
    else exibirEstoqueAtualizado();
    if (resposta?.estado !== 'ok' && !estoqueLinhas.length) {
      estoqueListaProdutosElemento.innerHTML = `<li class="estado-vazio">${ESTOQUE_MENSAGENS_ERRO[resposta?.estado] ?? 'Erro Ao Carregar Produtos'}</li>`;
    } else if (resposta?.estado !== 'ok' && forcar) {
      // Sem tradução conhecida, mostra o motivo cru (ajuda a achar o erro sem abrir o console).
      mostrarAvisoErro(ESTOQUE_MENSAGENS_ERRO[resposta?.estado] ?? `Produtos: ${resposta?.detalhe ?? resposta?.estado ?? 'Sem Resposta'}`);
    } else if (forcar) {
      mostrarAviso('Produtos Atualizados');
    }
  } finally {
    estoqueCarregando = false;
  }
}

// Saldo, a receber e cartão: o backend .NET lê na InfinitePay e grava o histórico ip_leituras.
async function lerSaldoInfinitepay(manual) {
  try {
    marcarConsultaInfinitepay(1);
    const resposta = await chamarBackend('/infinitepay/saldo', { method: 'POST', body: JSON.stringify({ manual }) })
      .finally(() => marcarConsultaInfinitepay(-1));
    registrarLimiteInfinitepay(resposta);
    return resposta;
  } catch (erro) {
    console.warn('Backend não leu o saldo', erro);
    return { estado: 'erro', detalhe: String(erro?.message ?? erro) };
  }
}

// Vendas da maquininha (espelho ip_vendas): só o backend .NET (a Edge Function não faz mais, 14/12/2026).
// Resposta 'ignorado_dono_edge' (dono trocado no banco) aparece como erro.
async function sincronizarVendasInfinitepay(forcar = false) {
  try {
    marcarConsultaInfinitepay(1);
    const resposta = await chamarBackend('/infinitepay/vendas/sincronizar', { method: 'POST', body: JSON.stringify({ forcar }) })
      .finally(() => marcarConsultaInfinitepay(-1));
    registrarLimiteInfinitepay(resposta);
    return resposta;
  } catch (erro) {
    console.warn('Backend não sincronizou as vendas', erro);
    return { estado: 'erro', detalhe: String(erro?.message ?? erro) };
  }
}

// Extrato (Salário, Fiado, Empréstimo, Aluguel, Contas e Pix do balcão): só o backend .NET, no formato da antiga
// ação 'pagamentos_pix' da Edge Function (que não faz mais isso, 14/12/2026).
// Com vendas (Atualizar do Salário, não a vigia do Pix), o backend também grava a venda do dia quando é o dono dela.
async function lerExtratoInfinitepay(vendas = false) {
  try {
    marcarConsultaInfinitepay(1);
    const resposta = await chamarBackend('/extrato/sincronizar', { method: 'POST', body: JSON.stringify({ vendas }) })
      .finally(() => marcarConsultaInfinitepay(-1));
    registrarLimiteInfinitepay(resposta);
    return resposta;
  } catch (erro) {
    console.warn('Backend não leu o extrato', erro);
    return { estado: 'erro', detalhe: String(erro?.message ?? erro) };
  }
}

// Catálogo (espelho ip_produtos): só o backend .NET (a Edge Function não faz mais, 14/12/2026).
async function sincronizarProdutosInfinitepay(forcar) {
  try {
    marcarConsultaInfinitepay(1);
    const resposta = await chamarBackend('/infinitepay/produtos/sincronizar', { method: 'POST', body: JSON.stringify({ forcar }) })
      .finally(() => marcarConsultaInfinitepay(-1));
    registrarLimiteInfinitepay(resposta);
    return resposta;
  } catch (erro) {
    console.warn('Backend não sincronizou os produtos', erro);
    return { estado: 'erro', detalhe: String(erro?.message ?? erro) };
  }
}

// Lê o espelho ip_produtos (de 1000 em 1000) e redesenha a lista.
const ESTOQUE_ESPELHO_TABELA = 'ip_produtos';
let estoqueSincronizadoEm = null;
async function lerEspelhoDeProdutos() {
  const linhas = [];
  for (let inicio = 0; ; inicio += 1000) {
    const { data, error } = await supabase.from(ESTOQUE_ESPELHO_TABELA).select('*').order('chave').range(inicio, inicio + 999);
    if (error) return;
    linhas.push(...data);
    if (data.length < 1000) break;
  }
  if (!linhas.length) return;
  const { data: categorias } = await supabase.from('ip_categorias').select('id, nome').order('nome');
  estoqueCategorias = categorias?.length
    ? categorias.map((categoria) => ({ id: Number(categoria.id), nome: categoria.nome }))
    : estoqueCategoriasDosProdutos(linhas);
  exibirFiltroDeCategorias();
  const vendidos = await carregarVendidosPorProduto();
  estoqueLinhas = estoqueLinhasDosProdutos(estoqueProdutosDoEspelho(linhas)).map((linha) => ({ ...linha, vendidos: vendidos.get(linha.chave) ?? 0 }));
  exibirEstoque();
  exibirEstoqueAtualizado();
}

// Linhas do espelho (uma por variação) de volta ao formato de produto com variações.
function estoqueProdutosDoEspelho(linhas) {
  const produtos = new Map();
  linhas.forEach((linha) => {
    if (!produtos.has(linha.produto_id)) {
      produtos.set(linha.produto_id, {
        id: linha.produto_id, nome: linha.produto_nome, sku: linha.sku, categoria: linha.categoria ?? '', categoriaIds: (linha.categoria_ids ?? []).map(Number), variacoes: [],
      });
    }
    if (linha.variacao_id != null) {
      produtos.get(linha.produto_id).variacoes.push({
        id: linha.variacao_id, nome: linha.variacao_nome ?? '', preco: linha.preco == null ? null : Number(linha.preco),
        preco_promocional: linha.preco_promocional == null ? null : Number(linha.preco_promocional),
        quantidade: linha.quantidade == null ? null : Number(linha.quantidade), controla_estoque: linha.controla_estoque, codigo_barras: linha.codigo_barras,
      });
    }
  });
  return [...produtos.values()];
}

// ----- Mais vendidos -----
// Unidades vendidas por produto (chave '<produto>:<variação>'), conciliando as duas fontes sem contar
// duas vezes: os itens das vendas do carrinho (não canceladas) e os itens das vendas do PDV da
// InfinitePay (ip_vendas.pedido_itens). Venda do carrinho casada com a maquininha não tem pedido na
// InfinitePay, e venda do PDV nunca casa com carrinho, então cada venda entra uma vez só.
function somarVendidos(itensDoApp, pedidosDoPdv) {
  const total = new Map();
  const somar = (produtoId, variacaoId, quantidade) => {
    if (produtoId == null) return;
    const chave = `${produtoId}:${variacaoId ?? ''}`;
    total.set(chave, (total.get(chave) ?? 0) + (Number(quantidade) || 0));
  };
  itensDoApp.forEach((item) => somar(item.produto_id, item.variacao_id, item.quantidade));
  pedidosDoPdv.forEach((itens) => (itens ?? []).forEach((item) => somar(item.produto_id, item.variacao_id, item.quantidade)));
  return total;
}

// Lê as duas fontes do banco (vazio se falhar: a ordem cai no nome).
async function carregarVendidosPorProduto() {
  const [{ data: doApp }, { data: doPdv }] = await Promise.all([
    supabase.from(VENDAS_BALCAO_ITENS_TABELA).select('produto_id, variacao_id, quantidade, vendas_balcao!inner(situacao)').neq('vendas_balcao.situacao', 'cancelada'),
    supabase.from('ip_vendas').select('pedido_itens').not('pedido_itens', 'is', null),
  ]);
  return somarVendidos(doApp ?? [], (doPdv ?? []).map((venda) => venda.pedido_itens));
}

// ----- Categorias dos produtos -----
// Lista de ip_categorias (espelho da InfinitePay), o filtro ao lado da ordem e a janela que troca as
// categorias de um produto (PUT do produto na InfinitePay pelo backend .NET, que regrava o espelho).
let estoqueCategorias = [];

// Troca as categorias do produto na InfinitePay pelo backend; resposta { estado } como a ação 'trocar_categoria' da Edge.
async function trocarCategoriaInfinitepay(produtoId, categoriaIds) {
  try {
    marcarConsultaInfinitepay(1);
    const resposta = await chamarBackend('/infinitepay/produtos/categoria', { method: 'POST', body: JSON.stringify({ produto_id: produtoId, categoria_ids: categoriaIds }) })
      .finally(() => marcarConsultaInfinitepay(-1));
    registrarLimiteInfinitepay(resposta);
    return resposta;
  } catch (erro) {
    console.warn('Backend não trocou a categoria', erro);
    return { estado: 'erro' };
  }
}
const estoqueCategoriaFiltroCampo = document.getElementById('estoque-categoria-filtro');
const estoqueCategoriaJanela = document.getElementById('estoque-categoria-janela');
const estoqueCategoriaListaElemento = document.getElementById('estoque-categoria-lista');
const estoqueCategoriaBuscaCampo = document.getElementById('estoque-categoria-busca');
const estoqueCategoriaErroElemento = document.getElementById('estoque-categoria-erro');
let estoqueCategoriaProdutoId = null;

// Reserva quando ip_categorias está vazia: as categorias que os produtos do espelho já trazem
// (id da 1ª categoria + nome), sem repetir, em ordem de nome.
function estoqueCategoriasDosProdutos(linhas) {
  const porId = new Map();
  linhas.forEach((linha) => {
    const id = Number(linha.categoria_ids?.[0]);
    if (Number.isInteger(id) && linha.categoria && !porId.has(id)) porId.set(id, String(linha.categoria));
  });
  return [...porId].map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

// Preenche o filtro de categoria, mantendo a escolha atual.
function exibirFiltroDeCategorias() {
  const atual = estoqueCategoriaFiltroCampo.value;
  estoqueCategoriaFiltroCampo.innerHTML = '<option value="">Todas As Categorias</option><option value="sem">Sem Categoria</option>'
    + estoqueCategorias.map((categoria) => `<option value="${categoria.id}">${escaparHtml(categoria.nome)}</option>`).join('');
  estoqueCategoriaFiltroCampo.value = [...estoqueCategoriaFiltroCampo.options].some((opcao) => opcao.value === atual) ? atual : '';
}
estoqueCategoriaFiltroCampo.addEventListener('change', exibirEstoque);

// Desenha as categorias da janela (marcadas as do produto), filtradas pelo campo de busca.
function exibirCategoriasDaJanela(marcadas) {
  const busca = textoDeBusca(estoqueCategoriaBuscaCampo.value.trim());
  estoqueCategoriaListaElemento.innerHTML = estoqueCategorias.map((categoria) => `
    <li${busca && !textoDeBusca(categoria.nome).includes(busca) ? ' hidden' : ''}>
      <label><input type="checkbox" value="${categoria.id}"${marcadas.includes(categoria.id) ? ' checked' : ''}> ${escaparHtml(categoria.nome)}</label>
    </li>`).join('') || '<li class="estado-vazio">Nenhuma Categoria</li>';
}

// Categorias marcadas agora na janela.
function categoriasMarcadasNaJanela() {
  return [...estoqueCategoriaListaElemento.querySelectorAll('input:checked')].map((caixa) => Number(caixa.value));
}

// Toque na pílula de categoria de um produto: abre a janela com as categorias dele marcadas.
estoqueListaProdutosElemento.addEventListener('click', (evento) => {
  const botao = evento.target.closest('.estoque-categoria[data-produto]');
  if (!botao) return;
  const linha = estoqueLinhas.find((cada) => String(cada.produtoId) === botao.dataset.produto);
  if (!linha) return;
  estoqueCategoriaProdutoId = linha.produtoId;
  document.getElementById('estoque-categoria-produto').textContent = linha.nome.split(' · ')[0];
  estoqueCategoriaBuscaCampo.value = '';
  estoqueCategoriaErroElemento.hidden = true;
  exibirCategoriasDaJanela(linha.categoriaIds ?? []);
  estoqueCategoriaJanela.showModal();
});
estoqueCategoriaBuscaCampo.addEventListener('input', () => exibirCategoriasDaJanela(categoriasMarcadasNaJanela()));
estoqueCategoriaJanela.querySelector('[data-fechar]').addEventListener('click', () => estoqueCategoriaJanela.close());

// Salvar: grava na InfinitePay as categorias marcadas e relê o espelho para a lista mostrar a troca.
document.getElementById('estoque-categoria-formulario').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const botao = document.getElementById('estoque-categoria-salvar');
  botao.disabled = true;
  estoqueCategoriaErroElemento.hidden = true;
  const resposta = await trocarCategoriaInfinitepay(estoqueCategoriaProdutoId, categoriasMarcadasNaJanela());
  botao.disabled = false;
  if (resposta?.estado !== 'ok') {
    estoqueCategoriaErroElemento.textContent = ESTOQUE_MENSAGENS_ERRO[resposta?.estado] ?? 'Não Foi Possível Salvar Na InfinitePay';
    estoqueCategoriaErroElemento.hidden = false;
    return;
  }
  estoqueCategoriaJanela.close();
  mostrarAviso('Salvo');
  await lerEspelhoDeProdutos();
});

// "Atualizado Há X Min" embaixo do resumo: idade da última releitura completa do catálogo.
function exibirEstoqueAtualizado() {
  const elemento = document.getElementById('estoque-atualizado');
  if (!estoqueSincronizadoEm) {
    elemento.textContent = '';
    return;
  }
  const minutos = Math.max(0, Math.round((Date.now() - Date.parse(estoqueSincronizadoEm)) / 60000));
  elemento.textContent = minutos < 1 ? 'Atualizado Agora' : minutos < 60 ? `Atualizado Há ${minutos} Min` : `Atualizado Há ${Math.floor(minutos / 60)} H`;
}

estoqueBuscaCampo.addEventListener('input', exibirEstoque);
estoqueBuscaPrecoCampo.addEventListener('input', exibirEstoque);

// ----- Carrinho da venda no balcão -----
// Tocar num produto põe 1 no carrinho; − e + mudam a quantidade (zero tira). O carrinho fica salvo
// no aparelho (localStorage) para não sumir ao recarregar. Finalizar grava em vendas_balcao: Pix e
// cartão ficam Aguardando (a conferência pelo extrato e pela maquininha vem depois); dinheiro já é Paga.
// Nada é gravado na InfinitePay.
const ESTOQUE_CARRINHO_CHAVE = 'carrinhoBalcao';
const ESTOQUE_FORMAS = { pix: 'Pix', cartao: 'Cartão', dinheiro: 'Dinheiro', fiado: 'Fiado', gratis: 'De Graça' };
const estoqueCarrinhoFormulario = document.getElementById('estoque-carrinho-formulario');
const estoqueCarrinhoItensElemento = document.getElementById('estoque-carrinho-itens');
const estoqueCarrinhoTotalElemento = document.getElementById('estoque-carrinho-total');
const estoqueCarrinhoContadorElemento = document.getElementById('estoque-carrinho-contador');
const estoqueCarrinhoFinalizarBotao = document.getElementById('estoque-carrinho-finalizar');
const estoqueCarrinhoErroElemento = document.getElementById('estoque-carrinho-erro');
const estoqueCarrinhoDescontoCampo = document.getElementById('estoque-carrinho-desconto');
aplicarMascaraMoney(estoqueCarrinhoDescontoCampo);
const estoqueListaVendasElemento = document.getElementById('estoque-lista-vendas');
let estoqueCarrinho = lerCarrinhoSalvo();
let estoqueFormaEscolhida = 'pix';

// Carrinho salvo no aparelho; vazio se não houver ou estiver estragado.
function lerCarrinhoSalvo() {
  if (modoTestes) return [];
  try {
    const salvo = JSON.parse(localStorage.getItem(ESTOQUE_CARRINHO_CHAVE) || '[]');
    return Array.isArray(salvo) ? salvo : [];
  } catch {
    return [];
  }
}

// Põe 1 unidade da linha do Estoque no carrinho (soma se já estiver lá). Devolve um carrinho novo.
function estoqueCarrinhoAdicionar(carrinho, linha) {
  if (carrinho.some((item) => item.chave === linha.chave)) return estoqueCarrinhoMudar(carrinho, linha.chave, 1);
  return [...carrinho, { chave: linha.chave, produtoId: linha.produtoId, variacaoId: linha.variacaoId, nome: linha.nome, preco: linha.preco, quantidade: 1 }];
}

// Soma `passo` à quantidade do item; chegando a zero, o item sai. Devolve um carrinho novo.
function estoqueCarrinhoMudar(carrinho, chave, passo) {
  return carrinho
    .map((item) => (item.chave === chave ? { ...item, quantidade: item.quantidade + passo } : item))
    .filter((item) => item.quantidade > 0);
}

// Total do carrinho em reais, arredondado em centavos.
function estoqueCarrinhoTotal(carrinho) {
  return round2(carrinho.reduce((soma, item) => soma + item.preco * item.quantidade, 0));
}

// Total a cobrar depois do desconto (vazio ou inválido = sem desconto). null quando o desconto não
// deixa ao menos R$ 0,01 (não dá para cobrar zero nem negativo).
function estoqueTotalComDesconto(subtotal, desconto) {
  const valor = Number.isFinite(desconto) && desconto > 0 ? desconto : 0;
  const total = round2(subtotal - valor);
  return total >= 0 ? total : null;
}

// Total com acréscimo: soma o valor digitado (vazio ou inválido = sem acréscimo).
function estoqueTotalComAcrescimo(subtotal, acrescimo) {
  return round2(subtotal + (Number.isFinite(acrescimo) && acrescimo > 0 ? acrescimo : 0));
}

// O seletor + / − do ajuste está em acréscimo (+)? Começa em desconto (−).
function estoqueAjusteEhAcrescimo() {
  return estoqueAjusteTipoBotao.dataset.tipo === 'entrada';
}

// Total a cobrar do carrinho: De Graça é sempre zero (venda que só baixa o estoque).
function estoqueTotalDoCarrinho() {
  if (estoqueFormaEscolhida === 'gratis') return 0;
  const subtotal = estoqueCarrinhoTotal(estoqueCarrinho);
  return estoqueAjusteEhAcrescimo()
    ? estoqueTotalComAcrescimo(subtotal, estoqueDescontoDigitado())
    : estoqueTotalComDesconto(subtotal, estoqueDescontoDigitado());
}

// Troca o ajuste entre desconto (− vermelho) e acréscimo (+ verde), como o seletor do Caixa Casa.
const estoqueAjusteTipoBotao = document.getElementById('estoque-ajuste-tipo-botao');
function estoqueMudarTipoAjuste(acrescimo) {
  estoqueAjusteTipoBotao.dataset.tipo = acrescimo ? 'entrada' : 'saida';
  estoqueAjusteTipoBotao.textContent = acrescimo ? '+' : '−';
  estoqueAjusteTipoBotao.title = acrescimo ? 'Acréscimo' : 'Desconto';
  estoqueAjusteTipoBotao.setAttribute('aria-label', acrescimo
    ? 'Acréscimo (toque para mudar para desconto)'
    : 'Desconto (toque para mudar para acréscimo)');
  document.getElementById('estoque-ajuste-rotulo').textContent = acrescimo ? 'Acréscimo' : 'Desconto';
}
estoqueAjusteTipoBotao.addEventListener('click', () => {
  estoqueMudarTipoAjuste(!estoqueAjusteEhAcrescimo());
  exibirCarrinho();
});

// Desconto digitado no carrinho, em reais (0 se vazio).
function estoqueDescontoDigitado() {
  const desconto = parseMoney(estoqueCarrinhoDescontoCampo.value || '0');
  return Number.isFinite(desconto) ? desconto : 0;
}

// Troca o carrinho, salva no aparelho e redesenha carrinho e lista.
function estoqueTrocarCarrinho(carrinho) {
  estoqueCarrinho = carrinho;
  if (!modoTestes) localStorage.setItem(ESTOQUE_CARRINHO_CHAVE, JSON.stringify(carrinho));
  exibirCarrinho();
  if (estoqueLinhas.length) exibirEstoque();
}

// Desenha os itens do carrinho, o total, o contador do botão do celular e liga/desliga o Finalizar.
function exibirCarrinho() {
  const unidades = estoqueCarrinho.reduce((soma, item) => soma + item.quantidade, 0);
  document.getElementById('estoque-carrinho-limpar').hidden = !estoqueCarrinho.length;
  estoqueCarrinhoContadorElemento.hidden = !unidades;
  estoqueCarrinhoContadorElemento.textContent = String(unidades);
  const total = estoqueTotalDoCarrinho();
  estoqueCarrinhoTotalElemento.textContent = formatMoney(total ?? 0);
  estoqueCarrinhoFinalizarBotao.disabled = !estoqueCarrinho.length || total === null;
  exibirTroco();
  estoqueCarrinhoItensElemento.innerHTML = estoqueCarrinho.length
    ? estoqueCarrinho.map((item) => `
      <li class="estoque-carrinho-item" data-chave="${escaparHtml(item.chave)}">
        <span class="estoque-carrinho-item-nome">${escaparHtml(item.nome)}</span>
        <span class="estoque-carrinho-passos">
          <button type="button" data-passo="-1" aria-label="Menos Um">−</button>
          <span class="estoque-carrinho-quantidade">${item.quantidade}</span>
          <button type="button" data-passo="1" aria-label="Mais Um">+</button>
        </span>
        <span class="estoque-carrinho-subtotal">${formatMoney(item.preco * item.quantidade)}</span>
      </li>`).join('')
    : '<li class="estoque-carrinho-vazio">Toque Num Produto</li>';
}

// Toque (ou Enter) num produto da lista: põe no carrinho.
function estoqueTocarProduto(evento) {
  if (evento.target.closest('.estoque-categoria')) return;
  const item = evento.target.closest('.estoque-item[data-chave]');
  if (!item || (evento.type === 'keydown' && evento.key !== 'Enter')) return;
  const linha = estoqueLinhas.find((cada) => cada.chave === item.dataset.chave);
  if (!linha) return;
  if (linha.preco == null) {
    mostrarAvisoErro('Produto Sem Preço');
    return;
  }
  estoqueTrocarCarrinho(estoqueCarrinhoAdicionar(estoqueCarrinho, linha));
}
estoqueListaProdutosElemento.addEventListener('click', estoqueTocarProduto);
estoqueListaProdutosElemento.addEventListener('keydown', estoqueTocarProduto);

estoqueCarrinhoDescontoCampo.addEventListener('input', exibirCarrinho);

estoqueCarrinhoItensElemento.addEventListener('click', (evento) => {
  const botao = evento.target.closest('button[data-passo]');
  if (!botao) return;
  estoqueTrocarCarrinho(estoqueCarrinhoMudar(estoqueCarrinho, botao.closest('[data-chave]').dataset.chave, Number(botao.dataset.passo)));
});

estoqueCarrinhoFormulario.querySelector('.estoque-formas').addEventListener('click', (evento) => {
  const botao = evento.target.closest('button[data-forma]');
  if (!botao) return;
  estoqueFormaEscolhida = botao.dataset.forma;
  botao.parentElement.querySelectorAll('button').forEach((cada) => cada.setAttribute('aria-pressed', String(cada === botao)));
  document.getElementById('estoque-pix-obs').hidden = estoqueFormaEscolhida !== 'pix';
  estoqueFiadoPessoaCampo.hidden = estoqueFormaEscolhida !== 'fiado';
  if (estoqueFormaEscolhida !== 'fiado') estoqueFiadoSugestoesElemento.hidden = true;
  exibirCarrinho();
  if (estoqueFormaEscolhida === 'fiado') estoqueFiadoPessoaCampo.focus();
});

const estoqueFiadoPessoaCampo = document.getElementById('estoque-fiado-pessoa');
const estoqueFiadoSugestoesElemento = document.getElementById('estoque-fiado-sugestoes');
const ESTOQUE_FIADO_SUGESTOES_MAXIMO = 8;

// Clientes do Fiado que batem com o digitado (sem acento; cada palavra precisa aparecer). Campo vazio = todos.
function estoqueFiltrarClientes(nomes, digitado) {
  const palavras = normalizarNomeContaExtrato(digitado).split(' ').filter(Boolean);
  return nomes.filter((nome) => {
    const alvo = normalizarNomeContaExtrato(nome);
    return palavras.every((palavra) => alvo.includes(palavra));
  });
}

// Mostra a lista de clientes embaixo do campo (a sugestão do navegador só aparece digitando e falha
// no celular). Os nomes vêm do datalist do Fiado, preenchido ao carregar o Fiado.
function exibirSugestoesClienteFiado() {
  const nomes = [...document.querySelectorAll('#fiado-pessoas-datalist option')].map((opcao) => opcao.value);
  const digitado = estoqueFiadoPessoaCampo.value.trim();
  const achados = estoqueFiltrarClientes(nomes, digitado)
    .filter((nome) => chavePessoaFiado(nome) !== chavePessoaFiado(digitado))
    .slice(0, ESTOQUE_FIADO_SUGESTOES_MAXIMO);
  estoqueFiadoSugestoesElemento.innerHTML = achados
    .map((nome) => `<li role="option"><button type="button" data-nome="${escaparHtml(nome)}">${escaparHtml(nome)}</button></li>`).join('');
  estoqueFiadoSugestoesElemento.hidden = !achados.length || estoqueFiadoPessoaCampo.hidden;
}
estoqueFiadoPessoaCampo.addEventListener('focus', exibirSugestoesClienteFiado);
estoqueFiadoPessoaCampo.addEventListener('input', exibirSugestoesClienteFiado);
// Sai do campo: esconde (um pouco depois, para o toque no nome chegar antes).
estoqueFiadoPessoaCampo.addEventListener('blur', () => setTimeout(() => { estoqueFiadoSugestoesElemento.hidden = true; }, 150));
// pointerdown evita que o campo perca o foco antes do toque no nome contar.
estoqueFiadoSugestoesElemento.addEventListener('pointerdown', (evento) => evento.preventDefault());
estoqueFiadoSugestoesElemento.addEventListener('click', (evento) => {
  const botao = evento.target.closest('button[data-nome]');
  if (!botao) return;
  estoqueFiadoPessoaCampo.value = botao.dataset.nome;
  estoqueFiadoSugestoesElemento.hidden = true;
});
const estoqueRecebidoCampo = document.getElementById('estoque-recebido');
aplicarMascaraMoney(estoqueRecebidoCampo);

// Troco da venda em dinheiro: recebido menos o total (null sem recebido). Negativo = falta dinheiro.
function estoqueTroco(recebido, total) {
  if (!(recebido > 0) || total == null) return null;
  return round2(recebido - total);
}

// Mostra o campo Recebido e o Troco só com Dinheiro escolhido.
function exibirTroco() {
  const dinheiro = estoqueFormaEscolhida === 'dinheiro';
  document.getElementById('estoque-troco-linha').hidden = !dinheiro;
  const troco = dinheiro ? estoqueTroco(parseMoney(document.getElementById('estoque-recebido').value || '0'), estoqueTotalDoCarrinho()) : null;
  const linha = document.getElementById('estoque-troco-total');
  linha.hidden = troco === null;
  if (troco === null) return;
  linha.classList.toggle('estoque-troco-falta', troco < 0);
  linha.querySelector('span').textContent = troco < 0 ? 'Falta' : 'Troco';
  document.getElementById('estoque-troco-valor').textContent = formatMoney(Math.abs(troco));
}
estoqueRecebidoCampo.addEventListener('input', exibirTroco);

// Descrição da venda fiado no Fiado: "2x Moranguete, Papel Higiênico Best".
function estoqueDescricaoDoFiado(itens) {
  return itens.map((item) => `${item.quantidade > 1 ? `${item.quantidade}x ` : ''}${item.nome}`).join(', ');
}

// Lança a venda fiado do balcão no Fiado (tipo venda, data de hoje, origem balcao:<id da venda>),
// reaproveitando a grafia do nome que já existe no Fiado. O recebimento segue o Fiado de sempre.
async function lancarFiadoDoBalcao(vendaId, pessoa, total, itens) {
  const { data: nomes, error } = await supabase.from(FIADO_TABELA).select('pessoa_nome');
  if (error) return { error };
  const existente = nomes.find((linha) => chavePessoaFiado(linha.pessoa_nome) === chavePessoaFiado(pessoa))?.pessoa_nome;
  return supabase.from(FIADO_TABELA).insert({
    tipo: 'venda', pessoa_nome: existente || pessoa, valor: total, data: hojeISO(),
    descricao: estoqueDescricaoDoFiado(itens), origem: `balcao:${vendaId}`,
  });
}

// Grava a venda e os itens. Se os itens falharem, apaga a venda para não ficar venda sem item.
estoqueCarrinhoFormulario.addEventListener('submit', async (evento) => {
  evento.preventDefault();
  if (!estoqueCarrinho.length) return;
  estoqueCarrinhoErroElemento.hidden = true;
  estoqueCarrinhoFinalizarBotao.disabled = true;
  const subtotal = estoqueCarrinhoTotal(estoqueCarrinho);
  const total = estoqueTotalDoCarrinho();
  if (total === null) return;
  // Fiado: precisa da cliente; a venda nasce paga (baixa o estoque) e o valor vira dívida no Fiado.
  const fiado = estoqueFormaEscolhida === 'fiado';
  const pessoaDigitada = estoqueFiadoPessoaCampo.value.trim().replace(/\s+/g, ' ');
  if (fiado && !pessoaDigitada) {
    estoqueCarrinhoErroElemento.textContent = 'Informe A Cliente Do Fiado';
    estoqueCarrinhoErroElemento.hidden = false;
    estoqueCarrinhoFinalizarBotao.disabled = false;
    estoqueFiadoPessoaCampo.focus();
    return;
  }
  // Venda zerada (desconto do valor todo) nasce paga em qualquer forma: só baixa o estoque.
  const paga = estoqueFormaEscolhida === 'dinheiro' || fiado || total === 0;
  const { data: venda, error } = await supabase.from(VENDAS_BALCAO_TABELA).insert({
    forma: estoqueFormaEscolhida,
    total,
    desconto: total < subtotal ? round2(subtotal - total) : 0,
    acrescimo: total > subtotal ? round2(total - subtotal) : 0,
    situacao: paga ? 'paga' : 'aguardando',
    paga_em: paga ? new Date().toISOString() : null,
  }).select('id').single();
  const { error: erroItens } = error ? { error } : await supabase.from(VENDAS_BALCAO_ITENS_TABELA).insert(
    estoqueCarrinho.map((item) => ({
      venda_id: venda.id, produto_id: item.produtoId, variacao_id: item.variacaoId, nome: item.nome, preco: item.preco, quantidade: item.quantidade,
    })),
  );
  const { error: erroFiado } = erroItens || !fiado || total === 0 ? { error: null }
    : await lancarFiadoDoBalcao(venda.id, pessoaDigitada, total, estoqueCarrinho);
  if (erroItens || erroFiado) {
    if (venda) await supabase.from(VENDAS_BALCAO_TABELA).delete().eq('id', venda.id);
    estoqueCarrinhoErroElemento.textContent = 'Não Foi Possível Salvar A Venda';
    estoqueCarrinhoErroElemento.hidden = false;
    estoqueCarrinhoFinalizarBotao.disabled = false;
    return;
  }
  estoqueCarrinhoDescontoCampo.value = '';
  estoqueMudarTipoAjuste(false);
  estoqueFiadoPessoaCampo.value = '';
  estoqueRecebidoCampo.value = '';
  estoqueTrocarCarrinho([]);
  mostrarAviso('Salvo');
  await carregarVendasBalcao();
  if (estoqueFormaEscolhida === 'pix' && !paga) abrirPixDaVenda({ id: venda.id, total });
  if (estoqueFormaEscolhida === 'cartao' && !paga) vigiarCartaoDaVenda(venda.id);
  if (paga) baixarEstoqueDoBalcao();
});

// Limpar: esvazia o carrinho em montagem (itens, desconto/acréscimo, Recebido e Cliente) sem pergunta,
// com Desfazer por 6 s. Vendas já registradas não mudam.
const estoqueCarrinhoLimparBotao = document.getElementById('estoque-carrinho-limpar');
estoqueCarrinhoLimparBotao.addEventListener('click', () => {
  if (!estoqueCarrinho.length) return;
  const antes = {
    carrinho: estoqueCarrinho,
    ajuste: estoqueCarrinhoDescontoCampo.value,
    acrescimo: estoqueAjusteEhAcrescimo(),
    cliente: estoqueFiadoPessoaCampo.value,
    recebido: estoqueRecebidoCampo.value,
  };
  estoqueCarrinhoDescontoCampo.value = '';
  estoqueMudarTipoAjuste(false);
  estoqueFiadoPessoaCampo.value = '';
  estoqueRecebidoCampo.value = '';
  estoqueTrocarCarrinho([]);
  mostrarAviso('Carrinho Limpo', {
    desfazer: () => {
      estoqueCarrinhoDescontoCampo.value = antes.ajuste;
      estoqueMudarTipoAjuste(antes.acrescimo);
      estoqueFiadoPessoaCampo.value = antes.cliente;
      estoqueRecebidoCampo.value = antes.recebido;
      estoqueTrocarCarrinho(antes.carrinho);
    },
  });
});

// ----- Leitor de código de barras -----
// O leitor USB funciona como teclado: "digita" o código muito rápido e (quase sempre) aperta Enter.
// Em qualquer tela, com o app aberto, uma rajada de LEITOR_MINIMO+ teclas com no máximo
// LEITOR_INTERVALO_MS entre elas vira leitura: o produto com esse código de barras (ou SKU) entra no
// carrinho (+1) e, se estiver em outra tela, o app vai para Vendas. A leitura pode terminar com Enter,
// Tab ou numa pausa de LEITOR_PAUSA_MS.
// Digitação de gente é bem mais lenta e não é tocada; se a leitura cair num campo, o campo volta ao
// que tinha antes e o Enter do leitor não envia o formulário.
// Ajuste: se o leitor não for reconhecido, aumente LEITOR_INTERVALO_MS (ex.: 80); se digitar rápido
// virar leitura sem querer, diminua (ex.: 35).
const LEITOR_INTERVALO_MS = 50;
const LEITOR_MINIMO = 6;
const LEITOR_PAUSA_MS = 120;
let leitorEstado = { texto: '', ultimaMs: 0 };
let leitorUltimaTeclaMs = -Infinity;
let leitorCampo = null;
let leitorPausaTimer = null;

// Uma tecla na rajada: devolve o estado novo e, no Enter de uma rajada longa, o código lido.
// Tecla lenta (mais de LEITOR_INTERVALO_MS depois da anterior) começa uma rajada nova.
function leitorTecla(estado, tecla, agoraMs) {
  if (tecla === 'Enter') {
    const rapido = agoraMs - estado.ultimaMs <= LEITOR_INTERVALO_MS * 3;
    return { estado: { texto: '', ultimaMs: agoraMs }, codigo: rapido && estado.texto.length >= LEITOR_MINIMO ? estado.texto : null };
  }
  if (tecla.length !== 1) return { estado: { texto: '', ultimaMs: 0 }, codigo: null };
  const continua = estado.texto && agoraMs - estado.ultimaMs <= LEITOR_INTERVALO_MS;
  return { estado: { texto: continua ? estado.texto + tecla : tecla, ultimaMs: agoraMs }, codigo: null };
}

// Fim por pausa (leitor sem Enter): o código, se a rajada for longa.
function leitorCodigoDaPausa(estado) {
  return estado.texto.length >= LEITOR_MINIMO ? estado.texto : null;
}

// Linha do Vendas com o código lido: código de barras exato, depois o mesmo número sem zeros à
// esquerda (EAN-13 x UPC-A), depois o SKU (sem diferença de maiúsculas).
function leitorAcharProduto(linhas, codigo) {
  const lido = String(codigo).trim();
  const semZeros = (texto) => texto.replace(/^0+/, '');
  return linhas.find((linha) => linha.codigoBarras && linha.codigoBarras.trim() === lido)
    ?? (/^\d+$/.test(lido) ? linhas.find((linha) => linha.codigoBarras && semZeros(linha.codigoBarras.trim()) === semZeros(lido)) : null)
    ?? linhas.find((linha) => linha.sku && linha.sku.toLowerCase() === lido.toLowerCase())
    ?? null;
}

// Bipe curto (achou: agudo; não achou: grave) e vibração no celular.
let leitorAudio = null;
function leitorBipe(achou) {
  vibrar(achou ? 30 : [40, 60, 40]);
  try {
    leitorAudio ??= new AudioContext();
    const oscilador = leitorAudio.createOscillator();
    const volume = leitorAudio.createGain();
    oscilador.frequency.value = achou ? 1400 : 300;
    volume.gain.value = 0.08;
    oscilador.connect(volume).connect(leitorAudio.destination);
    oscilador.start();
    oscilador.stop(leitorAudio.currentTime + (achou ? 0.08 : 0.25));
  } catch {
    // Sem som no aparelho: segue só com o aviso.
  }
}

// Código lido: devolve o campo ao que era, acha o produto (lê o espelho se ainda não leu) e põe no carrinho.
async function leitorCodigoLido(codigo) {
  if (leitorCampo) {
    leitorCampo.elemento.value = leitorCampo.valor;
    leitorCampo.elemento.dispatchEvent(new Event('input', { bubbles: true }));
  }
  leitorCampo = null;
  if (!estoqueLinhas.length) await lerEspelhoDeProdutos();
  const linha = leitorAcharProduto(estoqueLinhas, codigo);
  if (!linha) {
    leitorBipe(false);
    mostrarAvisoErro(`Código Não Encontrado · ${codigo}`);
    return;
  }
  if (linha.preco == null) {
    leitorBipe(false);
    mostrarAvisoErro(`Produto Sem Preço · ${linha.nome}`);
    return;
  }
  estoqueTrocarCarrinho(estoqueCarrinhoAdicionar(estoqueCarrinho, linha));
  leitorBipe(true);
  // Em outra tela, vai para Vendas (pedido do Victor, 13/12), já no modo Vender.
  if (telaAtual !== 'estoque') navegarPara('estoque');
  document.querySelector('#estoque-modos [data-modo="vender"]')?.click();
  const noCarrinho = estoqueCarrinho.find((item) => item.chave === linha.chave)?.quantidade ?? 1;
  mostrarAviso(`${linha.nome} · ${noCarrinho} No Carrinho${estoqueZerado(linha) ? ' · Sem Estoque' : ''}`);
}

// Escuta todas as teclas (antes de qualquer outro tratamento) para reconhecer a rajada do leitor.
document.addEventListener('keydown', (evento) => {
  if (evento.ctrlKey || evento.metaKey || evento.altKey || evento.isComposing || evento.repeat) return;
  if (['Shift', 'CapsLock'].includes(evento.key)) return;
  const agora = performance.now();
  const anterior = leitorEstado;
  if (evento.key === 'Tab' && anterior.texto.length >= LEITOR_MINIMO) {
    evento.preventDefault();
    evento.stopImmediatePropagation();
    clearTimeout(leitorPausaTimer);
    leitorEstado = { texto: '', ultimaMs: 0 };
    leitorCodigoLido(anterior.texto);
    return;
  }
  const { estado, codigo } = leitorTecla(anterior, evento.key, agora);
  leitorEstado = estado;
  clearTimeout(leitorPausaTimer);
  if (evento.key === 'Enter') {
    if (!codigo && anterior.texto.length < LEITOR_MINIMO) return;
    evento.preventDefault();
    evento.stopImmediatePropagation();
    if (codigo) leitorCodigoLido(codigo);
    return;
  }
  if (!estado.texto) return;
  leitorUltimaTeclaMs = agora;
  if (estado.texto.length === 1) {
    // Começo de rajada: guarda o campo como estava, para desfazer se virar leitura.
    const alvo = evento.target;
    leitorCampo = (alvo instanceof HTMLInputElement || alvo instanceof HTMLTextAreaElement) && !alvo.readOnly
      ? { elemento: alvo, valor: alvo.value }
      : null;
  }
  leitorPausaTimer = setTimeout(() => {
    const lido = leitorCodigoDaPausa(leitorEstado);
    leitorEstado = { texto: '', ultimaMs: 0 };
    if (lido) leitorCodigoLido(lido);
  }, LEITOR_PAUSA_MS);
}, true);

// ----- Histórico de vendas -----
// Lista as vendas do período escolhido (balcão do app e as de fora do app), agrupadas por dia, a mais
// recente em cima. Cada venda abre e fecha os produtos; as abertas continuam abertas ao recarregar.
const estoqueHistoricoElemento = document.getElementById('estoque-historico');
const estoqueAguardandoContadorElemento = document.getElementById('estoque-aguardando-contador');
const ESTOQUE_HISTORICO_LIMITE = 500;
const ESTOQUE_DIAS_DA_SEMANA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
let estoqueHistoricoPeriodo = 'semana';
const estoqueVendasAbertas = new Set();

// Primeiro dia (YYYY-MM-DD) do período do Histórico: Hoje, 7 Dias (hoje e os 6 antes), Mês; null em Tudo.
function estoqueInicioDoPeriodo(periodo, hoje) {
  if (periodo === 'hoje') return hoje;
  if (periodo === 'semana') return somarDiasISO(hoje, -6);
  if (periodo === 'mes') return `${hoje.slice(0, 7)}-01`;
  return null;
}

// Dia (YYYY-MM-DD) de um instante no fuso de São Paulo.
function diaEmSaoPaulo(instante) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instante));
}

// Rótulo do dia no Histórico: Hoje, Ontem ou "Qui · 11/12".
function estoqueRotuloDoDia(dia, hoje) {
  if (dia === hoje) return 'Hoje';
  if (dia === somarDiasISO(hoje, -1)) return 'Ontem';
  return `${ESTOQUE_DIAS_DA_SEMANA[diaDaSemanaISO(dia)]} · ${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
}

// Agrupa as vendas ({ quando, valor, cancelada, html }) por dia, o mais recente primeiro. Total e
// quantidade do dia não contam as canceladas.
function estoqueVendasPorDia(vendas) {
  const dias = new Map();
  [...vendas].sort((a, b) => Date.parse(b.quando) - Date.parse(a.quando)).forEach((venda) => {
    const dia = diaEmSaoPaulo(venda.quando);
    if (!dias.has(dia)) dias.set(dia, { dia, total: 0, quantidade: 0, vendas: [] });
    const grupo = dias.get(dia);
    grupo.vendas.push(venda);
    if (venda.cancelada) return;
    grupo.total = round2(grupo.total + Number(venda.valor));
    grupo.quantidade += 1;
  });
  return [...dias.values()];
}

async function carregarVendasBalcao() {
  if (modoTestes) return;
  const inicio = estoqueInicioDoPeriodo(estoqueHistoricoPeriodo, hojeISO());
  let consultaApp = supabase.from(VENDAS_BALCAO_TABELA)
    .select('id, criada_em, forma, total, desconto, acrescimo, situacao, paga_em, infinitepay_venda_id, estoque_baixado_em, estoque_devolvido_em, estoque_erro, vendas_balcao_itens(produto_id, variacao_id, nome, preco, quantidade)')
    .order('criada_em', { ascending: false }).limit(ESTOQUE_HISTORICO_LIMITE);
  // Vendas que entraram direto na maquininha ou no PDV (espelho ip_vendas), sem as que já são do app.
  let consultaFora = supabase.from('ip_vendas').select('id, data_hora, valor, tipo, status, origem, pedido_itens, comprador:dados->buyer->>name')
    .order('data_hora', { ascending: false }).limit(ESTOQUE_HISTORICO_LIMITE);
  if (inicio) {
    consultaApp = consultaApp.gte('criada_em', `${inicio}T00:00:00-03:00`);
    consultaFora = consultaFora.gte('data_hora', `${inicio}T00:00:00-03:00`);
  }
  const periodoPedido = estoqueHistoricoPeriodo;
  const [{ data, error }, { data: daMaquininha }, { data: pagadores }] = await Promise.all([
    consultaApp, consultaFora, supabase.from('vendas_pagadores').select('nome, venda, descricao'),
  ]);
  if (periodoPedido !== estoqueHistoricoPeriodo) return;
  if (error) {
    estoqueListaVendasElemento.innerHTML = '<li class="estado-vazio">Erro Ao Carregar Vendas</li>';
    return;
  }
  const pagadoresFora = (pagadores ?? []).filter((linha) => !linha.venda).map((linha) => linha.nome);
  const comDescricao = (pagadores ?? []).filter((linha) => linha.venda && linha.descricao);
  const externas = vendasDeFora(daMaquininha ?? [], data, pagadoresFora)
    .map((venda) => ({ ...venda, descricao: descricaoDoPagador(venda.comprador, comDescricao) }));
  const vendas = [
    ...data.map((venda) => ({ quando: venda.criada_em, valor: venda.total, cancelada: venda.situacao === 'cancelada', html: htmlDaVendaBalcao(venda) })),
    ...externas.map((venda) => ({ quando: venda.data_hora, valor: venda.valor, cancelada: false, html: htmlDaVendaDeFora(venda) })),
  ];
  const hoje = hojeISO();
  estoqueListaVendasElemento.innerHTML = vendas.length
    ? estoqueVendasPorDia(vendas).map((grupo) => `
      <li class="estoque-vendas-dia">
        <span class="estoque-vendas-dia-nome">${estoqueRotuloDoDia(grupo.dia, hoje)}</span>
        <span class="estoque-vendas-dia-resumo">${grupo.quantidade} ${grupo.quantidade === 1 ? 'Venda' : 'Vendas'} · ${formatMoney(grupo.total)}</span>
      </li>${grupo.vendas.map((venda) => venda.html).join('')}`).join('')
    : estadoVazio('vendas');
  estoqueVendasDoDia = data;
  // Contador no botão Histórico: vendas de hoje que ainda aguardam pagamento.
  const aguardando = data.filter((venda) => venda.situacao === 'aguardando' && diaEmSaoPaulo(venda.criada_em) === hoje).length;
  estoqueAguardandoContadorElemento.hidden = !aguardando;
  estoqueAguardandoContadorElemento.textContent = String(aguardando);
}

// Linhas dos produtos de uma venda (aberta): "2× Moranguete" e o subtotal quando o preço é conhecido.
function estoqueHtmlDosProdutos(itens, comPreco) {
  return itens.map((item) => `
        <li>
          <span><strong>${item.quantidade}×</strong> ${escaparHtml(item.nome ?? 'Item')}</span>
          ${comPreco && item.preco != null ? `<span>${formatMoney(round2(Number(item.preco) * item.quantidade))}</span>` : ''}
        </li>`).join('');
}

// Venda do app (balcão) no Histórico: resumo sempre visível (forma, total, hora, situação, prévia dos
// itens); tocar abre os produtos com quantidade e subtotal. Botões ficam no pé, fora do abre e fecha.
function htmlDaVendaBalcao(venda) {
  const hora = new Date(venda.criada_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
  const unidades = venda.vendas_balcao_itens.reduce((soma, item) => soma + item.quantidade, 0);
  const aguardando = venda.situacao === 'aguardando';
  const itens = venda.vendas_balcao_itens.map((item) => `${item.quantidade > 1 ? `${item.quantidade}× ` : ''}${item.nome}`).join(', ');
  const desconto = [
    Number(venda.desconto) > 0 ? `<li class="estoque-venda-desconto"><span>Desconto</span><span>−${formatMoney(Number(venda.desconto))}</span></li>` : '',
    Number(venda.acrescimo) > 0 ? `<li class="estoque-venda-desconto"><span>Acréscimo</span><span>+${formatMoney(Number(venda.acrescimo))}</span></li>` : '',
  ].join('');
  const botoes = [
    aguardando && venda.forma === 'pix' ? '<button type="button" class="estoque-venda-qr">Mostrar QR</button>' : '',
    venda.estoque_erro ? '<button type="button" class="estoque-venda-tentar">Tentar De Novo</button>' : '',
    aguardando && venda.forma === 'cartao' ? '<button type="button" class="estoque-venda-recebi">Recebi</button>' : '',
    aguardando || venda.situacao === 'paga' ? '<button type="button" class="estoque-venda-cancelar">Cancelar</button>' : '',
  ].join('');
  return `
    <li class="estoque-venda estoque-venda-${venda.situacao}${venda.estoque_erro ? ' estoque-venda-com-erro' : ''}" data-id="${venda.id}">
      <details class="estoque-venda-detalhes" data-chave="${venda.id}"${estoqueVendasAbertas.has(String(venda.id)) ? ' open' : ''}>
        <summary class="estoque-venda-resumo">
          <span class="estoque-venda-forma">${ESTOQUE_FORMAS[venda.forma] ?? venda.forma} · ${unidades} ${unidades === 1 ? 'Item' : 'Itens'}</span>
          <span class="estoque-venda-total">${formatMoney(venda.total)}</span>
          <span class="estoque-venda-hora">${hora}${estoqueTextoDaBaixa(venda)}</span>
          <span class="estoque-venda-situacao">${aguardando && estoqueCartoesEmDuvida.has(String(venda.id)) ? 'Confira: Valor Repetido' : ESTOQUE_SITUACOES[venda.situacao] ?? venda.situacao}</span>
          ${itens ? `<span class="estoque-venda-itens">${escaparHtml(itens)}</span>` : ''}
        </summary>
        <ul class="estoque-venda-produtos">${estoqueHtmlDosProdutos(venda.vendas_balcao_itens, true)}${desconto}</ul>
      </details>
      ${botoes ? `<span class="estoque-venda-botoes">${botoes}</span>` : ''}
    </li>`;
}

const VENDA_FORA_TIPOS = { contactless: 'Aproximação', credit: 'Crédito', debit: 'Débito', pix: 'Pix', money: 'Dinheiro' };
const VENDA_FORA_ORIGENS = { pdv: 'PDV', banking: 'Maquininha' };
const VENDA_FORA_JANELA_PIX_MS = 3 * 60 * 1000;

// Vendas do espelho ip_vendas que não são do app: tira as do cartão já casadas (cartao:<id>) e, no Pix
// (o id da lista não é o do extrato), um Pix de mesmo valor até 3 min da hora em que a venda Pix do app
// ficou paga. Cada venda do app tira uma só. Recusadas/canceladas ficam de fora.
// Diz se o comprador (nome que a InfinitePay manda na venda Pix) é um dos nomes de vendas_pagadores:
// mesmo nome, com sufixo (" LTDA ME"), sem o "LTDA" ou com CNPJ antes.
function compradorForaDasVendas(comprador, nomes) {
  const pagador = textoDeBusca(String(comprador ?? '')).replace(/\s+/g, ' ').trim().replace(/^[\d./-]+\s+/, '');
  if (!pagador) return false;
  return nomes.some((nome) => {
    const inicio = textoDeBusca(nome.replace(/\s+ltda$/i, '')).replace(/\s+/g, ' ').trim();
    return pagador === inicio || pagador.startsWith(`${inicio} `);
  });
}

// Descrição do De/Para (vendas_pagadores com venda = true) para o comprador, ou null.
function descricaoDoPagador(comprador, pagadores) {
  return pagadores.find((linha) => compradorForaDasVendas(comprador, [linha.nome]))?.descricao ?? null;
}

function vendasDeFora(daMaquininha, doApp, pagadoresFora = []) {
  const casadasCartao = new Set(doApp.map((venda) => venda.infinitepay_venda_id).filter((id) => id?.startsWith('cartao:')));
  const pixDoApp = doApp.filter((venda) => venda.forma === 'pix' && venda.paga_em && venda.situacao !== 'aguardando');
  const usados = new Set();
  const casadasDinheiro = casarDinheiroDoBalcao(doApp, daMaquininha).casadas;
  return daMaquininha.filter((venda) => {
    if (!['approved', 'complete'].includes(venda.status) || !(Number(venda.valor) > 0)) return false;
    if (compradorForaDasVendas(venda.comprador, pagadoresFora)) return false;
    if (casadasCartao.has(`cartao:${venda.id}`) || casadasDinheiro.has(venda.id)) return false;
    if (venda.tipo !== 'pix') return true;
    const doApp = pixDoApp.find((cada) => !usados.has(cada.id)
      && Math.round(Number(cada.total) * 100) === Math.round(Number(venda.valor) * 100)
      && Math.abs(Date.parse(cada.paga_em) - Date.parse(venda.data_hora)) <= VENDA_FORA_JANELA_PIX_MS);
    if (!doApp) return true;
    usados.add(doApp.id);
    return false;
  });
}

// Venda da maquininha ou do PDV no Histórico (só leitura, sem botões). Só a do PDV deles tem produtos.
function htmlDaVendaDeFora(venda) {
  const hora = new Date(venda.data_hora).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
  const origem = venda.tipo === 'pix' && venda.origem !== 'pdv' ? 'Pix' : VENDA_FORA_ORIGENS[venda.origem] ?? 'InfinitePay';
  const tipo = VENDA_FORA_TIPOS[venda.tipo] ?? venda.tipo ?? '';
  const titulo = venda.descricao || (origem === tipo || !tipo ? origem : `${origem} · ${tipo}`);
  // Itens das vendas do PDV deles (lidos uma vez do detalhe da venda pela Edge Function). Sem preço:
  // não se sabe se o preço que a InfinitePay manda é da unidade ou da linha.
  const produtos = venda.pedido_itens ?? [];
  const itens = produtos.map((item) => `${item.quantidade > 1 ? `${item.quantidade}× ` : ''}${item.nome ?? 'Item'}`).join(', ');
  const resumo = `
          <span class="estoque-venda-forma">${escaparHtml(titulo)}</span>
          <span class="estoque-venda-total">${formatMoney(Number(venda.valor))}</span>
          <span class="estoque-venda-hora">${hora} · Fora Do App</span>
          <span class="estoque-venda-situacao">Paga</span>
          ${itens ? `<span class="estoque-venda-itens">${escaparHtml(itens)}</span>` : ''}`;
  const chave = `fora-${venda.id}`;
  return `
    <li class="estoque-venda estoque-venda-paga estoque-venda-de-fora">
      ${produtos.length ? `
      <details class="estoque-venda-detalhes" data-chave="${escaparHtml(chave)}"${estoqueVendasAbertas.has(chave) ? ' open' : ''}>
        <summary class="estoque-venda-resumo">${resumo}</summary>
        <ul class="estoque-venda-produtos">${estoqueHtmlDosProdutos(produtos, false)}</ul>
      </details>` : `<div class="estoque-venda-resumo">${resumo}</div>`}
    </li>`;
}

// Lembra as vendas abertas para continuarem abertas quando a lista é redesenhada (a cada ~5 min).
estoqueListaVendasElemento.addEventListener('toggle', (evento) => {
  const chave = evento.target.dataset?.chave;
  if (!chave) return;
  if (evento.target.open) estoqueVendasAbertas.add(chave);
  else estoqueVendasAbertas.delete(chave);
}, true);

// Período do Histórico (Hoje, 7 Dias, Mês, Tudo): busca de novo no banco só aquele período.
document.getElementById('estoque-historico-periodo').addEventListener('click', (evento) => {
  const botao = evento.target.closest('button[data-periodo]');
  if (!botao) return;
  estoqueHistoricoPeriodo = botao.dataset.periodo;
  botao.parentElement.querySelectorAll('button').forEach((cada) => cada.setAttribute('aria-pressed', String(cada === botao)));
  carregarVendasBalcao();
});

// Vender ou Histórico: a tela mostra uma parte por vez (o Histórico usa a largura toda).
document.getElementById('estoque-modos').addEventListener('click', (evento) => {
  const botao = evento.target.closest('button[data-modo]');
  if (!botao) return;
  document.getElementById('view-estoque').dataset.modo = botao.dataset.modo;
  botao.parentElement.querySelectorAll('button').forEach((cada) => cada.setAttribute('aria-pressed', String(cada === botao)));
  estoqueHistoricoElemento.hidden = botao.dataset.modo !== 'historico';
  if (botao.dataset.modo === 'historico') carregarVendasBalcao();
});

let estoqueVendasDoDia = [];
const ESTOQUE_SITUACOES = { aguardando: 'Aguardando', paga: 'Paga', cancelada: 'Cancelada' };

// ----- Baixa de estoque na InfinitePay -----
// Venda paga (dinheiro ao finalizar, Recebi, Pix ou cartão casados) baixa a quantidade dos produtos
// no catálogo da InfinitePay pela Edge Function (ação 'baixar_estoque', a única que grava lá). Roda
// também na rodada do extrato (~5 min), para pegar o que ficou para trás. Só vendas criadas a partir
// de BAIXA_ESTOQUE_DESDE (o mesmo valor da Edge Function).
const BAIXA_ESTOQUE_DESDE = '2026-12-12T17:30:00-03:00';
let estoqueBaixando = false;

// Situação da baixa, ao lado da hora na lista de vendas (só para venda paga que entra na baixa).
function estoqueTextoDaBaixa(venda) {
  if (venda.estoque_devolvido_em) return venda.estoque_erro ? ' · Devolução Falhou' : ' · Estoque Devolvido';
  if (venda.situacao === 'cancelada' && venda.estoque_baixado_em) return venda.estoque_erro ? ' · Devolução Falhou' : ' · Devolução Pendente';
  if (venda.estoque_baixado_em) return ' · Estoque Baixado';
  if (venda.estoque_erro) return ' · Baixa Falhou';
  if (venda.situacao === 'paga' && Date.parse(venda.criada_em) >= Date.parse(BAIXA_ESTOQUE_DESDE)) return ' · Baixa Pendente';
  return '';
}

// Tira da lista do Estoque (na memória) as unidades que acabaram de baixar, sem reler o catálogo.
function estoqueDescontarBaixados(linhas, baixados) {
  return linhas.map((linha) => {
    const vendidas = baixados
      .filter((item) => item.produto_id === linha.produtoId && (item.variacao_id ?? null) === (linha.variacaoId ?? null))
      .reduce((soma, item) => soma + item.quantidade, 0);
    return vendidas && linha.controlaEstoque ? { ...linha, quantidade: Math.max((linha.quantidade ?? 0) - vendidas, 0) } : linha;
  });
}

// Baixa de estoque na InfinitePay: o backend .NET faz (PUT do produto); resposta { estado, baixados, falha? }.
async function baixarEstoqueInfinitepay() {
  try {
    marcarConsultaInfinitepay(1);
    const resposta = await chamarBackend('/infinitepay/estoque/baixar', { method: 'POST', body: '{}' })
      .finally(() => marcarConsultaInfinitepay(-1));
    registrarLimiteInfinitepay(resposta);
    return resposta;
  } catch (erro) {
    console.warn('Backend não baixou o estoque', erro);
    return { estado: 'erro' };
  }
}

// Pede a baixa das vendas pagas pendentes (uma chamada por vez nesta aba).
async function baixarEstoqueDoBalcao() {
  if (estoqueBaixando || modoTestes || Date.now() < infinitepayPausaAteMs) return;
  estoqueBaixando = true;
  const resposta = await baixarEstoqueInfinitepay().finally(() => { estoqueBaixando = false; });
  if (resposta?.baixados?.length) {
    estoqueLinhas = estoqueDescontarBaixados(estoqueLinhas, resposta.baixados);
    if (estoqueLinhas.length) exibirEstoque();
  }
  if (resposta?.baixados?.length || resposta?.falha) carregarVendasBalcao();
  if (resposta?.falha) mostrarAvisoErro('Baixa De Estoque Falhou');
}

// Cancela a venda (desistência ou devolução): fica na lista como Cancelada, sem pergunta, com Desfazer
// que volta à situação de antes. Venda paga já baixada devolve as unidades ao estoque da InfinitePay,
// mas só depois do prazo do Desfazer (ESTOQUE_DEVOLVER_APOS_MS), para um toque errado não gravar lá.
const ESTOQUE_DEVOLVER_APOS_MS = 8 * 1000;
async function cancelarVendaBalcao(id) {
  const anterior = estoqueVendasDoDia.find((venda) => venda.id === id)?.situacao ?? 'aguardando';
  const { error } = await supabase.from(VENDAS_BALCAO_TABELA).update({ situacao: 'cancelada' }).eq('id', id).eq('situacao', anterior);
  if (error) {
    mostrarAvisoErro('Não Foi Possível Cancelar');
    return;
  }
  if (estoquePixVendaAberta === id) estoquePixJanela.close();
  // Venda fiado cancelada sai também do Fiado (o Desfazer põe de volta).
  const { data: fiadoApagado } = await supabase.from(FIADO_TABELA).delete().eq('origem', `balcao:${id}`).select('*');
  if (fiadoApagado?.length) carregarFiado();
  carregarVendasBalcao();
  if (anterior === 'paga') setTimeout(baixarEstoqueDoBalcao, ESTOQUE_DEVOLVER_APOS_MS);
  mostrarAviso('Venda Cancelada', {
    desfazer: async () => {
      const { error: erroDesfazer } = await supabase.from(VENDAS_BALCAO_TABELA).update({ situacao: anterior }).eq('id', id).eq('situacao', 'cancelada');
      if (!erroDesfazer && fiadoApagado?.length) await supabase.from(FIADO_TABELA).insert(fiadoApagado);
      if (erroDesfazer) mostrarAvisoErro('Não Foi Possível Desfazer');
      if (fiadoApagado?.length) carregarFiado();
      carregarVendasBalcao();
    },
  });
}

// Marca na mão como paga uma venda que aguarda. Carrinho no cartão em dúvida liga o pagamento sugerido
// (mesmo valor), para a venda da maquininha não aparecer de novo como venda de fora.
async function marcarVendaBalcaoPaga(id) {
  const sugerido = estoqueCartoesEmDuvida.get(String(id));
  const { error } = await supabase.from(VENDAS_BALCAO_TABELA)
    .update(sugerido
      ? { situacao: 'paga', paga_em: sugerido.pagaEm, infinitepay_venda_id: sugerido.origem }
      : { situacao: 'paga', paga_em: new Date().toISOString() })
    .eq('id', id).eq('situacao', 'aguardando');
  if (!error && sugerido) {
    estoqueCartoesEmDuvida.delete(String(id));
    // Os outros carrinhos do mesmo valor seguem em dúvida até a próxima conferência.
  }
  if (error) {
    mostrarAvisoErro('Não Foi Possível Salvar');
    return false;
  }
  carregarVendasBalcao();
  baixarEstoqueDoBalcao();
  return true;
}

// Tentar De Novo: limpa o erro da baixa e pede de novo.
estoqueListaVendasElemento.addEventListener('click', async (evento) => {
  const botao = evento.target.closest('.estoque-venda-tentar');
  if (!botao) return;
  botao.disabled = true;
  await supabase.from(VENDAS_BALCAO_TABELA).update({ estoque_erro: null }).eq('id', botao.closest('[data-id]').dataset.id);
  await baixarEstoqueDoBalcao();
  carregarVendasBalcao();
});

estoqueListaVendasElemento.addEventListener('click', async (evento) => {
  const botao = evento.target.closest('.estoque-venda-cancelar, .estoque-venda-recebi');
  if (!botao) return;
  botao.disabled = true;
  const id = botao.closest('[data-id]').dataset.id;
  if (botao.classList.contains('estoque-venda-cancelar')) cancelarVendaBalcao(id);
  else if (await marcarVendaBalcaoPaga(id)) mostrarAviso('Salvo');
});

exibirCarrinho();

// ----- Pix do balcão: QR estático com valor e conferência pelo extrato -----
// O QR segue o padrão BR Code do Banco Central (Pix Copia e Cola): chave CNPJ da loja e valor fixo,
// sem a integração de link da InfinitePay. A conferência casa a venda com um Pix recebido de mesmo
// valor feito entre 2 min antes e 60 min depois da venda (cada Pix paga uma venda só; a mais antiga
// primeiro). Roda junto com a leitura do extrato de sempre (a cada ~5 min); Conferir força a
// leitura e Recebi marca na mão.
const PIX_BALCAO_CHAVE = '47154673000160';
const PIX_BALCAO_NOME = 'AMMI STORE';
const PIX_BALCAO_CIDADE = 'SAO PAULO';
const PIX_BALCAO_ANTES_MS = 2 * 60 * 1000;
const PIX_BALCAO_DEPOIS_MS = 60 * 60 * 1000;
// Gerador de QR carregado só quando o QR abre (se o CDN falhar, o resto do app segue normal).
const QR_GERADOR_URL = 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.mjs';
const estoquePixJanela = document.getElementById('estoque-pix-janela');
let estoquePixVendaAberta = null;

// Campo do BR Code: id, tamanho com 2 dígitos e valor.
function pixCampo(id, valor) {
  return `${id}${String(valor.length).padStart(2, '0')}${valor}`;
}

// CRC16-CCITT (polinômio 0x1021, início 0xFFFF), o dígito verificador do fim do BR Code.
function pixCrc16(texto) {
  let crc = 0xFFFF;
  for (let indice = 0; indice < texto.length; indice += 1) {
    crc ^= texto.charCodeAt(indice) << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

// Texto do Pix Copia e Cola (o mesmo que vai no QR) para receber `valor` reais na chave da loja.
function pixCopiaECola({ chave, nome, cidade, valor }) {
  const limpar = (texto, maximo) => texto.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ]/g, '').toUpperCase().slice(0, maximo);
  const corpo = pixCampo('00', '01')
    + pixCampo('26', pixCampo('00', 'br.gov.bcb.pix') + pixCampo('01', chave))
    + pixCampo('52', '0000')
    + pixCampo('53', '986')
    + pixCampo('54', Number(valor).toFixed(2))
    + pixCampo('58', 'BR')
    + pixCampo('59', limpar(nome, 25))
    + pixCampo('60', limpar(cidade, 15))
    + pixCampo('62', pixCampo('05', '***'))
    + '6304';
  return corpo + pixCrc16(corpo);
}

// Casa vendas do balcão aguardando com pagamentos recebidos (Pix do extrato ou vendas da maquininha):
// mesmo valor em centavos, feito entre 2 min antes e 60 min depois da venda, cada pagamento uma vez só
// (os de `usados`, '<prefixo>:<id>', já pagaram outra venda). Devolve [{ vendaId, origem, pagaEm }].
function casarVendasDoBalcao(vendas, recebidos, usados, prefixo) {
  const tomados = new Set(usados);
  const porData = (campo) => (a, b) => Date.parse(a[campo]) - Date.parse(b[campo]);
  const livres = [...recebidos].sort(porData('data_hora'));
  return [...vendas].sort(porData('criada_em')).flatMap((venda) => {
    const criada = Date.parse(venda.criada_em);
    const pagamento = livres.find((cada) => !tomados.has(`${prefixo}:${cada.id}`)
      && Math.round(cada.valor * 100) === Math.round(Number(venda.total) * 100)
      && Date.parse(cada.data_hora) >= criada - PIX_BALCAO_ANTES_MS
      && Date.parse(cada.data_hora) <= criada + PIX_BALCAO_DEPOIS_MS);
    if (!pagamento) return [];
    tomados.add(`${prefixo}:${pagamento.id}`);
    return [{ vendaId: venda.id, origem: `${prefixo}:${pagamento.id}`, pagaEm: pagamento.data_hora }];
  });
}

// Cartão (decisão do Victor, 13/12): só casa sozinho quando não há dúvida de QUAL carrinho foi pago.
// Para cada valor, se há mais carrinhos aguardando do que pagamentos livres que servem a eles, nenhum
// desses carrinhos casa sozinho: ficam como dúvida, e o Recebi do carrinho certo liga o pagamento.
// Devolve { claras, duvidas: Map(vendaId → { origem, pagaEm }) } (o pagamento sugerido para o Recebi).
function separarCartoesEmDuvida(vendas, recebidos, usados, prefixo) {
  const tomados = new Set(usados);
  const serve = (venda, pagamento) => !tomados.has(`${prefixo}:${pagamento.id}`)
    && Math.round(pagamento.valor * 100) === Math.round(Number(venda.total) * 100)
    && Date.parse(pagamento.data_hora) >= Date.parse(venda.criada_em) - PIX_BALCAO_ANTES_MS
    && Date.parse(pagamento.data_hora) <= Date.parse(venda.criada_em) + PIX_BALCAO_DEPOIS_MS;
  const porValor = new Map();
  vendas.forEach((venda) => {
    const candidatos = recebidos.filter((pagamento) => serve(venda, pagamento));
    if (!candidatos.length) return;
    const centavos = Math.round(Number(venda.total) * 100);
    const grupo = porValor.get(centavos) ?? { vendas: [], pagamentos: new Map() };
    grupo.vendas.push({ venda, candidatos });
    candidatos.forEach((pagamento) => grupo.pagamentos.set(pagamento.id, pagamento));
    porValor.set(centavos, grupo);
  });
  const duvidas = new Map();
  porValor.forEach((grupo) => {
    if (grupo.vendas.length <= grupo.pagamentos.size) return;
    grupo.vendas.forEach(({ venda, candidatos }) => {
      const sugerido = [...candidatos].sort((a, b) => Date.parse(a.data_hora) - Date.parse(b.data_hora))[0];
      duvidas.set(String(venda.id), { origem: `${prefixo}:${sugerido.id}`, pagaEm: sugerido.data_hora });
    });
  });
  return { claras: vendas.filter((venda) => !duvidas.has(String(venda.id))), duvidas };
}
// Carrinhos no cartão em dúvida na última conferência (o Histórico mostra "Confira" e o Recebi liga o pagamento).
let estoqueCartoesEmDuvida = new Map();

// Vendas do balcão de uma forma ('pix' ou 'cartao') aguardando nas últimas 25 h, e os pagamentos dessa
// forma já usados no mesmo período.
async function vendasDoBalcaoAguardando(forma) {
  const desde = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  const [{ data: vendas, error }, { data: usados, error: erroUsados }] = await Promise.all([
    supabase.from(VENDAS_BALCAO_TABELA).select('id, criada_em, total').eq('forma', forma).eq('situacao', 'aguardando').gte('criada_em', desde),
    supabase.from(VENDAS_BALCAO_TABELA).select('infinitepay_venda_id').like('infinitepay_venda_id', `${forma}:%`).gte('criada_em', desde),
  ]);
  if (error || erroUsados) return null;
  return { vendas, usados: usados.map((linha) => linha.infinitepay_venda_id) };
}

// Vendas que o backend já marcou como pagas (dono da conferência): avisa o Pix da janela aberta e pede a baixa.
function avisarPagasDoBalcao(ids) {
  if (ids.includes(estoquePixVendaAberta)) avisarPixRecebido();
  if (ids.length) baixarEstoqueDoBalcao();
  return ids.length;
}

// Marca como pagas as vendas do balcão da forma que casaram com os pagamentos recebidos. Devolve quantas mudaram.
// Com pagasPeloBackend (o backend é o dono da conferência, ammi-db 20261214181432), o app não marca nada: só
// mostra as dúvidas do cartão e avisa as que o backend marcou (um escritor só).
async function conferirVendasDoBalcao(forma, recebidos, aguardando = null, pagasPeloBackend = null) {
  if (!recebidos?.length) return pagasPeloBackend ? avisarPagasDoBalcao(pagasPeloBackend) : 0;
  const lidas = aguardando ?? await vendasDoBalcaoAguardando(forma);
  if (!lidas?.vendas.length) return pagasPeloBackend ? avisarPagasDoBalcao(pagasPeloBackend) : 0;
  let pagas = 0;
  let vendas = lidas.vendas;
  if (forma === 'cartao') {
    const { claras, duvidas } = separarCartoesEmDuvida(lidas.vendas, recebidos, lidas.usados, forma);
    const novas = [...duvidas.keys()].some((id) => !estoqueCartoesEmDuvida.has(id));
    estoqueCartoesEmDuvida = duvidas;
    if (novas) {
      mostrarAvisoErro('Cartão De Mesmo Valor: Confira No Histórico');
      carregarVendasBalcao();
    }
    vendas = claras;
  }
  if (pagasPeloBackend) return avisarPagasDoBalcao(pagasPeloBackend);
  for (const par of casarVendasDoBalcao(vendas, recebidos, lidas.usados, forma)) {
    const { error: erroPagar } = await supabase.from(VENDAS_BALCAO_TABELA)
      .update({ situacao: 'paga', paga_em: par.pagaEm, infinitepay_venda_id: par.origem })
      .eq('id', par.vendaId).eq('situacao', 'aguardando');
    if (erroPagar) continue;
    pagas += 1;
    if (estoquePixVendaAberta === par.vendaId) avisarPixRecebido();
  }
  if (pagas) baixarEstoqueDoBalcao();
  return pagas;
}

// Cartão: a cada rodada atualiza o espelho ip_vendas (backend, uma chamada só, vendas de
// ontem e hoje) e casa as vendas no cartão aguardando com as da tabela pelo valor digitado.
async function conferirCartaoDoBalcao() {
  // Atualiza o espelho ip_vendas a cada rodada (uma chamada) e casa lendo só da tabela.
  const resposta = await sincronizarVendasInfinitepay();
  if (resposta?.estado !== 'ok') return 0;
  // O Histórico também mostra as vendas de fora do app, que acabaram de ser espelhadas.
  carregarVendasBalcao();
  const aguardando = await vendasDoBalcaoAguardando('cartao');
  const pagasPeloBackend = resposta.balcao_pagas ?? null;
  if (!aguardando?.vendas.length) return pagasPeloBackend ? avisarPagasDoBalcao(pagasPeloBackend) : 0;
  const desde = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase.from('ip_vendas').select('id, valor, data_hora, tipo, status, pedido:dados->>order_id').gte('data_hora', desde);
  if (error) return pagasPeloBackend ? avisarPagasDoBalcao(pagasPeloBackend) : 0;
  // Venda com pedido (order_id) foi feita no PDV da InfinitePay com os produtos escolhidos lá, que já
  // baixou o estoque: nunca paga um carrinho do app (seria baixa dupla). Só a digitada na maquininha casa.
  const doCartao = data.filter((venda) => !venda.pedido && venda.tipo !== 'money' && venda.status === 'approved' && Number(venda.valor) > 0)
    .map((venda) => ({ id: venda.id, valor: Number(venda.valor), data_hora: venda.data_hora }));
  return conferirVendasDoBalcao('cartao', doCartao, aguardando, pagasPeloBackend);
}

// Fecha a janela do QR e comemora: o Pix da venda aberta caiu.
function avisarPixRecebido() {
  estoquePixJanela.close();
  mostrarAviso('Pix Recebido');
  soltarConfete('--sucesso');
}

// Abre a janela do QR para a venda ({ id, total }).
async function abrirPixDaVenda(venda) {
  estoquePixVendaAberta = venda.id;
  const texto = pixCopiaECola({ chave: PIX_BALCAO_CHAVE, nome: PIX_BALCAO_NOME, cidade: PIX_BALCAO_CIDADE, valor: venda.total });
  document.getElementById('estoque-pix-valor').textContent = formatMoney(venda.total);
  const qrElemento = document.getElementById('estoque-pix-qr');
  qrElemento.textContent = 'Gerando QR…';
  if (!estoquePixJanela.open) estoquePixJanela.showModal();
  document.getElementById('estoque-pix-conferir').disabled = false;
  vigiarPixDaVenda();
  try {
    const { default: qrcode } = await import(QR_GERADOR_URL);
    const qr = qrcode(0, 'M');
    qr.addData(texto);
    qr.make();
    qrElemento.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  } catch (erro) {
    console.warn('QR do Pix:', erro);
    qrElemento.textContent = 'QR Indisponível, Use Recebi Se Pagarem';
  }
}

estoquePixJanela.addEventListener('close', () => {
  estoquePixVendaAberta = null;
  clearTimeout(estoquePixVigia);
});

// Com o QR aberto, lê o extrato 5 s depois de abrir e depois a cada 7 s (até 5 vezes, ~35 s),
// uma chamada por vez e nunca na pausa por 429. Por isso o Pix só deve ser finalizado com o cliente
// já com a câmera aberta. "Já Pagou" recomeça a contagem na hora (para o dia em que a vigia não
// começar sozinha).
const PIX_VIGIA_INICIO_MS = 5 * 1000;
const PIX_VIGIA_INTERVALO_MS = 7 * 1000;
const PIX_VIGIA_MAXIMO = 5;
let estoquePixVigia = null;
let estoquePixConferindo = false;

// Lê o extrato agora (só a ação do extrato, não o Atualizar inteiro) e casa os Pix com as vendas.
async function conferirPixAgora() {
  if (estoquePixConferindo || Date.now() < infinitepayPausaAteMs) return;
  estoquePixConferindo = true;
  try {
    const resposta = await lerExtratoInfinitepay();
    if (resposta?.estado === 'ok' && await conferirVendasDoBalcao('pix', resposta.pix_recebidos, null, resposta.balcao?.pagas) > 0) carregarVendasBalcao();
  } finally {
    estoquePixConferindo = false;
  }
}

// Mostra na janela se a vigia está conferindo ou já parou (aí só resta Já Pagou, se ainda der, ou Recebi).
function exibirVigiaDoPix(conferindo) {
  const situacao = document.getElementById('estoque-pix-situacao');
  situacao.textContent = conferindo ? 'Aguardando Pagamento…' : 'Parou De Conferir';
  situacao.classList.toggle('parado', !conferindo);
}

// Liga a vigia do Pix enquanto a janela do QR está aberta: 1ª leitura após `inicioMs`, depois a cada 7 s.
// Roda no máximo 2 vezes por venda: a que começa ao abrir e a de um toque no Já Pagou.
function vigiarPixDaVenda(inicioMs = PIX_VIGIA_INICIO_MS) {
  clearTimeout(estoquePixVigia);
  exibirVigiaDoPix(true);
  let vezes = 0;
  const rodada = () => {
    if (!estoquePixJanela.open) return;
    vezes += 1;
    if (vezes > PIX_VIGIA_MAXIMO) {
      exibirVigiaDoPix(false);
      return;
    }
    conferirPixAgora();
    estoquePixVigia = setTimeout(rodada, PIX_VIGIA_INTERVALO_MS);
  };
  estoquePixVigia = setTimeout(rodada, inicioMs);
}

// Vigia do cartão: depois de finalizar no cartão, confere a maquininha no mesmo ritmo do Pix (1ª
// leitura 5 s depois, depois a cada 7 s, até 5 vezes; uma chamada por vez, nunca na pausa por 429)
// para a venda virar Paga logo que o valor passa. Sem janela: avisa "Cartão Recebido" com confete.
// Se não casar nesse tempo, fica para a rodada de ~5 min (ou o Recebi no Histórico).
let estoqueCartaoVigia = null;
let estoqueCartaoConferindo = false;

function vigiarCartaoDaVenda(vendaId) {
  clearTimeout(estoqueCartaoVigia);
  let vezes = 0;
  const rodada = async () => {
    vezes += 1;
    if (vezes > PIX_VIGIA_MAXIMO) return;
    if (!estoqueCartaoConferindo && Date.now() >= infinitepayPausaAteMs) {
      estoqueCartaoConferindo = true;
      try {
        if (await conferirCartaoDoBalcao() > 0) {
          const { data } = await supabase.from(VENDAS_BALCAO_TABELA).select('situacao').eq('id', vendaId).single();
          carregarVendasBalcao();
          baixarEstoqueDoBalcao();
          if (data?.situacao === 'paga') {
            mostrarAviso('Cartão Recebido');
            soltarConfete('--sucesso');
            return;
          }
        }
      } finally {
        estoqueCartaoConferindo = false;
      }
    }
    estoqueCartaoVigia = setTimeout(rodada, PIX_VIGIA_INTERVALO_MS);
  };
  estoqueCartaoVigia = setTimeout(rodada, PIX_VIGIA_INICIO_MS);
}

// Cancelar na janela do QR: o cliente desistiu da venda aberta.
document.getElementById('estoque-pix-cancelar').addEventListener('click', () => {
  if (estoquePixVendaAberta) cancelarVendaBalcao(estoquePixVendaAberta);
});

// Já Pagou: recomeça a vigia com a 1ª leitura na hora, uma vez só por venda; depois só Recebi.
document.getElementById('estoque-pix-conferir').addEventListener('click', (evento) => {
  evento.currentTarget.disabled = true;
  vigiarPixDaVenda(0);
});

// Recebi: marca a venda aberta como paga na mão (sem Pix do extrato ligado a ela).
document.getElementById('estoque-pix-recebi').addEventListener('click', async () => {
  if (estoquePixVendaAberta && await marcarVendaBalcaoPaga(estoquePixVendaAberta)) avisarPixRecebido();
});

// Mostrar QR: reabre o QR de uma venda Pix que aguarda.
estoqueListaVendasElemento.addEventListener('click', (evento) => {
  const item = evento.target.closest('.estoque-venda-qr')?.closest('[data-id]');
  const venda = item && estoqueVendasDoDia.find((cada) => String(cada.id) === item.dataset.id);
  if (venda) abrirPixDaVenda(venda);
});

// ===================== INFINITEPAY =====================
// Saldo da conta InfinitePay, buscado pelo backend .NET (sem Edge Function desde 14/12/2026).

const INFINITEPAY_ALERTA_SESSAO_MS = 3 * 24 * 60 * 60 * 1000;
const INFINITEPAY_ALERTA_JWT_MS = 5 * 60 * 1000;
const infinitepaySaldoBotoes = document.querySelectorAll('.infinitepay-saldo-botao');
const infinitepayReceberBlocos = document.querySelectorAll('.infinitepay-receber');
// Saldo, A receber e Vendas hoje: todos abrem a janela da sessão quando ela precisa ser trocada.
const infinitepaySessaoBotoes = document.querySelectorAll('.infinitepay-sessao-botao');
const infinitepayJanelaElemento = document.getElementById('infinitepay-janela');
const infinitepayJanelaSituacaoElemento = document.getElementById('infinitepay-janela-situacao');
const infinitepayJanelaValidadesElemento = document.getElementById('infinitepay-janela-validades');
const infinitepayFormularioErroElemento = document.getElementById('infinitepay-formulario-erro');
let infinitepaySaldoAtual = null;
// Acumulado a receber até cada dia ({ 'AAAA-MM-DD': valor }); null sem resposta completa.
let infinitepayAReceberAcumulado = null;
// Resposta do cartão (ok, cache com a última leitura, ou erro); null até a primeira consulta.
let infinitepayCartaoAtual = null;

const INFINITEPAY_MENSAGENS = {
  sem_sessao: 'Renove A Sessão',
  sem_modelo: 'Sessão Sem Modelo',
  sem_chave: 'Sessão Sem Chave',
  cookie_invalido: 'Cookie Inválido',
  sessao_expirada: 'Sessão Expirada',
  limite: 'Muitas Consultas, Aguarde',
  bloqueado_cloudflare: 'Bloqueado Pela Cloudflare',
  formato_desconhecido: 'Formato Desconhecido',
  erro: 'Erro Na Consulta',
};

// Converte a resposta da função no texto do botão; alerta = precisa de atenção do usuário.
function textoSaldoInfinitepay(resposta) {
  if (resposta?.estado === 'ok') return { texto: formatMoney(resposta.saldo), alerta: false };
  return { texto: INFINITEPAY_MENSAGENS[resposta?.estado] || INFINITEPAY_MENSAGENS.erro, alerta: true };
}

// Texto do bloco "A receber": o valor, ou o problema encontrado.
function textoAReceberInfinitepay(aReceber) {
  if (aReceber?.estado === 'ok') return { texto: formatMoney(aReceber.valor), alerta: false };
  if (!aReceber) return { texto: '—', alerta: false };
  return { texto: INFINITEPAY_MENSAGENS[aReceber.estado] || INFINITEPAY_MENSAGENS.erro, alerta: true };
}

// O "A receber" de uma resposta do saldo. Se a consulta inteira falhou (sessão expirada, erro...),
// ele não vem: usa o mesmo motivo do saldo, para o bloco mostrar o erro em vez de "—".
function aReceberDaResposta(resposta) {
  return resposta?.a_receber ?? { estado: resposta?.estado || 'erro' };
}

// Rótulo do bloco "A receber": o dia em que o dinheiro cai. Amanhã sábado ou domingo, cai na segunda.
function rotuloAReceberInfinitepay(hoje) {
  const amanha = new Date(`${hoje}T12:00:00Z`);
  amanha.setUTCDate(amanha.getUTCDate() + 1);
  return [0, 6].includes(amanha.getUTCDay()) ? 'Segunda' : 'Amanhã';
}

// Mostra o "A receber" (mobile e desktop); com formato desconhecido, a estrutura vai para a janela.
function exibirAReceberInfinitepay(aReceber) {
  const { texto, alerta } = textoAReceberInfinitepay(aReceber);
  infinitepayReceberBlocos.forEach((bloco) => {
    bloco.querySelector('.infinitepay-receber-rotulo').textContent = rotuloAReceberInfinitepay(hojeISO());
    bloco.querySelector('.infinitepay-receber-valor').textContent = texto;
    bloco.classList.toggle('infinitepay-receber-alerta', alerta);
  });
  if (aReceber?.formato) console.info('InfinitePay a receber — formato:', JSON.stringify(aReceber.formato));
}

// Desconta o Saldo InfinitePay do primeiro card de Contas a Pagar, como o Caixa Casa faz no aluguel.
// Devolve o valor que sobra a pagar (nunca negativo) e quanto do saldo foi usado.
function calcularContasPagarAposSaldoInfinitepay(totalContas, saldo) {
  const abatimento = round2(Math.min(Math.max(saldo, 0), totalContas));
  return { restante: round2(totalContas - abatimento), abatimento };
}

// Diz se as pendências do primeiro card de Contas a Pagar estão cobertas: cada conta,
// na ordem da data, cabe no Saldo InfinitePay mais o que entra de amanhã até o vencimento
// dela. O aluguel já chega com o Caixa Casa descontado; vencidas e de hoje usam só o saldo.
function contasPagarCobertas(pendencias, saldo, acumuladoAReceber) {
  return primeiraContaSemDinheiro(pendencias, saldo, acumuladoAReceber) === null;
}

// Primeira conta, na ordem da data, que não cabe no Saldo InfinitePay mais o que entra de amanhã
// até o vencimento dela (somando as anteriores). Devolve a pendência ou null se todas cabem.
function primeiraContaSemDinheiro(pendencias, saldo, acumuladoAReceber) {
  const dias = Object.keys(acumuladoAReceber || {}).sort();
  let necessario = 0;
  return [...pendencias].sort((a, b) => a.data.localeCompare(b.data)).find((pendencia) => {
    necessario += pendencia.valor;
    const diaAReceber = dias.filter((dia) => dia <= pendencia.data).pop();
    const aReceber = diaAReceber ? acumuladoAReceber[diaAReceber] : 0;
    return round2(necessario) > round2(Math.max(saldo || 0, 0) + aReceber);
  }) ?? null;
}

// Card de Contas no Início: espelho do número em destaque do módulo (a primeira semana ainda não
// coberta, já com o Saldo, o A Receber e a sobra descontados), com o rótulo dessa semana no título.
// Sem o saldo ainda, reticências; com todas as semanas cobertas, "Tudo Coberto".
// Barrinha fina na cor do módulo nos cards do Início/Home (0 a 1; null esconde).
function definirProgressoInicio(modulo, fracao) {
  const valida = !(fracao === null || fracao === undefined || Number.isNaN(fracao));
  const antes = progressoAnterior.get(modulo);
  if (valida) progressoAnterior.set(modulo, fracao);
  if (valida && antes !== undefined && antes < 0.999 && fracao >= 0.999) soltarConfete(CORES_CONFETE[modulo]);
  document.querySelectorAll(`[data-progresso="${modulo}"]`).forEach((barra) => {
    barra.hidden = fracao === null || fracao === undefined || Number.isNaN(fracao);
    barra.style.setProperty('--progresso', String(Math.min(Math.max(fracao || 0, 0), 1)));
  });
}

function atualizarContasInicio() {
  // Mesmo card no Início do desktop e na Home do celular.
  const nomes = document.querySelectorAll('[data-contas-inicio="nome"]');
  const valores = document.querySelectorAll('[data-contas-inicio="valor"]');
  const definir = (nome, valor) => {
    nomes.forEach((elemento) => { elemento.textContent = nome; });
    valores.forEach((elemento) => { elemento.textContent = valor; });
  };
  if (infinitepaySaldoAtual === null || infinitepaySaldoAtual === undefined) {
    definir('Contas', '…');
    return;
  }
  const destaque = semanaEmDestaqueContasPagar();
  definir(destaque ? `Contas ${destaque.rotulo}` : 'Contas', destaque ? destaque.valor : 'Tudo Coberto');
}

// Número grande do módulo Contas e o rótulo da semana dele (ou null se todas estão cobertas).
function semanaEmDestaqueContasPagar() {
  const valor = document.querySelector('#view-contas-pagar .saldo-semanas .saldo-valor');
  if (!valor) return null;
  const rotulo = valor.parentElement.querySelector('.saldo-rotulo');
  return { valor: valor.textContent, rotulo: rotulo ? rotulo.textContent : '' };
}

// O que ainda sobra de dinheiro quando chega a conta descoberta: Saldo + A Receber até a data
// dela, menos as contas anteriores (na mesma ordem de primeiraContaSemDinheiro). Nunca negativo.
function sobraAntesDaConta(pendencias, conta, saldo, acumuladoAReceber) {
  const ordenadas = [...pendencias].sort((a, b) => a.data.localeCompare(b.data));
  const anteriores = ordenadas.slice(0, ordenadas.indexOf(conta));
  const gasto = anteriores.reduce((total, pendencia) => total + pendencia.valor, 0);
  const diaAReceber = Object.keys(acumuladoAReceber || {}).sort().filter((dia) => dia <= conta.data).pop();
  const aReceber = diaAReceber ? acumuladoAReceber[diaAReceber] : 0;
  return round2(Math.max(Math.max(saldo || 0, 0) + aReceber - gasto, 0));
}

// Soma das contas em aberto da data até o fim da semana dela (a mesma semana do mês usada nos
// grupos de Contas, de domingo a sábado e sem passar para o mês seguinte).
function totalContasAPartirDe(pendencias, data) {
  const semana = semanaDoMes(data);
  return round2(pendencias
    .filter((pendencia) => pendencia.data >= data && pendencia.data.slice(0, 7) === data.slice(0, 7) && semanaDoMes(pendencia.data) === semana)
    .reduce((total, pendencia) => total + pendencia.valor, 0));
}

// Tema claro/escuro: a chavinha troca data-tema no <html> e a cor da barra do navegador. Salvo no aparelho;
// o <head> já aplica o salvo antes de pintar a tela.
const TEMA_CHAVE = 'tema';
const COR_BARRA_POR_TEMA = { escuro: '#1c1a26', claro: '#f6f4fb' };
function aplicarTema(tema) {
  if (tema === 'claro') document.documentElement.dataset.tema = 'claro';
  else delete document.documentElement.dataset.tema;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', COR_BARRA_POR_TEMA[tema]);
  document.querySelectorAll('.tema-botao').forEach((botao) => {
    const rotulo = tema === 'claro' ? 'Tema Escuro' : 'Tema Claro';
    botao.setAttribute('aria-checked', String(tema === 'claro'));
    botao.setAttribute('aria-label', rotulo);
    botao.title = rotulo;
  });
}
// Sem escolha salva, segue o claro/escuro do sistema (e muda junto quando o sistema muda).
const temaDoSistema = window.matchMedia('(prefers-color-scheme: light)');
function temaInicial() {
  const salvo = localStorage.getItem(TEMA_CHAVE);
  if (salvo === 'claro' || salvo === 'escuro') return salvo;
  return temaDoSistema.matches ? 'claro' : 'escuro';
}
aplicarTema(temaInicial());
temaDoSistema.addEventListener?.('change', () => {
  if (!localStorage.getItem(TEMA_CHAVE)) aplicarTema(temaInicial());
});
document.querySelectorAll('.tema-botao').forEach((botao) => botao.addEventListener('click', () => {
  const tema = document.documentElement.dataset.tema === 'claro' ? 'escuro' : 'claro';
  localStorage.setItem(TEMA_CHAVE, tema);
  aplicarTema(tema);
}));

// Visão do Início (Home do celular e Início do desktop): Blocos (grade 2×2) ou Lista (uma linha por
// módulo). A escolha fica salva no aparelho.
const INICIO_VISAO_CHAVE = 'inicioVisao';
function aplicarVisaoInicio(visao) {
  document.body.classList.toggle('inicio-lista', visao === 'lista');
  document.querySelectorAll('.inicio-visao-botao').forEach((botao) => {
    botao.setAttribute('aria-pressed', String(botao.dataset.visao === visao));
  });
}
// Sem escolha salva no aparelho: celular começa em Lista e PC em Blocos.
{
  const salva = localStorage.getItem(INICIO_VISAO_CHAVE);
  const padrao = window.matchMedia('(max-width: 899.98px)').matches ? 'lista' : 'blocos';
  aplicarVisaoInicio(salva === 'lista' || salva === 'blocos' ? salva : padrao);
}
document.querySelectorAll('.inicio-visao-botao').forEach((botao) => botao.addEventListener('click', () => {
  localStorage.setItem(INICIO_VISAO_CHAVE, botao.dataset.visao);
  aplicarVisaoInicio(botao.dataset.visao);
}));

// Esqueleto: enquanto um número ainda está "…" (carregando), ele vira um bloco cinza pulsando do
// tamanho de um valor, para a tela não pular quando o dado chega.
const SELETOR_ESQUELETO = '.inicio-card-valor, .menu-valor, .infinitepay-saldo-valor, .infinitepay-receber-valor, .saldo-valor, .saldo-valor-secundario';
function marcarEsqueleto(elemento) {
  elemento.classList.toggle('esqueleto', elemento.textContent.trim() === '…');
}
document.querySelectorAll(SELETOR_ESQUELETO).forEach(marcarEsqueleto);
new MutationObserver((mudancas) => {
  mudancas.forEach((mudanca) => {
    const alvo = mudanca.target.nodeType === Node.TEXT_NODE ? mudanca.target.parentElement : mudanca.target;
    const elemento = alvo?.closest?.(SELETOR_ESQUELETO);
    if (elemento) marcarEsqueleto(elemento);
  });
}).observe(document.body, { childList: true, characterData: true, subtree: true });

// Toque longo (ou clique segurado no desktop) num card do Início/Home: abre por cima uma prévia com o
// resumo do módulo (o mesmo bloco do topo dele, copiado), sem sair da tela. "Abrir" leva ao módulo.
const VIEW_POR_MODULO = { fiado: 'view-fiado', 'caixa-casa': 'view-caixa-casa', 'contas-pagar': 'view-contas-pagar', salario: 'view-salario' };
const TITULO_POR_MODULO = { fiado: 'Fiado', 'caixa-casa': 'Caixa Casa', 'contas-pagar': 'Contas', salario: 'Salário' };
function abrirPreviaModulo(modulo) {
  let janela = document.getElementById('previa-modulo');
  if (!janela) {
    janela = document.createElement('dialog');
    janela.id = 'previa-modulo';
    janela.className = 'previa-modulo';
    janela.innerHTML = '<div class="previa-modulo-topo"><strong class="previa-modulo-titulo"></strong><button type="button" class="previa-modulo-abrir">Abrir</button></div><div class="previa-modulo-corpo"></div>';
    janela.addEventListener('click', (e) => { if (e.target === janela) janela.close(); });
    janela.querySelector('.previa-modulo-abrir').addEventListener('click', () => {
      janela.close();
      navegarPara(janela.dataset.modulo);
    });
    document.body.appendChild(janela);
  }
  const resumo = document.querySelector(`#${VIEW_POR_MODULO[modulo]} .saldo-bloco`);
  if (!resumo) return;
  const copia = resumo.cloneNode(true);
  copia.querySelectorAll('[id]').forEach((elemento) => elemento.removeAttribute('id'));
  janela.dataset.modulo = modulo;
  janela.querySelector('.previa-modulo-titulo').textContent = TITULO_POR_MODULO[modulo];
  janela.querySelector('.previa-modulo-corpo').replaceChildren(copia);
  janela.showModal();
}
// PC: parar o mouse sobre um card do Início por um instante mostra, logo abaixo dele, o resumo
// do módulo (como as capas que crescem com prévia nos catálogos de vídeo). Sai do card, some.
(function ligarPreviaAoPassarMouse() {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let timer = null;
  let cardAtual = null;
  const flutuante = document.createElement('div');
  flutuante.className = 'previa-flutuante';
  flutuante.hidden = true;
  document.body.appendChild(flutuante);
  const esconder = () => {
    clearTimeout(timer);
    cardAtual?.classList.remove('card-em-previa');
    cardAtual = null;
    flutuante.hidden = true;
  };
  document.addEventListener('mouseover', (evento) => {
    const card = evento.target.closest('.desktop-inicio .inicio-card[data-nav]');
    if (card === cardAtual) return;
    esconder();
    if (!card) return;
    cardAtual = card;
    timer = setTimeout(() => {
      const resumo = document.querySelector(`#${VIEW_POR_MODULO[card.dataset.nav]} .saldo-bloco`);
      if (!resumo || document.documentElement.classList.contains('valores-ocultos')) return;
      const copia = resumo.cloneNode(true);
      copia.querySelectorAll('[id]').forEach((elemento) => elemento.removeAttribute('id'));
      flutuante.replaceChildren(copia);
      const caixa = card.getBoundingClientRect();
      flutuante.style.left = `${caixa.left}px`;
      flutuante.style.width = `${caixa.width}px`;
      flutuante.style.top = `${caixa.bottom + 8}px`;
      card.classList.add('card-em-previa');
      flutuante.hidden = false;
      // Sem espaço embaixo: abre em cima do card; nunca sai da tela.
      const altura = flutuante.offsetHeight;
      let topo = caixa.bottom + 8;
      if (topo + altura > window.innerHeight - 8) topo = caixa.top - altura - 8;
      flutuante.style.top = `${Math.max(8, Math.min(topo, window.innerHeight - altura - 8))}px`;
    }, 700);
  });
  window.addEventListener('scroll', esconder, { passive: true });
  window.addEventListener('scroll', () => { vendasGraficoDica.hidden = true; }, { passive: true });
  document.addEventListener('pointerdown', esconder);
})();

(function ligarToqueLongoNosCards() {
  let timer = null;
  let segurou = false;
  let inicio = null;
  document.addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.inicio-card[data-nav], .menu-opcao[data-nav]');
    if (!card || (e.pointerType === 'mouse' && e.button !== 0)) return;
    segurou = false;
    inicio = { x: e.clientX, y: e.clientY };
    clearTimeout(timer);
    timer = setTimeout(() => {
      segurou = true;
      if (navigator.vibrate && e.pointerType !== 'mouse') navigator.vibrate(12);
      abrirPreviaModulo(card.dataset.nav);
    }, 450);
  });
  const cancelar = () => clearTimeout(timer);
  document.addEventListener('pointerup', cancelar);
  document.addEventListener('pointercancel', cancelar);
  document.addEventListener('pointermove', (e) => {
    if (inicio && Math.hypot(e.clientX - inicio.x, e.clientY - inicio.y) > 10) cancelar();
  });
  // Depois de segurar, o clique que vem ao soltar não abre o módulo.
  document.addEventListener('click', (e) => {
    if (!segurou || !e.target.closest('.inicio-card[data-nav], .menu-opcao[data-nav]')) return;
    segurou = false;
    e.stopImmediatePropagation();
    e.preventDefault();
  }, true);
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.inicio-card[data-nav], .menu-opcao[data-nav]')) e.preventDefault();
  });
}());

// Confete: chuva curta de papeizinhos coloridos (cor do módulo + roxo e verde) quando algo zera:
// semana de Contas toda coberta, Caixa Casa bate o aluguel, Salário do dia todo pago ou um devedor
// quita o Fiado. Só a partir da segunda leitura (nunca ao abrir o app) e sem movimento reduzido.
function soltarConfete(variavelCor = '--primaria') {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const estilo = getComputedStyle(document.documentElement);
  const cores = [variavelCor, '--primaria', '--sucesso', '--alerta'].map((nome) => estilo.getPropertyValue(nome).trim());
  const tela = document.createElement('canvas');
  tela.className = 'confete';
  const escala = window.devicePixelRatio || 1;
  tela.width = innerWidth * escala;
  tela.height = innerHeight * escala;
  document.body.appendChild(tela);
  const ctx = tela.getContext('2d');
  ctx.scale(escala, escala);
  const papeis = Array.from({ length: 110 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.3,
    y: innerHeight * 0.35,
    vx: (Math.random() - 0.5) * 14,
    vy: -Math.random() * 14 - 4,
    giro: Math.random() * Math.PI,
    velGiro: (Math.random() - 0.5) * 0.4,
    tamanho: 5 + Math.random() * 6,
    cor: cores[Math.floor(Math.random() * cores.length)],
  }));
  const inicio = performance.now();
  const quadro = (agora) => {
    const t = agora - inicio;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.globalAlpha = Math.max(0, 1 - Math.max(0, t - 1200) / 600);
    papeis.forEach((papel) => {
      papel.vy += 0.35;
      papel.vx *= 0.99;
      papel.x += papel.vx;
      papel.y += papel.vy;
      papel.giro += papel.velGiro;
      ctx.save();
      ctx.translate(papel.x, papel.y);
      ctx.rotate(papel.giro);
      ctx.fillStyle = papel.cor;
      ctx.fillRect(-papel.tamanho / 2, -papel.tamanho / 4, papel.tamanho, papel.tamanho / 2);
      ctx.restore();
    });
    if (t < 1800) requestAnimationFrame(quadro);
    else tela.remove();
  };
  requestAnimationFrame(quadro);
}

// Vibração no celular (onde o navegador permite; o iPhone ignora): toque curto ao trocar de tela, nas
// chavinhas e ao salvar; toque quando o puxar para atualizar passa do ponto; dois toques num erro.
function vibrar(padrao) {
  if (navigator.vibrate && window.matchMedia('(pointer: coarse)').matches) navigator.vibrate(padrao);
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-nav], .inicio-visao-botao, .tema-botao, .olho-botao')) vibrar(8);
});
document.addEventListener('submit', () => vibrar(12), true);
new MutationObserver((mudancas) => {
  mudancas.forEach((mudanca) => {
    const alvo = mudanca.target;
    if (alvo.matches('[id$="-erro"]') && !alvo.hidden) vibrar([30, 40, 30]);
    if (alvo.classList.contains('puxar-atualizar') && alvo.classList.contains('puxar-pronto')
      && !(mudanca.oldValue || '').includes('puxar-pronto')) vibrar(10);
  });
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden', 'class'], attributeOldValue: true });

// Tremidinha no erro: quando a mensagem de erro de um formulário aparece, o formulário treme de leve;
// campo obrigatório vazio (validação do navegador) treme e fica com a borda vermelha até ser editado.
function tremer(elemento) {
  elemento.classList.remove('tremendo');
  void elemento.offsetWidth; // reinicia a animação se tremer de novo
  elemento.classList.add('tremendo');
}
document.addEventListener('animationend', (e) => {
  if (e.animationName === 'tremer') e.target.classList.remove('tremendo');
});
new MutationObserver((mudancas) => {
  mudancas.forEach((mudanca) => {
    const erro = mudanca.target;
    if (erro.hidden || !erro.matches('[id$="-erro"]')) return;
    tremer(erro.closest('form, dialog') || erro);
  });
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
document.addEventListener('invalid', (e) => {
  const campo = e.target;
  campo.classList.add('campo-com-erro');
  tremer(campo);
  campo.addEventListener('input', () => campo.classList.remove('campo-com-erro'), { once: true });
}, true);

// Deslizar para apagar (celular): arrastar um lançamento do Fiado, Caixa Casa ou Salário para a
// esquerda mostra "Apagar" em vermelho; passou de ~35% da largura e soltou, o item sai e aperta o X
// dele (o mesmo fluxo: Fiado e Salário com Desfazer, Caixa Casa com a pergunta). No celular o X some.
const SELETOR_APAGAR_LANCAMENTO = '.fiado-remover-lancamento-botao, .salario-excluir-lancamento, .caixa-casa-excluir-lancamento';
(function ligarDeslizarParaApagar() {
  let item = null;
  let inicio = null;
  let horizontal = null;
  let dx = 0;
  const soltar = (animar) => {
    if (!item) return;
    const atual = item;
    atual.classList.remove('deslizando');
    atual.style.setProperty('--arrasto', animar ? '-110%' : '0px');
    item = null;
    return atual;
  };
  document.addEventListener('touchstart', (e) => {
    const alvo = e.target.closest('.lancamento-item');
    if (!alvo || !alvo.querySelector(SELETOR_APAGAR_LANCAMENTO) || e.touches.length !== 1) return;
    item = alvo;
    inicio = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    horizontal = null;
    dx = 0;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!item) return;
    const deltaX = e.touches[0].clientX - inicio.x;
    const deltaY = e.touches[0].clientY - inicio.y;
    if (horizontal === null && (Math.abs(deltaX) > 8 || Math.abs(deltaY) > 8)) horizontal = Math.abs(deltaX) > Math.abs(deltaY);
    if (!horizontal) return;
    dx = Math.min(0, deltaX);
    item.classList.add('deslizando');
    item.classList.toggle('deslizar-pronto', -dx > item.offsetWidth * 0.35);
    item.style.setProperty('--arrasto', `${dx}px`);
  }, { passive: true });
  const terminar = () => {
    if (!item) return;
    const apagar = horizontal && -dx > item.offsetWidth * 0.35;
    const atual = soltar(apagar);
    atual.classList.remove('deslizar-pronto');
    if (!apagar) return;
    const botao = atual.querySelector(SELETOR_APAGAR_LANCAMENTO);
    setTimeout(() => {
      botao.click();
      // Se a pergunta do Caixa Casa for cancelada, o item volta.
      setTimeout(() => { if (atual.isConnected) atual.style.setProperty('--arrasto', '0px'); }, 300);
    }, 220);
  };
  document.addEventListener('touchend', terminar);
  document.addEventListener('touchcancel', () => { const atual = soltar(false); atual?.classList.remove('deslizar-pronto'); });
}());

// Saudação no topo (Home do celular e Início do desktop): Bom Dia / Boa Tarde / Boa Noite, <primeiro nome
// do e-mail do login>, e a data de hoje no horário de São Paulo. Atualiza a cada minuto (vira sozinha à
// meia-noite e ao meio-dia).
function textoSaudacao(hora) {
  if (hora >= 5 && hora < 12) return 'Bom Dia';
  if (hora >= 12 && hora < 18) return 'Boa Tarde';
  return 'Boa Noite';
}
function emTitleCase(texto) {
  return texto.replace(/(^|\s)(\p{L})/gu, (_, espaco, letra) => espaco + letra.toUpperCase());
}
function atualizarSaudacao() {
  const agora = new Date();
  const hora = Number(new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hourCycle: 'h23' }).format(agora));
  const data = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: 'numeric', month: 'long' }).format(agora);
  document.querySelectorAll('.saudacao-texto').forEach((elemento) => { elemento.textContent = saudacaoNome ? `${textoSaudacao(hora)}, ${saudacaoNome}` : textoSaudacao(hora); });
  document.querySelectorAll('.saudacao-data').forEach((elemento) => { elemento.textContent = emTitleCase(data.replace('-feira', '')); });
}
atualizarSaudacao();
setInterval(atualizarSaudacao, 60 * 1000);

// Olhinho: esconde (borra) os valores em dinheiro de todas as telas. A escolha fica salva no aparelho.
const VALORES_OCULTOS_CHAVE = 'valoresOcultos';
function aplicarValoresOcultos(ocultos) {
  document.body.classList.toggle('valores-ocultos', ocultos);
  document.querySelectorAll('.olho-botao').forEach((botao) => {
    const rotulo = ocultos ? 'Mostrar Valores' : 'Esconder Valores';
    botao.setAttribute('aria-pressed', String(ocultos));
    botao.setAttribute('aria-label', rotulo);
    botao.title = rotulo;
    botao.querySelector('use').setAttribute('href', ocultos ? '#icone-olho-fechado' : '#icone-olho');
  });
}
aplicarValoresOcultos(localStorage.getItem(VALORES_OCULTOS_CHAVE) === '1');
document.querySelectorAll('.olho-botao').forEach((botao) => botao.addEventListener('click', () => {
  const ocultos = !document.body.classList.contains('valores-ocultos');
  localStorage.setItem(VALORES_OCULTOS_CHAVE, ocultos ? '1' : '0');
  aplicarValoresOcultos(ocultos);
}));

// Quanto sobra do Saldo InfinitePay + todo o A receber depois de pagar o primeiro card
// (o aluguel já com o Caixa Casa descontado). Nunca negativo.
function calcularSobraContasPagar(totalPrimeiroCard, saldo, acumuladoAReceber) {
  const ultimoDia = Object.keys(acumuladoAReceber || {}).sort().pop();
  const aReceber = ultimoDia ? acumuladoAReceber[ultimoDia] : 0;
  return round2(Math.max(Math.max(saldo || 0, 0) + aReceber - totalPrimeiroCard, 0));
}

// Classifica uma data de expiração: vencida, perto (dentro do limite de alerta) ou ok.
function situacaoValidade(expiraEmIso, agoraMs, limiteAlertaMs) {
  if (!expiraEmIso) return null;
  const restante = Date.parse(expiraEmIso) - agoraMs;
  if (restante <= 0) return 'vencida';
  return restante <= limiteAlertaMs ? 'perto' : 'ok';
}

// Data e hora curtas (dd/mm hh:mm) para as validades.
function formatarDataHoraCurta(iso) {
  return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

// Mostra o primeiro card de Contas a Pagar já com o saldo descontado, quando o saldo e as contas chegaram.
// Com tudo coberto, o primeiro número fica verde com o check e a sobra é descontada do segundo;
// se a sobra cobre o segundo inteiro, ele também fica verde com o check (valor cheio, sem etiqueta).
// As contas têm prioridade: o devido à gerente só sai da sobra, depois do primeiro card.
function atualizarAbatimentoInfinitepayContasPagar() {
  if (contasPagarTotalPrimeiroCard === null) return;
  const abatimentoElemento = document.getElementById('contas-pagar-abatimento-infinitepay');
  const sobraElemento = document.getElementById('contas-pagar-abatimento-sobra');
  const devidoGerente = Math.max(salarioSaldoAtual, 0);
  const cobertas = contasPagarCobertas(contasPagarPendenciasPrimeiroCard, infinitepaySaldoAtual, infinitepayAReceberAcumulado);
  const { restante, abatimento } = calcularContasPagarAposSaldoInfinitepay(contasPagarTotalPrimeiroCard, infinitepaySaldoAtual ?? 0);
  const sobra = cobertas
    ? calcularSobraContasPagar(round2(contasPagarTotalPrimeiroCard + devidoGerente), infinitepaySaldoAtual, infinitepayAReceberAcumulado)
    : 0;
  const abatimentoSobra = round2(Math.min(sobra, contasPagarTotalSegundoCard));

  contasPagarTotalSemanaAtualElemento.textContent = formatMoney(cobertas ? contasPagarTotalPrimeiroCard : restante);
  marcarValorCoberto(contasPagarTotalSemanaAtualElemento, cobertas);
  abatimentoElemento.hidden = cobertas || abatimento <= 0;
  abatimentoElemento.textContent = `−${formatMoney(abatimento)} Do Saldo`;
  const segundoCoberto = contasPagarTotalSegundoCard > 0 && abatimentoSobra >= contasPagarTotalSegundoCard;
  contasPagarTotalProximaSemanaElemento.textContent = formatMoney(segundoCoberto ? contasPagarTotalSegundoCard : round2(contasPagarTotalSegundoCard - abatimentoSobra));
  marcarValorCoberto(contasPagarTotalProximaSemanaElemento, segundoCoberto);
  sobraElemento.hidden = segundoCoberto || abatimentoSobra <= 0;
  sobraElemento.textContent = `−${formatMoney(abatimentoSobra)} Da Sobra`;
  contasPagarSobraAposSegundoCard = round2(sobra - abatimentoSobra);
  contasPagarCoberturaDuasPrimeiras = [
    { total: contasPagarTotalPrimeiroCard, restante: cobertas ? 0 : restante },
    { total: contasPagarTotalSegundoCard, restante: segundoCoberto ? 0 : round2(contasPagarTotalSegundoCard - abatimentoSobra) },
  ];
  renderizarPrevisaoContas();
}

// A sobra escorre em cascata: cobre a primeira semana, o que sobrar cobre a seguinte, e assim por diante.
// Devolve, para cada semana, quanto a sobra cobriu e quanto ainda falta.
function distribuirSobraSemanas(totais, sobra) {
  let restanteSobra = Math.max(sobra || 0, 0);
  return totais.map((total) => {
    const abatimento = round2(Math.min(restanteSobra, total));
    restanteSobra = round2(restanteSobra - abatimento);
    return { abatimento, restante: round2(total - abatimento) };
  });
}

// Valor de semana coberta: verde com check (classe valor-coberto), com título para quem passa o mouse.
function marcarValorCoberto(elemento, coberto) {
  elemento.classList.toggle('valor-coberto', coberto);
  elemento.title = coberto ? 'Coberta Pelo Saldo E A Receber' : '';
}

// Desktop: semanas seguintes da projeção, com o que restou da sobra descontado em cascata.
// Semana toda coberta mostra o valor cheio em verde com o check. Só ficam as que cabem na primeira linha da faixa.
function renderizarSemanasExtrasContasPagar() {
  const faixa = document.getElementById('contas-pagar-semanas-extras');
  const distribuicao = distribuirSobraSemanas(contasPagarSemanasExtras.map((semana) => semana.total), contasPagarSobraAposSegundoCard);
  contasPagarCoberturaExtras = contasPagarSemanasExtras.map((semana, indice) => ({ total: semana.total, restante: distribuicao[indice].restante }));
  faixa.innerHTML = copiaProximaSemanaParaFaixa() + contasPagarSemanasExtras.map((semana, indice) => {
    const { abatimento, restante } = distribuicao[indice];
    const coberta = restante <= 0;
    const valor = coberta
      ? `<span class="saldo-valor-secundario valor-coberto" title="Coberta Pelo Saldo E A Receber">${formatMoney(semana.total)}</span>`
      : `<span class="saldo-valor-secundario">${formatMoney(restante)}</span>`;
    const etiqueta = !coberta && abatimento > 0 ? `<span class="contas-pagar-abatimento-sobra">−${formatMoney(abatimento)} Da Sobra</span>` : '';
    return `<span class="saldo-semana-item">${valor}<span class="saldo-rotulo" title="${semana.dica || ''}">${semana.rotulo}</span>${etiqueta}${badgePrevisaoSemana(semana.domingo)}</span>`;
  }).join('');
  destacarPrimeiraSemanaPendente();
  esconderSemanasExtrasQueNaoCabem();
}

// O número grande vai para a primeira semana ainda não coberta (na ordem: esta, próxima e as seguintes);
// as demais, pagas ou não, ficam no tamanho menor. Com tudo coberto, nenhuma fica grande.
function indicePrimeiraSemanaPendente(cobertas) {
  return cobertas.findIndex((coberta) => !coberta);
}

// Cópia da Próxima Semana no começo da faixa, usada só no celular quando o destaque é Esta Semana.
function copiaProximaSemanaParaFaixa() {
  const valor = contasPagarTotalProximaSemanaElemento;
  const coberto = valor.classList.contains('valor-coberto') ? ' valor-coberto' : '';
  const sobra = document.getElementById('contas-pagar-abatimento-sobra');
  const etiqueta = sobra.hidden ? '' : `<span class="contas-pagar-abatimento-sobra">${sobra.textContent}</span>`;
  const rotuloElemento = document.getElementById('contas-pagar-rotulo-proxima-semana');
  const rotulo = rotuloElemento.textContent;
  return `<span class="saldo-semana-item copia-proxima-semana"><span class="saldo-valor-secundario${coberto}">${valor.textContent}</span><span class="saldo-rotulo" title="${rotuloElemento.title}">${rotulo}</span>${etiqueta}${badgePrevisaoSemana(contasPagarDomingosCards[1])}</span>`;
}

function destacarPrimeiraSemanaPendente() {
  const valores = [
    contasPagarTotalSemanaAtualElemento,
    contasPagarTotalProximaSemanaElemento,
    ...document.querySelectorAll('#contas-pagar-semanas-extras .saldo-semana-item:not(.copia-proxima-semana) > :first-child'),
  ];
  const destaque = indicePrimeiraSemanaPendente(valores.map((valor) => valor.classList.contains('valor-coberto')));
  valores.forEach((valor, indice) => {
    valor.classList.toggle('saldo-valor', indice === destaque);
    valor.classList.toggle('saldo-valor-secundario', indice !== destaque);
  });
  // Celular: com o destaque em Esta Semana, a Próxima vai para a faixa de baixo (cópia);
  // com tudo coberto, as semanas pagas continuam aparecendo para o resumo não ficar vazio.
  const view = document.getElementById('view-contas-pagar');
  view.classList.toggle('contas-destaque-esta-semana', destaque === 0);
  view.classList.toggle('contas-tudo-coberto', destaque === -1);
  // Primeiro item que aparece na faixa do celular (sem as semanas pagas): sem traço e começa centralizado.
  const itensFaixa = [...document.querySelectorAll('#contas-pagar-semanas-extras > .saldo-semana-item')];
  // Mesma semana não aparece duas vezes: item da faixa com o rótulo de um card ou de um item anterior some.
  const rotulosVistos = new Set([contasPagarRotuloSemanaAtualElemento.textContent, contasPagarRotuloProximaSemanaElemento.textContent]);
  itensFaixa.forEach((item) => {
    if (item.classList.contains('copia-proxima-semana')) return;
    const rotulo = item.querySelector('.saldo-rotulo')?.textContent;
    item.classList.toggle('semana-repetida', rotulosVistos.has(rotulo));
    rotulosVistos.add(rotulo);
  });
  const visiveis = itensFaixa.filter((item) => (!item.classList.contains('copia-proxima-semana') || destaque === 0)
    && !item.classList.contains('semana-repetida')
    && (destaque === -1 || !item.firstElementChild.classList.contains('valor-coberto')));
  itensFaixa.forEach((item) => item.classList.toggle('primeiro-da-faixa-celular', item === visiveis[0]));
  // Barrinha do card de Contas no Início: quanto da semana em destaque já está coberto.
  const cobertura = [...contasPagarCoberturaDuasPrimeiras, ...contasPagarCoberturaExtras][destaque];
  definirProgressoInicio('contas', destaque === -1 ? 1 : (cobertura && cobertura.total > 0 ? (cobertura.total - cobertura.restante) / cobertura.total : null));
  // O card do Início copia esse número.
  atualizarContasInicio();
}

function esconderSemanasExtrasQueNaoCabem() {
  atualizarFaixaArrastavel('contas-pagar-semanas-extras');
}

// Faixas do resumo (semanas de Contas, devedores do Fiado, dias do Salário): mostram todos os itens
// numa linha que se arrasta para o lado (dedo no celular, mouse no computador). As bordas esmaecem
// quando há mais itens daquele lado.
function atualizarFaixaArrastavel(idFaixa) {
  const faixa = document.getElementById(idFaixa);
  if (!faixa) return;
  const fim = faixa.scrollWidth - faixa.clientWidth;
  faixa.classList.toggle('faixa-mais-esquerda', faixa.scrollLeft > 2);
  faixa.classList.toggle('faixa-mais-direita', fim - faixa.scrollLeft > 2);
}
function esconderItensQueNaoCabem(idFaixa) {
  atualizarFaixaArrastavel(idFaixa);
}

const FAIXAS_ARRASTAVEIS = ['contas-pagar-semanas-extras', 'fiado-devedores', 'salario-dias', 'contas-calendario'];

// Arrastar com o mouse (o toque já rola sozinho): segura, arrasta e solta. Um arrasto não vira clique.
function ligarArrastoDaFaixa(faixa) {
  let inicio = null;
  let arrastou = false;
  faixa.addEventListener('scroll', () => atualizarFaixaArrastavel(faixa.id), { passive: true });
  faixa.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    inicio = { x: e.clientX, scroll: faixa.scrollLeft };
    arrastou = false;
  });
  window.addEventListener('pointermove', (e) => {
    if (!inicio) return;
    const delta = e.clientX - inicio.x;
    if (!arrastou && Math.abs(delta) < 4) return;
    if (!arrastou) {
      arrastou = true;
      faixa.classList.add('faixa-arrastando');
    }
    faixa.scrollLeft = inicio.scroll - delta;
  });
  window.addEventListener('pointerup', () => {
    if (!inicio) return;
    inicio = null;
    faixa.classList.remove('faixa-arrastando');
  });
  faixa.addEventListener('click', (e) => {
    if (arrastou) { e.preventDefault(); e.stopPropagation(); arrastou = false; }
  }, true);
  // Roda do mouse na vertical também anda a faixa para o lado.
  faixa.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || faixa.scrollWidth <= faixa.clientWidth) return;
    const fim = faixa.scrollWidth - faixa.clientWidth;
    if ((e.deltaY > 0 && faixa.scrollLeft >= fim - 1) || (e.deltaY < 0 && faixa.scrollLeft <= 0)) return;
    e.preventDefault();
    faixa.scrollLeft += e.deltaY;
  }, { passive: false });
}
FAIXAS_ARRASTAVEIS.forEach((id) => {
  const faixa = document.getElementById(id);
  if (faixa) ligarArrastoDaFaixa(faixa);
});
window.addEventListener('resize', () => FAIXAS_ARRASTAVEIS.forEach(atualizarFaixaArrastavel));

// Saldo, A receber e Vendas hoje só abrem a janela da sessão quando é preciso trocar os tokens: a consulta deu
// errado (sessão expirada, sem sessão, bloqueio, erro) ou a sessão vence em até 3 dias.
function infinitepaySessaoPrecisaTroca(estado, situacaoSessao) {
  // O limite (429) passa sozinho: trocar a sessão não resolve.
  if (estado === 'limite') return situacaoSessao === 'perto' || situacaoSessao === 'vencida';
  return estado !== 'ok' || situacaoSessao === 'perto' || situacaoSessao === 'vencida';
}

// Situação da sessão lida na última consulta (vencida, perto, ok ou null), para liberar o botão.
let infinitepaySituacaoSessao = null;

// Mostra as validades: no botão, a da sessão que vence primeiro; na janela, todas.
function exibirValidadesInfinitepay(validades) {
  const agora = Date.now();
  const sessao = [validades?.ifp_token_exp, validades?.ipdashboard_session].filter(Boolean).sort()[0] || null;
  const situacaoSessao = situacaoValidade(sessao, agora, INFINITEPAY_ALERTA_SESSAO_MS);
  infinitepaySituacaoSessao = situacaoSessao;
  infinitepaySaldoBotoes.forEach((botao) => {
    const linha = botao.querySelector('.infinitepay-validade');
    // Só aparece quando a sessão já venceu ou vence em até 3 dias.
    linha.hidden = situacaoSessao !== 'perto' && situacaoSessao !== 'vencida';
    linha.className = `infinitepay-validade${situacaoSessao ? ` infinitepay-validade-${situacaoSessao}` : ''}`;
    if (sessao) linha.textContent = `Sessão ${situacaoSessao === 'vencida' ? 'Venceu Em' : 'Até'} ${formatarDataHoraCurta(sessao)}`;
  });

  const itens = [
    ['ifp_token_exp', validades?.ifp_token_exp, INFINITEPAY_ALERTA_SESSAO_MS],
    ['ipdashboard_session', validades?.ipdashboard_session, INFINITEPAY_ALERTA_SESSAO_MS],
    ['JWT (renova sozinho)', validades?.jwt, INFINITEPAY_ALERTA_JWT_MS],
  ];
  infinitepayJanelaValidadesElemento.innerHTML = itens.map(([nome, data, limite]) => {
    const situacao = situacaoValidade(data, agora, limite);
    return `<li class="${situacao ? `infinitepay-validade-${situacao}` : ''}">${nome}: ${data ? formatarDataHoraCurta(data) : 'Desconhecida'}</li>`;
  }).join('');
}

// Mostra a resposta no botão do saldo (mobile e desktop) e na janela da sessão.
function exibirSaldoInfinitepay(resposta) {
  const { texto, alerta } = textoSaldoInfinitepay(resposta);
  infinitepaySaldoAtual = resposta?.estado === 'ok' ? resposta.saldo : null;
  infinitepayAReceberAcumulado = resposta?.estado === 'ok' && resposta.a_receber?.estado === 'ok'
    ? resposta.a_receber.acumulado ?? null
    : null;
  const detalhe = resposta?.chaves ? ` (chaves: ${resposta.chaves.join(', ')})` : '';
  // Na janela, só o problema (o saldo já aparece no botão).
  infinitepayJanelaSituacaoElemento.textContent = alerta ? `${texto}${detalhe}` : '';
  infinitepayJanelaSituacaoElemento.hidden = !alerta;
  if (resposta?.validades) exibirValidadesInfinitepay(resposta.validades);
  const precisaTroca = infinitepaySessaoPrecisaTroca(resposta?.estado, infinitepaySituacaoSessao);
  infinitepaySaldoBotoes.forEach((botao) => {
    botao.querySelector('.infinitepay-saldo-valor').textContent = texto;
    botao.classList.toggle('infinitepay-saldo-alerta', alerta);
  });
  infinitepaySessaoPrecisaTrocaAgora = precisaTroca;
  infinitepaySessaoBotoes.forEach((botao) => {
    // O bloco Vendas fica sempre clicável: com a sessão em dia, abre o detalhamento das vendas.
    const vendas = botao.classList.contains('infinitepay-vendas-hoje');
    botao.disabled = !precisaTroca && !vendas;
    botao.title = precisaTroca ? 'Toque para atualizar a sessão InfinitePay' : vendas ? 'Ver Vendas' : botao.dataset.titulo;
  });
  exibirAReceberInfinitepay(aReceberDaResposta(resposta));
  atualizarAbatimentoInfinitepayContasPagar();
  // O Cartão de Contas a Pagar vem daqui: redesenha quando a fatura mudar.
  const cartao = resposta?.cartao ?? { estado: resposta?.estado || 'erro' };
  if (JSON.stringify(cartao) !== JSON.stringify(infinitepayCartaoAtual)) {
    infinitepayCartaoAtual = cartao;
    carregarContasPagar();
  }
}

// Barrinha fina no topo da tela enquanto alguma consulta à InfinitePay está em andamento (não trava nada).
let consultasInfinitepayEmAndamento = 0;
function marcarConsultaInfinitepay(delta) {
  consultasInfinitepayEmAndamento = Math.max(consultasInfinitepayEmAndamento + delta, 0);
  document.documentElement.classList.toggle('atualizando', consultasInfinitepayEmAndamento > 0);
}

// Busca o saldo atual ao abrir a Home.
async function carregarSaldoInfinitepay(manual = false) {
  const resposta = await lerSaldoInfinitepay(manual);
  infinitepayUltimoEstadoSaldo = resposta?.estado ?? null;
  exibirSaldoInfinitepay(resposta);
  return resposta;
}

let infinitepaySessaoPrecisaTrocaAgora = false;
infinitepaySessaoBotoes.forEach((botao) => {
  botao.addEventListener('click', () => {
    if (!infinitepaySessaoPrecisaTrocaAgora && botao.classList.contains('infinitepay-vendas-hoje')) {
      abrirDetalhamentoVendas();
      return;
    }
    infinitepayFormularioErroElemento.hidden = true;
    infinitepayJanelaElemento.showModal();
  });
});

document.querySelectorAll('.infinitepay-atualizar-botao').forEach((botao) => {
  botao.addEventListener('click', async () => {
    document.querySelectorAll('.infinitepay-atualizar-botao').forEach((cada) => { cada.disabled = true; });
    infinitepaySaldoBotoes.forEach((saldo) => { saldo.querySelector('.infinitepay-saldo-valor').textContent = '…'; });
    infinitepayReceberBlocos.forEach((bloco) => { bloco.querySelector('.infinitepay-receber-valor').textContent = '…'; });
    try {
      infinitepayUltimaConsultaMs = Date.now();
      // Sessão caída: em vez de repetir o saldo (que daria o mesmo 401), tenta a extensão.
      if (infinitepayPodeRenovarPelaExtensao(infinitepayUltimoEstadoSaldo, infinitepayUltimaRenovacaoMs, Date.now(), infinitepayPausaAteMs)) {
        const cookie = await pedirCookieAExtensaoInfinitepay();
        if (cookie) {
          await salvarCookieInfinitepay(cookie);
          return;
        }
      }
      await consultarInfinitepayComNovaTentativa(['saldo', 'vendas'], { manual: true });
      // Produtos e categorias: na tela Vendas relê na hora; nas outras só se a última releitura tiver
      // mais de 2 h (sem isso, nenhuma chamada à InfinitePay).
      await carregarEstoque(telaAtual === 'estoque');
      // Na tela Vendas, o Atualizar também força a leitura das vendas (e avisa o resultado).
      if (telaAtual === 'estoque' && Date.now() >= infinitepayPausaAteMs) {
        const vendas = await sincronizarVendasInfinitepay(true);
        if (vendas?.estado === 'ok') carregarVendasBalcao();
        else mostrarAvisoErro(`Vendas: ${vendas?.detalhe ?? vendas?.estado ?? 'Sem Resposta'}`);
      }
    } finally {
      document.querySelectorAll('.infinitepay-atualizar-botao').forEach((cada) => { cada.disabled = false; });
    }
  });
});

// Puxar para atualizar na Home do celular: com a tela no topo, arrastar para baixo mostra o logo
// girando; passou de PUXAR_LIMITE px e soltou, aperta o mesmo botão Atualizar (que respeita as regras
// da InfinitePay e não faz nada se já estiver atualizando). O logo gira até o Atualizar terminar.
const PUXAR_LIMITE = 70;
(function ligarPuxarParaAtualizar() {
  const home = document.getElementById('view-home');
  const indicador = home.querySelector('.puxar-atualizar');
  const botao = home.querySelector('.infinitepay-atualizar-botao');
  let inicioY = null;
  let distancia = 0;
  const mostrar = (px) => {
    indicador.style.setProperty('--puxado', `${px}px`);
    indicador.style.setProperty('--giro', `${px * 4}deg`);
    indicador.classList.toggle('puxar-pronto', px >= PUXAR_LIMITE);
  };
  home.addEventListener('touchstart', (e) => {
    if (window.scrollY > 0 || e.touches.length !== 1 || indicador.classList.contains('puxar-girando')) return;
    inicioY = e.touches[0].clientY;
    distancia = 0;
    indicador.classList.add('puxar-ativo');
  }, { passive: true });
  home.addEventListener('touchmove', (e) => {
    if (inicioY === null) return;
    const delta = e.touches[0].clientY - inicioY;
    if (delta <= 0 || window.scrollY > 0) { distancia = 0; mostrar(0); return; }
    distancia = Math.min(delta * 0.5, 110); // resistência: o logo anda a metade do dedo
    mostrar(distancia);
  }, { passive: true });
  home.addEventListener('touchend', () => {
    if (inicioY === null) return;
    inicioY = null;
    indicador.classList.remove('puxar-ativo');
    if (distancia >= PUXAR_LIMITE && !botao.disabled) {
      indicador.classList.add('puxar-girando');
      mostrar(PUXAR_LIMITE);
      botao.click();
      const parar = () => { indicador.classList.remove('puxar-girando', 'puxar-pronto'); mostrar(0); };
      if (!botao.disabled) setTimeout(parar, 600);
      else new MutationObserver((_, observador) => {
        if (botao.disabled) return;
        observador.disconnect();
        parar();
      }).observe(botao, { attributes: true, attributeFilter: ['disabled'] });
    } else {
      mostrar(0);
    }
  });
}());

document.getElementById('infinitepay-janela-fechar').addEventListener('click', () => infinitepayJanelaElemento.close());

// Lista os problemas da renovação da sessão (texto puro, sem HTML).
function exibirErrosInfinitepay(erros) {
  infinitepayFormularioErroElemento.replaceChildren(...erros.map((erro) => {
    const item = document.createElement('li');
    item.textContent = erro;
    return item;
  }));
  infinitepayFormularioErroElemento.hidden = false;
}

// Renovar pela extensão do Chrome (o cookie HttpOnly só ela lê); sem ela ou sem login na InfinitePay, mostra o motivo.
document.getElementById('infinitepay-renovar').addEventListener('click', async () => {
  infinitepayFormularioErroElemento.hidden = true;
  const cookie = await pedirCookieAExtensaoInfinitepay();
  if (cookie) {
    await salvarCookieInfinitepay(cookie);
    return;
  }
  exibirErrosInfinitepay(['Entre Na InfinitePay No Chrome Com A Extensão.']);
});

// ===================== INIT =====================

function executarTestes() {
  showView('testes');
  document.title = 'Testes — Gestão Ammi';

  const resultados = [];
  const igual = (atual, esperado) => {
    if (!Object.is(atual, esperado)) {
      throw new Error(`esperado ${JSON.stringify(esperado)}, recebido ${JSON.stringify(atual)}`);
    }
  };
  const igualJson = (atual, esperado) => igual(JSON.stringify(atual), JSON.stringify(esperado));
  const teste = (nome, executar) => {
    try {
      executar();
      resultados.push({ nome, ok: true });
    } catch (erro) {
      resultados.push({ nome, ok: false, erro: erro.message });
    }
  };

  teste('Dinheiro — lê valor brasileiro com milhar', () => igual(parseMoney('1.234,56'), 1234.56));
  teste('Dinheiro — lê valor brasileiro sem milhar', () => igual(parseMoney('1234,56'), 1234.56));
  teste('Dinheiro — lê ponto com duas casas como decimal', () => igual(parseMoney('77.62'), 77.62));
  teste('Dinheiro — mantém ponto com três casas como milhar', () => igual(parseMoney('1.234'), 1234));
  teste('Saudação — usa o primeiro nome do e-mail', () => {
    igual(primeiroNomeDoEmail('isabella.251200@gmail.com'), 'Isabella');
    igual(primeiroNomeDoEmail('VICTOR.cabrera0209@gmail.com'), 'Victor');
    igual(primeiroNomeDoEmail(undefined), '');
  });
  teste('Dinheiro — entrada vazia é inválida', () => igual(Number.isNaN(parseMoney('')), true));
  teste('Dinheiro — arredonda para dois centavos', () => igual(round2(10.005), 10.01));
  teste('Caixa — entradas somam e saídas subtraem', () => {
    igual(calcularSaldoCaixa([{ tipo: 'entrada', valor: 150 }, { tipo: 'saida', valor: 40 }]), 110);
  });
  teste('Contas a Pagar — pagamento com Caixa cria saída vinculada', () => {
    igualJson(dadosSaidaCaixaDaConta('c1', 40, '2026-10-06', 'Aluguel'), {
      tipo: 'saida',
      valor: 40,
      data: '2026-10-06',
      descricao: 'Aluguel',
      conta_pagar_id: 'c1',
      data_ocorrencia: '2026-10-06',
    });
  });
  teste('Contas a Pagar — pagamento parcial reduz somente o saldo restante', () => {
    igual(calcularSaldoConta(500, 125.5), 374.5);
  });
  teste('Contas a Pagar — pagamento não ultrapassa o valor da ocorrência', () => {
    igual(limitarValorPagoConta(550, 500), 500);
  });
  teste('Contas a Pagar — pagamento usa a chave da ocorrência atual', () => {
    igual(carregarContasPagar.toString().includes('const chave = `${conta.id}|${data}`;'), true);
  });
  teste('Contas a Pagar — baixa guarda acumulado pago e partes do Caixa e da Roberta', () => {
    igualJson(dadosPagamentoConta('c1', '2026-10-10', 125.5, 40, 30), {
      conta_id: 'c1', data: '2026-10-10', valor_pago: 125.5, valor_caixa: 40, valor_roberta: 30,
    });
  });
  teste('Contas a Pagar — pagamento com Saldo só aumenta o acumulado pago', () => {
    igualJson(calcularNovoPagamentoConta({ valorPago: 50, valorCaixa: 20, valorRoberta: 10 }, 30, 'proprio'), {
      valorPago: 80, valorCaixa: 20, valorRoberta: 10,
    });
  });
  teste('Contas a Pagar — pagamento com Caixa acumula também a parte do Caixa', () => {
    igualJson(calcularNovoPagamentoConta({ valorPago: 50, valorCaixa: 20, valorRoberta: 0 }, 25.5, 'caixa'), {
      valorPago: 75.5, valorCaixa: 45.5, valorRoberta: 0,
    });
  });
  teste('Contas a Pagar — pagamento com dinheiro da Roberta acumula a parte da Roberta', () => {
    igualJson(calcularNovoPagamentoConta({ valorPago: 0, valorCaixa: 0, valorRoberta: 0 }, 120, 'roberta'), {
      valorPago: 120, valorCaixa: 0, valorRoberta: 120,
    });
  });
  teste('Contas a Pagar — valor do pagamento aceita qualquer valor a partir de R$ 0,01', () => {
    igual(valorPagamentoContaValido(40), true);
    igual(valorPagamentoContaValido(150), true);
    igual(valorPagamentoContaValido(0), false);
    igual(valorPagamentoContaValido(NaN), false);
  });
  teste('Contas a Pagar — pagamento dentro do restante não altera o valor da conta', () => {
    igual(calcularValorOcorrenciaAposPagamento(100, 30, 70), null);
    igual(calcularValorOcorrenciaAposPagamento(100, 0, 40), null);
  });
  teste('Contas a Pagar — pagamento acima do restante atualiza a conta para o total pago', () => {
    igual(calcularValorOcorrenciaAposPagamento(100, 0, 112.35), 112.35);
    igual(calcularValorOcorrenciaAposPagamento(100, 30, 75.5), 105.5);
  });
  teste('Roberta — pagamento com o dinheiro dela vira dívida vinculada', () => {
    igualJson(dadosDividaRobertaDaConta('c1', 120, '2026-10-10', 'Internet'), {
      tipo: 'divida',
      valor: 120,
      data: '2026-10-10',
      descricao: 'Internet',
      conta_pagar_id: 'c1',
      data_ocorrencia: '2026-10-10',
    });
  });
  teste('Roberta — excluir dívida vinculada desfaz o pagamento da conta', () => {
    igualJson(alvoExclusaoLancamento(ROBERTA_TABLE, {
      id: 'r1', conta_pagar_id: 'c1', data_ocorrencia: '2026-10-10',
    }), {
      tabela: CONTAS_PAGAR_PAGAMENTOS_TABELA,
      filtros: { conta_id: 'c1', data: '2026-10-10' },
      vinculado: true,
    });
  });
  teste('Contas a Pagar — ocorrência quitada continua exibindo o valor original', () => {
    igual(valorExibidoOcorrencia({ valor: 0, valorOriginal: 500, paga: true }), 500);
  });
  teste('Resumo semanal — ignora ocorrências pagas', () => {
    const ocorrencias = [
      { valor: 20, paga: true, conta: {} },
      { valor: 214.9, paga: false, conta: {} },
    ];
    igual(ocorrencias.filter(entraNoResumoSemanal).reduce((total, item) => total + item.valor, 0), 214.9);
  });
  teste('Resumo semanal — soma atrasadas comuns ao primeiro card', () => {
    const ocorrencias = [
      { data: '2026-09-23', valor: 182.93, paga: false, conta: {} },
      { data: '2026-10-07', valor: 214.9, paga: false, conta: {} },
      { data: '2026-10-04', valor: 75, paga: true, conta: {} },
    ];
    igual(totalAtrasadasNoResumoSemanal(ocorrencias, '2026-10-06'), 182.93);
  });
  teste('Exclusão — lançamento vinculado desfaz o pagamento da conta', () => {
    igualJson(alvoExclusaoLancamento(SALARIO_TABELA, {
      id: 's1', conta_pagar_id: 'c1', data_ocorrencia: '2026-10-06',
    }), {
      tabela: CONTAS_PAGAR_PAGAMENTOS_TABELA,
      filtros: { conta_id: 'c1', data: '2026-10-06' },
      vinculado: true,
    });
  });
  teste('Exclusão — lançamento manual apaga somente sua própria linha', () => {
    igualJson(alvoExclusaoLancamento(CAIXA_CASA_TABELA, { id: 'cx1' }), {
      tabela: CAIXA_CASA_TABELA, filtros: { id: 'cx1' }, vinculado: false,
    });
  });
  teste('Caixa — saldo após aluguel nunca fica negativo', () => igual(calcularSaldoAposAluguel(300, 500), 0));
  teste('Caixa — saldo após aluguel preserva a sobra', () => igual(calcularSaldoAposAluguel(800, 500), 300));
  teste('Aluguel — abatimento não ultrapassa o aluguel', () => igual(calcularAbatimentoAluguel(800, 500), 500));
  teste('Aluguel — saldo negativo não gera abatimento', () => igual(calcularAbatimentoAluguel(-10, 500), 0));
  teste('Caixa — Total é sempre o destaque; Após Aluguel só aparece quando > 0 e difere do Total', () => {
    const etiqueta = document.getElementById('caixa-casa-abatimento-aluguel');
    const itemApos = document.getElementById('caixa-casa-saldo-apos-aluguel').closest('.saldo-semana-item');
    exibirSaldoAposAluguelCaixaCasa(800, 500);
    igual(itemApos.hidden, false);
    igual(document.getElementById('caixa-casa-destaque').textContent, formatMoney(800));
    igual(etiqueta.hidden, true);
    exibirSaldoAposAluguelCaixaCasa(300, 500);
    igual(itemApos.hidden, true);
    igual(document.getElementById('caixa-casa-destaque').textContent, formatMoney(300));
    exibirSaldoAposAluguelCaixaCasa(-10, 500);
    igual(itemApos.hidden, true);
    igual(document.getElementById('caixa-casa-destaque').textContent, formatMoney(-10));
  });
  teste('Aluguel — primeira ocorrência aberta mostra etiqueta do desconto do Caixa Casa', () => {
    igual(etiquetaAbatimentoCaixaOcorrencia({ abatimentoCaixa: 300 }).includes(`−${formatMoney(300)} Do Caixa Casa`), true);
    igual(etiquetaAbatimentoCaixaOcorrencia({ abatimentoCaixa: 0 }), '');
    igual(etiquetaAbatimentoCaixaOcorrencia({}), '');
  });
  teste('Aluguel — valor líquido alimenta linha, semana e resumo mensal', () => {
    igual(valorExibidoOcorrencia({ valor: 1000, abatimentoCaixa: 300 }), 700);
  });
  teste('Aluguel — só o nome exato vem com o Caixa pré-selecionado', () => {
    igual(ehAluguel({ descricao: ' ALUGUEL ' }), true);
    igual(ehAluguel({ descricao: 'Aluguel casa' }), false);
  });
  teste('Salário — comissão é 15% da venda', () => igual(calcularComissao(199.99, 0, '2026-12-01'), 30));
  teste('Salário — em novembro/2026 a comissão é 15% sem teto', () => {
    igual(calcularComissao(417.8, 795.42, '2026-11-20'), 62.67);
    igual(calcularComissao(1000, 900, '2026-11-30'), 150);
  });
  teste('Salário — comissão para no teto de R$ 800 do mês', () => {
    igual(TETO_COMISSAO_MES, 800);
    igual(calcularComissao(1000, 750, '2026-12-05'), 50);
    igual(calcularComissao(1000, 800, '2026-12-05'), 0);
    igual(calcularComissao(1000, 900, '2027-01-10'), 0);
    igual(calcularComissao(100, 700, '2026-12-05'), 15);
  });
  teste('Salário — comissões somadas por mês só contam vendas', () => {
    const porMes = somarComissoesPorMes([
      { tipo: 'venda', valor: 300, data: '2026-11-02' },
      { tipo: 'venda', valor: 200.5, data: '2026-11-20' },
      { tipo: 'pagamento', valor: 999, data: '2026-11-10' },
      { tipo: 'venda', valor: 50, data: '2026-12-01' },
    ]);
    igual(porMes.get('2026-11'), 500.5);
    igual(porMes.get('2026-12'), 50);
  });
  teste('Datas — último dia do mês considera fevereiro bissexto', () => {
    igual(ultimoDiaDoMesISO('2028-02-10'), '2028-02-29');
    igual(ultimoDiaDoMesISO('2026-11-15'), '2026-11-30');
  });
  teste('Salário — venda esquecida grava valor bruto e comissão na data exibida', () => {
    igualJson(dadosVendaSalario(200, '2026-09-02'), {
      tipo: 'venda', valor: 30, venda_base: 200, descricao: null, data: '2026-09-02',
    });
  });
  teste('Empréstimo e Cartão — dívida aumenta e abatimento reduz o saldo', () => {
    igual(calcularSaldoDivida([
      { tipo: 'divida', valor: 250 },
      { tipo: 'divida', valor: 75.5 },
      { tipo: 'abatimento', valor: 100 },
    ]), 225.5);
  });
  teste('Empréstimo e Cartão — abatimento não ultrapassa o saldo', () => {
    igual(limitarAbatimentoDivida(100, 62.3), 62.3);
  });
  teste('Empréstimo e Cartão — movimento grava valor positivo com tipo e data', () => {
    igualJson(dadosLancamentoDivida('divida', 80, '2026-10-06'), {
      tipo: 'divida', valor: 80, data: '2026-10-06',
    });
  });
  teste('Resumo semanal — Empréstimo e Cartão entram com o saldo na data de vencimento', () => {
    igualJson(pendenciasDividasNoResumoSemanal({
      emprestimoLancamentos: [
        { tipo: 'abatimento', valor: 50, data_vencimento: null },
        { tipo: 'divida', valor: 200, data_vencimento: '2026-12-05' },
        { tipo: 'divida', valor: 100, data_vencimento: '2026-10-01' },
      ],
      emprestimoSaldo: 250,
      cartao: { valor: 261.96, vencimento: '2026-12-07' },
      hoje: '2026-11-28',
    }), [
      { data: '2026-12-05', valor: 250, tabela: EMPRESTIMO_TABLE, titulo: 'Empréstimo' },
      { data: '2026-12-07', valor: 261.96, tabela: CARTAO_INFINITEPAY, titulo: 'Cartão de Crédito' },
    ]);
  });
  teste('Resumo semanal — sem vencimento ou sem saldo, Empréstimo e Cartão ficam fora', () => {
    igualJson(pendenciasDividasNoResumoSemanal({
      emprestimoLancamentos: [{ tipo: 'divida', valor: 200, data_vencimento: null }],
      emprestimoSaldo: 200,
      cartao: { valor: 0, vencimento: '2026-12-07' },
      hoje: '2026-11-28',
    }), []);
    igualJson(pendenciasDividasNoResumoSemanal({ emprestimoLancamentos: [], emprestimoSaldo: 0, cartao: null }), []);
  });
  teste('Resumo semanal — Empréstimo vencido com saldo entra nas atrasadas', () => {
    const pendencias = pendenciasDividasNoResumoSemanal({
      emprestimoLancamentos: [{ tipo: 'divida', valor: 200, data_vencimento: '2026-11-02' }],
      emprestimoSaldo: 200,
      cartao: null,
      hoje: '2026-11-28',
    });
    igual(totalAtrasadasNoResumoSemanal(pendencias, '2026-11-28'), 200);
  });
  teste('Salário — venda automática do dia grava uma linha só e atualiza quando vende mais', () => {
    igual(vendasDoDiaPeloBackend({ estado: 'ok' }), null);
    igualJson(vendasDoDiaPeloBackend({ estado: 'ok', vendas_do_dia: { estado: 'ok', liquido: 412.5 } }), { estado: 'ok', liquido: 412.5 });
    igualJson(vendasDoDiaPeloBackend({ estado: 'ok', vendas_do_dia: { estado: 'limite', status: 429 } }), { estado: 'limite', status: 429 });
    igual(liquidoContadoDoDia(407.23, { '2026-11-28': 209 }, '2026-11-28'), 198.23);
    igual(liquidoContadoDoDia(407.23, { '2026-11-28': 209 }, '2026-11-29'), 407.23);
    igual(liquidoContadoDoDia(100, { '2026-11-28': 209 }, '2026-11-28'), 0);
    igual(liquidoContadoDoDia(100, undefined, '2026-11-28'), 100);
    // Pix que é venda mas a InfinitePay não conta (AMMI SHADAY): soma
    igual(liquidoContadoDoDia(79.4, {}, '2026-12-13', { '2026-12-13': 673.7 }), 753.1);
    igual(liquidoContadoDoDia(79.4, {}, '2026-12-12', { '2026-12-13': 673.7 }), 79.4);
    const primeira = vendaAutomaticaDoDia(407.23, [], 0, '2026-12-01', '2026-12-01');
    igualJson(primeira, {
      tipo: 'venda', valor: 61.08, venda_base: 407.23, descricao: 'Vendas do dia', data: '2026-12-01', origem: 'vendas:2026-12-01',
    });
    // Vendeu mais 100: a mesma linha passa a ter 15% de 507,23.
    const depois = vendaAutomaticaDoDia(507.23, [primeira], 61.08, '2026-12-01', '2026-12-01');
    igual(depois.valor, 76.08);
    igual(depois.origem, 'vendas:2026-12-01');
    igual(vendaAutomaticaDoDia(407.23, [primeira], 61.08, '2026-12-01', '2026-12-01'), null);
    // Venda já lançada à mão no dia: só a diferença entra.
    const manual = { venda_base: 407.23, valor: 61.08, origem: null };
    igual(vendaAutomaticaDoDia(407.23, [manual], 61.08, '2026-12-01', '2026-12-02'), null);
    igual(vendaAutomaticaDoDia(507.23, [manual], 61.08, '2026-12-01', '2026-12-02').venda_base, 100);
    // Sem venda: hoje espera; dia passado vira loja fechada.
    igual(vendaAutomaticaDoDia(0, [], 0, '2026-12-02', '2026-12-02'), null);
    igual(vendaAutomaticaDoDia(0, [], 0, '2026-12-01', '2026-12-02').descricao, 'Loja fechada');
  });
  teste('Salário — sincroniza do último dia automático, ou do dia seguinte à última venda manual', () => {
    igualJson(diasParaSincronizarVendas([{ data: '2026-11-28', origem: null }], '2026-11-29'), ['2026-11-29']);
    igualJson(diasParaSincronizarVendas([
      { data: '2026-11-28', origem: null },
      { data: '2026-11-27', origem: 'vendas:2026-11-27' },
    ], '2026-11-29'), ['2026-11-27', '2026-11-28', '2026-11-29']);
    const longe = diasParaSincronizarVendas([{ data: '2026-10-01', origem: null }], '2026-11-29');
    igual(longe.length, 14);
    igual(longe[0], '2026-11-16');
  });
  teste('Salário — pagamento parcial fica pendente e pagamento a mais vira adiantamento', () => {
    // 13,20 de comissão, 13,00 pagos: sobram 0,20 para o próximo pagamento.
    igual(calcularSaldoSalario([{ tipo: 'venda', valor: 13.2 }, { tipo: 'pagamento', valor: 13 }]), 0.2);
    // Pagou 20 a mais: fica negativo e desconta do próximo salário.
    igual(calcularSaldoSalario([{ tipo: 'venda', valor: 15 }, { tipo: 'pagamento', valor: 35 }]), -20);
    // Devolução da gerente zera o adiantamento; troca não mexe no devido.
    igual(calcularSaldoSalario([{ tipo: 'venda', valor: 15 }, { tipo: 'pagamento', valor: 35 }, { tipo: 'devolucao', valor: 20 }]), 0);
    igual(calcularSaldoSalario([{ tipo: 'venda', valor: 15 }, { tipo: 'troca', valor: 300 }]), 15);
    // Troca/Devolução só alterna em Pix da gerente de até 7 dias.
    igual(podeAlternarTroca({ tipo: 'troca', origem: 'pix:1', data: '2026-12-01' }, '2026-12-08'), true);
    igual(podeAlternarTroca({ tipo: 'devolucao', origem: 'pix:1', data: '2026-11-30' }, '2026-12-08'), false);
    igual(podeAlternarTroca({ tipo: 'devolucao', origem: null, data: '2026-12-08' }, '2026-12-08'), false);
    igual(totalPagoNoDia([
      { tipo: 'pagamento', valor: 12.38, data: '2026-11-29' },
      { tipo: 'pagamento', valor: 5, data: '2026-11-29' },
      { tipo: 'venda', valor: 30, data: '2026-11-29' },
      { tipo: 'pagamento', valor: 9, data: '2026-11-28' },
    ], '2026-11-29'), 17.38);
    igual(totalPagoNoDia([
      { tipo: 'pagamento', valor: 77.6, data: '2026-11-29' },
      { tipo: 'devolucao', valor: 24.52, data: '2026-11-29' },
    ], '2026-11-29', 'devolucao'), 24.52);
  });
  teste('Salário — lista mostra os 50 lançamentos mais recentes primeiro', () => {
    const historico = Array.from({ length: 51 }, (_, i) => ({ id: i, data: `2026-10-${String(i % 28 + 1).padStart(2, '0')}`, created_at: String(i) }));
    const ultimos = ultimosLancamentosSalario(historico);
    igual(ultimos.length, 50);
    igual(ultimos[0].data, '2026-10-28');
  });
  teste('Contas a Pagar — soma ocorrências selecionadas sem alterar pagamento', () => {
    igual(somarValoresSelecionados([{ valor: 100.15 }, { valor: 20.2 }]), 120.35);
  });
  teste('Contas a Pagar — várias ocorrências selecionadas aparecem como itens', () => {
    igual(textoResumoSelecaoContasPagar([{ nome: 'Luz', valor: 100 }, { nome: 'Água', valor: 20 }]), `2 Itens — ${formatMoney(120)}`);
  });
  teste('Contas a Pagar — sair limpa a seleção visual', () => {
    contasPagarOcorrenciasSelecionadas.set('c1|2026-09-28', { nome: 'Luz', valor: 10 });
    contasPagarSelecaoBarraElemento.hidden = false;
    limparSelecaoContasPagar();
    igual(contasPagarOcorrenciasSelecionadas.size, 0);
    igual(contasPagarSelecaoBarraElemento.hidden, true);
  });
  teste('Salário — avisa dias sem venda, exceto domingo, até ontem', () => {
    igualJson(datasSemVendaEmDiasUteis([
      { data: '2026-09-01' }, { data: '2026-09-03' },
    ], dataAnteriorISO('2026-09-07')), ['2026-09-02', '2026-09-04', '2026-09-05']);
  });
  teste('Salário — não avisa quando só falta domingo', () => {
    igualJson(datasSemVendaEmDiasUteis([
      { data: '2026-09-05' }, { data: '2026-09-07' },
    ], '2026-09-07'), []);
  });
  teste('Fiado — pagamentos abatem vendas', () => {
    igual(calcularSaldoFiado([
      { tipo: 'venda', valor: 100 }, { tipo: 'venda', valor: 50 }, { tipo: 'pagamento', valor: 40 },
    ]), 110);
  });
  teste('Fiado — pagamento acima da dívida vira crédito do cliente', () => {
    igual(calcularSaldoFiado([{ tipo: 'venda', valor: 50 }, { tipo: 'pagamento', valor: 80 }]), -30);
    igual(rotuloSaldoFiado(-30), formatMoney(30));
    igual(rotuloSaldoFiado(30), formatMoney(30));
    igual(rotuloSaldoFiado(0), formatMoney(0));
  });
  teste('Fiado — crédito abate a próxima venda', () => {
    igual(calcularSaldoFiado([
      { tipo: 'venda', valor: 50 }, { tipo: 'pagamento', valor: 80 }, { tipo: 'venda', valor: 45 },
    ]), 15);
  });
  teste('Fiado — reúne nomes distintos sem duplicar diferenças de maiúsculas', () => {
    igualJson(nomesDistintosFiado([
      { pessoa_nome: 'Darnel' }, { pessoa_nome: 'darnel' }, { pessoa_nome: 'Ana' }, { pessoa_nome: 'ANA' },
    ]), ['Ana', 'Darnel']);
  });
  teste('Fiado — sugere clientes ativos da InfinitePay sem repetir nomes já usados', () => {
    igualJson(sugestoesPessoaFiado([{ pessoa_nome: 'bruna frameschi' }], [
      { nome: 'Bruna Frameschi', ativo: true }, { nome: 'Rose', ativo: true }, { nome: 'Inativa', ativo: false },
    ]), ['bruna frameschi', 'Rose']);
  });
  teste('Interface — só o que entrou sozinho leva o ✓ de automático', () => {
    igual(marcaAutomatico(true).includes('marca-automatico'), true);
    igual(marcaAutomatico(false), '');
  });
  teste('Fiado — normaliza a chave do nome sem alterar a grafia exibida', () => {
    igual(chavePessoaFiado('  Darnel  '), 'darnel');
  });

  teste('Parcelas — modo repetir mantém o valor em todas', () => {
    igualJson(calcularValoresParcelas(100, 3, 'repetir'), [100, 100, 100]);
  });
  teste('Parcelas — modo dividir preserva o total e põe o resto na última', () => {
    igualJson(calcularValoresParcelas(100, 3, 'dividir'), [33.33, 33.33, 33.34]);
  });
  teste('Parcelas — divisão não cria nem perde centavos', () => {
    igual(round2(calcularValoresParcelas(10, 6, 'dividir').reduce((soma, valor) => soma + valor, 0)), 10);
  });
  teste('Parcelas — Mensal trava a quantidade em ∞ e Repetir libera de novo', () => {
    document.getElementById('contas-pagar-valor-modo-mensal').checked = true;
    atualizarCamposTipoContaPagar();
    igual(contasPagarQuantidadeParcelasCampo.readOnly, true);
    igual(contasPagarQuantidadeParcelasCampo.value, '∞');
    igual(contasPagarCampoDataUnicaElemento.hidden, false);
    document.getElementById('contas-pagar-valor-modo-repetir').checked = true;
    atualizarCamposTipoContaPagar();
    igual(contasPagarQuantidadeParcelasCampo.readOnly, false);
    igual(contasPagarQuantidadeParcelasCampo.value, '');
    igual(contasPagarCampoDataUnicaElemento.hidden, true);
    document.getElementById('contas-pagar-valor-modo-mensal').checked = true;
    atualizarCamposTipoContaPagar();
  });

  teste('Datas — formata YYYY-MM-DD como DD/MM/AAAA', () => igual(formatDataBR('2026-09-14'), '14/09/2026'));
  teste('Datas — dia 31 ancora no último dia de fevereiro bissexto', () => {
    igual(montarDataOcorrencia(2024, 1, 31), '2024-02-29');
  });
  teste('Datas — dia 31 ancora no dia 30 de abril', () => igual(montarDataOcorrencia(2026, 3, 31), '2026-04-30'));
  teste('Semanas — mês iniciado na terça mantém sábado na semana 1', () => igual(semanaDoMes('2026-09-05'), 1));
  teste('Semanas — domingo inicia uma nova semana', () => igual(semanaDoMes('2026-09-06'), 2));
  teste('Semanas — avanço a partir do domingo cruza o mês e recalcula a semana', () => {
    igualJson(chaveSemanaSeguinte('2026-09-27'), { ano: 2026, mes: 10, semana: 2, data: '2026-10-04' });
  });
  teste('Semanas — avanço no meio da semana vai ao próximo domingo', () => {
    igualJson(chaveSemanaSeguinte('2026-09-25'), { ano: 2026, mes: 9, semana: 5, data: '2026-09-27' });
  });
  teste('Semanas — agrupamento corta a semana na virada do mês', () => {
    const grupos = agruparPorSemana([{ data: '2026-09-30' }, { data: '2026-10-01' }]);
    igual(grupos.length, 2);
    igualJson(grupos.map((grupo) => [grupo.mes, grupo.itens.length]), [[9, 1], [10, 1]]);
  });
  teste('Ocorrências — abre só a semana atual e blocos com pendências', () => {
    igual(abrirGrupoPorPadrao([{ paga: true }], true), true);
    igual(abrirGrupoPorPadrao([{ paga: true }]), false);
    igual(abrirGrupoPorPadrao([{ paga: true }, { paga: false }]), true);
  });
  teste('Ocorrências — só o mês de hoje e o seguinte começam abertos', () => {
    const meses = mesesAbertosPorPadraoContasPagar('2026-12-10');
    igualJson(meses, ['2026-12', '2027-1']);
    const pendente = [{ paga: false }];
    igual(abrirGrupoPorPadrao(pendente, false, { ano: 2027, mes: 1 }, meses), true);
    igual(abrirGrupoPorPadrao(pendente, false, { ano: 2027, mes: 2 }, meses), false);
    igual(abrirGrupoPorPadrao(pendente, false, { ano: 2026, mes: 11 }, meses), false);
    igual(abrirGrupoPorPadrao([{ paga: true }], true, { ano: 2027, mes: 3 }, meses), true);
  });
  teste('Ocorrências — preserva o estado escolhido por semana e Empréstimo', () => {
    contasPagarListaOcorrenciasElemento.innerHTML = '<li><details class="contas-pagar-grupo-details" data-grupo="2026-9-1" open><summary>Semana 1</summary></details></li>'
      + '<li><details class="contas-pagar-grupo-details" data-grupo="2026-9-2"><summary>Semana 2</summary></details></li>';
    contasPagarListaDividasElemento.innerHTML = '<li><details class="contas-pagar-grupo-details" data-grupo="emprestimo" open><summary>Empréstimo</summary></details></li>';
    contasPagarListasComOcorrenciasElementos.forEach((lista) => lista.querySelectorAll('.contas-pagar-grupo-details > summary').forEach((summary) => summary.click()));
    igual(contasPagarGruposAlteradosManualmente.get('2026-9-1'), false);
    igual(contasPagarGruposAlteradosManualmente.get('2026-9-2'), true);
    igual(contasPagarGruposAlteradosManualmente.get('emprestimo'), false);
    contasPagarGruposAlteradosManualmente.clear();
    contasPagarListaOcorrenciasElemento.innerHTML = '';
    contasPagarListaDividasElemento.innerHTML = '';
  });
  teste('Ocorrências — semana passada toda paga vai para Semanas fechadas, por mês', () => {
    const grupos = agruparPorSemana([
      { data: '2026-10-05', paga: true },
      { data: '2026-10-20', paga: false },
      { data: '2026-10-28', paga: true },
      { data: '2026-11-02', valor: 200, tabela: EMPRESTIMO_TABLE },
      { data: '2026-11-10', paga: true },
      { data: '2026-11-25', paga: true },
    ]);
    const fechadas = grupos.filter((grupo) => semanaFechadaContasPagar(grupo, '2026-11-26'));
    igualJson(fechadas.map((grupo) => grupo.itens[0].data), ['2026-10-05', '2026-10-28', '2026-11-10']);
    igualJson(agruparSemanasFechadasPorMes(fechadas).map(({ mes, semanas }) => [mes, semanas.length]), [[10, 2], [11, 1]]);
  });
  teste('Interface — Empréstimo, Cartão e Roberta começam fechados', () => {
    const fixture = document.createElement('ul');
    fixture.innerHTML = renderizarEmprestimo([], 0) + renderizarCartaoCredito(null) + renderizarRoberta([], 0);
    igual(fixture.querySelectorAll('details[open]').length, 0);
    fixture.remove();
  });

  teste('Recorrência — respeita início, último dia e data-limite', () => {
    const conta = { data_inicio: '2024-01-31', dia_vencimento: 31 };
    igualJson(gerarOcorrenciasRecorrenteAte(conta, new Set(), '2024-04-30'),
      ['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30']);
  });
  teste('Recorrência — exdate remove somente a ocorrência indicada', () => {
    const conta = { data_inicio: '2024-01-31', dia_vencimento: 31 };
    igualJson(gerarOcorrenciasRecorrenteAte(conta, new Set(['2024-02-29']), '2024-03-31'),
      ['2024-01-31', '2024-03-31']);
  });
  teste('Recorrência — vencidas continuam visíveis junto das três futuras', () => {
    const conta = { id: 'c1', data_inicio: '2024-01-31', dia_vencimento: 31 };
    igualJson(gerarOcorrenciasRecorrenteParaExibir(conta, new Set(['2024-02-29']), 3, '2024-03-15'),
      ['2024-01-31', '2024-03-31', '2024-04-30', '2024-05-31']);
  });
  teste('Recorrência — baixa de ocorrência vencida preserva sua linha', () => {
    const conta = { id: 'c1', data_inicio: '2024-01-20', dia_vencimento: 20 };
    igualJson(gerarOcorrenciasRecorrenteParaExibir(conta, new Set(), 3, '2024-09-21'),
      ['2024-01-20', '2024-02-20', '2024-03-20', '2024-04-20', '2024-05-20', '2024-06-20', '2024-07-20', '2024-08-20', '2024-09-20', '2024-10-20', '2024-11-20', '2024-12-20']);
  });
  teste('Remarcação — muda só a data da ocorrência indicada e guarda a da regra', () => {
    igualJson(aplicarRemarcacoesConta('c1', ['2026-11-10', '2026-12-10'], [
      { conta_id: 'c1', data_original: '2026-11-10', data: '2026-11-15' },
      { conta_id: 'c2', data_original: '2026-12-10', data: '2026-12-20' },
    ]), [
      { data: '2026-11-15', dataOriginal: '2026-11-10' },
      { data: '2026-12-10', dataOriginal: '2026-12-10' },
    ]);
  });
  teste('Remarcação — recusa data de outra ocorrência da mesma conta', () => {
    const mensal = { id: 'c1', tipo: 'recorrente', dia_vencimento: 10, data_inicio: '2026-01-10' };
    const dados = { exdatesRows: [], parcelasRows: [], remarcacoesRows: [] };
    igual(dataOcorrenciaOcupada(mensal, '2026-11-10', '2026-11-10', '2026-12-10', dados), true);
    igual(dataOcorrenciaOcupada(mensal, '2026-11-10', '2026-11-10', '2026-12-11', dados), false);
    // Dezembro pulado ou já remarcado deixa o dia 10 livre.
    igual(dataOcorrenciaOcupada(mensal, '2026-11-10', '2026-11-10', '2026-12-10', { ...dados, exdatesRows: [{ conta_id: 'c1', data: '2026-12-10' }] }), false);
    igual(dataOcorrenciaOcupada(mensal, '2026-11-10', '2026-11-10', '2026-12-10', { ...dados, remarcacoesRows: [{ conta_id: 'c1', data_original: '2026-12-10', data: '2026-12-15' }] }), false);
    igual(dataOcorrenciaOcupada(mensal, '2026-11-10', '2026-11-10', '2026-12-15', { ...dados, remarcacoesRows: [{ conta_id: 'c1', data_original: '2026-12-10', data: '2026-12-15' }] }), true);
    const parcelada = { id: 'p1', tipo: 'parcelado' };
    const parcelas = { ...dados, parcelasRows: [{ conta_id: 'p1', data: '2026-11-05' }, { conta_id: 'p1', data: '2026-12-05' }] };
    igual(dataOcorrenciaOcupada(parcelada, '2026-11-05', '2026-11-05', '2026-12-05', parcelas), true);
    igual(dataOcorrenciaOcupada(parcelada, '2026-11-05', '2026-11-05', '2026-11-20', parcelas), false);
  });
  teste('Aluguel — escolhe a primeira ocorrência aberta e ignora nomes aproximados', () => {
    const contas = [
      { id: 'a', descricao: ' ALUGUEL ', tipo: 'parcelado' },
      { id: 'b', descricao: 'Aluguel casa', tipo: 'parcelado' },
    ];
    const parcelas = [
      { conta_id: 'a', data: '2026-09-10', valor: 500 },
      { conta_id: 'a', data: '2026-10-10', valor: 600 },
      { conta_id: 'b', data: '2026-08-10', valor: 100 },
    ];
    const aluguel = encontrarPrimeiroAluguelAberto(contas, [], parcelas, [
      { conta_id: 'a', data: '2026-09-10', valor_pago: 500 },
    ], []);
    igualJson(aluguel, { data: '2026-10-10', valor: 600, contaId: 'a' });
  });
  teste('Aluguel — Pix ao dono do imóvel só paga aluguel vencido ou que vence em até 10 dias', () => {
    igual(aluguelAceitaPix({ data: '2026-11-29' }, '2026-11-29'), true);
    igual(aluguelAceitaPix({ data: '2026-11-20' }, '2026-11-29'), true);
    igual(aluguelAceitaPix({ data: '2026-12-09' }, '2026-11-29'), true);
    igual(aluguelAceitaPix({ data: '2026-12-30' }, '2026-11-29'), false);
    igual(aluguelAceitaPix(null, '2026-11-29'), false);
  });
  teste('Contas a Pagar — ocorrência paga mostra de onde saiu cada parte', () => {
    igual(textoOrigensPagamentoConta(850, 500, 0), `${formatMoney(500)} Caixa + ${formatMoney(350)} Saldo`);
    igual(textoOrigensPagamentoConta(120, 0, 120), `${formatMoney(120)} Roberta`);
    igual(textoOrigensPagamentoConta(80, 0, 0), `${formatMoney(80)} Saldo`);
  });
  teste('Aluguel — Pix ao dono do imóvel completa o aluguel com o Saldo, até o que falta', () => {
    const aberto = { contaId: 'a', data: '2026-11-29', valor: 350 };
    igualJson(pagamentoAluguelComPix(aberto, { valor_pago: 500, valor_caixa: 500, valor_roberta: 0 }, 350), {
      conta_id: 'a', data: '2026-11-29', valor_pago: 850, valor_caixa: 500, valor_roberta: 0,
    });
    igualJson(pagamentoAluguelComPix(aberto, undefined, 400), {
      conta_id: 'a', data: '2026-11-29', valor_pago: 350, valor_caixa: 0, valor_roberta: 0,
    });
  });
  teste('Contas a Pagar — saída do extrato paga a conta com o nome no título, até R$ 3 de diferença', () => {
    igual(contaApareceNoTituloExtrato('Junco', 'JUNCO-INDUSTRIA E COMERCIO LTDA'), true);
    igual(contaApareceNoTituloExtrato('Bello Festas', 'BELLO FESTAS LTDA'), true);
    igual(contaApareceNoTituloExtrato('Luz', 'Pix Luzia Souza'), false);
    const abertas = [
      { contaId: 'a', tipo: 'recorrente', descricao: 'Aluguel', data: '2026-12-01', valorOcorrencia: 340, valor: 340 },
      { contaId: 'j', tipo: 'parcelado', descricao: 'Junco', data: '2026-12-08', valorOcorrencia: 340.22, valor: 340.22 },
      { contaId: 'j', tipo: 'parcelado', descricao: 'Junco', data: '2026-12-23', valorOcorrencia: 340.22, valor: 340.22 },
    ];
    const saida = { titulo: 'JUNCO-INDUSTRIA E COMERCIO LTDA', valor: 340.22, data: '2026-12-08' };
    igual(ocorrenciaPagaPelaSaida(abertas, saida).data, '2026-12-08');
    igual(ocorrenciaPagaPelaSaida(abertas, { ...saida, valor: 343.22 })?.data, '2026-12-08');
    igual(ocorrenciaPagaPelaSaida(abertas, { ...saida, valor: 343.23 }), null);
    igual(ocorrenciaPagaPelaSaida(abertas, { ...saida, titulo: 'Aluguel', valor: 340 }), null);
    igual(ocorrenciaPagaPelaSaida(abertas.slice(2), { ...saida, data: '2026-12-01' }), null);
    // De/Para: nome do extrato diferente da descrição da conta.
    const das = [{ contaId: 'd', descricao: 'DAS', extratoNome: 'Receita Federal', data: '2026-12-20', valorOcorrencia: 200, valor: 200 }];
    igual(ocorrenciaPagaPelaSaida(das, { titulo: 'RECEITA FEDERAL', valor: 201.5, data: '2026-12-19' })?.contaId, 'd');
    const dare = [{ ...das[0], descricao: 'Dare', extratoNome: 'DIRETORIA GERAL DE FINANCAS;SEFAZ' }];
    igual(ocorrenciaPagaPelaSaida(dare, { titulo: 'SEFAZ/SP-AMBIENTEPAG', valor: 200, data: '2026-12-19' })?.contaId, 'd');
    // Valor estimado (Luz): paga a 1ª em aberto com o valor real, sem tolerância nem janela de 10 dias.
    const luz = [{ contaId: 'l', tipo: 'recorrente', descricao: 'Luz', extratoNome: 'ENEL;ELETROPAULO', valorEstimado: true, data: '2026-12-30', valorOcorrencia: 100, valor: 100 }];
    igual(ocorrenciaPagaPelaSaida(luz, { titulo: 'ENEL DISTRIBUICAO SAO PAULO', valor: 58.4, data: '2026-12-10' })?.contaId, 'l');
    igual(pagamentoContaPelaSaida(luz[0], undefined, 58.4).valorOcorrencia, 58.4);
  });
  teste('Contas a Pagar — saída do extrato paga com o Saldo e ajusta o valor da ocorrência à diferença', () => {
    const ocorrencia = { contaId: 'j', data: '2026-12-08', valorOcorrencia: 340.22, valor: 340.22 };
    igualJson(pagamentoContaPelaSaida(ocorrencia, undefined, 340.22), {
      pagamento: { conta_id: 'j', data: '2026-12-08', valor_pago: 340.22, valor_caixa: 0, valor_roberta: 0 },
      valorOcorrencia: null,
    });
    igual(pagamentoContaPelaSaida(ocorrencia, undefined, 342.5).valorOcorrencia, 342.5);
    const parcial = { contaId: 'j', data: '2026-12-08', valorOcorrencia: 340.22, valor: 140.22 };
    igualJson(pagamentoContaPelaSaida(parcial, { valor_pago: 200, valor_caixa: 200, valor_roberta: 0 }, 139), {
      pagamento: { conta_id: 'j', data: '2026-12-08', valor_pago: 339, valor_caixa: 200, valor_roberta: 0 },
      valorOcorrencia: 339,
    });
  });

  teste('Interface — as cinco telas usam ícone para voltar ao início', () => {
    igual(document.querySelectorAll('button.botao-inicio[data-nav="home"] img.botao-inicio-logo').length, 5);
  });
  teste('Interface — card do Caixa possui os dois saldos, com o Total em destaque', () => {
    igual(Boolean(document.getElementById('caixa-casa-saldo-apos-aluguel') && document.getElementById('caixa-casa-saldo-total')), true);
    igual(document.getElementById('caixa-casa-saldo-total').classList.contains('saldo-valor'), true);
    igual(document.getElementById('caixa-casa-saldo-apos-aluguel').classList.contains('saldo-valor-secundario'), true);
  });
  teste('Interface — os cards do topo seguem o mesmo padrão (valor em cima, rótulo embaixo, etiqueta no rodapé)', () => {
    // Fiado: embaixo do valor, no lugar do rótulo, só quantos devem
    igual(document.getElementById('fiado-total').nextElementSibling.id, 'fiado-pessoas-devendo');
    const ids = ['caixa-casa-saldo-apos-aluguel', 'contas-pagar-total-semana-atual'];
    ids.forEach((id) => {
      const valor = document.getElementById(id);
      igual(valor.parentElement.classList.contains('saldo-semana-item'), true);
      igual(valor.nextElementSibling.classList.contains('saldo-rotulo'), true);
    });
    igual(document.querySelectorAll('.saldo-rotulo-destaque').length, 0);
    // O "pago no mês" de Contas a Pagar fica no topo do card.
    igual(document.getElementById('contas-pagar-total-mes-pago').closest('.saldo-subtitulo') === document.getElementById('contas-pagar-total-semana-atual').closest('.saldo-bloco').firstElementChild, true);
    ['caixa-casa-abatimento-aluguel', 'contas-pagar-abatimento-infinitepay'].forEach((id) => {
      igual(document.getElementById(id).parentElement.classList.contains('saldo-bloco'), true);
    });
  });
  teste('Interface — Caixa não possui mais duplicação explícita no Salário', () => {
    igual(Boolean(document.getElementById('caixa-casa-duplicar-salario')), false);
  });
  teste('Fiado — card conta só quem tem saldo devedor', () => {
    igual(textoPessoasDevendoFiado([]), 'Nenhum Devedor');
    igual(textoPessoasDevendoFiado([10, 0, -5]), '1 Devedor');
    igual(textoPessoasDevendoFiado([10, 2.5, 0]), '2 Devedores');
  });
  teste('Interface — painéis na ordem Fiado, Caixa Casa, Contas, Salário e Estoque; menu sem Estoque', () => {
    const ordem = ['fiado', 'caixa-casa', 'contas-pagar', 'salario'];
    igualJson([...document.querySelectorAll('#grade-desktop > .painel')].map((painel) => painel.id.replace('view-', '')), [...ordem, 'estoque']);
    igualJson([...document.querySelectorAll('.menu .menu-opcao')].map((botao) => botao.dataset.nav), ordem);
  });
  teste('Salário — Pix marcado Não Venda no Fiado sai das vendas do dia', () => {
    const fora = somarPixNaoVenda({ '2026-12-10': 100 }, [{ data: '2026-12-10', valor: '50.00' }, { data: '2026-12-09', valor: 20 }]);
    igualJson(fora, { '2026-12-10': 150, '2026-12-09': 20 });
    igual(liquidoContadoDoDia(400, fora, '2026-12-10'), 250);
  });
  teste('Pendências — Pix do Fiado, contas atrasadas, Empréstimo sem data e dias sem pagamento somam no sininho', () => {
    igualJson(pendenciasFiado([]), []);
    igualJson(pendenciasSalario(['2026-12-08', '2026-12-09']), [{ quantidade: 2, texto: '2 Dias Sem Pagamento' }]);
    const ocorrencias = [
      { data: '2026-12-09', paga: false }, { data: '2026-12-08', paga: true }, { data: '2026-12-10', paga: false },
    ];
    igualJson(pendenciasContasPagar(ocorrencias, [], '2026-12-10'), [{ quantidade: 1, texto: '1 Conta Atrasada' }]);
    igualJson(pendenciasContasPagar([{ data: '2026-12-11', paga: false }, { data: '2026-12-11', paga: true }], [], '2026-12-10'), [{ quantidade: 1, texto: '1 Conta Vence Amanhã' }]);
    const semData = [{ tipo: 'divida', origem: 'extrato:1', data_vencimento: null }];
    igualJson(pendenciasContasPagar([], semData, '2026-12-10'), [{ quantidade: 1, texto: 'Empréstimo Sem Data' }]);
    atualizarPendencias('fiado', pendenciasFiado([{}, {}]));
    atualizarPendencias('contas-pagar', pendenciasContasPagar(ocorrencias, semData, '2026-12-10'));
    igual(document.querySelector('.pendencias-numero').textContent, '4');
    igualJson([...document.querySelectorAll('.pendencias-item')].map((item) => item.textContent), ['2 Pix Para Conferir', '1 Conta Atrasada', 'Empréstimo Sem Data']);
    atualizarPendencias('fiado', []);
    atualizarPendencias('contas-pagar', []);
    igual(document.querySelector('.pendencias-numero').hidden, true);
  });
  teste('Vendas — variação da semana compara 7 dias até ontem com os 7 anteriores', () => {
    const vendas = [];
    for (let dia = 1; dia <= 14; dia += 1) vendas.push({ data: `2026-12-${String(dia).padStart(2, '0')}`, venda_base: dia <= 7 ? 100 : 112 });
    igual(variacaoVendasSemana(vendas, '2026-12-15'), 12);
    igual(variacaoVendasSemana([], '2026-12-15'), null);
  });

  teste('Fiado — avatar com iniciais e cor fixa por nome', () => {
    igual(iniciaisFiado('Samara Ligia'), 'SL');
    igual(iniciaisFiado('Bruna'), 'BR');
    igual(corAvatarFiado('Bruna'), corAvatarFiado(' bruna '));
  });

  teste('Meta de vendas — soma do mês até ontem mais o líquido de hoje', () => {
    const vendas = [
      { data: '2026-12-01', venda_base: 100 }, { data: '2026-11-30', venda_base: 999 }, { data: '2026-12-10', venda_base: 50 },
    ];
    igual(vendidoNoMes(vendas, '2026-12-10', 30), 130);
    igual(vendidoNoMes(vendas, '2026-12-10', null), 150);
  });

  teste('Previsão — média por dia da semana nas últimas 4 semanas, dia sem venda conta zero', () => {
    // 2026-12-11 é sexta; as sextas anteriores são 04/12, 27/11, 20/11 e 13/11.
    const vendas = [
      { data: '2026-12-04', venda_base: 400 }, { data: '2026-11-27', venda_base: 200 },
      { data: '2026-11-13', venda_base: 200 }, { data: '2026-11-06', venda_base: 999 },
      { data: '2026-12-11', venda_base: 999 },
    ];
    const medias = mediaVendasPorDiaDaSemana(vendas, '2026-12-11');
    igual(medias[5], 200);
    igual(medias[0], 0);
  });

  teste('Previsão — sobra acumulada por semana, vendas de amanhã em diante menos 15%', () => {
    const medias = [0, 100, 100, 100, 100, 100, 100];
    const semanas = previsaoSemanasContas({
      hoje: '2026-12-11',
      medias,
      inicio: 50,
      semanas: 2,
      pendencias: [{ data: '2026-12-01', valor: 30 }, { data: '2026-12-12', valor: 20 }, { data: '2026-12-15', valor: 600 }],
    });
    // Esta semana: só sábado (100) → 50 + 85 − 30 (atrasada) − 20 = 85.
    igualJson(semanas[0], { domingo: '2026-12-06', vendas: 100, contas: 50, resultado: 85 });
    // Próxima: seg–sáb (600) → 85 + 510 − 600 = −5 (falta).
    igualJson(semanas[1], { domingo: '2026-12-13', vendas: 600, contas: 600, resultado: -5 });
    // Detalhamento: hoje usa o líquido da InfinitePay, dia depois de hoje usa a média.
    const detalhe = semanasDetalheVendas([{ data: '2026-12-10', venda_base: 70 }], '2026-12-11', 300, medias, 1, 1);
    igualJson(detalhe.map((semana) => semana.passo), [1, 0, -1]);
    igualJson(detalhe[1].dias.slice(4).map((dia) => [dia.valor, dia.previsto]), [[70, false], [300, false], [100, true]]);
    igual(textoVariacaoVendas(112, 100), '+12%');
    igual(textoVariacaoVendas(92, 100), '−8%');
    igual(textoVariacaoVendas(5, 0), '');
    // Semana atual compara só os dias vendidos (dom–sex) com os mesmos da anterior; prevista não tem %.
    // Anterior: dom–sex somam 185 (o sábado 999 fica de fora); atual: 70 + 300 = 370 → +100%.
    const comparacao = semanasDetalheVendas([
      { data: '2026-12-10', venda_base: 70 }, { data: '2026-12-03', venda_base: 185 }, { data: '2026-12-05', venda_base: 999 },
    ], '2026-12-11', 300, medias, 1, 1);
    igual(variacaoSemanaDetalheVendas(comparacao[1], comparacao[2]), '+100%');
    igual(variacaoSemanaDetalheVendas(comparacao[0], comparacao[1]), '');
    // O badge de uma semana do resumo é achado pelo domingo dela.
    igual(domingoDaSemanaISO('2026-12-11'), '2026-12-06');
  });

  teste('Simulação de compra — prazos em dias ou datas, desligada não entra', () => {
    igualJson(datasDosPrazosSimulacao('15 30 45', '2026-12-11'), ['2026-12-26', '2027-01-10', '2027-01-25']);
    igualJson(datasDosPrazosSimulacao('20/12, 05/01', '2026-12-11'), ['2026-12-20', '2027-01-05']);
    igual(datasDosPrazosSimulacao('31/02', '2026-12-11'), null);
    const simulacao = { ligada: true, parcelas: [{ data: '2026-12-10', valor: 1 }, { data: '2026-12-26', valor: 833.33 }] };
    igualJson(ocorrenciasSimulacaoCompra(simulacao, '2026-12-11').map((item) => [item.data, item.valor, item.conta.descricao]), [['2026-12-26', 833.33, 'Compra 2/2']]);
    igualJson(ocorrenciasSimulacaoCompra({ ...simulacao, ligada: false }, '2026-12-11'), []);
  });

  teste('Exportar Mês — CSV só do mês atual, com ; e vírgula decimal', () => {
    const linhas = linhasSalarioDoMes([
      { data: '2026-12-02', tipo: 'venda', descricao: 'Venda "x"', valor: 10.5 },
      { data: '2026-11-30', tipo: 'venda', descricao: 'Antiga', valor: 1 },
    ], '2026-12-10');
    igual(linhas.length, 2);
    igual(csvDoMes(linhas).split('\r\n')[1], '"02/12/2026";"venda";"Venda ""x""";"10,5"');
  });

  teste('Salário — Repetir Último pega o desconto manual mais recente', () => {
    const lancamentos = [
      { tipo: 'pagamento', origem: 'pix:1', data: '2026-12-10', valor: 100, descricao: 'Pagamento' },
      { tipo: 'pagamento', origem: null, data: '2026-12-09', valor: 20, descricao: 'Mercado' },
      { tipo: 'pagamento', origem: null, data: '2026-12-08', valor: 5, descricao: 'Metrô' },
    ];
    igual(ultimoDescontoManualSalario(lancamentos).descricao, 'Mercado');
    igual(ultimoDescontoManualSalario([]), null);
  });

  teste('Navegação — deslizar segue a ordem Início, Fiado, Caixa Casa, Contas, Salário, Estoque', () => {
    igual(telaVizinha('home', 1), 'fiado');
    igual(telaVizinha('salario', 1), 'estoque');
    igual(telaVizinha('estoque', 1), null);
    igual(telaVizinha('fiado', -1), 'home');
    igual(telaVizinha('contas-pagar', 1), 'salario');
  });

  teste('Fiado — lista com saldo do maior para o menor e zerados no fim em ordem alfabética', () => {
    const saldos = { Bruna: 0, Ana: 0, Rose: 50, Thais: -80, Simone: 120 };
    igualJson(ordenarPessoasFiado(Object.keys(saldos), (nome) => saldos[nome]), ['Thais', 'Simone', 'Rose', 'Ana', 'Bruna']);
  });

  teste('Navegação — a tela fica no endereço (?tela=) e volta com o recarregar', () => {
    igual(telaDoEndereco('?tela=contas'), 'contas-pagar');
    igual(telaDoEndereco('?tela=gastos&x=1'), 'salario');
    igual(telaDoEndereco('?tela=salario'), 'salario');
    igual(rotaDaTela('salario'), 'salario');
    igual(telaDoEndereco(''), 'home');
    igual(telaDoEndereco('?tela=nada'), 'home');
    igual(rotaDaTela('caixa-casa'), 'caixa-casa');
    igual(rotaDaTela('home'), null);
    igual(telaDoEndereco('?tela=estoque'), 'estoque');
  });
  teste('Interface — desktop tem abas na ordem dos painéis e o Início com um card por módulo (Estoque sem card)', () => {
    const ordem = ['home', 'fiado', 'caixa-casa', 'contas-pagar', 'salario', 'estoque'];
    igualJson([...document.querySelectorAll('.desktop-abas .desktop-aba')].map((aba) => aba.dataset.nav), ordem);
    igualJson([...document.querySelectorAll('#desktop-inicio .inicio-card')].map((card) => card.dataset.nav), ordem.slice(1, -1));
    document.querySelectorAll('[data-espelho]').forEach((copia) => igual(document.getElementById(copia.dataset.espelho) !== null, true));
  });
  teste('Estoque — uma linha por variação, em ordem alfabética, com preço promocional quando menor', () => {
    const linhas = estoqueLinhasDosProdutos([
      { nome: 'Sabão', sku: 'S1', variacoes: [{ nome: 'Sabão', preco: 5, preco_promocional: null, quantidade: 0, controla_estoque: true }] },
      { nome: 'Copo', sku: '', variacoes: [
        { nome: 'Azul', preco: 11, preco_promocional: 10, quantidade: 3, controla_estoque: true, codigo_barras: '789' },
        { nome: 'Rosa', preco: 11, preco_promocional: 12, quantidade: null, controla_estoque: false },
      ] },
    ]);
    igualJson(linhas.map((linha) => [linha.nome, linha.preco, linha.precoCheio]), [['Copo · Azul', 10, 11], ['Copo · Rosa', 11, null], ['Sabão', 5, null]]);
    igualJson(linhas.map(estoqueZerado), [false, false, true]);
    igualJson(estoqueFiltrar(linhas, 'copo 789').map((linha) => linha.nome), ['Copo · Azul']);
    igualJson(estoqueFiltrar(linhas, 'SABAO').map((linha) => linha.nome), ['Sabão']);
    // Categoria: entra na busca de texto e no filtro (vazio = todas, 'sem' = sem categoria).
    const comCategoria = [{ nome: 'Pote 500', sku: '', codigoBarras: '', categoria: 'Copo', categoriaIds: [7], preco: 3 }, { nome: 'Vela', sku: '', codigoBarras: '', categoria: '', categoriaIds: [], preco: 2 }];
    igualJson(estoqueFiltrar(comCategoria, 'copo').map((linha) => linha.nome), ['Pote 500']);
    igualJson(estoqueFiltrarPorCategoria(comCategoria, '7').map((linha) => linha.nome), ['Pote 500']);
    igualJson(estoqueFiltrarPorCategoria(comCategoria, 'sem').map((linha) => linha.nome), ['Vela']);
    igual(estoqueFiltrarPorCategoria(comCategoria, '').length, 2);
    // Preço na busca: redondo procura de 10% abaixo a 20% acima, exato primeiro; com centavos, exato.
    igualJson(estoqueFiltrar(linhas, '10').map((linha) => linha.nome), ['Copo · Azul', 'Copo · Rosa']);
    igualJson(estoqueOrdenarPelaBusca(estoqueOrdenar(estoqueFiltrar(linhas, 'copo 11'), { criterio: 'nome', crescente: true }), 'copo 11').map((linha) => linha.nome), ['Copo · Rosa', 'Copo · Azul']);
    igualJson(estoqueFiltrar(linhas, '5,00').map((linha) => linha.nome), ['Sabão']);
    igualJson(estoqueFiltrar(linhas, '10,50').map((linha) => linha.nome), []);
    igualJson(estoqueFiltrar(linhas, 'copo 789').map((linha) => linha.nome), ['Copo · Azul']);
    igual(estoquePrecoDaBusca('5').maximo, 6);
    igual(estoquePrecoDaBusca('5').minimo, 4.5);
    igual(estoquePrecoDaBusca('6,20').redondo, false);
    // Campo Preço separado, combinado com o nome.
    igualJson(estoqueFiltrar(linhas, 'copo', '11').map((linha) => linha.nome), ['Copo · Azul', 'Copo · Rosa']);
    igualJson(estoqueFiltrar(linhas, '', 'R$ 5').map((linha) => linha.nome), ['Sabão']);
    igualJson(estoqueFiltrar(linhas, '', '5,00').map((linha) => linha.nome), ['Sabão']);
    igualJson(estoqueFiltrar(linhas, '', '1.000,00').map((linha) => linha.nome), []);
    igualJson(estoqueOrdenarPelaBusca(linhas.slice(0, 2), 'copo', '11').map((linha) => linha.nome), ['Copo · Rosa', 'Copo · Azul']);
    igual(escaparHtml('<b>&"'), '&lt;b&gt;&amp;&quot;');
    // Ordem: estoque e preço com os sem valor no fim; tocar de novo inverte.
    igualJson(estoqueOrdenar(linhas, { criterio: 'estoque', crescente: true }).map((linha) => linha.nome), ['Sabão', 'Copo · Azul', 'Copo · Rosa']);
    // Mais Vendidos: soma carrinho e PDV pela chave produto:variação; empate pelo nome.
    const vendidos = somarVendidos([{ produto_id: 1, variacao_id: 10, quantidade: 2 }], [[{ produto_id: 1, variacao_id: 10, quantidade: 1 }, { produto_id: 2, variacao_id: null, quantidade: 5 }], null]);
    igualJson([...vendidos], [['1:10', 3], ['2:', 5]]);
    const comVendidos = linhas.map((linha, indice) => ({ ...linha, vendidos: [0, 4, 0][indice] }));
    igualJson(estoqueOrdenar(comVendidos, { criterio: 'vendidos', crescente: false }).map((linha) => linha.nome), ['Copo · Rosa', 'Copo · Azul', 'Sabão']);
    igualJson(estoqueOrdenar(linhas, { criterio: 'estoque', crescente: false }).map((linha) => linha.nome), ['Copo · Azul', 'Sabão', 'Copo · Rosa']);
    igualJson(estoqueOrdenar(linhas, { criterio: 'preco', crescente: false }).map((linha) => linha.nome), ['Copo · Rosa', 'Copo · Azul', 'Sabão']);
    igualJson(estoqueOrdenar(linhas, { criterio: 'nome', crescente: false }).map((linha) => linha.nome), ['Sabão', 'Copo · Rosa', 'Copo · Azul']);
  });
  teste('Estoque — Pix Copia E Cola no padrão BR Code (CRC16 e campos)', () => {
    igual(pixCrc16('123456789'), '29B1');
    const texto = pixCopiaECola({ chave: '47154673000160', nome: 'Ammi Store', cidade: 'São Paulo', valor: 23.5 });
    igual(texto.startsWith('000201'), true);
    igual(texto.includes('0014br.gov.bcb.pix011447154673000160'), true);
    igual(texto.includes('540523.50'), true);
    igual(texto.includes('5910AMMI STORE6009SAO PAULO'), true);
    igual(pixCrc16(texto.slice(0, -4)), texto.slice(-4));
  });
  teste('Estoque — Pix ou cartão paga a venda de mesmo valor na janela, um por venda, a mais antiga primeiro', () => {
    const vendas = [
      { id: 'b', criada_em: '2026-12-12T17:10:00-03:00', total: '10.00' },
      { id: 'a', criada_em: '2026-12-12T17:00:00-03:00', total: 10 },
      { id: 'c', criada_em: '2026-12-12T15:00:00-03:00', total: 5 },
    ];
    const recebidos = [
      { id: 2, valor: 10, data_hora: '2026-12-12T20:12:00Z' },
      { id: 1, valor: 10, data_hora: '2026-12-12T20:01:00Z' },
      { id: 3, valor: 5, data_hora: '2026-12-12T20:00:00Z' },
    ];
    igualJson(casarVendasDoBalcao(vendas, recebidos, [], 'pix').map((par) => [par.vendaId, par.origem]), [['a', 'pix:1'], ['b', 'pix:2']]);
    igualJson(casarVendasDoBalcao(vendas, recebidos, ['pix:1'], 'pix').map((par) => [par.vendaId, par.origem]), [['a', 'pix:2']]);
    // Cartão: o mesmo id já usado como Pix não conta, porque o prefixo é outro.
    igualJson(casarVendasDoBalcao(vendas, recebidos, ['pix:1'], 'cartao').map((par) => par.origem), ['cartao:1', 'cartao:2']);
  });
  teste('Estoque — baixa tira da lista só a variação vendida e nunca passa de zero', () => {
    const linhas = [
      { produtoId: 1, variacaoId: 10, quantidade: 3, controlaEstoque: true },
      { produtoId: 1, variacaoId: 11, quantidade: 3, controlaEstoque: true },
      { produtoId: 2, variacaoId: 20, quantidade: 1, controlaEstoque: true },
      { produtoId: 3, variacaoId: 30, quantidade: null, controlaEstoque: false },
    ];
    const depois = estoqueDescontarBaixados(linhas, [
      { produto_id: 1, variacao_id: 10, quantidade: 2 }, { produto_id: 2, variacao_id: 20, quantidade: 5 }, { produto_id: 3, variacao_id: 30, quantidade: 1 },
    ]);
    igualJson(depois.map((linha) => linha.quantidade), [1, 3, 0, null]);
    igual(estoqueTextoDaBaixa({ situacao: 'paga', criada_em: '2026-12-12T17:00:00-03:00' }), '');
    igual(estoqueTextoDaBaixa({ situacao: 'paga', criada_em: '2026-12-12T18:00:00-03:00' }), ' · Baixa Pendente');
    igual(estoqueTextoDaBaixa({ situacao: 'paga', criada_em: '2026-12-12T18:00:00-03:00', estoque_baixado_em: 'x' }), ' · Estoque Baixado');
  });
  teste('Estoque — carrinho soma o mesmo produto, − até zero tira o item e o total fecha em centavos', () => {
    const copo = { chave: '1:10', produtoId: 1, variacaoId: 10, nome: 'Copo', preco: 10.1 };
    const sabao = { chave: '2:', produtoId: 2, variacaoId: null, nome: 'Sabão', preco: 0.2 };
    let carrinho = estoqueCarrinhoAdicionar(estoqueCarrinhoAdicionar(estoqueCarrinhoAdicionar([], copo), sabao), copo);
    igualJson(carrinho.map((item) => [item.chave, item.quantidade]), [['1:10', 2], ['2:', 1]]);
    igual(estoqueCarrinhoTotal(carrinho), 20.4);
    carrinho = estoqueCarrinhoMudar(carrinho, '2:', -1);
    igualJson(carrinho.map((item) => item.chave), ['1:10']);
    igual(estoqueCarrinhoTotal([]), 0);
    // Desconto: o total cai, mas nunca abaixo de R$ 0,01.
    igual(estoqueTotalComDesconto(11, 10.99), 0.01);
    igual(estoqueTotalComDesconto(11, 11), 0);
    igual(estoqueTotalComDesconto(11, 11.5), null);
    igualJson(estoqueProdutosDoEspelho([
      { produto_id: 1, produto_nome: 'Sabão', sku: 'S', variacao_id: 10, variacao_nome: 'Sabão', preco: '5', preco_promocional: null, quantidade: '3', controla_estoque: true, codigo_barras: null },
    ]), [{ id: 1, nome: 'Sabão', sku: 'S', categoria: '', categoriaIds: [], variacoes: [{ id: 10, nome: 'Sabão', preco: 5, preco_promocional: null, quantidade: 3, controla_estoque: true, codigo_barras: null }] }]);
    igualJson(vendasDeFora([
      { id: '1', data_hora: '2026-12-12T21:10:34Z', valor: '16.3', tipo: 'pix', status: 'complete', origem: 'banking' },
      { id: '2', data_hora: '2026-12-12T21:11:00Z', valor: '16.3', tipo: 'pix', status: 'complete', origem: 'banking' },
      { id: '3', data_hora: '2026-12-12T13:17:34Z', valor: '14', tipo: 'contactless', status: 'approved', origem: 'banking' },
      { id: '4', data_hora: '2026-12-12T13:20:00Z', valor: '7', tipo: 'contactless', status: 'approved', origem: 'banking' },
    ], [
      { id: 'a', forma: 'pix', total: '16.30', situacao: 'paga', paga_em: '2026-12-12T21:10:34Z', infinitepay_venda_id: 'pix:99' },
      { id: 'b', forma: 'cartao', total: '7.00', situacao: 'paga', paga_em: '2026-12-12T13:20:00Z', infinitepay_venda_id: 'cartao:4' },
    ]).map((venda) => venda.id), ['2', '3']);
    igual(estoqueTroco(50, 37.5), 12.5);
    igual(estoqueTroco(20, 37.5), -17.5);
    igual(estoqueTroco(0, 37.5), null);
    igual(estoqueDescricaoDoFiado([{ nome: 'Moranguete', quantidade: 2 }, { nome: 'Papel', quantidade: 1 }]), '2x Moranguete, Papel');
    igual(estoqueTotalComDesconto(11, Number.NaN), 11);
    // Acréscimo soma ao total; vazio ou inválido não muda.
    igual(estoqueTotalComAcrescimo(10.1, 2.2), 12.3);
    igual(estoqueTotalComAcrescimo(11, Number.NaN), 11);
    igual(document.getElementById('estoque-ajuste-tipo-botao').dataset.tipo, 'saida');
  });
  teste('Vendas — dinheiro do carrinho soma às vendas do dia, uma vez só se também lançado na maquininha', () => {
    const doApp = [
      { id: 'a', criada_em: '2026-12-13T14:00:00Z', forma: 'dinheiro', total: '10.00', situacao: 'paga' },
      { id: 'b', criada_em: '2026-12-13T15:00:00Z', forma: 'dinheiro', total: '7.50', situacao: 'paga' },
      { id: 'c', criada_em: '2026-12-13T15:10:00Z', forma: 'dinheiro', total: '3.00', situacao: 'cancelada' },
      { id: 'd', criada_em: '2026-12-13T15:20:00Z', forma: 'pix', total: '4.00', situacao: 'paga' },
      { id: 'e', criada_em: '2026-12-13T02:30:00Z', forma: 'dinheiro', total: '2.00', situacao: 'paga' },
    ];
    const daMaquininha = [
      { id: 'm1', data_hora: '2026-12-13T14:20:00Z', valor: '10', tipo: 'money', status: 'approved' },
      { id: 'm2', data_hora: '2026-12-13T18:00:00Z', valor: '7.5', tipo: 'money', status: 'approved' },
    ];
    igualJson(dinheiroDoBalcaoPorDia(doApp, daMaquininha), { '2026-12-13': 7.5, '2026-12-12': 2 });
    igualJson([...casarDinheiroDoBalcao(doApp, daMaquininha).casadas], ['m1']);
    igualJson(vendasDeFora(daMaquininha, doApp).map((venda) => venda.id), ['m2']);
  });
  teste('Leitor — rajada rápida com Enter vira código; digitação lenta não', () => {
    const simular = (teclas, intervaloMs) => {
      let estado = { texto: '', ultimaMs: 0 };
      let lido = null;
      teclas.forEach((tecla, indice) => {
        const resultado = leitorTecla(estado, tecla, 1000 + indice * intervaloMs);
        estado = resultado.estado;
        if (resultado.codigo) lido = resultado.codigo;
      });
      return { lido, estado };
    };
    igual(simular([...'7891234567895', 'Enter'], 8).lido, '7891234567895');
    igual(simular([...'7891234567895', 'Enter'], 180).lido, null);
    igual(simular([...'123', 'Enter'], 8).lido, null);
    // Sem Enter: a pausa fecha a leitura
    igual(leitorCodigoDaPausa(simular([...'7891234567895'], 8).estado), '7891234567895');
    igual(leitorCodigoDaPausa(simular([...'7891234567895'], 180).estado), null);
    // Gente digitando devagar e depois o leitor: só a rajada conta
    let estado = { texto: '', ultimaMs: 0 };
    [['a', 0], ['b', 300], ['7', 600], ['8', 608], ['9', 616], ['0', 624], ['1', 632], ['2', 640]].forEach(([tecla, ms]) => { estado = leitorTecla(estado, tecla, ms).estado; });
    igual(leitorTecla(estado, 'Enter', 648).codigo, '789012');
  });

  teste('Vendas — De/Para de pagadores: fora das vendas some, com descrição ganha o nome', () => {
    const nomes = ['AMMI PLASTICOS LTDA', 'AMMI STORE EMBALAGENS'];
    igual(compradorForaDasVendas('AMMI STORE EMBALAGENS', nomes), true);
    igual(compradorForaDasVendas('Ammi Store Embalagens Ltda', nomes), true);
    igual(compradorForaDasVendas('AMMI PLASTICOS', nomes), true);
    igual(compradorForaDasVendas('12.345.678 AMMI STORE EMBALAGENS', nomes), true);
    igual(compradorForaDasVendas('AMMI STOREX', nomes), false);
    igual(compradorForaDasVendas('Rafael Evangelista Ramos', nomes), false);
    igual(compradorForaDasVendas(null, nomes), false);
    const daMaquininha = [
      { id: 'p1', tipo: 'pix', status: 'complete', valor: '50', data_hora: '2026-12-13T15:00:00Z', comprador: 'AMMI STORE EMBALAGENS' },
      { id: 'p2', tipo: 'pix', status: 'complete', valor: '10', data_hora: '2026-12-13T15:00:00Z', comprador: 'Rafael' },
    ];
    igualJson(vendasDeFora(daMaquininha, [], nomes).map((venda) => venda.id), ['p2']);
    const comDescricao = [{ nome: 'AMMI STORE EMBALAGENS', venda: true, descricao: 'Boleto CONDOMINIO PACO IMPERIAL - Sacos de lixo' }];
    igual(descricaoDoPagador('Ammi Store Embalagens Ltda', comDescricao), 'Boleto CONDOMINIO PACO IMPERIAL - Sacos de lixo');
    igual(descricaoDoPagador('Rafael', comDescricao), null);
  });

  teste('Vendas — cartão só casa sozinho sem dúvida de qual carrinho foi pago', () => {
    const vendas = [
      { id: 'a', criada_em: '2026-12-13T15:00:00Z', total: '10.00' },
      { id: 'b', criada_em: '2026-12-13T15:05:00Z', total: '10.00' },
      { id: 'c', criada_em: '2026-12-13T15:10:00Z', total: '7.00' },
    ];
    // Um cartão de 10 e dois carrinhos de 10: os dois ficam em dúvida; o de 7 casa
    let resultado = separarCartoesEmDuvida(vendas, [{ id: 1, valor: 10, data_hora: '2026-12-13T15:06:00Z' }, { id: 2, valor: 7, data_hora: '2026-12-13T15:11:00Z' }], [], 'cartao');
    igualJson(resultado.claras.map((venda) => venda.id), ['c']);
    igualJson([...resultado.duvidas.keys()], ['a', 'b']);
    igual(resultado.duvidas.get('a').origem, 'cartao:1');
    // Dois cartões de 10: cada carrinho tem o seu, casa sozinho
    resultado = separarCartoesEmDuvida(vendas, [{ id: 1, valor: 10, data_hora: '2026-12-13T15:06:00Z' }, { id: 3, valor: 10, data_hora: '2026-12-13T15:07:00Z' }], [], 'cartao');
    igual(resultado.duvidas.size, 0);
    // Pagamento já usado não conta
    resultado = separarCartoesEmDuvida(vendas, [{ id: 1, valor: 10, data_hora: '2026-12-13T15:06:00Z' }, { id: 3, valor: 10, data_hora: '2026-12-13T15:07:00Z' }], ['cartao:3'], 'cartao');
    igual(resultado.duvidas.size, 2);
  });

  teste('Leitor — acha o produto pelo código de barras, sem zeros à esquerda ou pelo SKU', () => {
    const linhas = [
      { chave: '1:10', nome: 'Vela', codigoBarras: '7891234567895', sku: 'VEL1' },
      { chave: '2:20', nome: 'Copo', codigoBarras: '012345678905', sku: 'COP2' },
      { chave: '3:30', nome: 'Pote', codigoBarras: '', sku: 'PLX9068' },
    ];
    igual(leitorAcharProduto(linhas, '7891234567895')?.nome, 'Vela');
    igual(leitorAcharProduto(linhas, '0012345678905')?.nome, 'Copo');
    igual(leitorAcharProduto(linhas, 'plx9068')?.nome, 'Pote');
    igual(leitorAcharProduto(linhas, '9999999'), null);
  });

  teste('Leitor — Enter aceita rajada um pouco mais lenta e Tab termina a rajada', () => {
    igual(leitorTecla({ texto: '7891234567895', ultimaMs: 1000 }, 'Enter', 1150).codigo, '7891234567895');
    igual(leitorTecla({ texto: '7891234567895', ultimaMs: 1000 }, 'Enter', 1140).codigo, '7891234567895');
    igual(leitorTecla({ texto: '7891234567895', ultimaMs: 1000 }, 'Tab', 1150).estado.texto, '');
  });

  teste('Vendas — categorias tiradas dos produtos quando ip_categorias está vazia', () => {
    const linhas = [
      { categoria: 'Vela', categoria_ids: [7, 9] },
      { categoria: 'Vela', categoria_ids: [7] },
      { categoria: 'Doce', categoria_ids: [3] },
      { categoria: null, categoria_ids: [] },
      { categoria: 'Natal', categoria_ids: [] },
    ];
    igual(JSON.stringify(estoqueCategoriasDosProdutos(linhas)), JSON.stringify([{ id: 3, nome: 'Doce' }, { id: 7, nome: 'Vela' }]));
  });

  teste('Vendas — Histórico por período e agrupado por dia, sem canceladas no total do dia', () => {
    igual(estoqueInicioDoPeriodo('hoje', '2026-12-13'), '2026-12-13');
    igual(estoqueInicioDoPeriodo('semana', '2026-12-13'), '2026-12-07');
    igual(estoqueInicioDoPeriodo('mes', '2026-12-13'), '2026-12-01');
    igual(estoqueInicioDoPeriodo('tudo', '2026-12-13'), null);
    igual(estoqueRotuloDoDia('2026-12-13', '2026-12-13'), 'Hoje');
    igual(estoqueRotuloDoDia('2026-12-12', '2026-12-13'), 'Ontem');
    igual(estoqueRotuloDoDia('2026-12-11', '2026-12-13'), 'Qui · 11/12');
    // 02:30 UTC do dia 13 ainda é dia 12 em São Paulo.
    const dias = estoqueVendasPorDia([
      { quando: '2026-12-12T15:00:00Z', valor: '10', cancelada: false },
      { quando: '2026-12-13T14:00:00Z', valor: '5.5', cancelada: false },
      { quando: '2026-12-13T02:30:00Z', valor: '7', cancelada: true },
      { quando: '2026-12-13T16:00:00Z', valor: '4.5', cancelada: false },
    ]);
    igualJson(dias.map((dia) => [dia.dia, dia.quantidade, dia.total, dia.vendas.length]), [['2026-12-13', 2, 10, 2], ['2026-12-12', 1, 10, 2]]);
    igual(dias[0].vendas[0].valor, '4.5');
  });
  teste('Contas — o número grande vai para a primeira semana não coberta', () => {
    igual(indicePrimeiraSemanaPendente([false, false, false]), 0);
    igual(indicePrimeiraSemanaPendente([true, false, false]), 1);
    igual(indicePrimeiraSemanaPendente([true, true, false]), 2);
    igual(indicePrimeiraSemanaPendente([true, true]), -1);
  });
  teste('Contas — semana coberta fica verde com check, sem emoji', () => {
    const elemento = document.createElement('span');
    marcarValorCoberto(elemento, true);
    igual(elemento.classList.contains('valor-coberto'), true);
    marcarValorCoberto(elemento, false);
    igual(elemento.classList.contains('valor-coberto'), false);
    igual(document.getElementById('contas-pagar-coberto'), null);
  });
  teste('Contas — a sobra escorre em cascata pelas semanas seguintes', () => {
    igualJson(distribuirSobraSemanas([100, 200, 300], 250), [
      { abatimento: 100, restante: 0 },
      { abatimento: 150, restante: 50 },
      { abatimento: 0, restante: 300 },
    ]);
    igualJson(distribuirSobraSemanas([100], 0), [{ abatimento: 0, restante: 100 }]);
  });
  teste('Interface — Contas tem a faixa das semanas seguintes dentro do resumo (desktop)', () => {
    igual(document.getElementById('contas-pagar-semanas-extras').parentElement.classList.contains('saldo-semanas'), true);
  });
  teste('Interface — olhinho no celular e no desktop esconde e mostra os valores', () => {
    igual(document.querySelectorAll('#view-home .olho-botao, .desktop-acoes .olho-botao').length, 2);
    const antes = document.body.classList.contains('valores-ocultos');
    aplicarValoresOcultos(true);
    igual(document.body.classList.contains('valores-ocultos'), true);
    igual(document.querySelector('.olho-botao').getAttribute('aria-pressed'), 'true');
    aplicarValoresOcultos(antes);
  });
  teste('Interface — listas de Caixa Casa e Salário abrem abertas; Pessoas do Fiado e as de Contas fechadas', () => {
    ['view-caixa-casa', 'view-salario'].forEach((id) => igual(document.querySelector(`#${id} details.lista`).hasAttribute('open'), true));
    igual(document.querySelector('#view-fiado details.lista').hasAttribute('open'), false);
    document.querySelectorAll('#view-contas-pagar details.lista').forEach((lista) => igual(lista.hasAttribute('open'), false));
  });
  teste('Início — cards sem subtítulo; Caixa Casa mostra o total', () => {
    igual(document.querySelectorAll('#desktop-inicio .inicio-card').length, 4);
    igual(document.querySelector('.inicio-card-caixa-casa .inicio-card-valor').dataset.espelho, 'caixa-casa-destaque');
    ['fiado', 'caixa-casa', 'gastos'].forEach((modulo) => igual(document.querySelector(`.inicio-card-${modulo} .inicio-card-detalhe`), null));
  });
  teste('Interface — título de cada módulo no desktop usa o mesmo ícone do card do Início', () => {
    document.querySelectorAll('#desktop-inicio .inicio-card').forEach((card) => {
      const iconeCard = card.querySelector('use').getAttribute('href');
      igual(document.querySelector(`#view-${card.dataset.nav} .painel-titulo use`).getAttribute('href'), iconeCard);
    });
  });
  teste('Interface — nos formulários a Descrição vem logo depois do Valor', () => {
    ['caixa-casa', 'salario-pagamento', 'contas-pagar', 'fiado-pagamento'].forEach((modulo) => {
      const campos = Array.from(document.querySelectorAll(`#${modulo}-valor, #${modulo}-descricao, #${modulo}-data, #${modulo}-data-inicio`));
      igual(campos[0].id, `${modulo}-valor`);
      igual(campos[1].id, `${modulo}-descricao`);
    });
  });
  teste('Interface — descrição de Contas a Pagar é obrigatória', () => {
    igual(document.getElementById('contas-pagar-descricao').required, true);
  });
  teste('Interface — painel Salário mostra o salário de hoje e só tem o formulário de pagamento', () => {
    igual(document.querySelectorAll('.salario-hoje-badge').length, 0);
    igual(document.querySelector('[data-nav="salario"] .menu-titulo').textContent, 'Salário');
    igual(document.querySelector('#view-salario .painel-titulo').textContent, 'Salário');
    igual(Boolean(document.getElementById('salario-hoje-valor') && document.getElementById('salario-hoje-aviso')), true);
    igual(document.getElementById('salario-hoje-valor').nextElementSibling, null);
    igual(document.querySelector('#view-salario .alternador'), null);
  });
  teste('Interface — Salário pago a mais fica vermelho, sem subtítulo, no painel e no card do Início', () => {
    const anterior = salarioSaldoAtual;
    try {
      salarioSaldoAtual = -10.56;
      exibirSalarioHoje();
      igual(salarioHojeAdiantadoElemento.hidden, true);
      igual(salarioHojeValorElemento.classList.contains('negativo'), true);
      igual(salarioHojeValorElemento.classList.contains('valor-coberto'), false);
      salarioSaldoAtual = 25;
      exibirSalarioHoje();
      igual(salarioHojeValorElemento.classList.contains('negativo'), false);
    } finally {
      salarioSaldoAtual = anterior;
      exibirSalarioHoje();
    }
  });
  teste('Interface — Fiado só tem o formulário de Pagamento (venda fiado sai pelo carrinho)', () => {
    igual(document.getElementById('fiado-venda-formulario'), null);
    igual(document.querySelector('#view-fiado .alternador'), null);
    igual(document.getElementById('fiado-pagamento-formulario').classList.contains('aba-painel-ativo'), true);
    igual(Boolean(document.getElementById('salario-pagamento-formulario')), true);
    igual(document.getElementById('salario-pagamento-data').type, 'date');
    igual(document.getElementById('salario-pagamento-descricao').defaultValue, 'Almoço');
    igual(document.getElementById('salario-venda-formulario'), null);
  });
  teste('Salário — venda esquecida de R$ 0 marca o dia como loja fechada', () => {
    igualJson(dadosVendaEsquecida(0, '2026-11-02'), {
      tipo: 'venda', valor: 0, venda_base: 0, descricao: 'Loja fechada', data: '2026-11-02',
    });
    igual(valorVendaEsquecidaValido(0), true);
    igual(valorVendaEsquecidaValido(NaN), false);
    igual(valorVendaEsquecidaValido(-1), false);
  });
  teste('Salário — dia com venda de R$ 0 deixa de ser cobrado como dia sem venda', () => {
    igualJson(datasSemVendaEmDiasUteis([{ data: '2026-11-02' }, { data: '2026-11-04' }], '2026-11-04'), ['2026-11-03']);
  });
  teste('Salário — valor do pagamento é pré-preenchido no formato digitado', () => {
    igual(formatarValorCampo(1234.5), '1.234,50');
    igual(parseMoney(formatarValorCampo(1234.5)), 1234.5);
    igual(formatarValorCampo(87), '87,00');
  });
  teste('Salário — registrar pagamento grava a venda e o pagamento no mesmo dia', () => {
    igualJson(lancamentosPagamentoDoDia(407.23, '2026-11-28', 0, 61.08), [
      { tipo: 'venda', valor: 61.08, venda_base: 407.23, descricao: null, data: '2026-11-28' },
      { tipo: 'pagamento', valor: 61.08, data: '2026-11-28', descricao: 'Pagamento' },
    ]);
    igual(lancamentosPagamentoDoDia(407.23, '2026-11-28', 0, 30)[1].valor, 30);
    igual(lancamentosPagamentoDoDia(407.23, '2026-11-28', 0, 30, 'Pix da gerente')[1].descricao, 'Pix da gerente');
    igual(lancamentosPagamentoDoDia(407.23, '2026-11-28', 0, 30, '')[1].descricao, 'Pagamento');
    igual(lancamentosPagamentoDoDia(407.23, '2026-11-28', 0, 0).length, 1);
    igualJson(lancamentosPagamentoDoDia(0, '2026-11-02', 0, 0), [
      { tipo: 'venda', valor: 0, venda_base: 0, descricao: 'Loja fechada', data: '2026-11-02' },
    ]);
  });
  teste('Interface — CNPJ aparece no início do mobile e no cabeçalho do desktop', () => {
    igual(document.querySelector('#view-home .empresa-cnpj').textContent, '47.154.673/0001-60');
    igual(document.querySelector('.desktop-acoes > .avatar-menu .desktop-empresa').textContent, '47.154.673/0001-60');
    igual(document.querySelector('.desktop-cabecalho > .infinitepay-blocos-desktop + .desktop-abas + .desktop-acoes') !== null, true);
  });
  teste('Valores — janela de valor aceita zero só quando permitido', () => {
    igual(valorInformadoValido(0, true), true);
    igual(valorInformadoValido(0, false), false);
    igual(valorInformadoValido(0.01, false), true);
    igual(valorInformadoValido(NaN, true), false);
  });
  teste('Interface — janelas ficam fixas na tela e não rolam a página', () => {
    document.querySelectorAll('dialog.modal-aviso').forEach((dialog) => {
      igual(getComputedStyle(dialog).position, 'fixed');
    });
  });
  teste('Interface — janela de valor do app aplica máscara ao digitar', () => {
    const input = document.getElementById('valor-janela-campo');
    input.value = '156386';
    input.dispatchEvent(new Event('input'));
    igual(input.value, '1.563,86');
    input.value = '';
  });
  teste('Interface — Contas a Pagar não tem mais a opção de conta pessoal', () => {
    igual(Boolean(document.getElementById('contas-pagar-pessoal')), false);
  });
  teste('Interface — Cliente do Fiado no carrinho permite escolher sugestão ou digitar nome novo', () => {
    const pessoa = document.getElementById('estoque-fiado-pessoa');
    igual(Boolean(document.getElementById('estoque-fiado-sugestoes')), true);
    igualJson(estoqueFiltrarClientes(['Bruna Frameschi', 'Samara', 'Bruno Lima'], 'brun'), ['Bruna Frameschi', 'Bruno Lima']);
    igualJson(estoqueFiltrarClientes(['Bruna Frameschi', 'Samara'], ''), ['Bruna Frameschi', 'Samara']);
    igualJson(estoqueFiltrarClientes(['Joao Sa'], 'joão'), ['Joao Sa']);
    igual(pessoa.type, 'text');
    igual(pessoa.readOnly, false);
  });
  teste('Contas — Início desconta a sobra antes da primeira conta sem dinheiro', () => {
    const pendencias = [
      { data: '2026-12-10', valor: 100 }, { data: '2026-12-12', valor: 300 }, { data: '2026-12-13', valor: 50 },
    ];
    const conta = primeiraContaSemDinheiro(pendencias, 250, {});
    igual(conta.data, '2026-12-12');
    igual(sobraAntesDaConta(pendencias, conta, 250, {}), 150);
    igual(sobraAntesDaConta(pendencias, conta, 250, { '2026-12-11': 20, '2026-12-20': 999 }), 170);
  });
  teste('Salário — comissão somada por dia, do mais recente para trás', () => {
    igualJson(salarioPorDia([
      { tipo: 'venda', data: '2026-12-08', valor: 30 }, { tipo: 'pagamento', data: '2026-12-10', valor: 50 },
      { tipo: 'venda', data: '2026-12-10', valor: 12.5 }, { tipo: 'venda', data: '2026-12-08', valor: '5.25' },
    ]), [{ data: '2026-12-10', valor: 12.5 }, { data: '2026-12-08', valor: 35.25 }]);
  });
  teste('Fiado — devedores do maior para o menor, só quem deve', () => {
    igualJson(devedoresFiadoOrdenados([
      { nome: 'Bruna', saldo: 50 }, { nome: 'Rose', saldo: 0 }, { nome: 'Simone', saldo: 320.5 },
      { nome: 'Thais', saldo: -10 }, { nome: 'Alessandra', saldo: 50 },
    ]).map((p) => p.nome), ['Simone', 'Alessandra', 'Bruna']);
  });
  teste('Interface — Cartão de Crédito é só leitura e mostra a fatura da InfinitePay', () => {
    const fixture = document.createElement('ul');
    fixture.innerHTML = renderizarCartaoCredito({ estado: 'ok', valor: 261.96, vencimento: '2026-12-07', lido_em: '2026-11-28T17:00:00Z' });
    igual(fixture.querySelector('.cartao-credito-grupo .semana-grupo-total').textContent, formatMoney(261.96));
    igual(fixture.querySelector('.cartao-credito-grupo button'), null);
    igual(fixture.querySelector('.cartao-credito-grupo input'), null);
    fixture.innerHTML = renderizarCartaoCredito(null);
    igual(fixture.querySelector('.cartao-credito-grupo') !== null, true);
    fixture.innerHTML = renderizarCartaoCredito({ estado: 'cache', motivo: 'sessao_expirada', valor: 100, vencimento: '2026-12-07', lido_em: '2026-11-28T17:00:00Z' });
    igual(fixture.querySelector('.cartao-credito-antigo') !== null, true);
    fixture.remove();
  });
  teste('Interface — linhas do Cartão e do Empréstimo nas Ocorrências não têm checkbox nem lápis', () => {
    const fixture = document.createElement('ul');
    fixture.innerHTML = renderizarItemDividaOcorrencia({ data: '2026-12-07', valor: 261.96, titulo: 'Cartão de Crédito' }, '2026-11-28')
      + renderizarItemDividaOcorrencia({ data: '2026-11-02', valor: 200, titulo: 'Empréstimo' }, '2026-11-28');
    igual(fixture.querySelectorAll('.divida-somente-leitura').length, 2);
    igual(fixture.querySelector('.tag-atrasada') !== null, true);
    igual(fixture.querySelector('input'), null);
    igual(fixture.querySelector('button'), null);
    fixture.remove();
  });
  teste('Interface — Roberta fica visível mesmo sem movimentos', () => {
    const fixture = document.createElement('ul');
    fixture.innerHTML = renderizarRoberta([], 0);
    igual(fixture.querySelector('.roberta-grupo .divida-movimento-botao[data-tipo="divida"]') !== null, true);
    igual(fixture.querySelector('.roberta-grupo .divida-movimento-botao[data-tipo="abatimento"]').disabled, true);
    fixture.remove();
  });
  teste('Interface — dívida vinculada da Roberta mostra a conta paga', () => {
    const fixture = document.createElement('ul');
    fixture.innerHTML = renderizarRoberta([{
      id: 'r1', tipo: 'divida', valor: 120, data: '2026-10-10', descricao: 'Internet',
      conta_pagar_id: 'c1', data_ocorrencia: '2026-10-10',
    }], 120);
    igual(fixture.textContent.includes('Dívida Adicionada · Internet'), true);
    igual(fixture.querySelector('.divida-excluir-botao').dataset.contaId, 'c1');
    fixture.remove();
  });
  teste('Interface — janela de pagamento tem aviso para valor acima da conta', () => {
    igual(document.getElementById('contas-pagar-pagamento-aviso').hidden, true);
  });
  teste('Interface — ocorrência informa o tipo da conta para atualizar o valor certo', () => {
    igual(carregarContasPagar.toString().includes('data-tipo="${conta.tipo}" data-aluguel='), true);
  });
  teste('Interface — pagamento de conta oferece as três origens do dinheiro', () => {
    const origens = [...document.querySelectorAll('#contas-pagar-pagamento-janela input[name="contas-pagar-pagamento-origem"]')]
      .map((input) => input.value);
    igualJson(origens, ['proprio', 'caixa', 'roberta']);
  });
  teste('Interface — Empréstimo é só leitura e fica visível mesmo sem movimentos', () => {
    const fixture = document.createElement('ul');
    fixture.innerHTML = renderizarEmprestimo([{ id: 'a', tipo: 'abatimento', valor: 50, data: '2026-11-30', origem: 'extrato:1' }], 0);
    igual(fixture.querySelector('.emprestimo-grupo') !== null, true);
    igual(fixture.querySelector('.emprestimo-grupo button'), null);
    fixture.remove();
  });
  teste('Empréstimo — crédito novo do extrato sem data fica pendente e sai dos cards', () => {
    const lancamentos = [
      { id: 'n', tipo: 'divida', valor: 1676.61, data: '2026-12-01', origem: 'extrato:9', data_vencimento: null },
      { id: 'v', tipo: 'divida', valor: 1.59, data: '2026-11-29', origem: null, data_vencimento: '2027-01-07' },
    ];
    igual(emprestimoPendente(lancamentos).id, 'n');
    igualJson(pendenciasDividasNoResumoSemanal({ emprestimoLancamentos: lancamentos, emprestimoSaldo: 2080, cartao: null, hoje: '2026-12-01' }), []);
    const fixture = document.createElement('ul');
    fixture.innerHTML = renderizarEmprestimo(lancamentos, 2080);
    igual(fixture.querySelector('.emprestimo-completar-botao').dataset.id, 'n');
    fixture.remove();
    igual(emprestimoPendente([{ ...lancamentos[0], data_vencimento: '2027-06-01' }]), null);
    igual(emprestimoPendente(lancamentos.slice(1)), null);
  });
  teste('Empréstimo — juros estimados por dia desde a âncora, com os pagamentos do extrato', () => {
    const lancamentos = [
      { tipo: 'abatimento', valor: 12.75, data: '2026-12-08', origem: 'extrato:3', created_at: '2026-12-08T14:34:00Z' },
      { tipo: 'abatimento', valor: 75.73, data: '2026-11-30', origem: 'extrato:2', created_at: '2026-12-01T14:46:00Z' },
      { tipo: 'divida', valor: 1.59, data: '2026-11-29', origem: null, created_at: '2026-11-29T16:29:00Z' },
      { tipo: 'divida', valor: 401.57, data: '2026-10-09', origem: null, created_at: '2026-10-09T22:21:00Z' },
    ];
    // Sem dia passado não há juros; em 08/12 a estimativa bate com os R$ 326,78 da InfinitePay.
    igualJson(calcularSaldoEmprestimo(lancamentos.slice(2), '2026-11-29'), { saldo: 403.16, juros: 0 });
    igual(Math.abs(calcularSaldoEmprestimo(lancamentos, '2026-12-08').saldo - 326.78) < 0.5, true);
    igual(calcularSaldoEmprestimo(lancamentos, '2026-12-08').juros > 0, true);
    igualJson(calcularSaldoEmprestimo([{ tipo: 'divida', valor: 10, data: '2026-11-01', origem: 'extrato:1', created_at: '2026-11-01T00:00:00Z' }], '2026-12-08'), { saldo: 10, juros: 0 });
  });
  teste('Interface — movimentos lidos do extrato aparecem como crédito ou pagamento da InfinitePay', () => {
    const fixture = document.createElement('ul');
    fixture.innerHTML = renderizarEmprestimo([
      { id: 'c', tipo: 'divida', valor: 1676.61, data: '2026-12-01', origem: 'extrato:124' },
      { id: 'a', tipo: 'abatimento', valor: 50, data: '2026-11-30', origem: 'extrato:123' },
      { id: 'b', tipo: 'abatimento', valor: 20, data: '2026-11-29', origem: null },
    ], 330);
    igualJson([...fixture.querySelectorAll('.emprestimo-grupo .lancamento-desc')].slice(1).map((item) => item.textContent),
      ['Crédito InfinitePay', 'Pagamento InfinitePay', 'Abatimento']);
    fixture.remove();
  });
  teste('Interface — aviso de venda esquecida possui data automática e valor', () => {
    igual(Boolean(document.getElementById('salario-aviso-dias-sem-venda-data')
      && document.getElementById('salario-aviso-dias-sem-venda-valor')), true);
  });
  teste('Interface — Caixa e Salário possuem ação para excluir lançamentos', () => {
    const fixture = document.createElement('div');
    fixture.innerHTML = '<button class="caixa-casa-excluir-lancamento"></button><button class="salario-excluir-lancamento"></button>';
    igual(fixture.querySelectorAll('.caixa-casa-excluir-lancamento, .salario-excluir-lancamento').length, 2);
  });
  teste('Interface — seleção de Contas a Pagar possui barra e ação de limpar', () => {
    igual(Boolean(document.getElementById('contas-pagar-selecao-barra') && document.getElementById('contas-pagar-selecao-limpar')), true);
  });
  teste('Interface — PWA declara manifesto para instalação', () => {
    igual(Boolean(document.querySelector('link[rel="manifest"][href="./manifest.webmanifest"]')), true);
  });
  teste('Interface — PWA declara ícone para instalação', () => {
    igual(Boolean(document.querySelector('link[rel="apple-touch-icon"][href="pwa-icon-192.png"]')), true);
  });
  teste('InfinitePay — saldo ok vira valor em reais, sem alerta', () => {
    igualJson(textoSaldoInfinitepay({ estado: 'ok', saldo: 1234.5 }), { texto: formatMoney(1234.5), alerta: false });
  });
  teste('InfinitePay — sessão expirada e estados desconhecidos viram alerta', () => {
    igualJson(textoSaldoInfinitepay({ estado: 'sessao_expirada' }), { texto: 'Sessão Expirada', alerta: true });
    igual(textoSaldoInfinitepay(null).alerta, true);
  });
  teste('Interface — pagamento do Fiado lembra de lançar o dinheiro na maquininha', () => {
    igual(document.querySelector('#fiado-pagamento-formulario .fiado-pagamento-aviso').textContent.includes('maquininha'), true);
  });
  teste('Salário — aviso da InfinitePay é uma mensagem curta, sem repetir', () => {
    const expirada = INFINITEPAY_MENSAGENS.sessao_expirada;
    igual(avisoSincronizacaoSalario([expirada, expirada]), expirada);
    igual(avisoSincronizacaoSalario([]), '');
  });
  teste('InfinitePay — botão de atualizar só pede à extensão com sessão expirada, fora da pausa e a cada 30 s', () => {
    igual(infinitepayPodeRenovarPelaExtensao('sessao_expirada', null, 100000, 0), true);
    igual(infinitepayPodeRenovarPelaExtensao('ok', null, 100000, 0), false);
    igual(infinitepayPodeRenovarPelaExtensao('sessao_expirada', 80000, 100000, 0), false);
    igual(infinitepayPodeRenovarPelaExtensao('sessao_expirada', 70000, 100000, 0), true);
    igual(infinitepayPodeRenovarPelaExtensao('sessao_expirada', null, 100000, 200000), false);
  });
  teste('InfinitePay — lê o cookie da extensão no endereço, sem ele fica null', () => {
    igual(cookieInfinitepayDoEndereco('#infinitepay-cookie=ipdashboard_session%3DFe26.2*a%2Bb%3B%20ifp_token_exp%3D1'), 'ipdashboard_session=Fe26.2*a+b; ifp_token_exp=1');
    igual(cookieInfinitepayDoEndereco(''), null);
    igual(cookieInfinitepayDoEndereco('#outra=1'), null);
  });
  teste('InfinitePay — A receber mostra só o valor', () => {
    const ok = textoAReceberInfinitepay({ estado: 'ok', valor: 1234.5, periodo: { since: '2026-11-29', until: '2026-12-02' } });
    igual(ok.texto, formatMoney(1234.5));
    igual(ok.alerta, false);
    igual(document.querySelectorAll('.infinitepay-receber-periodo').length, 0);
    const desconhecido = textoAReceberInfinitepay({ estado: 'formato_desconhecido' });
    igual(desconhecido.alerta, true);
    igual(textoAReceberInfinitepay(undefined).texto, '—');
    // Com a sessão quebrada, o A receber mostra o mesmo erro do saldo.
    const quebrada = textoAReceberInfinitepay(aReceberDaResposta({ estado: 'sessao_expirada' }));
    igual(quebrada.texto, INFINITEPAY_MENSAGENS.sessao_expirada);
    igual(quebrada.alerta, true);
    igual(textoAReceberInfinitepay(aReceberDaResposta(null)).alerta, true);
  });
  teste('InfinitePay — Vendas hoje fica no topo, junto do Saldo, no início e no desktop', () => {
    igual(document.querySelectorAll('.infinitepay-blocos .infinitepay-vendas-hoje').length, 2);
    igual(textoErroVendasInfinitepay({ estado: 'sessao_expirada' }), 'Sessão Expirada');
    igual(textoErroVendasInfinitepay(null), 'Erro Na Consulta');
  });
  teste('Interface — A receber fica ao lado do Saldo no início e no desktop', () => {
    igual(document.querySelectorAll('.infinitepay-blocos .infinitepay-receber').length, 2);
  });
  teste('Interface — topo diz Saldo, o dia do A receber e Vendas', () => {
    const rotulos = [...document.querySelectorAll('.infinitepay-blocos .infinitepay-saldo-rotulo')].map((r) => r.textContent);
    igual(rotulos.includes('Saldo') && rotulos.includes('Vendas'), true);
    igual(rotuloAReceberInfinitepay('2026-11-26'), 'Amanhã'); // quinta
    igual(rotuloAReceberInfinitepay('2026-11-27'), 'Segunda'); // sexta
    igual(rotuloAReceberInfinitepay('2026-11-28'), 'Segunda'); // sábado
    igual(rotuloAReceberInfinitepay('2026-11-29'), 'Amanhã'); // domingo
  });
  teste('InfinitePay — repete uma vez só falha de rede ou servidor, nunca 401/403/429', () => {
    const okSaldo = { estado: 'ok', saldo: 1, a_receber: { estado: 'ok', valor: 2 } };
    igualJson(partesInfinitepaySemDados(okSaldo, { ok: true }), []);
    igualJson(partesInfinitepaySemDados(okSaldo, { ok: false, estado: 'erro' }), ['vendas']);
    igualJson(partesInfinitepaySemDados(okSaldo, { ok: false, estado: 'erro', status: 502 }), ['vendas']);
    igualJson(partesInfinitepaySemDados(okSaldo, { ok: false, estado: 'erro', status: 404 }), []);
    igualJson(partesInfinitepaySemDados({ ...okSaldo, a_receber: { estado: 'erro' } }, { ok: true }), ['saldo']);
    igualJson(partesInfinitepaySemDados({ estado: 'sem_sessao' }, { ok: false, estado: 'sem_sessao' }), []);
    igualJson(partesInfinitepaySemDados({ estado: 'sessao_expirada' }, { ok: false, estado: 'sessao_expirada' }), []);
    igualJson(partesInfinitepaySemDados({ estado: 'limite' }, { ok: false, estado: 'limite' }), []);
    igual(infinitepayDeveParar('limite'), true);
    igual(infinitepayDeveParar('erro'), false);
  });
  teste('InfinitePay — 429 pausa as consultas automáticas, dobrando até 1 hora', () => {
    igual(respostaComLimiteInfinitepay({ estado: 'ok', a_receber: { estado: 'limite' } }), true);
    igual(respostaComLimiteInfinitepay({ estado: 'ok', cartao: { estado: 'cache', motivo: 'limite' } }), true);
    igual(respostaComLimiteInfinitepay({ estado: 'ok', a_receber: { estado: 'ok' } }), false);
    igual(proximaPausaInfinitepay(10 * 60 * 1000), 20 * 60 * 1000);
    igual(proximaPausaInfinitepay(40 * 60 * 1000), 60 * 60 * 1000);
    igual(infinitepaySessaoPrecisaTroca('limite', 'ok'), false);
    igual(INFINITEPAY_MENSAGENS.limite, 'Muitas Consultas, Aguarde');
  });
  teste('InfinitePay — Saldo, A receber e Vendas hoje abrem a janela da sessão', () => {
    igual(document.querySelectorAll('.infinitepay-blocos button.infinitepay-sessao-botao').length, 6);
    igual(document.querySelectorAll('.infinitepay-blocos .infinitepay-sessao-botao[data-titulo]').length, 6);
  });
  teste('InfinitePay — saldo desconta do primeiro card de Contas a Pagar, sem passar de zero', () => {
    igualJson(calcularContasPagarAposSaldoInfinitepay(1000, 300.1), { restante: 699.9, abatimento: 300.1 });
    igualJson(calcularContasPagarAposSaldoInfinitepay(1000, 1500), { restante: 0, abatimento: 1000 });
    igualJson(calcularContasPagarAposSaldoInfinitepay(1000, -20), { restante: 1000, abatimento: 0 });
  });
  teste('Contas a Pagar — sobra do Saldo e do A receber depois do primeiro card, nunca negativa', () => {
    const acumulado = { '2026-11-29': 0, '2026-11-30': 138.77, '2026-12-02': 138.77 };
    // 664,53 pendentes (aluguel já sem o Caixa Casa) contra 568,95 + 138,77.
    igual(calcularSobraContasPagar(664.53, 568.95, acumulado), 43.19);
    igual(calcularSobraContasPagar(664.53, 568.95, null), 0);
    igual(calcularSobraContasPagar(100, null, null), 0);
  });
  teste('Contas a Pagar — atrasada da semana mostrada conta uma vez só no primeiro card', () => {
    const atrasada = { data: '2026-11-23', valor: 100, paga: false };
    const daSemana = { data: '2026-11-27', valor: 50, paga: false };
    const paga = { data: '2026-11-24', valor: 30, paga: true };
    const antiga = { data: '2026-11-10', valor: 20, paga: false };
    const pendencias = pendenciasPrimeiroCardContasPagar([antiga, atrasada, paga, daSemana], [atrasada, paga, daSemana], '2026-11-25');
    igual(round2(pendencias.reduce((total, pendencia) => total + pendencia.valor, 0)), 170);
  });
  teste('Contas a Pagar — check de cobertas soma saldo e o que entra até cada vencimento', () => {
    const pendencias = [{ data: '2026-11-29', valor: 350 }, { data: '2026-11-30', valor: 314.53 }];
    const acumulado = { '2026-11-29': 0, '2026-11-30': 138.77, '2026-12-01': 138.77, '2026-12-02': 138.77 };
    igual(contasPagarCobertas(pendencias, 568.95, acumulado), true);
    // Sem o que entra até o dia 30, o saldo não cobre a segunda conta.
    igual(contasPagarCobertas(pendencias, 568.95, { '2026-12-01': 138.77 }), false);
    igual(contasPagarCobertas(pendencias, 568.95, null), false);
    // Dinheiro que entra depois não cobre a conta que vence antes.
    igual(contasPagarCobertas([{ data: '2026-11-29', valor: 600 }], 568.95, acumulado), false);
    // Início: a primeira conta sem dinheiro é a que estoura a soma
    const contas = [{ data: '2027-01-01', valor: 500 }, { data: '2026-12-15', valor: 400 }];
    igual(primeiraContaSemDinheiro(contas, 600, null).data, '2027-01-01');
    igual(primeiraContaSemDinheiro(contas, 300, null).data, '2026-12-15');
    igual(primeiraContaSemDinheiro(contas, 600, { '2026-12-20': 300 }), null);
    // Valor do card: da data até o fim da semana dela (12/12/2026 é sábado; 13/12 já é outra semana)
    const semana = [{ data: '2026-12-08', valor: 100 }, { data: '2026-12-10', valor: 40 }, { data: '2026-12-12', valor: 60 }, { data: '2026-12-13', valor: 500 }];
    igual(totalContasAPartirDe(semana, '2026-12-10'), 100);
    igual(totalContasAPartirDe(semana, '2026-12-13'), 500);
    igual(totalContasAPartirDe(contas, '2027-01-01'), 500);
    igual(contasPagarCobertas([], null, null), true);
  });
  teste('InfinitePay — botão do saldo só abre a sessão quando precisa trocar os tokens', () => {
    igual(infinitepaySessaoPrecisaTroca('ok', 'ok'), false);
    igual(infinitepaySessaoPrecisaTroca('ok', null), false);
    igual(infinitepaySessaoPrecisaTroca('ok', 'perto'), true);
    igual(infinitepaySessaoPrecisaTroca('ok', 'vencida'), true);
    igual(infinitepaySessaoPrecisaTroca('sessao_expirada', 'ok'), true);
    igual(infinitepaySessaoPrecisaTroca('sem_sessao', null), true);
  });
  teste('InfinitePay — nova consulta só depois de 5 minutos da última', () => {
    const agora = Date.parse('2026-11-29T12:00:00Z');
    igual(infinitepayPodeConsultar(null, agora), true);
    igual(infinitepayPodeConsultar(agora - 4 * 60 * 1000, agora), false);
    igual(infinitepayPodeConsultar(agora - 5 * 60 * 1000, agora), true);
  });
  teste('Contas a Pagar — contas têm prioridade sobre o devido à gerente', () => {
    // Caso de 08/12: R$ 16,11 + R$ 97,31 a receber cobrem a Internet (R$ 50), mesmo devendo R$ 123,72 à gerente.
    const acumulado = { '2026-12-09': 97.31, '2026-12-12': 97.31 };
    igual(contasPagarCobertas([{ data: '2026-12-10', valor: 50 }], 16.11, acumulado), true);
    // A gerente sai só da sobra, depois do primeiro card.
    igual(calcularSobraContasPagar(round2(50 + 123.72), 16.11, acumulado), 0);
    igual(calcularSobraContasPagar(round2(50 + 20), 16.11, acumulado), 43.42);
  });
  teste('InfinitePay — validade vencida, perto do limite ou com folga', () => {
    const agora = Date.parse('2026-11-28T12:00:00Z');
    const dia = 24 * 60 * 60 * 1000;
    igual(situacaoValidade('2026-11-28T11:00:00Z', agora, 2 * dia), 'vencida');
    igual(situacaoValidade('2026-11-29T12:00:00Z', agora, 2 * dia), 'perto');
    igual(situacaoValidade('2026-12-05T12:00:00Z', agora, 2 * dia), 'ok');
    igual(situacaoValidade(null, agora, 2 * dia), null);
  });
  teste('Interface — atualizar saldo fica ao lado do Sair, fora do bloco do saldo', () => {
    igual(document.querySelector('#view-home .barra-topo .infinitepay-atualizar-botao + #botao-sair') !== null, true);
    igual(document.querySelector('.desktop-acoes > .desktop-atualizar + .avatar-botao + .avatar-menu #botao-sair-desktop') !== null, true);
    igual(document.querySelector('.infinitepay-saldo-botao .infinitepay-atualizar-botao'), null);
  });
  teste('Parcelas — quantidade é limitada a 24', () => igual(limitarQuantidadeParcelas('99'), 24));
  teste('Listas — filtro de período', () => {
    igual(itemNoPeriodo('2026-12-11', 'hoje', '2026-12-11'), true);
    igual(itemNoPeriodo('2026-12-05', 'semana', '2026-12-11'), true);
    igual(itemNoPeriodo('2026-12-04', 'semana', '2026-12-11'), false);
    igual(itemNoPeriodo('2026-11-30', 'mes', '2026-12-11'), false);
    igual(itemNoPeriodo(null, 'tudo', '2026-12-11'), true);
  });
  teste('Vendas — rótulo do dia no gráfico', () => {
    igual(rotuloDiaGrafico(6, 7, '2026-12-11'), 'Hoje');
    igual(rotuloDiaGrafico(5, 7, '2026-12-11'), 'Ontem');
    igual(rotuloDiaGrafico(0, 7, '2026-12-11'), 'Sáb 05');
  });
  teste('Telas vazias — frase do contexto, a mesma o dia todo', () => {
    const manha = new Date(2026, 11, 11, 8);
    const noite = new Date(2026, 11, 11, 22);
    igual(fraseVazia('fiado', manha), fraseVazia('fiado', noite));
    igual(FRASES_VAZIAS.fiado.includes(fraseVazia('fiado', manha)), true);
    igual(estadoVazio('caixa').includes('estado-vazio-alegre'), true);
  });
  teste('Listas — mostram 30 itens e mais 30 a cada fim de rolagem', () => {
    const lista = document.createElement('ul');
    for (let i = 0; i < 70; i += 1) lista.append(document.createElement('li'));
    limitarItensVisiveis(lista, 30);
    igual(lista.querySelectorAll('.item-adiado').length, 40);
    mostrarMaisItens(lista);
    igual(lista.querySelectorAll('.item-adiado').length, 10);
    mostrarItemAdiado(lista.children[69]);
    igual(lista.querySelectorAll('.item-adiado').length, 0);
  });

  const lista = document.getElementById('testes-lista');
  resultados.forEach((resultado) => {
    const item = document.createElement('li');
    item.className = resultado.ok ? 'teste-ok' : 'teste-falhou';
    item.textContent = resultado.ok ? `✓ ${resultado.nome}` : `✕ ${resultado.nome}: ${resultado.erro}`;
    lista.appendChild(item);
  });

  const aprovados = resultados.filter((resultado) => resultado.ok).length;
  const resumo = document.getElementById('testes-resumo');
  resumo.textContent = `${aprovados}/${resultados.length} testes aprovados`;
  resumo.className = `testes-resumo ${aprovados === resultados.length ? 'teste-ok' : 'teste-falhou'}`;
}

if (modoTestes) {
  executarTestes();
} else {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch((erro) => {
        console.warn('Não foi possível preparar o app para uso instalado.', erro);
      });
    });
  }
  checkSession();
}
