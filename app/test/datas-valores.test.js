'use strict';
// 3.4 / matriz V16 e V17: dias 29/30/31 em fevereiro (2027 comum, 2028 bissexto), virada de mês/ano, fechamento no dia da compra, pagamento no fechamento,
// parcelas com centavos residuais, estorno e crédito em fatura: os totais fecham em centavos e nada se duplica. Só dados sintéticos.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../cards');
const L = require('../lib');
const M = require('../money');
const Loans = require('../loans');
const Rec = require('../recurrences');
const { mk } = require('./helpers');
const { newApp, Q, cardId } = require('./revisao-helpers');

// ---------------------------------------------------------------- V17: datas
test('V17: vencimento dia 29/30/31 em fevereiro: 2027 (28 dias) e 2028 (bissexto, 29)', () => {
  const casos = [[29, 2027, '02-28'], [30, 2027, '02-28'], [31, 2027, '02-28'], [29, 2028, '02-29'], [30, 2028, '02-29'], [31, 2028, '02-29']];
  for (const [d, ano, fev] of casos) {
    const r = C.invoiceDue({ closing_day: 20, due_day: d }, `${ano}-01-25`); // fecha em 20/02, vence no dia d (limitado ao fim de fevereiro)
    assert.deepEqual(r, { closing: `${ano}-02-20`, due: `${ano}-${fev}` }, `due_day ${d} em ${ano}`);
    assert.equal(C.invoiceDue({ closing_day: 20, due_day: d }, `${ano}-03-25`).due, `${ano}-04-${d === 31 ? '30' : String(d)}`, `abril não tem 31; ${d} em ${ano}`);
  }
  // sem fechamento informado: o vencimento mais próximo depois da compra
  assert.equal(C.invoiceDue({ closing_day: null, due_day: 31 }, '2028-02-10').due, '2028-02-29');
  assert.equal(C.invoiceDue({ closing_day: null, due_day: 31 }, '2027-02-28').due, '2027-03-31'); // compra no próprio dia 28 (vencimento = 28): vai para a fatura seguinte
});

test('V17: fechamento dia 31 em fevereiro e compra exatamente no dia de fechamento (vai para a fatura seguinte)', () => {
  const nu = { closing_day: 31, due_day: 10 };
  assert.deepEqual(C.invoiceDue(nu, '2027-02-10'), { closing: '2027-02-28', due: '2027-03-10' });
  assert.deepEqual(C.invoiceDue(nu, '2028-02-10'), { closing: '2028-02-29', due: '2028-03-10' });
  assert.deepEqual(C.invoiceDue(nu, '2028-02-29'), { closing: '2028-03-31', due: '2028-04-10' }, 'compra no dia de fechamento (29/02 bissexto)');
  assert.deepEqual(C.invoiceDue(nu, '2027-02-28'), { closing: '2027-03-31', due: '2027-04-10' }, 'compra no dia de fechamento (28/02 comum)');
  assert.deepEqual(C.invoiceDue(nu, '2028-02-28'), { closing: '2028-02-29', due: '2028-03-10' }, 'em ano bissexto o dia 28 ainda é antes do fechamento');
  const d5 = { closing_day: 5, due_day: 12 };
  assert.deepEqual(C.invoiceDue(d5, '2026-12-05'), { closing: '2027-01-05', due: '2027-01-12' }, 'no dia do fechamento: próxima fatura, já em janeiro');
  assert.deepEqual(C.invoiceDue(d5, '2026-12-04'), { closing: '2026-12-05', due: '2026-12-12' });
});

test('V17: virada de ano (dez -> jan): fatura, meses e parcelas atravessam 31/12 -> 01/01 sem pular nem repetir mês', () => {
  assert.deepEqual(C.invoiceDue({ closing_day: 25, due_day: 5 }, '2026-12-26'), { closing: '2027-01-25', due: '2027-02-05' });
  assert.deepEqual(C.invoiceDue({ closing_day: 25, due_day: 5 }, '2026-12-10'), { closing: '2026-12-25', due: '2027-01-05' });
  assert.deepEqual(C.invoiceDue({ closing_day: 2, due_day: 9 }, '2026-12-31'), { closing: '2027-01-02', due: '2027-01-09' });
  assert.equal(L.addMonthsYM('2026-12', 1), '2027-01'); assert.equal(L.addMonthsYM('2027-01', -1), '2026-12'); assert.equal(L.addMonthsYM('2026-12', 14), '2028-02');
  assert.deepEqual([0, 1, 2, 3].map((k) => L.addMonths('2026-12-31', k)), ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31'], 'sem deriva: sempre a partir da data original');
  assert.deepEqual([0, 1, 2, 3].map((k) => L.addMonths('2027-12-31', k)), ['2027-12-31', '2028-01-31', '2028-02-29', '2028-03-31']);
  assert.deepEqual(L.addMonthsYM('2026-01', 11), '2026-12'); assert.equal(L.addMonthsYM('2026-12', -12), '2025-12');
});

test('V17: empréstimo com 1º vencimento no dia 31 não deriva (2028 bissexto e 2027 comum) e fecha em centavos', () => {
  const { db } = mk();
  for (const [first, esperado] of [['2028-01-31', ['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30', '2028-05-31']], ['2027-01-31', ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']], ['2026-12-31', ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']]]) {
    const r = Loans.createLoan(db, { name: `Sint ${first}`, principal: 400, installment: 100.01, total_n: 5, first_due: first });
    assert.ok(r.loan, JSON.stringify(r)); assert.equal(r.loan.due_day, 31);
    const s = Loans.summarize(db, r.loan, '2026-12-03');
    assert.deepEqual(s.payments.map((p) => p.due_date), esperado, first);
    assert.equal(s.installmentsTotal, 500.05, 'soma das parcelas em centavos exatos'); assert.equal(s.aPagar, 500.05); assert.equal(s.jurosPorParcelas, 100.05);
  }
});

test('V17: receita no dia 31/30 e assinatura no dia 31 caem no último dia de fevereiro; salário no fim de semana antecipa para a sexta (só fim de semana)', () => {
  assert.equal(L.incomeDate('2027-02', 31, 'none').effective, '2027-02-28'); assert.equal(L.incomeDate('2028-02', 30, 'none').effective, '2028-02-29');
  const dom = L.incomeDate('2027-02', 31, 'prev_business'); assert.deepEqual(dom, { nominal: '2027-02-28', effective: '2027-02-26', moved: true }, '28/02/2027 é domingo');
  assert.deepEqual(L.incomeDate('2028-02', 31, 'prev_business'), { nominal: '2028-02-29', effective: '2028-02-29', moved: false }, '29/02/2028 é terça');
  assert.equal(L.incomeDate('2026-12', 31, 'prev_business').effective, '2026-12-31'); // quinta
  assert.equal(L.incomeDate('2027-01', 1, 'prev_business').effective, '2027-01-01', '01/01/2027 é sexta: não move');
  assert.equal(L.incomeDate('2027-05', 1, 'prev_business').effective, '2027-04-30', '01/05/2027 é sábado: volta para a sexta 30/04 (muda de mês)');
  const { db } = mk();
  db.prepare("INSERT INTO recurrences(name,match,amount,day,start,status) VALUES('Sint','SINT',19.99,31,'2027-01','ativa')").run();
  const occ = Rec.occurrences(db, { today: '2026-12-03', from: '2027-01', to: '2028-04' });
  const dates = Object.fromEntries(occ.map((o) => [o.month, o.date])); // month = fatura; date = data esperada da compra (dia 31 limitado ao fim de cada mês)
  assert.equal(dates['2027-02'], '2027-01-31'); assert.equal(dates['2027-03'], '2027-02-28', 'fev/2027 tem 28 dias'); assert.equal(dates['2027-05'], '2027-04-30');
  assert.equal(dates['2028-03'], '2028-02-29', 'fev/2028 é bissexto'); assert.equal(dates['2028-04'], '2028-03-31');
});

// ---------------------------------------------------------------- V16: centavos residuais, estorno, crédito em fatura
const addParc = (app, mp, { uid, n, amount, month, due }) => app.imp.addInstallment({ uid, descr: 'COMPRA TRES VEZES', amount, n, total: 3, date: '2026-12-01', month, due_date: due, card_id: mp });
const clean = (app) => app.db.exec('DELETE FROM recurrences; DELETE FROM forecasts; DELETE FROM loan_payments; DELETE FROM loans');
const cents = (v) => M.toCents(v);

test('V16: 100,00 em 3x (33,33 + 33,33 + 33,34): um contrato só, soma = 10000 centavos, sem projeção extra nem duplicidade', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago');
  try {
    clean(app); const [p1, p2, p3] = M.splitCents(10000, 3).map(M.fromCents);
    assert.deepEqual([p1, p2, p3], [33.33, 33.33, 33.34]);
    addParc(app, mp, { uid: 'v16a', n: 1, amount: p1, month: '2026-12', due: '2026-12-15' }); addParc(app, mp, { uid: 'v16b', n: 2, amount: p2, month: '2027-01', due: '2027-01-15' }); addParc(app, mp, { uid: 'v16c', n: 3, amount: p3, month: '2027-02', due: '2027-02-15' });
    const rows = app.db.prepare("SELECT inst_n n, amount a, month m, projected p, inst_key k FROM tx WHERE card_id=? AND inst_total=3 AND ignored=0 ORDER BY inst_n").all(mp);
    assert.equal(rows.length, 3, 'três parcelas, nenhuma projeção sobrando'); assert.ok(rows.every((r) => !r.p));
    assert.equal(new Set(rows.map((r) => r.k)).size, 1, 'mesmo contrato apesar de 1 centavo de diferença');
    assert.equal(rows.reduce((a, r) => a + cents(r.a), 0), 10000);
    const sj = Q.summary(app.db, '2027-02'); const ct = sj.parcelas.find((c) => /COMPRA TRES/.test(c.name));
    assert.ok(ct, 'contrato listado'); assert.equal(ct.total, 3);
    const dez = Q.summary(app.db, '2026-12'); const ct2 = dez.parcelas.find((c) => /COMPRA TRES/.test(c.name));
    assert.equal(ct2.remainingValue, 66.67, 'restante após a 1ª: 33,33 + 33,34');
    assert.equal(dez.futureInstallments.reduce((a, f) => a + cents(f.value), 0), 6667);
    // reconstruir não duplica nada
    app.imp.rebuild(); assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE card_id=? AND inst_total=3").get(mp).c, 3);
  } finally { app.close(); }
});

test('V16: só 1ª e 2ª parcelas (33,34 + 33,33): a projeção da 3ª usa a última parcela real e o contrato fecha em 100,00; reconstruir é idempotente', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago');
  try {
    clean(app);
    addParc(app, mp, { uid: 'v16d', n: 1, amount: 33.34, month: '2026-12', due: '2026-12-15' }); addParc(app, mp, { uid: 'v16e', n: 2, amount: 33.33, month: '2027-01', due: '2027-01-15' });
    const all = () => app.db.prepare("SELECT inst_n n, amount a, projected p FROM tx WHERE card_id=? AND inst_total=3 AND ignored=0 ORDER BY inst_n").all(mp);
    assert.deepEqual(all().map((r) => [r.n, r.a, r.p]), [[1, 33.34, 0], [2, 33.33, 0], [3, 33.33, 1]]);
    assert.equal(all().reduce((a, r) => a + cents(r.a), 0), 10000, '33,34 + 33,33 + 33,33 = 100,00');
    app.imp.rebuild(); app.imp.rebuild(); assert.equal(all().length, 3);
    // chegou a parcela 3 real (33,33): a projeção some e o total continua 100,00 (não vira 4 linhas)
    addParc(app, mp, { uid: 'v16f', n: 3, amount: 33.33, month: '2027-02', due: '2027-02-15' });
    assert.deepEqual(all().map((r) => [r.n, r.p]), [[1, 0], [2, 0], [3, 0]]); assert.equal(all().reduce((a, r) => a + cents(r.a), 0), 10000);
  } finally { app.close(); }
});

test('V16: estorno parcial na fatura abate em centavos; fluxo = soma das faturas por cartão (sem ruído, sem duplicar)', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago');
  try {
    clean(app);
    addParc(app, mp, { uid: 'v16g', n: 1, amount: 33.34, month: '2026-12', due: '2026-12-15' });
    const ins = (uid, amount, kind) => app.db.prepare("INSERT INTO tx(uid,source,date,charge_date,month,due_date,descr,base,amount,kind,category,modality,card_id,due_real) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1)")
      .run(uid, 'Mercado Pago', '2026-12-02', '2026-12-15', '2026-12', '2026-12-15', 'LOJA B', 'LOJA B', amount, kind, 'Outros', 'À vista', mp);
    ins('v16h', 0.1, 'despesa'); ins('v16i', 0.2, 'despesa'); ins('v16j', 10.01, 'estorno');
    const s = Q.summary(app.db, '2026-12'); const card = s.byCard.find((c) => c.id === mp);
    assert.equal(card.total, 23.63, '33,34 + 0,10 + 0,20 − 10,01 = 23,63 exatos (a soma em float dá 23,63000000000001)');
    assert.equal(cents(s.flow.find((f) => f.month === '2026-12').gastos), s.byCard.reduce((a, c) => a + cents(c.total), 0), 'fluxo do mês = soma dos cartões, em centavos');
    assert.equal(s.totals.gastos, 23.63); assert.equal(s.byCategory.reduce((a, c) => a + cents(c.value), 0), 2363, 'categorias fecham com o total');
    assert.ok(Number.isInteger(cents(s.totals.gastos)) && s.totals.gastos === M.fromCents(cents(s.totals.gastos)), 'no máximo 2 decimais');
    // o estorno não vira entrada de caixa nem aparece duas vezes
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE kind='estorno'").get().c, 1);
  } finally { app.close(); }
});

test('V16: crédito de fatura fechada abate a próxima em centavos (33,33 de crédito x parcela 33,34): sobra 0,01, crédito esgotado, nada duplicado', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago');
  try {
    clean(app);
    app.db.prepare("INSERT INTO imports(file,source,balance,balance_date,card_id,month,due_date,open) VALUES('sint-dez.ofx','Mercado Pago',33.33,'20261205',?,'2026-12','2026-12-15',0)").run(mp);
    addParc(app, mp, { uid: 'v16k', n: 2, amount: 33.34, month: '2027-01', due: '2027-01-15' });
    const s = Q.summary(app.db, '2027-01'); const c = s.byCard.find((x) => x.id === mp); const f = s.flow.find((x) => x.month === '2027-01');
    assert.equal(c.creditUsed, 33.33); assert.equal(c.total, 0.01); assert.equal(f.creditoCartao, 33.33); assert.equal(f.gastos, 0.01, 'gasto do mês = 33,34 − 33,33; o crédito não conta duas vezes');
    const cr = s.credits.find((x) => x.card_id === mp); assert.equal(cr.available, 0); assert.equal(cr.usedTotal, 33.33); assert.equal(cr.original, 33.33);
    // crédito maior que a fatura: o resto transporta e a soma (usado + disponível) fecha com o original
    app.db.prepare("UPDATE imports SET balance=100 WHERE file='sint-dez.ofx'").run();
    const s2 = Q.summary(app.db, '2027-01'); const cr2 = s2.credits.find((x) => x.card_id === mp);
    assert.equal(cr2.usedTotal, 66.68, 'abate a parcela real de jan e a projetada de fev (33,34 cada)'); assert.equal(cr2.available, 33.32); assert.equal(cents(cr2.usedTotal) + cents(cr2.available), cents(cr2.original));
    assert.equal(s2.byCard.find((x) => x.id === mp).total, 0); assert.equal(s2.flow.find((x) => x.month === '2027-01').gastos, 0);
  } finally { app.close(); }
});

test('V17: pagamento da fatura no dia do fechamento não entra como gasto nem duplica a fatura', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago');
  try {
    clean(app);
    const ins = (uid, date, amount, kind, month) => app.db.prepare("INSERT INTO tx(uid,source,date,charge_date,month,due_date,descr,base,amount,kind,category,modality,card_id,due_real) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1)")
      .run(uid, 'Mercado Pago', date, date, month, `${month}-15`, 'X', 'X', amount, kind, 'Outros', 'À vista', mp);
    const closing = C.invoiceDue({ closing_day: 8, due_day: 15 }, '2026-11-20').closing; assert.equal(closing, '2026-12-08');
    ins('v17a', closing, 40.5, 'despesa', '2027-01'); // compra no dia do fechamento: fatura seguinte (vence em jan)
    ins('v17b', closing, 125.9, 'pagamento', '2026-12'); // pagamento da fatura anterior no dia do fechamento
    ins('v17c', '2026-12-07', 20.25, 'despesa', '2026-12');
    const dez = Q.summary(app.db, '2026-12'), jan = Q.summary(app.db, '2027-01');
    assert.equal(dez.byCard.find((c) => c.id === mp).total, 20.25, 'o pagamento não é gasto'); assert.equal(jan.byCard.find((c) => c.id === mp).total, 40.5);
    assert.equal(cents(dez.totals.gastos) + cents(jan.totals.gastos), 6075, 'cada compra aparece uma vez só');
  } finally { app.close(); }
});

test('BUG corrigido (3.4): destino "conta conjunta" não vaza ruído de float (3000,30 − 0,10 dava 3000.2000000000003 na API)', async () => {
  assert.equal(3000.3 - 0.1, 3000.2000000000003, 'o ruído existe em ponto flutuante');
  const app = await newApp();
  try {
    clean(app); app.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('conj_total','3000.30'),('conj_invest','0.10'),('conj_inicio','2026-01')").run();
    const s = Q.summary(app.db, '2026-12'); const d = s.dest.find((x) => /contas da família/.test(x.name));
    assert.equal(d.value, 3000.2); assert.equal(s.totals.conjuntaFixa, 3000.3);
    for (const x of s.dest) assert.equal(x.value, M.fromCents(M.toCents(x.value)), `${x.name}: no máximo 2 decimais`);
    // todo valor monetário do resumo tem no máximo 2 casas (contrato da API)
    const bad = []; (function walk(o, p) { if (typeof o === 'number') { if (M.isNoisy(o) && !/pct|Pct|ratio|percent|k$|p25|p75/i.test(p)) bad.push(p); } else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${p}.${k}`); })(Q.summary(app.db, '2026-12', null, { noPattern: true }), 's');
    assert.deepEqual(bad.slice(0, 5), [], 'valores com mais de 2 casas decimais no resumo');
  } finally { app.close(); }
});
