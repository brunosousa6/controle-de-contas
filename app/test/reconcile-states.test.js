'use strict';
// 3.3: estados da conciliação (confirmado, sugerido, ambiguo, nao_conciliado, desfeito), central de revisão e consistência importação x conciliação. Tudo sintético.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mk } = require('./helpers');
const { bank, one, all, scene } = require('./recon-helpers');
const R = require('../reconcile');
const Cash = require('../cashflow');
const Recon = require('../recon');
const { createImporter } = require('../importer');

const TODAY = '2026-12-03';
const out = (uid, date, amount, name = 'Pix - Enviado', desc = '') => ({ uid, date, desc, name, amount, signed: -amount, kind: 'despesa' });
const inn = (uid, date, amount, desc = '') => ({ uid, date, desc, name: 'Pix - Recebido', amount, signed: amount, kind: 'estorno' });
const ev = (key, kind, date, amount, extra = {}) => ({ key, kind, label: key, date, amount, paid: false, ...extra });
const HINT = { 'fatura:1:2026-12': 'Cartão Aurora Aurora', 'parcela:1:1': 'Financiamento Alfa Banco Alfa' };
const ctx = (o = {}) => ({ holder: '', accountId: 1, anchored: new Set([1]), hint: (k) => HINT[k] || '', today: TODAY, ...o });
const FAT = [ev('fatura:1:2026-12', 'fatura', '2026-12-09', -98.2)];
const st = (rows, evs, c) => Object.fromEntries(R.analyze(rows, evs, c || ctx()).map((i) => [i.rowUid, i]));

test('V06: Pix comum com o mesmo valor da fatura e favorecido terceiro NÃO baixa (sugerido); evidência de favorecido libera', () => {
  const x = st([out('terceiro', '2026-12-02', 98.2, 'Pix - Enviado', '02/12 10:00 CICRANO DA SILVA')], FAT).terceiro;
  assert.equal(x.state, 'sugerido'); assert.match(x.reason, /sem relação/); assert.deepEqual(x.keys, ['fatura:1:2026-12']);
  assert.equal(st([out('emissor', '2026-12-02', 98.2, 'Pix - Enviado', '02/12 10:00 AURORA PAGAMENTOS')], FAT).emissor.state, 'confirmado'); // combina com o cartão
  assert.equal(st([out('proprio', '2026-12-02', 98.2, 'Pix - Enviado', '02/12 10:00 FULANO DE T')], FAT, ctx({ holder: 'Fulano de Tal' })).proprio.state, 'confirmado'); // transferência para o próprio titular
  assert.equal(st([out('proprio', '2026-12-02', 98.2, 'Pix - Enviado', '02/12 10:00 FULANO DE T')], FAT, ctx({ holder: '' })).proprio.state, 'sugerido', 'titular desconhecido: não presume');
  assert.equal(st([out('semnome', '2026-12-02', 98.2, 'Pix - Enviado', '02/12 10:00')], FAT).semnome.state, 'confirmado');
  const nt = st([out('compra', '2026-12-02', 98.2, 'Compra no débito', 'LOJA TESTE')], FAT).compra; assert.equal(nt.state, 'sugerido'); assert.match(nt.reason, /transferência\/pagamento/);
  const ac = st([out('outra', '2026-12-02', 98.2, 'Pix - Enviado', '02/12 AURORA')], [ev('fatura:1:2026-12', 'fatura', '2026-12-09', -98.2, { accountId: 2 })], ctx({ anchored: new Set([1, 2]) })).outra;
  assert.equal(ac.state, 'sugerido'); assert.match(ac.reason, /outra conta/);
});

test('V07: pagamento antecipado e agrupado (par de compromissos) ficam confirmados com origem; conjunta não precisa de favorecido', () => {
  const evs = [ev('fatura:1:2026-12', 'fatura', '2026-12-09', -98.2), ev('parcela:1:1', 'parcela', '2026-12-07', -950), ev('conjunta:2026-12', 'conjunta', '2026-12-04', -3000)];
  const m = st([out('cedo', '2026-12-02', 98.2, 'Pix - Enviado', '02/12 AURORA'), out('par', '2026-12-02', 1045.74, 'TED enviada', '02/12 AURORA ALFA'), out('conj', '2026-12-04', 3000, 'Pix - Enviado', '04/12 09:24 CONJUNTA')], evs.slice(0, 1).concat(evs.slice(2)));
  assert.equal(m.cedo.state, 'confirmado'); assert.equal(m.conj.state, 'confirmado');
  const p = st([out('par', '2026-12-02', 1045.74, 'TED enviada', '02/12 AURORA ALFA')], evs.slice(0, 2)).par;
  assert.equal(p.state, 'confirmado'); assert.deepEqual(p.keys.slice().sort(), ['fatura:1:2026-12', 'parcela:1:1']); assert.equal(p.diff, -2.46);
});

test('V08: pagamento parcial nunca vira baixa: sugerido "pagamento parcial", com a diferença; ambiguidade e não conciliado', () => {
  const evs = [ev('fatura:1:2026-12', 'fatura', '2026-12-09', -982)];
  const p = st([out('parc', '2026-12-02', 400, 'Pix - Enviado', '02/12 AURORA')], evs).parc;
  assert.equal(p.state, 'sugerido'); assert.equal(p.reason, 'pagamento parcial'); assert.equal(p.kind, 'parcial'); assert.equal(p.diff, -582); assert.deepEqual(p.keys, ['fatura:1:2026-12']);
  assert.equal(st([out('parc', '2026-12-02', 400, 'Pix - Enviado', '02/12 CICRANO')], evs).parc.state, 'nao_conciliado', 'parcial a terceiro não sugere');
  const two = [ev('fatura:1:2026-12', 'fatura', '2026-12-09', -98.2), ev('fatura:2:2026-12', 'fatura', '2026-12-10', -98.2)];
  const a = st([out('amb', '2026-12-02', 98.2, 'Pix - Enviado', '02/12 AURORA')], two).amb; assert.equal(a.state, 'ambiguo'); assert.deepEqual(a.cands.slice().sort(), ['fatura:1:2026-12', 'fatura:2:2026-12']);
  const n = st([out('livre', '2026-12-02', 33.33, 'Pix - Enviado', '02/12 PADARIA'), out('jur', '2026-12-02', 5, 'Cobrança de Juros'), inn('ent', '2026-12-02', 77)], FAT);
  assert.equal(n.livre.state, 'nao_conciliado'); assert.equal(n.ent.state, 'nao_conciliado'); assert.equal(n.ent.kind, 'entrada'); assert.ok(!n.jur, 'juros/tarifas ficam de fora');
  const paid = st([out('x', '2026-12-02', 98.2, 'Pix - Enviado', '02/12 AURORA')], [ev('fatura:1:2026-12', 'fatura', '2026-12-09', -98.2, { paid: true })]);
  assert.ok(!paid.x, 'linha já explicada por compromisso pago não vira pendência');
});

// ---- integração: importação + conciliação + central de revisão
function setup(rows, { holder = null } = {}) {
  const t = mk(); const s = scene(t); if (holder) t.db.prepare("INSERT INTO settings(key,value) VALUES('holder_name',?)").run(holder);
  const file = 'ext.ofx'; const put = (rr = rows, extra = {}) => t.write(file, bank({ bal: '1000.00', dtasof: '20261203', rows: rr, ...extra }));
  put(); return { t, s, file, put };
}
const ROW_PAY = ['20261202', -98.2, 'Pix - Enviado', '02/12 10:00 AURORA PAGAMENTOS'];

test('importação baixa só o forte e único: fatura paga cedo vira confirmado, com origem (auto_marks) e item persistido', () => {
  const { t, s } = setup([ROW_PAY, ['20261202', -950, 'Pix - Enviado', '02/12 CICRANO DA SILVA']]);
  const r = t.sync().find((x) => x.bank); assert.equal(r.reconciled.length, 1);
  assert.equal(one(t.db, 'SELECT paid_date FROM cash_marks WHERE key=?', s.fatura).paid_date, '2026-12-02');
  assert.equal(one(t.db, 'SELECT source FROM cash_marks WHERE key=?', s.fatura).source, 'extrato');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s.parcela).n, 0, 'parcela com mesmo valor mas favorecido terceiro: não baixa');
  const it = all(t.db, 'SELECT state,kind,reason FROM recon_items ORDER BY state'); assert.deepEqual(it.map((i) => i.state), ['confirmado', 'sugerido']);
  assert.match(it[1].reason, /sem relação/);
});

test('V03: mesmo arquivo reimportado, tocado ou renomeado não duplica baixa, itens nem marcas', () => {
  const { t, s, file, put } = setup([ROW_PAY]); t.sync();
  const snap = () => JSON.stringify([all(t.db, 'SELECT key,row_uid,undone FROM auto_marks'), all(t.db, 'SELECT row_uid,state FROM recon_items'), all(t.db, 'SELECT key FROM cash_marks')]);
  const before = snap();
  put(); const p = path.join(t.inbox, file); const f1 = new Date(Date.now() + 5000); fs.utimesSync(p, f1, f1); t.sync(); // mesmo conteúdo, mtime novo
  fs.copyFileSync(p, path.join(t.inbox, 'renomeado.ofx')); const r = t.sync().find((x) => x.file === 'renomeado.ofx'); assert.equal(r.reconciled.length, 0);
  assert.equal(snap(), before); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM imports').n, 2); assert.ok(s.fatura);
});

test('V09: desfazer a baixa persiste (lápide) mesmo reimportando, reiniciando o app e com arquivo modificado', () => {
  const { t, s, file, put } = setup([ROW_PAY]); t.sync();
  const id = one(t.db, "SELECT id FROM recon_items WHERE state='confirmado'").id;
  assert.equal(Recon.undo(t.db, id, TODAY).ok, true);
  assert.equal(one(t.db, 'SELECT state FROM recon_items WHERE id=?', id).state, 'desfeito'); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s.fatura).n, 0);
  assert.equal(one(t.db, 'SELECT undone FROM auto_marks WHERE key=?', s.fatura).undone, 1);
  put([ROW_PAY, ['20261202', -12, 'Pix - Enviado', '02/12 PADARIA']]); const p = path.join(t.inbox, file); const f1 = new Date(Date.now() + 9000); fs.utimesSync(p, f1, f1);
  const imp2 = createImporter(t.db, t.inbox); imp2.syncInbox(); // "reinício": novo importador sobre o mesmo banco, arquivo modificado
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s.fatura).n, 0, 'decisão manual respeitada');
  assert.equal(one(t.db, 'SELECT state FROM recon_items WHERE id=?', id).state, 'desfeito');
  // desfazer pela marcação do Saldo também vira desfeito (mesmo mecanismo)
  const { t: t2, s: s2 } = setup([ROW_PAY]); t2.sync(); Cash.mark(t2.db, s2.fatura, { action: 'clear' }, TODAY);
  assert.equal(one(t2.db, "SELECT state FROM recon_items WHERE row_uid IN (SELECT row_uid FROM auto_marks)").state, 'desfeito');
});

test('V10: erro na conciliação mantém o saldo, deixa pendência visível e "Reprocessar" conclui sem tocar no saldo', () => {
  const { t, s } = setup([ROW_PAY]); const real = R.applyReconcile;
  R.applyReconcile = () => { throw new Error('falha simulada'); };
  let r; try { r = t.sync().find((x) => x.bank); } finally { R.applyReconcile = real; }
  assert.equal(r.reconcileError, 'falha simulada');
  assert.equal(one(t.db, 'SELECT balance FROM account_balances').balance, 1000); assert.equal(one(t.db, 'SELECT recon_error e FROM imports').e, 'falha simulada');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s.fatura).n, 0);
  assert.equal(Cash.compute(t.db, { today: TODAY, withPattern: false }).recon.errors, 1, 'pendência visível no Saldo');
  assert.equal(Recon.list(t.db, { today: TODAY }).pendingRuns.length, 1);
  const res = t.imp.reprocessReconcile(); assert.deepEqual(res.map((x) => x.ok), [true]);
  assert.equal(one(t.db, 'SELECT recon_error e FROM imports').e, null); assert.equal(one(t.db, 'SELECT paid_date FROM cash_marks WHERE key=?', s.fatura).paid_date, '2026-12-02');
  assert.equal(Cash.compute(t.db, { today: TODAY, withPattern: false }).recon.errors, 0);
});

test('V11: compromisso vencido antes da âncora, sem baixa, aparece como vencido/a confirmar e NÃO é descontado em duplicidade', () => {
  const t = mk(); const s = scene(t, { invoice: 0 });
  t.db.prepare("UPDATE loan_payments SET due_date='2026-12-01' WHERE loan_id=? AND n=1").run(s.loan); // vencida em 01/12; saldo informado em 03/12
  t.db.prepare("INSERT INTO account_balances(account_id,date,balance) VALUES(?,'2026-12-03',1000)").run(s.acc);
  const cf = Cash.compute(t.db, { today: TODAY, withPattern: false });
  assert.deepEqual(cf.overdue.map((o) => [o.key, o.amount, o.date, o.anchorDate]), [[s.parcela, -950, '2026-12-01', '2026-12-03']]);
  assert.ok(!cf.events.some((e) => e.key === s.parcela), 'não entra na agenda de caixa'); assert.equal(cf.openingBalance, 1000);
  assert.equal(cf.daily[0].balance, 1000);
  Cash.mark(t.db, s.parcela, { action: 'paid', paid_date: '2026-12-01' }, TODAY);
  assert.deepEqual(Cash.compute(t.db, { today: TODAY, withPattern: false }).overdue, []);
});

test('central de revisão: Confirmar sugerido, Vincular, Ignorar, Desfazer; baixa passa por cashflow.mark com origem do usuário', () => {
  const { t, s } = setup([['20261202', -98.2, 'Pix - Enviado', '02/12 10:00 CICRANO DA SILVA'], ['20261202', -950, 'Pix - Enviado', '02/12 CICRANO DA SILVA'], ['20261202', -7, 'Pix - Enviado', '02/12 PADARIA']]);
  t.sync(); const l = Recon.list(t.db, { today: TODAY });
  assert.equal(l.counts.sugerido, 2); assert.equal(l.counts.nao_conciliado, 1); assert.equal(l.counts.confirmado, 0);
  const sug = l.items.sugerido.find((i) => i.commitments[0].key === s.fatura);
  assert.equal(Recon.confirm(t.db, sug.id, TODAY).ok, true);
  assert.equal(one(t.db, 'SELECT paid_date FROM cash_marks WHERE key=?', s.fatura).paid_date, '2026-12-02');
  const am = one(t.db, 'SELECT undone,by_user,diff FROM auto_marks WHERE key=?', s.fatura); assert.equal(am.undone, 0); assert.equal(am.by_user, 1); assert.equal(am.diff, 0);
  assert.equal(Recon.confirm(t.db, sug.id, TODAY).status, 409, 'já confirmado');
  const free = l.items.nao_conciliado[0]; const bad = Recon.link(t.db, free.id, [s.fatura], TODAY); assert.equal(bad.status, 409, 'compromisso já baixado não é reaproveitado');
  const par = l.items.sugerido.find((i) => i.commitments[0].key === s.parcela);
  assert.equal(Recon.link(t.db, par.id, [s.parcela], TODAY).ok, true); assert.equal(one(t.db, "SELECT status FROM loan_payments WHERE loan_id=? AND n=1", s.loan).status, 'paga');
  assert.equal(Recon.ignore(t.db, free.id, TODAY).ok, true); assert.equal(one(t.db, 'SELECT state FROM recon_items WHERE id=?', free.id).state, 'ignorado');
  assert.equal(Recon.undo(t.db, free.id, TODAY).ok, true); assert.equal(one(t.db, 'SELECT state FROM recon_items WHERE id=?', free.id).state, 'nao_conciliado');
  assert.equal(Recon.undo(t.db, sug.id, TODAY).ok, true); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s.fatura).n, 0);
  assert.equal(one(t.db, 'SELECT state FROM recon_items WHERE id=?', sug.id).state, 'desfeito');
  assert.equal(Recon.link(t.db, sug.id, ['fatura:999:2026-12'], TODAY).status, 404);
});

test('V08 (efeito no caixa): parcial confirmado abate só o que o saldo já reflete e NUNCA quita; estorno sugere reabrir', () => {
  const t = mk(); const s = scene(t, { loan: false, invoice: 982 });
  t.write('ext.ofx', bank({ bal: '1000.00', dtasof: '20261203', rows: [['20261202', -400, 'Pix - Enviado', '02/12 AURORA']] })); t.sync();
  const it = one(t.db, "SELECT * FROM recon_items WHERE kind='parcial'"); assert.equal(it.state, 'sugerido'); assert.equal(it.reason, 'pagamento parcial');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks').n, 0, 'sugerido não baixa nada');
  const ev1 = () => Cash.collect(t.db, { today: TODAY, flow: [] }).events.find((e) => e.key === s.fatura);
  assert.equal(ev1().amount, -982);
  assert.equal(Recon.confirm(t.db, it.id, TODAY).ok, true);
  const e = ev1(); assert.equal(e.amount, -582); assert.equal(e.paid, false); assert.equal(e.meta.partialPaid, 400); assert.match(e.label, /restante/);
  // estorno do pagamento: baixa total + devolução do mesmo valor
  const t2 = mk(); const s2 = scene(t2, { loan: false, invoice: 98.2 });
  t2.write('e1.ofx', bank({ bal: '1000.00', dtasof: '20261203', rows: [ROW_PAY] })); t2.sync();
  assert.equal(one(t2.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s2.fatura).n, 1);
  t2.write('e2.ofx', bank({ bal: '1098.20', dtasof: '20261203', rows: [ROW_PAY, ['20261203', 98.2, 'Pix - Recebido', '03/12 ESTORNO PIX AURORA']] })); t2.sync();
  const est = one(t2.db, "SELECT * FROM recon_items WHERE kind='estorno'"); assert.equal(est.state, 'sugerido'); assert.deepEqual(JSON.parse(est.keys), [s2.fatura]);
  assert.equal(one(t2.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s2.fatura).n, 1, 'só sugere');
  assert.equal(Recon.confirm(t2.db, est.id, TODAY).ok, true);
  assert.equal(one(t2.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s2.fatura).n, 0); assert.equal(one(t2.db, "SELECT state FROM recon_items WHERE kind='pagamento'").state, 'desfeito');
});

test('baixas automáticas anteriores à central entram como itens (backfill idempotente) e titular conhecido libera transferência própria', () => {
  const t = mk(); const s = scene(t);
  t.db.prepare("INSERT INTO account_balances(account_id,date,balance) VALUES(?,'2026-12-03',500)").run(s.acc);
  t.db.prepare("INSERT INTO auto_marks(key,file,row_uid,row_date,row_amount,row_desc,diff,at,undone) VALUES('conjunta:2026-12','velho.ofx','u1','2026-12-02',3000,'Pix','0',datetime('now'),0),('fatura:9:2026-11','velho.ofx','u2','2026-11-02',10,'Pix',0,datetime('now'),1)").run();
  Recon.list(t.db, { today: TODAY }); Recon.list(t.db, { today: TODAY });
  assert.deepEqual(all(t.db, 'SELECT row_uid,state FROM recon_items ORDER BY row_uid'), [{ row_uid: 'u1', state: 'confirmado' }, { row_uid: 'u2', state: 'desfeito' }]);
  assert.equal(Recon.setHolder(t.db, '  Fulano   de Tal ').holder, 'Fulano de Tal'); assert.equal(one(t.db, "SELECT value FROM settings WHERE key='holder_name'").value, 'Fulano de Tal');
  const { t: t3, s: s3 } = setup([['20261202', -98.2, 'Pix - Enviado', '02/12 FULANO DE T']], { holder: 'Fulano de Tal' }); t3.sync();
  assert.equal(one(t3.db, "SELECT COUNT(*) n FROM cash_marks WHERE key=?", s3.fatura).n, 1);
});

test('central: Vincular com 2 compromissos é tudo-ou-nada (um já baixado => 409 e nada fica marcado)', () => {
  const { t, s } = setup([['20261202', -1045.74, 'Pix - Enviado', '02/12 CICRANO DA SILVA']]); t.sync();
  Cash.mark(t.db, s.parcela, { action: 'paid', paid_date: '2026-12-01' }, TODAY);
  const it = one(t.db, "SELECT id FROM recon_items WHERE state<>'confirmado'");
  assert.equal(Recon.link(t.db, it.id, [s.fatura, s.parcela], TODAY).status, 409);
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s.fatura).n, 0); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM auto_marks WHERE key=?', s.fatura).n, 0);
  assert.equal(one(t.db, 'SELECT state FROM recon_items WHERE id=?', it.id).state === 'confirmado', false);
});
