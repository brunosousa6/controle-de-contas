'use strict';
// G4/G5: API de pagamentos de fatura e diagnóstico da composição do saldo oficial. Demonstração do pacote: fatura 1000, adiantamento 300 antes do vencimento,
// restante 700, importação repetida sem duplicar, gasto original preservado. Tudo sintético.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, serve } = require('./revisao-helpers');
const { bank, scene } = require('./recon-helpers');
const InvGap = require('../invoicegap');
const IP = require('../invoicepay');

async function boot() {
  const app = await newApp(); const s = scene({ db: app.db }, { loan: false, invoice: 1000 });
  app.drop('ext.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [['20261201', -7, 'Pix - Enviado', '01/12 PADARIA']] })); app.sync();
  const c = await serve(app); return { app, s, ...c };
}
const cardOf = async (b) => (await b.req('GET', '/api/summary?month=2026-12')).json.byCard.find((c) => c.id === b.s.card);

test('sem sessão: 401 nas rotas de pagamento de fatura', async () => {
  const b = await boot();
  try {
    for (const [m, p] of [['GET', '/api/invoice-payments'], ['POST', '/api/invoice-payments'], ['POST', '/api/invoice-payments/1/reverse'], ['POST', '/api/invoice-payments/1/allocate']]) {
      const r = await fetch(`http://127.0.0.1:${b.port}${p}`, { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'GET' ? undefined : '{}' }); assert.equal(r.status, 401, `${m} ${p}`);
    }
  } finally { b.close(); }
});

test('demonstração G5: fatura 1000, adiantamento 300 -> restante 700 no resumo e no fluxo; repetir a importação não duplica; desfazer volta a 1000 com histórico', async () => {
  const b = await boot();
  try {
    assert.equal((await b.req('POST', '/api/invoice-payments', { card_id: b.s.card, month: '2026-12', amount: -5, date: '2026-12-02' })).status, 400);
    assert.equal((await b.req('POST', '/api/invoice-payments', { card_id: 999, month: '2026-12', amount: 300, date: '2026-12-02' })).status, 404);
    const r = await b.req('POST', '/api/invoice-payments', { card_id: b.s.card, month: '2026-12', amount: 300, date: '2026-12-05', note: 'adiantamento' });
    assert.equal(r.status, 200); assert.equal(r.json.payment.amount, 300); assert.equal(r.json.payment.status, 'aplicado');
    const fev = r.json.cashflow.events.find((e) => e.key === b.s.fatura); assert.equal(fev.amount, -700); assert.equal(fev.effDate, '2026-12-09');
    const pev = r.json.cashflow.events.find((e) => e.kind === 'pagamento-fatura'); assert.equal(pev.amount, -300); assert.equal(pev.effDate, '2026-12-05'); assert.equal(pev.included, true);
    let c = await cardOf(b); assert.equal(c.total, 1000); assert.equal(c.payment.status, 'parcial'); assert.equal(c.payment.applied, 300); assert.equal(c.payment.residual, 700);
    b.app.drop('ext-copia.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [['20261201', -7, 'Pix - Enviado', '01/12 PADARIA']] })); b.app.sync();
    const l = await b.req('GET', `/api/invoice-payments?card_id=${b.s.card}&month=2026-12`); assert.equal(l.status, 200); assert.equal(l.json.items.length, 1);
    assert.equal((await b.req('GET', '/api/invoice-payments?month=12-2026')).status, 400);
    const id = l.json.items[0].id;
    assert.equal((await b.req('POST', `/api/invoice-payments/${id}/reverse`, { reason: 'lançado errado' })).status, 200);
    c = await cardOf(b); assert.equal(c.payment.residual, 1000); assert.equal(c.payment.items[0].status, 'revertido'); assert.equal(c.total, 1000);
    assert.equal((await b.req('POST', `/api/invoice-payments/${id}/allocate`, { card_id: b.s.card, month: '2026-12' })).status, 409, 'revertido não volta por alocação');
    assert.equal((await b.req('POST', '/api/invoice-payments/9999/reverse', {})).status, 404);
  } finally { b.close(); }
});

test('G4: diagnóstico compara o saldo oficial com compras − pagamentos já embutidos (T13/T19); não cria ajuste', () => {
  return (async () => {
    const app = await newApp(); const s = scene({ db: app.db }, { loan: false, invoice: 1000 }); const db = app.db;
    db.prepare("INSERT INTO imports(file,source,rows,added,balance,balance_date,at,card_id,month,due_date,open) VALUES('fat.ofx','Cartão Aurora',1,1,-700,'20261205',datetime('now'),?,'2026-12','2026-12-09',0)").run(s.card);
    let d = InvGap.diagnose(db, { cardId: s.card }); assert.equal(d.length, 1); assert.equal(d[0].category, 'nao_explicada'); assert.equal(d[0].unexplained, -300);
    IP.record(db, { cardId: s.card, month: '2026-12', amount: 300, date: '2026-12-02', sourceType: 'manual', sourceRef: 'manual:g4' });
    d = InvGap.diagnose(db, { cardId: s.card }); assert.equal(d[0].category, 'explicada'); assert.equal(d[0].paidBefore, 300); assert.equal(d[0].expected, 700);
    assert.equal(InvGap.compute(db).length, 0, 'sem falso aviso de fatura incompleta');
    db.prepare("UPDATE imports SET balance=-1000 WHERE file='fat.ofx'").run(); IP.reverse(db, 1);
    assert.equal(InvGap.diagnose(db, { cardId: s.card })[0].category, 'confere');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM tx WHERE descr LIKE '%ajuste%'").get().n, 0);
  })();
});
