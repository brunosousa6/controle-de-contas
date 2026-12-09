'use strict';
// Mesma fatura do cartão em CSV e OFX (formatos com uid diferentes) não dobra; pagamento visto na fatura vai para a fatura cujo restante bate. Tudo sintético.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mk, OFX, CSV } = require('./helpers');
const { one, all } = require('./recon-helpers');
const Q = require('../queries');

const nu = (db) => one(db, "SELECT id FROM cards WHERE name='Nubank'").id;
const ofx = (rows, bal = '0.00') => OFX('99887766', '20270102', rows.map(([d, a, m]) => [d, Number(a).toFixed(2), m])).replace('<BALAMT>-1.00', `<BALAMT>${bal}`);
const COMPRAS = [['2026-12-02', 'Loja Teste - Parcela 3/10', '10.90'], ['2026-12-11', 'Mercado Exemplo', '558.80'], ['2026-12-12', 'Padaria Igual', '7.00'], ['2026-12-12', 'Padaria Igual', '7.00']];
const OFX_ROWS = [['20261202', -10.9, 'Loja Teste - Parcela 3/10'], ['20261211', -558.8, 'Mercado Exemplo'], ['20261212', -7, 'Padaria Igual'], ['20261212', -7, 'Padaria Igual'], ['20261208', 583.72, 'Pagamento recebido']];
const jan = (t) => Q.summary(t.db, '2027-01').byCard.find((c) => c.id === nu(t.db));
const live = (t) => one(t.db, "SELECT COUNT(*) n FROM tx WHERE card_id=? AND kind='despesa' AND ignored=0 AND projected=0", nu(t.db)).n;

for (const order of ['csv,ofx', 'ofx,csv']) {
  test(`mesma fatura em CSV e OFX (${order}): conta uma vez; compras iguais do mesmo arquivo continuam duas; pagamento com 2 centavos de diferença quita a fatura`, () => {
    const t = mk();
    for (const k of order.split(',')) { if (k === 'csv') t.write('Nubank_2027-01-09.csv', CSV(COMPRAS)); else t.write('Nubank_2027-01-09.ofx', ofx(OFX_ROWS)); t.sync(); }
    assert.equal(live(t), 4, 'as 4 compras (2 iguais legítimas) uma vez só');
    const c = jan(t); assert.equal(c.total, 583.7);
    assert.equal(c.payment.applied, 583.72); assert.equal(c.payment.residual, 0); assert.equal(c.payment.status, 'quitada');
    const d = all(t.db, "SELECT note FROM tx WHERE ignored=1"); assert.ok(d.every((x) => /^duplicata/.test(x.note)), 'cópias ficam ignoradas com nota, nada apagado');
    t.sync(); assert.equal(live(t), 4, 'sincronizar de novo não muda'); assert.equal(one(t.db, "SELECT COUNT(*) n FROM invoice_payments WHERE status='aplicado'").n, 1, 'um pagamento só');
  });
}

test('duplicata desfeita pelo usuário não é marcada de novo', () => {
  const t = mk(); t.write('Nubank_2027-01-09.csv', CSV(COMPRAS)); t.sync(); t.write('Nubank_2027-01-09.ofx', ofx(OFX_ROWS)); t.sync();
  const r = one(t.db, 'SELECT id FROM tx WHERE ignored=1 LIMIT 1'); t.db.prepare('UPDATE tx SET ignored=0 WHERE id=?').run(r.id);
  t.write('Nubank_2027-01-09-b.ofx', ofx(OFX_ROWS)); t.sync();
  assert.equal(one(t.db, 'SELECT ignored FROM tx WHERE id=?', r.id).ignored, 0);
});

test('pagamento na fatura que bate com o restante da fatura ANTERIOR vai para ela; valor sem fatura compatível continua sugestão', () => {
  const t = mk(); const id = nu(t.db);
  t.db.prepare(`INSERT INTO tx(uid,source,card_id,date,charge_date,month,due_date,due_real,descr,base,amount,kind,category,modality,projected,manual,file)
    VALUES('sint#dez','Nubank',?,'2026-11-20','2026-12-10','2026-12','2026-12-10',1,'Loja Dez','Loja Dez',120.61,'despesa','Outros','Crédito à vista',0,0,'x.csv')`).run(id);
  t.write('Nubank_2027-01-09.ofx', ofx([['20261211', -558.8, 'Mercado Exemplo'], ['20261204', 120.62, 'Pagamento recebido'], ['20261205', 50, 'Pagamento recebido']])); t.sync();
  const p = all(t.db, 'SELECT invoice_month,amount_cents,status FROM invoice_payments ORDER BY amount_cents');
  assert.deepEqual(p, [{ invoice_month: '2026-12', amount_cents: 5000, status: 'sugerido' }, { invoice_month: '2026-12', amount_cents: 12062, status: 'aplicado' }]);
  assert.equal(Q.summary(t.db, '2026-12').byCard.find((c) => c.id === id).payment.residual, 0);
  assert.equal(jan(t).payment.residual, 558.8);
});
