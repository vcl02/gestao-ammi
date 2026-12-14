# Instruções para agentes

Projeto pessoal de controle financeiro de uma loja. HTML/CSS/JS puro, sem
build, sem framework, sem dependências instaladas. Backend é Supabase.

**Responda e escreva sempre em português do Brasil** (conversa, comentários no
código, documentação e commits).

## Mapa do repositório

- `index.html`, `style.css`, `app.js` — toda a aplicação (e a suíte de testes)
- `REGRAS.md` — regras de negócio, fonte de verdade
- Migrations do banco **não ficam aqui**: vivem no repo `vcl02/ammi-db` (`supabase/migrations/`)
- `manifest.webmanifest`, `sw.js`, `pwa-icon-*.png` — PWA e logo (os ícones também são a logo da tela de login)
- `extensao-chrome/` — extensão do Chrome que manda a sessão da InfinitePay ao app (não é servida pelo app)
- `BACKUP.md` e `.github/workflows/backup-banco.yml` — backup diário criptografado do banco e como restaurar
- Backend .NET novo (migração aos poucos) vive em outro repo, `vcl02/ammi-backend`; as migrations dele também ficam no `vcl02/ammi-db`

## Leia isto antes de mexer em qualquer lógica

[REGRAS.md](REGRAS.md) é a fonte de verdade das regras de negócio. Leia antes de alterar qualquer cálculo, regra de exibição ou comportamento
de algum módulo.

Se uma mudança alterar alguma regra descrita lá, **atualize o REGRAS.md no
mesmo commit**. Documentação desatualizada é pior que documentação ausente.

## Toda mudança atualiza regras e testes

Toda nova feature ou mudança no projeto deve atualizar, no mesmo trabalho:

1. O `REGRAS.md`, documentando o comportamento novo ou alterado
2. Os testes de regressão, adicionando ou ajustando casos que protejam esse comportamento,
  sempre cuidando para não inflar a quantidade de testes ou repetir algo que já está coberto.

A mudança só é considerada concluída quando documentação e testes também
estiverem coerentes com o código. Ao finalizar, informe quais testes foram
adicionados ou ajustados (quem os executa é o usuário, veja "Testes").

## Preferências de trabalho

### Evite overengineering, sempre

Esta é a preferência mais importante do projeto. O usuário rejeita
explicitamente abstrações prematuras.

- Não crie camadas, interfaces ou indireções que o projeto não precisa hoje
- Não adicione tratamento de erro para cenários que não acontecem
- Três linhas parecidas são melhores que uma abstração prematura
- Escopo fechado: implemente o que foi pedido, não o que talvez venha depois

### Organização em arquivos

Hoje a aplicação vive em `index.html`, `style.css` e `app.js`, separada por
blocos comentados (ex.: `// ===================== CAIXA CASA =====================`).
Não há mais regra de manter só esses três arquivos: o usuário pode decidir
dividi-los quando for oportuno. Mesmo assim, **não crie arquivos novos por
conta própria** — proponha a divisão e espere a decisão. Se novos arquivos
passarem a ser servidos, inclua-os no cache do `sw.js`.

#### Arquivos de suporte da PWA

A instalação pelo Chrome depende de `manifest.webmanifest`, `sw.js` e
dos ícones `pwa-icon-192.png` e `pwa-icon-512.png`. Mantenha o service worker restrito ao
cache da interface: nunca coloque respostas, credenciais ou dados do Supabase no cache.

### Nomes por extenso e HTML semântico

Ids, classes, variáveis e funções novos usam nomes por extenso, sem abreviações,
com o módulo como prefixo (`caixa-casa-`, `salario-`, `contas-pagar-`, `fiado-`;
em JS, `caixaCasa`, `salario`, `contasPagar`, `fiado`). Sufixos: `-formulario`,
`-erro`, `-botao`, `-lista-…`; em JS, `Elemento` para nós do DOM e `Campo` para
inputs. Cada painel do `index.html` é uma `<section>` com `aria-label`, dividida
por comentários de subseção na mesma ordem (cabeçalho, saldo, formulário, lista).
Ícones repetidos ficam como `<symbol>` no topo do `<body>` e entram com `<use>`.

### Comentários sucintos em funções novas

Toda função nova no código leva um comentário curto e simples dizendo o que ela
faz e para que serve. Uma ou duas linhas, sem jargão. Não comente o óbvio linha
a linha: o comentário é sobre a utilidade da função.

### Confirme antes de decidir por conta própria

Quando houver ambiguidade real (nome de campo, comportamento de uma regra,
escopo de uma feature), pergunte em vez de assumir. O usuário responde
rápido e prefere corrigir o rumo antes da implementação, não depois.

## Commits e push

### Ajustes simples: commit e push direto na main

Ajustes visuais pequenos — espaçamento, alinhamento, cor, troca de ícone,
tamanho de fonte — e correções simples, pontuais e sem mudança de schema
podem ser commitados e enviados para `vcl02/gestao-ammi` **sem pedir
confirmação**.

### Todo o resto: confirme antes do push

Features novas, mudanças de schema, alterações amplas de lógica em `app.js`,
refatorações estruturais. Na dúvida sobre a classificação, pergunte.

### Formato

Explique o **porquê** e não só o quê. Termine com
a linha de atribuição do modelo que o sistema indicar na sessão.

## Migrations — cuidado redobrado

As migrations saíram deste repo em 14/12/2026 e vivem em **`vcl02/ammi-db`**, no
formato do CLI do Supabase (`supabase/migrations/<AAAAMMDDHHMMSS>_<nome>.sql`).
Não crie mais `migrations/NNN_*.sql` aqui nem numere pelo "próximo NNN": crie a
migration no `ammi-db` seguindo o `AGENTS.md` de lá (versão = horário UTC; depois de
aplicar pelo MCP, renomeie o arquivo para a versão que o `list_migrations` mostrar).
Um PR que mude o app e o banco vira dois PRs: o da migration no `ammi-db` e o do app aqui.

Só existe o banco de PROD. As queries devem ser sempre **idempotentes**, e
**nunca edite uma migration já aplicada**.

Toda tabela nova precisa de RLS habilitado e a policy `auth_all`, seguindo
o padrão das existentes. Sem isso, a tabela fica inacessível pelo app. Tabelas
deliberadamente somente leitura, como auditoria, usam policy apenas de `select`
e removem as permissões de escrita dos usuários do aplicativo.

## Edge Functions — deploy automático

O workflow `.github/workflows/deploy-supabase.yml` publica todas as pastas de
`supabase/functions/` no PROD a cada push na `main` que mexa nelas (merge de
PR incluído); também dá para rodar à mão em Actions. Não publique Edge
Functions pelo MCP: basta o merge. Depende do secret `SUPABASE_ACCESS_TOKEN`
no repositório.

## Rodar localmente

O projeto é estático, mas precisa de servidor HTTP (o `app.js` usa módulo ES;
abrir o `index.html` direto, via `file://`, não funciona). O usuário usa a
extensão **Live Server** do VS Code (`http://127.0.0.1:5500`). Não há Node nem
`package.json`.

**Atenção: só existe o banco de PROD.** O app local grava de verdade no
Supabase de produção. Para checar sem risco, use `?testes=1`, que não faz login
nem consulta o banco.

## Convenções de código

Armadilhas e convenções do código ficam como comentário no próprio `app.js`,
junto do ponto onde se aplicam (ex.: a chave pública do Supabase e `hojeISO()`).
Leia os comentários antes de alterar essas partes.

## Testes

**Só testes unitários.** A suíte fica no próprio `app.js`: abra `?testes=1` no
navegador. Não criar testes de integração, nem Playwright ou qualquer outra
ferramenta de automação de navegador. Também não usar Node: o projeto não tem
`package.json` nem dependências, e isso não deve mudar.

Mudanças visuais, instalação pelo Chrome e operações reais no Supabase não têm
teste automatizado: exigem verificação manual. Informe isso ao usuário em vez
de afirmar que funcionam.

**Quem roda os testes é o usuário.** O agente não executa a suíte; ao
finalizar, diga quais casos foram adicionados ou ajustados para o usuário
rodar.
