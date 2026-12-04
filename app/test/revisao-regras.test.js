'use strict';
// Item 12 da revisão: regra apagada não volta (padrão nem a "Pix no crédito" aprendida do PDF), nem a categoria vazia; exclusão de regra por rota.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, serve, reopen } = require('./revisao-helpers');

const parsed = (due, uid, n) => ({ format: 'pdf', holder: 'MARIA TESTE DA SILVA', source: 'Mercado Pago', acct: '', last4: '', org: 'Mercado Pago', dtserver: null, open: false, dtasof: due, balance: { amount: -100, date: due.replace(/-/g, '') },
  rows: [{ date: '2026-11-20', desc: `MP*MARIATESTE - Parcela ${n}/3`, raw: 'MP*MARIATESTE', merchant: 'MP*MARIATESTE', base: 'MP*MARIATESTE', amount: 100, kind: 'despesa', inst_n: n, inst_total: 3, uid }] });
const nRule = (app, p) => app.db.prepare('SELECT COUNT(*) c FROM rules WHERE pattern LIKE ?').get(p).c;

test('item 12: regra padrão apagada pela rota não volta nem ao reiniciar', async () => {
  let app = await newApp(); let s = await serve(app);
  try {
    const rules = (await s.req('GET', '/api/rules')).json; assert.ok(Array.isArray(rules.items) && rules.items.length > 20);
    const nf = rules.items.find((r) => r.pattern === 'NETFLIX'); assert.ok(nf && nf.user === 0);
    assert.equal((await s.req('DELETE', `/api/rules/${nf.id}`)).status, 200);
    assert.equal(nRule(app, 'NETFLIX'), 0); assert.equal((await s.req('DELETE', `/api/rules/${nf.id}`)).status, 404);
    s.close(); app = await reopen(app);
    assert.equal(nRule(app, 'NETFLIX'), 0, 'depois de reiniciar a regra padrão apagada continua apagada');
    assert.ok(nRule(app, 'UBER') > 0 || nRule(app, 'GOOGLE') > 0, 'as demais regras padrão continuam');
    // o usuário pode recriar a regra pela marcação "aplicar a parecidos": o tombstone cai
    s = await serve(app);
    const t = (await s.req('POST', '/api/transactions', { descr: 'NETFLIX TESTE', amount: 10, date: '2026-12-02' })).json;
    assert.equal((await s.req('PATCH', `/api/transactions/${t.id}`, { category: 'Compras', apply_similar: true })).status, 200);
    assert.equal(nRule(app, 'NETFLIX%'), 1);
  } finally { s.close(); }
});

test('item 12: regra "Pix no crédito" apagada e categoria unida/apagada não voltam com o PDF seguinte', async () => {
  const app = await newApp(); const s = await serve(app);
  try {
    app.imp.importText('fatura-cartao-mercado-pago-2026-12.pdf', null, { mtimeMs: 1, size: 1 }, parsed('2026-12-14', 'p1#1', 1));
    const r = (await s.req('GET', '/api/rules')).json.items.find((x) => x.pattern.startsWith('MP*MARIATESTE')); assert.ok(r, 'regra aprendida'); assert.equal(r.category, 'Pix no crédito');
    assert.equal((await s.req('DELETE', `/api/rules/${r.id}`)).status, 200);
    app.imp.importText('fatura-cartao-mercado-pago-2026-12.pdf', null, { mtimeMs: 2, size: 2 }, parsed('2026-12-14', 'p1#1', 1));
    assert.equal(nRule(app, 'MP*MARIATESTE%'), 0, 'regra apagada não é recriada pelo PDF');
    // categoria: une a Pix à Compras; o PDF seguinte não recria a categoria vazia
    const cats = (await s.req('GET', '/api/categories')).json; const pix = cats.find((c) => c.name === 'Pix no crédito'); const compras = cats.find((c) => c.name === 'Compras');
    if (pix) assert.equal((await s.req('POST', `/api/categories/${pix.id}/merge`, { into: compras.id })).status, 200);
    app.db.prepare("INSERT INTO rules(pattern,category,user) VALUES('MP*MARIATESTE','Compras',1)").run(); // o usuário refez a regra apontando para Compras
    app.imp.importText('fatura-cartao-mercado-pago-2027-01.pdf', null, { mtimeMs: 3, size: 3 }, parsed('2027-01-14', 'p2#1', 2));
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM categories WHERE name='Pix no crédito'").get().c, 0, 'categoria vazia não volta');
    assert.equal(app.db.prepare("SELECT category FROM rules WHERE pattern='MP*MARIATESTE'").get().category, 'Compras');
  } finally { s.close(); }
});
