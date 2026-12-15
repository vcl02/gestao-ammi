// Extensão do Chrome: ao clicar no ícone, lê os cookies da InfinitePay (inclusive o HttpOnly da
// sessão, que a página não enxerga) e abre o Gestão Ammi com eles no endereço. O app manda para a
// Edge Function, que troca só o cookie do read-token guardado. Não faz nenhuma chamada à InfinitePay.
// O app também pede o cookie sozinho quando a sessão cai (externally_connectable no manifest).
// A "key" do manifest fixa o id da extensão (lncbjkokpogaadlkecmlmoclbdmjjlnj), que o app usa.

// Endereço do Gestão Ammi aberto no Chrome.
const ENDERECO_APP = 'https://vcl02.github.io/gestao-ammi/';
// Origens que podem pedir o cookie (app antigo, front novo no workers.dev e domínio próprio).
const ORIGENS_PERMITIDAS = [
  'https://vcl02.github.io/gestao-ammi/',
  'https://ammi-front.victor-cabrera0209.workers.dev/',
  'https://ammi-loja.com/',
];
const ENDERECO_INFINITEPAY = 'https://app.infinitepay.io/';

// Precisa da permissão em *.infinitepay.io: sem ela o Chrome esconde os cookies do domínio pai
// (ifp_session, ifp_token_exp, __cf_bm), e a InfinitePay recusa o read-token.
// Monta o cabeçalho "a=1; b=2" com os cookies que o navegador mandaria ao read-token.
async function cookieDaInfinitepay() {
  const cookies = await chrome.cookies.getAll({ url: `${ENDERECO_INFINITEPAY}api/session/read-token` });
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

chrome.action.onClicked.addListener(async () => {
  const cookie = await cookieDaInfinitepay();
  // Sem sessão: abre a InfinitePay para entrar; depois é só clicar de novo.
  if (!cookie.includes('ipdashboard_session=')) {
    chrome.tabs.create({ url: ENDERECO_INFINITEPAY });
    return;
  }
  const url = `${ENDERECO_APP}#infinitepay-cookie=${encodeURIComponent(cookie)}`;
  // Reaproveita a aba do app se já estiver aberta (só o endereço muda; o app percebe e salva).
  const [aba] = await chrome.tabs.query({ url: `${ENDERECO_APP}*` });
  if (!aba) {
    chrome.tabs.create({ url });
    return;
  }
  await chrome.tabs.update(aba.id, { url, active: true });
  chrome.windows.update(aba.windowId, { focused: true });
});

// Pedido do app (sessão expirada): responde com o cookie, ou null se não houver sessão na InfinitePay.
// O manifest libera os domínios do app (antigo e novo); aqui só eles recebem o cookie.
chrome.runtime.onMessageExternal.addListener((mensagem, remetente, responder) => {
  if (mensagem?.tipo !== 'cookie-infinitepay' || !ORIGENS_PERMITIDAS.some((origem) => remetente.url?.startsWith(origem))) return false;
  cookieDaInfinitepay().then((cookie) => responder({ cookie: cookie.includes('ipdashboard_session=') ? cookie : null }));
  return true;
});
