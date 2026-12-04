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

## Valores monetários (Fase 1, item 3.4)

**Convenção.** Contrato da API e colunas atuais: reais como número JSON com no máximo 2 decimais (`REAL`). No núcleo, toda soma/subtração de dinheiro acumula em **centavos inteiros** (`app/money.js`) e converte só na fronteira. Variável `xxxC`/`cents` = centavos; `reais` = 2 decimais; nunca os dois na mesma variável. Taxas (%), quantidades e fatores não são dinheiro.

**`app/money.js`.** `toCents` (metade se afasta do zero no 3º decimal; protege ruído binário normalizando `|v|*100` a 15 dígitos; não finito vira `NaN`, nunca 0), `fromCents` (sem `-0`), `round2` (= `lib.round2`, política única), `sumCents`/`sumReais`/`addReais`, `splitCents(total, n)` (as n−1 primeiras = `trunc(total/n)`, a última absorve o resto: 100,00/3 → 33,33 + 33,33 + 33,34) e `isNoisy` (|v·100 − round(v·100)| > 1e-6, critério do auditor e da migração). `MONEY_COLUMNS`/`RATE_COLUMNS` são o inventário abaixo; `test/money.test.js` falha se surgir coluna `REAL` fora dele e vigia (lint) os agregadores críticos contra somas em float.

**Inventário das colunas `REAL` monetárias** (13 tabelas, 26 colunas):

| Tabela | Colunas |
|---|---|
| `tx` | `amount` (sempre positivo; `kind='estorno'` abate) |
| `incomes` | `amount`, `to_joint` |
| `imports` | `balance` (negativo = a pagar, positivo = crédito) |
| `cards` | `limit_value`, `used_reported` |
| `limit_groups` | `limit_value`, `used_reported`, `external_used`, `external_ref` |
| `loans` | `principal`, `installment`, `contract_total`, `released`, `iof` |
| `loan_payments` | `amount` |
| `account_balances` | `balance`, `prev_balance` |
| `auto_marks` | `row_amount`, `diff` |
| `recon_items` | `row_amount`, `diff` |
| `import_reviews` | `balance` |
| `recurrences` | `amount` |
| `forecasts` | `amount`, `suggested` |

Fora da conversão (taxa, precisão própria): `loans.monthly_rate`, `loans.cet_year`, `loans.annual_rate`. Dinheiro fora de coluna `REAL`: `settings.conj_total` e `settings.conj_invest` (texto, lidos com `Number` e somados em centavos) e `tx_superseded.row_json` (cópia JSON de uma linha de `tx`; acompanha a coluna de origem).

**Onde se soma dinheiro em JS** (todos em centavos inteiros após a 3.4): `queries.js` (receitas, totais por mês/cartão/categoria/modalidade/estabelecimento, parcelas futuras, contratos, fluxo e resultado, destino da renda, faturas por cartão), `credits.js` (crédito de fatura, `max(0, compras − crédito)`), `limits.js` (conhecido por pool, conciliação, totais), `loans.js` (parcelas, juros, total por mês), `cashflow.js` (já era; agora usa `money`; total da fatura em centavos), `forecasts.js`/`recurrences.js`/`pattern.js` (já eram centavos; trocaram as cópias locais por `money`), `insights.js` (somas dos alertas), `recon.js` (diferença da baixa manual). Comparações de tolerância (`TOL`, `PAIR_TOL`, 1%, tolerância de limite) e o valor presente de empréstimo (`monthly_rate`, estimativa) ficam como estão.

**Parcelas com centavos residuais.** O app não gera cronograma a partir de um total: parcelas reais entram como vêm e a projeção copia o valor da última parcela real (o contrato casa pela tolerância de centavos). `splitCents` documenta a convenção (resto na última) para quando houver entrada por valor total.

**Integridade.** `app/integrity.js`: `integrity_check`, `foreign_key_check` (nada declara FK) e órfãos por `LEFT JOIN` explícito, só contagens; exposta em `GET /api/integrity` (exige sessão) e registrada uma linha na partida do servidor (adiada, não bloqueia). Índices novos (idempotentes) em `db.js`: `ix_tx_card_month`, `ix_tx_file`, `ix_tx_instkey`, `ix_imports_card_month`, `ix_auto_row`, `ix_reclinks_uid`, `ix_origins_account`, `ix_recon_file`.
