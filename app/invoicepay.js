'use strict';
// Pagamentos de fatura de cartão (integral, parcial, antecipado) — registro único, em centavos, idempotente pela referência de origem.
// Regras (pacote de correções de faturas, G1/G3):
//  - Pagamento NÃO é gasto nem receita: baixa uma obrigação existente. O gasto da fatura (soma das compras − estornos) nunca muda por causa dele.
//  - Saldo restante = max(0, obrigação − pagamentos APLICADOS). O que passa da obrigação é `excesso` a conferir: só vira crédito do cartão com evidência do emissor (credits.js).
//  - Mesma operação vista em duas fontes (extrato do banco e fatura do cartão) = UM pagamento com DUAS referências (invoice_payment_refs, UNIQUE(source_type, source_ref)).
//  - Marca legada de "paga" (cash_marks.paid_date na chave fatura:<cartão>:<mês>) continua valendo como quitação integral: o que faltava depois dos pagamentos registrados
//    saiu na data da marca. Nunca se soma a marca com os pagamentos (sem dupla contagem).
//  - Estados: aplicado (conta no saldo), sugerido (proposta de fatura, não conta), nao_alocado (sem fatura conhecida, não conta), revertido (desfeito; histórico preservado).
const L = require('./lib');
const M = require('./money');

const SOURCE_TYPES = ['extrato', 'fatura_pdf', 'fatura_ofx', 'fatura_csv', 'manual'];
const STATUSES = ['aplicado', 'sugerido', 'nao_alocado', 'revertido'];
const DDL = `CREATE TABLE IF NOT EXISTS invoice_payments(id INTEGER PRIMARY KEY, card_id INTEGER, invoice_month TEXT, amount_cents INTEGER NOT NULL CHECK(amount_cents > 0), date TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('aplicado','sugerido','nao_alocado','revertido')), origin TEXT NOT NULL, account_id INTEGER, note TEXT NOT NULL DEFAULT '', evidence TEXT,
  created_at TEXT, reversed_at TEXT, reverse_reason TEXT);
CREATE TABLE IF NOT EXISTS invoice_payment_refs(id INTEGER PRIMARY KEY, payment_id INTEGER NOT NULL, source_type TEXT NOT NULL, source_ref TEXT NOT NULL, at TEXT, UNIQUE(source_type, source_ref));
CREATE INDEX IF NOT EXISTS ix_invpay_card_month ON invoice_payments(card_id, invoice_month); CREATE INDEX IF NOT EXISTS ix_invpay_ref_payment ON invoice_payment_refs(payment_id);`;
const now = "datetime('now','localtime')";
const fail = (error, status = 400) => ({ error, status });

// ---------------------------------------------------------------- núcleo puro
// grossCents: obrigação da fatura (compras − estornos − crédito do cartão usado), centavos. payments: [{ amountCents, date }] só os APLICADOS.
// legacyPaidDate: data da marca "paga" (cash_marks) ou null. Devolve centavos inteiros e o status da fatura quanto ao pagamento.
function state({ grossCents, payments = [], legacyPaidDate = null }) {
  const gross = Math.max(0, Math.round(grossCents || 0));
  const applied = payments.reduce((a, p) => a + p.amountCents, 0);
  const remaining = Math.max(0, gross - applied); // o que ainda sai do caixa (sem a marca legada)
  const excess = Math.max(0, applied - gross);
  const lastDate = payments.reduce((d, p) => (p.date > d ? p.date : d), '') || null;
  let status;
  if (gross === 0 && !applied) status = 'sem_valor';
  else if (legacyPaidDate || (applied > 0 && remaining === 0)) status = 'quitada';
  else if (applied > 0) status = 'parcial';
  else status = 'em_aberto';
  return { grossCents: gross, appliedCents: applied, remainingCents: remaining, residualCents: status === 'quitada' ? 0 : remaining, excessCents: excess, status, lastPaymentDate: lastDate, legacyPaidDate: legacyPaidDate || null };
}

// ---------------------------------------------------------------- banco
function ensure(db) { db.exec(DDL); }
const getPayment = (db, id) => db.prepare('SELECT * FROM invoice_payments WHERE id=?').get(id);
const refsOf = (db, id) => db.prepare('SELECT source_type, source_ref, at FROM invoice_payment_refs WHERE payment_id=? ORDER BY id').all(id).map((r) => ({ ...r }));
const byRef = (db, type, ref) => db.prepare('SELECT p.* FROM invoice_payment_refs r JOIN invoice_payments p ON p.id=r.payment_id WHERE r.source_type=? AND r.source_ref=?').get(type, String(ref));
const out = (db, p) => (p ? {
  id: p.id, cardId: p.card_id, month: p.invoice_month, amount: M.fromCents(p.amount_cents), amountCents: p.amount_cents, date: p.date, status: p.status, origin: p.origin, accountId: p.account_id,
  note: p.note, evidence: p.evidence ? JSON.parse(p.evidence) : [], createdAt: p.created_at, reversedAt: p.reversed_at, reverseReason: p.reverse_reason, refs: refsOf(db, p.id),
} : null);

// Grava um pagamento (idempotente pela referência de origem: a mesma referência devolve o registro existente, sem duplicar).
// o: { cardId, month, amount (reais) | amountCents, date, sourceType, sourceRef, status='aplicado', note, accountId, evidence:[] }
function record(db, o) {
  const amountCents = o.amountCents !== undefined ? Math.round(Number(o.amountCents)) : M.toCents(o.amount);
  if (!(amountCents > 0)) return fail('Valor do pagamento deve ser positivo.');
  if (!L.validDate(o.date)) return fail('Data do pagamento inválida.');
  if (!SOURCE_TYPES.includes(o.sourceType)) return fail('Origem do pagamento inválida.');
  if (!o.sourceRef) return fail('Referência de origem obrigatória.');
  const status = o.status || 'aplicado';
  if (!STATUSES.includes(status) || status === 'revertido') return fail('Estado do pagamento inválido.');
  const month = o.month || null; const cardId = o.cardId == null ? null : Number(o.cardId);
  if (status !== 'nao_alocado' && (!cardId || !L.isYM(month))) return fail('Informe o cartão e o mês da fatura.');
  if (cardId && !db.prepare('SELECT 1 x FROM cards WHERE id=?').get(cardId)) return fail('Cartão não encontrado.', 404);
  const ex = byRef(db, o.sourceType, o.sourceRef);
  if (ex && ex.status === 'revertido' && o.reactivate) { // decisão NOVA do usuário sobre a mesma linha (ex.: desfez e vinculou de novo): reativa o mesmo registro, com o destino atual
    db.prepare("UPDATE invoice_payments SET card_id=?, invoice_month=?, amount_cents=?, date=?, status=?, reversed_at=NULL, reverse_reason=NULL, note=? WHERE id=?").run(cardId, month, amountCents, o.date, status, String(o.note || '').slice(0, 200), ex.id);
    return { ok: true, created: false, reactivated: true, payment: out(db, getPayment(db, ex.id)) };
  }
  if (ex) return { ok: true, created: false, payment: out(db, ex) };
  const id = Number(db.prepare(`INSERT INTO invoice_payments(card_id,invoice_month,amount_cents,date,status,origin,account_id,note,evidence,created_at) VALUES(?,?,?,?,?,?,?,?,?,${now})`)
    .run(cardId, month, amountCents, o.date, status, o.sourceType, o.accountId ?? null, String(o.note || '').slice(0, 200), JSON.stringify(o.evidence || [])).lastInsertRowid);
  db.prepare(`INSERT INTO invoice_payment_refs(payment_id,source_type,source_ref,at) VALUES(?,?,?,${now})`).run(id, o.sourceType, String(o.sourceRef));
  return { ok: true, created: true, payment: out(db, getPayment(db, id)) };
}
// Acrescenta a outra fonte da MESMA operação (ex.: o pagamento do extrato aparece depois na fatura do cartão). Idempotente.
function addRef(db, id, sourceType, sourceRef) {
  if (!SOURCE_TYPES.includes(sourceType)) return fail('Origem inválida.');
  const ex = db.prepare('SELECT payment_id FROM invoice_payment_refs WHERE source_type=? AND source_ref=?').get(sourceType, String(sourceRef));
  if (ex) return ex.payment_id === id ? { ok: true, created: false } : fail('Referência já ligada a outro pagamento.', 409);
  db.prepare(`INSERT INTO invoice_payment_refs(payment_id,source_type,source_ref,at) VALUES(?,?,?,${now})`).run(id, sourceType, String(sourceRef));
  return { ok: true, created: true };
}
// Desfaz sem apagar: status 'revertido' + data e motivo. A referência continua gravada, então a mesma importação não recria o pagamento.
function reverse(db, id, reason = 'desfeito pelo usuário') {
  const p = getPayment(db, id); if (!p) return fail('Pagamento não encontrado.', 404);
  if (p.status === 'revertido') return { ok: true, payment: out(db, p) };
  db.prepare(`UPDATE invoice_payments SET status='revertido', reversed_at=${now}, reverse_reason=? WHERE id=?`).run(String(reason).slice(0, 200), id);
  return { ok: true, payment: out(db, getPayment(db, id)) };
}
const reverseRef = (db, type, ref, reason) => { const p = byRef(db, type, ref); return p && p.status !== 'revertido' ? reverse(db, p.id, reason) : null; };
// Confirma/realoca um pagamento sugerido ou não alocado numa fatura (cartão + mês). Revertido não volta: registre de novo.
function allocate(db, id, { cardId, month }) {
  const p = getPayment(db, id); if (!p) return fail('Pagamento não encontrado.', 404);
  if (p.status === 'revertido') return fail('Pagamento desfeito não pode ser alocado.', 409);
  const cid = Number(cardId); if (!cid || !L.isYM(month)) return fail('Informe o cartão e o mês da fatura.');
  if (!db.prepare('SELECT 1 x FROM cards WHERE id=?').get(cid)) return fail('Cartão não encontrado.', 404);
  db.prepare("UPDATE invoice_payments SET card_id=?, invoice_month=?, status='aplicado' WHERE id=?").run(cid, month, id);
  return { ok: true, payment: out(db, getPayment(db, id)) };
}
function list(db, { cardId = null, month = null, status = null } = {}) {
  const w = []; const a = [];
  if (cardId != null) { w.push('card_id=?'); a.push(Number(cardId)); }
  if (month) { w.push('invoice_month=?'); a.push(month); }
  if (status) { w.push('status=?'); a.push(status); }
  return db.prepare(`SELECT * FROM invoice_payments ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY date, id`).all(...a).map((p) => out(db, p));
}
// Map `${cardId}|${AAAA-MM}` -> [{ id, amountCents, date, accountId, origin }] dos pagamentos APLICADOS (uma consulta só, para fluxo e resumo).
function appliedMap(db) {
  const m = new Map();
  for (const p of db.prepare("SELECT id,card_id,invoice_month,amount_cents,date,account_id,origin FROM invoice_payments WHERE status='aplicado' AND card_id IS NOT NULL ORDER BY date, id").all()) {
    const k = `${p.card_id}|${p.invoice_month}`; if (!m.has(k)) m.set(k, []);
    m.get(k).push({ id: p.id, cardId: p.card_id, month: p.invoice_month, amountCents: p.amount_cents, date: p.date, accountId: p.account_id, origin: p.origin });
  }
  return m;
}
// Parcial confirmado na central antes desta tabela (recon_items kind='parcial', state='confirmado', chave fatura:*) vira pagamento aplicado. Idempotente pela referência.
function backfill(db) {
  for (const it of db.prepare("SELECT row_uid,row_date,row_amount,keys,account_id FROM recon_items WHERE kind='parcial' AND state='confirmado'").all()) {
    let ks = []; try { ks = JSON.parse(it.keys); } catch { ks = []; }
    const k = /^fatura:(\d+):(\d{4}-\d{2})$/.exec(ks[0] || ''); if (!k || +k[1] === 0) continue;
    if (byRef(db, 'extrato', it.row_uid)) continue;
    record(db, { cardId: +k[1], month: k[2], amount: it.row_amount, date: it.row_date, sourceType: 'extrato', sourceRef: it.row_uid, accountId: it.account_id, note: 'pagamento parcial confirmado na central', evidence: ['pagamento parcial confirmado pelo usuário'] });
  }
}
const faturaKey = (key) => { const k = /^fatura:(\d+):(\d{4}-\d{2})$/.exec(String(key || '')); return k && +k[1] > 0 ? { cardId: +k[1], month: k[2] } : null; };

module.exports = { state, ensure, record, addRef, reverse, reverseRef, allocate, list, appliedMap, backfill, faturaKey, getPayment: (db, id) => out(db, getPayment(db, id)), SOURCE_TYPES, STATUSES, DDL };
