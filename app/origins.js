'use strict';
// Origem do extrato de conta (banco + agência + conta do OFX) -> conta cadastrada. Nunca há fallback silencioso para a conta principal:
//  - origem já vinculada: usa a conta vinculada;
//  - origem nova: só vincula SOZINHO no caso da primeira importação (exatamente 1 conta ativa, nenhuma origem vinculada em lugar nenhum);
//  - qualquer outra situação (identidade ausente, moeda diferente de BRL, 2+ contas, origem nova com outras já vinculadas, conta arquivada) vai para a fila de revisão (import_reviews).
// O número da conta NUNCA é gravado: guarda-se HMAC-SHA256 com um sal local (settings.origin_salt, gerado na primeira vez) + uma máscara curta.
const crypto = require('node:crypto');

const q1 = (db, sql, ...a) => db.prepare(sql).get(...a);
const REASON = {
  sem_identificacao: 'O arquivo não identifica a conta (banco/conta ausentes).',
  moeda: 'O extrato não está em reais (BRL); não foi usado para saldo.',
  data_futura: 'A data do saldo do arquivo é futura; não foi usado para saldo.',
  origem_desconhecida: 'Origem do extrato ainda não vinculada a uma conta. Escolha a conta (ou crie uma) para continuar.',
  conta_arquivada: 'A conta vinculada a esta origem está arquivada. Vincule a outra conta.',
  sem_conta: 'Nenhuma conta cadastrada para receber este extrato. Crie uma conta a partir da origem.',
};
const NOT_LINKABLE = new Set(['sem_identificacao', 'moeda', 'data_futura']); // vincular não resolve: o arquivo em si é inadequado

function salt(db) {
  let r = q1(db, "SELECT value FROM settings WHERE key='origin_salt'");
  if (!r) { db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('origin_salt',?)").run(crypto.randomBytes(16).toString('hex')); r = q1(db, "SELECT value FROM settings WHERE key='origin_salt'"); }
  return r.value;
}
const maskOf = (acct) => { const s = String(acct || '').replace(/\s/g, ''); const n = Math.min(4, Math.floor(s.length / 2)); return '••••' + (n ? s.slice(-n) : ''); };
// parsed.bankOrigin -> { ok, origin } | { ok:false, reason }
function identity(db, bo) {
  if (!bo || !bo.acctId) return { ok: false, reason: 'sem_identificacao', origin: null };
  const origin = { bank_id: bo.bankId || '', branch_id: bo.branchId || '', acct_hash: crypto.createHmac('sha256', salt(db)).update([bo.bankId || '', bo.branchId || '', bo.acctId].join('|')).digest('hex').slice(0, 32), acct_mask: maskOf(bo.acctId), org: bo.org || '', curdef: bo.curdef || '' };
  if (bo.curdef && bo.curdef !== 'BRL') return { ok: false, reason: 'moeda', origin };
  return { ok: true, origin };
}
const findOrigin = (db, o) => db.prepare('SELECT * FROM account_origins WHERE bank_id=? AND branch_id=? AND acct_hash=?').get(o.bank_id, o.branch_id, o.acct_hash);
function link(db, accountId, o) {
  const ex = findOrigin(db, o); if (ex) return ex.id;
  return Number(db.prepare("INSERT INTO account_origins(account_id,bank_id,branch_id,acct_hash,acct_mask,org,created_at) VALUES(?,?,?,?,?,?,datetime('now','localtime'))").run(accountId, o.bank_id, o.branch_id, o.acct_hash, o.acct_mask, o.org || '').lastInsertRowid);
}
// -> { acc, origin_id, how:'vinculada'|'primeira' } | { review: codigo }. `autoLink:false` (lote com mais de uma origem ainda sem vínculo) nunca vincula sozinho: vai para a revisão.
function resolve(db, o, { autoLink = true } = {}) {
  const ex = findOrigin(db, o);
  if (ex) { const acc = db.prepare('SELECT * FROM accounts WHERE id=?').get(ex.account_id); return acc && acc.active ? { acc, origin_id: ex.id, how: 'vinculada' } : { review: 'conta_arquivada' }; }
  const accs = db.prepare('SELECT * FROM accounts WHERE active=1 ORDER BY id').all();
  const nOrig = q1(db, 'SELECT COUNT(*) n FROM account_origins').n;
  if (!accs.length) return { review: 'sem_conta' };
  // primeira importação inequívoca: 1 conta ativa, nenhuma origem vinculada, e nenhuma OUTRA origem esperando na fila (senão a ordem dos arquivos decidiria a conta)
  const other = db.prepare("SELECT origin FROM import_reviews WHERE status='pendente'").all().some((r) => { try { const po = JSON.parse(r.origin); return po && po.acct_hash && (po.acct_hash !== o.acct_hash || po.bank_id !== o.bank_id || po.branch_id !== o.branch_id); } catch { return false; } });
  if (accs.length === 1 && nOrig === 0 && autoLink && !other) return { acc: accs[0], origin_id: link(db, accs[0].id, o), how: 'primeira' };
  return { review: 'origem_desconhecida' };
}
const listFor = (db, accountId) => db.prepare('SELECT id,bank_id,branch_id,acct_mask,org,created_at FROM account_origins WHERE account_id=? ORDER BY id').all(accountId);
function unlink(db, accountId, originId) {
  const r = db.prepare('DELETE FROM account_origins WHERE id=? AND account_id=?').run(originId, accountId);
  return r.changes ? { ok: true } : { error: 'Vínculo não encontrado.', status: 404 };
}
function upsertReview(db, file, stat, reason, origin, bb, date, rows) {
  const info = origin ? JSON.stringify({ bank_id: origin.bank_id, branch_id: origin.branch_id, acct_hash: origin.acct_hash, acct_mask: origin.acct_mask, org: origin.org, curdef: origin.curdef }) : null;
  db.prepare(`INSERT INTO import_reviews(file,mtime,size,reason,origin,balance,balance_date,rows,status,at) VALUES(?,?,?,?,?,?,?,?,'pendente',datetime('now','localtime'))
    ON CONFLICT(file) DO UPDATE SET mtime=excluded.mtime,size=excluded.size,reason=excluded.reason,origin=excluded.origin,balance=excluded.balance,balance_date=excluded.balance_date,rows=excluded.rows,status='pendente',at=excluded.at,resolved_at=NULL`)
    .run(file, stat.mtimeMs | 0, stat.size, reason, info, bb ? bb.amount : null, date, rows);
  return Number(q1(db, 'SELECT id FROM import_reviews WHERE file=?', file).id);
}
function listReviews(db, status = 'pendente') {
  return db.prepare('SELECT id,file,reason,origin,balance,balance_date,rows,status,at FROM import_reviews WHERE status=? ORDER BY id').all(status).map((r) => {
    let origin = null; try { origin = r.origin ? JSON.parse(r.origin) : null; } catch { origin = null; }
    if (origin) delete origin.acct_hash; // a API não precisa do hash
    return { id: r.id, file: r.file, code: r.reason, reason: REASON[r.reason] || r.reason, linkable: !NOT_LINKABLE.has(r.reason), origin, balance: r.balance, balance_date: r.balance_date, rows: r.rows, status: r.status, at: r.at };
  });
}

module.exports = { REASON, NOT_LINKABLE, identity, findOrigin, link, resolve, listFor, unlink, upsertReview, listReviews, maskOf };
