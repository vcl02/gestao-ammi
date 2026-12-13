# Backup do banco

O workflow [`backup-banco.yml`](.github/workflows/backup-banco.yml) roda todo dia
às 03:17 (São Paulo) e pode ser disparado à mão em **Actions → Backup do banco →
Run workflow**.

- Faz `supabase db dump` de roles, schema e dados do banco de PROD.
- **Restaura o dump num Postgres descartável** dentro do job. Se a restauração
  falhar ou não trouxer nenhuma linha, o job fica vermelho e o GitHub manda e-mail.
- Criptografa com [age](https://github.com/FiloSottile/age) usando a chave
  pública do Victor e guarda **só o arquivo criptografado** como artefato do
  Actions por **30 dias** (os mais antigos somem sozinhos).

## Configuração (uma vez)

| Onde (repo → Settings → Secrets and variables → Actions) | Nome | Valor |
|---|---|---|
| aba **Secrets** | `SUPABASE_DB_URL` | URI do **Session pooler** (Supabase → Connect), com a senha do banco |

Use o Session pooler porque os runners do GitHub só falam IPv4 e a conexão direta
do Supabase é IPv6.

A chave **pública** fica em [`.github/backup-age.pub`](.github/backup-age.pub)
(não é segredo). É pós-quântica (`age1pq1...`), então pede **age 1.3 ou mais
novo** para abrir. A chave **privada** (`ammi-backup.key`) fica só com o Victor,
fora do repositório. Sem ela nenhum backup abre. Se ela vazar, gere outra e troque
o arquivo `.pub`.

## Restaurar

1. **Baixar:** Actions → Backup do banco → escolha a execução → **Artifacts** →
   baixe o `backup-AAAA-MM-DD_HHMM`. Vem um `.zip` com o `.tar.gz.age` dentro.
2. **Descriptografar e abrir:**
   ```sh
   age -d -i ammi-backup.key backup-AAAA-MM-DD_HHMM.tar.gz.age > backup.tar.gz
   tar -xzf backup.tar.gz   # gera roles.sql, schema.sql e data.sql
   ```
   (`tar` já vem no Windows 10/11.)
3. **Restaurar num projeto Supabase NOVO e vazio** (nunca por cima do de PROD):
   ```sh
   psql --single-transaction --variable ON_ERROR_STOP=1 \
     --file roles.sql \
     --file schema.sql \
     --command 'SET session_replication_role = replica' \
     --file data.sql \
     --dbname "<URI do Session pooler do projeto novo>"
   ```
   Use um `psql` de versão igual ou maior que a do banco (hoje Postgres 17).
   Depois, aponte `SUPABASE_URL` e a chave anon do `app.js` para o projeto novo e
   publique as Edge Functions nele.

## Teste de restauração

- **Automático, todo dia:** o próprio job restaura o dump antes de criptografar.
  O resumo da execução mostra quantas linhas voltaram em cada tabela do `public`.
- **Manual, uma vez por mês:** baixe o backup mais recente e rode só o passo 2.
  Isso prova que a chave privada que você guardou abre os backups, o que o job
  não tem como testar.
