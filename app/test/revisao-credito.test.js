'use strict';
// Item 5 da revisão: fatura fechada com saldo credor não vira entrada na conta, não reduz o gasto do mês e não é abatida duas vezes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, ofx, acct, flow, Q } = require('./revisao-helpers');
const A = require('../accounts'); const CF = require('../cashflow');

test('item 5: crédito de 150 na fatura de dez: gasto de dez não fica negativo, jan abate 1 vez (max(0, compras - crédito)), nada vira entrada na conta', async () => {
  const app = await newApp();
  try {
    app.db.exec('DELETE FROM recurrences; DELETE FROM forecasts'); // isola: sem assinaturas previstas
    A.createAccount(app.db, { name: 'BB' }, '2026-12-03'); A.addBalance(app.db, 1, { date: '2026-12-01', balance: 1000 }, '2026-12-03');
    app.drop('OUROCARD_VISA-Dez_26.ofx', ofx({ acc: acct.visa, dtasof: '20261205', bal: 150, rows: [['20261101', -50, 'LOJA A'], ['20261110', 200, 'ESTORNO LOJA B']] }));
    app.drop('OUROCARD_VISA-Próxima_Fatura.ofx', ofx({ acc: acct.visa, dtasof: '20261203', bal: 0, rows: [['20261201', -100, 'LOJA C'], ['20261202', -40, 'LOJA D']] }));
    app.drop('OUROCARD_ELO-Dez_26.ofx', ofx({ acc: acct.elo, dtasof: '20261210', bal: -300, rows: [['20261101', -300, 'LOJA E']] }));
    app.sync();
    const visa = app.db.prepare("SELECT id FROM cards WHERE name='Ourocard Visa'").get().id;
    const s = Q.summary(app.db, '2026-12'); const sj = Q.summary(app.db, '2027-01');
    const bc = (x, m) => x.byCard.find((c) => c.id === visa);
    assert.equal(bc(s).total, 0, 'fatura de dez (crédito de 150) não é gasto negativo');
    assert.ok(s.byCard.every((c) => c.total >= 0));
    const jan = bc(sj); assert.equal(jan.creditUsed, 140, 'jan: compras de 140, abate 140 do crédito de 150'); assert.equal(jan.total, 0);
    assert.equal(sj.credits.find((c) => c.card_id === visa).available, 10);
    // o fluxo mensal é a soma dos totais por cartão: nada de gasto negativo em dez nem abatimento em dobro em jan
    const f = flow(app); const sumCards = (m) => Q.summary(app.db, m).byCard.reduce((a, c) => a + c.total, 0);
    for (const m of ['2026-12', '2027-01', '2027-02']) assert.ok(Math.abs(f[m].gastos - sumCards(m)) < 0.011, `${m}: ${f[m].gastos} x ${sumCards(m)}`);
    // fluxo diário: nenhuma fatura com valor positivo (entrada) e o saldo não sobe no vencimento da fatura credora
    const cf = CF.compute(app.db, { today: '2026-12-03' });
    const fat = cf.events.filter((e) => e.kind === 'fatura'); assert.ok(fat.length > 0);
    assert.ok(fat.every((e) => e.amount <= 0), JSON.stringify(fat.filter((e) => e.amount > 0)));
    const bal = (d) => cf.daily.find((p) => p.date === d).balance;
    assert.ok(bal('2026-12-05') <= bal('2026-12-04'), `saldo 05/12 ${bal('2026-12-05')} > 04/12 ${bal('2026-12-04')}`);
    assert.equal(cf.events.some((e) => e.key === `fatura:${visa}:2026-12`), false, 'sem evento de caixa para a fatura credora');
  } finally { app.close(); }
});
