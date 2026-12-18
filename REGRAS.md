# Regras de negócio — Gestão Ammi

Documento de referência das **regras, cálculos e decisões** do sistema.
Não trata de stack, setup ou como rodar — só do que o sistema faz e por quê.
O objetivo é que essas regras não se percam com o tempo, já que boa parte
delas não é óbvia lendo o código e nenhuma está registrada em outro lugar.

Última revisão: 2026-11-29 (Contas a Pagar: semanas fechadas por mês; só o mês atual e o seguinte abertos).

---

## Índice

- [Conceitos gerais](#conceitos-gerais)
- [Saldo da InfinitePay](#saldo-da-infinitepay)
- [Módulo: Caixa Casa](#módulo-caixa-casa)
- [Módulo: Salário](#módulo-salário)
- [Módulo: Contas a Pagar](#módulo-contas-a-pagar)
  - [Conta Mensal (recorrente)](#conta-mensal-recorrente)
  - [Conta Parcelada](#conta-parcelada)
  - [Seleção para soma](#seleção-para-soma)
  - [Pagamento de ocorrências](#pagamento-de-ocorrências)
  - [Pular ocorrência](#pular-ocorrência)
  - [Ajuste de valor](#ajuste-de-valor)
  - [Mudar a data de uma ocorrência](#mudar-a-data-de-uma-ocorrência)
  - [Atrasadas](#atrasadas)
  - [Abatimento do Caixa Casa no aluguel](#abatimento-do-caixa-casa-no-aluguel)
  - [Card do topo: esta semana e a próxima](#card-do-topo-esta-semana-e-a-próxima)
  - [Agrupamento por semana](#agrupamento-por-semana)
- [Blocos independentes: Empréstimo, Cartão de Crédito e Roberta](#blocos-independentes-empréstimo-cartão-de-crédito-e-roberta)
  - [Vencimento de Empréstimo e Cartão nos cards semanais](#vencimento-de-empréstimo-e-cartão-nos-cards-semanais)
  - [Empréstimo](#empréstimo)
  - [Cartão de Crédito](#cartão-de-crédito)
  - [Roberta](#roberta)
- [Módulo: Fiado](#módulo-fiado)
- [Módulo: Estoque](#módulo-estoque)
- [Funcionalidades removidas](#funcionalidades-removidas)
- [Regras transversais](#regras-transversais)
  - [Auditoria do banco](#auditoria-do-banco)
  - [Edição e exclusão de lançamentos](#edição-e-exclusão-de-lançamentos)
  - [Exclusão de conta é em cascata](#exclusão-de-conta-é-em-cascata)
- [Testes de regressão](#testes-de-regressão)
- [Comportamentos conhecidos e limitações](#comportamentos-conhecidos-e-limitações)

---

## Conceitos gerais

### Identificação da empresa

O CNPJ da empresa aparece só como número (`47.154.673/0001-60`, sem o prefixo
"CNPJ"), em negrito e itálico: no desktop, no cabeçalho, antes do sino; no
mobile, abaixo do menu da tela inicial.
É só exibição, sem uso em cálculos. Um clique no CNPJ copia o número (como
aparece, com pontos, barra e traço) e o texto vira *Copiado* em verde por um instante, sem o destaque azul de seleção do navegador.

### Textos da interface

Rótulos, títulos, botões e textos auxiliares usam **iniciais maiúsculas em cada
palavra** (ex.: *Pagos De*, *Próxima Semana*, *3 Devedores*) e o texto mais curto
possível. Valores, datas, nomes e descrições digitados não mudam. Mensagens de
erro e confirmações continuam como frases normais.

### Sinal de automático

Tudo que entra sozinho pela InfinitePay mostra o mesmo **✓ verde** ao lado da
descrição (dica *Automático*), em todos os módulos: no Salário, os lançamentos
com `origem` preenchida (Pix para a gerente, Devolução/Troca, venda do dia,
descontos do extrato como o Metrô); no Fiado, pagamentos que vieram de Pix; nas
Contas a Pagar, ocorrências pagas por saída do extrato ou pelo Pix do Aluguel;
no Empréstimo, os movimentos lidos do extrato. Lançamentos à mão não têm o ✓.

### Integrações entre os módulos

Caixa Casa e Contas a Pagar se comunicam na exibição do primeiro aluguel
aberto, conforme a regra documentada em [Abatimento do Caixa Casa no
aluguel](#abatimento-do-caixa-casa-no-aluguel).

Uma venda registrada no Salário cria apenas a comissão salarial. Ela não
movimenta o Empréstimo, que é controlado manualmente em seu próprio bloco.

Pagar uma conta em Contas a Pagar pode criar lançamentos automáticos: pagar
com o Caixa Casa gera saída no Caixa, e pagar com o Dinheiro Roberta gera
dívida no bloco Roberta. A origem do dinheiro é escolhida em cada pagamento.
Contas a Pagar não cria lançamentos no Salário.

### Dinheiro

- Todo valor é `numeric(12,2)` no banco e sempre **positivo** (`check (valor > 0)`).
  Única exceção: venda do Salário com valor `0`, que marca dia de loja fechada.
- O sinal (entrada/saída) vem do campo `tipo`, nunca do sinal do número.
- Arredondamento sempre a 2 casas, via `Math.round(n * 100) / 100`.
- Entrada do usuário aceita o formato brasileiro (`1.234,56`): o ponto é
  separador de milhar e a vírgula é decimal. A máscara aplica isso enquanto
  a pessoa digita, tratando os dígitos como centavos da direita para a
  esquerda (digitar `12345` resulta em `123,45`).
- **Todo campo de valor usa essa máscara**, inclusive os que abrem em janela:
  valor atual do Empréstimo, `+`/`−` da Roberta, e o
  lápis que edita o valor de uma ocorrência; também a Simulação De Compra de
  Contas e o campo Preço da busca de produtos (13/12). Essas janelas são do próprio app
  (não o `prompt()` do navegador), vêm preenchidas quando há um valor sugerido
  e mostram o erro na própria janela; fechar (×, Esc) cancela sem gravar. Só o
  valor atual do Empréstimo aceita `0,00`. Todas as janelas do app ficam fixas
  e centralizadas na tela visível: abrir ou fechar não rola a página.
- A leitura aceita também o formato com ponto decimal (`77.62`); a regra
  exata está no comentário de `parseMoney`, no `app.js`.

### Datas

- Datas são sempre `YYYY-MM-DD` (string) e "hoje" é sempre o de
  **America/Sao_Paulo**, não o do aparelho. Os motivos estão no comentário de
  `hojeISO`, no `app.js`.
- Exibição é sempre `DD/MM/AAAA`.

### Acesso

Todos os usuários autenticados veem e editam **os mesmos dados**. Não há
separação por usuário, nem papéis/permissões diferentes. Quem tem login vê
tudo. O cadastro público de novos usuários fica desativado no Supabase, e
os logins são criados manualmente. Desde 14/12 há uma segunda barreira: só os
e-mails do Victor e da Isabella passam. Isso vale em dois lugares que precisam
ficar iguais: a função `public.usuario_permitido()` no banco (usada por todas as
policies de `authenticated`; mudar = migration nova no `ammi-db`) e a variável
`AUTH_EMAILS_PERMITIDOS` do backend no Railway (e-mail confirmado e na lista).

A tela de login tem também o botão com o ícone do Google (Supabase Auth, provedor Google ligado no painel do
Supabase). Vale a mesma lista de e-mails: conta Google de fora entra no Supabase mas não vê nenhum dado.
Ao abrir o app, a sessão guardada é conferida no servidor: se o usuário foi apagado (401/403), volta para o login
(sem rede, nada acontece).

A sessão é limitada a **9 horas** (configurado no painel do Supabase, em
*Authentication → Sessions → Time-box user sessions*). Sem esse ajuste, o
Supabase renovaria o token indefinidamente e a sessão nunca expiraria.

Após entrar ou restaurar uma sessão, a tela inicial é a Home. Os quatro
módulos seguem esta ordem (pelo uso, pedido do Victor em 10/12/2026): Fiado,
Caixa Casa, Contas a Pagar (na tela, só **Contas**) e Salário.

- **Celular:** a Home tem os blocos do topo (incluindo *Vendas hoje*) e, como o
  Início do desktop, um card por módulo (2×2, ícone na cor do módulo, nome e o
  mesmo número em destaque do módulo; Contas com o rótulo da semana). O toque no
  card abre o módulo numa tela própria.
- **Visão do Início** (celular e desktop): seletor Blocos / Lista acima dos cards,
  à direita. Lista = um módulo por linha (nome à esquerda, valor à direita). A
  escolha fica salva no aparelho (localStorage `inicioVisao`).
- **Toque longo no card** (celular e desktop, segurando ~0,45 s): abre por cima
  uma prévia com o resumo do módulo (o mesmo bloco do topo dele) e o botão Abrir;
  tocar fora fecha. Toque normal continua abrindo o módulo.
- **Saudação:** acima dos cards, à esquerda do seletor (celular e desktop):
  "Bom Dia / Boa Tarde / Boa Noite, <Nome>" (5h–12h, 12h–18h, resto; horário de
  São Paulo), onde <Nome> é o primeiro nome do e-mail do login (isabella.251200@… vira Isabella;
  sem nome, só o cumprimento), e a data ("Quinta, 10 De Dezembro"). Atualiza a cada minuto.
- **Barrinha nos cards** (Início/Home): linha fina na cor do
  módulo, sem texto. Contas = quanto da semana em destaque já está coberto
  (cheia com Tudo Coberto); Salário = pago hoje ÷ (pago hoje + falta pagar).
  Caixa Casa = total ÷ aluguel em aberto (cheia quando bate); Fiado = quanto os
  devedores já pagaram desde a última vez que cada um ficou quitado ÷ (isso + o
  que devem).
  Some quando não há o que medir.
- **Desktop** (a partir de 900px): um **cabeçalho fixo** em todas as telas, com
  os blocos da InfinitePay (Saldo, Amanhã, Vendas) à esquerda, as **abas**
  (*Início* e os quatro módulos, a atual destacada) no meio e CNPJ, Pendências,
  Atualizar e Sair à direita. O **Início**, sem título, tem um card clicável
  por módulo, em grade 2 × 2 centralizada que ocupa boa parte da tela, sem
  encostar nas bordas, em qualquer tamanho (fonte e espaços acompanham a tela),
  cada um na cor do módulo, com um só valor, sem subtítulo e sem cálculo
  novo (Fiado: total; Caixa Casa: total, o após aluguel fica no módulo;
  Contas: **espelho do número em destaque do módulo** (a primeira semana ainda
  não coberta, já com Saldo, A Receber e sobra descontados), com o rótulo dessa
  semana no título (ex.: "Contas Próxima Semana", "Contas Semana 28/12"; desde
  10/12/2026, a pedido do Victor, para o Início bater sempre com o módulo); com
  todas as semanas cobertas, título "Contas" e
  valor "Tudo Coberto"; Salário: devido). Ao entrar, as listas de Fiado (Pessoas),
  Caixa Casa e Salário (Últimos Lançamentos) já vêm abertas; as de
  Contas vêm fechadas. No módulo Contas do desktop o resumo mostra
  só as semanas, sem o "Pagos De ... No Mês" (que segue no celular), e
  estende a projeção: depois da próxima, as semanas seguintes que têm conta
  (até 26, "Semana DD/MM" (sem ano, celular e PC), com "Em N Semanas" na dica do mouse) lado a lado, numa faixa que se arrasta (ver
  *Faixa arrastável do resumo*). A sobra
  escorre em cascata: o que passar da Próxima Semana cobre Em 2 Semanas, o
  resto cobre a seguinte, e assim por diante, cada uma com a etiqueta
  "−R$ X Da Sobra", ou verde com o check (valor cheio) quando fica toda
  coberta. No desktop a etiqueta fica na mesma linha do rótulo, ao lado dele,
  sem mudar a altura da semana, para os números e rótulos ficarem alinhados;
  o rótulo (ex.: "Próxima Semana") nunca quebra em duas linhas. Nada de emoji: o visual é o do próprio app; a página de Contas usa
  mais da largura da tela para caber mais semanas.
  Clicar num card ou numa aba mostra só aquele módulo como página: título com
  o ícone na cor do módulo, o resumo com os números grandes alinhados à
  esquerda, a lista à esquerda (linhas separadas por traço, sem card em cada
  item) e o formulário, sempre aberto, à direita, acompanhando a rolagem. No
  desktop, o seletor do formulário (Repetir/Dividir/Mensal)
  fica largo no topo do formulário, acima do Valor; no celular segue pequeno
  no canto.

**Números que contam:** nos cards do Início/Home e nos blocos da InfinitePay,
quando o valor muda ele sobe ou desce até o novo (~0,6 s) e os 4 cards do
Início só brilham verde quando zeram (estava maior que zero e chegou a zero ou menos); nas outras mudanças não tem cor. Só nesses elementos de exibição (ninguém lê o texto deles);
desligado para quem pede menos movimento.

**Tema claro/escuro:** chavinha antes do olhinho (Home do celular e cabeçalho do
desktop). Escuro (padrão) = bolinha roxa à direita com a lua; claro = bolinha
amarela à esquerda com o sol, deslizando com animação. Só troca as cores (tokens
do `:root`); a escolha fica salva no aparelho (localStorage `tema`) e é aplicada
no `<head>` antes de pintar, sem piscar.

**Transição entre telas:** abrir um módulo desliza da direita; voltar ao Início
desliza para a direita (View Transitions do navegador). No desktop é só um deslize
curto com esmaecer e o cabeçalho fica parado. Sem suporte ou com menos movimento,
troca direto.

**Puxar para atualizar (celular):** na Home, com a tela no topo, puxar para baixo
desce o logo girando; soltando depois de ~70px aperta o mesmo botão Atualizar (sem
consulta extra à InfinitePay; nada acontece se já estiver atualizando). O logo gira
até o Atualizar terminar. O recarregar nativo do navegador fica desligado na Home.

**Mini gráfico de Vendas:** o bloco Vendas tem a linha das vendas dos últimos 7
dias (soma de `venda_base` do Salário por dia; hoje = líquido da InfinitePay
quando já chegou). Só desenho, sem números; no desktop fica de fundo, apagado. O
olhinho esconde o gráfico.

**Esqueleto:** número ainda carregando ("…") aparece como bloco cinza pulsando
do tamanho de um valor (cards do Início/Home, blocos da InfinitePay e números dos
módulos). Fiado e Caixa Casa começam em "…" em vez de R$ 0,00.

**Confete:** chuva curta de papeizinhos quando algo zera: a barrinha de Contas,
Caixa Casa ou Salário enche (estava incompleta e completou) ou um devedor do
Fiado fica quitado. Só a partir da segunda leitura (nunca ao abrir o app) e
desligado com movimento reduzido. Celular e desktop.

**Vibração (celular):** toque curto ao trocar de tela, nas chavinhas (tema,
olhinho, Blocos/Lista) e ao salvar; toque quando o puxar para atualizar passa do
ponto; dois toques quando aparece erro. Só em tela de toque e onde o navegador
permite (Android sim; iPhone não vibra por site).

**Tremidinha no erro:** quando aparece a mensagem de erro de um formulário
(ids `*-erro`), o formulário treme de leve; campo obrigatório vazio treme e fica
com borda vermelha até ser editado. Vale no celular e no desktop.

**Deslizar para apagar (celular):** arrastar um lançamento do Fiado, Caixa Casa
ou Salário para a esquerda revela "Apagar" em vermelho; passando de ~35% da
largura e soltando, o item sai e aciona o mesmo X (mesmo fluxo de cada módulo).
Em telas de toque o X fica escondido; no desktop continua o X.

**Aviso flutuante (toast):** balãozinho embaixo da tela que some sozinho: "Salvo"
(verde) ao salvar Fiado, Caixa Casa, Contas e Salário; erros em vermelho (no lugar
dos alert). Remover lançamento do Fiado ou do Salário apaga direto e mostra
**Desfazer** por 6 s, que recoloca a mesma linha (Salário não pergunta mais
antes). Caixa Casa e Contas continuam perguntando, porque desfazem pagamentos
ligados.

**Atalhos de teclado:** 1 Fiado, 2 Caixa Casa, 3 Contas, 4 Salário, 5 Estoque, 0 ou Esc Início, N põe o cursor no Valor do formulário aberto. Não valem enquanto se digita num campo ou com janela aberta.

**Busca:** Ctrl+K (ou a lupa ao lado do olhinho) abre uma caixa que procura em todas as listas dos módulos, sem acento; Enter ou toque abre o módulo, rola até o item e ele pisca.

**Calendário de Contas:** primeira lista do módulo Contas; mostra este mês e os dois seguintes numa faixa arrastável. Dia com conta ganha bolinhas (vermelha atrasada, roxa em aberto, verde paga); tocar ou passar o mouse lista as contas do dia abaixo (começa em hoje).

**Hoje no Início:** abaixo dos 4 cards (celular e desktop), chips arrastáveis com o pago à Isabella hoje e as contas que vencem hoje e amanhã (bolinha verde paga, roxa em aberto, vermelha atrasada). Sem nada, some.

**Variação das vendas:** no bloco Vendas, "+12% Vs 7 Dias Antes" (verde; até 11/12 dizia "Vs Semana Passada", que confundia com a % da janela Vendas) ou "−8%" (vermelho; no celular só o número) compara os 7 dias fechados até ontem com os 7 anteriores; hoje fica de fora por estar pela metade. Some sem venda na semana anterior e com o olhinho fechado.

**Avatar do Fiado:** cada pessoa da lista e da faixa de devedores tem um círculo com as iniciais (primeiro e último nome; com um nome só, as duas primeiras letras), com cor fixa calculada pelo nome.

**Meta de vendas do mês:** formulário "Meta De Vendas Do Mês" no Salário, guardada no banco (`vendas_metas`, uma linha por mês, migration 039; vazio remove a do mês). O aparelho guarda só uma cópia para desenhar rápido; meta antiga que só existia no aparelho vai para o banco na primeira leitura. A própria linha do gráfico de Vendas mostra o progresso: forte até a fração vendida no mês (dias do mês até ontem + líquido de hoje, sobre a meta) e apagada no que falta. Sem meta, a linha é toda forte.

**Exportar Mês (CSV):** botão no fim de Salário e de Contas baixa as linhas do mês atual (Salário: lançamentos; Contas: ocorrências do calendário com situação). Separador ";" e vírgula decimal, abre direto no Excel.

**Repetir Último (Salário):** botão acima do Salvar com o último desconto lançado à mão (sem origem automática), ex.: "Repetir Almoço R$ 20,00"; toca e valor, descrição e data (hoje) vão para o formulário, sem salvar.

**Sininho, vence amanhã:** Contas soma "N Contas Vencem Amanhã" (em aberto, vencimento amanhã) às pendências.

**Card Saldo + Amanhã:** no topo (celular e desktop), Saldo e Amanhã ficam juntos num card de 2 linhas (`.infinitepay-card-duplo`), rótulo à esquerda e valor à direita, com um fio entre elas. Os dois botões e suas classes não mudam (a sessão InfinitePay e os valores são lidos por elas); Vendas segue como bloco separado.

**Resumos sem zero:** Caixa Casa esconde Após Aluguel quando ele é zero (fica só o Total); a faixa de dias do Salário pula dias com comissão zero. No celular, Vendas fica centralizado na altura do card Saldo + Amanhã.

**Deslizar entre telas:** no celular, arrastar o dedo para o lado troca de tela; no computador, deslizar dois dedos no touchpad ou as setas ← →. Ordem: Início, Fiado, Caixa Casa, Contas, Salário, Estoque (para no começo e no fim). Não vale começando num campo, numa faixa que rola para o lado ou num item que desliza para apagar.

**Salário negativo em vermelho (15/12):** com saldo negativo (pago adiantado), o valor do Salário fica vermelho no painel e no card do Início, e não há subtítulo "Adiantado" (a linha foi removida). Zero ou positivo nunca é vermelho; dia quitado (saldo zero com comissão) segue verde com check. É só exibição: o cálculo do saldo não muda.

**Fiado, pessoas zeradas:** na lista de pessoas, quem tem crédito com a loja vem primeiro (maior crédito antes), depois quem deve (do maior para o menor); os zerados vão para o fim, em ordem alfabética, com fonte menor e mais apagados.

**Rótulos do Salário:** comissão sem descrição aparece como "Comissão · Venda R$ X".

**Salário quitado:** quando o salário do dia já está todo pago (falta pagar zero), o destaque mostra o salário de hoje em verde com check (o card do Início copia); a faixa de dias começa sempre em Ontem.

**Pendências (sininho):** a lista abre logo abaixo do sino tocado, como notificação (setinha apontando para ele, bolinha na cor do módulo em cada item), sem botão de fechar: fecha tocando de novo no sino, fora da lista, no Esc ou escolhendo um item. No celular ocupa a tela toda, com a setinha de voltar ao lado do título.

**Cores e tema:** toda cor sai das variáveis do topo do style.css, escritas com `light-dark(claro, escuro)`; o tema vem do `color-scheme` do `<html>` (escuro por padrão, `data-tema="claro"` liga o claro). Fundos suaves (`--sucesso-fundo`, `--perigo-fundo`, `--primaria-fundo`, `--neutro-fundo`) derivam das cores. Não escrever cor fixa no CSS. Tema claro com contraste revisto (texto suave, roxo, verde, vermelho e amarelo mais escuros).

**Fiado, crédito no resumo:** a faixa de devedores do resumo começa por quem tem crédito com a loja, com o valor em verde.

**Polimento:** cabeçalho do desktop e barra do topo dos módulos no celular com vidro fosco (translúcido e desfocado, fixo ao rolar); cards e botões afundam de leve ao tocar e os cards sobem ao passar o mouse; valores com dígitos de mesma largura.

**Barra de abas do celular:** fixa no pé da tela (vidro fosco), com Início, Fiado, Caixa Casa, Contas e Salário; a aba da tela atual fica roxa. No desktop as abas seguem no cabeçalho. O título do módulo no celular começa grande e encolhe ao rolar.

**Formulário em folha (celular):** o botão + no canto abre o formulário do módulo subindo de baixo; fecha tocando fora, puxando para baixo, ao salvar ou ao trocar de tela. No PC o formulário continua fixo à direita.

**Menu do avatar e pendências fixas (PC):** no cabeçalho do PC ficam só a lupa, o sino, o Atualizar e o círculo com a inicial; o círculo abre um menu com CNPJ, Tema Claro, Esconder Valores e Sair (fecha tocando fora ou no Esc). Só em monitor grande (1600px ou mais), o Início mostra as pendências numa coluna fixa à direita, a mesma lista do sino.

**Listas que carregam ao rolar:** os lançamentos do Caixa Casa, do Salário e as semanas fechadas de Contas mostram 30 itens; ao rolar até o fim aparecem mais 30. A busca continua achando todos (abre a lista até o achado).

**Telas vazias:** lista sem nada mostra uma carinha sorrindo e uma frase curta do contexto (Fiado, Caixa Casa, Contas, Salário, Pendências; cerca de 30 frases). A frase troca de um dia para o outro e fica a mesma o dia todo. Erros continuam com o texto de erro.

**Toques de apps grandes:** aviso "Salvo"/erro vira uma pílula escura no topo que se expande (estilo iPhone); aberturas com efeito de mola; folha do formulário em duas alturas (metade; puxar para cima abre tela cheia, para baixo volta e depois fecha); gráfico de Vendas mostra dia e valor ao passar o mouse ou o dedo; cada módulo tem um degradê suave da sua cor no topo; o app reabre na última tela e rolagem usadas (salvas no aparelho; `?tela=` e `?testes=1` mandam); risco fino no topo enquanto a InfinitePay responde.

**Atalhos do formulário do Salário:** pílulas "↻ <Descrição> · R$ X" (Repetir) (preenche com o último desconto manual) e "Limpar" (esvazia valor e descrição, data volta para hoje). Tudo que é clicável mostra a mãozinha; desabilitado mostra o cursor de proibido.

**Ícone, tema, filtros e odômetro:** o número de pendências do sino aparece também no ícone do app instalado (Android/PC; no iPhone só se o app tiver notificações permitidas). Sem escolha na chavinha, o tema segue o claro/escuro do sistema; tocar na chavinha salva a escolha no aparelho. Listas de lançamentos do Caixa Casa e do Salário têm pílulas Hoje, 7 Dias, Mês e Tudo (pela data do item). Números dos cards e dos blocos da InfinitePay rolam dígito a dígito (odômetro) quando mudam.

**Prévia ao passar o mouse (PC):** parar o mouse num card do Início mostra, logo abaixo (ou acima, se não couber), o resumo do módulo; segurar o clique continua abrindo a prévia grande.

**Resumo do Caixa Casa:** o Total é sempre o destaque (grande à esquerda, copiado pelo card do Início). Após Aluguel só aparece, menor à direita, quando é maior que zero e diferente do Total; zero ou igual ao Total, fica só o Total. A etiqueta "−R$ X Do Aluguel" saiu.

**Olhinho:** no topo da Home (celular) e no cabeçalho do desktop, o olho
esconde e mostra os valores em dinheiro de todas as telas (viram "R$ ****").
A escolha fica salva no aparelho (localStorage), sem dado nenhum do banco.

**Contas no celular:** a etiqueta *−R$ X Da Sobra* fica **acima** do valor (no
desktop, ao lado do rótulo), e a faixa das semanas seguintes tem um pouco mais
de espaço acima; os itens da faixa ficam alinhados pela base.
Igual ao Fiado e ao Salário, o celular mostra só o número em destaque e a faixa
embaixo: semanas já pagas (verde com check) e o *Pagos De ... No Mês* não
aparecem. Com o destaque em *Esta Semana*, a *Próxima Semana* vira o primeiro
item da faixa (nunca empilhada abaixo do destaque). A faixa começa um pouco
mais para dentro (28px à esquerda). Com tudo pago, as semanas
pagas continuam aparecendo para o resumo não ficar vazio.

**Faixa arrastável do resumo:** as semanas seguintes de Contas (até 13 semanas à frente, uns 3 meses, para caber uma simulação de 30/60/90 dias; até 11/12 eram 8), os devedores
do Fiado e os dias do Salário aparecem **todos**, numa faixa de uma linha que
se arrasta para o lado: com o dedo no celular e segurando o mouse no
computador (a roda do mouse também anda a faixa). Sem barra de rolagem nem
setas; a borda esmaece do lado em que há mais itens. No desktop a faixa fica
ao lado dos valores grandes; no celular, numa linha logo abaixo deles.

**Endereço de cada tela:** a tela aberta fica no endereço, com `?tela=`
(`fiado`, `caixa-casa`, `contas`, `salario`, `estoque`; `gastos`, o nome antigo, ainda abre o Salário; a Home fica sem nada), no celular e
no desktop. Recarregar a página ou abrir esse endereço depois do login volta à
mesma tela, e o Voltar/Avançar do navegador troca de tela. O GitHub Pages
entrega sempre o mesmo `index.html` (não há rota no servidor), por isso a rota é
um parâmetro e não uma pasta; o `#` do endereço fica reservado para o cookie que
a extensão do Chrome manda.

Cada módulo empilha título, saldo, formulário e lista; cada formulário tem a
altura do próprio conteúdo (o Salvar vem logo depois do último campo). Nenhum
painel tem abas grandes: o Fiado troca Venda e
Pagamento por um seletor pequeno ao lado do Valor (como o Repetir/Dividir/Mensal
de Contas a Pagar), e o formulário ocupa também a linha que era das abas.

Em todos os formulários dos painéis a ordem dos campos começa por **Valor** e
**Descrição**; Data (ou Parcelas e datas, em Contas a Pagar) vem depois.

### Pendências

Um **sininho** fica ao lado do Atualizar (na Home do celular e no topo do
desktop). O número vermelho é a soma do que pede ação de alguém; sem nada
pendente, o número some. O toque abre a lista, na ordem dos painéis, e cada
item leva ao módulo:

- **Fiado:** *N Pix Para Conferir*, os Pix que esperam Venda, Não Venda ou Abatimento.
- **Contas:** *N Contas Atrasadas*, ocorrências vencidas antes de hoje e ainda
  não pagas (inclui Empréstimo e Cartão vencidos), e *Empréstimo Sem Data*,
  quando um crédito novo do extrato ainda espera a data.
- **Salário:** *N Dias Sem Pagamento*, os dias do
  [aviso de pagamentos não registrados](#aviso-de-pagamentos-não-registrados);
  o toque abre o aviso em vez de levar ao painel.

Cada módulo atualiza as suas ao carregar; o sininho só lê, não grava nada.

### Aplicação instalável

O sistema pode ser instalado pelo Chrome como aplicativo. A instalação usa o
mesmo endereço e dados da versão web; a interface tenta sempre buscar a versão
publicada mais recente e usa o cache local apenas quando não há conexão. Login
e dados financeiros continuam dependendo do Supabase. O modo instalado não
cria uma base de dados local nem permite registrar alterações offline. Os
ícones instaláveis usam versões quadradas de 192 e 512 px do logo da Ammi; a
versão de 192 px também é usada como favicon no navegador, na tela de login
no ícone da extensão do Chrome e no cabeçalho (à esquerda: no desktop antes
do Saldo, clicável para o Início; no celular, na barra da Home). No celular,
o botão de voltar à Home de cada tela também é o logo (no lugar da casinha). Desde 10/12/2026 o logo é o **Ammi Store**
(elipse roxa com "AMMI STORE"), recortado sem o slogan "Soluções em
embalagens...", que fica ilegível em tamanho de ícone.

A chave usada no frontend é a pública (*anon* / *publishable*) e pode ficar
exposta no código — a proteção real vem das políticas de RLS, que exigem
usuário autenticado com e-mail permitido (`usuario_permitido()`) para qualquer leitura ou escrita.

### Cards do topo dos módulos

Os cards de saldo no topo de Caixa Casa, Contas a Pagar e Fiado
seguem um só padrão visual:

- **Valor em cima, rótulo cinza embaixo**, centralizados.
- O valor principal tem sempre o mesmo tamanho. Quando há um segundo valor
  (Caixa Casa e Contas a Pagar), ele fica ao lado, menor e em cinza.
- Etiquetas de desconto (*−R$ X Do Aluguel*, *−R$ X Do Saldo*) ficam no
  **rodapé** do card, abaixo dos valores. O resumo "pago no mês" de Contas a
  Pagar fica no **topo** do card, acima dos valores.
- Todos os cards têm a mesma altura mínima. Se faltar largura, o segundo
  valor desce inteiro para a linha de baixo; o número nunca quebra no meio.

---

## Saldo da InfinitePay

A Home (mobile) e o topo do desktop mostram o **Saldo InfinitePay** (saldo da conta)
num bloco em destaque. O botão de atualizar fica ao lado esquerdo do Sair, no
mesmo estilo e na cor da marca, e busca de novo sem recarregar a página.
Na tela, os três blocos do topo se chamam **Saldo**, o dia do A receber
(**Amanhã**, ou **Segunda** quando amanhã é sábado ou domingo, no fuso de São
Paulo; feriados não contam) e **Vendas**. Nesta documentação seguem chamados
de Saldo InfinitePay, A receber e Vendas hoje.

- **Quando a InfinitePay é consultada:** ao abrir o app, ao trocar de tela e ao
  voltar para a aba (ou reabrir o app instalado), mas **no máximo uma vez a cada
  5 minutos** (`INFINITEPAY_INTERVALO_MINIMO_MS`), para não ser bloqueado por
  excesso de chamadas. Dentro desse intervalo, a tela usa o que já foi lido. O
  **botão de atualizar** sempre consulta e reinicia a contagem. Sair do app
  zera a contagem. Cada consulta busca o saldo (com A receber e Cartão) e
  sincroniza o Salário (Pix da gerente e vendas). O que o **Atualizar** puxa
  (13/12): saldo, A Receber, fatura do Cartão (se a leitura tiver mais de
  10 min), vendas do dia, extrato (Pix da gerente, Empréstimo, Fiado, Aluguel,
  boletos das Contas), vendas da maquininha (`ip_vendas`), clientes (1x por dia)
  e produtos/categorias (na tela Vendas, na hora; nas outras, só se a última
  releitura tiver mais de 2 h). Fora disso, só chamam a
  InfinitePay ações do próprio usuário: renovar a sessão pela extensão e o aviso de
  pagamentos não registrados. Não há consulta por tempo nem cron.
- **Proteção contra bloqueio:**
  - **Uma chamada por vez:** o app pede o saldo e só depois os Pix e as vendas.
    Na Edge Function, cada chamada à InfinitePay espera a anterior, com pelo
    menos 300 ms entre elas e limite de 15 s cada. Antes, a recarga saía em rajada.
  - **Menos chamadas:** a fatura do Cartão só é pedida de novo quando a última
    leitura boa tem mais de 1 hora; antes disso, usa a guardada. No botão
    **Atualizar** (13/12, pedido do Victor) esse prazo cai para 10 min: no
    máximo 1 chamada a mais por toque. O A receber
    por dia (do check e da sobra) continua com 1 chamada por dia, porque é ele que
    diz o que entra até cada vencimento. Essas chamadas por dia só saem se o
    total vier bom.
  - **JWT reaproveitado:** o token de ~30 min fica guardado e só é renovado com
    menos de 1 minuto de validade, ou uma única vez quando uma API recusa com 401.
  - **Sem insistir:** o read-token nunca é repetido. Com sessão expirada
    (401/403), bloqueio da Cloudflare, limite (429) ou sem sessão, o app para:
    as vendas nem são pedidas e mostram o mesmo erro do saldo.
  - **Limite (429):** aparece *Muitas Consultas, Aguarde*. As consultas
    automáticas ficam pausadas por 10 min, e cada novo 429 dobra a pausa, até
    1 hora. A primeira resposta boa volta ao normal. O botão de atualizar
    continua consultando. Os blocos do topo não ficam clicáveis por isso,
    porque trocar a sessão não resolve um 429.
  - **Mesmo navegador:** todas as chamadas levam o user-agent e os
    `accept-language`/`sec-ch-ua*` do cURL colado (read-token ou balance).
    Antes, sem o cURL do balance, iam sem user-agent.

- **Desconto em Contas a Pagar:** do mesmo jeito que o Caixa Casa abate o
  primeiro aluguel aberto, o Saldo é descontado do **primeiro número** do card
  de Contas a Pagar (o que está em destaque: atrasadas + semana mostrada). No
  rodapé do card, abaixo dos números, uma etiqueta mostra quanto foi descontado
  (*−R$ X Do Saldo*):

  ```
  desconto  = min(max(saldo_infinitepay, 0), primeiro_card)
  exibido   = primeiro_card − desconto
  ```

  O número que fica é quanto a loja ainda precisa vender. Como usa o mesmo
  valor do card, se o card avançou para outra semana, o desconto acompanha.
  Sem saldo disponível (sessão vencida, erro), o card mostra o valor cheio e a
  etiqueta some. O segundo número só muda com o check de contas cobertas
  (abaixo). Não desconta taxas de venda da InfinitePay.
- **A receber:** ao lado do Saldo, no mesmo estilo, um segundo bloco mostra
  quanto a InfinitePay vai depositar **de amanhã até amanhã + 3 dias** (4 dias
  corridos, no fuso de São Paulo); o período não aparece na tela. Se a consulta
  do saldo falhar inteira (sessão expirada, sem sessão, bloqueio, erro), o
  bloco mostra a mesma mensagem em vermelho, em vez de *—*. Os
  4 dias cobrem o pior caso: a venda de sexta cai 3 dias depois. Usa o mesmo
  token do saldo, sem colar nada novo; vem da requisição `payments_overview`
  do painel (`since` = amanhã, `until` = amanhã + 3). O valor é o
  **líquido** do período (`custom.net_amount`), que a API já devolve em reais
  (diferente do `balance`, em centavos). Se a resposta vier em outro formato,
  o bloco mostra *Formato Desconhecido* e a função registra a
  estrutura (só chaves e tipos) no log. Não confirmado: se o `until` inclui o
  último dia. Não entra no desconto de Contas a Pagar, só no check de contas
  cobertas (abaixo). Para esse check, a função também devolve o **acumulado até
  cada dia** (`acumulado`: `since` = amanhã, `until` = o dia, uma requisição por
  dia); se alguma delas falhar, o acumulado não vem e o check não conta com
  dinheiro a receber.
- **Check de contas cobertas:** o primeiro número de Contas a Pagar fica
  **verde, com um ícone de check antes**, mostrando o total cheio da semana (o
  rótulo continua, e a etiqueta *−R$ X Do Saldo* some), quando todas as pendências dele (atrasadas + semana
  mostrada) estão cobertas pelo dinheiro que a loja já tem ou vai receber até
  o vencimento de cada uma. As pendências são somadas em ordem de data, e a
  soma até cada conta precisa caber no disponível naquele dia:

  ```
  disponível(dia) = max(saldo_infinitepay, 0) + acumulado_a_receber(até o dia)
  coberta         = para toda conta: soma das contas até ela ≤ disponível(data dela)
  ```

  O aluguel entra já com o Caixa Casa descontado (ver [Abatimento do Caixa Casa
  no aluguel](#abatimento-do-caixa-casa-no-aluguel)), então ele usa o Caixa e
  completa com o Saldo. Contas vencidas ou de hoje contam só com o saldo; contas
  depois do último dia do A receber contam com o total dele. Sem saldo
  disponível, ele vale zero. Aproximação: se o `until` da API não incluir o
  último dia, o acumulado sai menor que o real, e o check pode deixar de
  aparecer, mas nunca aparece a mais.
- **Número grande na primeira semana pendente:** o tamanho de destaque fica
  só com a primeira semana ainda não coberta (esta, a próxima ou, no
  desktop, uma das seguintes); as cobertas e as demais ficam no tamanho
  menor. Com tudo coberto, nenhuma fica grande. No desktop o destaque de
  Contas é moderado (36px, contra 28px das outras), menor que nos outros módulos.
- **Sobra no segundo número:** com o check ativo, o que sobra do Saldo + todo o
  A receber depois de pagar o primeiro número é descontado do segundo número,
  que ganha abaixo do rótulo a etiqueta *−R$ X Da Sobra*:

  ```
  sobra    = max(max(saldo_infinitepay, 0) + a_receber_total − primeiro_card, 0)
  desconto = min(sobra, segundo_card)
  ```

  `primeiro_card` já tem o aluguel sem o Caixa Casa; a sobra do Caixa Casa não
  entra. Sem o check, o segundo número fica cheio e a etiqueta some. Se a sobra
  cobre o segundo número inteiro, ele também fica verde com o check, com o
  valor cheio e sem etiqueta (nunca "R$ 0,00").
- **Pagamento da gerente na projeção:** as contas têm prioridade sobre o
  salário. O que está devido à gerente agora (o valor grande do painel
  [Salário](#painel-salário), só se positivo) **não** entra no
  check de cobertas nem na etiqueta *−R$ X Do Saldo*; só sai da sobra, depois
  do primeiro número (`primeiro_card + devido`), antes de descontar o segundo.
  Ele não aparece somado nos números dos cards. Adiantamento (devido negativo)
  não conta. Até 08/12 ele saía do Saldo antes das contas (pedido do Victor
  para inverter).
- **Validade da sessão:** abaixo do saldo, só aparece quando a sessão vence em
  até 3 dias (amarelo) ou já venceu (vermelho); usa a data que vence primeiro
  entre `ifp_token_exp` e o `ipdashboard_session`. A janela da sessão lista as
  duas (verde com mais de 3 dias) e a do JWT (que renova sozinho; amarelo a
  menos de 5 minutos).
- **Nova tentativa:** se o Saldo, o A receber ou as vendas falharem por rede ou
  erro do servidor (5xx), a consulta é repetida uma única vez, 3 segundos
  depois, só para o que faltou. Sessão expirada, bloqueio, 429, outros 4xx e
  sem sessão não são repetidos. Ao salvar a sessão, as vendas e os
  Pix são buscados logo em seguida (o saldo já vem do próprio salvar).

A InfinitePay não tem API pública para isso. A Edge Function
`infinitepay-saldo` reproduz as requisições do painel web: a do `read-token`
(com o cookie de sessão) gera um token de leitura de ~30 min, guardado em
cache no servidor, e a do `balance` usa esse token como Bearer. O saldo
exibido é o campo `free` do `balance`, que corresponde ao *Seu saldo* do painel;
a API devolve em centavos e a função converte para reais.

- **Atualizar a sessão:** os blocos do topo (Saldo, A receber e Vendas hoje)
  só são clicáveis quando é preciso trocar os tokens: a consulta deu errado (sessão expirada, sem sessão, bloqueio, erro)
  ou a sessão vence em até 3 dias. Com a sessão em dia, eles são só leitura.
  Tocar abre a janela *Sessão InfinitePay*, que mostra só o problema (sem o
  saldo), as validades e o botão *Renovar Pela Extensão*. **Não existe mais colar
  cURL** (14/12/2026): a sessão é só o cookie que a extensão do Chrome lê, e
  quem a guarda é o backend .NET (`POST /infinitepay/sessao`, cifrada).
- **Extensão do Chrome (`extensao-chrome/`):** atalho para não usar o DevTools.
  Clicar no ícone lê os cookies de `app.infinitepay.io` pela API do Chrome (o
  `ipdashboard_session` é HttpOnly: favorito ou script na página não o
  enxergam; a permissão cobre `*.infinitepay.io`, senão os cookies do domínio
  pai, como `ifp_session` e `ifp_token_exp`, ficam de fora) e abre o app com `#infinitepay-cookie=…` no endereço, reaproveitando
  a aba do app se ela já estiver aberta. Ao entrar (ou, já logado, quando o
  endereço muda), o app tira o cookie do endereço, segura a consulta automática, trava a tela (blur e *Atualizando Sessão*) e entrega o cookie ao backend,
  que troca só o cookie guardado (o modelo do read-token fica em
  `ip_sessao_backend.modelo`). Sem `ipdashboard_session`, a extensão
  abre a InfinitePay para entrar. A extensão não chama a InfinitePay. Se der errado, a
  janela *Sessão InfinitePay* abre com o motivo.
- **Renovação automática:** quando a consulta do saldo volta *Sessão Expirada*,
  o app pede o cookie direto à extensão (`externally_connectable`, id fixo pela
  `key` do manifest; a extensão só responde a páginas sob o endereço do app) e salva como no clique, com a tela travada. Uma tentativa
  só por carregamento da página, para não arriscar bloqueio. Sem a extensão ou
  sem login na InfinitePay no Chrome, fica a janela de sempre.
  O botão roxo de atualizar, com o Saldo em *Sessão Expirada*, pede o cookie à
  extensão em vez de repetir o saldo (que daria o mesmo 401): no máximo uma vez
  a cada 30 s e nunca durante a pausa do 429. Sem cookie, consulta como sempre.
  Com a sessão caída no Saldo, o bloco Vendas fica vermelho na mesma hora.
- **Sigilo:** o cookie e o token ficam cifrados em `ip_sessao_backend`, que o app
  não consegue ler (RLS sem policy para os usuários). O backend devolve só o
  saldo e as datas.
- **Expiração:** a sessão da InfinitePay dura cerca de 7 a 14 dias. Quando ela
  recusa o cookie, o lugar do saldo mostra em vermelho *Sessão Expirada* e o app
  pede o cookie à extensão. Outros avisos possíveis: sem sessão, bloqueio pela
  Cloudflare, resposta em formato desconhecido ou erro na consulta.

---

## Módulo: Caixa Casa

Controla o dinheiro retirado do caixa da loja e guardado fisicamente em casa.

### Lançamentos

Cada lançamento é `entrada` ou `saida`, com valor, data e descrição.

O formulário é um só. O tipo é escolhido no botão à esquerda do campo Valor:
cada toque alterna entre **+ verde (entrada)** e **− vermelho (saída)**. Abre
em entrada e mantém o último tipo escolhido depois de salvar.

| Campo | Regra |
|---|---|
| `valor` | Obrigatório, maior que zero |
| `data` | Obrigatória, default = hoje |
| `descricao` | **Obrigatória em saídas**, opcional em entradas |

A descrição é obrigatória só para saídas porque a intenção é sempre saber
para onde o dinheiro foi. Entrada sem descrição é aceitável (é só dinheiro
entrando), e nesse caso a lista exibe "Entrada" como rótulo.

### Descrições pré-preenchidas

Ao alternar o tipo, o campo de descrição é **sobrescrito**:

- Entrada → preenchido com `Suprimento`
- Saída → fica vazio, com o placeholder `Sangria` como sugestão

O campo continua editável — o padrão é só para economizar digitação, não uma
categoria fixa. Como a descrição é obrigatória na saída, o placeholder não é
gravado: é preciso digitar.

Atenção: alternar o tipo sobrescreve o que já estava digitado no campo.

### Sem duplicação para o Salário neste formulário

O formulário do Caixa Casa grava apenas no próprio Caixa. A antiga opção
"Duplicar no Salário" foi removida.

### Saldo

```
saldo = Σ(entradas) − Σ(saídas)
```

Calculado sobre **todo o histórico** de lançamentos. Só a lista exibe os 50
mais recentes; o saldo não depende desse limite.

Saldo negativo é exibido em vermelho. Não há bloqueio para saldo negativo —
o sistema registra o que aconteceu, não impede lançamentos.

O card mostra dois valores:

- **Total** — valor principal (em destaque), o saldo original sem o
  abatimento do aluguel; é o mesmo valor do card no Início.
- **Após Aluguel** — valor secundário, calculado como
  `max(saldo − primeiro aluguel aberto, 0)`. Só aparece quando é maior que
  zero e diferente do Total.

O aluguel usado nessa projeção segue a mesma definição de primeiro aluguel
aberto do módulo Contas a Pagar. O cálculo não cria saída no Caixa Casa.

---

## Módulo: Salário

Registra a remuneração da gerente: comissão sobre as vendas do dia e o
pagamento feito a ela. Os lançamentos ficam em `salario_lancamentos`. Tudo
acontece no painel **Salário** (já foi Salário, Pagamento e Salário, de volta a Salário em 10/12/2026; o badge *Salário hoje*
do topo saiu em 29/11/2026) e no aviso de pagamentos não registrados. Desde
29/11/2026, as vendas do dia e os Pix para a gerente entram **sozinhos**, lidos
da InfinitePay (veja [Pagamentos e vendas automáticos](#pagamentos-e-vendas-automáticos)).

### Comissão

```
comissão = valor_da_venda × 0,15
```

O percentual é fixo em **15%** (`PERCENTUAL_COMISSAO`), definido no código.
Até 2026-11-15 era 25%; vendas lançadas antes disso mantêm a comissão de 25%
já gravada.

#### Teto mensal de R$ 800

A comissão somada de um mês nunca passa de **R$ 800** (`TETO_COMISSAO_MES`),
valor definido a partir dos custos mensais da Isabella (~R$ 593: unha, cílios,
Senac e almoços) mais uma folga para ela. Ao registrar uma venda, o sistema busca
no banco a comissão já gravada no **mês da data da venda** e grava:

```
comissão = mínimo(15% da venda, R$ 800 − comissão já gravada no mês)
```

Batido o teto, as vendas seguintes daquele mês são registradas com comissão
`R$ 0,00` (o valor vendido continua em `venda_base`). Vale para o painel
Pagamento e para os dias do aviso de pagamentos não registrados.

O teto vale para vendas com data a partir de **01/12/2026**
(`TETO_COMISSAO_INICIO`). Vendas de novembro/2026 ou antes têm 15% sem limite:
novembro começou com comissão de 25% e, contando essas comissões, o teto já
estava praticamente batido no dia 20.
Não há como alterar pela interface — mudar exige editar o código.

### Painel Salário

- **Valor grande** (sem rótulo embaixo): o que está **devido agora**, o saldo
  da gerente em todo o histórico (`Σ comissões − Σ pagamentos`). Negativo, em
  vermelho, quando há pagamento adiantado, que desconta das próximas comissões.
  Um pagamento parcial deixa o resto no saldo (ex.: comissão de R$ 13,20, Pix de
  R$ 13,00 → R$ 0,20).
- **Desktop, ao lado do valor grande:** o salário (comissão) de cada dia, do
  mais recente para trás, **a partir de Ontem** (*Ontem*, depois *DD/MM*; o dia de
  hoje, ainda correndo, não aparece), lado a lado como as
  semanas de Contas, na faixa arrastável (no celular, numa linha abaixo).
- **Sem linha de "Pago Hoje"** embaixo (Victor, 10/12): o valor grande já é o
  que falta pagar, o mesmo do card do Início.
  Embaixo, só quando a gerente devolveu algo hoje: *Devolvido Hoje: R$ X*
  (soma das devoluções com data de hoje).
- **Aviso vermelho:** só quando a leitura da InfinitePay falha, com a mesma
  mensagem curta e a mesma cor do Saldo e do A receber (ex.: *Sessão
  Expirada*), sem repetir quando o Pix e as vendas falham pelo
  mesmo motivo. Nesse caso o valor grande mostra o que
  já está gravado.
- **Formulário (manual):** para pagamento ou desconto que **não** foi Pix
  (almoço, metrô...). **Valor** (vem vazio), **Data** (vem hoje) e
  **Descrição** (vem `Almoço`; vazia grava `Almoço`). **Salvar** grava só
  o pagamento, com valor maior que zero. Não grava venda.
- **Últimos Lançamentos:** os 50 mais recentes, com lixeira para excluir. Os
  Pix automáticos aparecem com a descrição `Pagamento`; a venda automática, com
  `Vendas do dia` (ou `Loja fechada`).

### Pagamentos e vendas automáticos

Em cada consulta à InfinitePay (veja *Quando a InfinitePay é
consultada* em [Saldo da InfinitePay](#saldo-da-infinitepay)), o app sincroniza o
Salário com a InfinitePay (uma sincronização por vez):

- **Quem lê o extrato:** o backend .NET (`POST /extrato/sincronizar` e um job a
  cada 10 min), desde 14/12/2026 (migration 064, `ip_sincronizacao.dono =
  'backend'` na linha `ip_extrato`). Ele grava só as linhas automáticas (origem
  `pix:`/`extrato:`) e devolve ao app o formato da antiga ação `pagamentos_pix`
  da Edge Function, que foi removida (passo 6 da migração). Voltar à Edge exige
  reverter esse PR.
- **Pix para a gerente:** o backend lê a 1ª página
  do extrato (`cloudwalk-statement-api …/api/statements?limit=100`, os 100
  movimentos mais recentes) e grava como **pagamento** cada Pix com
  `direction = out`, `type = Pix` e título *Pix Isabella Rodrigues de Barros*
  (sem diferenciar acento ou maiúsculas), na data do Pix em São Paulo, com valor
  `rawAmount / 100`. Movimentos `striked` (suposição: cancelados) ficam de fora.
  **Pix recebidos dela** a partir de 29/11/2026 14:45 (`PIX_DEVOLUCAO_DESDE`)
  viram **devolução** (`tipo = devolucao`, descrição *Devolução*, migration
  029): somam ao devido, como a venda, mas não são comissão. É assim que um
  pagamento a mais (saldo negativo) volta a zero quando ela devolve. Os
  recebidos antes disso continuam ignorados.
- **Troca:** quando o Pix dela é troca de dinheiro (ela passa um Pix à loja em
  troca de dinheiro vivo, ou repassa algo recebido na conta dela), o seletor
  *Devolução | Troca* da lista (o atual fica marcado em roxo) muda o lançamento
  para `tipo = troca` (migration 034): aparece como *Troca*, sem sinal, e não
  entra no devido. Tocar em *Devolução* volta atrás. O seletor só aparece até 7 dias depois da data do Pix; depois a escolha
  fica travada. Só para Pix recebidos dela (origem `pix:`); a sincronização não desfaz
  a escolha, porque só grava Pix que ainda não estão na tabela (decisão de
  08/12/2026).
- **Descontos pelo extrato (De/Para):** a mesma leitura grava como
  **pagamento** cada saída cujo título está na tabela
  `salario_descontos_extrato` (migration 036), com a descrição de lá e origem
  `extrato:<id do extrato>`, só para saídas a partir do `desde` da linha. Hoje:
  *PRODATA* → *Metrô* (recarga do metrô da gerente), desde 08/12/2026. Sem tela:
  o Victor informa e o nome é gravado direto no banco.
- **Pix dela não é venda:** todo Pix recebido da gerente, devolução ou troca,
  sai do líquido do dia como os da AMMI (ver abaixo), porque a InfinitePay
  conta Pix recebido nas vendas (08/12/2026).
- **Só Pix a partir de 29/11/2026 11:58** (`PIX_GERENTE_DESDE`): os anteriores
  já tinham sido lançados à mão, nem sempre com o mesmo valor ou data do Pix,
  então não são comparados um a um.
- **Sem duplicar:** cada linha automática guarda a origem em `origem`
  (`pix:<id do extrato>`, `extrato:<id do extrato>` ou `vendas:AAAA-MM-DD`), com índice único (migration
  025). Lançamentos manuais ficam com `origem` nula.
- **Venda do dia:** uma linha só por dia (`vendas:AAAA-MM-DD`), atualizada a
  cada sincronização: `venda_base` = líquido do dia − vendas lançadas à mão
  naquele dia, e a comissão com o teto do mês. São sincronizados do último dia
  com venda automática (refeito, pode ter vendido mais) ou do dia seguinte à
  última venda manual até hoje, no máximo os últimos 14 dias. Dia passado sem
  venda vira `Loja fechada` (R$ 0,00); hoje sem venda ainda não grava nada.
  **Quem grava** (migration 066): a linha `salario_vendas_dia` de
  `ip_sincronizacao`. Com `dono = 'edge'`, o app grava, como sempre. Com
  `dono = 'backend'` (só faz sentido com o backend também dono do
  `ip_extrato`), o backend .NET grava as mesmas linhas com as mesmas contas
  (no Atualizar, pedido `{ vendas: true }`, e no job de 10 min) e devolve
  `vendas_do_dia` (`{ estado, liquido }` de hoje) para o bloco Vendas; o app
  não grava. O backend só pode atualizar linhas `vendas:%` (policy).
- **Pix que não são venda:** Pix recebidos dos nomes da tabela
  **`vendas_pagadores`** com `venda = false` (migration 055: **AMMI PLASTICOS
  LTDA**) e da gerente (título *Pix <nome>* no extrato, `direction = in`;
  também aceita o nome sem "LTDA", com sufixo, como *… LTDA ME*, e com CNPJ
  antes do nome) não contam. Para incluir outro pagador basta uma linha nessa
  tabela. No Histórico da tela Vendas, a venda Pix de fora do app com esse
  comprador também some. Com `venda = true` e `descricao`, o Pix conta como venda
  e, como a InfinitePay **não** o conta (13/12: não veio na lista de vendas nem
  no total do dia), a leitura do extrato devolve esses Pix por dia
  (`extras_das_vendas`, sem os que já estiverem em `ip_vendas` com o mesmo
  valor a até 3 min) e o app **soma** ao líquido do dia (Vendas, gráfico,
  Salário). Se vier na lista de vendas, aparece no Histórico com essa descrição
  (13/12: **AMMI SHADAY EMBALAGENS LTDA**, como aparece no extrato a conta do
  Victor no Mercado Pago → "Boleto CONDOMINIO PACO
  IMPERIAL - Sacos de lixo", sem produtos; conta no dia em que o Pix entra, não
  no da emissão do boleto). **Venda de outro dia** (13/12, migration 056): um
  Pix com linha em `vendas_pix_data` (id do extrato → `data_venda`) sai do dia
  em que caiu (entra em `fora_das_vendas`) e a venda vai para `data_venda` por
  uma linha à mão no Salário (origem `pix-data:<id>`). Tabela vazia: o uso
  para o boleto de 02/12 foi desfeito no mesmo dia (Victor preferiu contar em
  13/12); regra geral de boleto fica para depois. AMMI PLASTICOS (decisão de 29/11/2026, reforçada em
  08/12/2026: é troca de dinheiro vivo por Pix, só mexe no Saldo). A mesma
  leitura do extrato devolve o total deles por dia (`fora_das_vendas`), e o app
  tira esse valor do líquido antes do `venda_base`, do *Vendas hoje* e das
  vendas do aviso de dia esquecido (com a última leitura do extrato), nunca
  abaixo de zero. **Suposição:** esses Pix entram no líquido do `sales-index`. Venda para
  a AMMI paga de outro jeito (cartão) não é reconhecida. Sem o extrato (falhou),
  as vendas não são gravadas nessa sincronização. Dias que já não são
  sincronizados (antes do último dia automático) não são recalculados sozinhos.
  Também saem os Pix de cliente marcados **Não Venda** no Fiado
  (`fiado_pix_pendentes.situacao = 'nao_venda'`, migration 038), somados ao
  `fora_das_vendas` do dia deles; o desconto entra na próxima leitura da
  InfinitePay (o botão pede uma, respeitando o intervalo mínimo entre consultas).
- **Limite do extrato:** só a 1ª página é lida (o parâmetro da página seguinte
  não é conhecido). Se o app ficar sem abrir por mais tempo do que esses 100
  movimentos cobrem (uns 12 dias em nov/2026), um Pix mais antigo fica de fora.

### Vendas da InfinitePay

- Vem da requisição `sales-index/v1/sales/counted` do painel, com o mesmo
  token do saldo (backend .NET, `POST /infinitepay/vendas/dia`; antes era a ação
  `vendas` da Edge Function, mesma resposta). O dia vai
  de 00:00 a 23:59:59,999 de São Paulo, convertido para UTC
  (28/11 → `2026-11-28T03:00:00.000Z` a `2026-11-29T02:59:59.999Z`).
- Líquido = soma de `statuses[].net_amount` (centavos) dos status `paid` e
  `approved`; bate com o *Valor líquido* do painel (R$ 407,23 em 28/11/2026).
  Inclui o que foi registrado como dinheiro na maquininha (`paid`). Vendas em
  dinheiro não registradas na InfinitePay não aparecem, **exceto as do carrinho**
  (tela Vendas, forma Dinheiro, Paga): desde 13/12 (decisão do Victor) elas somam
  ao líquido do dia no app (bloco Vendas, gráfico, venda automática do Salário e
  aviso de dia esquecido), sem precisar lançar na maquininha. Se também forem
  lançadas na maquininha como dinheiro (mesmo valor, até 60 min de diferença),
  contam uma vez só e a da maquininha some do Histórico. Canceladas não contam. Outros status (ex.:
  estorno) ficam fora da soma.
- O mesmo líquido de hoje aparece no topo, no bloco **Vendas hoje**, ao lado
  do Saldo InfinitePay e do A receber (lido na sincronização do Salário).

### Sem movimento no Empréstimo ao registrar uma venda

Registrar uma venda grava somente a comissão da gerente. O valor da venda
não é usado para reduzir nenhum Empréstimo. Os movimentos do Empréstimo são
registrados manualmente em seu bloco próprio.

### Aviso de pagamentos não registrados

Roda depois da sincronização automática, então só sobra dia que ela não
conseguiu preencher (sessão vencida ou mais de 14 dias atrás).
Desde a data da primeira venda registrada, o sistema verifica todos os dias
até **ontem**, exceto domingos. O dia em andamento nunca é avisado, pois ele
ainda pode ser registrado. Os demais dias sem venda entram no
[sininho](#pendências) como *N Dias Sem Pagamento*; o modal *Pagamentos Não
Registrados* não abre sozinho: abre ao tocar nesse item, começando pelo dia
mais antigo.

Para cada dia, o modal busca sozinho o líquido daquele dia na InfinitePay e
mostra *Vendas R$ X · Salário R$ Y*, com o campo **Pagamento** pré-preenchido
com o salário (editável, como no painel Salário). O botão *Registrar Pagamento —
R$ Y* grava a venda e o pagamento daquele dia e avança para o próximo, em ordem
cronológica. Com pagamento `0`, o botão diz *Registrar Sem Pagamento* e grava
só a venda.

Dia sem nenhuma venda na InfinitePay: o botão diz *Registrar Loja Fechada* e
grava uma venda de valor e comissão `R$ 0,00`, com a descrição `Loja fechada`,
sem pagamento. O dia deixa de ser cobrado nas próximas sessões. O banco aceita
valor `0` somente em vendas (migration 017).

Se a consulta falhar (sessão vencida, erro), o modal mostra a mensagem e o
botão vira *Buscar De Novo*. Nada é gravado sem o clique. O modal pode ser
fechado sem registrar todos os dias; os que faltam continuam no sininho.

---

## Módulo: Contas a Pagar

Controla contas futuras. Diferente dos outros dois módulos, aqui não se
registra o que já aconteceu — se registra o que **vai** acontecer, e depois
marca-se o que foi pago.

### Princípio central: regra vs. ocorrência

Esta é a decisão de arquitetura mais importante do módulo, e a que menos se
deduz olhando a tela:

> **Ocorrências futuras não são gravadas no banco.** O banco guarda a *regra*
> (ou a lista de parcelas); as datas concretas são calculadas em memória,
> toda vez que a tela carrega.

Por isso uma conta mensal "sem fim" não gera linhas infinitas — ela é uma
linha só, e a lista de datas é derivada dela.

Tudo que é **exceção** à regra (pular, pagar, ajustar valor, mudar data) vive em tabelas
auxiliares separadas, indexadas por `(conta_id, data)`. A regra original
nunca é alterada por essas ações. O modelo é inspirado no `EXDATE` do
iCalendar, onde a recorrência é uma regra e as exceções são uma lista à parte.

### Os dois tipos de conta

Uma conta é **`recorrente`** (exibida como "Mensal") ou **`parcelado`**.
São mutuamente exclusivos e o banco garante isso por constraint:

| Campo | `recorrente` | `parcelado` |
|---|---|---|
| `valor` | Obrigatório | **Sempre nulo** |
| `dia_vencimento` | Obrigatório (1–31) | **Sempre nulo** |
| `data_inicio` | Data escolhida | Menor data entre as parcelas |
| Datas das ocorrências | Calculadas da regra | Linhas em `contas_pagar_parcelas` |
| Onde mora o valor | `contas_pagar.valor` | `contas_pagar_parcelas.valor` |

---

### Conta Mensal (recorrente)

Repete todo mês no mesmo dia, **sem data de fim**. Não existe recorrência
mensal com prazo — para isso, use Parcelado.

#### Dia do vencimento é derivado, não digitado

O `dia_vencimento` é extraído do dia da data informada em "Data". Escolher
15/03 cria uma conta que vence todo dia 15. Não existe campo separado para
o dia — ele existiria apenas para poder divergir da data, o que seria
contraditório.

#### Meses que não têm o dia

Um `dia_vencimento` de 31 é **ancorado no último dia do mês**: vira 30 em
abril e 28 (ou 29) em fevereiro. A conta continua com dia 31; só a ocorrência
é reduzida (detalhe no comentário de `montarDataOcorrencia`).

#### Quantas ocorrências aparecem

A lista mostra, por conta:

- **Todas** as ocorrências vencidas, pagas ou não (sem limite, desde `data_inicio`)
- As **3 próximas** a partir de hoje (inclusive)

O limite de 3 é sobre as futuras, não sobre o total. Uma conta com 5 meses
de atraso mostra 5 atrasadas + 3 futuras = 8 linhas; as ocorrências já
quitadas também permanecem no respectivo grupo semanal como histórico.

Uma ocorrência já paga **continua aparecendo** (com o checkbox marcado),
inclusive depois do vencimento, e ocupa uma das 3 vagas quando for futura.
Isso é intencional: preserva o histórico do valor ajustado e permite
desmarcar um pagamento feito por engano direto na lista, sem precisar
procurar em outro lugar.

---

### Conta Parcelada

Um número fixo de parcelas com **datas escolhidas manualmente, uma a uma**.
Não há padrão de recorrência: 3 parcelas podem ser 01/01, 15/01 e 01/03.

Isso existe porque nem toda conta parcelada segue um ritmo previsível —
forçá-las num modelo de recorrência exigiria exceções demais.

#### Fluxo

No formulário não há abas: o tipo sai do seletor **Repetir / Dividir /
Mensal** ao lado do Valor (padrão: Mensal). Repetir e Dividir criam conta
Parcelada; Mensal cria conta Mensal (recorrente), com o campo Parcelas travado
em **∞** (só exibição: a conta Mensal não tem fim) e um único campo Data.

Informa-se a quantidade de parcelas, e o formulário gera esse número de
campos de data para preencher. **Limite: 24 parcelas.** Reduzir a
quantidade remove os campos do fim; aumentar acrescenta campos vazios.

`data_inicio` da conta é preenchida automaticamente com a **menor** data
entre as parcelas (não a primeira digitada — a cronologicamente menor).

#### Repetir vs. Dividir

O switch ao lado do campo Valor define como interpretar o número digitado:

**Repetir** — o valor é de **cada** parcela.
```
3 parcelas, valor 100  →  100, 100, 100   (total 300)
```

**Dividir** — o valor é o **total**, rateado entre as parcelas.
```
3 parcelas, valor 100  →  33,33, 33,33, 33,34   (total 100)
```

Na divisão, a diferença de centavos vai para a última parcela, para a soma
bater exatamente com o total (veja `calcularValoresParcelas`).

O modo escolhido **não é gravado**. Após o cálculo, o banco só guarda o
valor final de cada parcela — não há como saber depois se foi repetido ou
dividido, nem "recalcular" alterando o total.

---

**Fechar janelas tocando fora:** toda janela (Vendas, Simular Compra, valor,
pagamento, sessão etc.) fecha ao tocar no fundo escurecido, além do X; fechar
assim é o mesmo que cancelar. Só a de *Atualizando Sessão* não fecha. A janela
*Vendas* não tem X (pedido do Victor em 11/12): fecha só tocando fora ou no Esc.

### Detalhamento De Vendas

Tocar no bloco **Vendas** do topo (com a sessão em dia; com a sessão vencida ele
continua abrindo a troca de sessão) abre a janela *Vendas*, só leitura:

- **Média Por Dia** (últimas 4 semanas, a mesma da Previsão de Contas) num
  gráfico de 7 barras, Dom a Sáb, com o valor sem centavos; o dia de hoje em roxo.
- **Semanas** de domingo a sábado, das 3 à frente até 8 para trás (mais nova em
  cima; Esta Semana aberta). Cada linha tem um mini gráfico dos 7 dias (barra
  tracejada = previsão), o total e a variação contra a semana de baixo, só nos
  dias já vendidos (na semana atual, domingo até hoje contra os mesmos dias da
  anterior); semana prevista não tem %. No celular (até 480px) o mini gráfico some.
- Abrir uma semana mostra cada dia com uma barra proporcional ao **maior dia** da
  janela, o valor e a % contra o **mesmo dia da semana anterior** (ex.: "−14% Vs
  04/12"; verde acima, vermelho abaixo), em todas as semanas. Sem venda naquele dia
  (R$ 0,00) ou sem semana anterior na janela, não há %. A média fica só na
  previsão (pedido do Victor em 11/12: % sem comparar com média). Semana atual
  "+133% Vs Passada", antigas "Vs Anterior"; a dica do mouse mostra o valor do dia
  comparado e a da barra o maior dia. Dia até ontem =
  vendido (`venda_base` do Salário); hoje = líquido da InfinitePay (ou o
  registrado); depois de hoje = média, marcado *Previsão*.
- A janela é mais larga que as outras (até 640px) e não rola para o lado.

### Previsão e Simulação De Compra

**Previsão** (sempre ativa): um badge **em cima de cada semana do resumo** de
Contas (os dois cards e a faixa) mostra quanto deve **sobrar** (*Previsão +R$ X*,
verde) ou **faltar** (*Previsão −R$ X*, vermelho; até 11/12 era "Sobra/Falta R$ X", que
confundia com a etiqueta "−R$ X Da Sobra") ao fim daquela semana (domingo a
sábado), acumulando de uma semana para a outra. Passar o mouse mostra as vendas
e contas da semana. Calculada até 15 semanas à frente; semana além disso fica
sem badge. Até 11/12 era uma lista "Previsão" (trocada a pedido do Victor):

```
media(dia da semana) = soma das vendas desse dia nas últimas 4 semanas ÷ 4   (dia sem venda = 0)
inicio               = max(saldo, 0) + todo o A Receber − devido à gerente (se positivo)
resultado(semana)    = resultado anterior (ou inicio) + vendas_esperadas × 0,85 − contas da semana
```

- Vendas esperadas = soma das médias dos dias **de amanhã em diante** (hoje não
  entra: já está em andamento). Base = `venda_base` das vendas do Salário (a
  mesma do gráfico); os 15% são o salário da gerente.
- Contas = toda pendência em aberto de Contas (com Cartão, Empréstimo, Roberta e
  o aluguel já sem o Caixa Casa). As atrasadas entram na primeira semana.
- Sem saldo (sessão vencida), ele vale zero e a previsão sai menor.
- É estimativa: não usa a data em que a InfinitePay deposita cada venda.

**Simulação De Compra:** botão *Simular Compra* abre a janela com **Valor Total**
e **Prazos**: números são dias a partir de hoje (`15 30 45`), e `DD/MM` ou
`DD/MM/AAAA` são datas (DD/MM que já passou vai para o ano seguinte). Os boletos
são divididos igual (centavos na última) e cada data e valor pode ser editado.

- Fica **no banco**, separada das contas reais: tabela `contas_simulacao`
  (migration 040), uma linha só (`ligada`, `parcelas` em JSON), igual em todo
  aparelho, até Descartar (com Desfazer), que apaga a linha. Nada dela entra em
  `contas_pagar`. Uma simulação por vez. O aparelho guarda uma cópia
  (`localStorage`, `simulacaoCompra`) só para desenhar antes do banco responder;
  uma simulação que existia só no aparelho (antes de 11/12) sobe para o banco na
  primeira carga. Sem a tabela, funciona só no aparelho.
- Ligada, os boletos ("Compra 1/3", tracejados, etiqueta *Simulação*, sem
  checkbox) entram nas semanas das Ocorrências, nos cards de Contas, na
  cobertura e na Previsão. Não entram no sininho, no calendário nem no CSV.
- A faixa *Simulação · R$ 2.500,00 · 3 Boletos* no topo das listas de Contas tem a
  chavinha Ligar/Desligar e Descartar; tocar no texto reabre a janela para editar.
- Boleto com data que já passou some da simulação.

### Seleção para soma

Clicar no **nome** de uma ocorrência apenas a seleciona para soma visual; não
marca nem desmarca o checkbox de pagamento, nem grava qualquer dado. A barra
flutuante mostra a ocorrência única ou a soma de várias ocorrências
selecionadas, identificadas como "N itens". Com duas ou mais, aparece
**Limpar** para remover toda a seleção.
O comportamento é o mesmo no mobile e no desktop. A seleção é só da tela
logada e é limpa ao voltar para o login.

---

### Pagamento de ocorrências

O checkbox grava/apaga uma linha em `contas_pagar_pagamentos` para aquele
`(conta_id, data)`. A combinação desses dois campos também identifica cada
ocorrência ao consultar o pagamento na lista. A linha guarda:

- `valor_pago`: o acumulado quitado;
- `valor_caixa`: a parte desse acumulado que saiu do Caixa Casa;
- `valor_roberta`: a parte desse acumulado paga com dinheiro da Roberta.

`valor_caixa + valor_roberta` nunca passa de `valor_pago`; o restante foi
pago com o Saldo.

Marcar como paga **não altera** a conta nem a parcela, exceto quando o pagamento
passa do valor da ocorrência (veja abaixo). Ao clicar no checkbox de
qualquer ocorrência aberta — Mensal ou Parcelada — abre uma
janela que pede:

1. **Valor Pago** — começa preenchido com todo o saldo restante e
   aceita um valor menor ou **maior**. Abaixo de R$ 0,01, a janela mostra o
   erro e não grava nada.
2. **Dinheiro Usado** — Saldo, Caixa Casa ou Dinheiro Roberta. Vem
   marcado Saldo, exceto no **Aluguel** (descrição exatamente
   "Aluguel", ignorando maiúsculas, minúsculas e espaços nas pontas), que vem
   com Caixa Casa marcado, mas pode ser trocado como em qualquer conta.

#### Pagamento acima do valor

Juros, multa ou um valor anotado errado fazem a conta custar mais do que o
cadastrado. Se o total pago (o já pago mais este pagamento) passar do valor da
ocorrência, a janela avisa enquanto se digita — "ela passa de R$ X para R$ Y e
fica quitada" — e, ao pagar, a ocorrência é atualizada para esse total antes de
registrar o pagamento, usando a mesma gravação do
[Ajuste de valor](#ajuste-de-valor):

- Mensal: ajuste pontual em `contas_pagar_ajustes`, só naquela data; o valor
  padrão da conta e os meses seguintes não mudam;
- Parcelada: `UPDATE` do valor daquela parcela.

A ocorrência fica quitada com o novo valor, e os lançamentos vinculados
(Caixa, Roberta) usam o valor efetivamente pago. Se o pagamento
falhar, o valor anterior da ocorrência é restaurado. Desmarcar depois apaga só
o pagamento: a ocorrência mantém o valor atualizado, que pode ser corrigido
pelo lápis.

Fechar a janela (×, Esc) cancela sem gravar. Cada novo pagamento se acumula no
mesmo registro até atingir o valor real da ocorrência, e cada parte pode usar
uma origem diferente. Em conta Mensal, um ajuste pontual já existente faz
parte desse valor.

Enquanto houver saldo, a ocorrência permanece aberta, exibe a tag **Parcial**,
mostra quanto já foi pago e mantém o checkbox em estado intermediário; clicar
nele registra mais um pagamento. O valor principal da linha e os totais
pendentes mostram somente o saldo restante. Os botões de editar valor e pular
somem assim que existe algum pagamento.

Toda ocorrência com algum pagamento (parcial ou quitada) mostra, ao lado da
data, de onde saiu cada parte: ex. "R$ 500,00 Caixa + R$ 350,00 Saldo" (na
parcial, precedido de "Pago"). Saldo é o que não veio do Caixa nem da Roberta.

Efeitos de cada pagamento, conforme a origem escolhida:

| Origem | Lançamento vinculado |
|---|---|
| Saldo | nenhum |
| Caixa Casa | saída no Caixa Casa com o acumulado pago pelo Caixa |
| Dinheiro Roberta | dívida no bloco [Roberta](#roberta) com o acumulado pago com o dinheiro dela |

Desmarcar uma ocorrência quitada apaga o registro, ela volta a contar como
totalmente pendente e a cascata remove os lançamentos automáticos vinculados
no Caixa Casa e na Roberta. Lançamentos manuais desses módulos não
possuem o vínculo e não são afetados. Um pagamento parcial é desfeito pela
lixeira de um lançamento vinculado a ele (Caixa ou Roberta), que
desmarca a ocorrência inteira; se o pagamento parcial não tiver nenhum
lançamento vinculado (pago só com o Saldo),
não há como desfazê-lo pela interface sem antes quitar e desmarcar.

#### Aluguel pago por Pix ao Fernando

O mesmo extrato da InfinitePay que alimenta o [Salário](#módulo-salário) traz os Pix
**enviados a Fernando Silva** (dono do imóvel; título começando com "Pix
Fernando Silva"), feitos a partir de 29/11/2026. Cada Pix novo vira um
pagamento do **primeiro Aluguel em aberto**, com origem **Saldo**, somando ao
que já foi pago (ex.: R$ 500 do Caixa Casa à mão + R$ 350 do Pix = quitado).

- O Pix entra só até o que falta; o excedente não altera o valor do aluguel.
- Só paga aluguel já vencido ou que vence **até 10 dias depois** do Pix. Se
  não houver nenhum assim (ex.: aquele aluguel já foi marcado à mão), o Pix é
  ignorado e o do mês seguinte não é afetado.
- Cada Pix é tratado uma vez só (tabela `contas_pagar_pix_aluguel`):
  desmarcar o aluguel depois não faz o Pix voltar.
- A parte do Caixa Casa continua sendo marcada à mão.

#### Contas pagas pelo extrato

A mesma leitura do extrato traz as **saídas** feitas a partir de 08/12/2026
(boletos pagos, Pix enviados etc.; ficam de fora os pagamentos do Empréstimo).
Cada saída nova paga sozinha a **primeira ocorrência em aberto** que atenda a
tudo isto:

- O **nome da conta** aparece como palavra inteira no título da saída,
  ignorando maiúsculas, acentos e pontuação (ex.: conta "Junco" casa com
  "JUNCO-INDUSTRIA E COMERCIO LTDA"). Quando o extrato usa outro nome, vale
  também o **De/Para** da conta (`contas_pagar.extrato_nome`, como o
  `pix_nome` do Fiado): sem tela, o Victor informa o nome e ele é gravado
  direto no banco. Uma conta pode ter **mais de um nome**, separados por `;`
  (ex.: Dare → `DIRETORIA GERAL DE FINANCAS;SEFAZ`); basta um casar. O Aluguel fica de fora (tem o Pix próprio, acima).
- O valor da saída difere do que falta pagar em **até R$ 3** (para mais ou
  para menos). Havendo diferença, o valor da ocorrência é **ajustado** para
  ficar quitado com o valor pago (como no [Ajuste de valor](#ajuste-de-valor)).
- A ocorrência já venceu ou vence **até 10 dias depois** da saída.
- **Conta de valor estimado** (`contas_pagar.valor_estimado`, sem tela; hoje a
  **Luz** e a **Internet**, previstas em R$ 100, De/Para `ENEL;ELETROPAULO` e
  `GIGA MAIS FIBRA`): entra nas
  projeções com o valor previsto e, quando a saída casa pelo nome, paga a
  **primeira ocorrência em aberto** sem olhar valor nem data; a ocorrência é
  ajustada para o valor real pago.

O pagamento entra com origem **Saldo**, e a ocorrência paga assim ganha o
[✓ de automático](#sinal-de-automático) ao lado do nome; o Aluguel pago pelo Pix
ao Fernando também. Cada saída é
tratada uma vez só (tabela `contas_pagar_extrato`, que guarda também o título
como veio no extrato), mesmo quando não casa com nenhuma conta: desmarcar o
pagamento depois não faz a saída voltar. Uma saída que não casou porque faltava
o De/Para não é repaga sozinha depois de preenchê-lo; a ocorrência é marcada à
mão.

**Quem paga (Aluguel e contas pelo extrato):** a linha `contas_extrato` de
`ip_sincronizacao` (migration 20261214170917 do vcl02/ammi-db) decide, um escritor só. Com `dono = 'edge'`
o **app** paga ao receber a leitura do extrato (listas `aluguel` e `saidas`) e
o backend não grava nada. Com `dono = 'backend'` o **backend** paga com as mesmas regras (numa
transação: marca, novo valor e pagamento), também pelo job do extrato com o app
fechado, e manda as listas vazias com `contas` = quantas pagou; o app só
recarrega Contas e Caixa Casa. Voltar = o mesmo update com `'edge'`.

Ocorrências pagas ficam misturadas no mesmo bloco de semana das não pagas,
ordenadas por data como as demais — não há seção separada. A única
diferença visual é o checkbox já vir marcado, e os botões de editar valor
e pular não aparecem numa ocorrência já paga.

---

### Pular ocorrência

O botão "×" remove uma ocorrência específica, mas o efeito **difere por tipo**:

| Tipo | O que acontece | Reversível? |
|---|---|---|
| Mensal | Insere em `contas_pagar_exdates`. A regra continua; só aquela data é omitida. | Só apagando a linha direto no banco |
| Parcelado | **Apaga a parcela** de `contas_pagar_parcelas`. | Não — o dado some |

Em conta Mensal, pular é o mecanismo para "esse mês não teve" sem quebrar a
recorrência dos meses seguintes.

Em conta Parcelada, pular é destrutivo: a parcela deixa de existir e o total
da conta diminui. É a única forma de encurtar um parcelamento.

---

### Ajuste de valor

Permite corrigir o valor de uma ocorrência quando o valor cadastrado era uma
aproximação (conta de luz, água, etc.).

| Tipo | Onde grava | Efeito |
|---|---|---|
| Mensal | `contas_pagar_ajustes` (upsert em `conta_id`+`data`) | Só aquela data. Demais ocorrências seguem com `contas_pagar.valor` |
| Parcelado | `UPDATE` em `contas_pagar_parcelas.valor` | Altera a parcela em definitivo |

Em conta Mensal, o ajuste é **sempre pontual**: nunca altera o valor padrão
da conta nem afeta meses seguintes. Para mudar o valor "de verdade" de uma
conta mensal, não há caminho pela interface — seria preciso recriar a conta.

Na exibição, o valor de cada ocorrência é `ajuste ?? valor_padrão` — o ajuste
tem precedência quando existe.

---

### Mudar a data de uma ocorrência

O mesmo lápis do ajuste de valor abre a janela com **Valor** e **Data**, os
dois já preenchidos. Mudar a data move só aquela ocorrência (ex.: o aluguel
do dia 10 vai ser pago dia 15 este mês); a regra da conta e as outras
ocorrências não mudam. Vale para qualquer conta, Mensal ou Parcelada, e só
aparece enquanto a ocorrência não tem pagamento, como o ajuste de valor. O
Cartão de Crédito é só leitura e não tem lápis.

| Tipo | Onde grava | Efeito |
|---|---|---|
| Mensal | `contas_pagar_remarcacoes` (`conta_id`, `data_original`, `data`) | Só aquela ocorrência. `dia_vencimento` não muda |
| Parcelado | `UPDATE` em `contas_pagar_parcelas.data` | Altera a parcela em definitivo |

Em conta Mensal:

- `data_original` é a data calculada pela regra; a lista de ocorrências é
  gerada pela regra e cada data remarcada é trocada pela nova. A escolha das
  vencidas e das 3 futuras usa a data da regra; atraso, semana, mês e
  abatimento do aluguel usam a data nova.
- Depois de remarcada, a ocorrência é identificada pela data nova em ajuste e
  pagamento. O ajuste de valor que existia vai junto para a data nova.
- Voltar para a data da regra apaga a remarcação.
- Pular uma ocorrência remarcada grava a `data_original` em
  `contas_pagar_exdates`; a remarcação fica sem uso, como os [ajustes
  órfãos](#ajustes-órfãos).

Em conta Parcelada, a `data_inicio` da conta não é recalculada; ela só ordena
a lista de contas cadastradas.

A data nova não pode ser a de outra ocorrência da mesma conta (duas
ocorrências no mesmo dia teriam a mesma chave). A janela mostra o erro e não
grava. Em conta Mensal, o dia da regra num mês fica livre se aquela ocorrência
foi pulada ou remarcada para outro dia.

---

### Atrasadas

Uma ocorrência é **atrasada** quando:

```
data < hoje  E  não está marcada como paga
```

Atrasadas aparecem com borda vermelha e a tag "Atrasada", e **não têm limite
de quantidade** — todas são exibidas, desde a `data_inicio` da conta.

Elas continuam aparecendo indefinidamente até serem pagas ou puladas. É
proposital: uma conta vencida não some da vista sozinha.

---

### Abatimento do Caixa Casa no aluguel

A primeira ocorrência não paga, em ordem de data, cuja descrição da conta
seja exatamente `Aluguel` (sem diferenciar maiúsculas de minúsculas) recebe
um abatimento igual ao saldo positivo do Caixa Casa. O valor exibido nunca
fica abaixo de zero:

```
aluguel_exibido = max(valor_do_aluguel − saldo_do_caixa, 0)
```

Esse valor líquido aparece na linha da ocorrência e no total do seu bloco de
semana. Na linha, ao lado da data, uma etiqueta no mesmo estilo das outras
mostra quanto foi descontado (*−R$ X Do Caixa Casa*). Se a mesma semana estiver em um dos dois números do card do topo, o
card também usa o valor líquido. Quando o primeiro aluguel aberto pertence ao
mês corrente, o resumo mensal também usa o valor líquido.

O saldo usado é o do Caixa Casa (histórico inteiro). Nenhum
lançamento é criado ou alterado automaticamente por esse abatimento.

### Card do topo: esta semana e a próxima

O topo do módulo mostra dois números lado a lado, ambos representando
**quanto falta pagar** (ocorrências não pagas):

- **Primeiro número** — em destaque, é o principal.
- **Segundo número** — ao lado, menor e em cinza, secundário.

Acima dos números, um subtítulo menor mostra o resumo do mês inteiro:

```
R$ X Pagos De R$ Y No Mês
```

```
X = soma das ocorrências do mês corrente que ESTÃO pagas
Y = X + soma das ocorrências do mês corrente que NÃO estão pagas
```

O valor de X (pago) aparece em itálico e branco no subtítulo; o resto do
texto fica na cor discreta padrão.

#### O rótulo reflete a distância real de hoje — nunca mente

Cada número tem um rótulo que muda conforme a distância real da semana
mostrada até hoje:

| Distância | Rótulo |
|---|---|
| 0 semanas | "Esta Semana" |
| 1 semana | "Próxima Semana" |
| 2+ semanas | "Em N semanas" |

Isso existe porque, quando o card avança (ver abaixo), continuar chamando
uma semana distante de "Esta Semana" seria enganoso. O rótulo sempre diz a
verdade sobre quão longe está o que ele mostra.

O primeiro número já sai com o Saldo InfinitePay descontado (ver [Saldo da
InfinitePay](#saldo-da-infinitepay)).

Pendências **atrasadas** de contas comuns são somadas ao primeiro número,
junto com a semana encontrada. Havendo alguma, o rótulo passa a começar por
"Atrasadas +". Uma atrasada que cai na própria semana mostrada (ex.: venceu
segunda e hoje é quarta) entra **uma vez só**, como atrasada. Empréstimo e Cartão de Crédito entram pelo vencimento (ver
[Vencimento de Empréstimo e Cartão nos cards
semanais](#vencimento-de-empréstimo-e-cartão-nos-cards-semanais)); a Roberta
continua fora dos dois cards.

#### Os dois números avançam quando não há pendência

Se a semana que contém a data de hoje **não tiver nenhuma pendência** (tudo
pago, ou nenhuma ocorrência cai nela), o primeiro número **avança** para a
próxima semana que tiver algo pendente. O segundo número é sempre a semana
seguinte à do primeiro, buscada da mesma forma — então se o primeiro virou
"Em 2 semanas", o segundo busca a partir da semana 3 e pode virar "Em 3
semanas", "Em 4 semanas", etc.

A busca avança semana a semana até achar uma pendência entre as ocorrências
carregadas, incluindo o vencimento de Empréstimo e Cartão. **A Roberta nunca
entra nesses dois cards semanais.** Se não existir nenhuma
pendência comum naquela semana nem depois dela, o card mostra `R$ 0,00`; isso
também impede uma busca infinita quando existem somente contas parceladas
antigas ou Empréstimo.

Enquanto houver pendências futuras carregadas, o card continua respondendo
"o que eu preciso resolver agora" e avança até a primeira delas.

Consequência para a lista abaixo do card: o destaque visual de "semana
atual" nos cabeçalhos (ver [Agrupamento por
semana](#agrupamento-por-semana)) acompanha essa mesma semana "avançada",
não a semana literal de hoje.

#### O total do mês é independente

O subtítulo (`R$ X Pagos De R$ Y No Mês`) **não avança** — é sempre sobre o
mês corrente, mesmo que o card acima esteja mostrando uma semana de outro
mês.

Implicações que não são óbvias:

- **Atrasadas de meses anteriores não entram em nenhum dos dois números do
  subtítulo**, mesmo aparecendo na lista principal. O cálculo é
  estritamente do mês corrente (comparação por `AAAA-MM`).
- Usa o valor efetivo de cada ocorrência (com ajuste aplicado, se houver).

---

### Agrupamento por semana

A lista de ocorrências é dividida em blocos com cabeçalho `Mês — Semana N`.
Cada cabeçalho pode ser acionado para colapsar ou expandir as ocorrências daquela
semana, sem alterar os totais nem os pagamentos. Ao abrir a lista, a semana
destacada como atual começa expandida mesmo se estiver toda paga. Outras
semanas começam expandidas somente se forem do **mês de hoje ou do seguinte**
e tiverem ocorrências não pagas; semanas de outros meses (atrasadas de meses
anteriores ou futuras mais distantes) e semanas totalmente pagas começam
colapsadas. Os blocos
de Empréstimo e Roberta começam sempre fechados (o Cartão não abre). Ao recarregar a lista após um pagamento, os blocos sem pendências
passam a começar fechados. Uma abertura ou um fechamento feito manualmente
prevalece durante a sessão, mesmo após atualizar a lista.

#### Semanas fechadas

Uma semana **já terminada** (anterior à semana de hoje) em que todas as
ocorrências estão pagas sai da lista de Ocorrências e vai para a seção
**Semanas fechadas**, logo abaixo da seção do Empréstimo, Cartão e Roberta
(`semanaFechadaContasPagar`). Lá as semanas ficam agrupadas por mês
(`agruparSemanasFechadasPorMes`): cada mês é um bloco "Mês Ano" com o total
das suas semanas, fechado ao abrir. Uma pendência na semana (atrasada,
parcial ou a linha de vencimento de Empréstimo ou Cartão) a mantém nas
Ocorrências. A semana de hoje fica sempre nas Ocorrências, mesmo toda paga.
Os cards e o resumo do mês não mudam: a separação é só de exibição.

#### Definição de semana

Semana de **calendário real, começando no domingo**; a Semana 1 pode ter menos
de 7 dias. Ao procurar a próxima semana com pendências, o avanço é até o
**próximo domingo** (em sexta 25/09, a próxima é a Semana 5 de setembro, 27 a
30/09). Os detalhes estão nos comentários de `semanaDoMes` e
`chaveSemanaSeguinte`.

#### Agrupamento é por mês da data

Uma semana que atravessa a virada do mês é **cortada**: 30/09 fica na última
semana de *setembro*, e cada mês fecha suas próprias semanas. A última semana
pode ter poucos dias e **sempre aparece como bloco próprio**. A antiga fusão
das semanas curtas foi removida por decisão do usuário, que prefere vê-las
separadas a perder uma ocorrência de vista.

#### Destaque da semana atual

O cabeçalho da semana que contém a data de hoje ganha uma cor de destaque e
um pontinho ao lado — discreto, mas suficiente para localizar rapidamente
"onde estou" na lista.

#### Total por semana

Cada bloco mostra, no cabeçalho, a soma dos valores de todas as suas
ocorrências (pagas e não pagas), alinhada à direita. Não distingue pago de
não pago — é o total do que está programado para aquela semana.

---

## Blocos independentes: Empréstimo, Cartão de Crédito e Roberta

Aparecem na tela de Contas a Pagar numa seção própria, **Empréstimo, Cartão e
Roberta**, logo abaixo das Ocorrências, com os três blocos fechados ao abrir.
**Não são contas**: não entram no resumo mensal e não dependem das regras de
recorrência. Cada um tem a própria tabela de movimentos. A ligação com as
contas é o vencimento de Empréstimo e Cartão, descrito abaixo; a Roberta não
tem vencimento.

### Vencimento de Empréstimo e Cartão nos cards semanais

Empréstimo e Cartão com valor maior que zero entram com o **valor inteiro** na
semana em que cai o vencimento (`pendenciasDividasNoResumoSemanal`): viram uma
linha nessa semana da lista de Ocorrências, somam no total do cabeçalho da
semana e entram nos dois números do topo (esta semana / próxima), inclusive
para o card avançar até a próxima semana com pendência. Sem vencimento
preenchido ou com saldo zero, não entram. Continuam fora do resumo "pago de …
no mês".

A linha (`renderizarItemDividaOcorrencia`) é **só leitura** para os dois:
sem checkbox e sem lápis. O Cartão vem da InfinitePay e o Empréstimo muda só
pelo extrato (veja abaixo). Data já passada mostra a tag "Atrasada".

- **Cartão:** vence na data da fatura em aberto da InfinitePay
  (`invoice.due_date`). Passada essa data com valor em aberto, aparece como
  atrasado até a InfinitePay trocar de fatura.
- **Empréstimo:** vence de uma vez, na data de finalização. A data fica em
  `emprestimo_lancamentos.data_vencimento`, só em movimentos `divida`, e vale
  a do movimento mais recente que a tiver. Passada a data com saldo, ele entra
  nas **atrasadas** e aparece toda semana em "Atrasadas +" até zerar.

Os movimentos do Empréstimo anteriores à migration 020 ficam com
`data_vencimento` nulo.

### Empréstimo

O Empréstimo é independente de Contas a Pagar. Ele aparece sempre em um bloco próprio na seção Empréstimo, Cartão e Roberta, logo após o Cartão, sem
data de cadastro nem resumo mensal. Só a data de finalização o liga à lista de
semanas e aos cards semanais.

Cada movimento fica em `emprestimo_lancamentos`, com valor sempre positivo e
um tipo que define o sinal:

| Tipo no banco | Efeito no saldo |
|---|---|
| `divida` | aumenta o saldo devedor |
| `abatimento` | reduz o saldo devedor |

```
saldo do empréstimo = Σ(dívidas) − Σ(abatimentos) + juros estimados
```

**Juros estimados** (desde 08/12/2026, `calcularSaldoEmprestimo`): a
InfinitePay não mostra o valor em aberto no painel web (a página do Empréstimo
Inteligente só aponta para o app do celular), então o app estima os juros. A
partir da âncora (abaixo), soma os movimentos de cada dia e multiplica o saldo
por `1 + EMPRESTIMO_JUROS_DIA` (0,41%) ao fim de cada dia, até hoje. A taxa foi
tirada de R$ 403,16 em 29/11 para R$ 326,78 em 08/12/2026 (valor do app da
InfinitePay) e é só uma estimativa: o saldo pode se afastar do real. O
subtítulo do bloco mostra quanto a estimativa somou (*Extrato + R$ X De Juros
Estimados*). Esse saldo com juros é o usado nos cards semanais e no lápis do
empréstimo pendente. Sem âncora, não há juros.

**O Empréstimo é só leitura no app** (desde 29/11/2026): o bloco não tem
botões nem lixeira (exceto o lápis do empréstimo novo com data pendente, veja
abaixo), e a linha nas Ocorrências não tem checkbox nem lápis. O
saldo muda só pelos movimentos lidos do extrato (abaixo). Os movimentos
anteriores, manuais, continuam no histórico. Correção à mão, se precisar, é
feita direto no banco, com um movimento de `origem` nula (vira a nova âncora).

#### Movimentos lidos do extrato da InfinitePay

Na mesma leitura do extrato que traz os Pix da gerente (o mesmo
extrato, sem chamada extra à InfinitePay), o backend grava um
movimento para cada item com `type = Empréstimo Inteligente` (sem diferenciar
acento ou maiúsculas) e sem `striked`, com valor `rawAmount / 100` e a data em
São Paulo:

| `direction` | No extrato | Grava | No histórico |
|---|---|---|---|
| `out` | pagamento do empréstimo | `abatimento` | *Pagamento InfinitePay* |
| `in` | empréstimo novo, "Crédito em conta" | `divida` | *Crédito InfinitePay* |

- **Âncora:** só entram movimentos feitos **depois** do movimento manual mais
  recente (`origem` nula). O valor informado à mão já incluía o que veio
  antes. O marco zero é R$ 403,16, de 29/11/2026 às 13:29: nada do extrato
  anterior a isso é lido.
- **Sem duplicar:** cada movimento automático guarda `origem =
  extrato:<id do extrato>`, com índice único (migration 026).
- **Juros e taxas não aparecem no extrato.** O crédito de um empréstimo novo
  entra pelo valor creditado, não pelo total a pagar, e os pagamentos não
  separam juros. Por isso o app soma os juros estimados (acima). Um movimento
  manual no banco (nova âncora) reinicia a estimativa a partir do valor real.
- **Empréstimo novo fica com a data pendente:** a dívida criada pelo extrato
  entra com `data_vencimento` nula (`emprestimoPendente`). Enquanto a dívida
  mais recente for essa, o bloco mostra a tag *Data Pendente* e um lápis que
  pede o **valor total a pagar** (sugere o saldo atual) e a **data de
  finalização** (não pode ser passada). Ao salvar, a data é gravada na própria
  dívida do extrato (migration 027 libera o UPDATE só dessa coluna) e, se o
  valor mudou (juros), um movimento manual com a diferença, que vira a nova
  âncora. Com a data gravada, o lápis some. Enquanto pendente, o Empréstimo não
  entra nos cards semanais.
- Valem os mesmos limites do extrato do Salário (só a 1ª página, 100
  movimentos) e as mesmas regras de quando a InfinitePay é consultada.

---

### Cartão de Crédito

O Cartão de Crédito aparece **sempre** em um bloco próprio na seção
Empréstimo, Cartão e Roberta, em primeiro (antes do Empréstimo), e é **só leitura**: o valor e o vencimento vêm da
InfinitePay, sem botões, lápis ou checkbox no app. Não entra no resumo mensal.
O bloco **não abre nem fecha** e fica todo numa linha só: título, vencimento
(ou o aviso de leitura antiga/erro) e o valor da fatura. O vencimento vem
só como *· DD/MM/AAAA*, sem "Vence" nem "InfinitePay".

A Edge Function `infinitepay-saldo` consulta `/api/credit/summary` com o mesmo
token do saldo e usa a fatura em aberto:

```
valor      = invoice.total_due / 100   (a API devolve em centavos)
vencimento = invoice.due_date
```

Conferido em 2026-11-28: `total_due` 26196 = R$ 261,96, igual ao painel.

- **Quando a InfinitePay não responde** (sessão vencida, erro): a função
  devolve a **última fatura lida com sucesso**, guardada em
  `infinitepay_sessao.cartao_cache` (migration 022). O bloco mostra esse valor
  com a data e hora da leitura e o motivo, e ele continua contando nas
  semanas. Sem nenhuma leitura guardada, o bloco mostra o aviso e o cartão
  fica fora dos totais.
- **Histórico antigo:** a tabela dos movimentos manuais
  (`cartao_credito_lancamentos`) saiu na migration 023; o backup está na pasta
  do projeto e o histórico, na `auditoria_db`.

---

### Roberta

O bloco **Roberta** registra quanto se deve à Roberta por ter usado o
dinheiro dela. Ele aparece **sempre** na seção Empréstimo, Cartão e Roberta,
logo após o Cartão de Crédito: sem vencimento, sem atraso, fora dos cards semanais e do resumo
mensal, saldo inicial `R$ 0,00`.

Cada movimento fica em `roberta_lancamentos`, com valor sempre positivo:

| Origem | Tipo no banco | Efeito no saldo |
|---|---|---|
| Pagar uma conta com **Dinheiro Roberta** | `divida` vinculada | aumenta o saldo devedor |
| `+` Adicionar dívida | `divida` manual | aumenta o saldo devedor |
| `−` Abater dívida (quando você devolve) | `abatimento` | reduz o saldo devedor |

```
saldo da Roberta = Σ(dívidas) − Σ(abatimentos)
```

A dívida criada por um pagamento fica vinculada a `(conta_id, data)` da
ocorrência, como as saídas automáticas do Caixa, e mostra a descrição da conta
paga. Ela existe no máximo uma vez por ocorrência e guarda o acumulado pago
com dinheiro da Roberta: dois pagamentos parciais de R$ 40 com esse dinheiro
viram uma única dívida de R$ 80. Desmarcar a ocorrência apaga a dívida por
cascata, e excluir essa dívida pela lixeira desmarca a ocorrência.

O botão `−` sugere o saldo atual e limita o valor ao necessário para zerar.

---

## Módulo: Fiado

Registro de vendas fiadas e pagamentos por pessoa. Existe para documentar
quem deve, o que foi vendido e os abatimentos realizados ao longo do tempo.

### Sem ligação com nada

Fiado não se comunica com nenhum outro módulo (só lê os Pix do extrato da
InfinitePay, veja *Pagamentos pelo Pix do extrato*). Registrar um pagamento não
movimenta Caixa Casa nem Salário (ele só chega às vendas do dia pela
maquininha, veja *Pagamentos*); ele apenas reduz o saldo devido pela pessoa
dentro do próprio Fiado.

### Lançamentos por pessoa

Não existe tabela de cadastro de pessoas. Cada venda e pagamento guarda
diretamente `pessoa_nome`, além de tipo, valor, descrição e data, em uma única
tabela `fiado_lancamentos`. O saldo é:

```
saldo da pessoa = soma das vendas − soma dos pagamentos
```

Saldo positivo é dívida da pessoa. Saldo **negativo é crédito** dela com a loja
e aparece como valor positivo, sem sinal nem rótulo, em verde ao lado do nome
(dívida fica em vermelho) e na lista do pagamento; a
próxima venda abate esse crédito automaticamente (crédito de 30, venda de 45,
passa a dever 15).

#### Escolha ou criação pelo nome

Ao lançar uma venda, o campo "Pessoa" é um texto livre com autocomplete
(sugestões distintas de todos os nomes já usados). No momento de salvar:

- Se já existir nome equivalente sem diferenciar maiúsculas/minúsculas, a
  venda reaproveita a grafia já registrada.
- Caso contrário, a própria venda cria o novo nome no histórico.

O banco exige nome não vazio e sem espaços nas pontas. Os lançamentos guardam
só o nome: não dependem de cadastro nenhum.

#### Clientes da InfinitePay

No primeiro acesso do dia, depois do saldo, o app pede ao backend .NET
(`POST /infinitepay/clientes/sincronizar`; a Edge `infinitepay-saldo`, ação
`clientes`, só responde enquanto `ip_sincronizacao.dono` de `fiado_clientes` for
`edge`, e o app cai nela com `ignorado_dono_edge`) a cópia dos clientes cadastrados na
InfinitePay (`/v1/customers`, 100 por página, todas as páginas) para a tabela
`fiado_clientes` (id da InfinitePay, nome, telefone, ativo). Regras:

- **Uma vez por dia:** o dia da última cópia boa fica em
  `infinitepay_sessao.clientes_sincronizados_em` (Edge) ou em
  `ip_sincronizacao.sincronizado_em` da linha `fiado_clientes` (backend), então vale para todos os
  aparelhos; nas outras aberturas do dia a função responde sem chamar a
  InfinitePay. Se o saldo já mostrou sessão caída, bloqueio ou limite (429), a
  cópia nem é pedida. As páginas saem uma por vez e qualquer recusa encerra a
  cópia sem gravar nada; 401/403/429 nunca são repetidos.
- **Upsert pelo id da InfinitePay:** nome e telefone são atualizados; nenhum
  cliente é apagado e os lançamentos do Fiado não são tocados. Se o nome mudar
  na InfinitePay, o histórico continua com o nome antigo.
- **Uso:** os clientes ativos entram só como sugestão no campo Pessoa da aba
  Venda, junto dos nomes já usados (vale a grafia do Fiado quando o nome já
  existe). A aba Pagamento continua só com quem tem lançamento.
- O app só lê `fiado_clientes` (policy apenas de `select`); quem grava é a
  Edge Function. O telefone fica guardado, mas o app não o mostra.
- `pix_nome` guarda o nome com que a cliente aparece no Pix do extrato
  (conferido à mão, migrations 030 e 031). A cópia diária não mexe nele.

#### Pagamentos pelo Pix do extrato

A mesma leitura do extrato que alimenta o Salário (pelo backend, sem
chamada extra à InfinitePay) olha os Pix **recebidos** cujo pagador é o
`pix_nome` de uma cliente, feitos a partir de 29/11/2026 11:00 (os anteriores
foram lançados à mão). Em ordem de data, pelo saldo da cliente antes do Pix
(regra do Victor):

- **Não deve** (saldo zero ou crédito): a partir de 10/12/2026 15:45, também
  fica para conferir (como abaixo), qualquer valor, para poder ser marcado
  **Não Venda** (ex.: a metade da Internet que a Bruna manda); compra por Pix
  é só tocar Venda. Antes disso, era ignorado.
- **Quitou exato**: vira pagamento sozinho, descrição `Pagamento` (o ✓ é
  que mostra que veio do Pix).
- **Qualquer outro valor** (redondo ou com centavos, ex.: 10,00 ou 22,50) que
  não quita: fica em
  `fiado_pix_pendentes` e aparece no Fiado como *Pix de Fulana · é pagamento
  do fiado?*, com **Venda** (antes *Ignorar*; não volta a aparecer e o valor
  continua nas vendas, como uma compra por Pix), **Não Venda** (não abate e
  tira o valor das vendas do dia, ver [Pix que não são venda](#pagamentos-e-vendas-automáticos);
  ex.: a metade da Internet que a Bruna manda) e **Abatimento** (grava o
  pagamento do fiado).

O pagamento que veio de Pix guarda `origem = 'pix:<id do extrato>'` (índice
único: o mesmo Pix nunca entra duas vezes) e mostra o [✓ de automático](#sinal-de-automático)
na linha. Todo Pix tratado fica registrado em `fiado_pix_pendentes`:
apagar um pagamento que veio de Pix não o faz voltar. Pagamento de fiado por Pix **não deve mais ser lançado à
mão**, senão fica duplicado. Só a 1ª página do extrato (100 movimentos) é lida.
O tipo `venda` aumenta a dívida e `pagamento` a reduz; ambos mantêm valor
positivo para o sinal vir somente do tipo.

### Pagamentos

O formulário do Fiado é **só de Pagamento** (a aba Venda saiu em 13/12, pedido
do Victor): venda fiado é feita só pelo carrinho da tela Vendas, forma Fiado.
Ao registrar um
pagamento, é obrigatório escolher um dos nomes já existentes, devendo ou não:
quem está zerado ou com crédito também aparece, para permitir pagamento
adiantado.
O pagamento não cria nome novo: uma pessoa passa a existir no Fiado pela sua
primeira venda fiado no carrinho.

Pagamentos podem ser parciais e ficam misturados às vendas no histórico da
pessoa, ordenados por data. O valor do pagamento deve ser positivo e **pode
passar da dívida**: o excedente vira crédito da pessoa. Até a migration 018
havia um trigger no banco impedindo saldo negativo; ele foi removido.

A descrição do pagamento é opcional e usa `Pagamento` como padrão.

O pagamento de fiado recebido no dia **conta como venda do dia** para o
Salário, mas só porque passa pela maquininha: o app não soma o Fiado às vendas.
Pix e cartão já entram sozinhos; dinheiro precisa ser lançado na maquininha
como dinheiro. A aba Pagamento mostra um lembrete fixo e curto disso, em vermelho: *Pago em
dinheiro? Lance também na maquininha.*

### Total geral

O card do topo (só o valor, sem rótulo) é o saldo **líquido** de todas as pessoas: soma
das vendas menos soma dos pagamentos, sem filtro de data. O crédito de uma
pessoa reduz o total, que pode ficar negativo se os créditos superarem as
dívidas. Abaixo do valor, uma linha diz quantas pessoas têm saldo devedor
(*1 Devedor*, *N Devedores* ou *Nenhum Devedor*); quem está
zerado ou com crédito não conta.

No desktop, ao lado do total, aparece cada devedor (valor em cima, nome
embaixo), **do maior para o menor** (empate pelo nome), lado a lado como as
semanas de Contas, na faixa arrastável (no celular, numa linha abaixo do
total). Zerado ou com crédito não aparece.
A linha *N Devedores* fica no lugar do rótulo do total, alinhada com os nomes ao lado.

### Exclusão

- Remover uma **venda** apaga só aquela linha e reduz o saldo da pessoa,
  podendo deixá-la com crédito.
- Remover um **pagamento** apaga só aquela linha e devolve o valor ao saldo
  devido da pessoa.
- Não há exclusão de pessoa separada: o nome sai da lista de pessoas quando
  seus últimos lançamentos forem removidos (se for cliente da InfinitePay,
  continua só como sugestão no campo Pessoa).

---

## Módulo: Estoque

Na interface o módulo se chama **Vendas** (aba, título e busca); a rota segue
`?tela=estoque`. Catálogo de produtos da InfinitePay, **só leitura** (nada é gravado na
InfinitePay, exceto a baixa de estoque e a troca de categoria), o carrinho da venda no balcão, o Pix
por QR, o cartão casado com a maquininha e a baixa de estoque.

- Aba própria (sexta no celular e no desktop, `?tela=estoque`, atalho 5), sem
  card no Início.
- A Edge Function (ação `produtos`) lê `/v1/products` com os mesmos parâmetros
  do painel da InfinitePay, tentando 100 por página (volta para 20, como o
  painel, se a InfinitePay recusar ou devolver só 20), por `offset`, até vir uma
  página incompleta (trava em 100 páginas). Chamadas uma por vez, como as demais.
- **Espelho `ip_produtos`** (migration 047, uma linha por variação): a tela
  Vendas lê **só dessa tabela**. A Edge Function grava nela: releitura completa
  do catálogo no máximo a cada **2 h** (o app pede ao abrir a tela, no máximo a
  cada 5 min e nunca na pausa por 429; abaixo de 2 h ela responde sem chamar a
  InfinitePay) ou na hora com o Atualizar da tela Vendas. Só apaga do espelho o
  que sumiu numa releitura completa; qualquer recusa deixa o espelho como
  estava. Cada baixa ou devolução de estoque regrava a linha do produto logo
  depois do PUT dar certo. Embaixo do resumo: "Atualizado Há X Min" (última
  releitura completa). Mudança feita no painel ou no PDV da InfinitePay aparece
  em até 2 h (ou no Atualizar). Só com o app aberto (decisão do Victor, 12/12).
- Uma linha por variação, em ordem alfabética. O nome da variação só aparece
  (após "·") quando difere do nome do produto. Embaixo, SKU e código de barras.
- Quantidade em pílula ("12 Un"); vermelha quando o produto controla estoque e
  está com 0 ou menos. Sem controle de estoque: "Sem Controle".
- Preço: o promocional, quando existe e é menor que o cheio (o cheio aparece
  riscado acima); senão o cheio.
- Resumo: total de linhas (Produtos) e quantas estão Sem Estoque.
- Busca por nome, SKU ou código de barras, sem acento; cada palavra precisa
  aparecer. **Busca por preço** (13/12, pedido do Victor): campo **Preço** à
  direita da busca, na mesma linha, com a máscara de valor (500 vira 5,00),
  combinado com o nome (também aceita o preço
  digitado na busca do nome, "copo 5"): valor redondo, sem centavos ("5" ou "5,00"), procura de 10%
  abaixo a 20% acima (5 → R$ 4,50 a R$ 6,00); com centavos ("6,20", "4,45")
  procura o preço exato. Usa o preço mostrado (o promocional quando vale). Com
  preço na busca, o preço exato vem primeiro e depois os mais perto dele. Número
  sem vírgula também vale como texto (SKU, código de barras: "copo 789").
- Ordem (pílulas Mais Vendidos, Nome, Estoque, Preço; salva no aparelho em
  `estoqueOrdem`): começa em **Mais Vendidos** (13/12, pedido do Victor), do
  mais vendido para o menos, empate pelo nome. A contagem **concilia** as duas
  fontes sem contar duas vezes: itens das vendas do carrinho (não canceladas;
  dados desde 12/12) e itens das vendas do PDV da InfinitePay (`ip_vendas.pedido_itens`;
  só as últimas 24 h lidas desde 12/12). Venda só digitada na maquininha, sem
  carrinho, não tem produto e não conta. Critério novo começa crescente (menos estoque, menor
  preço); tocar de novo no mesmo inverte (seta ↑/↓). Sem controle de estoque ou
  sem preço vai sempre para o fim; empate desempata pelo nome. A lista mostra 30 por vez e carrega mais ao rolar.
- **Categorias** (13/12, pedido do Victor): espelho `ip_categorias` (migration
  054) com as categorias que vêm nos produtos e a lista `/v1/categories` (uma
  chamada a mais a cada releitura do catálogo, ~2 h). `ip_produtos.categoria_ids`
  guarda todas as do produto; `categoria` segue com o nome da primeira. Cada
  produto mostra a pílula da categoria (ou "Sem Categoria", tracejada) embaixo
  do nome; tocar abre a janela com busca e caixinhas para marcar as categorias,
  e Salvar grava **na InfinitePay** (backend .NET, `POST /infinitepay/produtos/categoria`; antes a ação `trocar_categoria` da Edge: relê o produto e
  regrava o produto inteiro igual, só com `category_ids` novos, pelo mesmo PUT e
  write-token da baixa) e relê o espelho. Só troca as categorias do produto:
  não cria, renomeia nem apaga categorias. A busca de texto também procura no
  nome da categoria, e o seletor ao lado da ordem filtra por categoria (Todas
  As Categorias, Sem Categoria ou uma). Se `ip_categorias` estiver vazia, a
  lista sai das categorias que os produtos do espelho já trazem (id da primeira
  + nome). Formato de `/v1/categories` (HAR 12/12): lista simples de
  `{ id, name, sort_position, color, … }`. Na janela só a lista rola (busca e
  Salvar sempre à vista); barras de rolagem do app todo finas, sem setas.
- O olhinho não esconde nada nesta tela (preço de catálogo não é dinheiro da
  loja).
### Carrinho e vendas do balcão

- Tocar (ou Enter) num produto põe 1 no carrinho; de novo, soma. A linha ganha
  a pílula verde "N×" com o que já está no carrinho. Produto sem preço não entra.
- **Leitor de código de barras** (13/12, pedido do Victor; leitor USB em modo
  teclado). Em qualquer tela, com o app aberto, uma rajada de 6+ teclas com no
  máximo 50 ms entre elas (fim no Enter ou numa pausa de 120 ms) é leitura: o
  produto com esse código de barras (exato, depois sem zeros à esquerda) ou SKU
  entra no carrinho (+1) e, em outra tela, o app vai para Vendas (pedido do
  Victor, 13/12), com bipe, vibração no celular e
  aviso "Nome · N No Carrinho" (+ "Sem Estoque" se zerado). Não achou: "Código
  Não Encontrado · <código>"; sem preço: não entra. Leitura dentro de um campo
  devolve o campo ao valor anterior e o Enter do leitor não envia o formulário.
  Enter ou Tab podem finalizar a leitura; Tab não tira o foco para outro controle.
  Atalhos de dígito e N do PC esperam cerca de 180 ms e não disparam se vier outra
  tecla logo (era o leitor). Ajuste em `LEITOR_INTERVALO_MS` (maior se o leitor não
  for reconhecido; menor se digitação rápida virar leitura).
- **Limpar** (13/12, pedido do Victor), ao lado do título Carrinho, só com
  itens: esvazia o carrinho em montagem (itens, desconto/acréscimo, Recebido e
  Cliente) sem pergunta, com Desfazer por 6 s. Vendas já registradas não mudam.
- A tela tem duas partes, escolhidas pelas pílulas **Vender | Histórico** abaixo
  do resumo (abre sempre em Vender): Vender mostra produtos e carrinho; Histórico
  mostra só as vendas feitas, na largura toda. O botão Histórico mostra quantas
  vendas de hoje ainda estão Aguardando.
- Carrinho: − e + em cada item (zero tira), total, forma de pagamento (Pix,
  Cartão, Dinheiro; começa em Pix) e Finalizar Venda, tudo em tamanho grande. No
  desktop fica à direita, com ~40% da largura (mínimo 460px); no celular é a
  folha que sobe pelo botão do carrinho (com contador de unidades) já na tela cheia.
- O carrinho fica salvo no aparelho (`localStorage`, chave `carrinhoBalcao`) até
  finalizar, para não sumir ao recarregar.
- **Desconto ou Acréscimo** (R$, opcional) abaixo dos itens, escolhido pelo
  seletor + / − (o mesmo do Caixa Casa; começa em − Desconto e volta a ele ao
  finalizar). O Total mostrado já vem ajustado e é o que o QR do Pix cobra e o
  que se espera da maquininha. O acréscimo fica gravado na venda (`acrescimo`,
  migration 053) e aparece ao abrir a venda no Histórico, como o desconto. Não
  deixa finalizar se o desconto passar do total. A forma **De Graça** (forma
  `gratis`, migration 046) zera o total; ela e o desconto do valor todo (**venda
  zerada**) nascem Paga, sem QR: só baixam o estoque.
  O desconto fica gravado na venda
  (`desconto`); os itens guardam o preço cheio. Limpa ao finalizar.
- Finalizar grava em `vendas_balcao` (forma, total) e `vendas_balcao_itens`
  (produto, variação, nome e preço do catálogo naquele momento, quantidade).
  Dinheiro já nasce **Paga** e soma às Vendas do dia e ao Salário pelo app (não
  precisa lançar na maquininha; ver Vendas da InfinitePay, entra na próxima
  leitura, ~5 min); Pix e Cartão nascem **Aguardando**.
  Com **Dinheiro**, o campo Recebido mostra o **Troco** (recebido − total;
  "Falta" em vermelho se for menos). Só conta na tela, nada é gravado.
  **Fiado** pede a cliente (lista própria embaixo do campo, ao tocar ou digitar, com os mesmos nomes do Fiado, carregados também ao abrir a tela Vendas; até 8, sem acento), nasce Paga (baixa o
  estoque) e lança no Fiado uma venda de hoje com o total, descrição com os
  itens ("2x Moranguete, Papel") e origem `balcao:<id da venda>`, reaproveitando
  a grafia do nome já usado. O recebimento segue o Fiado de sempre (Pix exato
  abate sozinho; os outros ficam para Venda / Não Venda / Abatimento). Cancelar
  uma venda fiado apaga esse lançamento do Fiado (o Desfazer põe de volta). Se os itens
  falharem, a venda é apagada. Nada vai para a InfinitePay e nada entra no
  Salário ou nas Vendas (essas continuam vindo da maquininha).
- **Histórico** (saiu de baixo do carrinho): vendas do período escolhido (Hoje,
  7 Dias, Mês, Tudo; começa em 7 Dias; até 500 de cada fonte), agrupadas por dia
  com o rótulo Hoje, Ontem ou "Qui · 11/12" e, ao lado, "N Vendas · R$ X" (sem as
  canceladas). Cada venda mostra forma, unidades, total, hora, situação e uma
  linha com os itens; tocar abre a lista dos produtos ("2× Moranguete" e o
  subtotal; o desconto embaixo) e tocar de novo fecha. A venda aberta continua
  aberta quando a lista é redesenhada. No PC as vendas ficam em colunas.
  Também entram as vendas feitas **fora do app** (maquininha, PDV ou Pix
  direto), lidas do espelho `ip_vendas`, como "Maquininha · Aproximação", "PDV ·
  Dinheiro" ou "Pix", com "Fora Do App" e sem botões. Ficam de fora as do cartão
  já casadas com uma venda do app e, no Pix, uma de mesmo valor até 3 min da
  hora em que a venda Pix do app ficou paga.
- Venda **do PDV deles** (com pedido): a Edge Function lê o detalhe da venda uma
  vez (até 3 por rodada, só das últimas 24 h; `ip_vendas.pedido_itens`,
  migration 052), mostra os itens na lista (só quantidade e nome, sem preço: não
  se sabe se o preço da InfinitePay é da unidade ou da linha) e relê esses produtos para o
  espelho do estoque (o PDV já baixou lá). O detalhe vem de
  `GET /v1/orders/<order_id>` (`items` com descrição, quantidade, preço,
  produto e variação; conferido no HAR de 12/12).
  Venda Aguardando ou Paga tem **Cancelar**: vira Cancelada (fica na lista
  apagada e com o total riscado), sem pergunta, com Desfazer que volta à
  situação de antes. Venda Paga já baixada devolve as unidades ao estoque (ver
  Baixa de estoque). Nenhuma venda é apagada pelo app.

### Pix do balcão

- Finalizar com Pix abre a janela do QR; **Mostrar QR** numa venda Pix
  Aguardando do Histórico reabre.
- O QR é o Pix Copia e Cola do padrão BR Code do Banco Central, montado no app:
  chave CNPJ 47154673000160, nome AMMI STORE, cidade SAO PAULO, valor fixo da
  venda, txid `***`. Sem a integração de link da InfinitePay. O desenho do QR
  vem da biblioteca `qrcode-generator` pelo CDN (carregada só ao abrir; se
  falhar, a janela avisa). A janela é grande (QR proporcional à tela, para o
  cliente ler), sem X e sem Copia e Cola: fecha tocando fora ou no Esc.
- Conferência automática: a leitura do extrato de sempre (a cada ~5 min) traz
  os Pix recebidos nas últimas 24 h (sem a gerente e a AMMI PLASTICOS). Cada
  venda Pix Aguardando das últimas 25 h é paga pelo Pix de **mesmo valor** feito
  entre 2 min antes e 60 min depois dela; a venda mais antiga escolhe primeiro e
  cada Pix paga uma venda só (`infinitepay_venda_id` = `pix:<id do extrato>`).
  Com a janela daquela venda aberta, ela fecha com "Pix Recebido" e confete.
- Com a janela do QR aberta, o app lê o extrato 5 s depois de abrir e depois a
  cada 7 s (até 5 vezes, ~35 s; uma chamada por vez, nunca na pausa por 429)
  para a venda virar Paga sozinha logo que o Pix cai. Por isso, com Pix
  escolhido, o carrinho avisa "Finalize O Pix Com O Cliente Já Com A Câmera
  Aberta".
- Quando a vigia acaba, a janela troca "Aguardando Pagamento…" por "Parou De
  Conferir".
- Janela: Cancelar (desiste da venda), Já Pagou (recomeça a vigia com a 1ª
  leitura na hora; uma vez só por venda, depois fica apagado e só resta Recebi)
  e Recebi (marca paga na mão, sem Pix ligado).
### Baixa de estoque na InfinitePay

- É uma das duas gravações do app no catálogo da InfinitePay (backend .NET,
  `POST /infinitepay/estoque/baixar`, que também faz a devolução; antes a ação
  `baixar_estoque` da Edge, que só responde com `ip_sincronizacao.dono` de
  `vendas_balcao_estoque` = `edge`; a outra gravação é a troca de categoria).
- Toda venda do balcão **paga** criada a partir de 12/12/2026 17:30 baixa
  estoque: dinheiro ao finalizar, Recebi, Pix ou cartão casados. Também roda na
  rodada do extrato (~5 min), para pegar o que ficou para trás.
- Como a InfinitePay não tem "dar baixa", o app faz o que o painel faz: relê o
  produto (`GET /v1/products/<id>`) logo antes e regrava o produto inteiro
  (`PUT`) com a quantidade da variação vendida menos as unidades (nunca abaixo
  de zero). Variação sem controle de estoque não muda. O PUT usa o write-token
  (pedido com o mesmo cookie do read-token, só com escopos de produtos).
- Cada item é reservado no banco antes do PUT (`vendas_balcao_itens.estoque_baixado_em`)
  e solto se o PUT falhar: dois aparelhos nunca baixam o mesmo item duas vezes.
  A venda ganha `estoque_baixado_em` quando todos os itens baixaram.
- Falha passageira (sessão, limite 429, bloqueio) tenta de novo sozinha depois.
  Outra falha grava `estoque_erro`, mostra "Baixa Falhou" e só tenta de novo com
  **Tentar De Novo**.
- **Devolução:** venda Cancelada depois de baixada soma as unidades de volta
  pelo mesmo GET + PUT (migration 044, `vendas_balcao.estoque_devolvido_em`
  reservado antes do PUT e solto se falhar). O app só pede 8 s depois do
  Cancelar (passado o Desfazer); a rodada de ~5 min pega o resto. Na lista:
  Devolução Pendente, Estoque Devolvido ou Devolução Falhou.
- No Histórico, ao lado da hora: Estoque Baixado, Baixa Pendente ou Baixa
  Falhou. A quantidade na lista de produtos cai na hora, sem reler o catálogo.

### Espelho do extrato

- A cada leitura do extrato (~5 min, app aberto) a Edge Function grava os 100
  movimentos mais recentes em `ip_extrato` (migration 049, pelo id, com o
  movimento inteiro em `dados`). Os usos do extrato (salário, Fiado, contas,
  aluguel, Pix do balcão) continuam processando a mesma leitura no servidor.
- Um pagamento da InfinitePay paga no máximo uma venda do balcão: índice único
  em `vendas_balcao.infinitepay_venda_id` (migration 050), também com dois
  aparelhos casando ao mesmo tempo.

- Cada leitura boa do saldo (com a receber e fatura do cartão) vira uma linha
  em `ip_leituras` (migration 051). Os blocos do topo seguem mostrando a leitura
  da hora e o erro quando a sessão cai (é o aviso para renovar).

### Cartão do balcão

- Venda no cartão nasce Aguardando; o valor total é digitado na maquininha.
- Na mesma rodada da leitura do extrato (~5 min, só com o app aberto), o app
  pede a lista de vendas aprovadas da maquininha de ontem e hoje
  (`/v1/orders/reports/sales`, até 100, uma chamada), que o backend grava no **espelho `ip_vendas`** (migration 048; todas, dinheiro
  incluído, com a venda inteira em `dados`). O app lê só a tabela e casa as
  vendas no cartão Aguardando pela mesma regra do Pix: valor bruto igual, entre
  2 min antes e 60 min depois, uma venda da maquininha para cada venda do
  balcão (`infinitepay_venda_id` = `cartao:<id>`). Dinheiro do PDV fica de fora,
  e também **toda venda com pedido** (`order_id`): foi feita no PDV da
  InfinitePay com os produtos escolhidos lá, que já baixou o estoque, então
  casar com um carrinho do app daria baixa dupla. Só a venda digitada na
  maquininha (sem pedido) casa.
- **Cartão sem dúvida** (decisão do Victor, 13/12): para cada valor, se há mais
  carrinhos no cartão aguardando do que vendas livres da maquininha que servem
  a eles, nenhum desses carrinhos casa sozinho. Ficam com "Confira: Valor
  Repetido" no Histórico (aviso "Cartão De Mesmo Valor: Confira No Histórico"
  quando aparece um novo) e o **Recebi** do carrinho certo liga a venda da
  maquininha de mesmo valor mais antiga. Com tantas vendas quanto carrinhos,
  casa normal. O Pix segue casando sozinho (Victor aceita o risco).
- Ao finalizar no cartão, o app confere a maquininha no **mesmo ritmo do Pix**
  (1ª leitura 5 s depois, depois a cada 7 s, até 5 vezes, ~35 s; uma chamada por
  vez, nunca na pausa por 429). Casou: a venda vira Paga, baixa o estoque e
  aparece "Cartão Recebido" com confete. Não casou nesse tempo: fica para a
  rodada de ~5 min.
- Venda no cartão Aguardando tem **Recebi** (marca paga na mão) e Cancelar.

**Quem casa (Pix e cartão do balcão):** a linha `vendas_balcao_conferencia` de
`ip_sincronizacao` (migration 20261214181432 do vcl02/ammi-db) decide, um
escritor só. Com `dono = 'edge'` o **app** casa como descrito acima e o backend
.NET não marca nada. Com `dono =
'backend'` o **backend** casa com as mesmas regras na leitura do extrato (Pix,
também no job de 10 min) e depois do espelho das vendas (cartão, também no job
de 10 min) e manda as marcadas (`balcao.pagas` / `balcao_pagas`); o app não
marca nada, só mostra as dúvidas do cartão, avisa "Pix Recebido"/"Cartão
Recebido" e pede a baixa de estoque. O **Recebi** continua sendo do app.
Voltar = o mesmo update com `'edge'`.

- Um Pix de cliente do Fiado que casar com uma venda do balcão também aparece
  no Fiado para conferir, como antes.

- Falha na leitura sem produtos na tela mostra o motivo curto (Sessão
  InfinitePay Vencida, InfinitePay Pediu Uma Pausa, Resposta Nova Da
  InfinitePay ou Erro Ao Carregar Produtos); com produtos já na tela, eles ficam.

---

## Funcionalidades removidas

Registradas para ninguém estranhar o que sobrou no banco.

### Contas pessoais (2026-10-30, migration 016)

A marcação **Conta pessoal** (bloco próprio, pagamento automático no Salário e
botão para somar valor) deixou de existir. As contas pessoais foram apagadas e a
coluna `contas_pagar.pessoal` foi removida. Os lançamentos que os pagamentos
delas tinham criado no Salário e no Caixa Casa foram mantidos como lançamentos
manuais, sem vínculo, para não alterar saldos. Toda conta agora é comum. As
colunas `conta_pagar_id`/`data_ocorrencia` de `salario_lancamentos`, que
sobraram, saíram na migration 023.

### Calculadora de preço (2026-11-15)

Sugeria preços por faixa de lucro a partir do histórico de vendas, contas fixas
e impostos. Saiu junto com o campo "Tipo de gasto" do cadastro de contas.
A coluna `contas_pagar.categoria` e a tabela `calculadora_config` (migration
019) saíram do banco na migration 023; o backup está na pasta do projeto
(`backups/2026-11-28-banco-sem-uso.json`).

---

## Regras transversais

### Auditoria do banco

A tabela `auditoria_db` registra uma linha para cada `INSERT`, `UPDATE` ou
`DELETE` ocorrido nas tabelas do aplicativo depois da aplicação da migration
008. Cada linha contém data e hora, transação, usuário autenticado quando
disponível, tabela, operação, identificação do registro, estado anterior,
estado novo e um JSON `diferencas` somente com os campos alterados.

A auditoria não registra leituras (`SELECT`), pois elas não modificam dados,
nem alterações de estrutura (`DDL`), que continuam documentadas pelos arquivos
e pelo histórico de migrations. A própria tabela de auditoria não gera logs de
si mesma, evitando recursão.

Usuários autenticados podem consultar a auditoria, mas não inserir, editar ou
apagar suas linhas diretamente. A gravação é feita apenas pelos triggers
internos das tabelas financeiras.

---

### Edição e exclusão de lançamentos

Lançamentos de Caixa Casa e movimentos do Empréstimo e da Roberta não podem
ser editados, mas podem ser excluídos pela lixeira de cada linha, após
confirmação. Excluir uma entrada ou saída recalcula o Caixa Casa. O Salário
não tem mais lista nem lixeira (ver [Sem saldo nem lista na tela](#sem-saldo-nem-lista-na-tela)).

Se a linha foi criada automaticamente ao pagar uma conta, a lixeira desmarca
a ocorrência em Contas a Pagar. A cascata remove todos os efeitos automáticos
daquela baixa, inclusive Caixa Casa e a dívida da Roberta quando
existirem. Isso
evita deixar uma conta marcada como paga sem os lançamentos que a representam.

A única edição disponível em todo o sistema é o valor de uma ocorrência de
Contas a Pagar, e ainda assim porque ali o "lançamento" é uma previsão, não
um fato consumado.

### Exclusão de conta é em cascata

Remover uma conta em "Contas cadastradas" apaga também, por `on delete
cascade`, todas as suas parcelas, exdates, pagamentos e ajustes. Não há
lixeira nem desfazer. Por isso a ação pede confirmação.

### Valores na lista "Contas cadastradas"

O valor exibido ali tem significado **diferente** conforme o tipo:

- Mensal → o valor de **uma** ocorrência (o valor mensal)
- Parcelado → a **soma de todas** as parcelas (o total da conta)

Ajustes pontuais de contas mensais não aparecem nesse número — ele mostra
sempre o valor padrão da conta.

---

## Testes de regressão

A suíte fica no próprio `app.js`, sem framework ou dependência adicional. Para
executá-la, abra a aplicação acrescentando `?testes=1` ao endereço. Exemplo:

```
https://endereco-da-aplicacao/?testes=1
```

Esse modo não autentica, não consulta o Supabase e não altera dados. Ele exibe
uma lista com cada caso aprovado ou reprovado.

Os casos cobrem as regras determinísticas (dinheiro, saldos, comissão e teto,
pagamentos parciais, recorrência, semanas, Fiado, Empréstimo/Cartão/Roberta e
contratos essenciais do HTML). A lista fica nos próprios casos em `app.js`;
não é repetida aqui para não ficar desatualizada.

Continuam manuais as verificações que dependem do banco ou de interação real:
RLS, cascatas, constraints e triggers SQL, sessão de 9 horas, cadastro público
desativado, operações efetivas no Supabase, confirmações destrutivas e aparência
responsiva.
As migrations preservam essas garantias no banco, mas testá-las de verdade
exigiria um Supabase separado para testes — complexidade que este projeto ainda
não justifica.

---

## Comportamentos conhecidos e limitações

Coisas que funcionam assim de propósito, ou que são limitações aceitas.
Registradas aqui para não serem "descobertas" como bug no futuro.

### Saldo do Caixa Casa e o limite de linhas do Supabase

A lista mostra só os 50 lançamentos mais recentes, mas o saldo é somado numa
consulta à parte, sobre o histórico inteiro (até nov/2026 o saldo também usava
só os 50, e o 51º lançamento tirou o "Saldo Inicial" da conta).

O Supabase limita cada consulta a um número máximo de linhas (1000 no padrão
da plataforma). Se o Caixa Casa passar disso, o saldo volta a ficar incompleto
e será preciso somar no banco.

### Comissão e teto são fixos no código

Alterar exige mudar `PERCENTUAL_COMISSAO` ou `TETO_COMISSAO_MES` e republicar.
A mudança não é retroativa: o histórico pode ter percentuais mistos sem
indicação de qual foi usado.

### Contas mensais não têm fim

Por decisão de escopo. Uma conta que precisa acabar deve ser cadastrada como
Parcelada. Se uma conta mensal precisar ser encerrada, a única saída é
removê-la — o que apaga também todo o histórico de pagamentos dela.

### Recorrência só mensal

Não existe recorrência semanal, quinzenal ou anual. Uma conta semanal teria
que ser cadastrada como parcelada com muitas datas (limite de 24).

### Ajuste de valor sem histórico

O ajuste sobrescreve (upsert). Não fica registro do valor anterior nem de
quando foi alterado.

### Ajustes órfãos

Se uma ocorrência mensal com ajuste for pulada (exdate), o ajuste
permanece na tabela sem nunca ser usado. Inofensivo — se a exdate for
removida algum dia, o ajuste volta a valer.

### Conta mensal sempre gera 3 futuras, custe o que custar

A busca pelas 3 próximas ocorrências percorre mês a mês até encontrar 3
datas válidas. Se a conta tiver `data_inicio` muito no futuro, ou muitos
meses seguidos com exdate, o cálculo percorre todos esses meses antes de
achar as 3. Não trava (sempre há um mês futuro válido), mas é um laço sem
limite superior de iterações.

### Chave primária impede duplicatas por data

Como todas as tabelas auxiliares têm PK `(conta_id, data)`, uma conta não
pode ter duas ocorrências no mesmo dia. Isso é irrelevante para contas
mensais (uma por mês), mas **impede cadastrar duas parcelas na mesma data**
dentro da mesma conta.
