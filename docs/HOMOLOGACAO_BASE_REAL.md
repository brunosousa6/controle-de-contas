# Homologação em uma cópia da base real

Procedimento para o dono conferir, numa **cópia** do banco real, que uma versão nova (migração, conciliação, pagamentos de fatura) não muda nenhum valor sem querer.
Ferramenta: `app/scripts/homologar.js` (`npm run homologar -- ...`). Testada só com bancos sintéticos (`app/test/homologar.test.js`).

> **Exige autorização do dono.** Nenhum agente executa este procedimento sobre dados reais: ele é rodado por você, na sua máquina.
> **Nunca versione as saídas.** Os retratos (`.json`) têm valores em centavos por cartão e conta. Guarde-os só em `backups/homologacao/` (pasta já ignorada pelo Git) ou outra fora do repositório. Rode `npm run privacy-check` antes de qualquer commit.

## Garantias

- A origem só é lida (conexão somente leitura). O servidor real não precisa parar.
- `copiar` nunca sobrescreve um destino existente e recusa destino igual à origem.
- O retrato abre o banco em modo somente leitura e guarda só agregados: contagens por tabela, centavos por fatura (bruto, aplicado, restante, excesso), saldo oficial mais recente por conta, fluxo de caixa e contagens por estado. As chaves usam ids internos (`cartao:3|2026-12`); não há nomes nem descrições de lançamentos.
- Reverter = descartar a cópia. O banco real não é alterado em nenhum passo.

## Passo a passo (PowerShell, na pasta `app/`)

1. **Copiar** o banco real para fora do Git.
   ```
   $h = "..\backups\homologacao"; New-Item -ItemType Directory -Force $h | Out-Null
   npm run homologar -- copiar contas.sqlite "$h\copia.sqlite"
   ```
   Esperado: `integrity_check ok` e `foreign_key_check: 0 violação(ões)`. Se a integridade falhar, a cópia é apagada e nada mais deve ser feito. Violações de chave estrangeira são avisadas, mas a cópia é mantida (podem já existir na base real): anote o número.
2. **Retrato antes**, fixando a data para as duas medições serem comparáveis.
   ```
   npm run homologar -- retrato "$h\copia.sqlite" "$h\antes.json" --hoje 2026-12-11
   ```
3. **Subir uma instância de desenvolvimento** apontando para a cópia, na porta 3100 (nunca a 3000). A partida aplica as migrações na cópia.
   ```
   $env:PORT = "3100"; $env:DB_PATH = (Resolve-Path "$h\copia.sqlite").Path
   $env:INBOX_DIR = (New-Item -ItemType Directory -Force "$h\inbox-vazia").FullName
   $env:AUTO_BACKUP_DIR = (New-Item -ItemType Directory -Force "$h\auto").FullName
   node server.js
   ```
   - `INBOX_DIR` e `AUTO_BACKUP_DIR` ficam fora do real: sem isso o servidor leria `Dados Base/` e gravaria backups na pasta real. Para testar também a importação de arquivos novos, copie só esses arquivos para `inbox-vazia`.
   - `SEED_LOCAL`: deixe o padrão (sua `seed.local.js`) para que a cópia se comporte como a base real; as marcas de semente já estão gravadas no banco. Não defina `TEST_TODAY`.
   - Abra `http://127.0.0.1:3100`, entre, navegue (Resumo, Faturas, Revisão, Fluxo) e execute as ações que a versão nova mudou. Depois encerre só este processo com Ctrl+C.
4. **Retrato depois** e **comparar**.
   ```
   npm run homologar -- retrato "$h\copia.sqlite" "$h\depois.json" --hoje 2026-12-11
   npm run homologar -- comparar "$h\antes.json" "$h\depois.json"
   ```
   - Código de saída 0: nenhuma mudança de valor em centavos. Contagens (linhas por tabela, estados da central) mudam sem falhar; use `--estrito` para falhar também nelas.
   - Código de saída 1: algum valor mudou (`INESPERADO chave: antes -> depois (delta)`). Se a mudança é a esperada (por exemplo, a nova versão passa a abater pagamentos de uma fatura), repita com `--permitir <prefixo>`, como `--permitir cartoes.cartao:3|2026-12.`; sem esse aval, trate como defeito.
5. **Descartar** a cópia (rollback). Apague `copia.sqlite` e os `.json`. Para repetir o ensaio, volte ao passo 1. Para voltar a um ponto intermediário, guarde um arquivo da cópia antes da ação (`Copy-Item`) e copie de volta por cima.
6. Só depois de um resultado limpo (ou de mudanças explicadas) aplique a versão nova ao banco real, com backup manual feito antes (ver `docs/PRIVACIDADE_E_RECUPERACAO.md`).

## O que cada chave significa

| Chave | Conteúdo |
|---|---|
| `user_version`, `tabelas.<t>` | versão do esquema e linhas por tabela |
| `cartoes.cartao:<id>\|AAAA-MM.*_cents` | fatura: bruto, aplicado, restante e excesso, na mesma conta do Resumo |
| `contas.conta:<id>.ancora_*` | data e saldo oficial mais recente da conta |
| `fluxo.*` | saldo inicial, final e mínimo do fluxo e fechamento por mês (consolidado) |
| `recon.<estado>`, `pagamentos.<status>` | contagens da central de conciliação e dos pagamentos de fatura |

Só as chaves que terminam em `_cents` contam como valor para o código de saída 1.
