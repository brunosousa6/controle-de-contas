'use strict';
// Pagamentos de fatura de cartão (integral, parcial, antecipado) — registro único, em centavos, idempotente pela referência de origem.
// Regras (pacote de correções de faturas, G1/G3):
//  - Pagamento NÃO é gasto nem receita: baixa uma obrigação existente. O gasto da fatura (soma das compras − estornos) nunca muda por causa dele.
//  - Saldo restante = max(0, obrigação − pagamentos APLICADOS). O que passa da obrigação é `excesso` a conferir: só vira crédito do cartão com evidência do emissor (credits.js).
//  - Mesma operação vista em duas fontes (extrato do banco e fatura do cartão) = UM pagamento com DUAS referências (invoice_payment_refs, UNIQUE(source_type, source_ref)).
//  - Marca legada de "paga" (cash_marks.paid_date na chave fatura:<cartão>:<mês>) continua valendo como quitação integral: o que faltava depois dos pagamentos registrados
//    saiu na data da marca. Nunca se soma a marca com os pagamentos (sem dupla contagem).
//  - Estados: aplicado (conta no saldo), sugerido (proposta de fatura, não conta), nao_alocado (sem fatura conhecida, não conta), revertido (desfeito; histórico preservado).
// T11 (decisão do dono): um pagamento visto em várias fontes é UM pagamento lógico.
//  - "Desvincular evidência" (unlinkRef) tira só aquela fonte: a referência fica gravada com `unlinked_at` (histórico + lápide da fonte: reimportar não a religa). O pagamento segue
//    `aplicado` enquanto restar ao menos uma referência válida (unlinked_at IS NULL). Ao desvincular a ÚLTIMA, o pagamento NÃO é revertido em silêncio: vira `sugerido` com
//    `review_reason='sem_fonte'` (não conta no saldo; o CHECK de status não muda) e o usuário decide (Confirmar com ciência ou Desfazer pagamento).
//  - "Desfazer pagamento" (undoPayment) é a ação financeira explícita: status `revertido` com todas as referências mantidas = lápide. Reimportar qualquer fonte nunca reativa;
//    só `reactivate` (ação explícita do usuário). previewUndo é o dry-run (impacto na fatura e no fluxo) e não escreve nada.
//  - Fontes divergentes (valor, data além da tolerância ou cartão diferente) viram `sugerido` com `review_reason='divergente…'`: nunca fundem nem escolhem em silêncio, e a
//    aplicação automática por valor não os toca.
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
// Colunas aditivas do T11 (CREATE TABLE IF NOT EXISTS não acrescenta colunas a bancos já existentes): referência desvinculada + motivo de revisão do pagamento.
const ADD_COLS = [['invoice_payment_refs', 'unlinked_at', 'TEXT'], ['invoice_payment_refs', 'unlink_reason', 'TEXT'], ['invoice_payments', 'review_reason', 'TEXT']];
function ensure(db) {
  db.exec(DDL);
  for (const [t, c, ty] of ADD_COLS) if (!db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${ty}`);
}
// Ação composta atômica mesmo quando já há transação aberta (Recon.undo roda dentro de BEGIN): SAVEPOINT aninha.
function sp(db, fn) { db.exec('SAVEPOINT ip_sp'); let r; try { r = fn(); } catch (e) { db.exec('ROLLBACK TO ip_sp'); db.exec('RELEASE ip_sp'); throw e; } if (r && r.error) db.exec('ROLLBACK TO ip_sp'); db.exec('RELEASE ip_sp'); return r; }
const getPayment = (db, id) => db.prepare('SELECT * FROM invoice_payments WHERE id=?').get(id);
const refsOf = (db, id) => db.prepare('SELECT id, source_type, source_ref, at, unlinked_at, unlink_reason FROM invoice_payment_refs WHERE payment_id=? ORDER BY id').all(id).map((r) => ({ id: r.id, source_type: r.source_type, source_ref: r.source_ref, at: r.at, unlinkedAt: r.unlinked_at, unlinkReason: r.unlink_reason, valid: !r.unlinked_at }));
const byRef = (db, type, ref) => db.prepare('SELECT p.* FROM invoice_payment_refs r JOIN invoice_payments p ON p.id=r.payment_id WHERE r.source_type=? AND r.source_ref=?').get(type, String(ref));
const out = (db, p) => (p ? {
  id: p.id, cardId: p.card_id, month: p.invoice_month, amount: M.fromCents(p.amount_cents), amountCents: p.amount_cents, date: p.date, status: p.status, origin: p.origin, accountId: p.account_id,
  note: p.note, evidence: p.evidence ? JSON.parse(p.evidence) : [], createdAt: p.created_at, reversedAt: p.reversed_at, reverseReason: p.reverse_reason, reviewReason: p.review_reason || null, mergeCandidate: mergeCandidateOf(db, p), refs: refsOf(db, p.id),
} : null);
// Item divergente (review_reason 'divergente:<tipo>:#N') cujo candidato N ainda é um pagamento vivo: pode ser a MESMA operação vista em duas fontes. Só informativo: a mesclagem é explícita (merge).
function mergeCandidateOf(db, p) {
  const k = /^divergente:([^:]+):#(\d+)$/.exec(p.review_reason || ''); if (!k || p.status === 'revertido') return null;
  const t = db.prepare('SELECT id,card_id,status FROM invoice_payments WHERE id=?').get(+k[2]); if (!t || t.status === 'revertido' || t.id === p.id) return null;
  return { into: t.id, kind: k[1], sameCard: t.card_id === p.card_id };
}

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
  const exRefValid = ex ? !!db.prepare('SELECT 1 x FROM invoice_payment_refs WHERE source_type=? AND source_ref=? AND unlinked_at IS NULL').get(o.sourceType, String(o.sourceRef)) : false;
  if (ex && ex.status === 'revertido' && o.reactivate && exRefValid) { // decisão NOVA do usuário sobre a mesma linha (ex.: desfez e vinculou de novo): reativa o mesmo registro, com o destino atual
    db.prepare("UPDATE invoice_payments SET card_id=?, invoice_month=?, amount_cents=?, date=?, status=?, reversed_at=NULL, reverse_reason=NULL, note=? WHERE id=?").run(cardId, month, amountCents, o.date, status, String(o.note || '').slice(0, 200), ex.id);
    return { ok: true, created: false, reactivated: true, payment: out(db, getPayment(db, ex.id)) };
  }
  if (ex) return { ok: true, created: false, payment: out(db, ex) };
  // Linha do EXTRATO cuja mesma operação já veio da fatura do cartão (PDF/OFX/CSV, aplicada ou sugerida, ainda sem referência de extrato) e é ÚNICA: junta as referências
  // num pagamento só (nunca dois). O destino decidido agora (cartão/mês) prevalece e o registro fica aplicado.
  if (o.sourceType === 'extrato' && cardId && status === 'aplicado') {
    const tw = db.prepare(`SELECT p.* FROM invoice_payments p WHERE p.status IN ('aplicado','sugerido','nao_alocado') AND p.card_id=? AND p.amount_cents=?
      AND p.review_reason IS NULL
      AND EXISTS (SELECT 1 FROM invoice_payment_refs r WHERE r.payment_id=p.id AND r.unlinked_at IS NULL AND r.source_type IN ('fatura_pdf','fatura_ofx','fatura_csv'))
      AND NOT EXISTS (SELECT 1 FROM invoice_payment_refs r WHERE r.payment_id=p.id AND r.source_type='extrato')`).all(cardId, amountCents).filter((p) => dayDiff(p.date, o.date) <= 5);
    if (tw.length === 1) {
      db.prepare("UPDATE invoice_payments SET card_id=?, invoice_month=?, status='aplicado', account_id=COALESCE(account_id, ?) WHERE id=?").run(cardId, month, o.accountId ?? null, tw[0].id);
      addRef(db, tw[0].id, o.sourceType, o.sourceRef);
      return { ok: true, created: false, merged: true, payment: out(db, getPayment(db, tw[0].id)) };
    }
  }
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
// ---- T11: fontes, desvincular, desfazer (com prévia) e reativar ----
const REVIEW_TEXT = { sem_fonte: 'sem nenhuma fonte válida' };
const reviewText = (r) => (String(r || '').startsWith('divergente') ? 'fontes divergentes (valor, data ou cartão)' : REVIEW_TEXT[r] || String(r || ''));
const validRefs = (db, id) => db.prepare('SELECT COUNT(*) n FROM invoice_payment_refs WHERE payment_id=? AND unlinked_at IS NULL').get(id).n;
// Desfaz o pagamento lógico inteiro (ação financeira explícita; a rota exige confirmação). Sem apagar: status 'revertido' + data e motivo; TODAS as referências ficam gravadas = lápide
// (a mesma importação não recria nem reativa o pagamento). A confirmação do extrato na central vira 'desfeito' para a central não mostrá-la como baixa viva.
function reverse(db, id, reason = 'desfeito pelo usuário') {
  const p = getPayment(db, id); if (!p) return fail('Pagamento não encontrado.', 404);
  if (p.status === 'revertido') return { ok: true, payment: out(db, p) };
  return sp(db, () => {
    db.prepare(`UPDATE invoice_payments SET status='revertido', reversed_at=${now}, reverse_reason=?, review_reason=NULL WHERE id=?`).run(String(reason).slice(0, 200), id);
    for (const r of db.prepare("SELECT source_ref FROM invoice_payment_refs WHERE payment_id=? AND source_type='extrato'").all(id)) tombstoneItem(db, r.source_ref);
    return { ok: true, payment: out(db, getPayment(db, id)) };
  });
}
const undoPayment = reverse;
function tombstoneItem(db, rowUid) {
  db.prepare("UPDATE recon_items SET state='desfeito', reason='baixa desfeita pelo usuário', decided_at=COALESCE(decided_at, datetime('now','localtime')) WHERE row_uid=? AND kind='parcial' AND state='confirmado'").run(rowUid);
}
// Desvincula UMA fonte (referência) sem tocar nas demais: guarda a referência com `unlinked_at` (histórico + lápide da fonte). Se era a última fonte válida de um pagamento
// aplicado, o pagamento vai para revisão (sugerido + review_reason='sem_fonte'): deixa de contar até o usuário decidir, mas nada é revertido nem apagado em silêncio.
function unlinkRef(db, id, refId, reason = 'evidência desvinculada pelo usuário') {
  const p = getPayment(db, id); if (!p) return fail('Pagamento não encontrado.', 404);
  const r = db.prepare('SELECT * FROM invoice_payment_refs WHERE id=? AND payment_id=?').get(refId, id); if (!r) return fail('Fonte não encontrada neste pagamento.', 404);
  if (r.source_type === 'manual') return fail('Pagamento informado por você não tem fonte externa para desvincular: use Desfazer pagamento.', 409);
  if (r.unlinked_at) return { ok: true, unlinked: false, payment: out(db, p) };
  return sp(db, () => {
    db.prepare(`UPDATE invoice_payment_refs SET unlinked_at=${now}, unlink_reason=? WHERE id=?`).run(String(reason).slice(0, 200), refId);
    if (r.source_type === 'extrato') tombstoneItem(db, r.source_ref);
    let review = false;
    if (p.status !== 'revertido' && !validRefs(db, id)) {
      review = true;
      db.prepare("UPDATE invoice_payments SET status=CASE WHEN status='aplicado' THEN 'sugerido' ELSE status END, review_reason=COALESCE(review_reason,'sem_fonte') WHERE id=?").run(id);
    }
    return { ok: true, unlinked: true, review, payment: out(db, getPayment(db, id)) };
  });
}
// Compatível com quem desfaz "pela referência" (central de revisão, Saldo): agora desvincula SÓ aquela fonte (ver unlinkRef). null = referência desconhecida ou já desvinculada.
const reverseRef = (db, type, ref, reason) => {
  const r = db.prepare('SELECT id, payment_id, unlinked_at FROM invoice_payment_refs WHERE source_type=? AND source_ref=?').get(type, String(ref));
  return r && !r.unlinked_at ? unlinkRef(db, r.payment_id, r.id, reason) : null;
};
// Reativação EXPLÍCITA de um pagamento desfeito pelo usuário (única forma de ele voltar a contar). Não vale para o "desfeito" de mesclagem automática.
function reactivate(db, id) {
  const p = getPayment(db, id); if (!p) return fail('Pagamento não encontrado.', 404);
  if (p.status !== 'revertido') return fail('Só um pagamento desfeito pode ser reativado.', 409);
  if (String(p.reverse_reason || '').startsWith('mesma operação')) return fail('Este registro foi mesclado a outro pagamento; reative o pagamento principal.', 409);
  if (!p.card_id || !L.isYM(p.invoice_month)) return fail('Informe o cartão e o mês da fatura (aloque) antes de reativar.', 409);
  db.prepare("UPDATE invoice_payments SET status='aplicado', reversed_at=NULL, reverse_reason=NULL WHERE id=?").run(id);
  return { ok: true, payment: out(db, getPayment(db, id)) };
}
// Prévia (dry-run, NÃO escreve): impacto de desfazer. Mesmas entradas de queries.js (bruto = max(0, compras − estornos − crédito), marca legada) e da função pura `state`.
function previewUndo(db, id) {
  const p = getPayment(db, id); if (!p) return fail('Pagamento não encontrado.', 404);
  const refs = refsOf(db, id);
  const base = { ok: true, paymentId: id, status: p.status, refs, amountCents: p.amount_cents, date: p.date, tombstone: 'Os registros das fontes ficam gravados: reimportar o extrato ou a fatura NÃO reativa este pagamento; só "Reativar".' };
  if (p.status === 'revertido') return { ...base, impact: false, message: 'Este pagamento já está desfeito.', invoice: null, cashflow: null };
  if (p.status !== 'aplicado' || !p.card_id || !L.isYM(p.invoice_month)) return { ...base, impact: false, message: 'Este pagamento não conta no saldo da fatura; desfazer só o tira da lista de revisão.', invoice: null, cashflow: null };
  const Q = require('./queries'); const c = Q.summary(db, p.invoice_month).byCard.find((x) => x.id === p.card_id);
  const live = db.prepare("SELECT id,amount_cents,date FROM invoice_payments WHERE status='aplicado' AND card_id=? AND invoice_month=? ORDER BY date,id").all(p.card_id, p.invoice_month).map((x) => ({ id: x.id, amountCents: x.amount_cents, date: x.date }));
  const gross = c ? M.toCents(c.total) : 0; const legacy = c && c.payment ? c.payment.legacyPaidDate : null;
  const before = state({ grossCents: gross, payments: live, legacyPaidDate: legacy }); const after = state({ grossCents: gross, payments: live.filter((x) => x.id !== id), legacyPaidDate: legacy });
  const pick = (s) => ({ grossCents: s.grossCents, appliedCents: s.appliedCents, remainingCents: s.residualCents, excessCents: s.excessCents, status: s.status });
  const accountId = p.account_id ?? (c ? (db.prepare('SELECT account_id FROM cards WHERE id=?').get(p.card_id) || {}).account_id ?? null : null);
  return { ...base, impact: true, message: 'O pagamento deixa de abater a fatura; o restante volta a sair do caixa na data de vencimento.',
    invoice: { cardId: p.card_id, month: p.invoice_month, before: pick(before), after: pick(after) },
    cashflow: { removedEvent: { key: `pagamento-fatura:${id}`, date: p.date, accountId, amountCents: -p.amount_cents },
      invoiceEvent: { key: `fatura:${p.card_id}:${p.invoice_month}`, date: c ? c.dueDate : null, beforeCents: -before.remainingCents, afterCents: -after.remainingCents } } };
}
// Confirma/realoca um pagamento sugerido ou não alocado numa fatura (cartão + mês). Revertido não volta: registre de novo.
function allocate(db, id, { cardId, month, acknowledge = false }) {
  const p = getPayment(db, id); if (!p) return fail('Pagamento não encontrado.', 404);
  if (p.status === 'revertido') return fail('Pagamento desfeito não pode ser alocado.', 409);
  if (p.review_reason && !acknowledge) return fail('Este pagamento está em revisão (' + reviewText(p.review_reason) + '): confirme só se tiver certeza (acknowledge).', 409);
  const cid = Number(cardId); if (!cid || !L.isYM(month)) return fail('Informe o cartão e o mês da fatura.');
  if (!db.prepare('SELECT 1 x FROM cards WHERE id=?').get(cid)) return fail('Cartão não encontrado.', 404);
  const cand = mergeCandidateOf(db, p); // antes de limpar o motivo: confirmar um divergente com candidato vivo conta o pagamento DUAS vezes se for a mesma operação
  db.prepare("UPDATE invoice_payments SET card_id=?, invoice_month=?, status='aplicado', review_reason=NULL WHERE id=?").run(cid, month, id);
  return { ok: true, payment: out(db, getPayment(db, id)), ...(cand ? { merge_candidate: cand, warning: `Confirmado como pagamento separado, mas parece a mesma operação do pagamento #${cand.into}: use Mesclar para contar uma vez só.` } : {}) };
}
// Mesclagem EXPLÍCITA de um item divergente em outro pagamento do mesmo cartão (decisão do usuário; a rota exige confirm:true). UM pagamento lógico: as referências do item passam para o
// pagamento de destino (histórico de fontes preservado, valor/data do destino prevalecem) e o item fica 'revertido' (registro mantido, não conta). Idempotente. Recusa cartões diferentes.
function merge(db, id, intoId) {
  const p = getPayment(db, id); if (!p) return fail('Pagamento não encontrado.', 404);
  const t = getPayment(db, intoId); if (!t) return fail('Pagamento de destino não encontrado.', 404);
  if (p.id === t.id) return fail('Escolha outro pagamento como destino.');
  const done = /^mesma operação do pagamento #(\d+)/.exec(p.reverse_reason || '');
  if (p.status === 'revertido') return done && +done[1] === t.id ? { ok: true, merged: false, already: true, payment: out(db, t), mergedItem: out(db, p) } : fail('Este pagamento está desfeito' + (done ? ` (mesclado no #${done[1]})` : '') + ': não pode ser mesclado.', 409);
  if (t.status === 'revertido') return fail('O pagamento de destino está desfeito.', 409);
  if (!p.card_id || p.card_id !== t.card_id) return fail('Só é possível mesclar pagamentos do mesmo cartão.', 409);
  return sp(db, () => {
    const moved = db.prepare('SELECT id,source_type FROM invoice_payment_refs WHERE payment_id=? ORDER BY id').all(p.id);
    db.prepare('UPDATE invoice_payment_refs SET payment_id=? WHERE payment_id=?').run(t.id, p.id);
    let ev = []; try { ev = JSON.parse(t.evidence || '[]'); } catch { ev = []; } ev.push(`mesclado a partir do pagamento #${p.id} (${moved.map((r) => r.source_type).join(', ') || 'sem fontes'}), confirmado pelo usuário`);
    db.prepare('UPDATE invoice_payments SET evidence=? WHERE id=?').run(JSON.stringify(ev), t.id);
    db.prepare(`UPDATE invoice_payments SET status='revertido', reversed_at=${now}, reverse_reason=?, review_reason=NULL WHERE id=?`).run(`mesma operação do pagamento #${t.id} (mesclado pelo usuário)`, p.id);
    return { ok: true, merged: true, moved: moved.length, payment: out(db, getPayment(db, t.id)), mergedItem: out(db, getPayment(db, p.id)) };
  });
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
// Pagamento visto na FATURA do cartão (tx kind='pagamento', de OFX/CSV/PDF) -> referência de origem. Regras conservadoras (G2/T04):
//  - mesma operação já registrada pelo extrato do banco (mesmo cartão, mesmo valor em centavos, data a até 5 dias, sem referência de cartão ainda) e ÚNICA: vira a 2ª referência do MESMO pagamento;
//  - senão: registro 'sugerido' (NÃO conta no saldo) propondo a fatura anterior ao mês do arquivo (é o caso comum), para o usuário confirmar ou realocar;
//  - um sugerido de cartão que depois ganha o gêmeo do banco é mesclado (referência movida; o sugerido fica 'revertido' com o motivo). Nada é apagado.
// `alloc` (opcional): Map uid -> { month, evidence } com alocação provada pelo emissor (ex.: PDF com fatura anterior zerada): grava já 'aplicado'.
const CARD_TYPES = ['fatura_pdf', 'fatura_ofx', 'fatura_csv'];
const typeOfFile = (f) => (/\.pdf$/i.test(f || '') ? 'fatura_pdf' : /\.csv$/i.test(f || '') ? 'fatura_csv' : 'fatura_ofx');
const dayDiff = (a, b) => Math.abs(Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5));
function twinOf(db, cardId, cents, date) {
  const c = db.prepare(`SELECT p.* FROM invoice_payments p WHERE p.status='aplicado' AND p.review_reason IS NULL AND p.card_id=? AND p.amount_cents=?
    AND NOT EXISTS (SELECT 1 FROM invoice_payment_refs r WHERE r.payment_id=p.id AND r.source_type IN ('fatura_pdf','fatura_ofx','fatura_csv'))`).all(cardId, cents).filter((p) => dayDiff(p.date, date) <= 5);
  return c;
}
// Fonte do cartão que NÃO é gêmea exata de um pagamento do extrato, mas parece ser a mesma operação com divergência: valor diferente dentro da tolerância (R$ 1,00 ou 0,3%) a até 5 dias;
// mesmo valor com data entre 6 e 30 dias; ou mesmo valor e data (até 5 dias) mas em OUTRO cartão. Devolve o pagamento candidato (aplicado, sem fonte de cartão) ou null.
function divergentOf(db, cardId, cents, date) {
  const tol = Math.max(100, Math.round(cents * 0.003));
  const rows = db.prepare(`SELECT p.* FROM invoice_payments p WHERE p.status='aplicado' AND p.review_reason IS NULL
    AND NOT EXISTS (SELECT 1 FROM invoice_payment_refs r WHERE r.payment_id=p.id AND r.source_type IN ('fatura_pdf','fatura_ofx','fatura_csv'))`).all();
  for (const p of rows) {
    const d = dayDiff(p.date, date); const dc = Math.abs(p.amount_cents - cents);
    if (p.card_id === cardId) { if ((dc > 0 && dc <= tol && d <= 5) || (dc === 0 && d > 5 && d <= 30)) return { p, kind: dc > 0 ? 'valor' : 'data' }; }
    else if (dc === 0 && d <= 5) return { p, kind: 'cartão' };
  }
  return null;
}
// Fatura do MESMO cartão (mês do arquivo ou o anterior) cujo restante bate com o pagamento (tolerância R$ 1,00 ou 0,3%; ex.: Nubank arredonda 0,02). Só vale se for ÚNICA
// e a fatura não estiver marcada paga. Restante = compras − estornos (não ignorados) − pagamentos aplicados.
function invoiceByAmount(db, cardId, month, cents) {
  if (!L.isYM(month)) return null;
  const tol = Math.max(100, Math.round(cents * 0.003)); const hits = [];
  for (const m of [month, L.addMonthsYM(month, -1)]) {
    if (db.prepare('SELECT 1 x FROM cash_marks WHERE key=? AND paid_date IS NOT NULL').get(`fatura:${cardId}:${m}`)) continue;
    const gross = db.prepare("SELECT kind,amount FROM tx WHERE card_id=? AND month=? AND kind IN ('despesa','estorno') AND ignored=0").all(cardId, m).reduce((a, r) => a + (r.kind === 'estorno' ? -M.toCents(r.amount) : M.toCents(r.amount)), 0);
    const paid = db.prepare("SELECT COALESCE(SUM(amount_cents),0) s FROM invoice_payments WHERE status='aplicado' AND card_id=? AND invoice_month=?").get(cardId, m).s;
    const rest = gross - paid; if (rest > 0 && Math.abs(rest - cents) <= tol) hits.push(m);
  }
  return hits.length === 1 ? hits[0] : null;
}
const AMT_EVIDENCE = (m) => ['pagamento informado na fatura do cartão', `valor igual ao restante da fatura ${m.slice(5)}/${m.slice(0, 4)} (única compatível)`];
function syncCardPayments(db, opts = {}) {
  const alloc = opts.alloc || new Map();
  const res = { linked: 0, suggested: 0, applied: 0, ambiguous: 0, merged: 0, divergent: 0 };
  const today = (opts && opts.today) || require('./loans').todayISO(); const cutoff = new Date(Date.parse(today + 'T00:00:00Z') - 45 * 864e5).toISOString().slice(0, 10);
  for (const t of db.prepare("SELECT uid,card_id,date,month,amount,file FROM tx WHERE kind='pagamento' AND ignored=0 AND card_id IS NOT NULL ORDER BY date, uid").all()) {
    const type = typeOfFile(t.file); if (byRef(db, type, t.uid)) continue;
    const cents = M.toCents(t.amount); if (!(cents > 0)) continue;
    // a linha de origem de um pagamento de cartão já registrado foi trocada (fatura parcial substituída pela fechada): mesma operação, só acrescenta a referência nova
    // (inclui os desfeitos pelo usuário: a fonte trocada entra no histórico do MESMO pagamento desfeito e não cria um novo pedido de revisão; continua desfeito)
    const orphan = db.prepare(`SELECT p.id FROM invoice_payments p WHERE p.card_id=? AND p.amount_cents=? AND p.date=? AND p.review_reason IS NULL
      AND EXISTS (SELECT 1 FROM invoice_payment_refs r WHERE r.payment_id=p.id AND r.unlinked_at IS NULL AND r.source_type IN ('fatura_pdf','fatura_ofx','fatura_csv'))
      AND NOT EXISTS (SELECT 1 FROM invoice_payment_refs r JOIN tx x ON x.uid=r.source_ref AND x.ignored=0 WHERE r.payment_id=p.id AND r.unlinked_at IS NULL AND r.source_type IN ('fatura_pdf','fatura_ofx','fatura_csv'))`).all(t.card_id, cents, t.date);
    if (orphan.length === 1) { addRef(db, orphan[0].id, type, t.uid); res.linked++; continue; }
    const tw = twinOf(db, t.card_id, cents, t.date);
    if (tw.length === 1) { addRef(db, tw[0].id, type, t.uid); res.linked++; continue; }
    // sem gêmea exata, mas há candidato divergente (valor, data além da tolerância ou outro cartão): item de REVISÃO. Nunca funde nem escolhe em silêncio, nem aplica por valor.
    const dv = tw.length === 0 && t.date >= cutoff ? divergentOf(db, t.card_id, cents, t.date) : null;
    if (dv) {
      const label = { valor: 'valor diferente', data: 'data fora da tolerância', cartão: 'cartão diferente' }[dv.kind];
      const r = record(db, { cardId: t.card_id, month: L.isYM(t.month) ? L.addMonthsYM(t.month, -1) : null, amountCents: cents, date: t.date, sourceType: type, sourceRef: t.uid, status: 'sugerido',
        note: `diverge do pagamento #${dv.p.id} do extrato (${label}): confira`, evidence: ['pagamento informado na fatura do cartão', `divergente do pagamento #${dv.p.id} (${label})`] });
      if (r.ok && r.created) { db.prepare('UPDATE invoice_payments SET review_reason=? WHERE id=?').run(`divergente:${dv.kind}:#${dv.p.id}`, r.payment.id); res.divergent++; }
      continue;
    }
    let a = alloc.get(t.uid);
    if (!a && tw.length === 0) { const m = invoiceByAmount(db, t.card_id, t.month, cents); if (m) a = { month: m, evidence: AMT_EVIDENCE(m) }; }
    const prev = L.isYM(t.month) ? L.addMonthsYM(t.month, -1) : null;
    // histórico (pagamento com mais de 45 dias) ou fatura proposta já marcada paga: guarda como 'nao_alocado' (registro de origem, sem pedir ação ao usuário)
    const hist = !a && (t.date < cutoff || (prev && db.prepare('SELECT 1 x FROM cash_marks WHERE key=? AND paid_date IS NOT NULL').get(`fatura:${t.card_id}:${prev}`)));
    const r = record(db, { cardId: t.card_id, month: a ? a.month : prev, amountCents: cents, date: t.date, sourceType: type, sourceRef: t.uid, status: a ? 'aplicado' : hist ? 'nao_alocado' : 'sugerido',
      note: a ? 'pagamento informado na fatura do cartão' : hist ? 'histórico da fatura do cartão (sem ação necessária)' : (tw.length > 1 ? 'mais de um pagamento do extrato compatível: confira' : 'pagamento informado na fatura do cartão: confirme a fatura'),
      evidence: a ? a.evidence : ['pagamento informado na fatura do cartão', 'fatura proposta: a anterior ao mês do arquivo'] });
    if (r.ok) { if (a) res.applied++; else if (tw.length > 1) res.ambiguous++; else res.suggested++; }
  }
  // sugeridos/históricos de cartão (nunca decididos pelo usuário) que agora batem com o restante de uma fatura única: aplica, com a evidência
  for (const p of db.prepare(`SELECT p.id,p.card_id,p.amount_cents,r.source_ref FROM invoice_payments p JOIN invoice_payment_refs r ON r.payment_id=p.id AND r.unlinked_at IS NULL AND r.source_type IN ('fatura_pdf','fatura_ofx','fatura_csv')
    WHERE p.status IN ('sugerido','nao_alocado') AND p.review_reason IS NULL AND p.card_id IS NOT NULL ORDER BY p.date, p.id`).all()) {
    const t = db.prepare('SELECT month FROM tx WHERE uid=?').get(p.source_ref); if (!t) continue;
    const m = invoiceByAmount(db, p.card_id, t.month, p.amount_cents); if (!m) continue;
    db.prepare("UPDATE invoice_payments SET invoice_month=?, status='aplicado', note='pagamento informado na fatura do cartão', evidence=? WHERE id=?").run(m, JSON.stringify(AMT_EVIDENCE(m)), p.id); res.applied++;
  }
  // sugeridos de cartão que ganharam o gêmeo do banco depois: mescla
  for (const s of db.prepare(`SELECT p.* FROM invoice_payments p WHERE p.status='sugerido' AND p.review_reason IS NULL AND p.card_id IS NOT NULL AND EXISTS (SELECT 1 FROM invoice_payment_refs r WHERE r.payment_id=p.id AND r.unlinked_at IS NULL AND r.source_type IN ('fatura_pdf','fatura_ofx','fatura_csv'))`).all()) {
    const tw = twinOf(db, s.card_id, s.amount_cents, s.date).filter((p) => p.id !== s.id); if (tw.length !== 1) continue;
    db.prepare('UPDATE invoice_payment_refs SET payment_id=? WHERE payment_id=?').run(tw[0].id, s.id);
    db.prepare(`UPDATE invoice_payments SET status='revertido', reversed_at=${now}, reverse_reason=? WHERE id=?`).run(`mesma operação do pagamento #${tw[0].id} (extrato do banco)`, s.id); res.merged++;
  }
  return res;
}
const faturaKey = (key) => { const k = /^fatura:(\d+):(\d{4}-\d{2})$/.exec(String(key || '')); return k && +k[1] > 0 ? { cardId: +k[1], month: k[2] } : null; };

module.exports = { state, ensure, record, addRef, reverse, undoPayment, unlinkRef, reactivate, merge, previewUndo, reverseRef, allocate, list, appliedMap, backfill, faturaKey, syncCardPayments, CARD_TYPES, getPayment: (db, id) => out(db, getPayment(db, id)), SOURCE_TYPES, STATUSES, DDL };
