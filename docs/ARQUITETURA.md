# Arquitetura (resumo por módulo)

Node 24 + `node:sqlite`, JavaScript puro, frontend estático em `app/public` (ES modules). Servidor só em `127.0.0.1`. Este arquivo cresce por fase; veja `docs/DECISOES_TECNICAS.md` para o porquê das regras.

## Extratos de conta e conciliação (Fase 1, itens 3.2 e 3.3)

```
pasta de entrada (.ofx) ──► lib.parseOFX ──► importer.importBank
                                               │  origins.identity/resolve   (banco+agência+conta → conta)
                                               ├─ sem vínculo inequívoco ─► import_reviews (nada muda)
                                               ├─ grava account_balances (source = arquivo) + imports(account_id, origin_id)
                                               └─ reconcile.applyReconcile ─► recon_items (estados)
                                                     ├─ confirmado → cashflow.mark + auto_marks (origem)
                                                     └─ erro → imports.recon_error (reprocessável)
Saldo / Importar / Conciliação (UI) ◄── server.js ◄── recon.js (Confirmar · Vincular · Ignorar · Desfazer)
```

| Módulo | Papel |
|---|---|
| `app/origins.js` | identidade da origem (HMAC + máscara), vínculo, regra de primeira importação, fila `import_reviews` |
| `app/importer.js` | `importBank` (resolve conta, grava saldo com origem, concilia), `resolveReview`, `dismissReview`, `reprocessReconcile`, releitura única de extratos antigos |
| `app/reconcile.js` | `matchPayments` (puro, inalterado), `analyze`/`judge` (estados e evidência), `applyReconcile`, `saveItem`, `backfill` |
| `app/recon.js` | central de revisão: lista agrupada por estado e as ações do usuário sobre `recon_items` |
| `app/cashflow.js` | `simulate` expõe `overdue` (V11); `collect` abate pagamento parcial confirmado; `mark` vira itens `desfeito`; `compute().recon` traz as pendências |
| `app/public/js/pages/conciliacao.js` | central (`#/conciliacao`), seções por estado, linhas finas |
| `app/public/js/pages/imports.js` | cartão "Extratos aguardando vínculo" (vincular, criar conta, descartar) |
| `app/public/js/pages/saldo.js` | avisos de pendência, "Vencidos, a confirmar", origem vinculada por conta (desvincular) |

Tabelas novas (todas aditivas): `account_origins`, `import_reviews`, `recon_items`. Colunas novas (nulas): `account_balances.source/prev_balance`, `imports.account_id/origin_id/recon_error`, `auto_marks.by_user`.
