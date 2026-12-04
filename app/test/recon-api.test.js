'use strict';
// Endpoints de vínculo de extrato (3.2) e da central de conciliação (3.3): autenticação, validação, sem dados pessoais nos erros. Sintético.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, serve } = require('./revisao-helpers');
const { bank, scene } = require('./recon-helpers');

async function boot() {
  const app = await newApp(); const s = scene({ db: app.db });
  app.db.prepare("INSERT INTO accounts(name,active) VALUES('Conta B',1)").run(); // 2 contas: origem nova vai para revisão
  app.drop('ext.ofx', bank({ acct: '77777-7', bal: '1000.00', rows: [['20261202', -98.2, 'Pix - Enviado', '02/12 10:00 CICRANO DA SILVA'], ['20261202', -7, 'Pix - Enviado', '02/12 PADARIA']] }));
  app.sync(); const c = await serve(app);
  return { app, s, ...c };
}

test('sem sessão: 401 nas rotas novas', async () => {
  const b = await boot();
  try {
    for (const [m, p] of [['GET', '/api/reconcile'], ['GET', '/api/imports/reviews'], ['POST', '/api/reconcile/reprocess'], ['PUT', '/api/reconcile/holder']]) {
      const r = await fetch(`http://127.0.0.1:${b.port}${p}`, { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'GET' ? undefined : '{}' }); assert.equal(r.status, 401, `${m} ${p}`);
    }
  } finally { b.close(); }
});

test('fila de revisão por HTTP: lista (sem número da conta), valida, vincula conta nova ou existente e reprocessa', async () => {
  const b = await boot();
  try {
    const imp = await b.req('GET', '/api/imports'); assert.equal(imp.status, 200); assert.equal(imp.json.reviews.length, 1);
    const rv = imp.json.reviews[0]; assert.equal(rv.code, 'origem_desconhecida'); assert.equal(rv.linkable, true); assert.ok(!JSON.stringify(imp.json).includes('77777'), 'nenhum número de conta na API'); assert.ok(!('acct_hash' in rv.origin));
    assert.deepEqual(imp.json.accounts.map((a) => a.name).sort(), ['Conta A', 'Conta B']);
    assert.equal((await b.req('POST', `/api/imports/reviews/${rv.id}/link`, {})).status, 400);
    assert.equal((await b.req('POST', `/api/imports/reviews/${rv.id}/link`, { account_id: 999 })).status, 404);
    assert.equal((await b.req('POST', '/api/imports/reviews/999/link', { account_id: 1 })).status, 404);
    const ok = await b.req('POST', `/api/imports/reviews/${rv.id}/link`, { name: 'Conta Nova' }); assert.equal(ok.status, 200); assert.equal(ok.json.reviews.length, 0); assert.equal(ok.json.results[0].bank, true);
    const accs = (await b.req('GET', '/api/accounts')).json; const nova = accs.find((a) => a.name === 'Conta Nova'); assert.equal(nova.origins.length, 1); assert.match(nova.origins[0].acct_mask, /^••••/); assert.ok(!JSON.stringify(accs).includes('77777'));
    assert.equal((await b.req('POST', `/api/imports/reviews/${rv.id}/link`, { account_id: 1 })).status, 404, 'já resolvida');
    assert.equal((await b.req('DELETE', `/api/accounts/${nova.id}/origins/${nova.origins[0].id}`)).status, 200); assert.equal((await b.req('DELETE', `/api/accounts/${nova.id}/origins/${nova.origins[0].id}`)).status, 404);
  } finally { b.close(); }
});

test('central por HTTP: lista por estado, confirmar/vincular/ignorar/desfazer, titular e reprocessar', async () => {
  const b = await boot();
  try {
    const rv = (await b.req('GET', '/api/imports')).json.reviews[0]; await b.req('POST', `/api/imports/reviews/${rv.id}/link`, { account_id: 1 });
    assert.equal((await b.req('GET', '/api/reconcile?state=invalido')).status, 400);
    const l = (await b.req('GET', '/api/reconcile')).json; assert.equal(l.counts.sugerido, 1); assert.equal(l.counts.nao_conciliado, 1); assert.ok(l.events.some((e) => e.key === b.s.fatura)); assert.deepEqual(l.pendingRuns, []);
    const sug = l.items.sugerido[0]; assert.match(sug.reason, /sem relação/); assert.equal(sug.commitments[0].key, b.s.fatura);
    assert.equal((await b.req('POST', `/api/reconcile/items/${sug.id}/link`, { keys: [] })).status, 400);
    assert.equal((await b.req('POST', `/api/reconcile/items/${sug.id}/link`, { keys: ['x:y'] })).status, 404);
    assert.equal((await b.req('POST', '/api/reconcile/items/999/confirm', {})).status, 404);
    const c = await b.req('POST', `/api/reconcile/items/${sug.id}/confirm`, {}); assert.equal(c.status, 200); assert.equal(c.json.item.state, 'confirmado'); assert.ok(c.json.cashflow);
    const nc = l.items.nao_conciliado[0];
    assert.equal((await b.req('POST', `/api/reconcile/items/${nc.id}/ignore`, {})).json.item.state, 'ignorado');
    assert.equal((await b.req('POST', `/api/reconcile/items/${nc.id}/undo`, {})).json.item.state, 'nao_conciliado');
    assert.equal((await b.req('POST', `/api/reconcile/items/${sug.id}/undo`, {})).json.item.state, 'desfeito');
    assert.equal((await b.req('POST', `/api/reconcile/items/${sug.id}/undo`, {})).status, 409);
    assert.equal((await b.req('PUT', '/api/reconcile/holder', { name: 'Fulano de Tal' })).json.holder, 'Fulano de Tal'); assert.equal((await b.req('GET', '/api/reconcile')).json.holder, 'Fulano de Tal');
    assert.equal((await b.req('PUT', '/api/reconcile/holder', { name: 'x'.repeat(200) })).status, 400);
    const rp = await b.req('POST', '/api/reconcile/reprocess', {}); assert.equal(rp.status, 200); assert.deepEqual(rp.json.results, []);
    assert.equal((await b.req('POST', '/api/reconcile/reprocess', { file: '../x' })).status, 400);
    assert.ok((await b.req('GET', '/api/cashflow')).json.recon);
  } finally { b.close(); }
});
