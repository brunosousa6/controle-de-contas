'use strict';
// Pacote de correções de faturas (G1/G3): pagamentos integrais, parciais e antecipados registrados em invoice_payments; fluxo, resumo e central concordam em centavos.
// Tudo SINTÉTICO (Cartão Aurora, Conta A, valores inventados). Hoje fixo = 2026-12-03; fatura de 12/2026 vence 09/12.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { mk, mkTmp } = require('./helpers');
const { bank, one, all, scene } = require('./recon-helpers');
const Cash = require('../cashflow');
const Recon = require('../recon');
const Q = require('../queries');
const IP = require('../invoicepay');
const DB = require('../db');
const L = require('../lib');

const TODAY = '2026-12-03';
const pix = (d, v, memo = 'AURORA') => [d, -v, 'Pix - Enviado', `${d.slice(6)}/${d.slice(4, 6)} ${memo}`];
function setup(rows, { invoice = 1000, bal = '5000.00', dtasof = '20261203' } = {}) {
  const t = mk(); const s = scene(t, { loan: false, invoice });
  if (rows) { t.write('ext.ofx', bank({ bal, dtasof, rows })); t.sync(); }
  return { t, s };
}
const card = (t, s, month = '2026-12') => Q.summary(t.db, month).byCard.find((c) => c.id === s.card);
const flow = (t) => Cash.compute(t.db, { today: TODAY, withPattern: false });
const evOf = (t, key) => flow(t).events.find((e) => e.key === key);
const payEvents = (t) => flow(t).events.filter((e) => e.kind === 'pagamento-fatura');
const items = (t, kind) => all(t.db, 'SELECT * FROM recon_items WHERE kind=?', kind);

test('state(): núcleo puro em centavos (integral, parcial, excesso, marca legada, sem valor)', () => {
  const p = (c, d = '2026-12-02') => ({ amountCents: c, date: d });
  assert.deepEqual([IP.state({ grossCents: 100000, payments: [p(100000)] }).status, IP.state({ grossCents: 100000, payments: [p(100000)] }).residualCents], ['quitada', 0]);
  const par = IP.state({ grossCents: 100000, payments: [p(30000), p(20000, '2026-12-04')] });
  assert.equal(par.status, 'parcial'); assert.equal(par.residualCents, 50000); assert.equal(par.appliedCents, 50000); assert.equal(par.lastPaymentDate, '2026-12-04');
  const exc = IP.state({ grossCents: 100000, payments: [p(120000)] }); assert.equal(exc.residualCents, 0); assert.equal(exc.excessCents, 20000); assert.equal(exc.status, 'quitada');
  const leg = IP.state({ grossCents: 100000, payments: [p(30000)], legacyPaidDate: '2026-12-08' });
  assert.equal(leg.status, 'quitada'); assert.equal(leg.residualCents, 0); assert.equal(leg.remainingCents, 70000, 'o que faltava saiu na data da marca, sem somar o pagamento de novo');
  assert.equal(IP.state({ grossCents: 0 }).status, 'sem_valor'); assert.equal(IP.state({ grossCents: 100000 }).status, 'em_aberto');
});

test('T01: pagamento integral antecipado quita a fatura, guarda o pagamento com origem e não cobra de novo no vencimento; gasto preservado', () => {
  const { t, s } = setup([pix('20261202', 1000)]);
  const c = card(t, s);
  assert.equal(c.total, 1000, 'gasto original'); assert.equal(c.purchases, 1000);
  assert.equal(c.payment.status, 'quitada'); assert.equal(c.payment.applied, 1000); assert.equal(c.payment.residual, 0);
  assert.equal(c.payment.items.length, 1); assert.deepEqual(c.payment.items[0].sources, ['extrato']);
  const e = evOf(t, s.fatura); assert.equal(e.state, 'pago'); assert.equal(e.included, false);
  assert.equal(payEvents(t).filter((x) => x.included).length, 0, 'pago antes da âncora: já está no saldo');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM incomes').n, 0, 'pagamento nunca é receita');
});

test('T02: adiantamento de 300 antes da âncora: restante 700 no vencimento, os 300 não são descontados de novo; Desfazer volta a 1000 com histórico', () => {
  const { t, s } = setup([pix('20261202', 300)]);
  const it = items(t, 'parcial')[0]; assert.equal(it.state, 'sugerido');
  assert.equal(card(t, s).payment.status, 'em_aberto', 'sugestão não conta');
  assert.equal(Recon.confirm(t.db, it.id, TODAY).ok, true);
  const c = card(t, s); assert.equal(c.total, 1000); assert.equal(c.payment.status, 'parcial'); assert.equal(c.payment.applied, 300); assert.equal(c.payment.residual, 700);
  const e = evOf(t, s.fatura); assert.equal(e.amount, -700); assert.equal(e.date, '2026-12-09'); assert.equal(e.state, 'a-pagar'); assert.match(e.label, /restante/);
  const pe = payEvents(t); assert.equal(pe.length, 1); assert.equal(pe[0].state, 'pago'); assert.equal(pe[0].included, false);
  assert.equal(Cash.collect(t.db, { today: TODAY, flow: [] }).events.find((x) => x.key === s.fatura).meta.payment.remaining, 700, 'fluxo e resumo concordam');
  // a mesma importação de novo não duplica o pagamento
  t.write('ext-copia.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [pix('20261202', 300)] })); t.sync();
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM invoice_payments').n, 1);
  assert.equal(Recon.undo(t.db, it.id, TODAY).ok, true);
  const u = card(t, s); assert.equal(u.payment.residual, 1000); assert.equal(u.payment.items[0].status, 'sugerido', 'T11: era a ÚNICA fonte; sem fonte válida o pagamento vai para revisão (não conta), histórico preservado');
  assert.equal(one(t.db, 'SELECT review_reason r FROM invoice_payments').r, 'sem_fonte');
  assert.equal(evOf(t, s.fatura).amount, -1000);
});

test('T03: dois parciais (300 + 200) são dois pagamentos e deixam 500; status parcialmente paga', () => {
  const { t, s } = setup([pix('20261130', 300), pix('20261202', 200)]);
  for (const it of items(t, 'parcial')) assert.equal(Recon.confirm(t.db, it.id, TODAY).ok, true);
  const c = card(t, s); assert.equal(c.payment.status, 'parcial'); assert.equal(c.payment.items.length, 2); assert.equal(c.payment.residual, 500);
  assert.equal(evOf(t, s.fatura).amount, -500);
});

test('T05: pagamento maior que a fatura (1200 x 1000): restante 0 e excesso 200 a conferir; nunca receita nem crédito sem evidência', () => {
  const { t, s } = setup([pix('20261202', 1200)]);
  const it = one(t.db, "SELECT id,state FROM recon_items WHERE state<>'confirmado'"); assert.ok(it, 'valor fora da tolerância não baixa sozinho');
  assert.equal(Recon.link(t.db, it.id, [s.fatura], TODAY).ok, true);
  const c = card(t, s); assert.equal(c.payment.residual, 0); assert.equal(c.payment.excess, 200); assert.equal(c.payment.status, 'quitada');
  assert.equal(c.credit, null, 'excesso não vira crédito do cartão sem saldo credor do emissor');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM incomes').n, 0); assert.equal(flow(t).events.filter((e) => e.kind === 'receita').length, 0);
});

test('T16: pagamento DEPOIS da âncora e antes do vencimento: sai na data do pagamento e só o restante no vencimento (nunca 2x)', () => {
  const { t, s } = setup(null);
  t.db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,'2026-12-01',5000,'manual')").run(s.acc);
  const r = IP.record(t.db, { cardId: s.card, month: '2026-12', amount: 300, date: '2026-12-05', sourceType: 'manual', sourceRef: 'manual:t16', note: 'adiantamento' });
  assert.equal(r.ok, true);
  const f = flow(t); const pe = f.events.find((e) => e.kind === 'pagamento-fatura'); const fe = f.events.find((e) => e.key === s.fatura);
  assert.equal(pe.included, true); assert.equal(pe.effDate, '2026-12-05'); assert.equal(pe.amount, -300);
  assert.equal(fe.included, true); assert.equal(fe.date, '2026-12-09'); assert.equal(fe.amount, -700);
  const total = f.events.filter((e) => e.included && (e.key === s.fatura || e.kind === 'pagamento-fatura')).reduce((a, e) => a + e.amount, 0);
  assert.equal(total, -1000, 'a fatura inteira sai uma vez só');
  assert.equal(IP.record(t.db, { cardId: s.card, month: '2026-12', amount: 300, date: '2026-12-05', sourceType: 'manual', sourceRef: 'manual:t16' }).created, false, 'idempotente pela referência');
});

test('marca legada "paga" + parcial registrado: quitada sem dupla contagem; Desfazer a baixa do extrato desvincula a fonte (T11)', () => {
  const { t, s } = setup([pix('20261202', 300)]);
  Recon.confirm(t.db, items(t, 'parcial')[0].id, TODAY);
  Cash.mark(t.db, s.fatura, { action: 'paid', paid_date: '2026-12-08' }, TODAY);
  const c = card(t, s); assert.equal(c.payment.status, 'quitada'); assert.equal(c.payment.residual, 0); assert.equal(c.payment.applied, 300);
  const e = evOf(t, s.fatura); assert.equal(e.amount, -700, 'a marca cobre só o que faltava'); assert.equal(e.state, 'pago'); assert.equal(e.effDate, '2026-12-08');
  // baixa integral automática pelo extrato -> desfazer pelo Saldo reverte o pagamento daquela linha
  const { t: t2, s: s2 } = setup([pix('20261202', 1000)]);
  assert.equal(one(t2.db, "SELECT COUNT(*) n FROM invoice_payments WHERE status='aplicado'").n, 1);
  Cash.mark(t2.db, s2.fatura, { action: 'clear' }, TODAY);
  assert.equal(one(t2.db, 'SELECT status FROM invoice_payments').status, 'sugerido', 'T11: única fonte desvinculada -> revisão (não conta), nunca apagado');
  assert.equal(one(t2.db, "SELECT COUNT(*) n FROM invoice_payments WHERE status='aplicado'").n, 0);
  t2.write('ext2.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [pix('20261202', 1000)] })); t2.sync();
  assert.equal(one(t2.db, "SELECT COUNT(*) n FROM invoice_payments WHERE status='aplicado'").n, 0, 'lápide: a reimportação não reaplica');
});

test('migração: tabelas aditivas, backup antes da 1ª criação, parcial confirmado antigo vira pagamento (idempotente) e integridade OK', () => {
  const dir = mkTmp('migpag'); const file = path.join(dir, 'contas.sqlite');
  const db = new DatabaseSync(file); DB.migrate(db, { dbPath: file, inboxDir: dir });
  db.exec('DROP TABLE invoice_payment_refs; DROP TABLE invoice_payments');
  db.prepare("INSERT INTO cards(name,issuer,due_day) VALUES('Cartão Aurora','Aurora',9)").run();
  db.prepare("INSERT INTO recon_items(row_uid,row_date,row_amount,kind,keys,state) VALUES('u-old','2026-12-02',300,'parcial','[\"fatura:1:2026-12\"]','confirmado')").run();
  const before = DB.migrate(db, { dbPath: file, inboxDir: dir }); DB.migrate(db, { dbPath: file, inboxDir: dir });
  assert.equal(before.version, 5);
  assert.ok(fs.existsSync(path.join(dir, 'contas.backup-pre-pagamentos.sqlite')));
  assert.deepEqual(all(db, 'SELECT card_id,invoice_month,amount_cents,status FROM invoice_payments'), [{ card_id: 1, invoice_month: '2026-12', amount_cents: 30000, status: 'aplicado' }]);
  assert.equal(one(db, 'PRAGMA integrity_check').integrity_check, 'ok'); assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
  db.close();
});

// T04/T07: a mesma transferência no extrato do banco e na fatura do cartão (OFX positivo ou CSV negativo) é UM pagamento com duas referências, em qualquer ordem.
const { OFX, CSV } = require('./helpers');
const VISA = '5522000000001111';
const cartaoOfx = (rows, bal = '-50.00') => OFX(VISA, '20261228', rows.map(([d, a, m]) => [d, Number(a).toFixed(2), m])).replace('<BALAMT>-1.00', `<BALAMT>${bal}`);
function ouro(t) {
  const acc = Number(t.db.prepare("INSERT INTO accounts(name,active) VALUES('Conta A',1)").run().lastInsertRowid);
  const cid = one(t.db, "SELECT id FROM cards WHERE name='Ourocard Visa'").id;
  t.db.prepare(`INSERT INTO tx(uid,source,card_id,date,charge_date,month,due_date,due_real,descr,base,amount,kind,category,modality,projected,manual)
    VALUES('sint#ouro','Ourocard Visa',?,'2026-11-20','2026-12-09','2026-12','2026-12-09',1,'Loja Teste','Loja Teste',1000,'despesa','Outros','Crédito à vista',0,0)`).run(cid);
  return { acc, cid };
}
const BANK = () => bank({ bal: '5000.00', dtasof: '20261203', rows: [pix('20261202', 1000, 'OUROCARD')] });
const CARD = () => cartaoOfx([['20261202', 1000, 'PAGAMENTO RECEBIDO']], '0.00');
const final = (t, cid) => ({ live: all(t.db, "SELECT id,amount_cents FROM invoice_payments WHERE status='aplicado'"), refs: all(t.db, 'SELECT source_type FROM invoice_payment_refs ORDER BY source_type').map((r) => r.source_type), c: card(t, { card: cid }) });

for (const order of ['banco depois cartão', 'cartão depois banco']) {
  test(`T04: mesma transferência no banco e na fatura do cartão = um pagamento, duas referências (${order}); reimportar não duplica`, () => {
    const t = mk(); const { cid } = ouro(t);
    const files = order === 'banco depois cartão' ? [['ext.ofx', BANK()], ['OUROCARD_VISA-Jan_27.ofx', CARD()]] : [['OUROCARD_VISA-Jan_27.ofx', CARD()], ['ext.ofx', BANK()]];
    for (const [n, c] of files) { t.write(n, c); t.sync(); }
    let f = final(t, cid);
    assert.equal(f.live.length, 1); assert.equal(f.live[0].amount_cents, 100000);
    // banco antes: o pagamento do extrato ganha a 2ª referência (cartão). Cartão antes: o valor bate com o restante da fatura e ela já fica quitada; a linha do banco é
    // reconhecida como já explicada pela fatura paga (não vira 2º pagamento).
    if (order === 'banco depois cartão') assert.deepEqual(f.refs, ['extrato', 'fatura_ofx']); else assert.ok(f.refs.includes('fatura_ofx'));
    assert.equal(f.c.payment.applied, 1000); assert.equal(f.c.payment.residual, 0); assert.equal(f.c.total, 1000);
    t.write('ext-copia.ofx', BANK()); t.write('OUROCARD_VISA-Jan_27-copia.ofx', CARD()); t.sync();
    f = final(t, cid); assert.equal(f.live.length, 1); assert.equal(f.c.payment.applied, 1000);
  });
}

test('T07/T04: pagamento só na fatura do cartão: com valor igual ao restante de uma fatura ÚNICA é aplicado nela; sem fatura compatível vira SUGESTÃO que não conta até confirmar', () => {
  const t = mk(); const { cid } = ouro(t);
  t.write('OUROCARD_VISA-Jan_27.ofx', CARD()); t.sync();
  const ap = one(t.db, 'SELECT * FROM invoice_payments'); assert.equal(ap.status, 'aplicado'); assert.equal(ap.invoice_month, '2026-12'); assert.ok(ap.evidence.includes('restante da fatura 12/2026'));
  const t2 = mk(); ouro(t2); t2.write('OUROCARD_VISA-Jan_27.ofx', cartaoOfx([['20261202', 400, 'PAGAMENTO RECEBIDO']], '0.00')); t2.sync();
  const p = one(t2.db, 'SELECT * FROM invoice_payments');
  assert.equal(p.status, 'sugerido'); assert.equal(p.card_id, cid); assert.equal(p.amount_cents, 40000);
  assert.equal(card(t2, { card: cid }).payment.applied, 0, 'sugestão não abate');
  assert.equal(IP.allocate(t2.db, p.id, { cardId: cid, month: '2026-12' }).ok, true); assert.equal(card(t2, { card: cid }).payment.residual, 600);
  const csv = L.parseNubankCSV(CSV([['2026-12-02', 'Pagamento recebido', '-1000.00']]), 'Nubank_2027-01-10.csv');
  assert.equal(csv.rows[0].kind, 'pagamento', 'CSV negativo também é pagamento');
});

test('T04/T19: pagamento já aplicado pela FATURA (PDF) e depois o extrato do banco com a mesma transferência: continua um pagamento só (2 referências)', () => {
  const { t, s } = setup(null);
  IP.record(t.db, { cardId: s.card, month: '2026-12', amount: 300, date: '2026-12-02', sourceType: 'fatura_pdf', sourceRef: 'pdf#1', status: 'aplicado', evidence: ['fatura anterior zerada no PDF'] });
  t.write('ext.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [pix('20261202', 300)] })); t.sync();
  for (const it of items(t, 'parcial')) Recon.confirm(t.db, it.id, TODAY);
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM invoice_payments WHERE status='aplicado'").n, 1);
  assert.deepEqual(all(t.db, 'SELECT source_type FROM invoice_payment_refs ORDER BY source_type').map((r) => r.source_type), ['extrato', 'fatura_pdf']);
  assert.equal(card(t, s).payment.residual, 700);
});

test('pagamento antigo visto só na fatura do cartão (mais de 45 dias) fica como histórico (nao_alocado), sem pedir ação; ainda pode ser alocado', () => {
  const t = mk(); const { cid } = ouro(t);
  t.write('OUROCARD_VISA-Set_26.ofx', cartaoOfx([['20260905', 640, 'PAGAMENTO RECEBIDO']], '0.00')); t.sync();
  const p = one(t.db, 'SELECT * FROM invoice_payments'); assert.equal(p.status, 'nao_alocado'); assert.equal(p.card_id, cid);
  assert.equal(card(t, { card: cid }, p.invoice_month).payment.items.filter((i) => i.status === 'sugerido').length, 0);
  assert.equal(IP.allocate(t.db, p.id, { cardId: cid, month: p.invoice_month }).ok, true);
});
