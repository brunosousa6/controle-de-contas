'use strict';
// Classificação determinística dos movimentos bancários (G2/T23, contrato em docs/G2_LEDGER_BANCARIO.md, seção "Classificação").
// Continua sendo ledger-SOMBRA: só escreve em bank_movements (tipo, status, vínculo). Nunca toca em summary, cards, cashflow, tx, pagamentos, empréstimos nem receitas.
// Idempotente: o resultado depende só do estado atual (ordem fixa por data e id); rodar 1x ou 10x dá o mesmo.
// Decisão manual nunca é sobrescrita: cat_manual=1, status 'ignorado' ou vínculo manual (link_kind sem auto_class) tiram o movimento da classificação (e do pareamento).
// Vínculos gravados aqui levam auto_class=1 (o classificador é dono deles e os recalcula); vínculo sem auto_class foi confirmado pelo usuário.
//
// Regras (primeira que casa vence), tudo por padrões genéricos, nunca por nomes de pessoas ou estabelecimentos:
//  1. pagamento_cartao por evidência: o uid é referência do lado banco ('extrato') de um pagamento de fatura (invoice_payment_refs válida, não desvinculada) => vínculo 'fatura_pagamento'.
//  2. parcela_emprestimo: saída com valor e data (±5 dias do vencimento, ±3 do pago) de UMA parcela de empréstimo ainda não ligada a outro movimento => vínculo 'parcela_emprestimo' (loan:n).
//  3. receita: entrada com valor e data (±5 dias) de UMA receita cadastrada (recorrente ou única) => vínculo 'receita'. Outra entrada NUNCA vira receita sozinha (MB11): vai para revisão.
//  4. tarifa / juros: por palavras (TARIFA, ANUIDADE; JUROS, IOF, ENCARGO, MULTA, MORA). Entrada com essas palavras => credito em revisão.
//  5. transferencia_propria por pareamento: saída e entrada de mesmo valor, em contas próprias diferentes, a até 2 dias, únicas uma para a outra => as duas pontas ligadas ('transferencia', ref = id da outra), neutras.
//  6. transferencia_propria para a conta conjunta (compromisso fixo já contado em summary): texto CONJUNTA, ou valor igual a settings.conj_total em transferência => vínculo 'conjunta'. Nunca conta de novo.
//  7. pagamento_cartao por texto (PGTO/PAGAMENTO FATURA/CARTAO) sem evidência => status revisao, sem vínculo inventado.
//  8. transferencia_propria sem ponta oposta: texto cita outra conta cadastrada ou "conta própria"/"mesma titularidade" => status revisao (aguarda contrapartida), nunca receita/despesa.
//  9. Saídas restantes: pix_saida (PIX), debito (DEBITO/COMPRA/SAQUE), outro. Entradas restantes: pix_entrada (PIX) ou credito, sempre em revisão.
const M = require('./money');
const L = require('./lib');

// Tipos neutros no consolidado do ledger: dinheiro que muda de lugar ou já é contado por outro caminho do app (transferência entre contas próprias).
const NEUTRAL_TYPES = ['transferencia_propria'];
const PAIR_DAYS = 2, LOAN_DAYS = 5, LOAN_PAID_DAYS = 3, INCOME_DAYS = 5;

const norm = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const dd = (a, b) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5;
const addMonth = (ym, k) => { let [y, m] = ym.split('-').map(Number); m += k; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${L.pad(m)}`; };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const RX = {
  tarifa: /\bTARIFA|\bANUIDADE|\bTAR\b|SERVICO BANCARIO/,
  juros: /\bJUROS|\bIOF\b|\bENCARGO|\bMULTA\b|\bMORA\b/,
  cartao: /\b(PGTO|PAGTO|PAG|PAGAMENTO|PAGAM)\b[^|]{0,12}\b(FATURA|CARTAO|CARTOES)\b|\bFATURA\b[^|]{0,12}\bCARTAO\b|\bPAGAMENTO DE FATURA\b|\bPGTO FATURA\b|\bPAGTO FATURA\b/,
  propria: /CONTA PROPRIA|MESMA TITULARIDADE|ENTRE CONTAS|MESMO TITULAR|\bPROPRIA CONTA\b/,
  conjunta: /\bCONJUNTA\b/,
  transf: /TRANSF|\bTED\b|\bDOC\b|\bPIX\b/,
  pix: /\bPIX\b/,
  debito: /DEBITO|\bDEB\b|COMPRA|SAQUE/,
};

const tableExists = (db, n) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?").get(n);
const skipped = (m) => m.status === 'ignorado' || m.cat_manual === 1 || (!!m.link_kind && !m.auto_class);

function loadContext(db) {
  const ctx = { refs: new Map(), accounts: [], loans: [], incomes: [], conjCents: 0 };
  if (tableExists(db, 'invoice_payment_refs') && tableExists(db, 'invoice_payments')) {
    for (const r of db.prepare("SELECT r.source_ref ref, r.payment_id pid, p.status st FROM invoice_payment_refs r JOIN invoice_payments p ON p.id=r.payment_id WHERE r.source_type='extrato' AND r.unlinked_at IS NULL ORDER BY r.id").all()) if (!ctx.refs.has(r.ref)) ctx.refs.set(r.ref, { pid: r.pid, st: r.st });
  }
  ctx.accounts = db.prepare('SELECT id,name FROM accounts ORDER BY id').all().map((a) => ({ id: a.id, name: norm(a.name) }));
  if (tableExists(db, 'loan_payments')) {
    ctx.loans = db.prepare('SELECT p.loan_id,p.n,p.due_date,p.paid_date,p.amount FROM loan_payments p JOIN loans l ON l.id=p.loan_id WHERE l.active=1 ORDER BY p.due_date,p.loan_id,p.n').all()
      .map((p) => ({ key: `${p.loan_id}:${p.n}`, due: p.due_date, paid: p.paid_date || null, cents: M.toCents(p.amount) }));
  }
  if (tableExists(db, 'incomes')) ctx.incomes = db.prepare('SELECT * FROM incomes WHERE active=1 ORDER BY id').all();
  const s = tableExists(db, 'settings') ? db.prepare("SELECT value FROM settings WHERE key='conj_total'").get() : null;
  let conj = s ? Number(s.value) : 0;
  if (!s) { try { conj = Number(require('./queries').defConj()) || 0; } catch { conj = 0; } }
  ctx.conjCents = Number.isFinite(conj) ? Math.max(0, M.toCents(conj)) : 0;
  return ctx;
}

// Receitas cadastradas que batem em valor e data com a entrada. Devolve ids únicos (a chave inclui o mês para a recorrente).
function incomeHits(ctx, m) {
  const hits = [];
  for (const i of ctx.incomes) {
    if (M.toCents(i.amount) !== m.amount_cents) continue;
    if (i.recurring) {
      if (!L.isYM(i.start_month)) continue;
      for (const k of [-1, 0, 1]) {
        const mo = addMonth(m.date.slice(0, 7), k);
        if (i.start_month > mo || (i.end_month && L.isYM(i.end_month) && mo > i.end_month)) continue;
        const eff = L.incomeDate(mo, i.day, i.weekend_rule).effective;
        if (dd(eff, m.date) <= INCOME_DAYS) hits.push({ id: i.id, key: `${i.id}:${mo}` });
      }
    } else if (L.validDate(i.date) && dd(i.date, m.date) <= INCOME_DAYS) hits.push({ id: i.id, key: `${i.id}:u` });
  }
  return hits;
}

// Pré-classificação por movimento (regras 1-4); null = segue para pareamento/conjunta/texto.
function pre(m, t, ctx, claimed) {
  const ref = ctx.refs.get(m.uid);
  if (ref) return { type: 'pagamento_cartao', status: ref.st === 'aplicado' ? 'ativo' : 'revisao', kind: 'fatura_pagamento', ref: String(ref.pid) };
  if (m.amount_cents < 0) {
    const cand = ctx.loans.filter((p) => p.cents === -m.amount_cents && !claimed.loan.has(p.key) && (dd(p.due, m.date) <= LOAN_DAYS || (p.paid && dd(p.paid, m.date) <= LOAN_PAID_DAYS)));
    if (cand.length === 1) { claimed.loan.add(cand[0].key); return { type: 'parcela_emprestimo', status: 'ativo', kind: 'parcela_emprestimo', ref: cand[0].key }; }
    if (cand.length > 1) return { type: 'parcela_emprestimo', status: 'revisao', kind: null, ref: null }; // mais de uma parcela possível: nunca escolhe em silêncio
  } else {
    const hits = incomeHits(ctx, m).filter((h) => !claimed.income.has(h.key));
    const ids = [...new Set(hits.map((h) => h.id))];
    if (ids.length === 1) { claimed.income.add(hits[0].key); return { type: 'receita', status: 'ativo', kind: 'receita', ref: String(ids[0]) }; }
  }
  if (RX.tarifa.test(t)) return m.amount_cents < 0 ? { type: 'tarifa', status: 'ativo', kind: null, ref: null } : { type: 'credito', status: 'revisao', kind: null, ref: null };
  if (RX.juros.test(t)) return m.amount_cents < 0 ? { type: 'juros', status: 'ativo', kind: null, ref: null } : { type: 'credito', status: 'revisao', kind: null, ref: null };
  return null;
}

function ownTransferText(m, t, ctx) {
  if (RX.propria.test(t)) return true;
  return ctx.accounts.some((a) => a.id !== m.account_id && a.name.length >= 4 && new RegExp(`(^|[^A-Z0-9])${esc(a.name)}($|[^A-Z0-9])`).test(t));
}

function textual(m, t, ctx) {
  const neg = m.amount_cents < 0;
  if (neg && (RX.conjunta.test(t) || (ctx.conjCents > 0 && -m.amount_cents === ctx.conjCents && RX.transf.test(t)))) return { type: 'transferencia_propria', status: 'ativo', kind: 'conjunta', ref: 'conj_total' };
  if (RX.cartao.test(t)) return neg ? { type: 'pagamento_cartao', status: 'revisao', kind: null, ref: null } : { type: 'credito', status: 'revisao', kind: null, ref: null };
  if (RX.conjunta.test(t) || ownTransferText(m, t, ctx)) return { type: 'transferencia_propria', status: 'revisao', kind: null, ref: null }; // sem contrapartida: pendente, nunca receita/despesa
  if (neg) return { type: RX.pix.test(t) ? 'pix_saida' : RX.debito.test(t) ? 'debito' : 'outro', status: 'ativo', kind: null, ref: null };
  return { type: RX.pix.test(t) ? 'pix_entrada' : 'credito', status: 'revisao', kind: null, ref: null }; // MB11: entrada ambígua nunca vira receita sozinha
}

// Classifica todos os movimentos (o pareamento precisa enxergar todas as contas). accountId só limita ONDE se grava; o resultado de cada movimento não depende do escopo.
function classify(db, { accountId = null } = {}) {
  const BM = require('./bankmovements'); BM.ensure(db);
  const rows = db.prepare('SELECT id,account_id,uid,date,amount_cents,name,memo,movement_type,status,link_kind,link_ref,cat_manual,auto_class FROM bank_movements ORDER BY date,id').all().map((r) => ({ ...r }));
  const ctx = loadContext(db); const claimed = { loan: new Set(), income: new Set() };
  const res = new Map(); const pool = [];
  for (const m of rows) {
    if (skipped(m)) { if (m.link_kind === 'parcela_emprestimo' && m.link_ref) claimed.loan.add(m.link_ref); continue; } // parcela já ligada à mão não é oferecida a outro movimento
    const t = norm(`${m.name} ${m.memo}`); m.t = t;
    const p = pre(m, t, ctx, claimed);
    if (p) { res.set(m.id, p); continue; }
    if (m.amount_cents !== 0 && !RX.cartao.test(t)) pool.push(m);
  }
  // pareamento: saída x entrada de mesmo valor em contas diferentes (±2 dias), únicas uma para a outra
  const near = (x, list) => list.filter((y) => y.account_id !== x.account_id && y.amount_cents === -x.amount_cents && dd(x.date, y.date) <= PAIR_DAYS);
  const outs = pool.filter((m) => m.amount_cents < 0), ins = pool.filter((m) => m.amount_cents > 0);
  for (const x of outs) {
    const c = near(x, ins); if (c.length !== 1) continue;
    const y = c[0]; const back = near(y, outs); if (back.length !== 1 || back[0].id !== x.id) continue;
    res.set(x.id, { type: 'transferencia_propria', status: 'ativo', kind: 'transferencia', ref: String(y.id) });
    res.set(y.id, { type: 'transferencia_propria', status: 'ativo', kind: 'transferencia', ref: String(x.id) });
  }
  for (const m of rows) { if (!skipped(m) && !res.has(m.id)) res.set(m.id, textual(m, m.t, ctx)); }

  const up = db.prepare("UPDATE bank_movements SET movement_type=?, status=?, link_kind=?, link_ref=?, auto_class=1, updated_at=datetime('now','localtime') WHERE id=?");
  const out = { total: 0, changed: 0, review: 0, byType: {} };
  const own = !db.isTransaction; if (own) db.exec('BEGIN');
  try {
    for (const m of rows) {
      const r = res.get(m.id); if (!r) continue;
      if (accountId != null && m.account_id !== Number(accountId)) continue;
      out.total++; out.byType[r.type] = (out.byType[r.type] || 0) + 1; if (r.status === 'revisao') out.review++;
      if (m.movement_type === r.type && m.status === r.status && (m.link_kind || null) === r.kind && (m.link_ref || null) === r.ref && m.auto_class === 1) continue;
      up.run(r.type, r.status, r.kind, r.ref, m.id); out.changed++;
    }
    if (own) db.exec('COMMIT');
  } catch (e) { if (own) db.exec('ROLLBACK'); throw e; }
  return out;
}

// Efeito líquido do ledger em centavos, sem os tipos neutros e sem ignorados. Informativo (nunca alimenta summary/cards/cashflow).
function consolidated(db, { accountId = null, from = null, to = null } = {}) {
  const w = ["status<>'ignorado'", `movement_type NOT IN (${NEUTRAL_TYPES.map((t) => `'${t}'`).join(',')})`]; const a = [];
  if (accountId != null) { w.push('account_id=?'); a.push(Number(accountId)); }
  if (from) { w.push('date>=?'); a.push(from); } if (to) { w.push('date<=?'); a.push(to); }
  return Number(db.prepare(`SELECT COALESCE(SUM(amount_cents),0) s FROM bank_movements WHERE ${w.join(' AND ')}`).get(...a).s);
}

// Candidatos a despesa do ledger (saídas sem vínculo e ainda fora de qualquer total): informativo, shadow.
function expenseCandidates(db, { accountId = null } = {}) {
  const a = []; let w = "amount_cents<0 AND status<>'ignorado' AND link_kind IS NULL AND movement_type IN ('pix_saida','debito','tarifa','juros','outro')";
  if (accountId != null) { w += ' AND account_id=?'; a.push(Number(accountId)); }
  return Number(db.prepare(`SELECT COALESCE(SUM(amount_cents),0) s FROM bank_movements WHERE ${w}`).get(...a).s);
}

module.exports = { classify, consolidated, expenseCandidates, NEUTRAL_TYPES };
