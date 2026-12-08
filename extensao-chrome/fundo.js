// Extensão do Chrome: ao clicar no ícone, lê os cookies da InfinitePay (inclusive o HttpOnly da
// sessão, que a página não enxerga) e abre o Gestão Ammi com eles no endereço. O app manda para a
// Edge Function, que troca só o cookie do read-token guardado. Não faz nenhuma chamada à InfinitePay.

// Endereço do Gestão Ammi aberto no Chrome.
const ENDERECO_APP = 'https://vcl02.github.io/gestao-ammi/';
const ENDERECO_INFINITEPAY = 'https://app.infinitepay.io/';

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
  chrome.tabs.create({ url: `${ENDERECO_APP}#infinitepay-cookie=${encodeURIComponent(cookie)}` });
});
