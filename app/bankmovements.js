'use strict';
// Ledger-sombra de movimentos bancários (G2/T21, contrato em docs/G2_LEDGER_BANCARIO.md).
// As linhas do extrato de conta corrente viram movimentos de primeira classe, mas NÃO alimentam summary, cards nem cashflow (o consolidado já conta faturas, empréstimos e receitas por outros caminhos).
//  - Identidade: o `uid` da linha (lib.js: sha(conta|data|valor|memo)#ocorrência), único por conta. Não existe segunda chave.
//  - Arquivos sobrepostos geram o mesmo uid => um movimento só, com uma fonte por arquivo (bank_movement_sources). Dois lançamentos idênticos e legítimos no mesmo arquivo têm #1 e #2:
//    a quantidade real por chave é o MÁXIMO entre arquivos, nunca a soma.
//  - Valor assinado em centavos inteiros (money.js). Decisão manual (cat_manual, status 'ignorado', vínculo) nunca é sobrescrita por reimportação.
//  - Aditivo: só cria duas tabelas. Rollback = apagar as duas tabelas (o resto do banco não depende delas).
const M = require('./money');

const TYPES = ['pix_saida', 'pix_entrada', 'debito', 'tarifa', 'juros', 'credito', 'transferencia_propria', 'pagamento_cartao', 'parcela_emprestimo', 'receita', 'outro'];
const STATUSES = ['ativo', 'revisao', 'ignorado'];
const DDL = `CREATE TABLE IF NOT EXISTS bank_movements(id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, uid TEXT NOT NULL, date TEXT NOT NULL, amount_cents INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'BRL',
  name TEXT NOT NULL DEFAULT '', memo TEXT NOT NULL DEFAULT '', movement_type TEXT NOT NULL DEFAULT 'outro' CHECK(movement_type IN (${TYPES.map((t) => `'${t}'`).join(',')})), category TEXT,
  cat_manual INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ativo' CHECK(status IN (${STATUSES.map((t) => `'${t}'`).join(',')})), link_kind TEXT, link_ref TEXT, first_seen_at TEXT, updated_at TEXT, auto_class INTEGER NOT NULL DEFAULT 0,
  UNIQUE(account_id, uid));
CREATE TABLE IF NOT EXISTS bank_movement_sources(id INTEGER PRIMARY KEY, movement_id INTEGER NOT NULL, file TEXT NOT NULL, position INTEGER NOT NULL, import_at TEXT, UNIQUE(movement_id, file));
CREATE INDEX IF NOT EXISTS ix_bm_account_date ON bank_movements(account_id, date); CREATE INDEX IF NOT EXISTS ix_bms_file ON bank_movement_sources(file);`;
const NOW = "datetime('now','localtime')";

function ensure(db) {
  db.exec(DDL);
  // T23: auto_class=1 marca tipo/status/vínculo gravados pelo classificador (movementclass.js), que os recalcula. Vínculo sem auto_class = confirmado pelo usuário. Aditivo e reversível.
  if (!db.prepare('PRAGMA table_info(bank_movements)').all().some((c) => c.name === 'auto_class')) db.exec('ALTER TABLE bank_movements ADD COLUMN auto_class INTEGER NOT NULL DEFAULT 0');
}
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// Um movimento tem decisão manual quando a categoria foi fixada, o usuário o ignorou ou há vínculo confirmado: nunca é apagado nem sobrescrito por reimportação.
const decided = (m) => m.cat_manual === 1 || m.status === 'ignorado' || (!!m.link_kind && !m.auto_class); // vínculo automático (auto_class=1) não é decisão do usuário

// Grava as linhas de UM arquivo de extrato (já com a conta resolvida). Chamar dentro da transação que grava o saldo.
// Idempotente: reimportar o mesmo arquivo (ou uma cópia renomeada) não cria movimento novo; linhas que saíram do arquivo perdem só a fonte dele.
function record(db, { accountId, file, rows }) {
  ensure(db);
  if (!Number.isInteger(accountId) || !file) throw new Error('record: accountId e file são obrigatórios');
  const find = db.prepare('SELECT id,name FROM bank_movements WHERE account_id=? AND uid=?');
  const ins = db.prepare(`INSERT INTO bank_movements(account_id,uid,date,amount_cents,currency,name,memo,first_seen_at,updated_at) VALUES(?,?,?,?, 'BRL', ?,?, ${NOW}, ${NOW})`);
  const upName = db.prepare(`UPDATE bank_movements SET name=?, updated_at=${NOW} WHERE id=?`);
  const upSrc = db.prepare(`INSERT INTO bank_movement_sources(movement_id,file,position,import_at) VALUES(?,?,?, ${NOW}) ON CONFLICT(movement_id,file) DO UPDATE SET position=excluded.position, import_at=excluded.import_at`);
  let inserted = 0, existing = 0; const keep = new Set(); let pos = 0;
  for (const r of rows || []) {
    pos++;
    const cents = M.toCents(r.signed !== undefined ? r.signed : r.amount);
    if (!r.uid || !r.date || !Number.isInteger(cents)) continue;
    const name = clean(r.name, 120); let id;
    const ex = find.get(accountId, r.uid);
    if (ex) { id = ex.id; existing++; if (ex.name !== name) upName.run(name, id); }
    else { id = Number(ins.run(accountId, r.uid, r.date, cents, name, clean(r.desc !== undefined ? r.desc : r.memo, 200)).lastInsertRowid); inserted++; }
    upSrc.run(id, file, pos); keep.add(id);
  }
  // linhas que saíram deste arquivo (ou que ele registrou antes sob outra conta): só a referência dele sai
  let dropped = 0;
  for (const s of db.prepare('SELECT movement_id id FROM bank_movement_sources WHERE file=?').all(file)) {
    if (keep.has(s.id)) continue;
    db.prepare('DELETE FROM bank_movement_sources WHERE movement_id=? AND file=?').run(s.id, file); dropped++;
  }
  const removed = sweep(db);
  return { inserted, existing, dropped, removed };
}

// Movimento sem nenhuma fonte sai; com decisão manual fica (a decisão do usuário não se perde).
function sweep(db) {
  let removed = 0;
  for (const m of db.prepare('SELECT m.id,m.cat_manual,m.status,m.link_kind,m.auto_class FROM bank_movements m WHERE NOT EXISTS (SELECT 1 FROM bank_movement_sources s WHERE s.movement_id=m.id)').all()) {
    if (decided(m)) continue; db.prepare('DELETE FROM bank_movements WHERE id=?').run(m.id); removed++;
  }
  return removed;
}

// Remove só a referência do arquivo; o movimento sai apenas quando não sobra nenhuma fonte (e não há decisão manual).
function removeFile(db, file) {
  ensure(db);
  const n = Number(db.prepare('DELETE FROM bank_movement_sources WHERE file=?').run(file).changes);
  const removed = sweep(db); if (n || removed) classify(db); // vínculos entre movimentos (transferência) não podem apontar para um movimento que saiu
  return { sources: n, removed };
}

// Consulta: filtros account, from, to, type, status, limit, offset. Nunca devolve o número da conta; fontes = só nomes de arquivo.
function list(db, f = {}) {
  ensure(db);
  const w = []; const a = [];
  if (f.account != null && f.account !== '') { w.push('m.account_id=?'); a.push(Number(f.account)); }
  if (f.from) { w.push('m.date>=?'); a.push(f.from); }
  if (f.to) { w.push('m.date<=?'); a.push(f.to); }
  if (f.type) { w.push('m.movement_type=?'); a.push(f.type); }
  if (f.status) { w.push('m.status=?'); a.push(f.status); }
  const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM bank_movements m ${where}`).get(...a).n;
  const limit = Math.max(1, Math.min(500, Number(f.limit) || 100)); const offset = Math.max(0, Number(f.offset) || 0);
  const items = db.prepare(`SELECT m.id,m.account_id,m.uid,m.date,m.amount_cents,m.currency,m.name,m.memo,m.movement_type,m.category,m.cat_manual,m.status,m.link_kind,m.link_ref,m.first_seen_at,m.updated_at,
    (SELECT COUNT(*) FROM bank_movement_sources s WHERE s.movement_id=m.id) sources FROM bank_movements m ${where} ORDER BY m.date DESC, m.id DESC LIMIT ? OFFSET ?`).all(...a, limit, offset).map((r) => ({ ...r }));
  const files = db.prepare('SELECT file FROM bank_movement_sources WHERE movement_id=? ORDER BY file');
  for (const it of items) it.files = files.all(it.id).map((x) => x.file);
  return { total, limit, offset, items };
}

// Preenche o ledger com extratos já importados (o sync pula arquivos sem mudança). Delega ao importador, que sabe reler da pasta de entrada. Idempotente; nunca toca em saldo nem conciliação.
function reprocessBankStatements(db, importer) { return importer.reprocessMovements(); }

// Classificação determinística e idempotente (G2/T23): ver movementclass.js. Nunca sobrescreve decisão manual.
function classify(db, opts) { return require('./movementclass').classify(db, opts); }

module.exports = { ensure, record, classify, removeFile, list, reprocessBankStatements, sweep, TYPES, STATUSES, DDL };
