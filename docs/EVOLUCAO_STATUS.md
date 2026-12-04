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
| 1 | 3.2 Vínculo extrato ↔ conta (sem fallback silencioso) | A fazer | — | — |
| 1 | 3.3 Conciliação com estados e central de revisão | A fazer | — | — |
| 1 | 3.4 Centavos e migrações | A fazer | — | — |
| 1 | 3.5 Backup/restauração na interface | A fazer | — | — |
| 1 | 3.6 Fixtures sintéticas e CI | A fazer | — | — |
| 2–9 | ver plano | A fazer | — | — |

## Bloqueios
- Nenhum no momento. O repositório remoto é privado e sanitizado.
