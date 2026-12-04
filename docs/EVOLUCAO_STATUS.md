# Evolução — status de execução

Fonte da direção: `docs/CONTROLE_DE_CONTAS_PLANO_DE_EVOLUCAO.md`. Branch de trabalho: `feat/evolucao-financeira` (criada a partir de `main` @ `f80e3a1`).
Este arquivo nunca contém valores financeiros reais. Ele serve de memória para retomar o trabalho.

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
| 1 | 3.4 Centavos e migrações | A fazer | — | — |
| 1 | 3.5 Backup/restauração na interface | A fazer | — | — |
| 1 | 3.6 Fixtures sintéticas e CI | A fazer | — | — |
| 2–9 | ver plano | A fazer | — | — |

## Bloqueios
- Repositório remoto privado e sanitizado: sem bloqueio.
- 3 testes locais (`test/local/reconcile.test.js`) esperavam baixa automática com 2+ contas, usando a conta principal como fallback; pela regra 3.2 o extrato agora vai para a revisão. Decisão pendente do usuário (ajustar esses testes vinculando a origem antes); não foram editados.
