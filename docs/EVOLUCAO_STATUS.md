# Evolução — status de execução

Fonte da direção: `docs/CONTROLE_DE_CONTAS_PLANO_DE_EVOLUCAO.md`. Branch de trabalho: `feat/evolucao-financeira` (criada a partir de `main` @ `f80e3a1`).
Este arquivo nunca contém valores financeiros reais. Ele serve de memória para retomar o trabalho.

> Execução do pacote V2 (10/12/2026, branch `feat/controle-contas-produto-v2`): ver `docs/EXECUCAO_PRODUTO_V2_STATUS.md`.

## Ambiente (Fase 0)

| Item | Estado |
|---|---|
| Node / npm | v24.16.0 / 11.13.0 (`node:sqlite` disponível) |
| Leitor de PDF | `pdftotext` 4.06 do **Xpdf** (não é o Poppler); o Mercado Pago já é lido com ele |
| Esquema do banco | `user_version` = 5; `integrity_check` = ok; `foreign_key_check` = 0 pendências |
| Backup consistente da baseline | `backups/fase0/contas-baseline-2026-12-04.sqlite` (VACUUM INTO; fora do Git) |
| Tabelas | 22 (contagens registradas só no backup local; nada pessoal aqui) |
| Páginas do frontend | 13: account, alerts, cards, categories, forecasts, imports, income, inst, loans, overview, saldo, subs, tx |
| Rotas HTTP | cerca de 40 em `app/server.js` (bind 127.0.0.1) |
| Testes na baseline | 313 aprovados, 0 falhos (suíte completa, `--test-concurrency=1`, com dados locais). Depois da Fase 1.1: 324 no total (71 públicos + locais) |
| Testes locais | `app/test/local/` e `app/seed.local.js` ficam fora do Git e rodam só nesta máquina |

## Tabela de execução

| Fase | Tarefa | Estado | Evidência | Próximo passo |
|---|---|---|---|---|
| 0 | Inventário e ambiente | Validado | tabela acima | — |
| 0 | Backup consistente e integridade | Validado | VACUUM INTO + integrity_check ok | — |
| 0 | Ambiente de teste isolado | Implementado | helpers de teste usam `:memory:` e pastas temporárias | registrar o smoke test em porta alternativa |
| 1 | 3.1 Dados pessoais fora do código (seeds, testes, docs) | Validado | auditoria: 630 valores reais do banco cruzados com os arquivos versionados = 0 ocorrências pessoais; suíte pública sem arquivos locais 71/71; suíte completa 324/324 | — |
| 1 | Histórico do GitHub com dados pessoais | Validado | com autorização do usuário: repositório apagado e recriado privado com 1 commit sanitizado; o SHA antigo não existe mais no remoto. O histórico antigo fica só local, nas branches `historico-privado-*` (nunca enviar) | o usuário decide quando tornar público |
| 1 | 3.2 Vínculo extrato ↔ conta (sem fallback silencioso) | Implementado | origem BANKID/BRANCHID/ACCTID → conta (`account_origins`, hash com sal + máscara; número nunca gravado); fila `import_reviews` sem alterar saldo; BRL e data futura rejeitados; histórico de saldo com `source`. Testes sintéticos V03, V04, V05 e migração v5 em `bank-origin.test.js` (12), rotas em `recon-api.test.js`. UI: Importar (vincular/criar conta/descartar) e Saldo (desvincular) | validar no banco real depois do backup `contas.backup-v5.sqlite` (feito na primeira partida); vincular a origem do extrato já importado |
| 1 | 3.3 Conciliação com estados e central de revisão | Implementado | estados confirmado/sugerido/ambíguo/não conciliado/desfeito (+ignorado) persistidos em `recon_items`; regra de baixa automática em `DECISOES_TECNICAS.md`; V06–V11 em `reconcile-states.test.js` (12) e `recon-api.test.js` (3); central `#/conciliacao` verificada em servidor descartável com dados sintéticos. Suíte pública 96/96; completa 349/352 (3 locais, ver Bloqueios) | decidir os 3 testes locais; informar o titular na central |
| 1 | 3.4 Centavos, integridade e datas | Implementado (migração física das colunas ADIADA por critério) | `app/money.js` (política de arredondamento + soma/divisão em centavos) e núcleo refatorado (`queries`, `credits`, `limits`, `loans`, `cashflow`, `forecasts`, `recurrences`, `insights`, `recon`); inventário de 26 colunas `REAL` em `ARQUITETURA.md`; auditor somente leitura `scripts/money-audit.js` + ensaio de migração em cópia (`moneymigration.js`); `integrity.js` (órfãos sem FK) em `GET /api/integrity` e no log da partida; 8 índices novos; V16/V17 em `datas-valores.test.js`. Defeito corrigido: ruído de float em `summary().dest`. Suíte pública 161/161; completa 417/417 | rodar `node scripts/money-audit.js <banco> --dry-run --strict` no banco real (somente leitura); migrar as colunas só quando zero ruído e paridade (critérios em `DECISOES_TECNICAS.md`) |
| 1 | 3.5 Backup, recuperação e segurança local | Implementado | `backup.js` + rotas `/api/backup/*` + seção "Backup e privacidade" em Minha conta: estado (última cópia válida, resultado, pasta, retenção 14, falha persistida em `backup-status.json`), backup manual (VACUUM INTO + integrity_check), restauração assistida com confirmação digitada, validação (integridade, `user_version` ≤ atual, tabelas), cópia pré-restauração e troca na partida antes de abrir o banco, rollback, `scripts/restore.js` offline, cópia criptografada `.ccbk` (AES-256-GCM + scrypt). Segurança: no-store em /api, expiração por inatividade (`sessions.last_seen`), 413 por Content-Length, limite de tentativas também na importação. V31/V32/V38 em `backup.test.js` (15) e `security.test.js` (11); procedimento em `docs/PRIVACIDADE_E_RECUPERACAO.md`. Suíte pública 132/132; completa 388/388 | ensaiar a restauração em cópia do banco real (aplicativo fechado) e decidir o tempo de inatividade (padrão 7 dias); ativar BitLocker é decisão do usuário |
| 1 | 3.6 Fixtures sintéticas e CI | Implementado (CI ainda não executado no GitHub) | fixtures em `app/test/fixtures/` (OFX cartão e conta, identidade ausente, USD, CSV Nubank, texto Mercado Pago válido/divergente/não-fatura/ilegível) + `fixtures.test.js` (10, inclui PDF real via pdftotext, pulado com motivo sem o leitor); `.github/workflows/ci.yml` (ubuntu, Node 24, poppler-utils, `npm ci`, `privacy-check`, `npm test`); `npm run privacy-check`; `.env.example`; `engines` >=24. Simulação local do CI (arquivos versionados + novos, sem `test/local` nem `seed.local.js`, `DADOS_BASE` inexistente, `npm ci` + `privacy-check` + `npm test`): 132/132 | confirmar a primeira execução do workflow no GitHub (Linux e fim de linha não foram exercitados localmente) |
| P0 | Pacote de correções de faturas (09/12/2026, branch `fix/faturas-pagamentos`) | Implementado (homologação com dados reais NÃO executada) | `invoice_payments` + refs (aditivo, backup `contas.backup-pre-pagamentos.sqlite` antes da 1ª criação); restante = max(0, obrigação − pagamentos aplicados) igual no fluxo, resumo e Cartões; PDF/OFX/CSV ligados por referência; T01–T19 sintéticos verdes; suíte pública 199/199 | homologar numa cópia do banco real (autorização do dono) e só então reiniciar o servidor |
| 2–9 | ver plano | A fazer | — | — |

## Bloqueios
- Repositório remoto privado e sanitizado: sem bloqueio.
- 3 testes locais (`test/local/reconcile.test.js`) esperavam baixa automática com 2+ contas, usando a conta principal como fallback; pela regra 3.2 o extrato agora vai para a revisão. Decisão pendente do usuário (ajustar esses testes vinculando a origem antes); não foram editados.


## Retomada (pacote de faturas, 09/12/2026)
- Branch `fix/faturas-pagamentos` (a partir de `feat/evolucao-financeira` @ `2363f81`). Gates G0–G5 com testes sintéticos; ver commits `Faturas G1`…`G5`.
- Ao reiniciar o servidor real, o banco ganha as tabelas `invoice_payments`/`invoice_payment_refs` (user_version continua 5) e os parciais já confirmados viram pagamentos. Rollback: restaurar `contas.backup-pre-pagamentos.sqlite` e voltar a branch anterior.
- Limite conhecido: desfazer a linha do extrato de um pagamento que também veio da fatura do cartão reverte o pagamento inteiro (as duas referências).

## Retomada (sessão encerrada em 04/12/2026)
- Último marco: 3.4 implementada (centavos no núcleo, auditoria, integridade, índices). Auditoria do banco real (`node scripts/money-audit.js contas.sqlite --dry-run --strict`): 26 colunas, 0 valores com ruído, 0 meses com diferença, paridade OK, "limpo para migrar: SIM". A migração física para INTEGER (v6) **não** foi executada; os critérios estão em DECISOES_TECNICAS.md.
- **Bloqueio aberto (investigar primeiro):** a suíte completa dá 416/417. Falha o teste local `test/local/revisao-ordem.test.js` ("item 2 com o histórico inteiro: ordem alfabética, inversa e embaralhada..."): numa das ordens de importação some uma parcela projetada do Mercado Pago (Parcela 6/12). Ele passava antes da 3.4 (388/388). Suspeita: mudança de arredondamento em `lib.round2`/`money.js` afetando `inst_key` ou a projeção de parcelas em `installments.js`. Passo seguinte: rodar só esse teste no commit `0500d82` (antes da 3.4) e depois aqui, para isolar.
- O servidor real **não** foi reiniciado com o código da 3.4: continua rodando o código até a 3.6. Só reinicie depois de resolver o bloqueio acima.
- Testes públicos: 161/161; privacy-check ok.
- Próximo depois disso: Fase 2 (movimentações bancárias completas, §4 do plano).
- Abra o Claude Code na pasta do projeto (não em `Dados Base`), para carregar o CLAUDE.md e os plugins do projeto.
