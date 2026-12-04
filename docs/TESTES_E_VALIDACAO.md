# Testes e validação

Tudo roda em `app/` com Node 24 (`node:sqlite`). Dados sempre sintéticos; banco, pastas de entrada e de backup dos testes são temporários. Nenhum teste usa o banco real nem a porta 3000 (os servidores de teste usam as portas 3101, 3110, 3111 e 3121 a 3124, em 127.0.0.1).

## Comandos

| Comando | O que roda |
|---|---|
| `npm test` | `scripts/run-tests.js`: `test/*.test.js` e, se existir nesta máquina, `test/local/*.test.js` (dados reais; fora do Git) |
| `npm run test:public` | só `test/*.test.js` (é o que o CI exercita) |
| `node --test --test-concurrency=1 "test/*.test.js"` | equivalente direto da suíte pública |
| `node --test --test-concurrency=1` | suíte completa por descoberta automática do Node (inclui `test/local`) |
| `npm run privacy-check` | verificação de privacidade do que está no Git (e dos arquivos novos não ignorados) |

Os testes devem ser executados com `--test-concurrency=1` (portas e variáveis de ambiente compartilhadas). Redirecione a saída para arquivo e procure `^ℹ (pass|fail)` e `^✖`.

## Resultados (04/12/2026, Windows 11, Node 24.16)

| Execução | Total | Aprovados | Falhos | Pulados |
|---|---|---|---|---|
| Baseline antes do item 3.5/3.6 (pública) | 96 | 96 | 0 | 0 |
| Baseline antes do item 3.5/3.6 (completa) | 352 | 352 | 0 | 0 |
| Pública depois | 132 | 132 | 0 | 0 |
| Completa depois | 388 | 388 | 0 | 0 |
| Simulação do CI (só versionados + novos, sem `test/local` e sem `seed.local.js`, `DADOS_BASE` inexistente, `npm ci` + `privacy-check` + `npm test`) | 132 | 132 | 0 | 0 |

O único teste que depende de ambiente é o do PDF real do Mercado Pago (`fixtures.test.js`): precisa do `pdftotext` (poppler) e é pulado com o motivo se ele não existir. Nesta máquina ele rodou (poppler do winget); o CI instala `poppler-utils`. A simulação do CI foi feita no Windows: Linux e fim de linha CRLF não foram exercitados (o `.gitattributes` mantém as fixtures byte a byte); a primeira execução real do workflow no GitHub ainda não aconteceu.

Mudança em teste existente (justificada): `autobackup.test.js` passou a ignorar `backup-status.json` na listagem da pasta de cópias, arquivo novo e deliberado do item 3.5.

## Itens da matriz (plano, seção 12) cobertos pelos novos testes

| V | Cobertura | Arquivo |
|---|---|---|
| V31 Backup, corrupção e restauração | backup manual verificado e estado; falha persistida e limpa; cópias corrompidas (sem cabeçalho, truncada, cabeçalho zerado, vazia) recusadas; restauração com confirmação, cópia pré-restauração e rollback ponta a ponta; restauração cancelável; cópia alterada entre pedido e partida não é aplicada; banco atual ilegível (`-bruto`); restauração offline `scripts/restore.js` (inclui recusa com banco em uso); criptografia (round-trip, senha errada, adulteração de texto/cabeçalho/tag, parâmetros fora do limite, senha nunca gravada) | `test/backup.test.js` |
| V32 Sem sessão, arquivo inválido, entrada malformada | 401 nas rotas novas (mesmo com corpo malformado); JSON inválido/array/tipo errado/corpo grande; `Cache-Control: no-store`; upload acima do limite (413 antes de ler), tipo/nome/PDF inválidos, nome com caminho; limite de login e de importação; sessão (cookie, expiração por inatividade e absoluta, revogação, troca de senha); Host/Origin e bind 127.0.0.1; PDF sem shell/com timeout/sem temporários | `test/security.test.js` |
| V38 Atualização e rollback em base temporária | restaurar cópia de esquema v1 e v4 migra, preserva dados e deixa o backup da migração; esquema futuro recusado (pedido, marcador forjado e cópia criptografada); cópia sem tabelas essenciais recusada | `test/backup.test.js` |
| 3.6 Fixtures e privacidade | OFX de cartão, OFX de conta (vinculada, 2 contas, sem identidade, USD), CSV Nubank, Mercado Pago (válida, total divergente, não-fatura, ilegível, PDF real), regras do `privacy-check` por caminho e conteúdo e a CLI em repositório Git temporário | `test/fixtures.test.js` |

Contagem dos arquivos novos: `backup.test.js` 15, `security.test.js` 11, `fixtures.test.js` 10 (36 no total; 96 + 36 = 132 na suíte pública).

Os demais itens V (V01 a V30, V33 a V37, V39 em diante) pertencem a outras tarefas e seguem nos arquivos de teste anteriores ou ainda a fazer; esta tabela não os reivindica.


## Ensaio de restauração com cópia do banco real (local, 04/12/2026)
Usando `scripts/restore.js` sobre uma cópia isolada (VACUUM INTO) do banco real: restaurar uma cópia anterior e depois fazer rollback pela cópia `contas-pre-restore-*`. Resultado: restauração aplicada, `integrity_check` ok e contagens preservadas; o rollback voltou exatamente ao estado anterior. O banco real não foi tocado.
