'use strict';
// 3.2: extrato de conta x conta cadastrada por ORIGEM (banco/agência/conta), sem fallback silencioso. Tudo sintético.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mk, mkTmp } = require('./helpers');
const { bank, one, all } = require('./recon-helpers');
const L = require('../lib');
const DB = require('../db');
const { createImporter } = require('../importer');

const addAcc = (t, n) => Number(t.db.prepare('INSERT INTO accounts(name,active) VALUES(?,1)').run(n).lastInsertRowid);
const bal = (t, id) => all(t.db, 'SELECT date,balance,source FROM account_balances WHERE account_id=? ORDER BY date', id);

test('parseOFX: identifica banco/agência/conta/moeda sem mudar o uid das linhas', () => {
  const p = L.parseOFX(bank({ acct: '98765-4', rows: [['20261201', -10, 'Pix - Enviado', 'x']] }), 'e.ofx');
  assert.deepEqual({ ...p.bankOrigin }, { bankId: '001', branchId: '0001', acctId: '98765-4', org: 'Banco Teste', curdef: 'BRL' });
  assert.match(p.acct, /^98765-4/); // `acct` (entra no uid de cada linha) segue como antes
  assert.equal(L.parseOFX(bank({ acct: null }), 'e.ofx').bankOrigin.acctId, '');
});

test('V05: origem desconhecida com 2 contas vai para a revisão, sem alterar saldo; vincular reprocessa e depois entra sozinho', () => {
  const t = mk({ files: { 'ext1.ofx': bank({ acct: '22222-2', bal: '500.00' }) } });
  const a = addAcc(t, 'Conta A'); const b = addAcc(t, 'Conta B');
  t.db.prepare("INSERT INTO settings(key,value) VALUES('primary_account_id',?)").run(String(a)); // a conta principal NÃO é fallback
  const r = t.sync().find((x) => x.file === 'ext1.ofx');
  assert.equal(r.status, 'revisao'); assert.equal(r.code, 'origem_desconhecida');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_balances').n, 0);
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM imports').n, 0);
  const rv = one(t.db, "SELECT * FROM import_reviews WHERE status='pendente'");
  assert.ok(rv && rv.origin); assert.ok(!rv.origin.includes('22222'), 'o número da conta nunca é gravado'); assert.match(rv.origin, /••••/);
  assert.deepEqual(t.sync(), [], 'arquivo na fila não é relido a cada sincronização');
  const x = t.imp.resolveReview(rv.id, { account_id: b });
  assert.equal(x.ok, true); assert.equal(x.results[0].account_id, b);
  assert.deepEqual(bal(t, b), [{ date: '2026-12-03', balance: 500, source: 'ext1.ofx' }]); assert.deepEqual(bal(t, a), []);
  assert.equal(one(t.db, 'SELECT status FROM import_reviews').status, 'resolvida');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_origins WHERE account_id=?', b).n, 1);
  t.write('ext2.ofx', bank({ acct: '22222-2', dtasof: '20261203', bal: '700.00' })); // mesma origem: vai sozinho para a conta vinculada
  const r2 = t.sync().find((y) => y.file === 'ext2.ofx'); assert.equal(r2.account_id, b); assert.equal(r2.link, 'vinculada');
});

test('V05: identidade ausente, moeda diferente de BRL e data futura vão para a revisão sem tocar em nada', () => {
  const t = mk({ files: { 'sem.ofx': bank({ acct: null }), 'usd.ofx': bank({ cur: 'USD' }), 'fut.ofx': bank({ dtasof: '20261210' }) } });
  addAcc(t, 'Conta A');
  const rs = Object.fromEntries(t.sync().map((r) => [r.file, r]));
  assert.equal(rs['sem.ofx'].code, 'sem_identificacao'); assert.equal(rs['usd.ofx'].code, 'moeda'); assert.equal(rs['fut.ofx'].code, 'data_futura');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_balances').n, 0); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_origins').n, 0);
  const id = one(t.db, "SELECT id FROM import_reviews WHERE file='usd.ofx'").id;
  assert.equal(t.imp.resolveReview(id, { account_id: 1 }).status, 409, 'moeda não se resolve vinculando');
  assert.equal(t.imp.dismissReview(id).ok, true); assert.deepEqual(t.sync(), []);
});

test('primeira importação com uma conta vincula sozinho; origem nova depois NÃO cai na conta principal', () => {
  const t = mk({ files: { 'p1.ofx': bank({ acct: '11111-1', bal: '100.00' }) } });
  const a = addAcc(t, 'Conta A');
  const r = t.sync().find((x) => x.file === 'p1.ofx'); assert.equal(r.link, 'primeira'); assert.equal(r.account_id, a);
  const o = all(t.db, 'SELECT bank_id,branch_id,acct_mask,acct_hash FROM account_origins')[0];
  assert.equal(o.bank_id, '001'); assert.match(o.acct_mask, /^••••/); assert.ok(!o.acct_mask.includes('11111-1')); assert.equal(o.acct_hash.length, 32);
  addAcc(t, 'Conta B'); t.write('p2.ofx', bank({ acct: '33333-3', bal: '999.00' }));
  assert.equal(t.sync().find((x) => x.file === 'p2.ofx').status, 'revisao');
  assert.deepEqual(bal(t, a).map((x) => x.balance), [100]);
});

test('V04: duas contas do mesmo banco com extratos sobrepostos: conta certa, linhas únicas, saldos preservados', () => {
  const rows = [['20261201', -33.33, 'Pix - Enviado', '01/12 08:00 PADARIA TESTE'], ['20261202', 250, 'Pix - Recebido', '02/12 09:00 CLIENTE TESTE']];
  const t = mk({ files: { 'a-nov-dez.ofx': bank({ acct: '11111-1', bal: '100.00', dtasof: '20261203', rows }), 'b-dez.ofx': bank({ acct: '22222-2', bal: '900.00', dtasof: '20261203', rows }) } });
  const a = addAcc(t, 'Conta A'); const b = addAcc(t, 'Conta B');
  for (const r of t.sync().filter((x) => x.status === 'revisao')) { const f = r.file; t.imp.resolveReview(r.review_id, { account_id: f.startsWith('a-') ? a : b }); }
  assert.deepEqual(bal(t, a).map((x) => x.balance), [100]); assert.deepEqual(bal(t, b).map((x) => x.balance), [900]);
  // extrato retroativo e sobreposto da conta A (período menor, saldo de uma data anterior): vai para A, não duplica linhas e não troca o saldo mais recente
  t.write('a-sobreposto.ofx', bank({ acct: '11111-1', bal: '60.00', dtasof: '20261202', rows: rows.slice(0, 1) }));
  const r = t.sync().find((x) => x.file === 'a-sobreposto.ofx'); assert.equal(r.account_id, a);
  assert.deepEqual(bal(t, a).map((x) => [x.date, x.balance]), [['2026-12-02', 60], ['2026-12-03', 100]]); assert.deepEqual(bal(t, b).map((x) => x.balance), [900]);
  const items = all(t.db, 'SELECT row_uid,account_id FROM recon_items');
  assert.equal(items.length, 4, '2 linhas x 2 contas; a repetida do arquivo sobreposto não duplica'); assert.equal(new Set(items.map((i) => i.row_uid)).size, 4);
  assert.equal(items.filter((i) => i.account_id === a).length, 2); assert.equal(items.filter((i) => i.account_id === b).length, 2);
});

test('política de conflito na mesma data: o extrato troca saldo legado (guardando o anterior) mas nunca um saldo informado na tela', () => {
  const t = mk({ files: { 'c1.ofx': bank({ bal: '300.00', dtasof: '20261203' }) } });
  const a = addAcc(t, 'Conta A');
  t.db.prepare("INSERT INTO account_balances(account_id,date,balance) VALUES(?,'2026-12-03',250)").run(a); // legado (sem source)
  const r = t.sync().find((x) => x.file === 'c1.ofx'); assert.equal(r.balanceConflict, undefined);
  assert.deepEqual(all(t.db, 'SELECT balance,source,prev_balance FROM account_balances'), [{ balance: 300, source: 'c1.ofx', prev_balance: 250 }]);
  const Acc = require('../accounts'); Acc.addBalance(t.db, a, { balance: 310, date: '2026-12-03' }, '2026-12-03'); // informado na tela => manual
  t.write('c2.ofx', bank({ bal: '320.00', dtasof: '20261203' }));
  const r2 = t.sync().find((x) => x.file === 'c2.ofx'); assert.deepEqual({ ...r2.balanceConflict }, { date: '2026-12-03', kept: 310, statement: 320 });
  assert.equal(one(t.db, 'SELECT balance FROM account_balances').balance, 310);
});

// ---- migração: banco com a forma do v5 (sem as tabelas/colunas da Fase 1)
function v5Shape(dir) {
  const file = path.join(dir, 'c.sqlite'); const db = DB.openDb(file); DB.migrate(db, { dbPath: file, inboxDir: dir });
  db.exec('DROP TABLE account_origins; DROP TABLE import_reviews; DROP TABLE recon_items; DROP INDEX IF EXISTS ix_recon_state;');
  for (const [tb, cols] of [['imports', ['account_id', 'origin_id', 'recon_error']], ['account_balances', ['source', 'prev_balance']], ['auto_marks', ['by_user']]]) for (const c of cols) db.exec(`ALTER TABLE ${tb} DROP COLUMN ${c}`);
  db.exec('PRAGMA user_version = 5');
  return { db, file };
}
function upgradeScenario(nAccounts) {
  const dir = mkTmp('mig'); const inbox = path.join(dir, 'inbox'); fs.mkdirSync(inbox);
  const f = 'Extrato conta corrente - 122026.ofx'; fs.writeFileSync(path.join(inbox, f), bank({ acct: '55555-5', bal: '1234.56', dtasof: '20261201' }), 'latin1');
  const { db, file } = v5Shape(dir);
  db.prepare("INSERT INTO accounts(name,active) VALUES('Conta A',1)").run(); if (nAccounts > 1) db.prepare("INSERT INTO accounts(name,active) VALUES('Conta B',1)").run();
  db.prepare("INSERT INTO account_balances(account_id,date,balance) VALUES(1,'2026-12-01',1234.56)").run();
  const st = fs.statSync(path.join(inbox, f));
  db.prepare("INSERT INTO imports(file,mtime,size,source,rows,added,balance,balance_date,at,card_id) VALUES(?,?,?,'Extrato Conta A',0,0,1234.56,'2026-12-01',datetime('now'),NULL)").run(f, st.mtimeMs | 0, st.size);
  return { dir, inbox, db, file, f };
}
test('migração v5 -> Fase 1: aditiva e idempotente, com backup v5, preservando contas, saldos e importações', () => {
  const s = upgradeScenario(1);
  const m = DB.migrate(s.db, { dbPath: s.file, inboxDir: s.inbox });
  assert.equal(m.version, 5); assert.ok(fs.existsSync(path.join(s.dir, 'contas.backup-v5.sqlite')), 'backup do v5 antes de criar as tabelas');
  for (const tb of ['account_origins', 'import_reviews', 'recon_items']) assert.ok(one(s.db, "SELECT 1 x FROM sqlite_master WHERE name=?", tb), tb);
  const cols = (tb) => all(s.db, `PRAGMA table_info(${tb})`).map((c) => c.name);
  assert.ok(['account_id', 'origin_id', 'recon_error'].every((c) => cols('imports').includes(c))); assert.ok(cols('account_balances').includes('source')); assert.ok(cols('auto_marks').includes('by_user'));
  assert.deepEqual(all(s.db, 'SELECT account_id,date,balance,source FROM account_balances'), [{ account_id: 1, date: '2026-12-01', balance: 1234.56, source: null }]);
  assert.equal(one(s.db, 'SELECT COUNT(*) n FROM imports').n, 1);
  DB.migrate(s.db, { dbPath: s.file, inboxDir: s.inbox }); // idempotente
  assert.equal(one(s.db, 'PRAGMA user_version').user_version, 5);
});
test('atualização: extrato já importado antes do vínculo é relido UMA vez e vincula sozinho se for inequívoco (1 conta, nenhuma origem)', () => {
  const s = upgradeScenario(1); DB.migrate(s.db, { dbPath: s.file, inboxDir: s.inbox });
  const imp = createImporter(s.db, s.inbox);
  const r = imp.syncInbox().filter((x) => x.file === s.f); assert.equal(r.length, 1); assert.equal(r[0].link, 'primeira');
  assert.equal(one(s.db, 'SELECT COUNT(*) n FROM account_origins WHERE account_id=1').n, 1);
  assert.ok(one(s.db, 'SELECT origin_id FROM imports WHERE file=?', s.f).origin_id);
  assert.deepEqual(all(s.db, 'SELECT balance,source FROM account_balances'), [{ balance: 1234.56, source: s.f }]);
  assert.deepEqual(imp.syncInbox().filter((x) => x.file === s.f), [], 'na sincronização seguinte não relê');
});
test('atualização ambígua (2 contas ativas): não vincula nem altera nada; vai para a fila e o saldo antigo fica como estava', () => {
  const s = upgradeScenario(2); DB.migrate(s.db, { dbPath: s.file, inboxDir: s.inbox });
  const imp = createImporter(s.db, s.inbox);
  const r = imp.syncInbox().find((x) => x.file === s.f); assert.equal(r.status, 'revisao');
  assert.equal(one(s.db, 'SELECT COUNT(*) n FROM account_origins').n, 0);
  assert.deepEqual(all(s.db, 'SELECT account_id,balance FROM account_balances'), [{ account_id: 1, balance: 1234.56 }]);
  assert.equal(one(s.db, 'SELECT origin_id FROM imports WHERE file=?', s.f).origin_id, null);
  assert.deepEqual(imp.syncInbox(), [], 'a fila não relê a cada sincronização');
});

test('desvincular origem: a próxima importação volta a pedir vínculo (conta com origem é arquivada, não apagada)', () => {
  const t = mk({ files: { 'u1.ofx': bank({}) } }); const a = addAcc(t, 'Conta A'); t.sync();
  const Origins = require('../origins'); const o = one(t.db, 'SELECT id FROM account_origins').id;
  const Acc = require('../accounts'); const rm = Acc.removeAccount(t.db, a); assert.equal(rm.archived, true);
  assert.equal(Origins.unlink(t.db, a, o).ok, true); assert.equal(Origins.unlink(t.db, a, o).status, 404);
  t.write('u2.ofx', bank({ bal: '5.00' })); assert.equal(t.sync().find((x) => x.file === 'u2.ofx').status, 'revisao');
});

test('lote com 2 origens distintas e 1 conta: nenhuma vincula sozinha (a ordem dos arquivos não decide); depois, origem pendente diferente também bloqueia', () => {
  const t = mk({ files: { 'a.ofx': bank({ acct: '11111-1', bal: '10.00' }), 'b.ofx': bank({ acct: '22222-2', bal: '20.00' }) } });
  addAcc(t, 'Conta A');
  const rs = t.sync().filter((x) => x.bank); assert.deepEqual(rs.map((r) => r.status), ['revisao', 'revisao']);
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_origins').n, 0); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_balances').n, 0);
  t.write('c.ofx', bank({ acct: '11111-1', bal: '30.00' })); assert.equal(t.sync().find((x) => x.file === 'c.ofx').status, 'revisao', 'há origem diferente pendente na fila');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_origins').n, 0);
});

test('conta vinculada arquivada: a revisão (conta_arquivada) se resolve apontando a origem para outra conta', () => {
  const t = mk({ files: { 'x1.ofx': bank({ bal: '10.00' }) } }); const a = addAcc(t, 'Conta A'); t.sync();
  require('../accounts').removeAccount(t.db, a); const b = addAcc(t, 'Conta B');
  t.write('x2.ofx', bank({ bal: '77.00', dtasof: '20261203' }));
  const r = t.sync().find((x) => x.file === 'x2.ofx'); assert.equal(r.code, 'conta_arquivada');
  const x = t.imp.resolveReview(r.review_id, { account_id: b }); assert.equal(x.ok, true);
  assert.deepEqual(bal(t, b).map((y) => y.balance), [77]); assert.equal(one(t.db, 'SELECT account_id FROM account_origins').account_id, b);
  const c = addAcc(t, 'Conta C'); t.write('x3.ofx', bank({ bal: '5.00', dtasof: '20261202' })); const r3 = t.sync().find((y) => y.file === 'x3.ofx'); assert.equal(r3.account_id, b);
  assert.ok(c);
});
