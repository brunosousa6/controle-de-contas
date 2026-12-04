'use strict';
// Empréstimos/financiamentos com débito em conta (não são fatura de cartão). Valor da parcela é contratado: nunca projeção.
const L = require('./lib');
const M = require('./money');

const DEFAULT_CATEGORY = 'Financiamento do carro';
const MODALITY = 'Empréstimo (débito em conta)';
const r2 = L.round2;
const todayISO = require('./clock').todayISO; // relógio único (injetável só em teste)
const days = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 864e5);

// Contrato semeado só a partir de seed.local.js (pessoal, git-ignored); sem ele, seedLoan é no-op.
const localSeed = require('./localseed');

function genPayments(db, id, l, paidCount = 0) {
  const ins = db.prepare('INSERT OR IGNORE INTO loan_payments(loan_id,n,due_date,amount,status) VALUES(?,?,?,?,?)');
  for (let n = 1; n <= l.total_n; n++) ins.run(id, n, L.addMonths(l.first_due, n - 1), l.installment, n <= paidCount ? 'paga' : 'aberta');
}
function insertLoan(db, l) {
  const r = db.prepare(`INSERT INTO loans(name,lender,purpose,principal,monthly_rate,cet_year,installment,total_n,first_due,due_day,contract_total,active,note,category,released,iof,annual_rate,account_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?)`).run(l.name, l.lender, l.purpose, l.principal, l.monthly_rate, l.cet_year, l.installment, l.total_n, l.first_due, l.due_day, l.contract_total, l.note, l.category, l.released, l.iof, l.annual_rate, l.account_id ?? null);
  const id = Number(r.lastInsertRowid); genPayments(db, id, l, l.paid_count || 0); return id;
}
function seedLoan(db) {
  const SEED = localSeed().loan;
  if (!SEED || db.prepare("SELECT 1 x FROM settings WHERE key='seed_loan_v1'").get()) return false;
  insertLoan(db, SEED);
  db.prepare("INSERT INTO settings(key,value) VALUES('seed_loan_v1','1')").run();
  return true;
}

// Número JS já é número (26.061 não pode virar 26061 por parecer milhar); só texto passa pelo parser pt-BR.
const numOrNull = (v) => (v === undefined || v === null || v === '' ? null : typeof v === 'number' ? (Number.isFinite(v) ? v : NaN) : L.parseMoney(v));
function validateLoan(b, cur = null) {
  const o = {}; const str = (k, max) => { if (b[k] !== undefined) o[k] = String(b[k] ?? '').trim().slice(0, max); };
  str('name', 80); str('lender', 80); str('purpose', 120); str('note', 600); str('category', 60);
  if (!cur && !o.name) return { error: 'Informe o nome do empréstimo.' };
  if (o.name !== undefined && !o.name) return { error: 'Informe o nome do empréstimo.' };
  const money = (k, label, { req = false, min = 0, max = 1e9 } = {}) => {
    if (b[k] === undefined) { if (req && !cur) return `Informe ${label}.`; return null; }
    const n = numOrNull(b[k]); if (n === null) { if (req) return `Informe ${label}.`; o[k] = null; return null; }
    if (!Number.isFinite(n) || n < min || n > max) return `${label} inválido.`;
    o[k] = n; return null;
  };
  for (const e of [money('principal', 'o valor financiado', { req: true, min: 0.01 }), money('installment', 'o valor da parcela', { req: true, min: 0.01 }), money('monthly_rate', 'a taxa mensal (%)', { max: 100 }),
    money('cet_year', 'o CET anual (%)', { max: 1000 }), money('annual_rate', 'a taxa anual (%)', { max: 1000 }), money('contract_total', 'o total do contrato'), money('released', 'o valor liberado'), money('iof', 'o IOF')]) if (e) return { error: e };
  if (b.total_n !== undefined || !cur) { const n = Number(b.total_n); if (!Number.isInteger(n) || n < 1 || n > 120) return { error: 'Número de parcelas inválido (1 a 120).' }; o.total_n = n; }
  if (b.first_due !== undefined || !cur) { if (!L.validDate(b.first_due)) return { error: 'Data do primeiro vencimento inválida.' }; o.first_due = b.first_due; o.due_day = +b.first_due.slice(8, 10); }
  if (b.active !== undefined) { const a = L.parseBool(b.active); if (a === undefined) return { error: "active deve ser verdadeiro ou falso." }; o.active = a ? 1 : 0; }
  if (b.account_id !== undefined) { if (b.account_id === null || b.account_id === '') o.account_id = null; else { const a = Number(b.account_id); if (!Number.isInteger(a) || a < 1) return { error: 'Conta inválida.' }; o.account_id = a; } }
  if (!cur) {
    const pc = b.paid_count === undefined || b.paid_count === '' ? 0 : Number(b.paid_count);
    if (!Number.isInteger(pc) || pc < 0 || pc > o.total_n) return { error: 'Quantidade de parcelas pagas inválida.' };
    o.paid_count = pc;
  }
  return { value: o };
}

const getLoan = (db, id) => db.prepare('SELECT * FROM loans WHERE id=?').get(id);
function createLoan(db, b) {
  const v = validateLoan(b); if (v.error) return v;
  const l = { lender: '', purpose: '', note: '', category: 'Empréstimos', monthly_rate: null, cet_year: null, contract_total: null, released: null, iof: null, annual_rate: null, ...v.value };
  let id; db.exec('BEGIN'); try { id = insertLoan(db, l); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { loan: getLoan(db, id) };
}
function updateLoan(db, id, b) {
  const cur = getLoan(db, id); if (!cur) return { error: 'Empréstimo não encontrado.', status: 404 };
  const v = validateLoan(b, cur); if (v.error) return v;
  const n = { ...cur, ...v.value };
  if (n.total_n !== cur.total_n || n.first_due !== cur.first_due) return { error: 'Número de parcelas e primeiro vencimento não podem mudar; crie outro contrato.' };
  db.prepare(`UPDATE loans SET name=?,lender=?,purpose=?,principal=?,monthly_rate=?,cet_year=?,installment=?,contract_total=?,active=?,note=?,category=?,released=?,iof=?,annual_rate=?,account_id=? WHERE id=?`)
    .run(n.name, n.lender, n.purpose, n.principal, n.monthly_rate, n.cet_year, n.installment, n.contract_total, n.active, n.note, n.category, n.released, n.iof, n.annual_rate, n.account_id ?? null, id);
  if (n.installment !== cur.installment) db.prepare("UPDATE loan_payments SET amount=? WHERE loan_id=? AND status<>'paga'").run(n.installment, id);
  return { loan: getLoan(db, id) };
}
function removeLoan(db, id) {
  if (!getLoan(db, id)) return { error: 'Empréstimo não encontrado.', status: 404 };
  if (db.prepare("SELECT 1 x FROM loan_payments WHERE loan_id=? AND status='paga' LIMIT 1").get(id)) { db.prepare('UPDATE loans SET active=0 WHERE id=?').run(id); return { ok: true, archived: true, deleted: false }; }
  db.prepare('DELETE FROM loan_payments WHERE loan_id=?').run(id); db.prepare('DELETE FROM loans WHERE id=?').run(id);
  return { ok: true, archived: false, deleted: true };
}
// Marca uma parcela (ou "pagas até n"). Nunca muda status por conta própria: vencida e não marcada = "conferir".
function setPayment(db, id, n, b) {
  if (!getLoan(db, id)) return { error: 'Empréstimo não encontrado.', status: 404 };
  if (!['paga', 'aberta'].includes(b.status)) return { error: "Status deve ser 'paga' ou 'aberta'." };
  if (!db.prepare('SELECT 1 x FROM loan_payments WHERE loan_id=? AND n=?').get(id, n)) return { error: 'Parcela não encontrada.', status: 404 };
  let pd = null;
  if (b.status === 'paga' && b.paid_date !== undefined && b.paid_date !== null && b.paid_date !== '') { if (!L.validDate(b.paid_date)) return { error: 'Data do pagamento inválida.' }; pd = b.paid_date; }
  db.prepare('UPDATE loan_payments SET status=?, paid_date=? WHERE loan_id=? AND n=?').run(b.status, pd, id, n);
  return { ok: true };
}
function setPaidUntil(db, id, b) {
  const l = getLoan(db, id); if (!l) return { error: 'Empréstimo não encontrado.', status: 404 };
  const k = Number(b.paid_until); if (!Number.isInteger(k) || k < 0 || k > l.total_n) return { error: 'paid_until inválido.' };
  db.prepare("UPDATE loan_payments SET status=CASE WHEN n<=? THEN 'paga' ELSE 'aberta' END, paid_date=CASE WHEN n<=? THEN paid_date ELSE NULL END WHERE loan_id=?").run(k, k, id);
  return { ok: true };
}

function summarize(db, l, asOf) {
  const pays = db.prepare('SELECT n,due_date,amount,status,paid_date FROM loan_payments WHERE loan_id=? ORDER BY n').all(l.id)
    .map((p) => ({ ...p, stored: p.status, status: p.status === 'paga' ? 'paga' : (p.due_date < asOf ? 'conferir' : 'aberta') }));
  const open = pays.filter((p) => p.status !== 'paga'), paid = pays.filter((p) => p.status === 'paga');
  const sum = (a) => M.sumReais(a, (p) => p.amount); // centavos inteiros
  const aPagar = sum(open), pago = sum(paid), instTotal = sum(pays);
  const r = l.monthly_rate != null ? l.monthly_rate / 100 : null;
  const pv = r === null ? null : r2(open.reduce((a, p) => a + p.amount / Math.pow(1 + r, Math.max(0, days(asOf, p.due_date)) / 30), 0));
  return {
    id: l.id, account_id: l.account_id ?? null, name: l.name, lender: l.lender, purpose: l.purpose, category: l.category, active: !!l.active, principal: l.principal, released: l.released, iof: l.iof,
    monthly_rate: l.monthly_rate, annual_rate: l.annual_rate, cet_year: l.cet_year, installment: l.installment, total_n: l.total_n, first_due: l.first_due,
    last_due: pays.length ? pays[pays.length - 1].due_date : null, due_day: l.due_day, contract_total: l.contract_total, installmentsTotal: instTotal,
    contractDiff: l.contract_total != null ? M.addReais(l.contract_total, -instTotal) : null, note: l.note,
    paidCount: paid.length, openCount: open.length, conferirCount: open.filter((p) => p.status === 'conferir').length, pago, aPagar,
    jurosTotais: l.contract_total != null ? M.addReais(l.contract_total, -l.principal) : M.addReais(instTotal, -l.principal), jurosPorParcelas: M.addReais(instTotal, -l.principal),
    nextDue: open.length ? open[0] : null, saldoDevedorEstimado: pv, jurosRestantesEstimados: pv === null ? null : M.addReais(aPagar, -pv),
    estimate: { asOf, method: 'valor presente das parcelas abertas pela taxa mensal do contrato (dias/30)', label: `Estimativa; a quitação real é informada só no app ${String(l.lender || '').replace(/\s*\(.*$/, '').trim() ? 'do ' + String(l.lender).replace(/\s*\(.*$/, '').trim() : 'da instituição'}.` },
    payments: pays,
  };
}
const listLoans = (db, asOf = todayISO(), { onlyActive = false } = {}) =>
  db.prepare(`SELECT * FROM loans ${onlyActive ? 'WHERE active=1' : ''} ORDER BY active DESC, id`).all().map((l) => summarize(db, l, asOf));

// Mês -> { total, items } somando parcelas contratadas de empréstimos ativos (qualquer status), e último mês com parcela.
function emprestimosByMonth(db) {
  const m = new Map(), tc = new Map(); let last = null; // tc: total do mês em centavos inteiros (fora do objeto devolvido)
  for (const p of db.prepare('SELECT p.loan_id,p.n,p.due_date,p.amount,p.status,l.name,l.category FROM loan_payments p JOIN loans l ON l.id=p.loan_id WHERE l.active=1 ORDER BY p.due_date').all()) {
    const k = p.due_date.slice(0, 7); const e = m.get(k) || { total: 0, items: [] };
    tc.set(k, (tc.get(k) || 0) + M.toCents(p.amount)); e.total = M.fromCents(tc.get(k)); e.items.push({ loan_id: p.loan_id, name: p.name, category: p.category, n: p.n, due_date: p.due_date, amount: p.amount, status: p.status }); m.set(k, e);
    if (!last || k > last) last = k;
  }
  return { byMonth: m, last };
}

module.exports = { DEFAULT_CATEGORY, MODALITY, seedLoan, validateLoan, createLoan, updateLoan, removeLoan, setPayment, setPaidUntil, getLoan, listLoans, summarize, emprestimosByMonth, todayISO };
