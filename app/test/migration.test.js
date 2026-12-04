'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const DB = require('../db');
const L = require('../lib');
const { createImporter } = require('../importer');
const { mkTmp, OFX, CSV } = require('./helpers');

const V1 = fs.readFileSync(path.join(__dirname, 'fixtures', 'v1-schema.sql'), 'utf8');

function buildV1(dir, inbox) {
  const file = path.join(dir, 'contas.sqlite');
  const db = new DatabaseSync(file); db.exec(V1);
  const elo = L.parseOFX(fs.readFileSync(path.join(inbox, 'OUROCARD_ELO_X-Dez.ofx'), 'latin1'), 'OUROCARD_ELO_X-Dez.ofx');
  const ins = db.prepare(`INSERT INTO tx(uid,source,date,charge_date,month,descr,base,amount,kind,category,cat_manual,modality,inst_n,inst_total,inst_key,projected,manual,ignored,file,note)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const row = (o) => ins.run(o.uid, o.source, o.date || '2026-11-02', o.date || '2026-11-02', o.month || '2026-11', o.descr, o.base || o.descr, o.amount || 10, 'despesa', o.cat || 'Outros', o.cm || 0, 'Crédito à vista',
    o.n ?? null, o.t ?? null, o.key ?? null, o.proj || 0, o.manual || 0, o.ign || 0, o.file ?? null, o.note ?? null);
  row({ uid: 'v1-uid-errado', source: 'Nubank', date: '2026-11-02', descr: 'Stream Fulano*Streampar - Parcela 9/12', amount: 90, cat: 'Saúde', cm: 1, file: 'Nubank_2026-12-09.csv' }); // uid/valor errados do v1
  row({ uid: elo.rows[0].uid, source: 'Ourocard Elo', date: elo.rows[0].date, descr: elo.rows[0].desc, amount: 50, ign: 1, file: 'OUROCARD_ELO_X-Dez.ofx' });
  row({ uid: 'manual|abc', source: 'Manual', date: '2026-10-05', descr: 'Sofá - Parcela 1/3', base: 'Sofá', n: 1, t: 3, manual: 1, key: 'Manual|SOFA', cat: 'Compras', cm: 1 });
  row({ uid: 'x|antigo', source: 'Ourocard Mastercard', descr: 'LOJA DO ARQUIVO PERDIDO', file: 'Antigo.ofx', month: '2026-09' });
  row({ uid: 'manual|print|MERCADO LIVRE|3', source: 'Nubank', descr: 'MERCADO LIVRE - Parcela 3/12', base: 'MERCADO LIVRE', n: 3, t: 12, manual: 1, amount: 100 });
  row({ uid: 'proj|Nubank|MERCADO LIVRE|4/12', source: 'Nubank', descr: 'MERCADO LIVRE (parcela 4/12 — projetada)', proj: 1, n: 4, t: 12, month: '2027-01' });
  row({ uid: 'proj|Manual|SOFA|2/3', source: 'Manual', descr: 'Sofá (parcela 2/3 — projetada)', proj: 1, n: 2, t: 3, month: '2026-11' });
  db.prepare("INSERT INTO users(username,salt,hash) VALUES('fulano','aa','bb')").run();
  db.prepare("INSERT INTO sessions VALUES('tok',1,99999999999999)").run();
  db.prepare("INSERT INTO incomes(descr,amount,recurring,day,start_month) VALUES('Salário',9000,1,5,'2026-01')").run();
  db.prepare("INSERT INTO settings VALUES('conj_total','7000'),('seed_print','1')").run();
  db.prepare("INSERT INTO rules(pattern,category,user) VALUES('PADARIA ZE','Supermercado',1)").run();
  db.prepare("INSERT INTO imports(file,mtime,size,source,rows,added) VALUES('Nubank_2026-12-09.csv',1,1,'Nubank',1,1)").run();
  db.close();
  return file;
}

test('migração v1 -> v2: backup, preservação, reimportação, arquivo ausente e idempotência', () => {
  const dir = mkTmp('mig'); const inbox = path.join(dir, 'inbox'); fs.mkdirSync(inbox);
  fs.writeFileSync(path.join(inbox, 'Nubank_2026-12-09.csv'), CSV([['2026-11-02', 'Stream Fulano*Streampar - Parcela 9/12', '11,90']]));
  fs.writeFileSync(path.join(inbox, 'OUROCARD_ELO_X-Dez.ofx'), OFX('6516000000002222', '20261210', [['20261101', '-50.00', 'PADARIA ZE          CURITIBA      BR'], ['20261102', '-20.00', 'OUTRA               CURITIBA      BR']]), 'latin1');
  const file = buildV1(dir, inbox);

  const boot = () => {
    const db = DB.openDb(file); const mig = DB.migrate(db, { dbPath: file, inboxDir: inbox });
    const imp = createImporter(db, inbox); imp.syncInbox(); imp.seedPrint(); imp.applyCarry();
    return { db, mig, imp };
  };
  let { db, mig } = boot();
  assert.equal(mig.migrated, true);
  assert.equal(path.basename(mig.backup), 'contas.backup-v1.sqlite');
  assert.ok(fs.existsSync(mig.backup));
  const bk = new DatabaseSync(mig.backup); // backup é o banco v1 intacto
  assert.equal(bk.prepare('SELECT COUNT(*) n FROM tx').get().n, 7);
  assert.ok(!bk.prepare("SELECT name FROM sqlite_master WHERE name='cards'").get()); bk.close();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 5);

  const one = (sql, ...a) => db.prepare(sql).get(...a);
  // preservado
  assert.equal(one('SELECT username FROM users').username, 'fulano');
  assert.equal(one('SELECT COUNT(*) n FROM sessions').n, 1);
  assert.equal(one('SELECT amount FROM incomes').amount, 9000);
  assert.equal(one("SELECT value FROM settings WHERE key='conj_total'").value, '7000');
  assert.equal(one("SELECT category FROM rules WHERE pattern='PADARIA ZE' AND user=1").category, 'Supermercado');
  assert.equal(one("SELECT descr,category,cat_manual,manual FROM tx WHERE uid='manual|abc'").cat_manual, 1);
  // reimportado com valor correto e categoria manual reaplicada por (source,date,descr)
  const nb = one("SELECT amount,category,cat_manual,month,due_date,card_id FROM tx WHERE descr LIKE 'Stream Fulano%' AND projected=0");
  assert.deepEqual([nb.amount, nb.category, nb.cat_manual, nb.month, nb.due_date], [11.9, 'Saúde', 1, '2026-12', '2026-12-09']);
  assert.ok(nb.card_id);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM tx WHERE descr LIKE 'Stream Fulano%' AND projected=0").get().n, 1);
  // ignorado reaplicado por uid
  assert.equal(one("SELECT ignored FROM tx WHERE descr LIKE 'PADARIA ZE%'").ignored, 1);
  // arquivo ausente: linhas mantidas e avisadas
  assert.ok(one("SELECT 1 x FROM tx WHERE uid='x|antigo'"));
  assert.equal(one("SELECT card_id FROM tx WHERE uid='x|antigo'").card_id, one("SELECT id FROM cards WHERE name='Ourocard Mastercard'").id);
  assert.deepEqual(mig.missing, [{ file: 'Antigo.ofx', rows: 1 }]);
  // print v1 virou Mercado Pago dez/2026 = 150,00 e projeções antigas foram refeitas
  assert.equal(one("SELECT COUNT(*) n FROM tx WHERE uid LIKE 'manual|print|%'").n, 0);
  assert.equal(one("SELECT ROUND(SUM(amount),2) s FROM tx WHERE month='2026-12' AND source='Mercado Pago'").s, 150);
  assert.equal(one("SELECT COUNT(*) n FROM tx WHERE source='Nubank' AND descr LIKE 'MERCADO LIVRE%'").n, 0);
  assert.equal(one("SELECT COUNT(*) n FROM tx WHERE uid='proj|Manual|SOFA|2/3'").n, 0);
  assert.equal(one("SELECT COUNT(*) n FROM tx WHERE descr LIKE 'Sofá%' AND projected=1").n, 2); // 2/3 e 3/3 regeneradas
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cards').get().n, 6);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='v1_carry'").get() === undefined);

  // segunda execução: idempotente
  const snap = () => JSON.stringify(db.prepare('SELECT uid,month,category,cat_manual,ignored,card_id,amount,projected FROM tx ORDER BY uid').all());
  const before = snap(); db.close();
  ({ db, mig } = boot());
  assert.equal(mig.migrated, false);
  assert.equal(snap(), before);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cards').get().n, 6);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM tx WHERE manual=1 AND uid LIKE 'manual|print2|%'").get().n, 2);
  db.close();
});

test('migração: banco novo não gera backup', () => {
  const dir = mkTmp('mig2'); const inbox = path.join(dir, 'inbox'); fs.mkdirSync(inbox);
  const fresh = path.join(dir, 'novo.sqlite'); const db = DB.openDb(fresh);
  const m = DB.migrate(db, { dbPath: fresh, inboxDir: inbox });
  assert.equal(m.backup, null); assert.equal(m.migrated, false); assert.equal(m.version, 5);
  assert.ok(!fs.existsSync(path.join(dir, 'contas.backup-v1.sqlite'))); db.close();
});

test('migração v2 -> v3: backup-v2 antes, contas/saldos criados, sem ressemear cartões, idempotente', () => {
  const dir = mkTmp('mig3'); const inbox = path.join(dir, 'inbox'); fs.mkdirSync(inbox);
  const file = path.join(dir, 'contas.sqlite');
  // monta um banco v2 de verdade: esquema atual menos o que a v3 acrescenta
  let db = DB.openDb(file); DB.migrate(db, { dbPath: file, inboxDir: inbox });
  db.exec('DROP TABLE accounts; DROP TABLE account_balances; DROP TABLE cash_marks; ALTER TABLE loans DROP COLUMN account_id; ALTER TABLE cards DROP COLUMN account_id; ALTER TABLE loan_payments DROP COLUMN paid_date;');
  db.exec("UPDATE cards SET name='Meu Visa' WHERE name='Ourocard Visa'; DELETE FROM cards WHERE name='Banco Beta Visa Gold'; PRAGMA user_version = 2");
  db.prepare("INSERT INTO users(username,salt,hash) VALUES('fulano','aa','bb')").run();
  const nCards = db.prepare('SELECT COUNT(*) n FROM cards').get().n;
  db.close();

  db = DB.openDb(file); const mig = DB.migrate(db, { dbPath: file, inboxDir: inbox });
  assert.equal(mig.migrated, true); assert.equal(mig.from, 2); assert.equal(path.basename(mig.backup), 'contas.backup-v2.sqlite');
  const bk = new DatabaseSync(mig.backup); // backup = banco v2 intacto (sem as tabelas novas)
  assert.ok(!bk.prepare("SELECT name FROM sqlite_master WHERE name='accounts'").get()); assert.equal(bk.prepare('PRAGMA user_version').get().user_version, 2); bk.close();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 5);
  for (const t of ['accounts', 'account_balances', 'cash_marks']) assert.ok(db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(t), t);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.ok(cols('loans').includes('account_id') && cols('cards').includes('account_id') && cols('loan_payments').includes('paid_date'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cards').get().n, nCards); // não ressemeou (renomeado/apagado continuam assim)
  assert.ok(db.prepare("SELECT 1 x FROM cards WHERE name='Meu Visa'").get()); assert.ok(!db.prepare("SELECT 1 x FROM cards WHERE name='Ourocard Visa'").get());
  assert.equal(db.prepare('SELECT COUNT(*) n FROM accounts').get().n, 0); // nada semeado: o saldo é informado pelo usuário
  assert.equal(db.prepare('SELECT username FROM users').get().username, 'fulano');
  const bkSize = fs.statSync(mig.backup).size; db.close();

  db = DB.openDb(file); const again = DB.migrate(db, { dbPath: file, inboxDir: inbox }); // idempotente: sem novo backup nem alteração
  assert.equal(again.migrated, false); assert.equal(again.backup, null); assert.equal(fs.statSync(mig.backup).size, bkSize);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cards').get().n, nCards); db.close();
});

test('migração v3 -> v4: backup-v3, categorias/recorrências criadas, datas do print corrigidas só se intactas, nada do v3 se perde, idempotente', () => {
  const dir = mkTmp('mig4'); const inbox = path.join(dir, 'inbox'); fs.mkdirSync(inbox);
  const file = path.join(dir, 'contas.sqlite');
  let db = DB.openDb(file); DB.migrate(db, { dbPath: file, inboxDir: inbox });
  require('../loans').seedLoan(db);
  const ins = db.prepare('INSERT INTO tx(uid,source,date,charge_date,month,due_date,descr,base,amount,kind,category,cat_manual,ignored,modality,manual) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  ins.run('manual|print2|3', 'Mercado Pago', '2026-12-02', '2026-12-14', '2026-12', '2026-12-14', 'MERCADO LIVRE - Parcela 3/12', 'MERCADO LIVRE', 100, 'despesa', 'Compras', 0, 0, 'Parcelado', 1);
  ins.run('manual|print2|9', 'Mercado Pago', '2026-07-01', '2026-12-14', '2026-12', '2026-12-14', 'MERCADO LIVRE - Parcela 9/12', 'MERCADO LIVRE', 50, 'despesa', 'Compras', 0, 0, 'Parcelado', 1); // data já editada pelo usuário
  ins.run('x|manual', 'Nubank', '2026-11-20', '2026-12-09', '2026-12', '2026-12-09', 'LOJA', 'LOJA', 10, 'despesa', 'Saúde', 1, 0, 'Crédito à vista', 0);
  ins.run('x|ign', 'Nubank', '2026-11-21', '2026-12-09', '2026-12', '2026-12-09', 'IGNORADA', 'IGNORADA', 5, 'despesa', 'Outros', 0, 1, 'Crédito à vista', 0);
  db.prepare("INSERT INTO incomes(descr,amount,recurring,day,start_month,category,weekend_rule,to_joint) VALUES('Salário',8000,1,5,'2026-12','Salário','prev_business',0)").run();
  const acc = db.prepare("INSERT INTO accounts(name,active) VALUES('Banco do Brasil',1)").run().lastInsertRowid;
  db.prepare('INSERT INTO account_balances(account_id,date,balance) VALUES(?,?,?)').run(acc, '2026-12-02', 1234.56);
  db.prepare("INSERT INTO cash_marks(key,paid_date,include_today) VALUES('fatura:1:2026-12','2026-12-01',0)").run();
  db.prepare("INSERT INTO settings(key,value) VALUES('conj_rule','salary_day'),('seed_print_v2','1')").run();
  db.prepare("UPDATE cards SET name='Meu Visa', limit_group_id=(SELECT id FROM limit_groups LIMIT 1), used_reported=1234.5, reported_at='2026-12-01', account_id=? WHERE name='Ourocard Visa'").run(acc);
  db.prepare("UPDATE limit_groups SET external_used=12000, external_note='teste' WHERE id=(SELECT id FROM limit_groups LIMIT 1)").run();
  const snap = () => ({
    incomes: db.prepare('SELECT * FROM incomes ORDER BY id').all(), accounts: db.prepare('SELECT * FROM accounts ORDER BY id').all(), balances: db.prepare('SELECT * FROM account_balances ORDER BY id').all(),
    cards: db.prepare('SELECT * FROM cards ORDER BY id').all(), groups: db.prepare('SELECT * FROM limit_groups ORDER BY id').all(), loans: db.prepare('SELECT * FROM loans ORDER BY id').all(),
    marks: db.prepare('SELECT * FROM cash_marks').all(), settings: db.prepare("SELECT key,value FROM settings WHERE key IN ('conj_rule','seed_loan_v1') ORDER BY key").all(),
    manual: db.prepare("SELECT uid,category,cat_manual,ignored FROM tx WHERE uid IN ('x|manual','x|ign') ORDER BY uid").all(),
  });
  const before = JSON.parse(JSON.stringify(snap(), (k, v) => (typeof v === 'bigint' ? Number(v) : v)));
  assert.ok(before.cards.some((c) => c.name === 'Meu Visa' && c.used_reported === 1234.5) && before.loans.length >= 1 && before.groups[0].external_used === 12000);
  // volta ao estado v3: sem as tabelas da v4
  db.exec('DROP TABLE categories; DROP TABLE recurrences; DROP TABLE rec_links; PRAGMA user_version = 3');
  db.exec("DELETE FROM settings WHERE key IN ('seed_categories_v1','seed_recurrences_v1','seed_print_v3')");
  const nCards = db.prepare('SELECT COUNT(*) n FROM cards').get().n; db.close();

  db = DB.openDb(file); const mig = DB.migrate(db, { dbPath: file, inboxDir: inbox });
  assert.equal(mig.migrated, true); assert.equal(mig.from, 3); assert.equal(path.basename(mig.backup), 'contas.backup-v3.sqlite');
  const bk = new DatabaseSync(mig.backup); assert.ok(!bk.prepare("SELECT name FROM sqlite_master WHERE name='categories'").get()); assert.equal(bk.prepare('PRAGMA user_version').get().user_version, 3); bk.close();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 5);
  for (const t of ['categories', 'recurrences', 'rec_links']) assert.ok(db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(t), t);
  const after = JSON.parse(JSON.stringify(snap(), (k, v) => (typeof v === 'bigint' ? Number(v) : v)));
  assert.deepEqual(after, before, 'receitas, contas, saldos, cartões, limites, empréstimos, marcações e categorias manuais intactos');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cards').get().n, nCards);
  for (const n of ['Delivery', 'Restaurantes/bares', 'Padaria/café', 'Assinaturas', 'Serviços digitais avulsos', 'Combustível', 'Manutenção do carro']) assert.ok(db.prepare('SELECT 1 x FROM categories WHERE name=?').get(n), n);
  assert.equal(db.prepare("SELECT p.name FROM categories c JOIN categories p ON p.id=c.parent_id WHERE c.name='Delivery'").get().name, 'Alimentação fora');
  // datas do print: só a ainda não editada muda; fatura e vencimento ficam
  const p3 = db.prepare("SELECT date,month,due_date,charge_date FROM tx WHERE uid='manual|print2|3'").get(), p9 = db.prepare("SELECT date,month,due_date FROM tx WHERE uid='manual|print2|9'").get();
  assert.deepEqual({ ...p3 }, { date: '2026-09-20', month: '2026-12', due_date: '2026-12-14', charge_date: '2026-12-14' });
  assert.deepEqual({ ...p9 }, { date: '2026-07-01', month: '2026-12', due_date: '2026-12-14' });
  db.close();

  db = DB.openDb(file); const again = DB.migrate(db, { dbPath: file, inboxDir: inbox }); // idempotente
  assert.equal(again.migrated, false); assert.equal(again.backup, null);
  assert.equal(db.prepare("SELECT date FROM tx WHERE uid='manual|print2|3'").get().date, '2026-09-20');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM categories').get().n, new Set(db.prepare('SELECT name FROM categories').all().map((c) => c.name.toLowerCase())).size); db.close();
});
