'use strict';
// T11/mesclar: item divergente de pagamento de fatura só vira UM pagamento lógico por ação explícita (POST /api/invoice-payments/:id/merge, confirm:true).
// "Confirmar com ciência" (allocate + acknowledge) continua existindo, mas sinaliza o candidato a mesclagem. Tudo SINTÉTICO.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, serve } = require('./revisao-helpers');
const { bank, scene } = require('./recon-helpers');
const IP = require('../invoicepay');

// Pagamento A (extrato, aplicado, 300,00) e item B (fatura OFX, 300,40, divergente de A em valor): o cenário do T11-5a.
async function boot() {
  const app = await newApp(); const s = scene({ db: app.db }, { loan: false, invoice: 1000 });
  app.drop('ext.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [['20261201', -7, 'Pix - Enviado', '01/12 PADARIA']] })); app.sync(); // âncora de saldo: sem ela o fluxo não tem eventos
  const A = IP.record(app.db, { cardId: s.card, month: '2026-12', amountCents: 30000, date: '2026-12-02', sourceType: 'extrato', sourceRef: 'ext#1', status: 'aplicado' }).payment;
  const B = IP.record(app.db, { cardId: s.card, month: '2026-12', amountCents: 30040, date: '2026-12-02', sourceType: 'fatura_ofx', sourceRef: 'cart#1', status: 'sugerido', note: 'diverge' }).payment;
  app.db.prepare('UPDATE invoice_payments SET review_reason=? WHERE id=?').run(`divergente:valor:#${A.id}`, B.id);
  const c = await serve(app); return { app, s, A, B, ...c };
}
const card = async (b) => (await b.req('GET', '/api/summary?month=2026-12')).json.byCard.find((c) => c.id === b.s.card);
const refs = (b, id) => b.app.db.prepare('SELECT source_type,source_ref,unlinked_at FROM invoice_payment_refs WHERE payment_id=? ORDER BY id').all(id).map((r) => ({ ...r }));
const merge = (b, id, body) => b.req('POST', `/api/invoice-payments/${id}/merge`, body);

test('divergente: a listagem sinaliza o candidato a mesclagem; confirmar com ciência exige acknowledge e devolve merge_candidate (não duplica em silêncio)', async () => {
  const b = await boot();
  try {
    const l = (await b.req('GET', `/api/invoice-payments?card_id=${b.s.card}&month=2026-12`)).json.items; const itB = l.find((x) => x.id === b.B.id);
    assert.deepEqual(itB.mergeCandidate, { into: b.A.id, kind: 'valor', sameCard: true }); assert.equal(l.find((x) => x.id === b.A.id).mergeCandidate, null);
    const body = { card_id: b.s.card, month: '2026-12' };
    assert.equal((await b.req('POST', `/api/invoice-payments/${b.B.id}/allocate`, body)).status, 409, 'sem ciência explícita não confirma');
    assert.equal((await card(b)).payment.applied, 300);
    const r = await b.req('POST', `/api/invoice-payments/${b.B.id}/allocate`, { ...body, acknowledge: true }); assert.equal(r.status, 200, r.text);
    assert.equal(r.json.merge_candidate.into, b.A.id); assert.match(r.json.warning, /Mesclar/); assert.equal(r.json.merge_candidate.sameCard, true);
    assert.equal((await card(b)).payment.applied, 600.4, 'confirmado como separado: conta 2x, mas com aviso explícito e o caminho da mesclagem');
  } finally { b.close(); }
});

test('mesclar: exige confirm:true e destino válido; recusa cartão diferente, destino desfeito e a si mesmo', async () => {
  const b = await boot();
  try {
    assert.equal((await merge(b, b.B.id, { into: b.A.id })).status, 400); assert.equal((await merge(b, b.B.id, { into: b.A.id, confirm: 'true' })).status, 400);
    assert.equal((await merge(b, b.B.id, { confirm: true })).status, 400); assert.equal((await merge(b, b.B.id, { into: 'x', confirm: true })).status, 400);
    assert.equal((await merge(b, b.B.id, { into: 99999, confirm: true })).status, 404); assert.equal((await merge(b, 99999, { into: b.A.id, confirm: true })).status, 404);
    assert.equal((await merge(b, b.B.id, { into: b.B.id, confirm: true })).status, 400);
    const other = Number(b.app.db.prepare("INSERT INTO cards(name,issuer,due_day,closing_day) VALUES('Cartão Boreal','Boreal',9,2)").run().lastInsertRowid);
    const C = IP.record(b.app.db, { cardId: other, month: '2026-12', amountCents: 30000, date: '2026-12-02', sourceType: 'extrato', sourceRef: 'ext#2', status: 'aplicado' }).payment;
    const r = await merge(b, b.B.id, { into: C.id, confirm: true }); assert.equal(r.status, 409); assert.match(r.json.error, /mesmo cartão/);
    IP.reverse(b.app.db, b.A.id, 'teste'); assert.equal((await merge(b, b.B.id, { into: b.A.id, confirm: true })).status, 409, 'destino desfeito');
    assert.equal(b.app.db.prepare("SELECT status FROM invoice_payments WHERE id=?").get(b.B.id).status, 'sugerido', 'recusas não alteram nada'); assert.equal(refs(b, b.B.id).length, 1);
  } finally { b.close(); }
});

test('mesclar: UM pagamento lógico (refs movidas, histórico mantido), item desfeito sem contar, valor do destino prevalece, idempotente, não reativa nem recria', async () => {
  const b = await boot();
  try {
    const before = await card(b); assert.equal(before.payment.applied, 300);
    const r = await merge(b, b.B.id, { into: b.A.id, confirm: true }); assert.equal(r.status, 200, r.text);
    assert.equal(r.json.merged, true); assert.equal(r.json.moved, 1); assert.equal(r.json.payment.id, b.A.id); assert.equal(r.json.payment.amountCents, 30000);
    assert.deepEqual(r.json.payment.refs.map((x) => x.source_type), ['extrato', 'fatura_ofx']); assert.ok(r.json.payment.refs.every((x) => x.valid), 'as duas fontes seguem válidas no pagamento único');
    assert.ok(r.json.payment.evidence.some((e) => /mesclado a partir do pagamento #/.test(e)), 'histórico de origem registrado');
    assert.equal(r.json.mergedItem.status, 'revertido'); assert.match(r.json.mergedItem.reverseReason, new RegExp(`^mesma operação do pagamento #${b.A.id}`)); assert.equal(r.json.mergedItem.reviewReason, null); assert.equal(r.json.mergedItem.refs.length, 0);
    assert.equal(b.app.db.prepare('SELECT COUNT(*) n FROM invoice_payments').get().n, 2, 'o registro do item é mantido (não apagado)');
    const after = await card(b); assert.equal(after.payment.applied, 300); assert.equal(after.payment.residual, before.payment.residual, 'fatura e fluxo não mudam: contava uma vez só');
    assert.equal(r.json.cashflow.events.filter((e) => e.kind === 'pagamento-fatura').length, 1);
    const again = await merge(b, b.B.id, { into: b.A.id, confirm: true }); assert.equal(again.status, 200); assert.equal(again.json.merged, false); assert.equal(again.json.already, true); assert.deepEqual(refs(b, b.A.id).map((x) => x.source_ref), ['ext#1', 'cart#1']);
    assert.equal((await b.req('POST', `/api/invoice-payments/${b.B.id}/reactivate`, { confirm: true })).status, 409, 'item mesclado não reativa');
    assert.equal(IP.record(b.app.db, { cardId: b.s.card, month: '2026-12', amountCents: 30040, date: '2026-12-02', sourceType: 'fatura_ofx', sourceRef: 'cart#1', status: 'sugerido' }).payment.id, b.A.id, 'reimportar a mesma fonte cai no pagamento único');
    assert.equal(b.app.db.prepare('SELECT COUNT(*) n FROM invoice_payments').get().n, 2);
    const other = await merge(b, b.B.id, { into: b.A.id + 100, confirm: true }); assert.equal(other.status, 404);
  } finally { b.close(); }
});
