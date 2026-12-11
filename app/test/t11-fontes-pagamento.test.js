'use strict';
// T11 (decisão do dono): um pagamento de fatura visto em várias fontes (extrato + fatura PDF/OFX/CSV, ligadas por invoice_payment_refs) é UM pagamento lógico, registrado uma vez.
//  1. Desvincular UMA fonte tira só aquela confirmação (referência guardada com unlinked_at); o pagamento segue aplicado enquanto houver outra fonte válida.
//  2. Desvincular a ÚLTIMA leva o pagamento à revisão (sugerido + review_reason 'sem_fonte'): não conta, mas nada é revertido nem apagado em silêncio.
//  3. "Desfazer pagamento" é explícito: prévia sem escrita (fatura antes/depois, fluxo, fontes) + confirmação. Lápide: reimportar qualquer fonte nunca reativa; só "reativar".
//  4. Fontes divergentes (valor, data além da tolerância, cartão diferente) viram item de revisão, nunca fundem nem aplicam em silêncio.
//  5. Idempotente: sincronizar/importar de novo não cria pagamento nem referência duplicados.
// Tudo SINTÉTICO (Cartão Aurora / Ourocard Visa de teste, valores inventados). Resumo, cartões (API) e fluxo concordam ao centavo após cada passo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mk, OFX } = require('./helpers');
const { bank, one, all, scene } = require('./recon-helpers');
const { newApp, serve } = require('./revisao-helpers');
const Cash = require('../cashflow');
const Recon = require('../recon');
const Q = require('../queries');
const IP = require('../invoicepay');

const TODAY = '2026-12-03';
const pix = (d, v, memo = 'AURORA') => [d, -v, 'Pix - Enviado', `${d.slice(6)}/${d.slice(4, 6)} ${memo}`];
const VISA = '5522000000001111';
const cartaoOfx = (rows, bal) => OFX(VISA, '20261228', rows.map(([d, a, m]) => [d, Number(a).toFixed(2), m])).replace('<BALAMT>-1.00', `<BALAMT>${bal}`);
const cnt = (t, w) => one(t.db, `SELECT COUNT(*) n FROM invoice_payments WHERE ${w}`).n;
const nrefs = (t, w = '1=1') => one(t.db, `SELECT COUNT(*) n FROM invoice_payment_refs WHERE ${w}`).n;
const cardOf = (t, cid, month = '2026-12') => Q.summary(t.db, month).byCard.find((c) => c.id === cid);
const flow = (t) => Cash.compute(t.db, { today: TODAY, withPattern: false });

// Resumo, fluxo (evento da fatura + evento do pagamento) e collect concordam nos mesmos centavos.
function agree(t, cid, { gross, applied, remaining, payEvents }) {
  const key = `fatura:${cid}:2026-12`; const c = cardOf(t, cid);
  assert.equal(c.total, gross, 'bruto no resumo'); assert.equal(c.payment.applied, applied, 'aplicado no resumo'); assert.equal(c.payment.residual, remaining, 'restante no resumo');
  const f = flow(t); assert.equal(f.events.find((e) => e.key === key).amount, 0 - remaining, 'fluxo = restante');
  assert.equal(Cash.collect(t.db, { today: TODAY, flow: [] }).events.find((x) => x.key === key).meta.payment.remaining, remaining, 'collect = restante');
  if (payEvents !== undefined) assert.equal(f.events.filter((e) => e.kind === 'pagamento-fatura').length, payEvents, 'eventos de pagamento no fluxo');
}
const snap = (t) => JSON.stringify(['invoice_payments', 'invoice_payment_refs', 'recon_items', 'auto_marks', 'cash_marks'].map((n) => all(t.db, `SELECT * FROM ${n} ORDER BY 1`)));

// Pagamento de 300 visto no extrato (Conta A) e na fatura OFX do Ourocard Visa; fatura de dezembro = 1000. Importação real dos dois arquivos (sintéticos).
function dual() {
  const t = mk();
  const acc = Number(t.db.prepare("INSERT INTO accounts(name,active) VALUES('Conta A',1)").run().lastInsertRowid);
  const cid = one(t.db, "SELECT id FROM cards WHERE name='Ourocard Visa'").id;
  t.db.prepare(`INSERT INTO tx(uid,source,card_id,date,charge_date,month,due_date,due_real,descr,base,amount,kind,category,modality,projected,manual)
    VALUES('sint#ouro','Ourocard Visa',?,'2026-11-20','2026-12-09','2026-12','2026-12-09',1,'Loja Teste','Loja Teste',1000,'despesa','Outros','Crédito à vista',0,0)`).run(cid);
  const BANK = () => bank({ bal: '5000.00', dtasof: '20261203', rows: [pix('20261202', 300, 'OUROCARD')] });
  const CARD = () => cartaoOfx([['20261202', 300, 'PAGAMENTO RECEBIDO']], '-700.00');
  t.write('ext.ofx', BANK()); t.sync(); t.write('OUROCARD_VISA-Jan_27.ofx', CARD()); t.sync();
  const it = all(t.db, "SELECT * FROM recon_items WHERE kind='parcial'")[0]; assert.ok(it, 'parcial do extrato'); assert.equal(Recon.confirm(t.db, it.id, TODAY).ok, true); t.sync();
  return { t, cid, acc, it, BANK, CARD };
}
const refRow = (t, type) => one(t.db, 'SELECT * FROM invoice_payment_refs WHERE source_type=?', type);

test('T11-1: desvincular UMA fonte mantém o pagamento aplicado; restante inalterado; a referência fica gravada como desvinculada', () => {
  const { t, cid } = dual();
  assert.equal(cnt(t, '1=1'), 1); assert.equal(nrefs(t), 2);
  agree(t, cid, { gross: 1000, applied: 300, remaining: 700, payEvents: 1 });
  const pid = one(t.db, 'SELECT id FROM invoice_payments').id; const ext = refRow(t, 'extrato');
  const r = IP.unlinkRef(t.db, pid, ext.id, 'conferi: não foi este lançamento'); assert.equal(r.ok, true); assert.equal(r.unlinked, true); assert.equal(r.review, false);
  assert.equal(one(t.db, 'SELECT status FROM invoice_payments').status, 'aplicado'); assert.equal(nrefs(t), 2, 'nada apagado');
  assert.ok(one(t.db, 'SELECT unlinked_at u FROM invoice_payment_refs WHERE id=?', ext.id).u); assert.equal(refRow(t, 'fatura_ofx').unlinked_at, null);
  assert.equal(one(t.db, "SELECT state FROM recon_items WHERE kind='parcial'").state, 'desfeito', 'a central não mostra a baixa do extrato como viva');
  agree(t, cid, { gross: 1000, applied: 300, remaining: 700, payEvents: 1 });
  const again = IP.unlinkRef(t.db, pid, ext.id); assert.equal(again.unlinked, false, 'idempotente');
});

test('T11-2: desvincular a ÚLTIMA fonte leva o pagamento à revisão (sugerido, sem_fonte), NÃO reverte; sincronizar 3x não o reaplica nem duplica', () => {
  const { t, cid, BANK, CARD } = dual(); const pid = one(t.db, 'SELECT id FROM invoice_payments').id;
  assert.equal(IP.unlinkRef(t.db, pid, refRow(t, 'extrato').id).review, false);
  const last = IP.unlinkRef(t.db, pid, refRow(t, 'fatura_ofx').id); assert.equal(last.ok, true); assert.equal(last.review, true);
  const p = one(t.db, 'SELECT * FROM invoice_payments'); assert.equal(p.status, 'sugerido'); assert.equal(p.review_reason, 'sem_fonte'); assert.equal(p.reversed_at, null, 'não foi revertido'); assert.equal(p.reverse_reason, null);
  assert.equal(IP.getPayment(t.db, pid).refs.every((r) => !r.valid), true); assert.equal(nrefs(t), 2);
  agree(t, cid, { gross: 1000, applied: 0, remaining: 1000, payEvents: 0 });
  for (let i = 0; i < 3; i++) { IP.syncCardPayments(t.db, { today: TODAY }); t.sync(); }
  t.write('ext-copia.ofx', BANK()); t.write('OUROCARD_VISA-Jan_27-copia.ofx', CARD()); t.sync(); t.sync();
  assert.equal(cnt(t, "status='sugerido'"), 1); assert.equal(cnt(t, "status='aplicado'"), 0); assert.equal(cnt(t, '1=1'), 1); assert.equal(nrefs(t), 2, 'nenhuma fonte religada');
  assert.equal(one(t.db, 'SELECT review_reason r FROM invoice_payments').r, 'sem_fonte');
  agree(t, cid, { gross: 1000, applied: 0, remaining: 1000, payEvents: 0 });
  assert.equal(IP.unlinkRef(t.db, pid, 99999).status, 404, 'fonte de outro pagamento/inexistente');
});

test('T11-3: desfazer pagamento = prévia (não escreve) + confirmação; restante volta; a prévia bate com o resultado ao centavo', () => {
  const { t, cid } = dual(); const pid = one(t.db, 'SELECT id FROM invoice_payments').id; const acc = one(t.db, 'SELECT account_id a FROM invoice_payments').a;
  const before = snap(t);
  const pv = IP.previewUndo(t.db, pid); assert.equal(snap(t), before, 'a prévia não altera nada no banco');
  assert.equal(pv.ok, true); assert.equal(pv.impact, true);
  assert.deepEqual(pv.invoice.before, { grossCents: 100000, appliedCents: 30000, remainingCents: 70000, excessCents: 0, status: 'parcial' });
  assert.deepEqual(pv.invoice.after, { grossCents: 100000, appliedCents: 0, remainingCents: 100000, excessCents: 0, status: 'em_aberto' });
  assert.deepEqual(pv.cashflow.removedEvent, { key: `pagamento-fatura:${pid}`, date: '2026-12-02', accountId: acc, amountCents: -30000 });
  assert.deepEqual(pv.cashflow.invoiceEvent, { key: `fatura:${cid}:2026-12`, date: '2026-12-09', beforeCents: -70000, afterCents: -100000 });
  assert.equal(pv.refs.length, 2); assert.ok(pv.tombstone);
  agree(t, cid, { gross: 1000, applied: 300, remaining: 700, payEvents: 1 }); // nada mudou depois da prévia
  const r = IP.undoPayment(t.db, pid, 'lançado errado'); assert.equal(r.ok, true);
  const p = one(t.db, 'SELECT * FROM invoice_payments'); assert.equal(p.status, 'revertido'); assert.equal(p.reverse_reason, 'lançado errado'); assert.ok(p.reversed_at);
  assert.equal(nrefs(t), 2); assert.equal(nrefs(t, 'unlinked_at IS NOT NULL'), 0, 'o histórico das fontes fica intacto (válidas)');
  agree(t, cid, { gross: 1000, applied: pv.invoice.after.appliedCents / 100, remaining: pv.invoice.after.remainingCents / 100, payEvents: 0 });
  assert.equal(IP.previewUndo(t.db, pid).impact, false, 'já desfeito');
  assert.equal(IP.undoPayment(t.db, pid).ok, true, 'idempotente');
});

test('T11-4: lápide: depois de desfazer, reimportar o extrato E a fatura (mesmos arquivos ou cópias, várias vezes) NUNCA reativa; só "reativar" explícito', () => {
  const { t, cid, BANK, CARD } = dual(); const pid = one(t.db, 'SELECT id FROM invoice_payments').id;
  IP.undoPayment(t.db, pid, 'desfeito');
  for (let i = 0; i < 3; i++) { t.sync(); IP.syncCardPayments(t.db, { today: TODAY }); }
  t.write('ext-copia.ofx', BANK()); t.sync(); assert.equal(cnt(t, "status='aplicado'"), 0, 'reimportar o extrato não reativa');
  t.write('OUROCARD_VISA-Jan_27-copia.ofx', CARD()); t.sync(); t.sync(); assert.equal(cnt(t, "status='aplicado'"), 0, 'reimportar a fatura não reativa');
  assert.equal(cnt(t, '1=1'), 1, 'nem cria outro pagamento'); assert.equal(nrefs(t), 2);
  agree(t, cid, { gross: 1000, applied: 0, remaining: 1000, payEvents: 0 });
  const ext = refRow(t, 'extrato'); assert.equal(IP.record(t.db, { cardId: cid, month: '2026-12', amount: 300, date: '2026-12-02', sourceType: 'extrato', sourceRef: ext.source_ref }).payment.status, 'revertido', 'record comum não reativa');
  assert.equal(cnt(t, "status='aplicado'"), 0);
  // única saída: ação explícita
  const re = IP.reactivate(t.db, pid); assert.equal(re.ok, true); assert.equal(re.payment.status, 'aplicado');
  agree(t, cid, { gross: 1000, applied: 300, remaining: 700, payEvents: 1 });
  assert.equal(IP.reactivate(t.db, pid).status, 409, 'só reativa o que está desfeito'); assert.equal(cnt(t, '1=1'), 1);
});

// ---- divergências: cenários com a linha de cartão inserida como tx (kind 'pagamento'), sem depender do parser
function divScene(invoice = 600) {
  const t = mk(); const s = scene(t, { loan: false, invoice });
  t.db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,'2026-12-01',5000,'manual')").run(s.acc);
  const pay = IP.record(t.db, { cardId: s.card, month: '2026-12', amount: 300, date: '2026-12-02', sourceType: 'extrato', sourceRef: 'ext#div1', accountId: s.acc }); assert.equal(pay.ok, true);
  const cardLine = (uid, amount, date, cardId = s.card) => t.db.prepare(`INSERT INTO tx(uid,source,card_id,date,charge_date,month,due_date,due_real,descr,base,amount,kind,category,modality,projected,manual,file)
    VALUES(?,?,?,?,?,'2026-12','2026-12-09',1,'PAGAMENTO RECEBIDO','PAGAMENTO RECEBIDO',?,'pagamento','Outros','Crédito à vista',0,0,'fatura-sint.ofx')`).run(uid, 'Cartão Aurora', cardId, date, date, amount);
  return { t, s, cardLine, payId: pay.payment.id };
}
const cardAgree = (t, s, applied) => agree(t, s.card, { gross: 600, applied, remaining: 600 - applied });

test('T11-5a: fonte do cartão com VALOR divergente (dentro da tolerância de valor) vira revisão: não funde nem aplica por valor (sem contar 2x)', () => {
  const { t, s, cardLine, payId } = divScene(); cardLine('sint#pagV', 300.4, '2026-12-02');
  for (let i = 0; i < 3; i++) IP.syncCardPayments(t.db, { today: TODAY });
  assert.equal(cnt(t, '1=1'), 2); assert.equal(cnt(t, "status='aplicado'"), 1, 'só o do extrato conta');
  const d = one(t.db, "SELECT * FROM invoice_payments WHERE id<>?", payId); assert.equal(d.status, 'sugerido'); assert.match(d.review_reason, new RegExp(`^divergente:valor:#${payId}$`)); assert.equal(d.amount_cents, 30040);
  assert.equal(one(t.db, 'SELECT status FROM invoice_payments WHERE id=?', payId).status, 'aplicado'); assert.equal(nrefs(t), 2); assert.equal(nrefs(t, "source_type='extrato'"), 1);
  cardAgree(t, s, 300);
  assert.equal(IP.allocate(t.db, d.id, { cardId: s.card, month: '2026-12' }).status, 409, 'confirmar um item divergente exige ciência explícita');
});

test('T11-5b: fonte do cartão com DATA além da tolerância (8 dias) vira revisão; idêntica a 2 dias é a MESMA operação (2ª referência)', () => {
  const { t, s, cardLine, payId } = divScene(); cardLine('sint#pagD', 300, '2026-12-10');
  for (let i = 0; i < 3; i++) IP.syncCardPayments(t.db, { today: '2026-12-11' });
  assert.equal(cnt(t, '1=1'), 2); assert.equal(cnt(t, "status='aplicado'"), 1);
  assert.match(one(t.db, 'SELECT review_reason r FROM invoice_payments WHERE id<>?', payId).r, /^divergente:data:/); cardAgree(t, s, 300);
  const ok = divScene(); ok.cardLine('sint#pagOk', 300, '2026-12-04'); for (let i = 0; i < 3; i++) IP.syncCardPayments(ok.t.db, { today: TODAY });
  assert.equal(cnt(ok.t, '1=1'), 1, 'gêmea exata (mesmo valor, 2 dias): um pagamento só'); assert.equal(nrefs(ok.t), 2); assert.equal(cnt(ok.t, 'review_reason IS NOT NULL'), 0);
  agree(ok.t, ok.s.card, { gross: 600, applied: 300, remaining: 300 });
});

test('T11-5c: fonte de OUTRO cartão com mesmo valor e data é divergência de identidade: revisão, nunca fundida', () => {
  const { t, s, cardLine, payId } = divScene(); const other = Number(t.db.prepare("INSERT INTO cards(name,issuer,due_day,closing_day) VALUES('Cartão Boreal','Boreal',9,2)").run().lastInsertRowid);
  cardLine('sint#pagC', 300, '2026-12-02', other);
  for (let i = 0; i < 3; i++) IP.syncCardPayments(t.db, { today: TODAY });
  assert.equal(cnt(t, '1=1'), 2); assert.equal(cnt(t, "status='aplicado'"), 1); assert.match(one(t.db, 'SELECT review_reason r FROM invoice_payments WHERE id<>?', payId).r, /^divergente:cartão:/);
  cardAgree(t, s, 300);
});

test('T11-6: idempotência: 3 sincronizações e reimportação das mesmas fontes não criam pagamento nem referência', () => {
  const { t, cid, BANK, CARD } = dual(); const c0 = [cnt(t, '1=1'), nrefs(t)];
  for (let i = 0; i < 3; i++) { t.sync(); IP.syncCardPayments(t.db, { today: TODAY }); }
  t.write('ext-copia.ofx', BANK()); t.write('OUROCARD_VISA-Jan_27-copia.ofx', CARD()); t.sync(); t.sync();
  assert.deepEqual([cnt(t, '1=1'), nrefs(t)], c0); assert.deepEqual(c0, [1, 2]); assert.equal(cnt(t, "status='aplicado'"), 1);
  agree(t, cid, { gross: 1000, applied: 300, remaining: 700, payEvents: 1 });
});

// ---- API autenticada
async function boot() {
  const app = await newApp(); const s = scene({ db: app.db }, { loan: false, invoice: 1000 });
  app.db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,'2026-12-01',5000,'manual')").run(s.acc);
  const a = IP.record(app.db, { cardId: s.card, month: '2026-12', amount: 300, date: '2026-12-02', sourceType: 'extrato', sourceRef: 'ext#api1', accountId: s.acc }); assert.equal(a.ok, true);
  assert.equal(IP.addRef(app.db, a.payment.id, 'fatura_ofx', 'card#api1').ok, true);
  return { app, s, id: a.payment.id, ...(await serve(app)) };
}
const cardApi = async (b) => (await b.req('GET', '/api/summary?month=2026-12')).json.byCard.find((c) => c.id === b.s.card);

test('T11-api: rotas exigem sessão (401)', async () => {
  const b = await boot();
  try {
    for (const [m, p] of [['GET', '/api/invoice-payments/1/undo-preview'], ['POST', '/api/invoice-payments/1/undo'], ['POST', '/api/invoice-payments/1/reactivate'], ['POST', '/api/invoice-payments/1/refs/1/unlink'], ['POST', '/api/invoice-payments/1/allocate']]) {
      const r = await fetch(`http://127.0.0.1:${b.port}${p}`, { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'GET' ? undefined : '{}' }); assert.equal(r.status, 401, `${m} ${p}`);
    }
  } finally { b.close(); }
});

test('T11-api: fluxo completo (desvincular, prévia, desfazer com confirmação, reativar); resumo e fluxo concordam em cada passo', async () => {
  const b = await boot();
  try {
    const refs = (await b.req('GET', `/api/invoice-payments?card_id=${b.s.card}&month=2026-12`)).json.items[0].refs; assert.equal(refs.length, 2); assert.ok(refs.every((r) => r.valid && r.id));
    const fev = (r) => r.json.cashflow.events.find((e) => e.key === b.s.fatura).amount;
    // 1. desvincular uma: segue aplicado
    let r = await b.req('POST', `/api/invoice-payments/${b.id}/refs/${refs[0].id}/unlink`, { reason: 'conferido' }); assert.equal(r.status, 200); assert.equal(r.json.review, false); assert.equal(r.json.payment.status, 'aplicado'); assert.equal(fev(r), -700);
    assert.equal((await cardApi(b)).payment.residual, 700);
    assert.equal((await b.req('POST', `/api/invoice-payments/${b.id}/refs/${refs[0].id}/unlink`, {})).json.unlinked, false, 'idempotente');
    assert.equal((await b.req('POST', `/api/invoice-payments/${b.id}/refs/99999/unlink`, {})).status, 404);
    // 2. prévia (GET) não escreve; mostra o impacto
    const before = snap(b.app);
    const pv = await b.req('GET', `/api/invoice-payments/${b.id}/undo-preview`); assert.equal(pv.status, 200); assert.equal(snap(b.app), before);
    assert.equal(pv.json.preview.invoice.before.remainingCents, 70000); assert.equal(pv.json.preview.invoice.after.remainingCents, 100000); assert.equal(pv.json.preview.cashflow.removedEvent.amountCents, -30000);
    assert.equal((await b.req('GET', '/api/invoice-payments/9999/undo-preview')).status, 404);
    // 3. desfazer sem confirmação: recusado; com confirmação: aplica e bate com a prévia
    assert.equal((await b.req('POST', `/api/invoice-payments/${b.id}/undo`, {})).status, 400); assert.equal((await b.req('POST', `/api/invoice-payments/${b.id}/undo`, { confirm: false })).status, 400);
    assert.equal((await cardApi(b)).payment.residual, 700, 'sem confirmação nada mudou');
    r = await b.req('POST', `/api/invoice-payments/${b.id}/undo`, { confirm: true, reason: 'engano' }); assert.equal(r.status, 200); assert.equal(r.json.payment.status, 'revertido'); assert.equal(fev(r), -1000);
    const c = await cardApi(b); assert.equal(c.payment.residual, pv.json.preview.invoice.after.remainingCents / 100); assert.equal(c.payment.items[0].status, 'revertido'); assert.equal(c.total, 1000);
    // 4. reativar exige confirmação
    assert.equal((await b.req('POST', `/api/invoice-payments/${b.id}/reactivate`, {})).status, 400);
    r = await b.req('POST', `/api/invoice-payments/${b.id}/reactivate`, { confirm: true }); assert.equal(r.status, 200); assert.equal(r.json.payment.status, 'aplicado'); assert.equal(fev(r), -700);
    assert.equal((await b.req('POST', `/api/invoice-payments/${b.id}/reactivate`, { confirm: true })).status, 409);
    // 5. manual não tem fonte externa para desvincular
    const m = await b.req('POST', '/api/invoice-payments', { card_id: b.s.card, month: '2026-12', amount: 50, date: '2026-12-03' }); const mp = m.json.payment;
    assert.equal((await b.req('POST', `/api/invoice-payments/${mp.id}/refs/${mp.refs[0].id}/unlink`, {})).status, 409);
    // 6. compat: /reverse segue desfazendo
    assert.equal((await b.req('POST', `/api/invoice-payments/${mp.id}/reverse`, {})).json.payment.status, 'revertido');
  } finally { b.close(); }
});

test('T11-api: última fonte desvinculada pela API vai à revisão; confirmar exige acknowledge; o resumo concorda', async () => {
  const b = await boot();
  try {
    const refs = (await b.req('GET', `/api/invoice-payments?card_id=${b.s.card}&month=2026-12`)).json.items[0].refs;
    await b.req('POST', `/api/invoice-payments/${b.id}/refs/${refs[0].id}/unlink`, {});
    const r = await b.req('POST', `/api/invoice-payments/${b.id}/refs/${refs[1].id}/unlink`, {}); assert.equal(r.status, 200); assert.equal(r.json.review, true); assert.equal(r.json.payment.status, 'sugerido'); assert.equal(r.json.payment.reviewReason, 'sem_fonte');
    assert.equal(r.json.cashflow.events.find((e) => e.key === b.s.fatura).amount, -1000);
    let c = await cardApi(b); assert.equal(c.payment.residual, 1000); assert.equal(c.payment.applied, 0);
    const body = { card_id: b.s.card, month: '2026-12' };
    assert.equal((await b.req('POST', `/api/invoice-payments/${b.id}/allocate`, body)).status, 409);
    assert.equal((await b.req('POST', `/api/invoice-payments/${b.id}/allocate`, { ...body, acknowledge: true })).status, 200);
    c = await cardApi(b); assert.equal(c.payment.residual, 700);
  } finally { b.close(); }
});
