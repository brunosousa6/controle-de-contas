'use strict';
// Item 13 da revisão (baixas): active "false", start inválido, chave de baixa validada, OFX vazio não cria cartão, previsão na conta limpa o cartão.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, serve, cardId } = require('./revisao-helpers');
const A = require('../accounts');

test('item 13: active "false" desativa de verdade; valor que não é booleano dá 400 (receita, previsão, cartão)', async () => {
  const app = await newApp(); const s = await serve(app); const visa = cardId(app, 'Ourocard Visa');
  try {
    const inc = (await s.req('POST', '/api/incomes', { descr: 'x', amount: 10, recurring: true, day: 5, start_month: '2026-12' })).json.id;
    assert.equal((await s.req('PATCH', `/api/incomes/${inc}`, { active: 'false' })).status, 200);
    assert.equal(app.db.prepare('SELECT active FROM incomes WHERE id=?').get(inc).active, 0, 'receita "false" = inativa');
    assert.equal((await s.req('PATCH', `/api/incomes/${inc}`, { active: 'talvez' })).status, 400);
    assert.equal((await s.req('PATCH', `/api/incomes/${inc}`, { active: 'true' })).status, 200); assert.equal(app.db.prepare('SELECT active FROM incomes WHERE id=?').get(inc).active, 1);
    const f = (await s.req('POST', '/api/forecasts', { name: 'f', category_id: 1, amount: 10, freq: 'mensal', start: '2027-01', pay: 'cartao', card_id: visa })).json.forecast;
    assert.equal((await s.req('PUT', `/api/forecasts/${f.id}`, { active: 'false' })).status, 200); assert.equal(app.db.prepare('SELECT active FROM forecasts WHERE id=?').get(f.id).active, 0);
    assert.equal((await s.req('PUT', `/api/forecasts/${f.id}`, { active: {} })).status, 400);
    assert.equal((await s.req('PUT', `/api/cards/${visa}`, { active: 'false' })).status, 200); assert.equal(app.db.prepare('SELECT active FROM cards WHERE id=?').get(visa).active, 0);
    assert.equal((await s.req('PUT', `/api/cards/${visa}`, { active: 'não sei' })).status, 400);
  } finally { s.close(); }
});

test('item 13: previsão que passa a pagar na conta limpa o cartão (e o contrário limpa a conta); mês inicial inválido ao aceitar sugestão = 400', async () => {
  const app = await newApp(); const s = await serve(app); const visa = cardId(app, 'Ourocard Visa');
  try {
    A.createAccount(app.db, { name: 'BB' }, '2026-12-03');
    const f = (await s.req('POST', '/api/forecasts', { name: 'f', category_id: 1, amount: 10, freq: 'mensal', start: '2027-01', pay: 'cartao', card_id: visa })).json.forecast;
    const up = await s.req('PUT', `/api/forecasts/${f.id}`, { pay: 'conta', account_id: 1 }); assert.equal(up.status, 200, up.text);
    assert.equal(app.db.prepare('SELECT card_id, account_id, pay FROM forecasts WHERE id=?').get(f.id).card_id, null, 'cartão limpo');
    const back = await s.req('PUT', `/api/forecasts/${f.id}`, { pay: 'cartao', card_id: visa }); assert.equal(back.status, 200, back.text);
    assert.equal(app.db.prepare('SELECT account_id FROM forecasts WHERE id=?').get(f.id).account_id, null, 'conta limpa');
    assert.equal((await s.req('POST', '/api/forecasts/suggestions/accept', { key: 'x', start: '2026-13' })).status, 400);
  } finally { s.close(); }
});

test('item 13: baixa com chave inventada é recusada e não grava; chave real do fluxo continua valendo', async () => {
  const app = await newApp(); const s = await serve(app);
  try {
    A.createAccount(app.db, { name: 'BB' }, '2026-12-03'); A.addBalance(app.db, 1, { date: '2026-12-01', balance: 1000 }, '2026-12-03');
    app.db.prepare("INSERT INTO incomes(descr,amount,recurring,day,start_month,category) VALUES('sal',5000,1,5,'2026-12','Salário')").run();
    for (const key of ['fatura:999:2026-12', 'receita:zzz', 'conjunta:../../x', 'fatura:2:2026-13', 'fatura:2:2026-12; DROP', 'conjunta:2026-00', 'conjunta:0001-01']) {
      const r = await s.req('POST', '/api/cashflow/mark', { key, action: 'paid' }); assert.ok(r.status === 400 || r.status === 404, `${key} -> ${r.status}`);
    }
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM cash_marks').get().c, 0);
    const key = (await s.req('GET', '/api/cashflow')).json.events.find((e) => e.kind === 'conjunta').key;
    assert.equal((await s.req('POST', '/api/cashflow/mark', { key, action: 'paid', paid_date: '2026-12-02' })).status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM cash_marks').get().c, 1);
  } finally { s.close(); }
});

test('item 13: OFX vazio (sem lançamentos nem saldo) não cria cartão e não é registrado como importado', async () => {
  const app = await newApp();
  try {
    const n0 = app.db.prepare('SELECT COUNT(*) c FROM cards').get().c;
    app.drop('FANTASMA_QUALQUER.ofx', 'OFXHEADER:100\n<OFX><CCACCTFROM><ACCTID>\n9999000000009999\n</ACCTID></CCACCTFROM><BANKTRANLIST>\n</BANKTRANLIST></OFX>');
    const r = app.sync().find((x) => x.file === 'FANTASMA_QUALQUER.ofx');
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM cards').get().c, n0, 'nenhum cartão novo');
    assert.equal(r.status, 'ignorado'); assert.match(r.reason, /sem lançamentos/i);
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM imports WHERE file='FANTASMA_QUALQUER.ofx'").get().c, 0);
  } finally { app.close(); }
});

test('item 13: chaves válidas de fatura (cartão existente) e de receita são aceitas; cartão inexistente é recusado', async () => {
  const app = await newApp(); const s = await serve(app); const visa = cardId(app, 'Ourocard Visa');
  try {
    const inc = app.db.prepare("INSERT INTO incomes(descr,amount,recurring,day,start_month,category) VALUES('sal',5000,1,5,'2026-12','Salário')").run().lastInsertRowid;
    for (const key of [`fatura:${visa}:2026-12`, `receita:${inc}:2026-12-05`, `conjunta-extra:${inc}`]) assert.equal((await s.req('POST', '/api/cashflow/mark', { key, action: 'unpaid' })).status, 200, key);
    assert.equal((await s.req('POST', '/api/cashflow/mark', { key: 'fatura:9999:2026-12', action: 'unpaid' })).status, 400);
  } finally { s.close(); }
});
