'use strict';
// Item 3 da revisão: mês inválido (2026-13, 0001-01, 9999-12) nunca derruba summary/cashflow/insights; rotas recusam; linha ruim já gravada vira aviso.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, serve, Q } = require('./revisao-helpers');
const L = require('../lib');

test('L.isYM: 01–12 e ano plausível; validDate com faixa de ano', () => {
  for (const ok of ['2026-01', '2026-12', '2000-01', '2100-12']) assert.equal(L.isYM(ok), true, ok);
  for (const no of ['2026-13', '2026-00', '0001-01', '9999-12', '1999-12', '2101-01', '2026-1', '2026-01-01', '', null, undefined, 202601]) assert.equal(L.isYM(no), false, String(no));
  assert.equal(L.validDate('0001-01-01'), false); assert.equal(L.validDate('2026-02-28'), true); assert.equal(L.validDate('2026-02-30'), false);
});

test('rotas recusam mês inválido com 400 e não gravam', async () => {
  const app = await newApp(); const s = await serve(app);
  try {
    const n0 = app.db.prepare('SELECT COUNT(*) c FROM tx').get().c;
    const cases = [
      ['POST', '/api/transactions', { descr: 'x', amount: 1, date: '2026-12-02', month: '2026-13' }],
      ['POST', '/api/transactions', { descr: 'x', amount: 1, date: '2026-12-02', month: '0001-01' }],
      ['POST', '/api/transactions', { descr: 'x', amount: 1, date: '0001-12-02' }],
      ['POST', '/api/installments', { descr: 'x', amount: 10, n: 2, total: 6, date: '2026-11-20', month: '2026-13', card_id: 2 }],
      ['POST', '/api/incomes', { descr: 'x', amount: 10, recurring: true, day: 5, start_month: '0001-01' }],
      ['POST', '/api/incomes', { descr: 'x', amount: 10, recurring: true, day: 5, start_month: '2026-01', end_month: '2026-13' }],
      ['POST', '/api/forecasts', { name: 'f', amount: 10, freq: 'mensal', start: '2026-13', pay: 'cartao', card_id: 2 }],
      ['POST', '/api/forecasts', { name: 'f', amount: 10, freq: 'unica', month: '0001-01', pay: 'cartao', card_id: 2 }],
      ['POST', '/api/recurrences', { name: 'r', amount: 10, start: '2026-13', card_id: 2, day: 5 }],
    ];
    for (const [m, p, b] of cases) { const r = await s.req(m, p, b); assert.equal(r.status, 400, `${m} ${p} ${JSON.stringify(b)} -> ${r.status} ${r.text.slice(0, 100)}`); }
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM tx').get().c, n0);
    // consultas com mês inválido caem no mês atual (200)
    for (const p of ['/api/summary?month=2026-13', '/api/summary?month=0001-01', '/api/insights?month=2026-99', '/api/transactions?month=2026-13']) assert.equal((await s.req('GET', p)).status, 200, p);
  } finally { s.close(); }
});

test('linhas inválidas já gravadas: summary, cashflow, insights e previsões respondem 200 com aviso', async () => {
  const app = await newApp(); const s = await serve(app);
  try {
    // âncora de saldo + receita real + dado ruim gravado direto no banco (como se viesse de versão anterior)
    assert.equal((await s.req('POST', '/api/accounts', { name: 'BB' })).status, 201);
    assert.equal((await s.req('POST', '/api/accounts/1/balances', { date: '2026-12-01', balance: 1000 })).status < 300, true);
    app.db.prepare("INSERT INTO incomes(descr,amount,recurring,day,start_month,category) VALUES('salario',5000,1,5,'2026-01','Salário')").run();
    app.db.prepare("INSERT INTO incomes(descr,amount,recurring,day,start_month,category) VALUES('ruim',1,1,5,'0001-01','Outros')").run();
    app.db.prepare("INSERT INTO incomes(descr,amount,recurring,date,start_month,category) VALUES('ruim2',1,0,'2026-13-05',NULL,'Outros')").run();
    const ins = app.db.prepare(`INSERT INTO tx(uid,source,date,charge_date,month,descr,base,amount,kind,category,modality,projected,manual,card_id,due_real) VALUES(?,?,?,?,?,?,?,?,'despesa','Outros','Crédito à vista',0,1,2,1)`);
    ins.run('bad|1', 'Ourocard Visa', '2026-12-02', '2026-12-02', '2026-13', 'mes13', 'mes13', 12.5);
    ins.run('bad|2', 'Ourocard Visa', '2026-12-02', '2026-12-02', '0001-01', 'mes0001', 'mes0001', 7);
    ins.run('bad|3', 'Ourocard Visa', '2026-12-02', '2026-12-02', '2026-12', 'ok', 'ok', 10);
    app.db.prepare("INSERT INTO recurrences(name,amount,start,day,status,card_id) VALUES('rec ruim',10,'2026-13',5,'ativa',2)").run();
    app.db.prepare("INSERT INTO forecasts(name,amount,freq,start,pay,card_id) VALUES('prev ruim',10,'mensal','0001-01','cartao',2)").run();
    for (const p of ['/api/summary?month=2026-12', '/api/cashflow', '/api/insights?month=2026-12', '/api/forecasts', '/api/forecasts/suggestions', '/api/recurrences', '/api/cards', '/api/imports']) {
      const r = await s.req('GET', p); assert.equal(r.status, 200, `${p} -> ${r.status} ${r.text.slice(0, 120)}`);
    }
    const sm = (await s.req('GET', '/api/summary?month=2026-12')).json;
    assert.ok(Array.isArray(sm.warnings) && sm.warnings.some((w) => w.type === 'mes_invalido'), 'summary traz aviso de mês inválido');
    assert.ok(sm.months.every((m) => L.isYM(m)) && sm.months.length < 80, 'grade de meses sem 0001-01');
    // a linha válida do mesmo cartão continua contando em dez/2026; as inválidas não entram em nenhum mês
    const dez = sm.flow.find((f) => f.month === '2026-12'); assert.ok(dez.gastos >= 10 && dez.gastos < 5000, String(dez.gastos));
    assert.ok(!sm.flow.some((f) => f.month === '2026-13' || f.month === '0001-01'));
  } finally { s.close(); }
});

test('item 11: parseMoney com number não trata 0.125/1.234 como milhar; texto continua igual', () => {
  assert.equal(L.parseMoney(0.125), 0.125); assert.equal(L.parseMoney(1.234), 1.234); assert.equal(L.parseMoney(12.5), 12.5); assert.equal(L.parseMoney(-3.001), -3.001);
  assert.ok(Number.isNaN(L.parseMoney(NaN))); assert.ok(Number.isNaN(L.parseMoney(Infinity)));
  assert.equal(L.parseMoney('1.234'), 1234); assert.equal(L.parseMoney('1.234,56'), 1234.56); assert.equal(L.parseMoney('0.125'), 0.125); assert.equal(L.parseMoney('11,90'), 11.9);
});
