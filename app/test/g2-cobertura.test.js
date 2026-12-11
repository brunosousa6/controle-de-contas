'use strict';
// G2/T24: cobertura e saldos do ledger (docs/G2_LEDGER_BANCARIO.md, "Cobertura e saldos"). Verificação apenas: nunca corrige, nunca vira fonte do fluxo.
// Convenção: a âncora é o saldo AO FIM do dia (DTASOF); movimentos explicados = (âncora anterior, âncora seguinte]. Tudo SINTÉTICO.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mk } = require('./helpers');
const { bank, one } = require('./recon-helpers');
const BM = require('../bankmovements');
const Cov = require('../coverage');

const rows = (list) => list.map(([date, v, name], i) => ({ uid: `${date}|${v}|${name}#${i}`, date, signed: v, name, desc: name }));
const addAcc = (t, n = 'Conta A') => Number(t.db.prepare('INSERT INTO accounts(name,active) VALUES(?,1)').run(n).lastInsertRowid);
const anchor = (t, acc, date, bal, source = 'manual') => t.db.prepare('INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,?,?,?)').run(acc, date, bal, source);
const rec = (t, acc, file, list) => BM.record(t.db, { accountId: acc, file, rows: rows(list) });
const cov = (t, acc) => Cov.compute(t.db, { accountId: acc }).accounts[0];

test('MB15: 500 + 1000 - 100 - 300 = 1100 fecha: completa, diferença 0; o dia da âncora anterior fica de fora e o da seguinte entra', () => {
  const t = mk(); const a = addAcc(t); anchor(t, a, '2026-11-01', 500); anchor(t, a, '2026-11-30', 1100);
  rec(t, a, 'nov.ofx', [['2026-11-01', -50, 'JA NO SALDO DA ANCORA'], ['2026-11-05', 1000, 'ENTRADA'], ['2026-11-10', -100, 'SAIDA A'], ['2026-11-30', -300, 'SAIDA NO DIA DA ANCORA']]);
  const c = cov(t, a); assert.equal(c.status, 'completa'); assert.equal(c.intervals.length, 1);
  const iv = c.intervals[0]; assert.equal(iv.status, 'completa'); assert.equal(iv.diff_cents, 0); assert.equal(iv.movements_cents, 60000); assert.equal(iv.movement_count, 3);
  assert.equal(iv.anchor_from_cents, 50000); assert.equal(iv.anchor_to_cents, 110000); assert.equal(c.latest_anchor_date, '2026-11-30'); assert.deepEqual(c.movement_range, { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(c.alerts.length, 0); assert.equal(c.unverified_movements, 1, 'o movimento do dia da 1ª âncora não é verificado por nenhum par');
});

test('tolerância de 1 centavo: diferença de 1 é completa; de 2 é divergente (diff exato)', () => {
  const t = mk(); const a = addAcc(t); anchor(t, a, '2026-11-01', 500); anchor(t, a, '2026-11-30', 600.01); rec(t, a, 'n.ofx', [['2026-11-02', 50, 'ENTRADA 1'], ['2026-11-29', 50, 'ENTRADA 2']]);
  assert.equal(cov(t, a).intervals[0].status, 'completa'); assert.equal(cov(t, a).intervals[0].diff_cents, 1);
  t.db.prepare("UPDATE account_balances SET balance=600.02 WHERE date='2026-11-30'").run();
  const c = cov(t, a); assert.equal(c.intervals[0].status, 'divergente'); assert.equal(c.intervals[0].diff_cents, 2);
});

test('divergência: a conta não fecha com arquivo cobrindo o período => divergente com diff exato, alerta visível, nada corrigido; ignorar movimento muda a verificação', () => {
  const t = mk(); const a = addAcc(t); anchor(t, a, '2026-11-01', 500); anchor(t, a, '2026-11-30', 1100);
  rec(t, a, 'nov.ofx', [['2026-11-02', 1000, 'ENTRADA'], ['2026-11-15', -100, 'SAIDA A'], ['2026-11-29', -307.5, 'SAIDA B']]); // falta 7,50 em relação ao saldo
  const before = JSON.stringify(t.db.prepare('SELECT * FROM account_balances ORDER BY id').all());
  const c = cov(t, a); assert.equal(c.status, 'divergente'); assert.equal(c.intervals[0].diff_cents, 750); // 1100 - 500 - (1000-100-307,50) = 7,50
  assert.equal(c.alerts[0].code, 'divergente'); assert.equal(c.alerts[0].diff_cents, 750); assert.match(c.alerts[0].message, /não fecham/);
  assert.equal(JSON.stringify(t.db.prepare('SELECT * FROM account_balances ORDER BY id').all()), before, 'verificação não toca nos saldos');
  t.db.prepare("UPDATE bank_movements SET status='ignorado' WHERE name='SAIDA B'").run(); // ignorado sai da soma
  assert.equal(cov(t, a).intervals[0].diff_cents, -30000, 'ignorado sai da soma: 600 - (1000 - 100) = -300,00');
});

test('MB16: arquivo cobre só parte do período => parcial (com diff informado); arquivo sem movimentos => alerta; sem movimentos no intervalo => sem_cobertura (nunca zero)', () => {
  const t = mk(); const a = addAcc(t); anchor(t, a, '2026-10-01', 500); anchor(t, a, '2026-11-01', 800); anchor(t, a, '2026-12-01', 1000);
  rec(t, a, 'out-parcial.ofx', [['2026-10-25', -50, 'SO O FINAL DE OUTUBRO']]); // 1 de outubro a 25 sem nenhum arquivo
  const c = cov(t, a); const [i1, i2] = c.intervals;
  assert.equal(i1.status, 'parcial'); assert.equal(i1.diff_cents, 30000 + 5000); assert.ok(c.alerts.some((x) => x.code === 'parcial' && x.to === '2026-11-01'));
  assert.equal(i2.status, 'sem_cobertura'); assert.equal(i2.diff_cents, null, 'desconhecido nunca é zero'); assert.equal(i2.movements_cents, null); assert.equal(i2.anchor_change_cents, 20000);
  assert.equal(c.status, 'parcial', 'a conta fica no pior estado dos intervalos'); assert.equal(c.counts.sem_cobertura, 1); assert.equal(c.counts.parcial, 1);
  assert.equal(Cov.compute(t.db).status, 'parcial');
});

test('sem âncoras suficientes ou sem ledger: sem_cobertura com alerta, nunca completa', () => {
  const t = mk(); const a = addAcc(t); anchor(t, a, '2026-11-01', 500);
  let c = cov(t, a); assert.equal(c.status, 'sem_cobertura'); assert.equal(c.anchors, 1); assert.ok(c.alerts.some((x) => x.code === 'ancoras_insuficientes')); assert.equal(c.intervals.length, 0);
  t.db.exec('DROP TABLE IF EXISTS bank_movement_sources; DROP TABLE IF EXISTS bank_movements'); // banco ainda sem o ledger
  c = cov(t, a); assert.equal(c.status, 'sem_cobertura'); assert.equal(c.movement_count, 0); assert.equal(c.movement_range, null);
});

test('integração: extrato importado e vinculado fecha (OFX com saldo = âncora); arquivo sem linhas aparece como arquivo_sem_movimentos; reprocessar é idempotente', () => {
  const t = mk(); const a = addAcc(t);
  t.write('a1.ofx', bank({ bal: '500.00', dtasof: '20261101', rows: [] })); t.sync(); // com uma única conta livre o vínculo é automático; senão cairia na revisão
  const rv = one(t.db, "SELECT id FROM import_reviews WHERE status='pendente'"); if (rv) assert.equal(t.imp.resolveReview(rv.id, { account_id: a }).ok, true);
  t.write('a2.ofx', bank({ bal: '1100.00', dtasof: '20261130', rows: [['20261105', 1000, 'Pix - Recebido', 'ENTRADA'], ['20261110', -100, 'Pix - Enviado', 'SAIDA A'], ['20261120', -300, 'Pix - Enviado', 'SAIDA B']] })); t.sync();
  let c = cov(t, a); assert.equal(c.status, 'completa'); assert.equal(c.intervals[0].diff_cents, 0);
  assert.deepEqual(c.files_without_movements, ['a1.ofx']); assert.ok(c.alerts.some((x) => x.code === 'arquivo_sem_movimentos' && x.files.includes('a1.ofx')));
  const s1 = JSON.stringify(Cov.compute(t.db)); t.imp.reprocessMovements(); t.imp.reprocessMovements(); assert.equal(JSON.stringify(Cov.compute(t.db)), s1);
});
