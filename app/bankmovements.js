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

// ---- API (G2/T25): consulta paginada e decisão manual reversível. Nunca devolve uid, número da conta nem identificador de origem: só id, conta (id e nome), data, valor, descrição, tipo, status, categoria, vínculo e NOMES de arquivo.
const LINK_KINDS = ['fatura_pagamento', 'parcela_emprestimo', 'receita', 'transferencia', 'conjunta'];
const PATCH_KEYS = ['category', 'status', 'movement_type', 'link_kind', 'link_ref'];
const likeEsc = (s) => String(s).replace(/[\\%_]/g, (c) => '\\' + c);
const publicItem = (r, files) => ({
  id: r.id, account_id: r.account_id, account_name: r.account_name || null, date: r.date, amount_cents: r.amount_cents, name: r.name, memo: r.memo, movement_type: r.movement_type, status: r.status, category: r.category || null,
  link: r.link_kind ? { kind: r.link_kind, ref: r.link_ref || null } : null, manual: decided(r), sources: files,
});
function viewOf(db, ids) {
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT m.*, a.name account_name FROM bank_movements m LEFT JOIN accounts a ON a.id=m.account_id WHERE m.id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => ({ ...r }));
  const files = db.prepare('SELECT file FROM bank_movement_sources WHERE movement_id=? ORDER BY file');
  const byId = new Map(rows.map((r) => [r.id, publicItem(r, files.all(r.id).map((x) => x.file))]));
  return ids.map((i) => byId.get(i)).filter(Boolean);
}
// Filtros já validados pela rota: account, from, to, type, status, q, page (>=1), per (1..200). Ordem estável: data desc, id desc.
function search(db, f = {}) {
  ensure(db);
  const w = []; const a = [];
  if (f.account != null && f.account !== '') { w.push('m.account_id=?'); a.push(Number(f.account)); }
  if (f.from) { w.push('m.date>=?'); a.push(f.from); }
  if (f.to) { w.push('m.date<=?'); a.push(f.to); }
  if (f.type) { w.push('m.movement_type=?'); a.push(f.type); }
  if (f.status) { w.push('m.status=?'); a.push(f.status); }
  if (f.q) { w.push("(m.name LIKE ? ESCAPE '\\' OR m.memo LIKE ? ESCAPE '\\')"); const l = `%${likeEsc(f.q)}%`; a.push(l, l); }
  const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const per = Math.max(1, Math.min(200, Math.trunc(Number(f.per)) || 50)); const page = Math.max(1, Math.trunc(Number(f.page)) || 1);
  const total = db.prepare(`SELECT COUNT(*) n FROM bank_movements m ${where}`).get(...a).n;
  const ids = db.prepare(`SELECT m.id FROM bank_movements m ${where} ORDER BY m.date DESC, m.id DESC LIMIT ? OFFSET ?`).all(...a, per, (page - 1) * per).map((r) => r.id);
  return { total, page, per, pages: Math.max(1, Math.ceil(total / per)), items: viewOf(db, ids) };
}
const one = (db, id) => viewOf(db, [Number(id)])[0] || null;
const bad = (error, status = 400) => ({ error, status });
// Valida o alvo do vínculo: o destino precisa existir (nunca vínculo inventado).
function checkLink(db, id, kind, ref) {
  if (!LINK_KINDS.includes(kind)) return 'Tipo de vínculo inválido.';
  const r = ref == null ? '' : String(ref); const has = (t) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?").get(t);
  if (kind === 'conjunta') return r === 'conj_total' || r === '' ? null : 'Vínculo da conta conjunta não leva referência.';
  if (!/^\d+(:\d+)?$/.test(r)) return 'Referência de vínculo inválida.';
  if (kind === 'fatura_pagamento') return /^\d+$/.test(r) && has('invoice_payments') && db.prepare('SELECT 1 x FROM invoice_payments WHERE id=?').get(+r) ? null : 'Pagamento de fatura não encontrado.';
  if (kind === 'parcela_emprestimo') { const [l, n] = r.split(':'); return n !== undefined && has('loan_payments') && db.prepare('SELECT 1 x FROM loan_payments WHERE loan_id=? AND n=?').get(+l, +n) ? null : 'Parcela de empréstimo não encontrada (use empréstimo:parcela).'; }
  if (kind === 'receita') return /^\d+$/.test(r) && has('incomes') && db.prepare('SELECT 1 x FROM incomes WHERE id=?').get(+r) ? null : 'Receita não encontrada.';
  if (kind === 'transferencia') return /^\d+$/.test(r) && +r !== id && db.prepare('SELECT 1 x FROM bank_movements WHERE id=?').get(+r) ? null : 'Movimento de contrapartida não encontrado.';
  return 'Vínculo inválido.';
}
// Decisão manual (T25): categoria, status, tipo e vínculo. Qualquer mudança marca cat_manual=1 e auto_class=0: o classificador nunca a sobrescreve, nem a reimportação. Reversível por undoManual.
function updateManual(db, id, body) {
  ensure(db);
  const m = db.prepare('SELECT * FROM bank_movements WHERE id=?').get(id); if (!m) return bad('Movimento não encontrado.', 404);
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null; if (!b) return bad('Corpo inválido.');
  const keys = Object.keys(b); if (!keys.length) return bad('Nada a alterar.');
  const extra = keys.filter((k) => !PATCH_KEYS.includes(k)); if (extra.length) return bad(`Campo não permitido: ${extra.join(', ')}.`);
  const set = {};
  if ('category' in b) {
    if (b.category === null || b.category === '') set.category = null;
    else {
      if (typeof b.category !== 'string' || b.category.length > 60) return bad('Categoria inválida.');
      const c = db.prepare("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='categories'").get() ? db.prepare('SELECT name FROM categories WHERE name=?').get(b.category.trim()) : null;
      if (!c) return bad('Categoria não cadastrada.'); set.category = c.name;
    }
  }
  if ('status' in b) { if (!STATUSES.includes(b.status)) return bad('Status inválido (ativo, ignorado ou revisao).'); set.status = b.status; }
  if ('movement_type' in b) { if (!TYPES.includes(b.movement_type)) return bad('Tipo de movimento inválido.'); set.movement_type = b.movement_type; }
  if ('link_kind' in b || 'link_ref' in b) {
    if (b.link_kind === null || b.link_kind === '') { if (b.link_ref != null && b.link_ref !== '') return bad('link_ref sem link_kind.'); set.link_kind = null; set.link_ref = null; }
    else {
      const kind = 'link_kind' in b ? b.link_kind : m.link_kind; const ref = 'link_ref' in b ? b.link_ref : kind === m.link_kind ? m.link_ref : null;
      const err = checkLink(db, id, kind, ref); if (err) return bad(err, /não encontrad/.test(err) ? 404 : 400);
      set.link_kind = kind; set.link_ref = kind === 'conjunta' ? 'conj_total' : String(ref);
    }
  }
  const cols = Object.keys(set);
  db.prepare(`UPDATE bank_movements SET ${cols.map((c) => `${c}=?`).join(',')}${cols.length ? ',' : ''} cat_manual=1, auto_class=0, updated_at=${NOW} WHERE id=?`).run(...cols.map((c) => set[c]), id);
  return { ok: true, item: one(db, id) };
}
// Desfaz a decisão manual: volta à classificação automática (recalculada na hora). Idempotente (sem decisão manual não muda nada).
function undoManual(db, id) {
  ensure(db);
  const m = db.prepare('SELECT * FROM bank_movements WHERE id=?').get(id); if (!m) return bad('Movimento não encontrado.', 404);
  if (!decided(m)) return { ok: true, changed: false, item: one(db, id) };
  db.prepare(`UPDATE bank_movements SET cat_manual=0, auto_class=0, category=NULL, status='ativo', link_kind=NULL, link_ref=NULL, movement_type='outro', updated_at=${NOW} WHERE id=?`).run(id);
  classify(db);
  return { ok: true, changed: true, item: one(db, id) };
}

// Preenche o ledger com extratos já importados (o sync pula arquivos sem mudança). Delega ao importador, que sabe reler da pasta de entrada. Idempotente; nunca toca em saldo nem conciliação.
function reprocessBankStatements(db, importer) { return importer.reprocessMovements(); }

// Classificação determinística e idempotente (G2/T23): ver movementclass.js. Nunca sobrescreve decisão manual.
function classify(db, opts) { return require('./movementclass').classify(db, opts); }

module.exports = { ensure, record, classify, removeFile, list, search, updateManual, undoManual, reprocessBankStatements, sweep, TYPES, STATUSES, LINK_KINDS, DDL };
