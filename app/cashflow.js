'use strict';
// Saldo em conta e fluxo DIÁRIO a partir da âncora (último saldo informado). Tudo em centavos inteiros.
// `simulate` é puro (sem banco, sem relógio); `collect`/`compute` leem o banco e montam os eventos.
// Regras: só eventos POSTERIORES à âncora; no dia da âncora o app pergunta se já foi pago (nunca presume).
// Pago antes/na âncora não é descontado de novo. Fatura não muda de dia por fim de semana (só o salário, pela regra da receita).
const L = require('./lib');
const A = require('./accounts');
const Loans = require('./loans');
const Q = require('./queries');
const Rec = require('./recurrences');
const Fc = require('./forecasts');
const Pat = require('./pattern');
const IP = require('./invoicepay');

const M = require('./money'); // centavos inteiros (política única de arredondamento)
const cents = M.toCents;
const reais = M.fromCents;
const ymd = (d) => `${d.getUTCFullYear()}-${L.pad(d.getUTCMonth() + 1)}-${L.pad(d.getUTCDate())}`;
const parse = (s) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)));
const addDays = (s, k) => ymd(new Date(parse(s).getTime() + k * 864e5));
const lastDayOf = (month) => `${month}-${L.pad(L.daysIn(+month.slice(0, 4), +month.slice(5, 7)))}`;
const dbr = (d) => d.split('-').reverse().slice(0, 2).join('/');
const brl = (v) => 'R$ ' + reais(Math.abs(v)).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d),)/g, '.');

// ---------------------------------------------------------------- núcleo puro
// input: { today, anchors:[{accountId,name,date,balance(reais)}], primaryId, events:[...], endDate, monthResults:{AAAA-MM:reais|null}, monthKnown:{AAAA-MM:bool}, accountNames:{id:name} }
// evento: { key, kind:'receita'|'fatura'|'parcela'|'conjunta', label, date, amount(reais, + entra / - sai), accountId, paid:bool, paidDate, includeToday, month, known, assumed, meta }
function simulate(input) {
  const { today, endDate } = input;
  const anchors = (input.anchors || []).map((a) => ({ ...a, cents: cents(a.balance) }));
  if (!anchors.length) return { hasAnchor: false };
  const names = input.accountNames || {};
  const primary = anchors.find((a) => a.accountId === input.primaryId) || anchors.slice().sort((a, b) => a.accountId - b.accountId)[0];
  const anchored = new Map(anchors.map((a) => [a.accountId, a]));
  const gridStart = anchors.reduce((m, a) => (a.date > m ? a.date : m), anchors[0].date);

  const evs = [];
  for (const e of input.events || []) {
    const owner = anchored.get(e.accountId) || primary;
    const viaTransfer = e.accountId != null && !anchored.has(e.accountId) && e.accountId !== primary.accountId;
    const c = cents(e.amount);
    const eff = e.paid ? (e.paidDate || null) : e.date;
    let state; let included = false;
    if (e.paid && !e.paidDate) state = 'pago'; // marcado como pago sem data: já saiu do saldo informado
    else if (eff < owner.date) state = e.paid ? 'pago' : 'antes-da-ancora';
    else if (eff === owner.date) { if (e.paid) state = 'pago'; else if (e.includeToday) { state = 'a-pagar'; included = true; } else state = 'perguntar'; }
    else { state = e.paid ? 'pago' : 'a-pagar'; included = true; }
    evs.push({ ...e, cents: c, owner, viaTransfer, eff: eff || e.date, state, included, accountName: names[e.accountId] || owner.name });
  }

  // saldo de cada conta no início da grade (âncora + eventos incluídos até a data)
  const deltaByDate = new Map();
  let startCents = 0;
  for (const a of anchors) {
    let b = a.cents;
    for (const e of evs) if (e.included && e.owner === a && e.eff >= a.date && e.eff <= gridStart) b += e.cents;
    startCents += b;
  }
  for (const e of evs) if (e.included && e.eff > gridStart) deltaByDate.set(e.eff, (deltaByDate.get(e.eff) || 0) + e.cents);

  const daily = []; let bal = startCents;
  for (let d = gridStart; d <= endDate; d = addDays(d, 1)) {
    const delta = d === gridStart ? 0 : (deltaByDate.get(d) || 0);
    bal += delta; daily.push({ date: d, c: bal, dc: delta });
  }
  const balAfter = new Map(daily.map((p) => [p.date, p.c]));
  const agenda = evs.filter((e) => e.state !== 'antes-da-ancora' && (e.eff >= e.owner.date || (e.state === 'pago' && e.eff >= addDays(e.owner.date, -45))))
    .sort((a, b) => (a.eff < b.eff ? -1 : a.eff > b.eff ? 1 : (b.cents > 0) - (a.cents > 0) || a.key.localeCompare(b.key)))
    .map((e) => ({ key: e.key, kind: e.kind, label: e.label, date: e.date, effDate: e.eff, amount: reais(e.cents), state: e.state, included: !!e.included, month: e.month, known: e.known !== false, assumed: e.assumed || null,
      accountId: e.accountId ?? null, account: e.accountName, viaTransfer: e.viaTransfer, status: e.meta && e.meta.status || null, meta: e.meta || null,
      balanceAfter: e.included && balAfter.has(e.eff) ? reais(balAfter.get(e.eff)) : null }));

  // V11: compromisso anterior à âncora e sem baixa NÃO some nem é descontado de novo (o saldo informado já reflete o que saiu): aparece como vencido / a confirmar.
  const overdue = evs.filter((e) => e.state === 'antes-da-ancora' && e.cents < 0).sort((a, b) => (a.eff < b.eff ? -1 : a.eff > b.eff ? 1 : a.key.localeCompare(b.key)))
    .map((e) => ({ key: e.key, kind: e.kind, label: e.label, date: e.date, amount: reais(e.cents), month: e.month, accountId: e.accountId ?? null, account: e.accountName, anchorDate: e.owner.date, assumed: e.assumed || null }));
  let first = null, min = { c: Infinity, date: null };
  for (const p of daily) { if (first === null && p.c < 0) first = p; if (p.c < min.c) min = p; }

  // por mês: abertura, fechamento, mínimo
  const byMonth = []; const months = [];
  for (let m = gridStart.slice(0, 7); m <= endDate.slice(0, 7); m = L.addMonthsYM(m, 1)) months.push(m);
  months.forEach((m, i) => {
    const pts = daily.filter((p) => p.date.slice(0, 7) === m); if (!pts.length) return;
    const opening = i === 0 ? startCents : daily[daily.indexOf(pts[0]) - 1].c;
    const closing = pts[pts.length - 1].c;
    const lo = pts.reduce((a, p) => (p.c < a.c ? p : a), pts[0]);
    const known = input.monthKnown ? input.monthKnown[m] !== false : !evs.some((e) => e.month === m && e.known === false);
    const res = input.monthResults && m in input.monthResults ? input.monthResults[m] : null;
    byMonth.push({ month: m, opening: reais(opening), closing: reais(closing), min: reais(lo.c), minDate: lo.date, result: res, known, label: known ? 'conhecido' : 'mínimo conhecido', partial: i === 0 });
  });

  const oldest = anchors.reduce((a, b) => (b.date < a.date ? b : a), anchors[0]);
  const age = A.days(oldest.date, today);
  const transfers = evs.filter((e) => e.viaTransfer && e.cents < 0 && (e.state === 'a-pagar' || e.state === 'perguntar')).sort((a, b) => (a.eff < b.eff ? -1 : 1))
    .map((e) => ({ key: e.key, accountId: e.accountId, account: e.accountName, from: primary.name, until: e.eff, amount: reais(-e.cents), label: e.label,
      text: `${primary.name} → ${e.accountName} até ${dbr(e.eff)}, até ${brl(-e.cents)}`, note: `${e.accountName} não tem saldo informado: o valor já sai da linha de ${primary.name} (não é descontado duas vezes).` }));
  const assumptions = [...new Set(evs.filter((e) => e.assumed).map((e) => e.assumed))];
  const shortfall = min.c < 0 ? reais(-min.c) : 0;
  const minMonth = byMonth.find((b) => b.month === min.date.slice(0, 7));

  return {
    hasAnchor: true, today, primary: { accountId: primary.accountId, name: primary.name },
    anchor: { date: primary.date, balance: reais(primary.cents), accountId: primary.accountId, account: primary.name },
    anchors: anchors.map((a) => ({ accountId: a.accountId, account: a.name, date: a.date, balance: reais(a.cents) })),
    gridStart, endDate, stale: age > A.STALE_DAYS, anchorAgeDays: age,
    openingBalance: reais(startCents),
    daily: daily.map((p) => ({ date: p.date, balance: reais(p.c), delta: reais(p.dc) })),
    events: agenda, overdue, askToday: agenda.filter((e) => e.state === 'perguntar'), transfers, assumptions,
    firstNegative: first ? { date: first.date, balance: reais(first.c) } : null,
    min: { date: min.date, balance: reais(min.c), shortfall, known: minMonth ? minMonth.known : true },
    byMonth,
  };
}

// ---------------------------------------------------------------- coleta (banco -> eventos)
function marksOf(db) { const m = new Map(); for (const r of db.prepare('SELECT * FROM cash_marks').all()) m.set(r.key, { paidDate: r.paid_date, includeToday: !!r.include_today }); return m; }
const setting = (db, k) => { const v = Q.getSet(db, k, null); return v === null || v === '' ? null : v; };

function collect(db, { today = Loans.todayISO(), flow = null, withForecast = false } = {}) {
  const nowM = today.slice(0, 7);
  const accs = db.prepare('SELECT * FROM accounts WHERE active=1 ORDER BY id').all();
  const accountNames = Object.fromEntries(db.prepare('SELECT id,name FROM accounts').all().map((a) => [a.id, a.name]));
  const anchors = [];
  for (const a of accs) { const an = A.anchorOf(db, a.id); if (an) anchors.push({ accountId: a.id, name: a.name, date: an.date, balance: an.balance }); }
  const prim = Number(setting(db, 'primary_account_id')) || null;
  const input = { today, anchors, primaryId: prim, accountNames, events: [], monthResults: {}, monthKnown: {}, suggestions: [] };
  if (!anchors.length) return input;
  const from = anchors.reduce((m, a) => (a.date.slice(0, 7) < m ? a.date.slice(0, 7) : m), anchors[0].date.slice(0, 7));
  const to = L.addMonthsYM(nowM, 12) < from ? from : L.addMonthsYM(nowM, 12);
  input.endDate = lastDayOf(to);
  const months = []; for (let m = from; m <= to; m = L.addMonthsYM(m, 1)) months.push(m);
  const marks = marksOf(db);
  const markOf = (key) => marks.get(key) || { paidDate: null, includeToday: false };
  const ev = (o) => { const mk = o.markable === false ? { paidDate: null, includeToday: false } : markOf(o.key); input.events.push({ paid: !!mk.paidDate, paidDate: mk.paidDate, includeToday: mk.includeToday, known: true, ...o }); };

  // receitas e conjunta
  const conj = Number(Q.getSet(db, 'conj_total', Q.defConj())), conjInicio = Q.getSet(db, 'conj_inicio', '2026-01');
  const rule = Q.getSet(db, 'conj_rule', 'fixed_day') === 'salary_day' ? 'salary_day' : 'fixed_day';
  const dayCfg = setting(db, 'conj_dia') === null ? null : Number(setting(db, 'conj_dia'));
  for (const m of months) {
    const ic = Q.incomeFor(db, m);
    for (const i of ic.items) {
      ev({ key: `receita:${i.id}:${i.date}`, kind: 'receita', label: i.descr, date: i.date, amount: i.amount, accountId: null, month: m, meta: { incomeId: i.id, recurring: !!i.recurring } });
      if (!i.recurring && i.to_joint > 0) ev({ key: `conjunta-extra:${i.id}`, kind: 'conjunta', label: `Conta conjunta (parte de "${i.descr}")`, date: i.date, amount: -i.to_joint, accountId: null, month: m, meta: { incomeId: i.id, extra: true } });
    }
    if (m >= conjInicio && conj > 0) {
      const rec = ic.items.filter((i) => i.recurring).map((i) => i.date).sort();
      let date, assumed = null;
      if (rule === 'salary_day' && rec.length) date = rec[0];
      else {
        const d = dayCfg || 5;
        date = `${m}-${L.pad(Math.min(d, L.daysIn(+m.slice(0, 4), +m.slice(5, 7))))}`;
        if (!dayCfg) assumed = `Conta conjunta: dia ${d} presumido (configure o dia ou a regra "mesmo dia do salário").`;
        else if (rule === 'salary_day') assumed = 'Conta conjunta: sem salário recorrente em alguns meses; usado o dia configurado.';
      }
      ev({ key: `conjunta:${m}`, kind: 'conjunta', label: 'Conta conjunta', date, amount: -conj, accountId: Number(setting(db, 'conj_account_id')) || null, month: m, assumed, meta: { fixed: true } });
    }
  }

  // faturas (a partir dos lançamentos; mesma regra do /api/summary: total do cartão no mês, vencimento = due_date)
  const cards = new Map(db.prepare('SELECT * FROM cards').all().map((c) => [c.id, c]));
  const groups = new Map();
  // Assinaturas previstas entram NA FATURA do cartão (vencimento da fatura), nunca na data esperada da cobrança: o mesmo total do resumo.
  const predicted = Rec.predictedRows(db, { today, from, to });
  // Previsões de gasto (Task 8): só na variante 'com previsão'; entram na fatura do cartão (max(0, previsto − realizado)), nunca em fatura fechada.
  const fcRows = withForecast ? Fc.rows(db, { today, from, to }) : [];
  for (const r of [...db.prepare("SELECT month,card_id,kind,amount,due_date,projected,manual,due_real,pending FROM tx WHERE kind IN ('despesa','estorno') AND ignored=0 AND month>=? AND month<=? AND " + L.OK_MONTH_SQL).all(from, to), ...predicted, ...fcRows]) {
    const k = `${r.month}|${r.card_id ?? ''}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r);
  }
  const credMap = Q.cardCredits(db); // crédito de cartão: abate só a fatura do mesmo cartão (nunca vira entrada de dinheiro)
  const payMap = IP.appliedMap(db);
  const hasClosed = {}, notClosed = {};
  for (const [k, rs] of groups) {
    const [m, cid] = k.split('|'); const card = cid ? cards.get(+cid) : null;
    const cu = card ? require('./credits').usedFor(credMap, card.id, m) : 0; const total = reais(rs.reduce((a, r) => a + (r.kind === 'estorno' ? -cents(r.amount) : cents(r.amount)), 0) - cents(cu)); // centavos inteiros; reais só no valor final
    if (!(total > 0)) { // fatura zerada ou credora: não há saída nem ENTRADA de caixa (o crédito só abate a próxima fatura do cartão); o mês continua contando como fechado
      if (!rs.some((r) => !r.projected && !r.predicted && !r.forecast && !r.manual && r.due_real === 0) && rs.some((r) => !r.projected && !r.predicted && !r.forecast)) hasClosed[m] = true;
      continue;
    }
    const dues = rs.map((r) => r.due_date).filter(Boolean).sort();
    let due = dues.length ? dues[dues.length - 1] : (card && card.due_day ? `${m}-${L.pad(Math.min(card.due_day, L.daysIn(+m.slice(0, 4), +m.slice(5, 7))))}` : null);
    let assumed = null; if (!due) { due = `${m}-10`; assumed = `Vencimento de ${card ? card.name : 'lançamentos sem cartão'} em ${m} presumido (dia 10).`; }
    const open = rs.some((r) => !r.projected && !r.predicted && !r.forecast && !r.manual && r.due_real === 0);
    const status = open ? 'aberta' : rs.some((r) => !r.projected && !r.predicted && !r.forecast) ? 'fechada' : 'projetada';
    if (status === 'fechada') hasClosed[m] = true; else notClosed[m] = true;
    // Pagamentos registrados (invoice_payments aplicados): a fatura projeta só o RESTANTE; cada pagamento é um evento próprio na sua data (abaixo).
    // Marca legada "paga" = quitação: o que faltava saiu na data da marca (sem somar de novo os pagamentos). O gasto (`total`) não muda.
    const fkey = `fatura:${cid || 0}:${m}`; const pays = card ? (payMap.get(`${card.id}|${m}`) || []) : [];
    const ps = IP.state({ grossCents: cents(total), payments: pays, legacyPaidDate: markOf(fkey).paidDate });
    const byPay = pays.length > 0 && ps.remainingCents === 0 && !ps.legacyPaidDate; // quitada só pelos pagamentos registrados
    const label = `Fatura ${card ? card.name : 'sem cartão'}${pays.length && ps.remainingCents > 0 ? ' (restante após pagamento parcial)' : ''}`;
    ev({ key: fkey, kind: 'fatura', label, date: due, amount: -reais(ps.remainingCents), accountId: card ? card.account_id ?? null : null, month: m, known: status === 'fechada', assumed,
      ...(byPay ? { paid: true, paidDate: ps.lastPaymentDate, includeToday: false } : {}),
      meta: { cardId: card ? card.id : null, status, total, predicted: M.sumReais(rs.filter((r) => r.predicted), (r) => r.amount), forecast: M.sumReais(rs.filter((r) => r.forecast), (r) => r.amount),
        payment: { status: ps.status, applied: reais(ps.appliedCents), remaining: reais(ps.residualCents), excess: reais(ps.excessCents), ids: pays.map((p) => p.id) },
        ...(pays.length ? { partialPaid: reais(ps.appliedCents), originalAmount: -total } : {}) } });
  }
  // Cada pagamento aplicado é uma saída na SUA data: antes/na âncora já está no saldo informado (não desconta de novo); depois dela, sai no dia do pagamento.
  for (const ps of payMap.values()) for (const p of ps) {
    if (p.date < `${from}-01`) continue; const card = cards.get(p.cardId);
    input.events.push({ key: `pagamento-fatura:${p.id}`, kind: 'pagamento-fatura', label: `Pagamento da fatura ${card ? card.name : 'cartão'} (${p.month.slice(5)}/${p.month.slice(0, 4)})`, date: p.date, amount: -reais(p.amountCents),
      accountId: p.accountId ?? (card ? card.account_id ?? null : null), month: p.date.slice(0, 7), known: true, paid: true, paidDate: p.date, includeToday: false, meta: { paymentId: p.id, cardId: p.cardId, invoiceMonth: p.month, origin: p.origin } });
  }
  if (withForecast) {
    for (const x of Fc.accountItems(db, { today, from, to })) {
      input.events.push({ key: `previsao:${x.forecastId}:${x.month}`, kind: 'previsao', label: `Previsão: ${x.name}`, date: x.date, amount: -x.add, accountId: x.account_id, month: x.month, known: false, paid: false, paidDate: null, includeToday: false,
        assumed: x.assumedDay ? `Previsão "${x.name}": dia ${x.date.slice(8)} presumido (informe o dia).` : null, meta: { forecastId: x.forecastId, pay: 'conta', forecast: true } });
    }
  }
  for (const m of months) input.monthKnown[m] = !!hasClosed[m] && !notClosed[m];

  // parcelas de empréstimo (valor contratado; status vem de loan_payments)
  for (const r of db.prepare(`SELECT p.loan_id,p.n,p.due_date,p.amount,p.status,p.paid_date,l.name,l.account_id FROM loan_payments p JOIN loans l ON l.id=p.loan_id WHERE l.active=1 AND p.due_date>=? AND p.due_date<=? ORDER BY p.due_date`).all(`${from}-01`, input.endDate)) {
    const mk = r.status === 'paga' ? { paidDate: r.paid_date || null, includeToday: false } : markOf(`parcela:${r.loan_id}:${r.n}`);
    input.events.push({ key: `parcela:${r.loan_id}:${r.n}`, kind: 'parcela', label: `${r.name} (${r.n})`, date: r.due_date, amount: -r.amount, accountId: r.account_id ?? null, month: r.due_date.slice(0, 7), known: true,
      paid: r.status === 'paga', paidDate: mk.paidDate, includeToday: mk.includeToday, meta: { loanId: r.loan_id, n: r.n } });
  }

  // resultado do mês (fluxo) vindo do /api/summary
  const fl = flow || Q.summary(db, nowM).flow;
  for (const f of fl) input.monthResults[f.month] = withForecast && f.saldoComPrevisao !== undefined ? f.saldoComPrevisao : f.saldo;

  // baixa automática pelo extrato (auto_marks, sem lápide): origem mostrada nos eventos pagos; só vale se a data da baixa ainda for a do extrato
  const autos = new Map(db.prepare('SELECT * FROM auto_marks WHERE undone=0').all().map((a) => [a.key, a]));
  for (const e of input.events) { const a = e.paid && autos.get(e.key); if (a && e.paidDate === a.row_date) e.meta = { ...(e.meta || {}), auto: { date: a.row_date, amount: a.row_amount, desc: a.row_desc, diff: a.diff, byUser: !!a.by_user } }; }

  // sugestões de baixa: pagamento de fatura do OFX com valor e data compatíveis. Só sugere; nunca marca.
  const pays = db.prepare("SELECT id,card_id,date,amount,descr FROM tx WHERE kind='pagamento' AND ignored=0").all();
  for (const e of input.events) {
    if (e.kind !== 'fatura' || e.paid) continue;
    const hit = pays.find((p) => p.card_id === e.meta.cardId && Math.abs(p.amount - Math.abs(e.amount)) <= 0.05 && Math.abs(A.days(p.date, e.date)) <= 20);
    if (hit) input.suggestions.push({ key: e.key, label: e.label, txId: hit.id, txDate: hit.date, amount: hit.amount, descr: hit.descr });
  }
  // pagamento PARCIAL confirmado (recon_items.kind='parcial'): abate do evento só o que o saldo informado JÁ reflete (linha do extrato até a data da âncora da conta); nunca quita.
  const prim0 = anchors.find((a) => a.accountId === prim) || anchors.slice().sort((a, b) => a.accountId - b.accountId)[0];
  for (const p of db.prepare("SELECT keys,row_amount,row_date FROM recon_items WHERE state='confirmado' AND kind='parcial'").all()) {
    let ks = []; try { ks = JSON.parse(p.keys); } catch { ks = []; }
    if (IP.faturaKey(ks[0])) continue; // fatura de cartão: o parcial confirmado já é um pagamento registrado (invoice_payments) e foi abatido acima
    const e = input.events.find((x) => x.key === ks[0]); if (!e || e.paid || e.amount >= 0) continue;
    const own = anchors.find((a) => a.accountId === e.accountId) || prim0; if (!own || p.row_date > own.date) continue;
    const rest = Math.min(0, reais(cents(e.amount) + cents(p.row_amount))); e.meta = { ...(e.meta || {}), partialPaid: reais(cents((e.meta && e.meta.partialPaid) || 0) + cents(p.row_amount)), originalAmount: (e.meta && e.meta.originalAmount) ?? e.amount };
    e.amount = rest; e.label = `${e.label} (restante após pagamento parcial)`;
  }
  return input;
}

// Cenário "Se mantiver o padrão" (Task 9 A1): MESMA entrada do conhecido (uma só coleta) + um evento por cartão e mês na data de vencimento da fatura. Faixa = percentis 25–75 do saldo ACUMULADO por reamostragem (pattern.js `band`), aplicados sobre o saldo da linha central (que é a mediana do mesmo gasto acumulado, logo sempre dentro da faixa); não são mais simulações com a soma das faixas por cartão.
// Nunca altera o conhecido nem o "com previsão"; é só uma estimativa à parte.
function padraoVariants(db, input, pat, flow) {
  const cards = new Map(db.prepare('SELECT * FROM cards').all().map((c) => [c.id, c]));
  const dueOf = new Map(input.events.filter((e) => e.kind === 'fatura').map((e) => [e.key, e.date]));
  const mk = (field) => Pat.flatRows(pat).filter((x) => x[field] > 0).map((x) => {
    const c = cards.get(x.card_id); const key = `fatura:${x.card_id}:${x.month}`;
    const date = dueOf.get(key) || `${x.month}-${L.pad(Math.min((c && c.due_day) || 10, L.daysIn(+x.month.slice(0, 4), +x.month.slice(5, 7))))}`;
    return { key: `padrao:${x.card_id}:${x.month}`, kind: 'padrao', label: `Estimativa pelo padrão: ${c ? c.name : 'cartão'}`, date, amount: -x[field], accountId: c ? c.account_id ?? null : null, month: x.month, known: false, paid: false, paidDate: null, includeToday: false, meta: { pattern: true, cardId: x.card_id } };
  });
  const monthResults = {}; for (const f of flow) monthResults[f.month] = f.saldoPadrao !== undefined ? f.saldoPadrao : null;
  const mid = simulate({ ...input, events: [...input.events, ...mk('amount')], monthResults });
  // saldo da faixa no mês h = saldo central + (gasto acumulado central (mediana) − gasto acumulado do percentil); depois do último mês estimado a diferença acumulada se mantém.
  const bandMonths = Object.keys((pat.band && pat.band.byMonth) || {}).sort();
  const closings = (field) => { const out = {}; for (const b of mid.byMonth) { const last = bandMonths.filter((m) => m <= b.month).pop(); const d = last ? pat.band.byMonth[last].mid - pat.band.byMonth[last][field] : 0; out[b.month] = Math.round((b.closing + d) * 100) / 100; } return out; };
  return { available: true, daily: mid.daily, byMonth: mid.byMonth, firstNegative: mid.firstNegative, min: mid.min, openingBalance: mid.openingBalance, p25: { byMonth: closings('p25') }, p75: { byMonth: closings('p75') }, band: pat.band,
    note: 'Estimativa: compras à vista e parcelados NOVOS pelo seu padrão dos últimos 12 meses com fatura fechada de cada cartão. Não é lançamento.' };
}

function reconCounts(db) {
  const n = (sql) => db.prepare(sql).get().n;
  return { reviews: n("SELECT COUNT(*) n FROM import_reviews WHERE status='pendente'"), items: n("SELECT COUNT(*) n FROM recon_items WHERE state IN ('sugerido','ambiguo')"), errors: n('SELECT COUNT(*) n FROM imports WHERE recon_error IS NOT NULL') };
}
function compute(db, { today = Loans.todayISO(), flow = null, pattern = null, withPattern = true } = {}) {
  if (!flow) flow = Q.summary(db, today.slice(0, 7)).flow;
  const input = collect(db, { today, flow });
  const accounts = A.listAccounts(db, today);
  if (!input.anchors.length) return { hasAnchor: false, accounts, today, suggestions: [], comPrevisao: null, recon: reconCounts(db) };
  const r = simulate(input);
  r.accounts = accounts;
  r.recon = reconCounts(db); // pendências da revisão (extratos sem vínculo, linhas a decidir, conciliação com erro)
  const flowF = flow;
  // Depois da última fatura com compras o fluxo só tem compromissos conhecidos: não inclui compras novas.
  const lk = Q.lastKnownMonth(db); r.knownUntil = lk;
  r.knownNote = 'Só compromissos conhecidos (faturas já lançadas, parcelas, assinaturas ativas, salário, conta conjunta e empréstimos); não inclui compras novas.';
  for (const b of r.byMonth) b.onlyKnown = !!lk && b.month > lk;
  const keys = new Set(r.events.map((e) => e.key));
  r.suggestions = input.suggestions.filter((s) => keys.has(s.key));
  // Variante 'com previsão' (mesma simulação, mais as previsões ativas). Sem previsão que some, é idêntica ao conhecido.
  const hasForecast = Fc.occurrences(db, { today, from: input.anchors.reduce((m, a) => (a.date.slice(0, 7) < m ? a.date.slice(0, 7) : m), input.anchors[0].date.slice(0, 7)), to: input.endDate.slice(0, 7) }).some((o) => o.add > 0);
  let rf = r;
  if (hasForecast) { rf = simulate(collect(db, { today, flow: flowF, withForecast: true })); for (const b of rf.byMonth) b.onlyKnown = !!lk && b.month > lk; }
  r.hasForecast = hasForecast;
  r.comPrevisao = { hasForecast, daily: rf.daily, byMonth: rf.byMonth, events: rf.events, firstNegative: rf.firstNegative, min: rf.min, openingBalance: rf.openingBalance };
  const pat = withPattern ? (pattern || Pat.compute(db, today)) : null;
  r.padrao = pat && pat.available ? padraoVariants(db, input, pat, flowF) : { available: false, reason: pat ? pat.reason : '' };
  r.settings = { conj_rule: Q.getSet(db, 'conj_rule', 'fixed_day'), conj_dia: setting(db, 'conj_dia') === null ? null : Number(setting(db, 'conj_dia')) };
  return r;
}

// ---------------------------------------------------------------- marcar pago
// Chave de baixa: formato exato e o item precisa existir (senão qualquer texto virava linha em cash_marks).
function keyExists(db, k) {
  const has = (sql, ...a) => !!db.prepare(sql).get(...a);
  switch (k.type) {
    case 'fatura': { const m = /^(\d+):(\d{4}-\d{2})$/.exec(k.rest); return !!m && L.isYM(m[2]) && (m[1] === '0' || has('SELECT 1 x FROM cards WHERE id=?', +m[1])); }
    case 'conjunta': return L.isYM(k.rest);
    case 'conjunta-extra': return /^\d+$/.test(k.rest) && has('SELECT 1 x FROM incomes WHERE id=?', +k.rest);
    case 'receita': { const m = /^(\d+):(\d{4}-\d{2}-\d{2})$/.exec(k.rest); return !!m && L.validDate(m[2]) && has('SELECT 1 x FROM incomes WHERE id=?', +m[1]); }
    case 'parcela': { const m = /^(\d+):(\d+)$/.exec(k.rest); return !!m && has('SELECT 1 x FROM loans WHERE id=?', +m[1]); }
    default: return false;
  }
}
function parseKey(key) { const m = /^(fatura|conjunta|conjunta-extra|receita|parcela):(.+)$/.exec(String(key || '')); return m ? { type: m[1], rest: m[2] } : null; }
// action: 'paid' (paid_date; padrão hoje) | 'unpaid' (confirma que NÃO saiu: inclui no dia da âncora) | 'clear'
function mark(db, key, b, today = Loans.todayISO()) {
  const r = markRaw(db, key, b, today);
  if (r.ok) { // qualquer ação do usuário numa baixa automática a desfaz (lápide: o extrato não a reaplica); o item da central de revisão vira 'desfeito' quando nenhuma chave dele segue baixada
    const live = db.prepare('SELECT row_uid FROM auto_marks WHERE key=? AND undone=0').all(key);
    db.prepare('UPDATE auto_marks SET undone=1 WHERE key=?').run(key);
    if (IP.faturaKey(key)) for (const a of live) IP.reverseRef(db, 'extrato', a.row_uid, 'baixa automática desfeita/alterada pelo usuário'); // o pagamento daquela linha do extrato deixa de contar (histórico preservado)
    for (const a of live) if (!db.prepare('SELECT 1 x FROM auto_marks WHERE row_uid=? AND undone=0').get(a.row_uid)) db.prepare("UPDATE recon_items SET state='desfeito', reason='baixa desfeita pelo usuário', decided_at=datetime('now','localtime') WHERE row_uid=? AND state='confirmado'").run(a.row_uid);
  }
  return r;
}
function markRaw(db, key, b, today) {
  const k = parseKey(key); if (!k || !keyExists(db, k)) return { error: 'Item inválido.' };
  const action = b.action || 'paid';
  if (!['paid', 'unpaid', 'clear'].includes(action)) return { error: "action deve ser 'paid', 'unpaid' ou 'clear'." };
  const date = b.paid_date === undefined || b.paid_date === null || b.paid_date === '' ? today : b.paid_date;
  if (action === 'paid' && !L.validDate(date)) return { error: 'Data do pagamento inválida.' };
  if (k.type === 'parcela') {
    const [loanId, n] = k.rest.split(':').map(Number);
    if (!Number.isInteger(loanId) || !Number.isInteger(n)) return { error: 'Item inválido.' };
    if (action === 'paid') return Loans.setPayment(db, loanId, n, { status: 'paga', paid_date: date });
    if (action === 'clear') return Loans.setPayment(db, loanId, n, { status: 'aberta' });
    return { error: 'Para parcela use paid ou clear.' };
  }
  if (action === 'clear') db.prepare('DELETE FROM cash_marks WHERE key=?').run(key);
  else if (action === 'unpaid') db.prepare('INSERT INTO cash_marks(key,paid_date,include_today) VALUES(?,NULL,1) ON CONFLICT(key) DO UPDATE SET paid_date=NULL, include_today=1, source=NULL').run(key);
  else db.prepare('INSERT INTO cash_marks(key,paid_date,include_today) VALUES(?,?,0) ON CONFLICT(key) DO UPDATE SET paid_date=excluded.paid_date, include_today=0, source=NULL').run(key, date);
  return { ok: true };
}

module.exports = { simulate, collect, compute, mark, cents, reais };
