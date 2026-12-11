'use strict';
// Esquema v2 + migração idempotente de banco v1 (PRAGMA user_version). Sem efeitos colaterais ao carregar.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { seedCards } = require('./cards');
const { seedLimits } = require('./limits');

const { seedCategories } = require('./categories');

const SCHEMA_VERSION = 5;
const DDL = `
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tx(
  id INTEGER PRIMARY KEY, uid TEXT UNIQUE NOT NULL, source TEXT NOT NULL, date TEXT NOT NULL, charge_date TEXT NOT NULL,
  month TEXT NOT NULL, descr TEXT NOT NULL, base TEXT NOT NULL, amount REAL NOT NULL, kind TEXT NOT NULL,
  category TEXT NOT NULL, cat_manual INTEGER NOT NULL DEFAULT 0, modality TEXT NOT NULL,
  inst_n INTEGER, inst_total INTEGER, inst_key TEXT, projected INTEGER NOT NULL DEFAULT 0, manual INTEGER NOT NULL DEFAULT 0,
  ignored INTEGER NOT NULL DEFAULT 0, file TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS incomes(id INTEGER PRIMARY KEY, descr TEXT NOT NULL, amount REAL NOT NULL, recurring INTEGER NOT NULL,
  day INTEGER, start_month TEXT, end_month TEXT, date TEXT, category TEXT NOT NULL DEFAULT 'Outros', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS rules(id INTEGER PRIMARY KEY, pattern TEXT NOT NULL, category TEXT NOT NULL, user INTEGER NOT NULL DEFAULT 0, UNIQUE(pattern));
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS imports(id INTEGER PRIMARY KEY, file TEXT UNIQUE NOT NULL, mtime INTEGER, size INTEGER, source TEXT,
  rows INTEGER, added INTEGER, balance REAL, balance_date TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS file_notes(file TEXT PRIMARY KEY, mtime INTEGER, size INTEGER, status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', info TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS cards(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, issuer TEXT NOT NULL DEFAULT '', brand TEXT NOT NULL DEFAULT '',
  last4 TEXT NOT NULL DEFAULT '', limit_value REAL, closing_day INTEGER, due_day INTEGER, color TEXT NOT NULL DEFAULT '#64748b',
  active INTEGER NOT NULL DEFAULT 1, match TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS loans(id INTEGER PRIMARY KEY, name TEXT NOT NULL, lender TEXT NOT NULL DEFAULT '', purpose TEXT NOT NULL DEFAULT '', principal REAL NOT NULL,
  monthly_rate REAL, cet_year REAL, installment REAL NOT NULL, total_n INTEGER NOT NULL, first_due TEXT NOT NULL, due_day INTEGER, contract_total REAL,
  active INTEGER NOT NULL DEFAULT 1, note TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'Empréstimos', released REAL, iof REAL, annual_rate REAL);
CREATE TABLE IF NOT EXISTS loan_payments(loan_id INTEGER NOT NULL, n INTEGER NOT NULL, due_date TEXT NOT NULL, amount REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'aberta' CHECK(status IN ('paga','aberta')), PRIMARY KEY(loan_id,n));
CREATE INDEX IF NOT EXISTS ix_loanpay_due ON loan_payments(due_date);
CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS account_balances(id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, date TEXT NOT NULL, balance REAL NOT NULL, UNIQUE(account_id,date));
CREATE TABLE IF NOT EXISTS cash_marks(key TEXT PRIMARY KEY, paid_date TEXT, include_today INTEGER NOT NULL DEFAULT 0);
-- baixa automática pelo extrato de conta (OFX): qual linha do extrato pagou o quê; undone=1 quando o usuário desfez (nunca reaplica)
CREATE TABLE IF NOT EXISTS auto_marks(key TEXT PRIMARY KEY, file TEXT, row_uid TEXT, row_date TEXT, row_amount REAL, row_desc TEXT, diff REAL, at TEXT, undone INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS limit_groups(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, limit_value REAL NOT NULL, used_reported REAL, reported_at TEXT);
CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT NOT NULL DEFAULT '#64748b', icon TEXT NOT NULL DEFAULT '',
  parent_id INTEGER, archived INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS recurrences(id INTEGER PRIMARY KEY, name TEXT NOT NULL, brand TEXT NOT NULL DEFAULT '', match TEXT NOT NULL DEFAULT '', card_id INTEGER,
  amount REAL NOT NULL, amount_mode TEXT NOT NULL DEFAULT 'fixo' CHECK(amount_mode IN ('fixo','variavel')), freq TEXT NOT NULL DEFAULT 'mensal' CHECK(freq IN ('mensal','anual')),
  day INTEGER NOT NULL DEFAULT 1, start TEXT NOT NULL, "end" TEXT, status TEXT NOT NULL DEFAULT 'ativa' CHECK(status IN ('sugerida','ativa','pausada','cancelada')),
  category_id INTEGER, note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS rec_links(rec_id INTEGER NOT NULL, uid TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('link','unlink')), PRIMARY KEY(rec_id,uid));
-- parcela digitada à mão que foi substituída pela parcela REAL do mesmo contrato (cartão + n/total + data exata + valor ±0,10): cópia guardada para desfazer
CREATE TABLE IF NOT EXISTS tx_superseded(uid TEXT PRIMARY KEY, real_uid TEXT NOT NULL, row_json TEXT NOT NULL, at TEXT, restored INTEGER NOT NULL DEFAULT 0);
-- regra apagada pelo usuário: nem a semente padrão nem o aprendizado do PDF a recriam (o usuário pode recriar pela tela)
CREATE TABLE IF NOT EXISTS rule_tombstones(pattern TEXT PRIMARY KEY, at TEXT);
CREATE TABLE IF NOT EXISTS forecasts(id INTEGER PRIMARY KEY, name TEXT NOT NULL, category_id INTEGER, amount REAL NOT NULL, freq TEXT NOT NULL DEFAULT 'mensal' CHECK(freq IN ('mensal','unica')),
  month TEXT, start TEXT, "end" TEXT, pay TEXT NOT NULL DEFAULT 'cartao' CHECK(pay IN ('cartao','conta')), card_id INTEGER, account_id INTEGER, day INTEGER,
  origin TEXT NOT NULL DEFAULT 'manual' CHECK(origin IN ('manual','padrao')), active INTEGER NOT NULL DEFAULT 1, last_calc TEXT, note TEXT NOT NULL DEFAULT '',
  sugg_key TEXT, suggested REAL, edited INTEGER NOT NULL DEFAULT 0);
-- Fase 1 (3.2/3.3), tudo aditivo: vínculo conta <-> origem do extrato (hash com sal local + máscara; nunca o número), fila de arquivos sem vínculo e estados de conciliação por linha do extrato
CREATE TABLE IF NOT EXISTS account_origins(id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, bank_id TEXT NOT NULL DEFAULT '', branch_id TEXT NOT NULL DEFAULT '', acct_hash TEXT NOT NULL, acct_mask TEXT NOT NULL DEFAULT '',
  org TEXT NOT NULL DEFAULT '', created_at TEXT, UNIQUE(bank_id,branch_id,acct_hash));
CREATE TABLE IF NOT EXISTS import_reviews(id INTEGER PRIMARY KEY, file TEXT UNIQUE NOT NULL, mtime INTEGER, size INTEGER, reason TEXT NOT NULL, origin TEXT, balance REAL, balance_date TEXT, rows INTEGER,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK(status IN ('pendente','resolvida','descartada')), at TEXT, resolved_at TEXT);
CREATE TABLE IF NOT EXISTS recon_items(id INTEGER PRIMARY KEY, row_uid TEXT UNIQUE NOT NULL, file TEXT, account_id INTEGER, row_date TEXT, row_amount REAL, row_desc TEXT, row_name TEXT,
  kind TEXT NOT NULL DEFAULT 'pagamento', keys TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL CHECK(state IN ('confirmado','sugerido','ambiguo','nao_conciliado','desfeito','ignorado')),
  diff REAL, reason TEXT, info TEXT, at TEXT, decided_at TEXT);
`;
const EXTRA_COLS = {
  tx: [['pending', 'INTEGER NOT NULL DEFAULT 0'], ['due_date', 'TEXT'], ['card_id', 'INTEGER'], ['merchant', 'TEXT'], ['due_real', 'INTEGER NOT NULL DEFAULT 1']],
  cards: [['limit_group_id', 'INTEGER'], ['used_reported', 'REAL'], ['reported_at', 'TEXT'], ['note', "TEXT NOT NULL DEFAULT ''"], ['account_id', 'INTEGER']],
  limit_groups: [['external_used', 'REAL'], ['external_note', "TEXT NOT NULL DEFAULT ''"], ['external_ref', 'REAL']],
  incomes: [['weekend_rule', "TEXT NOT NULL DEFAULT 'none'"], ['to_joint', 'REAL NOT NULL DEFAULT 0']],
  loan_payments: [['paid_date', 'TEXT']],
  loans: [['account_id', 'INTEGER']],
  cash_marks: [['source', 'TEXT']],
  imports: [['card_id', 'INTEGER'], ['month', 'TEXT'], ['due_date', 'TEXT'], ['open', 'INTEGER NOT NULL DEFAULT 0'], ['account_id', 'INTEGER'], ['origin_id', 'INTEGER'], ['recon_error', 'TEXT']],
  account_balances: [['source', 'TEXT'], ['prev_balance', 'REAL']], // source: NULL = legado/desconhecido, 'manual' = informado na tela, senão o arquivo do extrato
  auto_marks: [['by_user', 'INTEGER NOT NULL DEFAULT 0']],
  sessions: [['last_seen', 'INTEGER']], // expiração por inatividade (3.5); NULL = sessão anterior à coluna (conta como vista agora)
};
// Índices (idempotentes, só aditivos; sem FOREIGN KEY, que exigiria reconstruir tabelas). Os da 3.4 cobrem consultas quentes: fatura por cartão+mês (créditos/limites), lançamentos por arquivo (reimportação),
// contrato de parcelas, importações por cartão+mês, baixas automáticas por linha do extrato, vínculos de assinatura por uid e origens por conta.
const INDEXES = `CREATE INDEX IF NOT EXISTS ix_tx_month ON tx(month); CREATE INDEX IF NOT EXISTS ix_tx_card ON tx(card_id); CREATE INDEX IF NOT EXISTS ix_recon_state ON recon_items(state);
CREATE INDEX IF NOT EXISTS ix_tx_card_month ON tx(card_id, month); CREATE INDEX IF NOT EXISTS ix_tx_file ON tx(file); CREATE INDEX IF NOT EXISTS ix_tx_instkey ON tx(inst_key);
CREATE INDEX IF NOT EXISTS ix_imports_card_month ON imports(card_id, month); CREATE INDEX IF NOT EXISTS ix_auto_row ON auto_marks(row_uid);
CREATE INDEX IF NOT EXISTS ix_reclinks_uid ON rec_links(uid); CREATE INDEX IF NOT EXISTS ix_origins_account ON account_origins(account_id); CREATE INDEX IF NOT EXISTS ix_recon_file ON recon_items(file);`;

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  return db;
}
const q1 = (db, sql, ...a) => db.prepare(sql).get(...a);
const inTx = (db, fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

function ensureSchema(db) {
  db.exec(DDL);
  for (const [t, cols] of Object.entries(EXTRA_COLS)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
    for (const [n, def] of cols) if (!have.has(n)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${n} ${def}`);
  }
  db.exec(INDEXES);
  require('./bankmovements').ensure(db); // ledger-sombra de movimentos bancários (G2/T21): aditivo, não alimenta resumo/fluxo
  require('./invoicepay').ensure(db); // pagamentos de fatura (parciais/antecipados) + referências de origem: aditivo, sem mudar user_version
}

// v1 -> v2. Preserva users, incomes, settings, rules, categoria manual/ignorado e lançamentos manuais; reimporta o resto dos arquivos.
function migrateV1Data(db, inboxDir) {
  db.exec('CREATE TABLE IF NOT EXISTS v1_carry(uid TEXT PRIMARY KEY, source TEXT, date TEXT, descr TEXT, category TEXT, cat_manual INTEGER, ignored INTEGER)');
  db.exec(`INSERT OR REPLACE INTO v1_carry SELECT uid,source,date,descr,category,cat_manual,ignored FROM tx WHERE (cat_manual=1 OR ignored=1) AND projected=0`);
  const missing = [];
  for (const { file, n } of db.prepare('SELECT file, COUNT(*) n FROM tx WHERE manual=0 AND projected=0 AND file IS NOT NULL GROUP BY file').all()) {
    if (!fs.existsSync(path.join(inboxDir, file))) missing.push({ file, rows: n });
  }
  const keepFiles = new Set(missing.map((m) => m.file));
  const del = db.prepare('DELETE FROM tx WHERE manual=0 AND projected=0 AND file=?');
  for (const { file } of db.prepare('SELECT DISTINCT file FROM tx WHERE manual=0 AND projected=0 AND file IS NOT NULL').all()) if (!keepFiles.has(file)) del.run(file);
  db.exec("DELETE FROM tx WHERE projected=1 OR uid LIKE 'manual|print|%'");
  db.exec('UPDATE tx SET card_id=(SELECT id FROM cards WHERE cards.name=tx.source), due_real=0 WHERE card_id IS NULL');
  db.exec('DELETE FROM imports');
  return missing;
}

// v3 -> v4: categorias editáveis, recorrências e correção das datas de compra dos lançamentos de print (fatura/vencimento ficam como estão).
// Só mexe onde a data ainda é a de importação: nunca sobrescreve edição. Idempotente. Dados de seed.local.js; sem eles não há o que corrigir.
function migrateV4Data(db) {
  seedCategories(db);
  const PRINT = require('./localseed')().print; if (!PRINT) return;
  const PRINT_DATES = PRINT.items.map((i) => [`${PRINT.uidPrefix}${i.n}`, i.date]);
  if (q1(db, "SELECT 1 x FROM settings WHERE key='seed_print_v2'")) {
    for (const [uid, date] of PRINT_DATES) db.prepare("UPDATE tx SET date=? WHERE uid=? AND date=?").run(date, uid, PRINT.importDate);
    db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_print_v3','1')").run();
  }
}
// v4 -> v5: tabela `forecasts` (previsões de gasto). Só acrescenta tabela; nada do v4 é tocado.
const BACKUP_NAME = { 0: 'contas.backup-v1.sqlite', 1: 'contas.backup-v1.sqlite', 2: 'contas.backup-v2.sqlite', 3: 'contas.backup-v3.sqlite', 4: 'contas.backup-v4.sqlite' };

// Devolve { version, migrated, backup, missing }.
function migrate(db, { dbPath, inboxDir }) {
  const ver = q1(db, 'PRAGMA user_version').user_version;
  if (ver >= SCHEMA_VERSION) {
    // Sem mudar user_version: as tabelas/colunas da Fase 1 são só aditivas. Antes da PRIMEIRA aplicação (tabela account_origins ainda ausente) guarda um backup do banco v5 (nunca sobrescreve).
    if (dbPath && dbPath !== ':memory:' && ver === 5 && !q1(db, "SELECT 1 x FROM sqlite_master WHERE type='table' AND name='account_origins'") && q1(db, "SELECT 1 x FROM sqlite_master WHERE type='table' AND name='tx'")) {
      const bk = path.join(path.dirname(path.resolve(dbPath)), 'contas.backup-v5.sqlite'); if (!fs.existsSync(bk)) db.exec(`VACUUM INTO '${bk.replace(/'/g, "''")}'`);
    }
    // Idem para os pagamentos de fatura: backup antes da PRIMEIRA criação de invoice_payments (nunca sobrescreve).
    if (dbPath && dbPath !== ':memory:' && !q1(db, "SELECT 1 x FROM sqlite_master WHERE type='table' AND name='invoice_payments'") && q1(db, "SELECT 1 x FROM sqlite_master WHERE type='table' AND name='tx'")) {
      const bk = path.join(path.dirname(path.resolve(dbPath)), 'contas.backup-pre-pagamentos.sqlite'); if (!fs.existsSync(bk)) db.exec(`VACUUM INTO '${bk.replace(/'/g, "''")}'`);
    }
    // Idem para o ledger de movimentos bancários (G2/T21): backup antes da PRIMEIRA criação de bank_movements (nunca sobrescreve).
    if (dbPath && dbPath !== ':memory:' && !q1(db, "SELECT 1 x FROM sqlite_master WHERE type='table' AND name='bank_movements'") && q1(db, "SELECT 1 x FROM sqlite_master WHERE type='table' AND name='tx'")) {
      const bk = path.join(path.dirname(path.resolve(dbPath)), 'contas.backup-pre-movimentos.sqlite'); if (!fs.existsSync(bk)) db.exec(`VACUUM INTO '${bk.replace(/'/g, "''")}'`);
    }
    ensureSchema(db); inTx(db, () => { seedLimits(db); seedCategories(db); require('./invoicepay').backfill(db); }); return { version: ver, migrated: false, from: ver, backup: null, missing: [] }; }
  const hasTx = !!q1(db, "SELECT 1 x FROM sqlite_master WHERE type='table' AND name='tx'");
  const isV1 = ver === 0 && hasTx, old = hasTx && (ver === 0 || ver === 2 || ver === 3 || ver === 4);
  // Backup ANTES de qualquer alteração (nunca sobrescreve um backup existente).
  let backup = null;
  if (old && dbPath && dbPath !== ':memory:') {
    backup = path.join(path.dirname(path.resolve(dbPath)), BACKUP_NAME[ver]);
    if (!fs.existsSync(backup)) db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  }
  let missing = [];
  inTx(db, () => {
    ensureSchema(db); // v2 -> v3 -> v4 -> v5 só acrescenta tabelas/colunas (idempotente); não reexecuta sementes de cartões
    if (ver < 2) { seedCards(db); seedLimits(db); if (isV1) missing = migrateV1Data(db, inboxDir); }
    migrateV4Data(db);
    require('./invoicepay').backfill(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
  return { version: SCHEMA_VERSION, migrated: old, from: ver, backup, missing };
}

module.exports = { openDb, migrate, ensureSchema, inTx, SCHEMA_VERSION };
