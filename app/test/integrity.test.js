'use strict';
// 3.4: verificação de integridade (referências órfãs sem FOREIGN KEY), índices idempotentes e rota autenticada /api/integrity. Só dados sintéticos.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mk, httpClient } = require('./helpers');
const { newApp, serve } = require('./revisao-helpers');
const I = require('../integrity');
const DB = require('../db');

const tx = (db, uid, card) => db.prepare("INSERT INTO tx(uid,source,date,charge_date,month,descr,base,amount,kind,category,modality,card_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(uid, 'T', '2026-12-01', '2026-12-01', '2026-12', 'X', 'X', 10, 'despesa', 'Outros', 'À vista', card);

test('banco íntegro (sintético): integrity_check ok, 0 violações e 0 órfãos', () => {
  const { db } = mk(); const card = db.prepare('SELECT id FROM cards LIMIT 1').get().id; tx(db, 'a', card);
  const r = I.check(db);
  assert.equal(r.integrity, 'ok'); assert.equal(r.foreignKeyViolations, 0); assert.equal(r.orphanTotal, 0); assert.equal(r.ok, true);
  assert.match(I.logLine(db), /^\[integridade\] ok: integrity_check=ok, foreign_key_check=0, órfãos=0/);
});

test('órfãos injetados são contados por tipo (tx→cartão, parcela→empréstimo, saldo→conta, origem→conta, marcas→itens, recon→conta/baixa)', () => {
  const { db } = mk(); const card = db.prepare('SELECT id FROM cards LIMIT 1').get().id;
  tx(db, 'ok', card); tx(db, 'o1', 99991); tx(db, 'o2', 99992);
  db.prepare("INSERT INTO loan_payments(loan_id,n,due_date,amount) VALUES(777,1,'2027-01-10',10)").run();
  db.prepare("INSERT INTO accounts(id,name) VALUES(1,'Conta')").run();
  db.prepare("INSERT INTO account_balances(account_id,date,balance) VALUES(1,'2026-12-01',1),(555,'2026-12-01',2)").run();
  db.prepare("INSERT INTO account_origins(account_id,bank_id,branch_id,acct_hash) VALUES(1,'1','1','h1'),(556,'1','1','h2')").run();
  const mark = db.prepare('INSERT INTO cash_marks(key,paid_date) VALUES(?,?)');
  mark.run(`fatura:${card}:2026-12`, '2026-12-05'); mark.run('fatura:0:2026-12', '2026-12-05'); // válida e "Sem cartão" (não é órfã)
  mark.run('fatura:99993:2026-12', '2026-12-05'); mark.run('receita:4040:2026-12-05', '2026-12-05'); mark.run('parcela:777:1', '2026-12-05'); mark.run('parcela:778:1', '2026-12-05'); mark.run('conjunta:2026-12', '2026-12-05');
  mark.run('previsao:31:2026-12', '2026-12-05'); mark.run('prefixo-novo:1', '2026-12-05');
  db.prepare("INSERT INTO auto_marks(key,row_uid,undone) VALUES('fatura:99994:2026-12','r1',0),('conjunta:2026-12','r2',0),('conjunta:2027-01','r3',0),('conjunta:2027-02','r4',1)").run();
  db.prepare("INSERT INTO recon_items(row_uid,account_id,state,keys) VALUES('u1',999,'confirmado',?),('u2',1,'confirmado',?),('u3',1,'sugerido',?)").run('["conjunta:2026-12"]', '["conjunta:2099-01"]', '["conjunta:2099-02"]');
  const r = I.check(db); const o = r.orphans;
  assert.equal(o['tx.card_id'], 2); assert.equal(o['loan_payments.loan_id'], 1); assert.equal(o['account_balances.account_id'], 1); assert.equal(o['account_origins.account_id'], 1);
  assert.equal(o['cash_marks.key'], 4, 'fatura 99993, receita 4040, parcela 778 e previsão 31; "Sem cartão" (0), parcela 777 e conjunta não são órfãs');
  assert.equal(o['auto_marks.key'], 1); assert.equal(o['auto_marks.sem_baixa'], 2, 'vivas sem marca de pagamento (a desfeita e a com baixa não contam)');
  assert.equal(o['recon_items.account_id'], 1); assert.equal(o['recon_items.confirmado_sem_baixa'], 1, 'o confirmado cuja chave não tem baixa; o sugerido não conta');
  assert.equal(r.unknownMarkKeys, 1, 'prefixo desconhecido é contado à parte, não como órfão');
  assert.equal(r.ok, false); assert.equal(r.orphanTotal, Object.values(o).reduce((a, b) => a + b, 0));
  assert.match(I.logLine(db), /^\[integridade\] ATENÇÃO: .*órfãos=\d+/);
  const txt = JSON.stringify(r); assert.ok(!/fatura:|receita:|prefixo-novo/.test(txt), 'só contagens: nenhuma chave no resultado');
});

test('referências a tabelas/colunas ausentes (banco antigo) não quebram a verificação', () => {
  const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE tx(id INTEGER PRIMARY KEY, card_id INTEGER); INSERT INTO tx(card_id) VALUES(5)');
  const r = I.check(db); assert.equal(r.integrity, 'ok'); assert.equal(r.orphanTotal, 0); // sem a tabela cards não há como julgar: não acusa
});

test('índices da 3.4: criados, idempotentes e usados nas consultas quentes (ensureSchema duas vezes)', () => {
  const { db } = mk(); DB.ensureSchema(db); DB.ensureSchema(db);
  const idx = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name));
  for (const n of ['ix_tx_card_month', 'ix_tx_file', 'ix_tx_instkey', 'ix_imports_card_month', 'ix_auto_row', 'ix_reclinks_uid', 'ix_origins_account', 'ix_recon_file', 'ix_tx_month', 'ix_tx_card']) assert.ok(idx.has(n), n);
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT descr FROM tx WHERE card_id=1 AND month='2026-12' AND kind='estorno'").all().map((r) => r.detail).join(' ');
  assert.match(plan, /ix_tx_card_month|ix_tx_card|ix_tx_month/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, DB.SCHEMA_VERSION); assert.equal(DB.SCHEMA_VERSION, 5, 'sem mudança de versão de esquema');
});

test('GET /api/integrity: exige sessão; com sessão devolve integrity_check, foreign_key_check e órfãos (só contagens)', async () => {
  const app = await newApp(); const s = await serve(app);
  try {
    const anon = httpClient(app.port); const r0 = await anon.call('GET', '/api/integrity'); assert.equal(r0.status, 401);
    const card = app.db.prepare('SELECT id FROM cards LIMIT 1').get().id; tx(app.db, 'rt1', 424242);
    const r = await s.req('GET', '/api/integrity'); assert.equal(r.status, 200);
    assert.equal(r.json.integrity, 'ok'); assert.equal(r.json.foreignKeyViolations, 0); assert.equal(r.json.orphans['tx.card_id'], 1); assert.equal(r.json.ok, false);
    assert.ok(card > 0); assert.ok(!/rt1|424242/.test(r.text), 'nenhum identificador/valor na resposta');
    app.db.prepare('DELETE FROM tx WHERE uid=?').run('rt1'); const r2 = await s.req('GET', '/api/integrity'); assert.equal(r2.json.ok, true);
  } finally { s.close(); }
});
