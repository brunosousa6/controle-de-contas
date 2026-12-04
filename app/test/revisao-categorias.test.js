'use strict';
// Item 7 da revisão: excluir/unir categoria cuida das previsões; id de categoria não é reaproveitado; PATCH de lançamento recusa categoria inexistente/arquivada/de tipo errado.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, serve, cardId } = require('./revisao-helpers');

test('item 7: unir/excluir categoria move ou preserva as previsões; id não é reaproveitado', async () => {
  const app = await newApp(); const s = await serve(app); const visa = cardId(app, 'Ourocard Visa');
  try {
    const mk = async (name) => (await s.req('POST', '/api/categories', { name })).json.category;
    const fc = async (name, cat) => (await s.req('POST', '/api/forecasts', { name, category_id: cat, amount: 50, freq: 'mensal', start: '2027-02', pay: 'cartao', card_id: visa })).json.forecast;
    const outros = (await s.req('GET', '/api/categories')).json.find((c) => c.name === 'Outros');
    // excluir categoria em uso por previsão: nunca deixa category_id órfão (arquiva, como já faz com assinaturas)
    const cx = await mk('CatX'); const fx = await fc('PX', cx.id);
    const del = await s.req('DELETE', `/api/categories/${cx.id}`); assert.equal(del.status, 200);
    const cats = (await s.req('GET', '/api/categories')).json; const f1 = (await s.req('GET', `/api/forecasts/${fx.id}`)).json;
    assert.ok(cats.some((c) => c.id === f1.category_id), 'a previsão aponta para uma categoria que existe');
    // unir: a previsão vai para a categoria de destino
    const cz = await mk('CatZ'); const fz = await fc('PZ', cz.id);
    const mg = await s.req('POST', `/api/categories/${cz.id}/merge`, { into: outros.id }); assert.equal(mg.status, 200);
    assert.equal((await s.req('GET', `/api/forecasts/${fz.id}`)).json.category_id, outros.id);
    const it = (await s.req('GET', '/api/forecasts')).json.items.find((i) => i.id === fz.id); assert.equal(it.category, 'Outros');
    // id não reaproveitado: apaga a última categoria criada e cria outra
    const ca = await mk('CatA'); assert.equal((await s.req('DELETE', `/api/categories/${ca.id}`)).json.deleted, true);
    const cb = await mk('CatB'); assert.ok(cb.id > ca.id, `id reaproveitado: ${cb.id} <= ${ca.id}`);
    // unir também não libera o id da categoria absorvida
    const cc = await mk('CatC'); await s.req('POST', `/api/categories/${cc.id}/merge`, { into: outros.id }); const cd = await mk('CatD'); assert.ok(cd.id > cc.id);
  } finally { s.close(); }
});

test('item 7: PATCH de lançamento recusa categoria inexistente, arquivada ou de tipo errado (400) e aceita a válida', async () => {
  const app = await newApp(); const s = await serve(app); const visa = cardId(app, 'Ourocard Visa');
  try {
    const t = (await s.req('POST', '/api/transactions', { descr: 'teste', amount: 12.5, date: '2026-12-02', card_id: visa })).json;
    const p = (b) => s.req('PATCH', `/api/transactions/${t.id}`, b);
    assert.equal((await p({ category: 'NaoExiste' })).status, 400);
    assert.equal((await p({ category: 42 })).status, 400);
    assert.equal((await p({ category: ['Compras'] })).status, 400);
    assert.equal((await p({ category: '' })).status, 400);
    const arq = (await s.req('POST', '/api/categories', { name: 'Arquivada' })).json.category; await s.req('PUT', `/api/categories/${arq.id}`, { archived: true });
    assert.equal((await p({ category: 'Arquivada' })).status, 400);
    assert.equal(app.db.prepare('SELECT cat_manual FROM tx WHERE id=?').get(t.id).cat_manual, 0, 'nada gravado quando recusa');
    assert.equal((await p({ category: 'Compras' })).status, 200);
    assert.equal(app.db.prepare('SELECT category,cat_manual FROM tx WHERE id=?').get(t.id).category, 'Compras');
    assert.equal((await p({ ignored: true })).status, 200); // PATCH sem categoria continua valendo
  } finally { s.close(); }
});
