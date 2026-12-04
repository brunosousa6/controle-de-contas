'use strict';
// 3.4: auditoria de paridade e ensaio da migração REAL -> centavos, em bancos SINTÉTICOS (nunca o banco real). Só contagens/diferenças em centavos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { mk, mkTmp } = require('./helpers');
const A = require('../moneymigration');

const addTx = (db, uid, month, amount, kind = 'despesa') => db.prepare("INSERT INTO tx(uid,source,date,charge_date,month,descr,base,amount,kind,category,modality) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
  .run(uid, 'Teste', `${month}-10`, `${month}-10`, month, 'COMPRA SINTETICA', 'COMPRA SINTETICA', amount, kind, 'Outros', 'À vista');

function limpo() {
  const { db } = mk();
  for (let i = 0; i < 40; i++) addTx(db, `l${i}`, i % 2 ? '2026-11' : '2026-12', 10 + i * 0.37 + (i % 3 ? 0.01 : 0));
  addTx(db, 'e1', '2026-12', 5.55, 'estorno');
  db.prepare("INSERT INTO loans(name,principal,installment,total_n,first_due,due_day,contract_total) VALUES('Sint',1000,100.1,10,'2026-12-31',31,1001)").run();
  db.prepare("INSERT INTO loan_payments(loan_id,n,due_date,amount) VALUES(1,1,'2026-12-31',100.1)").run();
  return db;
}
function ruidoso() {
  const db = limpo();
  addTx(db, 'r1', '2026-12', 10.005); addTx(db, 'r2', '2026-12', 20.004); addTx(db, 'r3', '2026-11', 0.1 + 0.2 + 1 / 3);
  db.prepare("UPDATE loans SET installment=33.335, principal=1000.0049").run();
  db.prepare("INSERT INTO account_balances(account_id,date,balance) VALUES(1,'2026-12-01',1234.5678)").run();
  return db;
}

test('auditDb: banco limpo = sem ruído, paridade OK; só contagens (nenhum valor no resultado)', () => {
  const r = A.auditDb(limpo());
  assert.equal(r.summary.noisy, 0); assert.equal(r.summary.nonNumeric, 0); assert.equal(r.summary.diffMonths, 0); assert.equal(r.summary.parity, true);
  const tx = r.columns.find((c) => c.table === 'tx' && c.column === 'amount');
  assert.equal(tx.values, 41); assert.equal(tx.noisy, 0); assert.equal(tx.months, 2);
  assert.ok(r.tables.tx.signed && r.tables.tx.signed.diffMonths === 0);
  // o resultado nunca carrega valores: só números de contagem/diferença e nomes de tabela/coluna
  const txt = JSON.stringify(r); assert.ok(!/COMPRA SINTETICA/.test(txt));
});

test('auditDb: conta valores com ruído e valores não numéricos injetados', () => {
  const db = ruidoso();
  db.exec("UPDATE incomes SET amount=amount WHERE 0"); db.prepare("INSERT INTO incomes(descr,amount,recurring) VALUES('x',1,0)").run();
  db.exec("UPDATE incomes SET amount='abc' WHERE descr='x'"); // REAL aceita TEXT: deve ser contado à parte
  const r = A.auditDb(db);
  assert.equal(r.columns.find((c) => c.table === 'tx' && c.column === 'amount').noisy, 3);
  assert.equal(r.columns.find((c) => c.table === 'loans' && c.column === 'installment').noisy, 1);
  assert.equal(r.columns.find((c) => c.table === 'loans' && c.column === 'principal').noisy, 1);
  assert.equal(r.columns.find((c) => c.table === 'account_balances' && c.column === 'balance').noisy, 1);
  assert.equal(r.columns.find((c) => c.table === 'incomes' && c.column === 'amount').nonNumeric, 1);
  assert.equal(r.summary.parity, false); assert.ok(r.summary.noisy >= 6);
  assert.ok(r.columns.find((c) => c.table === 'tx' && c.column === 'amount').maxNoiseCents > 0);
});

test('compareMonths: detecta diferença entre soma em float e soma em centavos (e só nela)', () => {
  const ok = A.compareMonths([{ v: 10.5, m: '2026-12', s: 1 }, { v: 0.25, m: '2026-12', s: 1 }]);
  assert.deepEqual(ok, { months: 1, diffMonths: 0, maxAbsDiffCents: 0, netDiffCents: 0 });
  // 0,005 três vezes: float soma 0,015 -> 2 centavos; centavos individuais 1+1+1 = 3 centavos (cada 0,005 arredonda para 1)
  const d = A.compareMonths([{ v: 0.005, m: '2026-12', s: 1 }, { v: 0.005, m: '2026-12', s: 1 }, { v: 0.005, m: '2026-12', s: 1 }]);
  assert.equal(d.diffMonths, 1); assert.equal(d.maxAbsDiffCents, 1); assert.equal(d.netDiffCents, -1);
});

test('dryRunCentsMigration: banco limpo converte para uma cópia e confere (ok e clean); origem intacta e cópia apagada', () => {
  const dir = mkTmp('dry'); const file = path.join(dir, 'src.sqlite');
  const src = new DatabaseSync(file);
  const { db: base } = mk(); base.exec(`VACUUM INTO '${path.join(dir, 'seed.sqlite').replace(/'/g, "''")}'`);
  src.close(); fs.copyFileSync(path.join(dir, 'seed.sqlite'), file);
  const s = new DatabaseSync(file); for (let i = 0; i < 30; i++) addTx(s, `d${i}`, i % 2 ? '2026-11' : '2026-12', 12.34 + i); addTx(s, 'dr', '2026-12', 7.77, 'estorno');
  const before = s.prepare('SELECT COUNT(*) n, SUM(amount) t FROM tx').get(); const cols = s.prepare('PRAGMA table_info(tx)').all().length;
  const tmp = mkTmp('dry-tmp');
  const r = A.dryRunCentsMigration(s, { tmpDir: tmp });
  assert.equal(r.ok, true); assert.equal(r.clean, true); assert.ok(r.converted >= 31);
  assert.equal(r.tables.tx.diffMonths, 0); assert.equal(r.tables.tx.roundtripMismatch, 0);
  assert.deepEqual(s.prepare('SELECT COUNT(*) n, SUM(amount) t FROM tx').get(), before, 'origem intacta');
  assert.equal(s.prepare('PRAGMA table_info(tx)').all().length, cols, 'sem coluna nova na origem');
  assert.deepEqual(fs.readdirSync(tmp), [], 'a cópia temporária foi apagada');
  s.close();
});

test('dryRunCentsMigration: ruído e texto em coluna REAL derrubam "clean" (e a cópia continua sendo apagada)', () => {
  const db = ruidoso(); const tmp = mkTmp('dry-tmp2');
  const r = A.dryRunCentsMigration(db, { tmpDir: tmp });
  assert.equal(r.clean, false); assert.ok(r.tables.tx.noisy >= 3);
  assert.deepEqual(fs.readdirSync(tmp), []);
  // várias somas de meio-centavo no mesmo mês: a paridade por mês falha (soma float x soma de centavos individuais)
  const d2 = limpo(); for (let i = 0; i < 3; i++) addTx(d2, `h${i}`, '2027-01', 0.005);
  const r2 = A.dryRunCentsMigration(d2, { tmpDir: tmp }); assert.equal(r2.ok, false); assert.ok(r2.tables.tx.diffMonths >= 1);
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test('scripts/money-audit.js: só leitura, só contagens; recusa arquivo inexistente sem criá-lo', () => {
  const dir = mkTmp('audit-cli'); const file = path.join(dir, 'sint.sqlite');
  const { db } = mk(); for (let i = 0; i < 5; i++) addTx(db, `c${i}`, '2026-12', 10.5 + i); addTx(db, 'cn', '2026-12', 3.333);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const sizeBefore = fs.statSync(file).size, mtime = fs.statSync(file).mtimeMs;
  const run = (...a) => spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'money-audit.js'), ...a], { encoding: 'utf8', env: { ...process.env, DB_PATH: '' } });
  const ok = run(file, '--dry-run');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /tx\.amount \| 6 \| 0 \| 0 \| 1 \| /); // 6 linhas, 0 nulos, 0 não numéricos, 1 com ruído, depois a coluna de meses
  assert.match(ok.stdout, /RESUMO:.*paridade ATENÇÃO/); assert.match(ok.stdout, /ENSAIO:/);
  assert.ok(!/COMPRA SINTETICA|3\.333|10\.5/.test(ok.stdout), 'nenhum valor/descrição impresso');
  assert.equal(run(file, '--strict').status, 3, '--strict sai com 3 quando há ruído');
  assert.equal(fs.statSync(file).size, sizeBefore); assert.equal(fs.statSync(file).mtimeMs, mtime, 'o banco auditado não foi tocado');
  const ghost = path.join(dir, 'nao-existe.sqlite'); const bad = run(ghost);
  assert.equal(bad.status, 1); assert.ok(!fs.existsSync(ghost), 'não cria o arquivo');
  assert.ok(fs.readdirSync(os.tmpdir()).every((n) => !/^contas-dryrun-/.test(n) || !fs.existsSync(path.join(os.tmpdir(), n, 'copia.sqlite'))), 'nenhuma cópia temporária sobra');
});
