'use strict';
// Contas bancárias (saldo em conta) e histórico de saldos informados. O último saldo informado de cada conta é a âncora do fluxo diário.
// Nada é semeado: o usuário cadastra a conta e informa o saldo. Saldo em conta não é receita.
const L = require('./lib');

const r2 = L.round2;
const STALE_DAYS = 7;
const days = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 864e5);
const getAccount = (db, id) => db.prepare('SELECT * FROM accounts WHERE id=?').get(id);

function anchorOf(db, accountId) {
  return db.prepare('SELECT id,date,balance FROM account_balances WHERE account_id=? ORDER BY date DESC, id DESC LIMIT 1').get(accountId) || null;
}
function out(db, a, today) {
  const an = anchorOf(db, a.id);
  const d = an && today ? days(an.date, today) : null;
  return { id: a.id, name: a.name, active: !!a.active, balance: an ? an.balance : null, balance_date: an ? an.date : null, daysOld: d, stale: d !== null && d > STALE_DAYS,
    count: db.prepare('SELECT COUNT(*) n FROM account_balances WHERE account_id=?').get(a.id).n,
    origins: db.prepare('SELECT id,bank_id,branch_id,acct_mask,org FROM account_origins WHERE account_id=? ORDER BY id').all(a.id) }; // origens de extrato vinculadas (só máscara)
}
const listAccounts = (db, today) => db.prepare('SELECT * FROM accounts ORDER BY active DESC, id').all().map((a) => out(db, a, today));

function validName(v) { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s && s.length <= 60 ? s : null; }
function createAccount(db, b, today) {
  const name = validName(b.name); if (!name) return { error: 'Informe o nome da conta (até 60 caracteres).' };
  if (db.prepare('SELECT 1 x FROM accounts WHERE name=? COLLATE NOCASE').get(name)) return { error: 'Já existe uma conta com esse nome.', status: 409 };
  const id = Number(db.prepare('INSERT INTO accounts(name,active) VALUES(?,1)').run(name).lastInsertRowid);
  return { account: out(db, getAccount(db, id), today) };
}
function updateAccount(db, id, b, today) {
  const cur = getAccount(db, id); if (!cur) return { error: 'Conta não encontrada.', status: 404 };
  let name = cur.name;
  if (b.name !== undefined) {
    name = validName(b.name); if (!name) return { error: 'Informe o nome da conta (até 60 caracteres).' };
    if (db.prepare('SELECT 1 x FROM accounts WHERE name=? COLLATE NOCASE AND id<>?').get(name, id)) return { error: 'Já existe uma conta com esse nome.', status: 409 };
  }
  const pb = b.active === undefined ? null : L.parseBool(b.active); if (b.active !== undefined && pb === undefined) return { error: 'active deve ser verdadeiro ou falso.' };
  const active = b.active === undefined ? cur.active : (pb ? 1 : 0);
  db.prepare('UPDATE accounts SET name=?, active=? WHERE id=?').run(name, active, id);
  return { account: out(db, getAccount(db, id), today) };
}
// Arquiva se houver saldo informado ou compromisso vinculado; senão apaga.
function removeAccount(db, id) {
  if (!getAccount(db, id)) return { error: 'Conta não encontrada.', status: 404 };
  const used = db.prepare('SELECT COUNT(*) n FROM account_balances WHERE account_id=?').get(id).n
    + db.prepare('SELECT COUNT(*) n FROM loans WHERE account_id=?').get(id).n + db.prepare('SELECT COUNT(*) n FROM cards WHERE account_id=?').get(id).n
    + db.prepare('SELECT COUNT(*) n FROM account_origins WHERE account_id=?').get(id).n;
  if (used) { db.prepare('UPDATE accounts SET active=0 WHERE id=?').run(id); return { ok: true, archived: true, deleted: false }; }
  db.prepare('DELETE FROM accounts WHERE id=?').run(id);
  return { ok: true, archived: false, deleted: true };
}
// "Atualizar saldo": um saldo por conta e data (informar de novo no mesmo dia substitui).
function addBalance(db, id, b, today) {
  if (!getAccount(db, id)) return { error: 'Conta não encontrada.', status: 404 };
  const bal = b.balance === undefined || b.balance === null || b.balance === '' ? NaN : typeof b.balance === 'number' ? b.balance : L.parseMoney(b.balance);
  if (!Number.isFinite(bal) || Math.abs(bal) > 1e9) return { error: 'Informe o saldo (pode ser negativo).' };
  const date = b.date === undefined || b.date === null || b.date === '' ? today : b.date;
  if (!L.validDate(date)) return { error: 'Data inválida.' };
  if (today && date > today) return { error: 'A data do saldo não pode ser futura.' };
  // source 'manual': um saldo informado na tela não é sobrescrito por extrato da mesma data (importer.js); o inverso (você corrigir o do extrato) vale.
  db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,?,?,'manual') ON CONFLICT(account_id,date) DO UPDATE SET balance=excluded.balance, source='manual'").run(id, date, r2(bal));
  return { account: out(db, getAccount(db, id), today), balance: { date, balance: r2(bal) } };
}
const listBalances = (db, id) => db.prepare('SELECT id,date,balance,source FROM account_balances WHERE account_id=? ORDER BY date DESC, id DESC LIMIT 200').all(id);
function removeBalance(db, id, bid, today) {
  if (!getAccount(db, id)) return { error: 'Conta não encontrada.', status: 404 };
  const r = db.prepare('DELETE FROM account_balances WHERE id=? AND account_id=?').run(bid, id);
  if (!r.changes) return { error: 'Saldo não encontrado.', status: 404 };
  return { ok: true, account: out(db, getAccount(db, id), today) };
}

module.exports = { STALE_DAYS, getAccount, anchorOf, listAccounts, createAccount, updateAccount, removeAccount, addBalance, listBalances, removeBalance, days };
