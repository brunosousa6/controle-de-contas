'use strict';
// Gate G1 (T10/T11): invariantes de fatura + pagamento antecipado + fonte dupla. Tudo SINTÉTICO (Cartão Aurora / Ourocard Visa de teste, valores inventados).
// bruto = max(0, compras − estornos − crédito); aplicado = soma dos pagamentos aplicados válidos; restante = max(0, bruto − aplicado); excesso = max(0, aplicado − bruto).
// Resumo (Q.summary), fluxo (Cash) e diagnóstico (invoicegap) concordam ao centavo para a mesma posição.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mk, OFX } = require('./helpers');
const { bank, one, all, scene } = require('./recon-helpers');
const Cash = require('../cashflow');
const Recon = require('../recon');
const Q = require('../queries');
const IP = require('../invoicepay');
const Gap = require('../invoicegap');

const TODAY = '2026-12-03';
const pix = (d, v, memo = 'AURORA') => [d, -v, 'Pix - Enviado', `${d.slice(6)}/${d.slice(4, 6)} ${memo}`];
const card = (t, s, month = '2026-12') => Q.summary(t.db, month).byCard.find((c) => c.id === s.card);
const flow = (t) => Cash.compute(t.db, { today: TODAY, withPattern: false });
const evOf = (t, key) => flow(t).events.find((e) => e.key === key);
const items = (t, kind) => all(t.db, 'SELECT * FROM recon_items WHERE kind=?', kind);
const scn = (invoice) => { const t = mk(); const s = scene(t, { loan: false, invoice }); t.db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,'2026-12-01',5000,'manual')").run(s.acc); return { t, s }; };
const official = (t, s, bal, { month = '2026-12', file = 'fat.ofx', asof = '20261205' } = {}) => t.db.prepare(
  "INSERT INTO imports(file,source,rows,added,balance,balance_date,at,card_id,month,due_date,open) VALUES(?,'Cartão Aurora',1,1,?,?,datetime('now'),?,?,?,0)").run(file, bal, asof, s.card, month, month + '-09');
const pay = (t, s, amount, date, ref, month = '2026-12') => { const r = IP.record(t.db, { cardId: s.card, month, amount, date, sourceType: 'manual', sourceRef: ref }); assert.equal(r.ok, true); return r.payment; };
const noAdjust = (t) => assert.equal(one(t.db, "SELECT COUNT(*) n FROM tx WHERE descr LIKE '%ajuste%' OR kind='ajuste'").n, 0, 'nenhum ajuste automático');

// Resumo, fluxo e collect precisam concordar nos mesmos centavos.
function agree(t, s, { gross, applied, remaining, excess = 0 }) {
  const c = card(t, s); assert.equal(c.total, gross, 'bruto no resumo'); assert.equal(c.payment.applied, applied); assert.equal(c.payment.residual, remaining); assert.equal(c.payment.excess, excess);
  const e = evOf(t, s.fatura); assert.equal(e.amount, 0 - remaining, 'fluxo = restante');
  const m = Cash.collect(t.db, { today: TODAY, flow: [] }).events.find((x) => x.key === s.fatura);
  assert.equal(m.meta.payment.remaining, remaining, 'collect = restante');
}

test('F01-liquido: compra 1000, adiantamento 300 aplicado, saldo oficial 700 (já líquido): bruto 1000, restante 700, sem aviso e sem diferença escondida', () => {
  const { t, s } = scn(1000); pay(t, s, 300, '2026-12-02', 'f01a'); official(t, s, -700);
  assert.deepEqual(Gap.compute(t.db), [], 'sem falso aviso de fatura incompleta'); assert.deepEqual(Gap.warnings(t.db), []);
  const d = Gap.diagnose(t.db, { cardId: s.card }); assert.equal(d.length, 1);
  assert.deepEqual([d[0].category, d[0].lines, d[0].official, d[0].paidBefore, d[0].expected, d[0].unexplained], ['explicada', 1000, 700, 300, 700, 0]);
  agree(t, s, { gross: 1000, applied: 300, remaining: 700 }); noAdjust(t);
  assert.equal(Gap.gapCents(t.db).size, 0);
});

test('F01-bruto: mesmo cenário com saldo oficial 1000 (bruto): sem aviso, restante 700, e a diferença de 300 não fica "sem explicação"', () => {
  const { t, s } = scn(1000); pay(t, s, 300, '2026-12-02', 'f01b'); official(t, s, -1000);
  assert.deepEqual(Gap.compute(t.db), []);
  const d = Gap.diagnose(t.db, { cardId: s.card })[0];
  assert.equal(d.category, 'confere'); assert.equal(d.lines, 1000); assert.equal(d.official, 1000);
  assert.equal(d.unexplained, 0, 'oficial bruto = linhas: nada sem explicação (os 300 pagos não são divergência)');
  agree(t, s, { gross: 1000, applied: 300, remaining: 700 }); noAdjust(t);
});

test('F02: depois do adiantamento de 300, pagamento de 700 quita: restante 0, sem excesso, pagamento não descontado 2x', () => {
  const { t, s } = scn(1000); pay(t, s, 300, '2026-12-02', 'f02a'); official(t, s, -700);
  pay(t, s, 700, '2026-12-08', 'f02b');
  agree(t, s, { gross: 1000, applied: 1000, remaining: 0, excess: 0 });
  assert.equal(card(t, s).payment.status, 'quitada');
  assert.deepEqual(Gap.compute(t.db), []);
  const d = Gap.diagnose(t.db, { cardId: s.card })[0]; assert.equal(d.paidBefore, 300, 'só o pagamento até a data do saldo está embutido nele'); assert.equal(d.unexplained, 0);
  noAdjust(t);
});

test('F03: compra 300 paga em 150 + 150 em dias diferentes (mesmo valor): dois pagamentos, fatura quitada, nenhum falso duplicado', () => {
  const t = mk(); const s = scene(t, { loan: false, invoice: 300 });
  t.write('ext.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [pix('20261130', 150), pix('20261202', 150)] })); t.sync();
  for (const it of items(t, 'parcial')) assert.equal(Recon.confirm(t.db, it.id, TODAY).ok, true);
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM invoice_payments WHERE status='aplicado'").n, 2);
  agree(t, s, { gross: 300, applied: 300, remaining: 0 }); assert.equal(card(t, s).payment.status, 'quitada');
  t.write('ext-copia.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [pix('20261130', 150), pix('20261202', 150)] })); t.sync();
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM invoice_payments WHERE status='aplicado'").n, 2, 'reimportar não cria terceiro pagamento');
  // pagamentos manuais de 100 + 200 em dias diferentes também fecham a fatura de 300
  const { t: t2, s: s2 } = scn(300); pay(t2, s2, 100, '2026-12-01', 'f03a'); pay(t2, s2, 200, '2026-12-02', 'f03b');
  agree(t2, s2, { gross: 300, applied: 300, remaining: 0 });
});

test('F07: fatura do mês anterior paga neste mês reduz SÓ a fatura certa (a de dezembro não muda)', () => {
  const { t, s } = scn(1000);
  t.db.prepare(`INSERT INTO tx(uid,source,card_id,date,charge_date,month,due_date,due_real,descr,base,amount,kind,category,modality,projected,manual)
    VALUES('sint#nov','Cartão Aurora',?,'2026-10-20','2026-11-09','2026-11','2026-11-09',1,'Loja Teste','Loja Teste',500,'despesa','Outros','Crédito à vista',0,0)`).run(s.card);
  pay(t, s, 500, '2026-12-01', 'f07', '2026-11');
  const nov = card(t, s, '2026-11'); assert.equal(nov.total, 500); assert.equal(nov.payment.applied, 500); assert.equal(nov.payment.residual, 0);
  const dez = card(t, s, '2026-12'); assert.equal(dez.total, 1000); assert.equal(dez.payment.applied, 0, 'pagamento de novembro não abate dezembro'); assert.equal(dez.payment.residual, 1000);
  assert.equal(evOf(t, s.fatura).amount, -1000);
  official(t, s, -1000); assert.deepEqual(Gap.compute(t.db), []); assert.equal(Gap.diagnose(t.db, { cardId: s.card, month: '2026-12' })[0].paidBefore, 0);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// T11: a MESMA operação vista no extrato do banco e na fatura do cartão (duas referências em invoice_payment_refs).
// Decisão do dono (T11, supera a antiga "reverte a operação inteira por qualquer referência"): "Desfazer" na central/pela referência = DESVINCULAR uma FONTE. O pagamento lógico segue
// aplicado enquanto restar outra fonte válida; ao desvincular a última, vai para revisão (sugerido), nunca revertido em silêncio. "Desfazer pagamento" (undo + prévia + confirmação,
// t11-fontes-pagamento.test.js) é a ação financeira. NENHUMA referência é apagada e reimportar qualquer fonte não recria nem soma de novo.
const VISA = '5522000000001111';
const cartaoOfx = (rows, bal) => OFX(VISA, '20261228', rows.map(([d, a, m]) => [d, Number(a).toFixed(2), m])).replace('<BALAMT>-1.00', `<BALAMT>${bal}`);
function dual() {
  const t = mk();
  const acc = Number(t.db.prepare("INSERT INTO accounts(name,active) VALUES('Conta A',1)").run().lastInsertRowid);
  const cid = one(t.db, "SELECT id FROM cards WHERE name='Ourocard Visa'").id;
  t.db.prepare(`INSERT INTO tx(uid,source,card_id,date,charge_date,month,due_date,due_real,descr,base,amount,kind,category,modality,projected,manual)
    VALUES('sint#ouro','Ourocard Visa',?,'2026-11-20','2026-12-09','2026-12','2026-12-09',1,'Loja Teste','Loja Teste',1000,'despesa','Outros','Crédito à vista',0,0)`).run(cid);
  const BANK = () => bank({ bal: '5000.00', dtasof: '20261203', rows: [pix('20261202', 300, 'OUROCARD')] });
  const CARD = () => cartaoOfx([['20261202', 300, 'PAGAMENTO RECEBIDO']], '-700.00');
  t.write('ext.ofx', BANK()); t.sync(); t.write('OUROCARD_VISA-Jan_27.ofx', CARD()); t.sync();
  const it = items(t, 'parcial')[0]; assert.ok(it, 'parcial do extrato'); assert.equal(Recon.confirm(t.db, it.id, TODAY).ok, true); t.sync();
  const s = { card: cid, acc, fatura: `fatura:${cid}:2026-12` };
  return { t, s, it, BANK, CARD };
}
const refsOf = (t) => all(t.db, 'SELECT source_type FROM invoice_payment_refs ORDER BY source_type').map((r) => r.source_type);
const cnt = (t, w) => one(t.db, `SELECT COUNT(*) n FROM invoice_payments WHERE ${w}`).n;

test('T11-a: desfazer a baixa do EXTRATO (central) de um pagamento em 2 fontes desvincula SÓ o extrato: pagamento segue aplicado pela fatura do cartão; as 2 referências ficam gravadas; reimportar não religa nem duplica', () => {
  const { t, s, it, BANK, CARD } = dual();
  assert.deepEqual(refsOf(t), ['extrato', 'fatura_ofx']); assert.equal(cnt(t, "status='aplicado'"), 1);
  assert.equal(card(t, s).payment.applied, 300);
  assert.equal(Recon.undo(t.db, it.id, TODAY).ok, true);
  assert.equal(cnt(t, "status='aplicado'"), 1, 'ainda há uma fonte válida (fatura do cartão): o pagamento continua'); assert.equal(cnt(t, '1=1'), 1, 'histórico: o registro continua');
  assert.deepEqual(refsOf(t), ['extrato', 'fatura_ofx'], 'a evidência das duas fontes não é apagada');
  assert.equal(cnt(t, 'EXISTS (SELECT 1 FROM invoice_payment_refs r WHERE r.payment_id=invoice_payments.id AND r.unlinked_at IS NOT NULL)'), 1, 'extrato marcado como desvinculado');
  agree(t, s, { gross: 1000, applied: 300, remaining: 700 });
  t.write('ext-copia.ofx', BANK()); t.write('OUROCARD_VISA-Jan_27-copia.ofx', CARD()); t.sync(); t.sync();
  assert.equal(cnt(t, "status='aplicado'"), 1); assert.equal(cnt(t, '1=1'), 1, 'nem cria outro'); assert.deepEqual(refsOf(t), ['extrato', 'fatura_ofx']);
  agree(t, s, { gross: 1000, applied: 300, remaining: 700 });
});

test('T11-b: desvincular a fonte do CARTÃO e depois a do EXTRATO (a última) leva o pagamento à revisão (sugerido/sem_fonte), sem reverter; nada se apaga; só decisão explícita o volta a contar', () => {
  const { t, s } = dual();
  const cardRef = one(t.db, "SELECT source_ref FROM invoice_payment_refs WHERE source_type='fatura_ofx'").source_ref;
  const first = IP.reverseRef(t.db, 'fatura_ofx', cardRef, 'desvinculado'); assert.ok(first.ok); assert.equal(first.review, false);
  assert.equal(cnt(t, "status='aplicado'"), 1); agree(t, s, { gross: 1000, applied: 300, remaining: 700 });
  const extRef = one(t.db, "SELECT source_ref FROM invoice_payment_refs WHERE source_type='extrato'").source_ref;
  const last = IP.reverseRef(t.db, 'extrato', extRef, 'desvinculado'); assert.ok(last.ok); assert.equal(last.review, true);
  const p = one(t.db, 'SELECT * FROM invoice_payments'); assert.equal(p.status, 'sugerido'); assert.equal(p.review_reason, 'sem_fonte'); assert.equal(p.reverse_reason, null, 'não foi revertido');
  assert.deepEqual(refsOf(t), ['extrato', 'fatura_ofx']);
  agree(t, s, { gross: 1000, applied: 0, remaining: 1000 });
  t.sync(); t.sync(); assert.equal(cnt(t, "status='sugerido'"), 1); assert.equal(cnt(t, '1=1'), 1, 'sincronizar não reaplica nem duplica');
  assert.equal(IP.reverseRef(t.db, 'extrato', extRef, 'de novo'), null, 'fonte já desvinculada: nada a fazer');
  // decisão EXPLÍCITA do usuário: confirmar com ciência volta a contar (mesmo registro, nunca 2 aplicados)
  assert.equal(IP.allocate(t.db, p.id, { cardId: s.card, month: '2026-12' }).status, 409, 'sem ciência explícita não confirma');
  assert.equal(IP.allocate(t.db, p.id, { cardId: s.card, month: '2026-12', acknowledge: true }).ok, true);
  assert.equal(cnt(t, "status='aplicado'"), 1); assert.equal(cnt(t, '1=1'), 1); agree(t, s, { gross: 1000, applied: 300, remaining: 700 });
});
