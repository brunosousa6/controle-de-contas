# API v2 — Controle de contas

Servidor em `127.0.0.1` (Node 24, `node:http`, `node:sqlite`). Toda rota `/api/*` exige cookie de sessão (`sid`), exceto `POST /api/login`. Valores em reais (número JSON). Datas `AAAA-MM-DD`, meses `AAAA-MM`. Erros: `{ "error": "mensagem" }` com 400/401/403/404/409/413/415/429/500.

## Regras de dados
- `month` de um lançamento = mês de **vencimento da fatura** (não o da compra). OFX: `DTASOF` do arquivo. CSV Nubank: data no nome (`Nubank_AAAA-MM-DD`, aceita ` (1)`). `DTASOF` zerado (ex.: "Próxima Fatura") ou CSV sem data no nome: calculado pelo fechamento/vencimento do cartão (compra no dia de fechamento vai para a fatura seguinte; `due_real=0`).
- `date` = data da compra; `due_date` = vencimento da fatura; `charge_date` = mesmo que `due_date` (compat com o front v1).
- Reimportar atualiza `month`/`due_date`. Fatura real de outro arquivo nunca é sobrescrita por estimativa; linhas que saíram do arquivo são removidas (menos as com categoria manual/ignoradas); fatura fechada substitui parcial do mesmo cartão/mês.
- Parcelas projetadas (`projected=1`) = mês da última parcela real + k. Contrato = cartão + loja + total + valor (tolerância 0,05) + mês da 1ª parcela. Projeções são reconstruídas a cada importação. Projeção nunca é tratada como gasto completo.
- **Fatura aberta/parcial ("Próxima Fatura")**: `open=true` quando o nome do arquivo contém `Proxima` (normalizado) **ou** o saldo (`BALAMT`) é zero e há linhas. Nesse caso `DTASOF` é a data da última compra, **nunca** o vencimento: o vencimento é o da fatura seguinte à última fechada do mesmo cartão (jan/2027: Visa 2027-01-05, Elo 2027-01-10) e `due_real=0`. Em `summary`: `byCard[].open`, `byCard[].invoiceStatus` (`aberta|fechada|projetada|sem-dados`) e `monthStatus.openInvoices`; `imports.open` marca o arquivo. A UI rotula "aberta/parcial", não mostra fatura aberta com saldo 0 como paga e não a usa em comparação mês a mês (`aumento` ignora faturas abertas). Quando a fechada chega, ela substitui a parcial sem duplicar. Parcela real (ex.: `MP*MERCADOLIV 03/09`) substitui a projetada; as demais continuam projetadas; o sufixo ` BR` não cria contrato novo. Cópia `(1)` de um arquivo não duplica.
- **Lançamento "em processamento"** (`tx.pending=1`, sempre `manual=1`): compra vista no app do banco que ainda não veio no OFX (semente opcional de `seed.local.js`, ex.: `EC*LOJAEXEMPLO` 12,50 em 2026-12-01, Elo, fatura jan/2027; `settings.seed_pending_v1`). Entra na fatura/mês do cartão; quando chega no OFX do mesmo cartão com data ±3 dias, mesmo valor e mesma marca/estabelecimento, o real substitui e o manual sai (`replacedPending` no resultado da importação), sem duplicar. Exemplo: Elo = 20,00 real + 12,50 em processamento = 32,50 (+ parcelas projetadas).
- Só os 4 finais do cartão são guardados (`last4`); `match` usa `acct:NNNN`.
- Sem receita cadastrada no mês: `saldo` = `null` (não negativo), `hasIncome=false`.
- Parcela de empréstimo (débito em conta) é valor contratado, nunca projeção, e fica fora dos cartões e do filtro de cartão.
- Cartões: não há cartão padrão no código. A semente de cartões (nome, fechamento/vencimento, final, regra de casamento) vem do arquivo local `seed.local.js` (não versionado; formato em `seed.local.example.js`); sem ele o banco começa sem cartões e o usuário cadastra em `/api/cards` (`closing_day`/`due_day` editáveis; fechamento não confirmado é suposição). Limites vêm da semente idempotente de limites (ver "Limites compartilhados"); cartão sem limite fica `null` ("informar limite" na UI). Cartão sem fechamento/vencimento (`null`) é aceito pela UI e não quebra a importação.

## Autenticação e segurança
- Não existe usuário padrão. Primeiro usuário vem de `user_admin`/`pass_user_admin` do `.env` (senha 8+). `TEST_USER`/`TEST_PASS` só valem com `DB_PATH` definido. Sem credencial o servidor não sobe e imprime mensagem.
- `Host` deve ser `127.0.0.1|localhost|[::1]:PORT` (senão 403). Mutações: se houver `Origin` deve ser local (senão 403); `Sec-Fetch-Site: cross-site` = 403; corpo não-GET precisa de `Content-Type` json/octet-stream/text-plain (415). JSON inválido = 400. Corpo vazio vale `{}`.
- `POST /api/login {username,password}` -> `{ok,username}` + cookie. 5 falhas = 429. `GET /api/me` -> `{id,username}`. `POST /api/logout` encerra só a sessão atual. `POST /api/user {current_password,username?,new_password?}` (senha nova 8+); troca de senha encerra as outras sessões.
- Estático: só `app/public` e `/vendor/chart.js`. MIME: html, js, css, svg (com CSP restrita), png, jpg/jpeg, webp, json, ico; `nosniff`.

## GET /api/summary?month=AAAA-MM&card=ID
`card` opcional (id inexistente 404, inválido 400). `month` fora do intervalo conhecido (até ±10 anos) é aceito e devolve zeros. Com `card`, só `totals.gastos`, `byCategory`, `byModality`, `bySource`, `topMerchants`, `parcelas`, `futureInstallments`, `faturas` são filtrados; receitas, conjunta, empréstimos, sobra, `flow`, `dest` continuam globais (`totals.scope`).

```jsonc
{
  "month": "2026-12",
  "months": ["2026-12", "...", "2028-07"],          // todos os meses (inclui vencimentos de empréstimos)
  "flow": [{ "month": "2027-04", "gastos": 372.46, "receitas": 0, "conjunta": 3000, "projetado": true /* mês futuro */,
             "hasIncome": false, "real": true /* há lançamento não projetado */, "gastosProjetados": 150.00,
             "emprestimos": 950.00, "saldo": null /* receitas-gastos-conjunta-emprestimos; null sem receita */ }],
  "flowScope": "global",
  "flowWindow": { "from": "2026-12", "to": "2027-12", "months": ["2026-12", "..."], "note": "..." }, // gráfico usa só isto (12 meses à frente)
  "totals": { "month": "2026-12", "gastos": 4129.35, "receitas": 0, "conjunta": 3000, "projetado": false, "hasIncome": false, "real": true,
              "gastosProjetados": 0, "emprestimos": 950.00, "saldo": null, "gastosGlobal": 4129.35, "card": null,
              "scope": { "gastos": "global|card", "receitas": "global", "conjunta": "global", "emprestimos": "global", "saldo": "global" } },
  "income": { "total": 0, "items": [{ "id": 1, "descr": "", "amount": 0, "category": "", "recurring": 1 }] },
  "hasIncome": false, "card": null,
  "monthStatus": { "emprestimos": 950.00, "month": "2026-12", "realInvoice": true, "projectedOnly": false, "projectedTotal": 0, "realTotal": 4129.35 },
  "byCategory": [{ "name": "Financiamento do carro", "value": 950.00 }],   // empréstimos só sem filtro de cartão
  "byModality": [{ "name": "Empréstimo (débito em conta)", "value": 950.00 }],
  "bySource": [{ "name": "Ourocard Visa", "value": 3210.45 }],
  "byCard": [{ "id": 2, "name": "Ourocard Visa", "issuer": "Banco do Brasil", "brand": "Visa", "last4": "1111", "color": "#1A1F71", "active": true,
               "issuerBrand": { "key": "bb", "name": "Banco do Brasil", "file": "bb.png", "color": "#FAE100" } /* ou null */, "networkBrand": null,
               "total": 3210.45, "limit": null, "usedPct": null /* % do limite, 1 casa */, "installments": 800.00 /* parcelado no mês */,
               "dueDate": "2026-12-05", "closing_day": 24, "due_day": 5, "realInvoice": true, "projectedTotal": 0, "count": 59,
               "categories": [{ "name": "", "value": 0 }], "selected": false }],   // todos os cartões (id null = "Sem cartão" se houver)
  "topMerchants": [{ "name": "iFood", "value": 0, "brand": { "key": "", "name": "", "file": null, "color": "" } /* ou null */ }],
  "futureInstallments": [{ "month": "2027-01", "value": 705.94 }],
  "parcelas": [{ "name": "", "source": "", "card_id": 5, "total": 12, "amount": 100.00, "remaining": 9, "remainingValue": 900.00, "current": 3, "loan": false, "brand": null }],
  "dest": [{ "name": "Cartões (gastos)", "value": 4129.35 }, { "name": "Empréstimos (débito em conta)", "value": 950.00 }],
  "faturas": [{ "source": "", "file": "", "balance": -640.30, "balance_date": "20261210", "card_id": 3, "month": "2026-12", "due_date": "2026-12-10" }],
  "categories": [{ "name": "Alimentação fora", "color": "#e8710a" }, { "name": "Financiamento do carro", "color": "#7c3aed" }],
  "nowMonth": "2026-12",
  "settings": { "conj_total": 3000, "conj_invest": 0, "conj_inicio": "2026-01" },
  "loans": { "items": [ /* empréstimo sem "payments", ver /api/loans */ ],
             "totals": { "pago": 3800, "aPagar": 19000, "jurosTotais": 2800, "saldoDevedorEstimado": 16210.5, "saldoDevedorEhEstimativa": true, "emprestimosMes": 950.00, "conferir": 0 } }
}
```
`brand` = `{key,name,file,color}`; `file` é relativo a `/logos/` e pode ser `null` (marca sem arquivo). Exemplo (valores fictícios) de dez/2026: Visa 3210,45; Elo 640,30; Nubank 98,20; Mercado Pago 180,40; Mastercard 0 (fatura "próxima" = jan/2027); cartões 4129,35.

## GET /api/transactions?month=&card=ID&category=&source=&q=&all=1
Máx. 2000, ordem `charge_date DESC`. Sem `all=1` só despesa/estorno não ignorados. `q` é busca literal em `descr` (`%`/`_` escapados).
```json
{ "id": 46, "source": "Ourocard Elo", "card_id": 3, "card": "Ourocard Elo", "card_color": "#0B3B33", "date": "2026-11-09", "due_date": "2026-12-10",
  "charge_date": "2026-12-10", "month": "2026-12", "descr": "IFD iFood Osasco BR", "base": "IFD iFood Osasco BR", "merchant": "iFood", "amount": 4.95,
  "kind": "despesa|estorno|pagamento", "category": "Alimentação fora", "modality": "Crédito à vista", "inst_n": null, "inst_total": null,
  "projected": 0, "manual": 0, "ignored": 0, "brand": { "key": "ifood", "name": "iFood", "file": "ifood.svg", "color": "#EA1D2C" } }
```
`merchant` = nome limpo (sem cidade/BR/parcela); `brand` = `null` se nenhuma marca do `public/logos/manifest.json` casar (ordem do manifest; fronteira de palavra; padrões curtos <=4 também no fim). `PATCH /api/transactions/:id {category?, apply_similar?, ignored?, card_id?}` -> `{ok:true}`; `card_id` só em lançamentos manuais.

## Cartões
`GET /api/cards` -> `[{ id, name, issuer, brand, last4, limit_value, closing_day, due_day, color, active:boolean, match, tx_count, issuerBrand, networkBrand }]`.
- `POST /api/cards {name*, issuer?, brand?, last4?(4 dígitos), limit_value?, closing_day?(1-31), due_day?(1-31), color?(#rrggbb), match?, active?}` -> 201 `{ok,card}`. Nome duplicado 409. Número completo (8+ dígitos) em qualquer campo = 400. `match` aceita `acct:NNNN` (corta para 4 finais) e palavras do nome do arquivo.
- `GET /api/cards/:id`; `PUT /api/cards/:id` (campos parciais; renomear atualiza `source` dos lançamentos) -> `{ok,card}`.
- `DELETE /api/cards/:id` -> `{ok:true,archived:true,deleted:false}` se houver lançamentos (arquiva), senão `{ok:true,archived:false,deleted:true}`.
- Arquivo sem cartão conhecido cria cartão (só 4 finais, `due_day` do `DTASOF`).

## Limites compartilhados
Um **pool** é um grupo de limite (`limit_groups`) ou um cartão sem grupo que tenha `limit_value`. Cada pool conta **uma vez** nos totais (o limite do grupo BB nunca é somado por cartão).
- `GET /api/limit-groups` -> `[{ id, name, limit_value, used_reported, reported_at, external_used, external_note, key, kind:'group', limit, usedValue, usedBasis:'informado|estimado', usedPct, free, cards:[{id,name}], known, reconciliation, external, usedSplit }]`. `POST /api/limit-groups {name*, limit_value*, used_reported?, reported_at?, external_used?, external_note?}` -> 201; `GET|PUT|DELETE /api/limit-groups/:id` (excluir solta os cartões; eles ficam sem limite informado). Usado maior que o limite = 400; nome duplicado = 409.
- Cartão: `limit_group_id`, `used_reported`, `reported_at`, `note` (além de `limit_value`). Cartão em grupo não tem limite próprio (`limit` = null em `byCard`; use `limitPool`). `% usado` = usado informado / limite, com a data da posição; sem usado informado usa o conhecido e `usedBasis='estimado'`. `closing_day`/`due_day` aceitam `null`.
- `summary.limits = { pools:[...], totals:{ limit, usado, livre, usedPct, pools, estimados, note } }`; `byCard[]` traz `limitPool` e `usedPct` do pool.
- Semente (`settings.seed_limits_v1`, nunca sobrescreve edição; dados em `seed.local.js`, sem ele é no-op): exemplo com um grupo "Banco Exemplo" (Visa + Elo + Mastercard) limite 60.000,00, usado informado 12.000,00 (livre 48.000,00) em 2026-12-02; cartão avulso com limite 10.000,00, usado 900,00 (livre 9.100,00); e um cartão extra (final 0000) com limite 20.000,00 e `note`.
- **Conciliação** (`pool.reconciliation = {status:'confere|faltam-extratos|extratos-maiores|nova-posicao', diff, tolerance}`): usado informado − (faturas fechadas + abertas + em processamento + parcelas futuras ainda não listadas, dos cartões do pool, a partir da data da posição) − `external`; tolerância = max(R$ 50, 2% do usado). `known.items` traz o item a item. Exemplo (fictício): cartão avulso confere (diferença 0,05). Grupo **sem** a conta conjunta informada: fechadas 4.000,00 + abertas 1.200,00 + em processamento 10,00 + parcelas futuras 1.300,00 = **6.510,00**, **não explicado R$ 5.490,00** (usado 12.000,00).
- **Conta conjunta** (`external_used`, `external_note`, `external_ref`): o grupo é um limite realmente compartilhado com um cartão da conta conjunta (que não é cadastrado como cartão). Semente (`settings.seed_external_v1`, de `seed.local.js`, só se ainda vazio): ex. `external_used=5490.00`, `external_note='Cartão da conta conjunta'`, calculado na posição de 2026-12-02 e **editável**. O valor **não entra** em gastos, fluxo, parcelas, dívidas nem alertas, e **não gera alerta de conciliação** (ex.: `usedSplit = {total:12000, yours:6510, external:5490}`, status `confere`). O alerta de % de uso usa o limite total do grupo. `external_ref` guarda o usado informado com que o valor foi calculado; se `used_reported` mudar sem `recalc_external:true` no `PUT` (e sem enviar `external_used`), `external.needsReview=true`, status `nova-posicao` e surge o alerta `info` `limite-externo-<chave>`. Com `recalc_external:true` o app recalcula `external_used = used_reported − known.total` (>0, senão remove). Enviar `external_used` no `PUT` confirma a posição atual.

## Lançamentos avulsos
`POST /api/transactions {date*, amount*, descr*(<=80), card_id?, month?, pending?, note?}` -> 201 `{ok,id}` (`manual=1`; `pending:true` = em processamento; `month` = vencimento da fatura, senão calculado pelo cartão). `PATCH /api/transactions/:id {pending:false}` efetiva (só manuais). `DELETE /api/transactions/:id` só para manuais avulsos (400 nos demais). `GET /api/transactions` devolve `pending`; `summary.byCard[].pendingTotal`.

## POST /api/installments
`{ descr*, amount*, n*, total*(<=60), date*, month?, card_id?, source? }`. `month` = mês de vencimento da fatura da parcela n; sem ele usa fechamento/vencimento do cartão a partir de `date` (ou o mês de `date`). Projeta as parcelas restantes.

## GET /api/insights?month=AAAA-MM
```json
{ "month": "2026-12", "hasIncome": false, "realInvoice": true, "projectedOnly": false,
  "insights": [{ "id": "emprestimo-limite", "severity": "critical|warning|info|good", "title": "", "detail": "", "impactMonthly": 98.76, "impactYearly": 592.56,
                 "evidence": [{ "descr": "", "amount": 98.76, "date": "2026-11-02" /* ou null */ }], "action": "" }] }
```
Ordem definida pelo SERVIDOR (o cliente só a respeita): 1) `saldo-negativo` (saldo em conta projetado negativo) sempre primeiro; 2) `critical` e `warning` juntos por `impactMonthly` desc (R$ por mês), depois `impactYearly`; 3) `info`; 4) `good`. Um alerta de R$ 109 nunca fica acima de um de R$ 1.069. `oneOff: true` marca valor único (p.ex. falta de saldo), que não é mensal. O cliente mostra o top 3 nessa ordem (alertas se sobrepõem, p.ex. "formiga" inclui delivery: **nunca some os impactos**; a UI avisa). `sem-receita` e `so-projecao` são banners, fora do top 3. ids: `sem-receita`, `so-projecao`, `sobra-negativa` (>100% da receita, critical), `comprometimento` (>=80%, warning; base = cartões + conjunta + empréstimos), `delivery`, `assinaturas`, `juros-iof-saque`, `emprestimo-limite`, `emprestimo-<id>` (+ `emprestimo-conferir-<id>`), `parcelas`, `duplicada` (`info`, impacto 0, só "verifique"), `formiga` (<=30, 5+ compras), `teto-cartoes`, `concentracao-cartao` (>=70%), `limite-<cardId>` / `limite-grupo-<id>` (>70% warning, >=90% critical; um por limite, nunca um por cartão do grupo), `limite-conciliacao-<chave>` (warning "R$ X do limite … não aparecem nos extratos enviados", só hipóteses, nunca dívida e fora do fluxo; `info` se os extratos somam mais que o informado), `limite-externo-<chave>` (info "nova posição a conferir"), `iof-exterior` (info, IOF de compra no exterior), `aumento` (só cartões com fatura real nos dois meses), `sob-controle` (good). Sem receita: nenhum percentual nem "sobra negativa". Mês só com projeção: só `so-projecao` e alertas de contratos. Sem conselho de investimento. Não aceita `card`.

## Empréstimos (débito em conta)
Objeto empréstimo (`GET /api/loans` devolve lista; `GET /api/loans/:id` um):
```json
{ "id": 1, "name": "Financiamento do carro", "lender": "Financeira Exemplo", "purpose": "Compra de carro", "category": "Financiamento do carro", "active": true,
  "principal": 20000.00, "released": 19999.60, "iof": 0.40, "monthly_rate": 1.8, "annual_rate": 23.87, "cet_year": 24.5, "installment": 950.00, "total_n": 24,
  "first_due": "2026-08-10", "last_due": "2028-07-10", "due_day": 10, "contract_total": 22800.15, "installmentsTotal": 22800.00, "contractDiff": 0.15, "note": "",
  "paidCount": 4, "openCount": 20, "conferirCount": 0, "pago": 3800, "aPagar": 19000, "jurosTotais": 2800, "jurosPorParcelas": 2800,
  "nextDue": { "n": 5, "due_date": "2026-12-10", "amount": 950.00, "status": "aberta", "stored": "aberta" },
  "saldoDevedorEstimado": 16210.5, "jurosRestantesEstimados": 2100.3,
  "estimate": { "asOf": "2026-12-02", "method": "valor presente das parcelas abertas pela taxa mensal do contrato (dias/30)", "label": "Estimativa; a quitação real é informada só no app da financeira." },
  "payments": [{ "n": 1, "due_date": "2026-08-10", "amount": 950.00, "status": "paga|aberta|conferir", "stored": "paga|aberta" }] }
```
`monthly_rate`/`cet_year`/`annual_rate` em % (1.95 = 1,95%). `jurosTotais` = `contract_total - principal` (sem `contract_total`, usa a soma das parcelas). `status` derivado: parcela não marcada com vencimento passado = `conferir` (nunca "atrasada"); `stored` é o que foi gravado. `saldoDevedorEstimado` é ESTIMATIVA (nulo sem taxa).
- `POST /api/loans {name*, principal*, installment*, total_n*(1-120), first_due*, lender?, purpose?, monthly_rate?, cet_year?, annual_rate?, contract_total?, released?, iof?, category?(padrão "Empréstimos"), note?, paid_count?(0..total_n)}` -> 201 `{ok,loan}` (gera as parcelas mensais a partir de `first_due`, mantendo o dia, ajustado ao fim do mês).
- `PUT /api/loans/:id` (campos parciais; `total_n` e `first_due` não mudam; mudar `installment` atualiza as parcelas não pagas) -> `{ok,loan}`.
- `PATCH /api/loans/:id/payments/:n {status:'paga'|'aberta'}` e `PATCH /api/loans/:id/payments {paid_until:N}` (marca 1..N como pagas, o resto abertas) -> `{ok,loan}`.
- `DELETE /api/loans/:id` -> arquiva se houver parcela paga (`{ok,archived:true,deleted:false}`), senão apaga. Arquivado deixa de somar no fluxo.
- Semente idempotente (`settings.seed_loan_v1`, de `seed.local.js`; sem ele é no-op). Exemplo fictício: financiamento do carro, 24 x 950,00, 10/08/2026 a 10/07/2028, 4 pagas. Total do contrato 22.800,15 x soma das parcelas 22.800,00 (diferença 0,15, do contrato).
- Fluxo: `flow[].emprestimos` soma as parcelas do mês (qualquer status); dez/2026 = 950,00; ago/2028 = 0. Não se confunde com "Limite convertido" do Nubank (outro produto, continua nos cartões).

## Importação
- `POST /api/sync` -> `{results:[{file,source,card_id,month,due_date,open,rows,added,updated,replacedPending}|{file,error}], inbox, warnings}`. Só `.ofx` e `.csv`; `.pdf` é ignorado.
- `GET /api/imports` -> `{inbox, items:[{id,file,mtime,size,source,rows,added,balance,balance_date,at,card_id,month,due_date,open}], warnings:[{type:'arquivo_ausente',file,message}]}`. Arquivo de origem ausente: linhas mantidas e avisadas.
- `POST /api/upload?name=arquivo.csv` (corpo bruto, `application/octet-stream`, até 20 MB) -> `{file, renamed, duplicate, results}`. Nunca sobrescreve arquivo diferente (gera `nome (2).ext`); idêntico é reaproveitado (`duplicate:true`); só `.ofx/.csv`; nome vira `basename`.

## Receitas
- `POST /api/incomes {descr*, amount*, recurring?, day?(1-31, padrão 5), start_month* (recorrente), end_month?, date* (única), category?('Salário'|'13º'|'Férias'|'Reembolso'|'Outros'; texto livre até 40), weekend_rule?('none'|'prev_business', padrão 'none'), to_joint?(padrão 0)}` -> `{ok:true,id}`. Não existe seed de salário, 13º ou férias: tudo é inserido pelo usuário/API.
- `weekend_rule='prev_business'` (só recorrente): se o dia cair em sábado ou domingo, a data efetiva é a sexta anterior (dia 5 de dez/2026, sábado -> **2026-12-04**; set/2027, domingo -> **2027-09-03**). Só fim de semana, **sem feriados**. A receita continua contada no mês nominal. Valor inválido = 400.
- `to_joint` (só receita **única**): parte destinada à conta conjunta, `0 <= to_joint <= amount` (senão 400; em recorrente > 0 = 400). Soma na receita do mês e, no mesmo mês, vira **saída extra da conjunta** além da transferência fixa (`conj_total`): `flow[].conjuntaFixa`, `conjuntaExtra`, `conjunta` (= fixa + extra), `receitas`, `receitasRecorrentes`; `totals` traz os mesmos campos; `dest` ganha "Conta conjunta — destino de receita extra". `to_joint = amount` ("valor inteiro") deixa a sobra inalterada. `DELETE /api/incomes/:id` remove a receita e, junto, a saída extra (ela é derivada, não gravada à parte).
- `GET /api/incomes?month=AAAA-MM` -> linhas com `weekend_rule`, `to_joint`, `category` e, nas recorrentes, `date_effective`, `nominal_date`, `moved` para o mês pedido (padrão: mês atual). `PATCH /api/incomes/:id {active?, weekend_rule?}`.
- `summary.income = { total, recurring, unique, toJoint, items:[{id,descr,amount,category,recurring,weekend_rule,to_joint,date,nominal_date,moved}] }`.
- **Base recorrente**: percentuais da renda (`comprometimento`, `sob-controle`, "% da receita" nos KPIs) e o **teto de cartões** usam só `income.recurring`; 13º, férias, reembolsos e outras únicas somam na sobra, mas não inflam essa base, e a parte delas enviada à conjunta fica fora do percentual. Mês só com receita única: sem % nem teto. `sobra-negativa` usa o fluxo total do mês (receitas totais menos saídas, incluindo a extra da conjunta).
- Insight `teto-cartoes` = receita recorrente − conta conjunta **fixa** − empréstimos (exemplo fictício: salário 8.000,00, conjunta 3.000,00 e empréstimo 950,00: **R$ 4.050,00**) e quanto as faturas passam dele (faturas 4.129,35 − 4.050,00 = **R$ 79,35**, `warning`, impacto mensal 79,35). `info` a partir de 90% do teto, nada abaixo disso, `critical` se o teto for <= 0. `evidence` traz receita, conjunta, empréstimos, teto e faturas.

## Outras rotas (inalteradas)
`PUT /api/settings {conj_total,conj_invest,conj_inicio}`.

## Saldo em conta (Task 5)
Contas e saldos informados pelo usuário (o app não lê o banco). Tabelas `accounts`, `account_balances` (um saldo por conta/dia, regravar o mesmo dia atualiza), `cash_marks` (pago/ainda não pago por item da agenda). Valores numéricos JSON são números; só texto passa pelo parser pt-BR ("1.250,40").
- `GET /api/accounts` -> `[{id,name,active,balance,balance_date,daysOld,stale,count}]` (`stale` = saldo com mais de 7 dias).
- `POST /api/accounts {name}`; `PUT /api/accounts/:id {name?,active?}`; `DELETE /api/accounts/:id` (arquiva se houver saldo ou compromisso ligado; senão apaga).
- `GET|POST /api/accounts/:id/balances` (`{balance, date?}`; saldo pode ser negativo; data futura é recusada; `DELETE .../balances/:balId`).
- `loans.account_id` e `cards.account_id` (opcionais): conta debitada. Conta sem saldo informado não tem linha própria: o valor sai uma vez da conta principal e aparece em `transfers`.
- `PUT /api/settings` aceita também `conj_rule` ('fixed_day' | 'salary_day': a conjunta sai no dia do salário) e `conj_dia` (1 a 31; vazio = dia 5 SUPOSTO, listado em `assumptions`).
- `POST /api/cashflow/mark {key, action: 'paid'|'unpaid'|'clear', paid_date?}` -> `{ok, cashflow}`. Parcela de empréstimo (`parcela:ID:N`) delega a `loan_payments` (`paid_date`); `unpaid` não vale para parcela (use `clear`).
- `GET /api/cashflow` (puro: `cashflow.js`, centavos inteiros). Sem saldo: `{hasAnchor:false, accounts, today, suggestions:[]}`. Com saldo:
```json
{ "hasAnchor": true, "today": "2026-12-02", "primary": {"accountId":1,"name":"Banco do Brasil"},
  "anchor": {"date":"2026-12-02","balance":1234.56,"accountId":1,"account":"Banco do Brasil"}, "anchors": [], "stale": false, "anchorAgeDays": 0,
  "openingBalance": 1234.56, "gridStart": "2026-12-02", "endDate": "2027-12-31",
  "daily": [{"date":"2026-12-02","balance":1234.56,"delta":0}],
  "events": [{"key":"fatura:2:2026-12","kind":"receita|conjunta|fatura|parcela","label":"","date":"","effDate":"","amount":-3210.45,"state":"a-pagar|pago|perguntar","month":"2026-12","known":true,"assumed":null,"account":"","viaTransfer":false,"status":"fechada|aberta|projetada|null","balanceAfter":1500.00 /* null = fora do saldo */}],
  "askToday": [], "transfers": [{"key":"","account":"Conta Exemplo","from":"Banco Exemplo","until":"2026-12-10","amount":950.00,"text":"","note":""}],
  "assumptions": [], "suggestions": [{"key":"","label":"","txId":0,"txDate":"","amount":0,"descr":""}],
  "firstNegative": {"date":"2026-12-10","balance":-175.01}, "min": {"date":"2026-12-14","balance":-321.09,"shortfall":411.66,"known":true},
  "byMonth": [{"month":"2026-12","opening":1234.56,"closing":-321.09,"min":-321.09,"minDate":"2026-12-14","result":-869.59,"known":true,"label":"conhecido|mínimo conhecido","partial":true}] }
```
Regras: saldo no FIM do dia; compromissos no mesmo dia do saldo informado NÃO são presumidos (`askToday`: o usuário diz se já pagou); eventos pagos antes ou na data do saldo não são descontados de novo; fatura nunca é adiada por fim de semana; salário respeita `prev_business`; a conjunta segue a data do salário se `conj_rule='salary_day'`. O resultado do mês (`byMonth.result`, igual a `flow.saldo`) é diferente do saldo da conta; meses com fatura aberta ou só projeção são "mínimo conhecido".
`GET /api/insights` ganha `saldo-negativo` (critical, valor único), `saldo-desatualizado` e `saldo-pendente-hoje` quando há saldo informado.

## Categorias e recorrências (Task 7, schema v4)
**Categorias** `categories(id,name,color,icon,parent_id,archived)`; `tx.category`, `rules.category` e `loans.category` guardam o NOME (renomear/unir atualiza tudo numa transação). Um nível de subcategoria (`parent_id`). Sementes: Alimentação fora > Delivery, Restaurantes/bares, Padaria/café; Assinaturas e digital > Assinaturas, Serviços digitais avulsos; Carro > Combustível, Manutenção do carro.
- `GET /api/categories` -> `[{id,name,color,icon,parent_id,archived,tx_count,rule_count,children}]`; `POST` `{name,color?,icon?,parent_id?}` (201; 409 nome repetido); `GET|PUT|DELETE /api/categories/:id` (PUT renomeia/recolore/move/arquiva; DELETE arquiva se houver uso, apaga se não; 409 com subcategorias).
- `POST /api/categories/:id/merge {into}` -> `{ok,merged:{from,into,tx,rules,loans,recurrences},category}`; subcategorias passam para o destino.

**Recorrências** `recurrences(id,name,brand,match,card_id,amount,amount_mode fixo|variavel,freq mensal|anual,day,start AAAA-MM,end,status sugerida|ativa|pausada|cancelada,category_id,note)`. `match` = padrões separados por `|` (normalizados), casados por cartão + marca/match + janela de +-7 dias + tolerância (fixo 2% ou R$ 1; variável 35%). Só `ativa` entra nos totais; a detecção só SUGERE. Vínculos são calculados a cada leitura; só os ajustes manuais ficam em `rec_links(rec_id,uid,action link|unlink)`.
- `GET /api/recurrences` -> `{items:[{...recurrence,card,cardActive,monthly,yearly,...}],totals:{monthly,yearly,count,paused,toCheck},suggestions:[{key,name,match,...,reason}],nowMonth}`. Anual entra dividida por 12 em `monthly`.
- `POST /api/recurrences` (201), `GET|PUT|DELETE /api/recurrences/:id` (validação: amount > 0, day 1-31, start/end AAAA-MM, end >= start). `POST /api/recurrences/dismiss {key}` descarta sugestão. `POST /api/recurrences/:id/links {uid, action: link|unlink|clear}` vincula/desfaz/limpa o ajuste manual.
- `GET /api/recurrences/occurrences?from=&to=` -> ocorrências por fatura `{recId,name,month,card_id,amount,date,due_date,state,uid?,summable}`; `state`: `previsto` -> `em-processamento` -> `na-fatura-aberta` -> `consolidado`; também `nao-cobrada` (fatura fechada sem a cobrança: deixa de somar), `preco-mudou` (alerta), `conferir` (ambíguo), `sem-dados`. Nunca soma previsto e real juntos.
- Linhas previstas (`state` previsto, `summable`) entram como lançamentos virtuais (`id` texto `rec:ID:AAAA-MM`, `predicted:1`, `modality:'Assinatura prevista'`) em `/api/summary`, fluxo diário, teto, alertas e `/api/transactions`, só até 12 meses à frente (mesmo horizonte nos dois endpoints). Fluxo discrimina real | em processamento | `gastosPrevistos` | `gastosProjetados` (parcelas).
- Todo lançamento de `/api/transactions` traz `key` (uid), `inst_key` (parcelamento ou null) e `merchant_key` (igual à `key` de `summary.topMerchants`: `b:<marca>` ou `m:<estabelecimento>`; o popup de estabelecimento soma por ela). `summary.parcelas[]` traz `key`/`inst_key`.
- Alertas: informativos sem imperativos; excesso de teto e parcelas finitas não são anualizados (`yearlyBasis` nenhuma/restante, soma restante em `yearlyLabel`); parcelas (info) nunca passam à frente de "faturas acima do teto" (critical).
- Migração v3 -> v4: backup `contas.backup-v3.sqlite`; cria `categories`/`recurrences`/`rec_links`, semeia categorias e (uma vez, `seed_recurrences_v1`) as assinaturas confirmadas; corrige a data de compra dos lançamentos de print (dados de `seed.local.js`) só onde ainda é a data de importação, sem mudar fatura/vencimento. Receitas, contas, saldos, cartões, limites, empréstimos e marcações não são tocados (teste em `test/migration.test.js`).

## Interface (Task 6)
SVG inline sem biblioteca (`public/js/svgcharts.js`), cores dos tokens `--s1..--s5` e `--s-neg` validados com `validate_palette.js` nos dois temas. Todo número ou gráfico com `data-drill="tipo:arg"` abre UM popup acessível (`public/js/detail.js`), com estado na URL (`#/pagina?d=tipo%3Aarg`: Voltar fecha, F5 reabre). O modelo (`public/js/drill-model.js`, sem DOM) soma em centavos inteiros e devolve `check`; `test/drill-model.test.js` garante que cada popup (mês, KPIs, categoria, estabelecimento, cartão, parcelas, dia e mês do saldo) fecha exatamente com o número clicado. Tipos: `month`, `kpi`, `card`, `cat`, `merchant`, `day`, `futuremonth`, `teto`, `cashday`, `cashmonth`, `alert`.

## Banco e migração
`PRAGMA user_version=3` (v2 = antes do saldo em conta; v3 cria accounts, account_balances, cash_marks e as colunas account_id/paid_date, com backup `contas.backup-v2.sqlite` antes de mexer, sem repovoar dados). Banco v1 (user_version 0 com tabela `tx`): antes de tudo `VACUUM INTO contas.backup-v1.sqlite` (ao lado do banco, não sobrescreve); preserva users, sessions, incomes, settings, rules, lançamentos manuais e categoria manual/ignorado (reaplicados por `uid`, depois por origem+data+descrição); reimporta os arquivos; linhas de arquivo ausente são mantidas e avisadas; os lançamentos de print v1 viram a fatura do Mercado Pago de dez/2026 (dados de `seed.local.js`). Idempotente.

## Histórico, saldo transportado e previsão de gastos (Task 8, schema v5)
Só backend (`trabalho/app-dev5`); as telas usam os campos abaixo. Nada aqui muda os valores já publicados de meses passados.

**A. Parcelas e histórico.** `rebuildInstallments` não cria mais parcelas fantasmas: (1) série ENCERRADA quando o mesmo cartão tem fatura FECHADA (OFX com saldo, `imports.open=0` e `balance` informado) no mês da próxima parcela ou depois e a série não está nela (cobre cancelada, adiantada e estornada); (2) mês passado (`< mês atual`) nunca recebe projeção, e a virada do mês limpa as que ficaram para trás na próxima sincronização (`settings.inst_rebuilt_month`). Não contam como fatura fechada: "Próxima Fatura"/aberta, CSV do Nubank, lançamento manual (Mercado Pago). Cartão sem fatura fechada cobrindo o mês mantém a projeção. Mudança de centavos ou de descrição não encerra por engano: cada linha real forma a própria série e só as séries sem parcela na fatura fechada seguinte acabam. A fatura aberta usa só faturas fechadas que vencem até 45 dias depois da última compra (reimportar em outra ordem dá o mesmo resultado). Com o histórico completo, dez/26..dez/27 ficam idênticos aos de antes.

**B. Estornos.** Crédito que não é pagamento de fatura é `kind:'estorno'` e já entra negativo nos totais (`gastos` de uma fatura = despesas − estornos = |LEDGERBAL|). Para o padrão de compras (E) e para o "já realizado" (F), o crédito abate a compra estornada: casa por MESMO cartão + MESMA loja (marca, ou as 2 primeiras palavras do estabelecimento; "ESTORNO ", "DEVOLUCAO ", "QUEST-" no começo são ignorados; um nome pode ser o começo do outro) + valor, compra até 400 dias antes do crédito. Regra: `valor-exato` (uma compra de igual valor), `soma` (até 3 compras que somam o crédito), `recentes` (consome as compras mais recentes da loja até acabar o crédito), `sem-compra` (nenhuma compra visível; `unmatched` guarda o resto). Os casamentos saem em `GET /api/forecasts/suggestions` → `refunds[]`. Faturas fechadas em que despesas − estornos ≠ |LEDGERBAL| (o OFX não traz linhas que expliquem a diferença; o pagamento do mês seguinte é igual ao LEDGERBAL): Visa mai/26 (faltam 500,00), Visa jul/26 (180,00), Elo mai/26 (110,00) e Mastercard jun/26 (saldo credor de 15,00 = estorno da anuidade). Os totais publicados não foram alterados.

**C. Fluxo mensal com saldo transportado.** Cada item de `summary.flow[]` (e `summary.totals`, do mês escolhido) ganha, vindos do MESMO serviço do fluxo diário (âncora do BB, `cashflow.byMonth`):
`saldoInicial`, `saldoFinal` (acumulado), `saldoMinimo`, `resultado` (= `saldo`, o fluxo do mês: receitas − gastos − conjunta − empréstimos), `saldoParcial` (true no mês da âncora) e `saldoNota` (texto: no mês da âncora o resultado considera o mês inteiro e o saldo inicial é o do dia da âncora, logo `resultado` ≠ `saldoFinal − saldoInicial`). Meses anteriores à âncora, depois do fim da grade (12 meses) e QUALQUER mês sem âncora = `null` (nunca 0). `summary.balance = {hasAnchor, anchor, stale, firstNegative, firstNegativeComPrevisao}`. Exemplo (dados do usuário): dez/26 final −411,66; jan/27 inicial −411,66 e final 699,98. Cada item também traz `conhecido:{gastos,resultado,saldoInicial,saldoFinal}` e `comPrevisao:{gastos,resultado,saldoInicial,saldoFinal,previsao,previsaoCartao,previsaoConta}` lado a lado (campos planos `gastos`/`saldo` continuam = conhecido; `gastosComPrevisao`, `saldoComPrevisao`, `saldoInicialComPrevisao`, `saldoFinalComPrevisao`, `saldoMinimoComPrevisao`, `previsao*` também planos). Sem previsão ativa que some, os dois blocos são iguais.

**D. Previsões** `forecasts(id,name,category_id,amount,freq mensal|unica,month,start,end,pay cartao|conta,card_id,account_id,day,origin manual|padrao,active,last_calc,note,sugg_key,suggested,edited)`; migração v4 → v5 com backup `contas.backup-v4.sqlite`, só acrescenta a tabela.
- `GET /api/forecasts` → `{items:[{...forecast,category,card,account,next}],totals:{active,monthly}}`; `POST` (201) `{name,amount,category_id,freq?,start,end?,month?,pay?,card_id?,account_id?,day?,active?,note?}`; `GET|PUT|DELETE /api/forecasts/:id` (404 se não existe; 400 com mensagem em pt-BR). Obrigatórios: nome, valor > 0, categoria; `pay:'cartao'` exige `card_id`; `mensal` exige `start` (AAAA-MM; `end` opcional, >= start); `unica` exige `month`. Editar `amount` marca `edited:true`.
- Mês da previsão no cartão = mês de VENCIMENTO da fatura (o mesmo `tx.month`/`flow.month`); na conta é o mês do débito, no dia `day` (sem `day`, assume 15 e marca `assumedDay`). `POST /api/forecasts/recalc` → `{ok,updated,kept}`.
- `GET /api/forecasts/suggestions` e `POST /api/forecasts/suggestions/accept {key, amount?, start?, end?}` (201 → `{forecast}`; 404 chave; 409 já ativada) estão em E.

**E. Sugestões** `GET /api/forecasts/suggestions` → `{year:'2026',generatedAt,items,excluded,refunds,note}`. Cada item: `{key:'cardId|Categoria', category, category_id, card_id, card, median, p25, p75, months, monthsWithSpend, confidence 'alta'|'média'|'baixa', trend 'subindo'|'estável'|'caindo', last3[3], history[{month,value}], forecastId, active, suggestedAmount}`. É a MEDIANA (zeros contam) dos meses de 2026 em que o cartão tem fatura fechada, p25–p75 por interpolação linear; tendência = média dos 3 últimos meses contra a mediana (±15%); confiança: alta = 8+ meses e (p75−p25)/mediana ≤ 0,5, média = 5+ e ≤ 1, senão baixa. Ficam de fora (contados em `excluded`): assinaturas ativas (por padrão da recorrência, em qualquer mês), parcelados, anuidade, juros/IOF, empréstimo/limite convertido, pagamentos, compras atípicas únicas (acima de Q3 + 3·IQR do par categoria+cartão, 8+ compras e ≥ R$ 200; listadas em `excluded.atipicas`); estornos abatem a compra estornada. Sugestão NUNCA soma sozinha: só vira previsão ativa (`origin:'padrao'`) quando aceita, com valor editável (`edited` se diferente da mediana). `POST /api/forecasts/recalc` atualiza `suggested`/`last_calc` das de origem padrão e só troca o `amount` se nunca foi editado.

**F. Sem contar duas vezes.** No mês, a previsão do cartão soma só `max(0, previsto − realizado)`, onde realizado = compras à vista da mesma categoria e cartão no mesmo mês de fatura, excluindo parcelas, assinaturas ativas e a parte estornada. Estado: `prevista` | `parcial` | `coberta` (realizado ≥ previsto) | `fatura-fechada` (previsão = 0) | `passado` | `cartao-arquivado`. Previsão na conta entra no dia, sem abatimento. Respostas: `summary.previsoes = {month,total,cartao,conta,items:[{id:'fc:ID:AAAA-MM',forecastId,name,category,month,pay,card_id,amount,realized,add,state,origin,date}],note}`; `summary.byCard[].forecastTotal`; `GET /api/cashflow` ganha `hasForecast` e `comPrevisao:{hasForecast,daily,byMonth,events,firstNegative,min,openingBalance}` (mesma forma do fluxo conhecido; sem previsão que some é idêntico; sem âncora = `null`). O `daily/byMonth/firstNegative` principais continuam SÓ com o conhecido. Linhas virtuais de previsão têm `forecast:1`, `modality:'Previsão'`, `uid:'fc|ID|AAAA-MM'` e não aparecem em `/api/transactions`; rotule como "previsão" à parte (hachurada).

# Mudanças de API e comportamento (app-dev6, 03/12/2026)

## GET /api/summary
- `flow[]` ganhou: `saldoInicial`, `saldoFinal`, `saldoMinimo`, `saldoParcial` (mês da âncora), `saldoNota`, `conhecido{}` e `comPrevisao{}` (mesmos campos de saldo por modo), `previsao`, `previsaoCartao`, `previsaoConta`, `saldoComPrevisao`, `saldoInicialComPrevisao`, `saldoFinalComPrevisao`, `creditoCartao`.
  `null` significa "sem dado" (nunca vira zero): sem saldo informado = "informe o saldo"; sem receita = resultado não calculado.
- `saldo` do fluxo continua sendo o **resultado do mês** (receitas − saídas). O saldo em conta é `saldoFinal`.
- `faturas` agora filtra pelo mês pedido (antes devolvia todas as importações com saldo, de qualquer mês).
- `credits` e, em `byCard[]`, `credit`/`creditUsed`; `total` do cartão é líquido do crédito abatido.

## GET /api/transactions
- Filtro `inst_key=<contrato>`: devolve o contrato inteiro direto no servidor (sem o corte de 2000 linhas de "todos os meses").

## GET /api/cards
- Cada cartão traz `credit` (`available`, `origin`, `balanceDate`, `note`) quando a última fatura fechada tem saldo credor ainda não consumido. O sinal do OFX é preservado: `BALAMT` negativo = deve; positivo = crédito.

## Importação de PDF (fatura do cartão Mercado Pago)
- `.pdf` entra na pasta de entrada e em `POST /api/upload` (assinatura `%PDF-`, até 8 MB). Leitura por `pdftotext -layout` (poppler); caminho em `PDFTOTEXT`, padrão `pdftotext` no PATH. Sem dependência npm.
- Só vale o layout do Mercado Pago. Recusa quando a conta não fecha: soma das compras = "Consumos"; fatura anterior + consumos + encargos − pagamentos/créditos = total; parcelas do mesmo contrato com valores compatíveis. Texto embaralhado (jan/26) = recusado, sem OCR.
- Tabela nova `file_notes(file, mtime, size, status, reason, info, at)`: `importado | ignorado | recusado | sem-leitor`. PDF ignorado/recusado não é relido nem repete aviso a cada sincronização; `sem-leitor` tenta de novo.
- `GET /api/imports`: `notes[]` (com `suggestions[]`: limite e final do cartão lidos do PDF, **só sugeridos**, nunca gravados) . `warnings[]` (em `GET /api/imports` e `POST /api/sync`) ganhou `pdf_recusado` / `pdf_sem_leitor`. Itens de `results[]` de PDF (`POST /api/sync`, `POST /api/upload`) trazem `status` e `reason`.
- Vencimento = "Vencimento: dd/mm/aaaa"; ano da compra inferido pelo vencimento (e por n/total nas parceladas). "Crédito concedido" vira `kind='estorno'` (abate a fatura).
- PIX no crédito parcelado do titular (`MP*` + nome do titular no PDF): regra editável criada no banco (`rules`, `user=1`, idempotente, não sobrescreve), categoria e modalidade `Pix no crédito`. Nenhum nome fixo no código.

## Parcelas por contrato (installments.js)
- Contrato = cartão + loja + total de parcelas + compra. Data de compra **exata** quando as duas são confiáveis (OFX, PDF, manual); ±3 dias só quando uma é derivada (CSV do Nubank). Mesmo n/total no mesmo arquivo = contratos distintos. Descrição genérica "MERCADO LIVRE" (manual) consolida com "MERCADOLIVRE*LOJA".

## Estornos sem loja
- "Crédito concedido" do PDF (sem estabelecimento) casa com a compra por valor exato (a mais recente) ou pela soma de um contrato parcelado inteiro (`rule: contrato`); nunca pela regra "recentes". Sem correspondência fica `sem-compra`.

## Leitor de PDF
- O app usa o `pdftotext`: `PDFTOTEXT`, se definido, manda; sem ele, entre TODOS os `pdftotext` do PATH (`where.exe`/`which -a`, cada um sondado com `-v`, 2 s) escolhe o primeiro que se identifica como poppler, mesmo com um xpdf antes no PATH (A5, Task 9); sem poppler usa o primeiro que responde; sem nenhum, `pdftotext` (vira "sem leitor"). Só o poppler foi validado (o xpdf desalinha linhas e a conferência recusa a fatura). O resultado da escolha fica em memória até o PATH mudar. Recusa é relida quando o leitor muda (guardado em `file_notes.info.reader`).

## /api/forecasts*
- Rotas existentes de previsões; nova página `#/previsoes` as usa (criar/editar/pausar/excluir, sugestões com "Ativar" e valor editável). `POST /api/forecasts/suggestions/accept` sem `start` usa o mês atual (fatura fechada do mês nunca soma, ver `state: fatura-fechada`). Em assinaturas, a confirmação de sugestão começa no mês atual e rola para o seguinte se a fatura do cartão já fechou.
- Desempenho: o casamento de estornos e a marca (`brandOf`) são memorizados; `/api/summary` com histórico, PDFs, âncora, salário e 5 previsões: cold 71 ms, p50 113 ms, máx 154 ms (antes 1.067 ms, medido com o mesmo cenário: o casamento de estornos era O(créditos × compras) recalculando a marca de cada compra para cada crédito, e a marca compilava uma regex por chamada; isso se repetia a cada ocorrência de previsão).

# Revisão independente (03/12/2026): correções e mudanças de contrato

## Parcelas: manual x real (item 1) e identidade estável (item 6)
- Uma linha por contrato e n: a parcela REAL substitui a digitada à mão quando é do mesmo cartão, mesmo n/total, data exata e valor com diferença de até R$ 0,10, 1 para 1. A real herda `cat_manual` e `ignored`; vínculos de recorrência migram. A digitada vira snapshot em `tx_superseded(uid, real_uid, row_json, at, restored)`: nada é apagado sem par seguro.
- `GET /api/installments/superseded` lista os pares; `POST /api/installments/restore {uid}` desfaz (a real do par fica ignorada para não contar em dobro e não casa de novo). `DELETE /api/installments/:key` (key = `inst_key` codificado) apaga um plano manual inteiro.
- uid da projeção estável: `proj|cartão|loja|total|origem|dN|k#cópia`; marcas (categoria, ignorado) migram do uid antigo.

## Ordem de chegada dos arquivos (itens 2 e 4)
- A "Próxima Fatura" é posicionada pelas faturas fechadas ATUAIS do cartão (`openPlace`/`placeOpenFiles`), nunca pela ordem em que os arquivos chegam; o resultado é o mesmo em qualquer ordem.
- Memo que muda entre fatura aberta e fechada (ex.: sufixo " BR"): marcas (`cat_manual`, `ignored`, categoria) passam à linha nova por cartão+data+valor+memo normalizado, 1 para 1; a linha órfã é removida. Duas compras idênticas no mesmo dia continuam duas.

## Meses e datas (itens 3 e 11)
- Todas as rotas e leituras validam mês 01 a 12 e ano 2000 a 2100 (`isYM`, `OK_MONTH_SQL`). Linha já salva com mês inválido é ignorada nos cálculos e aparece em `GET /api/summary` `warnings[]` (`type:'mes_invalido'`), sem 500. Receita com início/fim inválido: 400 (`POST /api/incomes`).
- `parseMoney`: número JS é aceito como está (0,125 e 1,234 não são milhares); texto só trata ponto como milhar no formato 1.234 / 12.345.678.

## Fatura credora (item 5)
- Fatura com saldo credor não vira gasto negativo nem entrada: `byCard[].total` = 0 e `creditoGerado` mostra o excesso, que abate só a próxima fatura do mesmo cartão. `flow[].gastos` do mês soma o piso (jun/26 da Mastercard: +15,00 em `gastos` e `creditoGerado`).

## Categorias (itens 7 e 12) e regras
- `POST /api/categories/:id/merge` também move previsões (`moved.forecasts`); excluir categoria com previsão a arquiva. Ids de categoria nunca são reaproveitados (`settings.cat_id_hwm`).
- `PATCH /api/transactions/:id` com `category` que não seja o nome de uma categoria existente e não arquivada (inexistente, arquivada ou não-texto): 400.
- Regras: `GET /api/rules` → `{items:[{id,pattern,category,user}]}`; `DELETE /api/rules/:id` grava o padrão em `rule_tombstones` (a semente padrão e o aprendizado do PDF não recriam); marcar "aplicar a parecidos" numa transação recria a regra. A categoria vazia "Pix no crédito" não volta depois de unida/apagada.

## Previsões (itens 8, 9 e 16)
- `GET /api/forecasts/suggestions`: janela = os últimos 12 meses com fatura FECHADA de cada cartão (`window{from,to,months,rule}`; `year` = ano do fim da janela). Chave nova `cartão|#categoria_id`; `legacyKey` (`cartão|Nome`) continua aceita em `accept`. Com os dados atuais a janela cobre os mesmos 12 meses de 2026. "Outros" sempre por último (sugestões e lista). `start` inválido em `accept`: 400.
- Previsão que passa a pagar na conta zera `card_id`; na fatura do cartão zera `account_id`.

## Virada de mês (item 10)
- Compromissos de mês passado posteriores à âncora seguem no fluxo até a fatura fechada do cartão chegar (`carryover.js`), sem ressuscitar projeções fantasma nem somar previsão e real.

## Assinaturas (item 15)
- `GET /api/recurrences` `suggestions[]`: só o que apareceu numa das 2 últimas faturas fechadas do cartão; mesma marca/valor em cartões diferentes = 1 sugestão (`also[]` lista os outros cartões); recorrência ativa ou cancelada (cancelada vale em qualquer cartão) e histórico de preço da mesma marca não voltam como sugestão.

## Validações e baixas (item 13)
- `active` aceita true/false/1/0/"true"/"false"; outro valor = 400 (receitas, previsões, cartões, empréstimos, contas).
- `POST /api/cashflow/mark`: a chave precisa ter o formato exato e o item precisa existir (cartão, receita, empréstimo); inventada = 400.
- OFX/CSV sem lançamentos e sem saldo de um cartão desconhecido: status `ignorado`, não cria cartão nem importação.
- PDF Mercado Pago: tarifas, juros e multa do resumo viram linhas de despesa na data do vencimento (o total do mês fecha com o PDF). `pdftotext` síncrono com prazo de 6 s (sonda do leitor: 2 s).

## Tela (itens 14 e 9)
- Fluxo dos 12 meses: dois painéis alinhados no mesmo eixo de meses, cada um com a sua escala (barras em cima, saldo acumulado embaixo), zona vermelha só onde o saldo é negativo, rótulos no 1º, menor e último mês; em "Só conhecido" aviso fixo "não inclui compras novas; o saldo real tende a ser menor"; sem previsão ativa, convite com link para Previsões.

## Task 9, Lote A (A1 a A5)
**A1. Cenário "Se mantiver o padrão" (estimativa).** `pattern.js`; `GET /api/forecasts/pattern` → `{available, reason, method, minClosed:6, horizon, generatedAt, window, cards[], months{AAAA-MM:{total,avista,parcelas,lo,hi,cards[]}}, notes[]}`. Por cartão: `estimated`/`reason`, `closedMonths` (faturas fechadas = `imports.open=0` com saldo; as 12 últimas), `avista{median,p25,p75,history[]}` (mediana mensal líquida de estornos, mês sem compra conta 0; compra atípica pela cerca de Tukey de Task 8 fica de fora e é listada em `atypical`), `contratado{median,p25,p75,count,medianN,N,nRounded,history[],items[],excluded[{descr,month,parcela,n,contratado,reason}]}` (valor contratado de cada compra NOVA parcelada = parcela 1 × n; fora: anuidade, empréstimo/limite convertido, Pix/saque no crédito, assinatura ativa e contrato estornado), `firstOpenMonth`. Projeção: mês de fatura fechada = 0; o primeiro mês aberto em diante recebe à vista = max(0, mediana − já lançado) e parcelas novas pela rampa (cada safra mensal de contratado mediano C, já descontado o contratado novo lançado na fatura aberta, vira C/N por N meses, N = mediana de n); faixa p25–p75 vem das mesmas contas com os p25/p75. Menos de 6 faturas fechadas = sem estimativa com motivo (cartão sem histórico listado como "não estimado"; sem nenhum cartão estimável `available:false`).
- `/api/summary`: cada `flow[]` ganha `padrao, padraoAvista, padraoParcelas, padraoP25, padraoP75, padraoCartoes[{card_id,card,avista,parcelas,total,p25,p75,...}], gastosPadrao, saldoPadrao` (= receitas − (gastos conhecidos + padrao) − conjunta − empréstimos), `saldoInicialPadrao, saldoFinalPadrao, saldoMinimoPadrao, saldoFinalPadraoP25` (gasto baixo = saldo mais ALTO) `, saldoFinalPadraoP75` (saldo mais baixo) e `estimativa{...}` com os mesmos números; `balance.firstNegativePadrao`; topo `padrao{available,reason,method,minClosed,notes,window,cards[]}`. Sem âncora de saldo os saldos do padrão são `null`, nunca 0. `gastos`, `saldo`, `gastosComPrevisao`, `saldoComPrevisao`, teto, alertas e `/api/cashflow` (conhecido e "com previsão") ficam IDÊNTICOS; o padrão é independente das previsões do usuário e nunca soma com elas. `/api/cashflow` ganha `padrao{available, daily, byMonth, p25{byMonth,firstNegative}, p75{...}, firstNegative, min, note}` (mesma simulação diária, eventos `kind:'padrao'`, uma coleta só). `/api/insights` não calcula o padrão.
- Tela: terceiro botão "Se mantiver o padrão" (linha do saldo tracejada com legenda "estimativa", faixa p25–p75, barra hachurada "Estimativa pelo padrão", o saldo do só conhecido aparece só na legenda, para não esmagar a escala; desabilitado com o motivo quando indisponível); legenda e tabela do modo; popup `month:AAAA-MM:e` com uma linha por cartão que soma exatamente o resultado estimado; página Previsões ganha a tabela por cartão (faturas fechadas, à vista mediana e p25–p75, contrato novo/mês, n típico, contratos) e a lista do que ficou fora. A escolha de modo (`fluxoModo`) aceita `conhecido|previsao|padrao`.
**A2. Custo do Pix/saque no crédito** (regra `juros-iof-saque` de `insights.js` estendida, sem regra paralela). Custo = JUROS SAQUE PIX + IOF ADICIONAL SAQUE PIX + IOF DIARIO SAQUE PIX − DEVOLUCAO JUROS SAQUE PIX (lançamentos reais; `estorno` entra subtraindo); IOF de compra/saque no exterior e o Pix parcelado do Mercado Pago (juros embutidos nas parcelas) ficam de fora e NADA é estimado nem multiplicado por 12 (`impactYearly:0`, `yearlyBasis:'nenhuma'`). O alerta traz `exact:true` e `pix{month,cost,charges,refunds,withdrawn,cost12,monthly[{month,charges,refunds,cost,n}],note}` (12 meses até o mês visto, de `ctx.pixRows`); evidências: lançamentos do mês, devolução como valor negativo. O popup do alerta lista o custo mês a mês e o total de 12 meses.
**A3.** Formulário de previsão: `[hidden]{display:none!important}` global (o `label{display:grid}` anulava o atributo e mostrava Mês junto de Primeiro mês e Conta/Dia com cartão); campo escondido também fica desabilitado, então não é enviado. Categorias: cada categoria lista suas regras (`GET /api/rules`) com "Apagar regra" + confirmação (`DELETE /api/rules/:id`, que reclassifica e grava o padrão em `rule_tombstones`). Cartões: altura pelo conteúdo (sem `aspect-ratio` + `overflow:hidden`), textos de baixo reservam o espaço do anel do limite, "sem fatura importada" em corpo menor, nome quebra em vez de cortar.
**A4. Backup automático diário** (`autobackup.js`): `VACUUM INTO` para `contas-auto-AAAA-MM-DD.sqlite` em `AUTO_BACKUP_DIR` (padrão `<pasta do app>/../backups/auto`), arquivo temporário + renomear, uma cópia por dia, no máximo 14 (só nomes desta rotina são apagados; manuais e qualquer outro arquivo nunca), na partida e de hora em hora. Falha só avisa (console e `warnings` do sync com `type:'backup_falhou'`). Com `DB_PATH` de teste fica DESLIGADO, a menos que `AUTO_BACKUP=1` (e então `AUTO_BACKUP_DIR` deve ser temporária); `AUTO_BACKUP=0` desliga em uso normal.
**A5.** Leitor de PDF: poppler preferido (ver "Leitor de PDF").

# Fase 1 (3.2 e 3.3): vínculo de extratos e central de conciliação

Todas as rotas exigem sessão (401 sem ela), respondem JSON e não devolvem número de conta nem texto de arquivo nos erros. Exemplos com dados inventados.

## Vínculo extrato ↔ conta
- `GET /api/imports` agora traz `reviews` (pendentes) e `accounts` (ativas, `{id,name}`); `items` ganhou `account_id`, `origin_id`, `recon_error`.
- `GET /api/imports/reviews` → `{ items: [...], accounts: [...] }`. Item: `{ id, file, code, reason, linkable, origin:{bank_id,branch_id,acct_mask,org,curdef}, balance, balance_date, rows, status, at }`. `code`: `origem_desconhecida | sem_conta | conta_arquivada | sem_identificacao | moeda | data_futura`. O hash da conta não é exposto.
- `POST /api/imports/reviews/:id/link` corpo `{ "account_id": 2 }` (conta existente e ativa) **ou** `{ "name": "Conta Nova" }` (cria a conta). Vincula a origem e reprocessa todos os arquivos pendentes dela → `{ ok, account_id, results:[...], reviews:[...] }`. 400 sem `account_id`/`name`; 404 revisão/conta inexistente; 409 origem já ligada a outra conta ou `code` que não se resolve vinculando (`sem_identificacao`, `moeda`, `data_futura`).
- `POST /api/imports/reviews/:id/dismiss` → descarta o arquivo (não será relido enquanto não mudar).
- `DELETE /api/accounts/:id/origins/:originId` → desvincula (404 se não existe). `GET /api/accounts` traz `origins:[{id,bank_id,branch_id,acct_mask,org}]`.
- Resultado de importação de extrato (`/api/sync`, `/api/upload`): `{ file, bank:true, account_id, link:'vinculada'|'primeira', balance, balance_date, reconciled:[...], balanceConflict?, reconcileError? }` ou `{ file, status:'revisao', code, reason, review_id }`.
- `GET /api/accounts/:id/balances` inclui `source` (`null` legado, `manual` ou nome do arquivo).

## Conciliação
- `GET /api/reconcile[?state=sugerido|ambiguo|nao_conciliado|confirmado|desfeito|ignorado]` → `{ today, counts:{estado:n}, items:{estado:[item]}, events:[{key,label,kind,date,amount}], pendingRuns:[{file,error}], holder }`. `events` = compromissos em aberto (para o seletor de Vincular). Item: `{ id, state, kind:'pagamento'|'entrada'|'parcial'|'estorno', file, date, amount, desc, diff, reason, evidence:[...], commitments:[{key,label,date,amount,paid}], candidates:[...], decided, at }`.
- `POST /api/reconcile/items/:id/confirm` (só `sugerido`; parcial registra o pagamento sem quitar; estorno reabre o compromisso) · `/link` corpo `{ "keys": ["fatura:3:2026-12"] }` (1 ou 2 compromissos em aberto) · `/ignore` · `/undo` (desfaz baixa → `desfeito`, lápide persistente; ignorado volta a `nao_conciliado`). Resposta `{ ok, item, cashflow }`. 404 item/compromisso inexistente; 409 estado incompatível ou compromisso já baixado.
- `POST /api/reconcile/reprocess` corpo `{}` ou `{ "file": "nome.ofx" }` → refaz a conciliação dos extratos com erro (`imports.recon_error`) sem tocar no saldo → `{ ok, results:[{file,ok|error}], cashflow }`.
- `PUT /api/reconcile/holder` corpo `{ "name": "Fulano de Tal" }` (até 80 caracteres; vazio apaga) → nome do titular, só local, usado para reconhecer transferência entre contas próprias.
- `GET /api/cashflow` ganhou `overdue:[{key,kind,label,date,amount,anchorDate,account}]` (compromissos anteriores à âncora sem baixa: vencidos a confirmar, **não** descontados) e `recon:{reviews,items,errors}` (pendências).

# Pagamentos de fatura (Faturas G1 a G5): campos e rotas acrescentados

Compatibilidade: só foram acrescentados campos e rotas; nada existente mudou de nome ou significado.

## GET /api/summary: novos campos em `byCard[]`
- `purchases` (compras), `refunds` (estornos) e `payment`. O `total` continua sendo o **gasto** do cartão no mês (compras − estornos − crédito usado) e **não muda** com pagamento ou adiantamento.
- `payment = { status, applied, residual, excess, lastDate, legacyPaidDate, items[] }`.
  - `status` da fatura: `em_aberto` (nada aplicado), `parcial` (aplicado < obrigação), `quitada` (restante zero) ou `sem_valor` (fatura sem valor a pagar).
  - `residual` (saldo restante) = `max(0, obrigação − pagamentos aplicados)`; `excess` = quanto os pagamentos aplicados passam da obrigação (> 0 pede conferência, não gera crédito sozinho).
  - `items[] = { id, date, amount, status, origin, note, reversedAt, sources[] }`. `origin`: `extrato`, `fatura_pdf`, `fatura_ofx`, `fatura_csv` ou `manual`. `sources` guarda a evidência de origem.
- Estados de um pagamento (`status`): `aplicado` (abate o restante), `sugerido` (visto na fatura do cartão ou no extrato, aguarda confirmação; não abate), `nao_alocado` (sem fatura definida) e `revertido` (desfeito: fica no histórico, não abate).
- `paid` ganha `{ date, auto:false, byPayments:true }` quando a fatura foi quitada só por pagamentos registrados. A marca legada de "paga" (manual ou baixa automática) continua valendo como quitação, **sem dupla contagem**: o pagamento registrado não é somado de novo sobre uma fatura já marcada como paga (`legacyPaidDate` mostra essa marca).

## Rotas
- `GET /api/invoice-payments?card_id=&month=&status=` -> `{ items:[pagamento com referências], diagnosis:[{ card_id, month, asOf, lines, official, paidBefore, expected, unexplained, category, causes[] }] }`. `category`: `confere`, `explicada` ou `nao_explicada` (composição do saldo oficial da fatura). Filtro inválido: 400.
- Cada item traz `mergeCandidate` (`{ into, kind, sameCard }` ou null): item divergente cujo candidato `into` ainda está vivo.
- `POST /api/invoice-payments` `{ card_id, month:"AAAA-MM", amount(número > 0), date:"AAAA-MM-DD", note? }` registra pagamento ou adiantamento manual já `aplicado` (origem `manual`). 400/404 com `{ error }`.
- `POST /api/invoice-payments/:id/reverse` `{ reason? }` legado: equivale a `undo` já confirmado (desfaz sem apagar, status `revertido`). Prefira `undo-preview` + `undo`.
- `POST /api/invoice-payments/:id/allocate` `{ card_id, month, acknowledge? }` confirma um pagamento `sugerido` (ou não alocado) naquela fatura. Item em revisão (`reviewReason` `sem_fonte` ou `divergente:…`) exige `acknowledge:true`, senão 409.
- Se o item divergente tem candidato vivo, a resposta traz também `merge_candidate:{ into, kind, sameCard }` e `warning`: confirmado como separado conta duas vezes; use Mesclar (rota `merge`).
**Fontes de um pagamento (T11).** Um pagamento visto em várias fontes (extrato + fatura PDF/OFX/CSV, `refs[]`) é UM pagamento lógico. Cada ref traz `{ id, source_type, source_ref, at, valid, unlinkedAt, unlinkReason }`; só refs `valid` contam como evidência.
- `POST /api/invoice-payments/:id/refs/:refId/unlink` `{ reason? }` desvincula só aquela fonte (a ref fica gravada com `unlinkedAt`; reimportar não a religa). Resposta `{ ok, unlinked, review, payment, cashflow }`. O pagamento continua `aplicado` se restar outra ref válida; ao desvincular a última, `review:true` e o pagamento vira `sugerido` com `reviewReason:"sem_fonte"` (não conta no saldo, nada é revertido). Fonte `manual`: 409. Fonte de outro pagamento/inexistente: 404. Idempotente (`unlinked:false`).
- `GET /api/invoice-payments/:id/undo-preview` dry-run, não escreve. `{ ok, preview:{ impact, message, invoice:{ cardId, month, before, after }, cashflow:{ removedEvent:{ key, date, accountId, amountCents }, invoiceEvent:{ key, date, beforeCents, afterCents } }, refs, tombstone } }`; `before/after = { grossCents, appliedCents, remainingCents, excessCents, status }` (centavos, mesma função `invoicepay.state` do resumo e do fluxo). `impact:false` quando o pagamento não conta no saldo ou já está desfeito.
- `POST /api/invoice-payments/:id/undo` `{ confirm:true, reason? }` desfaz o pagamento (status `revertido`; todas as refs ficam). Sem `confirm:true`: 400. É lápide: reimportar o extrato ou a fatura nunca o reativa.
- `POST /api/invoice-payments/:id/reactivate` `{ confirm:true }` única forma de um pagamento desfeito voltar a contar (409 se não está desfeito ou foi mesclado automaticamente).
- Fontes divergentes (valor com diferença dentro da tolerância, mesma quantia com data 6 a 30 dias distante, ou outro cartão) criam um pagamento `sugerido` com `reviewReason:"divergente:<valor|data|cartão>:#<id>"`; nunca fundem nem aplicam sozinhos. Sincronizar de novo não cria pagamento nem ref (idempotente).
- `POST /api/invoice-payments/:id/merge` `{ into, confirm:true }` mescla o item divergente `:id` no pagamento `into` do mesmo cartão (um pagamento lógico). As refs do item passam para `into`; valor e data de `into` prevalecem; o item fica `revertido` com `reverseReason` "mesma operação do pagamento #N" (não conta); evidência registrada em `into`. Erros: 400 sem `confirm:true` ou sem `into`, ou `:id` igual a `into`; 404 pagamento (ou destino) não encontrado; 409 cartão diferente, item já mesclado em outro pagamento ou desfeito, ou destino desfeito. Idempotente: repetir com o mesmo destino devolve `{ ok:true, merged:false, already:true, payment, mergedItem }`. Resposta: `{ ok, merged, moved, payment, mergedItem, cashflow }` (`moved` = refs movidas).
- Central de revisão e Saldo: `POST /api/reconcile/items/:id/undo` e desfazer a baixa no Saldo agora DESVINCULAM a fonte do extrato (mesma regra de `unlink`) em vez de reverter o pagamento inteiro.
- As três de escrita respondem `{ ok, payment, cashflow }` (fluxo já recalculado).

## Fluxo (`/api/cashflow`)
- A fatura projeta no fluxo só o **restante** (obrigação − pagamentos aplicados).
- Cada pagamento aplicado vira um evento `kind: "pagamento-fatura"` (`key: "pagamento-fatura:<id>"`) na data do próprio pagamento, com `meta:{ paymentId, cardId, invoiceMonth, origin }`. Pagamento até a data do saldo informado já está no saldo e não desconta de novo.
- Itens da `agenda` trazem `included`.

## Tela Cartões
- Lista: cada cartão mostra Compras, Créditos/estornos, Pagamentos/adiantamentos, Saldo restante e o selo (Em aberto, Parcialmente paga, Quitada; mais Excesso a conferir e Sugestão a confirmar quando houver). Compras e créditos vêm dos lançamentos importados; pagamentos e restante são calculados pelo app.
- Detalhe do cartão: lista dos pagamentos (data, valor, origem, estado) com "Desfazer" (reverse) nos aplicados e "Confirmar nesta fatura" (allocate) nos sugeridos, e formulário "Registrar pagamento/adiantamento".

# Movimentos bancários (G2/T24–T25)

Ledger-sombra: `bank_movements` guarda os lançamentos dos extratos, já classificados. **Não alimenta** `summary`, cartões, `cashflow` nem insights. Todas as rotas exigem sessão (401 sem). Respostas não expõem uid nem número de conta: a conta aparece por `account_id` e `account_name`; `sources` lista os nomes dos arquivos importados.

## GET /api/bank-movements
- Filtros: `account` (id), `from` e `to` (AAAA-MM-DD), `type` (TYPES), `status` (STATUSES), `q` (texto em nome/memo, até 100 caracteres), `page` (≥ 1), `per` (1 a 200; padrão 50). Filtro inválido (formato, tipo, status, `per` > 200, `q` > 100): 400 `{ error:"Filtro inválido" }`.
- TYPES: `pix_saida`, `pix_entrada`, `debito`, `tarifa`, `juros`, `credito`, `transferencia_propria`, `pagamento_cartao`, `parcela_emprestimo`, `receita`, `outro`.
- STATUSES: `ativo`, `revisao`, `ignorado`.
- Resposta: `{ total, page, per, pages, items[] }`. Cada item: `{ id, account_id, account_name, date, amount_cents, name, memo, movement_type, status, category, link:{kind,ref}|null, manual, sources[] }`. Ordem: data e id decrescentes.

## GET /api/bank-movements/coverage?account=
Só leitura: confere saldos (âncoras) contra movimentos. Nunca escreve nem corrige. Valores em centavos.
- Convenção da âncora: `account_balances.date` é o DTASOF do extrato, lido como saldo ao fim do dia (já inclui os movimentos do dia). Entre âncoras `d1 < d2`, os movimentos de `(d1, d2]` explicam a variação: âncora(d1) + Σ movimentos = âncora(d2). Movimentos `ignorado` ficam de fora.
- Tolerância: 1 centavo (`tolerance_cents: 1`).
- Estados por intervalo:
  - `completa`: a conta fecha.
  - `divergente`: há movimentos no período e a conta não fecha; `diff_cents` mostra a diferença.
  - `parcial`: não fecha e os extratos não cobrem o período (buraco maior que 5 dias): falta importar.
  - `sem_cobertura`: nenhum movimento no intervalo, ou menos de duas âncoras. `diff_cents` é null; nunca tratado como zero.
- Estado da conta = o pior dos intervalos. Estado geral = o pior entre contas (ordem: completa, sem_cobertura, parcial, divergente).
- Resposta: `{ tolerance_cents, status, accounts:[{ account_id, account_name, status, anchors, latest_anchor_date, latest_anchor_cents, movement_count, movement_range, unverified_movements, files[], files_without_movements, counts, intervals[] (últimos 36), intervals_total, alerts[] }] }`.
- Alertas (`alerts[].code`): `divergente`, `parcial`, `sem_cobertura`, `ancoras_insuficientes`, `arquivo_sem_movimentos`.

## POST /api/bank-movements/reprocess
Idempotente. Relê os extratos já importados, reclassifica e recalcula a cobertura. Não toca em saldo nem conciliação. Resposta: `{ ok, results, classified, coverage }`.

## PATCH /api/bank-movements/:id
Campos aceitos (outro campo: 400 "Campo não permitido"):
- `category`: categoria cadastrada; `null` ou vazio limpa.
- `status`: `ativo`, `revisao` ou `ignorado`.
- `movement_type`: um dos TYPES.
- `link_kind` (`fatura_pagamento`, `parcela_emprestimo`, `receita`, `transferencia`, `conjunta`) e `link_ref` (id do pagamento ou receita; `empréstimo:parcela`; id de outro movimento; `conjunta` usa `conj_total` automaticamente). Destino inexistente: 404. `link_kind` `null` remove o vínculo.

Qualquer alteração vira decisão manual (`manual: true`): o classificador nunca a sobrescreve, nem na reimportação. Resposta: `{ ok, item }`. 404 se o movimento não existe.

## POST /api/bank-movements/:id/undo-manual
Desfaz a decisão manual e volta à classificação automática, recalculada na hora. Sem decisão manual: `{ ok, changed:false, item }` (idempotente). Com decisão: `{ ok, changed:true, item }`. 404 se o movimento não existe.
