'use strict';
// Consultas de leitura: resumo, lançamentos e contexto dos alertas. Recebe `db` por parâmetro.
const L = require('./lib');
const Loans = require('./loans');
const Limits = require('./limits');
const Rec = require('./recurrences');
const Credits = require('./credits');
const Cat = require('./categories');
const Clock = require('./clock');
const Fc = require('./forecasts');
const Pattern = require('./pattern');
const IP = require('./invoicepay');
const M = require('./money'); // dinheiro: acumula em centavos inteiros, converte na fronteira (ver money.js)

const MONTH_RE = { test: (s) => L.isYM(s) }; // 01–12 e ano plausível
const ym = (d) => d.slice(0, 7);
const nowMonth = require('./clock').nowMonth;
const getSet = (db, k, d) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : d; };
// Padrão do repasse mensal da conta conjunta: 0 (sem dado pessoal no código); o dono define em seed.local.js (defaults.conj_total).
const defConj = () => Number((require('./localseed')().defaults || {}).conj_total) || 0;
const signed = (r) => (r.kind === 'estorno' ? -r.amount : r.amount); // reais (só para exibição/cópia de linha)
const signedC = (r) => (r.kind === 'estorno' ? -M.toCents(r.amount) : M.toCents(r.amount)); // centavos inteiros: usar em toda soma
const r2 = M.round2;
function monthsBetween(a, b) { const out = []; let [y, m] = a.split('-').map(Number); while (`${y}-${L.pad(m)}` <= b) { out.push(`${y}-${L.pad(m)}`); if (++m > 12) { m = 1; y++; } } return out; }

// Receitas do mês. `recurring` = base recorrente (salário etc.; é a única base de % da renda e do teto de cartões);
// `toJoint` = parte das receitas únicas destinada à conta conjunta (vira saída extra da conjunta no mesmo mês, além da conjunta fixa).
function incomeFor(db, month) {
  let total = 0, recurring = 0, toJoint = 0; const items = []; // centavos inteiros
  for (const i of db.prepare('SELECT * FROM incomes WHERE active=1 ORDER BY recurring DESC, id').all()) {
    if (i.recurring ? !(L.isYM(i.start_month) && (!i.end_month || L.isYM(i.end_month))) : !L.validDate(i.date)) continue; // receita com mês/data inválido já gravado: fora do cálculo (aviso no resumo)
    const hit = i.recurring ? (i.start_month <= month && (!i.end_month || month <= i.end_month)) : (i.date && ym(i.date) === month);
    if (!hit) continue;
    total += M.toCents(i.amount); if (i.recurring) recurring += M.toCents(i.amount); else toJoint += M.toCents(i.to_joint || 0);
    const d = i.recurring ? L.incomeDate(month, i.day, i.weekend_rule) : { nominal: i.date, effective: i.date, moved: false };
    items.push({ id: i.id, descr: i.descr, amount: i.amount, category: i.category, recurring: i.recurring ? 1 : 0, weekend_rule: i.weekend_rule || 'none', to_joint: i.to_joint || 0, date: d.effective, nominal_date: d.nominal, moved: d.moved });
  }
  return { total: M.fromCents(total), recurring: M.fromCents(recurring), unique: M.fromCents(total - recurring), toJoint: M.fromCents(toJoint), items };
}

const withBrand = (r, extra = {}) => ({ ...r, merchant: r.merchant || r.base, brand: r.brand !== undefined ? r.brand : L.brandOf(r.descr || r.base), ...extra });
// Marca (agrupa MERCADOLIVRE / MERCADO LIVRE / MP*MERCADOLIV) ou, sem marca, o nome limpo do estabelecimento.
const brandCache = new Map();
const brandOfRow = (r) => { if (r.brand !== undefined) return r.brand; const k = r.descr || r.base || ''; if (!brandCache.has(k)) { if (brandCache.size > 5000) brandCache.clear(); brandCache.set(k, L.brandOf(k)); } return brandCache.get(k); };
const groupKeyOf = (r) => { const b = brandOfRow(r); return b ? `b:${b.key}` : `m:${r.merchant || r.base}`; };
const agg = (rows, keyFn) => { const m = {}; for (const r of rows) { const k = keyFn(r); m[k] = (m[k] || 0) + signedC(r); } return Object.entries(m).map(([name, value]) => ({ name, value: M.fromCents(value) })).sort((a, b) => b.value - a.value); };

function withLoans(list, on, items, keyFn) {
  if (!on || !items.length) return list;
  const m = new Map(list.map((x) => [x.name, x.value]));
  for (const i of items) m.set(keyFn(i), M.addReais(m.get(keyFn(i)) || 0, i.amount));
  return [...m].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
}
function loanTotals(list, mes) {
  const act = list.filter((l) => l.active); const sum = (k) => M.sumReais(act, (l) => l[k] || 0);
  return { pago: sum('pago'), aPagar: sum('aPagar'), jurosTotais: sum('jurosTotais'), saldoDevedorEstimado: act.every((l) => l.saldoDevedorEstimado !== null) ? sum('saldoDevedorEstimado') : null,
    saldoDevedorEhEstimativa: true, emprestimosMes: mes, conferir: act.reduce((a, l) => a + l.conferirCount, 0) };
}

// Fatura aberta/parcial: lançamentos de arquivo "Próxima Fatura" (vencimento estimado, due_real=0). Projeção e manual não contam.
const isOpen = (rs) => rs.some((r) => !r.projected && !r.predicted && !r.manual && r.due_real === 0);
const statusOf = (rs) => (!rs.length ? 'sem-dados' : isOpen(rs) ? 'aberta' : rs.some((r) => !r.projected && !r.predicted) ? 'fechada' : 'projetada');

// Último mês de vencimento com COMPRA real (não parcela, não projeção, não previsão): daí em diante o fluxo só tem compromissos conhecidos.
function lastKnownMonth(db) {
  const r = db.prepare("SELECT MAX(month) m FROM tx WHERE kind='despesa' AND ignored=0 AND projected=0 AND (inst_total IS NULL OR inst_total<=1) AND source<>'Manual' AND " + L.OK_MONTH_SQL).get();
  return r && r.m ? r.m : null;
}

// Crédito de cartão por cartão (mesma conta do resumo: despesas − estornos reais + assinaturas previstas por cartão e mês; só abate o que vem depois da fatura com crédito).
function cardCredits(db) {
  const nm = nowMonth(); const rows = db.prepare("SELECT card_id,month,kind,amount FROM tx WHERE kind IN ('despesa','estorno') AND ignored=0 AND card_id IS NOT NULL AND " + L.OK_MONTH_SQL).all();
  const lo = rows.reduce((a, r) => (r.month < a ? r.month : a), nm);
  const pred = db.prepare("SELECT 1 x FROM recurrences WHERE status='ativa' LIMIT 1").get() ? Rec.predictedRows(db, { today: Clock.todayISO(), from: lo, to: L.addMonthsYM(nm, 12) }) : [];
  const totC = new Map(); for (const r of [...rows, ...pred]) if (r.card_id != null) { const k = `${r.card_id}|${r.month}`; totC.set(k, (totC.get(k) || 0) + signedC(r)); }
  return Credits.compute(db, { totals: new Map([...totC].map(([k, c]) => [k, M.fromCents(c)])) }); // Credits recebe reais e volta a centavos por dentro
}

// Linhas já gravadas com mês/data inválido (2026-13, 0001-01): ficam fora dos cálculos e viram aviso, nunca erro 500.
function dataWarnings(db) {
  const w = []; const n = (sql) => db.prepare(sql).get().c;
  const tx = n("SELECT COUNT(*) c FROM tx WHERE NOT (" + L.OK_MONTH_SQL + ")");
  if (tx) w.push({ type: 'mes_invalido', where: 'lançamentos', count: tx, message: `${tx} lançamento(s) têm mês inválido e foram deixados de fora das contas. Corrija ou apague.` });
  const inc = db.prepare('SELECT recurring,start_month,end_month,date FROM incomes').all().filter((i) => (i.recurring ? !(L.isYM(i.start_month) && (!i.end_month || L.isYM(i.end_month))) : !L.validDate(i.date))).length;
  if (inc) w.push({ type: 'mes_invalido', where: 'receitas', count: inc, message: `${inc} receita(s) têm mês/data inválido e não entram no cálculo.` });
  const rec = db.prepare('SELECT start,"end" AS e FROM recurrences').all().filter((r) => !(L.isYM(r.start) && (!r.e || L.isYM(r.e)))).length;
  if (rec) w.push({ type: 'mes_invalido', where: 'assinaturas', count: rec, message: `${rec} assinatura(s) têm mês inicial/final inválido e não geram previsão.` });
  const fc = db.prepare('SELECT freq,month,start,"end" AS e FROM forecasts').all().filter((f) => !((f.freq === 'unica' ? L.isYM(f.month) : L.isYM(f.start)) && (!f.e || L.isYM(f.e)))).length;
  if (fc) w.push({ type: 'mes_invalido', where: 'previsões', count: fc, message: `${fc} previsão(ões) têm mês inválido e não entram no cálculo.` });
  return w;
}

function summary(db, month, cardId = null, opts = {}) {
  const real0 = db.prepare("SELECT * FROM tx WHERE kind IN ('despesa','estorno') AND ignored=0 AND " + L.OK_MONTH_SQL).all();
  const cards = db.prepare('SELECT * FROM cards ORDER BY id').all();
  const nm = nowMonth();
  const hasRec = !!db.prepare("SELECT 1 x FROM recurrences WHERE status='ativa' LIMIT 1").get();
  const hasFc = !!db.prepare('SELECT 1 x FROM forecasts WHERE active=1 LIMIT 1').get();
  const todayC = Loans.todayISO(); const pat = opts.noPattern ? { available: false, reason: 'Não calculada neste uso (alertas).', months: {}, cards: [], notes: [], window: null } : Pattern.compute(db, todayC); // Task 9 (A1): estimativa pelo padrão, à parte (só entra nos campos `padrao*`)
  let lo = real0.reduce((a, r) => (r.month < a ? r.month : a), nm);
  let hi = real0.reduce((a, r) => (r.month > a ? r.month : a), nm);
  if ((hasRec || hasFc || pat.available) && L.addMonthsYM(nm, 12) > hi) hi = L.addMonthsYM(nm, 12); // assinaturas, previsões ativas e a estimativa do padrão aparecem nos 12 meses à frente
  const em = Loans.emprestimosByMonth(db);
  if (em.last && em.last > hi) hi = em.last;
  if (MONTH_RE.test(month || '') && Math.abs(monthsBetween(nm < month ? nm : month, nm < month ? month : nm).length) <= 121) { if (month > hi) hi = month; if (month < lo) lo = month; }
  for (const i of db.prepare('SELECT start_month,end_month,date,recurring FROM incomes WHERE active=1').all()) { if (i.recurring ? !(L.isYM(i.start_month) && (!i.end_month || L.isYM(i.end_month))) : !L.validDate(i.date)) continue; const m = i.recurring ? i.start_month : ym(i.date); if (m < lo) lo = m; }
  if (lo > nm) lo = nm;
  const conjInicio = getSet(db, 'conj_inicio', '2026-01');
  const conj = Number(getSet(db, 'conj_total', defConj())), invest = Number(getSet(db, 'conj_invest', 0));
  const months = monthsBetween(lo, hi);
  // Assinaturas previstas (só as ativas, só o que ainda não apareceu na fatura): mesmas linhas para totais, popups, teto e saldo.
  const all = hasRec ? [...real0, ...Rec.predictedRows(db, { today: Clock.todayISO(), from: lo, to: [hi, L.addMonthsYM(nm, 12)].sort()[0] })] : real0;
  const lastKnown = lastKnownMonth(db);
  const byM = {}, acc = {}; // acc: acumuladores em centavos inteiros por mês (g gastos, gp projetados, gpr previstos, cg crédito gerado, cc crédito usado); convertidos ao montar `flow`
  for (const m of months) { const ic = incomeFor(db, m); const inc = ic.total; const cf = m >= conjInicio ? conj : 0; byM[m] = { month: m, gastos: 0, receitas: inc, receitasRecorrentes: ic.recurring, conjuntaFixa: cf, conjuntaExtra: ic.toJoint, conjunta: M.addReais(cf, ic.toJoint), projetado: m > nm, hasIncome: inc > 0, real: false, gastosProjetados: 0, gastosPrevistos: 0, emprestimos: (em.byMonth.get(m) || { total: 0 }).total, onlyKnown: !!lastKnown && m > lastKnown, creditoCartao: 0, creditoGerado: 0 }; acc[m] = { g: 0, gp: 0, gpr: 0, cg: 0, cc: 0 }; }
  for (const r of all) { const a = acc[r.month], c = signedC(r); a.g += c; if (r.projected) a.gp += c; else if (r.predicted) a.gpr += c; else byM[r.month].real = true; }
  // Crédito de cartão (fatura fechada com saldo credor): abate só a próxima fatura do mesmo cartão (max(0, compras − crédito)); nunca vira receita nem saldo em conta.
  const cardMonth = new Map(); for (const r of all) if (r.card_id != null) { const k = `${r.card_id}|${r.month}`; cardMonth.set(k, (cardMonth.get(k) || 0) + signedC(r)); } // centavos
  const credMap = Credits.compute(db, { totals: new Map([...cardMonth].map(([k, c]) => [k, M.fromCents(c)])) });
  // Fatura com total NEGATIVO (saldo credor: estornos > compras) não reduz o gasto do mês: o excesso é o crédito, que só abate a próxima fatura do cartão (Credits). Sem isso, o crédito contaria 2 vezes.
  for (const [k, v] of cardMonth) if (v < 0) { const mo = k.split('|')[1]; if (acc[mo]) { acc[mo].g += -v; acc[mo].cg += -v; } }
  for (const c of credMap.values()) for (const u of c.used) if (acc[u.month]) { const uc = M.toCents(u.used); acc[u.month].g -= uc; acc[u.month].cc += uc; }
  const net = (x, g) => M.fromCents(M.toCents(x.receitas) - M.toCents(g) - M.toCents(x.conjunta) - M.toCents(x.emprestimos)); // receitas − gastos − conjunta − empréstimos, em centavos
  const flow = months.map((m) => {
    const x = byM[m], a = acc[m]; x.gastos = M.fromCents(a.g); x.gastosProjetados = M.fromCents(a.gp); x.gastosPrevistos = M.fromCents(a.gpr); x.creditoGerado = M.fromCents(a.cg); x.creditoCartao = M.fromCents(a.cc);
    x.saldo = x.hasIncome ? net(x, x.gastos) : null; // sem receita cadastrada não há "sobra"
    return x;
  });
  // Task 8 (F): previsões de gasto lado a lado com o conhecido. `gastos`/`saldo` seguem SÓ com o conhecido; a previsão soma max(0, previsto − realizado) e nada em fatura fechada.
  const fcOcc = hasFc ? Fc.occurrences(db, { today: todayC, from: lo, to: [hi, L.addMonthsYM(nm, 12)].sort()[0] }) : [];
  for (const x of flow) {
    const o = fcOcc.filter((f) => f.month === x.month);
    x.previsaoCartao = M.sumReais(o.filter((f) => f.pay === 'cartao'), (f) => f.add); x.previsaoConta = M.sumReais(o.filter((f) => f.pay === 'conta'), (f) => f.add);
    x.previsao = M.addReais(x.previsaoCartao, x.previsaoConta); x.gastosComPrevisao = M.addReais(x.gastos, x.previsao);
    x.saldoComPrevisao = x.hasIncome ? net(x, x.gastosComPrevisao) : null;
  }
  // Task 9 (A1): cenário "Se mantiver o padrão" (estimativa, à parte). Não altera gastos/saldo (só conhecido) nem a previsão; independe das previsões do usuário e não soma com elas.
  for (const x of flow) {
    const pm = pat.available ? pat.months[x.month] : null;
    x.padrao = pm ? pm.total : 0; x.padraoAvista = pm ? pm.avista : 0; x.padraoParcelas = pm ? pm.parcelas : 0;
    x.padraoCartoes = pm ? pm.cards.filter((c) => c.total > 0).map((c) => ({ card_id: c.card_id, card: c.card, avista: c.avista, parcelas: c.parcelas, total: c.total, k: c.k, N: c.N, launchedAvista: c.launchedAvista, launchedNovos: c.launchedNovos, avistaMedian: c.avistaMedian, contratadoMedian: c.contratadoMedian })) : [];
    x.gastosPadrao = M.addReais(x.gastos, x.padrao); x.saldoPadrao = x.hasIncome ? net(x, x.gastosPadrao) : null;
  }
  // Task 8 (C): saldo transportado. Vem do MESMO serviço do fluxo diário (âncora): sem âncora ou mês fora da grade = null, nunca zero.
  const cf = require('./cashflow').compute(db, { today: todayC, flow, pattern: pat });
  const bm = new Map(cf.hasAnchor ? cf.byMonth.map((b) => [b.month, b]) : []); const bf = new Map(cf.hasAnchor ? cf.comPrevisao.byMonth.map((b) => [b.month, b]) : []);
  const pp = cf.hasAnchor && cf.padrao && cf.padrao.available ? cf.padrao : null; const bp = new Map(pp ? pp.byMonth.map((b) => [b.month, b]) : []);
  for (const x of flow) {
    const q = bp.get(x.month);
    x.saldoInicialPadrao = q ? q.opening : null; x.saldoFinalPadrao = q ? q.closing : null; x.saldoMinimoPadrao = q ? q.min : null;
    x.saldoFinalPadraoP25 = q ? (pp.p25.byMonth[x.month] ?? null) : null; x.saldoFinalPadraoP75 = q ? (pp.p75.byMonth[x.month] ?? null) : null; // saldo mais ALTO / mais BAIXO da faixa provável (percentis 25–75 do gasto acumulado)
    x.padraoCentroFora = q && x.saldoFinalPadraoP25 !== null ? !(x.saldoFinalPadraoP75 <= q.closing && q.closing <= x.saldoFinalPadraoP25) : false; // verificação: a linha central é a mediana do gasto acumulado, então deve ficar sempre dentro da faixa (continua informado se algum dia sair)
    x.estimativa = { gastos: x.gastosPadrao, resultado: x.saldoPadrao, saldoInicial: x.saldoInicialPadrao, saldoFinal: x.saldoFinalPadrao, saldoFinalP25: x.saldoFinalPadraoP25, saldoFinalP75: x.saldoFinalPadraoP75, padrao: x.padrao, padraoAvista: x.padraoAvista, padraoParcelas: x.padraoParcelas, centroForaDaFaixa: x.padraoCentroFora };
  }
  for (const x of flow) {
    const b = bm.get(x.month), p = bf.get(x.month);
    x.resultado = x.saldo; x.resultadoComPrevisao = x.saldoComPrevisao;
    x.saldoInicial = b ? b.opening : null; x.saldoFinal = b ? b.closing : null; x.saldoMinimo = b ? b.min : null;
    x.saldoInicialComPrevisao = p ? p.opening : null; x.saldoFinalComPrevisao = p ? p.closing : null; x.saldoMinimoComPrevisao = p ? p.min : null;
    x.saldoParcial = !!(b && b.partial);
    x.saldoNota = x.saldoParcial ? `Mês da âncora: o saldo inicial é o de ${cf.anchor.date.split('-').reverse().join('/')} e o resultado considera o mês inteiro; por isso o resultado não é igual a saldo final − saldo inicial.` : null;
    x.conhecido = { gastos: x.gastos, resultado: x.saldo, saldoInicial: x.saldoInicial, saldoFinal: x.saldoFinal };
    x.comPrevisao = { gastos: x.gastosComPrevisao, resultado: x.saldoComPrevisao, saldoInicial: x.saldoInicialComPrevisao, saldoFinal: x.saldoFinalComPrevisao, previsao: x.previsao, previsaoCartao: x.previsaoCartao, previsaoConta: x.previsaoConta };
  }
  if (!byM[month]) month = months.includes(nm) ? nm : months[months.length - 1];
  const tot = flow.find((f) => f.month === month);
  const inMonth = all.filter((r) => r.month === month);
  const sel = cardId ? all.filter((r) => r.card_id === cardId) : all;
  const cur = sel.filter((r) => r.month === month);

  // "Maiores gastos" agrupa por MARCA (MERCADOLIVRE / MERCADO LIVRE / MP*MERCADOLIV = uma só); sem marca, pelo nome limpo do estabelecimento.
  const merchants = {};
  for (const r of cur) { const k = groupKeyOf(r); const m = merchants[k] = merchants[k] || { v: 0, name: '', brand: brandOfRow(r), n: 0 }; m.v += signedC(r); m.n++; if (!m.name) m.name = r.merchant || r.base; }
  const topMerchants = Object.entries(merchants).map(([key, m]) => ({ key, name: m.brand ? m.brand.name : m.name, value: M.fromCents(m.v), count: m.n, brand: m.brand })).sort((a, b) => b.value - a.value).slice(0, 10);
  const fut = {}; for (const r of sel) if (r.inst_total > 1 && r.month > nm) fut[r.month] = (fut[r.month] || 0) + M.toCents(r.amount);
  const contracts = {};
  for (const r of sel.filter((r) => r.inst_total > 1)) {
    const k = r.inst_key || `${r.card_id}|${r.base}|${r.inst_total}`;
    const c = contracts[k] = contracts[k] || { key: k, inst_key: k, name: r.merchant || r.base, source: r.source, card_id: r.card_id, total: r.inst_total, amount: r.amount, remaining: 0, remainingValue: 0, current: 0, loan: /LIMITE CONVERTIDO/.test(L.norm(r.base)), brand: L.brandOf(r.descr) };
    if (r.month > month) { c.remaining++; c.remainingValue += M.toCents(r.amount); } else if (r.month === month) { c.current = r.inst_n; c.amount = r.amount; }
  }
  const parcelas = Object.values(contracts).filter((c) => c.current || c.remaining).map((c) => ({ ...c, remainingValue: M.fromCents(c.remainingValue) })).sort((a, b) => b.remainingValue - a.remainingValue);

  const flowTo = [L.addMonthsYM(nm, 12), months[months.length - 1]].sort()[0];
  const byCard = [];
  const LP = Limits.compute(db, Loans.todayISO());
  const groups = new Map(); for (const r of inMonth) { const k = r.card_id ?? null; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  for (const c of [...cards, null]) {
    const rs = groups.get(c ? c.id : null) || [];
    const pool = c ? Limits.poolOfCard(LP, c) : null;
    if (!c && !rs.length) continue;
    if (c && !c.active && !rs.length) continue;
    const cu = c ? Credits.usedFor(credMap, c.id, month) : 0; const sumS = (l) => l.reduce((a, r) => a + signedC(r), 0); const netC = sumS(rs) - M.toCents(cu); const total = M.fromCents(Math.max(0, netC)); // fatura credora = 0 (o crédito segue para a próxima); creditoGerado mostra o excesso
    const dues = rs.map((r) => r.due_date).filter(Boolean).sort();
    const due = dues.length ? dues[dues.length - 1] : (c && c.due_day ? `${month}-${L.pad(Math.min(c.due_day, L.daysIn(+month.slice(0, 4), +month.slice(5, 7))))}` : null);
    const pm = db.prepare('SELECT m.paid_date d, a.key IS NOT NULL auto FROM cash_marks m LEFT JOIN auto_marks a ON a.key=m.key AND a.undone=0 WHERE m.key=? AND m.paid_date IS NOT NULL').get(`fatura:${c ? c.id : 0}:${month}`);
    // Pagamentos da fatura (invoice_payments): mesma função pura do fluxo (invoicepay.state), então tela, resumo e fluxo concordam em centavos. `total` (gasto) não muda.
    const hist = c ? IP.list(db, { cardId: c.id, month }) : []; const live = hist.filter((p) => p.status === 'aplicado');
    const ps = IP.state({ grossCents: Math.max(0, netC), payments: live, legacyPaidDate: pm ? pm.d : null });
    const byPay = !pm && live.length > 0 && ps.status === 'quitada';
    byCard.push({
      paid: pm ? { date: pm.d, auto: !!pm.auto } : (byPay ? { date: ps.lastPaymentDate, auto: false, byPayments: true } : null),
      purchases: M.fromCents(rs.filter((r) => r.kind === 'despesa').reduce((a, r) => a + M.toCents(r.amount), 0)), refunds: M.fromCents(rs.filter((r) => r.kind === 'estorno').reduce((a, r) => a + M.toCents(r.amount), 0)),
      payment: { status: ps.status, applied: M.fromCents(ps.appliedCents), residual: M.fromCents(ps.residualCents), excess: M.fromCents(ps.excessCents), lastDate: ps.lastPaymentDate, legacyPaidDate: ps.legacyPaidDate,
        items: hist.map((p) => ({ id: p.id, date: p.date, amount: p.amount, status: p.status, origin: p.origin, note: p.note, reversedAt: p.reversedAt, sources: p.refs.map((r) => r.source_type) })) },
      id: c ? c.id : null, name: c ? c.name : 'Sem cartão', issuer: c ? c.issuer : '', brand: c ? c.brand : '', last4: c ? c.last4 : '', color: c ? c.color : '#64748b', active: c ? !!c.active : true,
      issuerBrand: c ? L.brandOf(c.issuer || c.name) : null, networkBrand: c && c.brand ? L.brandOf(c.brand) : null,
      total, creditoGerado: netC < 0 ? M.fromCents(-netC) : 0, limit: c && c.limit_value && !c.limit_group_id ? c.limit_value : null, usedPct: pool ? pool.usedPct : null, limitGroupId: c ? c.limit_group_id : null,
      limitPool: Limits.miniPool(pool), note: c ? c.note : '',
      installments: M.sumReais(rs.filter((r) => r.inst_total > 1 && r.kind === 'despesa'), (r) => r.amount),
      dueDate: due, closing_day: c ? c.closing_day : null, due_day: c ? c.due_day : null,
      realInvoice: rs.some((r) => !r.projected && !r.predicted), open: isOpen(rs), invoiceStatus: statusOf(rs), pendingTotal: M.fromCents(sumS(rs.filter((r) => r.pending))), projectedTotal: M.fromCents(sumS(rs.filter((r) => r.projected))), predictedTotal: M.fromCents(sumS(rs.filter((r) => r.predicted))), count: rs.length,
      categories: agg(rs, (r) => r.category), selected: !!cardId && c && c.id === cardId,
      credit: c && credMap.get(c.id) ? credMap.get(c.id) : null, creditUsed: cu,
      forecastTotal: M.sumReais(fcOcc.filter((f) => f.month === month && f.pay === 'cartao' && f.card_id === (c ? c.id : null)), (f) => f.add),
    });
  }
  byCard.sort((a, b) => b.total - a.total);
  // Fatura do mês atual (ou anterior) já paga: anexa `next` = primeira fatura posterior (até +12 meses) com valor e ainda sem baixa, para a tela de Cartões mostrar a que falta pagar. Mês futuro escolhido na mão não avança.
  if (!opts.noNext && !cardId && month <= nm && byCard.some((c) => c.id !== null && c.paid)) {
    const later = new Map(); const at = (m) => { if (!later.has(m)) later.set(m, summary(db, m, null, { noPattern: true, noNext: true }).byCard); return later.get(m); };
    for (const c of byCard) {
      if (c.id === null || !c.paid) continue;
      for (let i = 1; i <= 12 && !c.next; i++) {
        const m = L.addMonthsYM(month, i), n = at(m).find((x) => x.id === c.id);
        if (n && n.total > 0 && !n.paid) c.next = { month: m, total: n.total, dueDate: n.dueDate, invoiceStatus: n.invoiceStatus, open: n.open, installments: n.installments, count: n.count, credit: n.credit };
      }
    }
  }

  const income = incomeFor(db, month);
  const loanItems = (em.byMonth.get(month) || { items: [] }).items;
  const loanList = Loans.listLoans(db, Loans.todayISO());
  const loanCats = [...new Set(loanList.map((l) => l.category))].map((name) => ({ name, color: '#7c3aed' }));
  const gastosSel = M.fromCents(Math.max(0, cur.reduce((a, r) => a + signedC(r), 0) - M.toCents(cardId ? Credits.usedFor(credMap, cardId, month) : 0)));
  const totals = { ...tot, gastos: cardId ? gastosSel : tot.gastos, gastosGlobal: tot.gastos, card: cardId,
    scope: { gastos: cardId ? 'card' : 'global', receitas: 'global', conjunta: 'global', emprestimos: 'global', saldo: 'global' } };
  const dest = [
    { name: 'Cartões (gastos)', value: tot.gastos },
    { name: 'Conta conjunta — contas da família', value: M.fromCents(Math.max(0, M.toCents(tot.conjuntaFixa) - M.toCents(tot.conjuntaFixa ? invest : 0))) },
    { name: 'Investimento (conta conjunta)', value: tot.conjuntaFixa ? invest : 0 },
    { name: 'Conta conjunta — destino de receita extra', value: tot.conjuntaExtra },
    { name: 'Empréstimos (débito em conta)', value: tot.emprestimos },
    { name: 'Sobra / saldo', value: Math.max(0, tot.saldo || 0) },
  ].filter((d) => d.value > 0);
  // Faturas do mês de vencimento escolhido (antes devolvia TODAS as importações com saldo, de qualquer mês, como se fossem as do mês: jun/2026 do Mastercard aparecia em dez/2026).
  const fat = db.prepare('SELECT source,file,balance,balance_date,card_id,month,due_date FROM imports WHERE balance IS NOT NULL AND balance<>0 AND month=?').all(month);
  return {
    month, months, flow, warnings: dataWarnings(db), flowScope: 'global', limits: LP, totals, income, hasIncome: tot.hasIncome, card: cardId,
    flowWindow: { from: months[0], to: flowTo, months: months.filter((m) => m <= flowTo), knownUntil: lastKnown, knownNote: 'Meses depois da última fatura com compras: só compromissos conhecidos (faturas já lançadas, parcelas, assinaturas ativas, conta conjunta e empréstimos); não inclui compras novas.', note: 'flow traz todos os meses (inclusive empréstimos até o último vencimento); o gráfico deve usar só flowWindow' },
    loans: { items: loanList.map(({ payments, ...x }) => x), totals: loanTotals(loanList, tot.emprestimos) },
    monthStatus: { openInvoices: byCard.filter((c) => c.open).map((c) => c.name), emprestimos: tot.emprestimos, month, realInvoice: tot.real, projectedOnly: !tot.real && inMonth.length > 0, projectedTotal: tot.gastosProjetados, predictedTotal: tot.gastosPrevistos, realTotal: M.fromCents(M.toCents(tot.gastos) - M.toCents(tot.gastosProjetados) - M.toCents(tot.gastosPrevistos)), onlyKnown: !!tot.onlyKnown },
    byCategory: withLoans(agg(cur, (r) => r.category), !cardId, loanItems, (i) => i.category), byModality: withLoans(agg(cur, (r) => r.modality), !cardId, loanItems, () => Loans.MODALITY), bySource: agg(cur, (r) => r.source), byCard,
    topMerchants, futureInstallments: Object.entries(fut).sort().map(([m, v]) => ({ month: m, value: M.fromCents(v) })), parcelas, dest,
    faturas: (cardId ? fat.filter((f) => f.card_id === cardId) : fat).map((f) => ({ ...f, credit: f.balance > 0 })), // saldo com sinal: negativo = a pagar, positivo = CRÉDITO
    credits: [...credMap].map(([card_id, c]) => ({ card_id, ...c })),
    previsoes: { month, total: tot.previsao, cartao: tot.previsaoCartao, conta: tot.previsaoConta, items: fcOcc.filter((f) => f.month === month && (!cardId || f.card_id === cardId)), note: 'Previsão soma só o que falta realizar (previsto − já lançado da mesma categoria/cartão); fatura fechada = 0. Os totais em `gastos` são só do conhecido.' },
    balance: cf.hasAnchor ? { hasAnchor: true, anchor: cf.anchor, stale: cf.stale, firstNegative: cf.firstNegative, firstNegativeComPrevisao: cf.comPrevisao.firstNegative, firstNegativePadrao: pp ? pp.firstNegative : null } : { hasAnchor: false, anchor: null },
    padrao: { available: pat.available, reason: pat.reason, method: pat.method, minClosed: pat.minClosed, notes: pat.notes, window: pat.window,
      faixa: pat.available && pat.band ? { label: pat.band.label, method: pat.band.method, scenarios: pat.band.scenarios, seed: pat.band.seed, blockMonths: pat.band.blockMonths, centroForaDaFaixa: flow.filter((x) => x.padraoCentroFora).map((x) => x.month) } : null,
      cards: pat.cards.map((c) => ({ card_id: c.card_id, name: c.name, estimated: c.estimated, reason: c.reason, closedMonths: c.closedMonths, window: c.window ? { from: c.window.from, to: c.window.to } : null,
        avista: c.avista ? { median: c.avista.median, p25: c.avista.p25, p75: c.avista.p75, undetailed: c.avista.undetailed } : null,
        contratado: c.contratado ? { median: c.contratado.median, p25: c.contratado.p25, p75: c.contratado.p75, count: c.contratado.count, medianN: c.contratado.medianN, N: c.contratado.N, nRounded: c.contratado.nRounded } : null })) },
    categories: categoryChoices(db, loanCats), nowMonth: nm, lastKnownMonth: lastKnown,
    settings: { conj_total: conj, conj_invest: invest, conj_inicio: conjInicio, conj_dia: getSet(db, 'conj_dia', '') === '' ? null : Number(getSet(db, 'conj_dia', '')), conj_rule: getSet(db, 'conj_rule', 'fixed_day') },
  };
}

// Categorias para escolha (tabela editável + categorias de empréstimo que ainda não estão na tabela). 'parent' rotula subcategorias.
function categoryChoices(db, loanCats) {
  const ch = Cat.choices(db).map((c) => ({ id: c.id, name: c.name, color: c.color, icon: c.icon, parent: c.parent || null, parent_id: c.parent_id || null }));
  const have = new Set(ch.map((c) => c.name.toLowerCase()));
  return [...ch, ...loanCats.filter((c) => !have.has(c.name.toLowerCase())).map((c) => ({ ...c, id: null, parent: null }))];
}

function listTransactions(db, sp) {
  const w = ['1=1']; const a = [];
  if (MONTH_RE.test(sp.get('month') || '')) { w.push('t.month=?'); a.push(sp.get('month')); }
  if (sp.get('card')) { w.push('t.card_id=?'); a.push(Number(sp.get('card'))); }
  if (sp.get('category')) { w.push('t.category=?'); a.push(sp.get('category')); }
  if (sp.get('source')) { w.push('t.source=?'); a.push(sp.get('source')); }
  // Contrato de parcelas direto no servidor (o popup de Parcelas não depende do teto de 2000 linhas de "todos os meses"): mesma chave do resumo (inst_key, ou cartão|base|total quando não há).
  const ik = sp.get('inst_key');
  if (ik) { w.push("t.inst_total>1 AND (t.inst_key=? OR (t.inst_key IS NULL AND (IFNULL(t.card_id,'null') || '|' || t.base || '|' || t.inst_total)=?))"); a.push(ik, ik); }
  if (sp.get('q')) { w.push("t.descr LIKE ? ESCAPE '\\'"); a.push(`%${sp.get('q').replace(/[\\%_]/g, '\\$&')}%`); }
  if (sp.get('all') !== '1') w.push("t.kind IN ('despesa','estorno') AND t.ignored=0");
  const rows = db.prepare(`SELECT t.id,t.source,t.card_id,c.name AS card,c.color AS card_color,t.date,t.due_date,t.charge_date,t.month,t.descr,t.base,t.merchant,t.amount,t.kind,t.category,t.modality,
    t.inst_n,t.inst_total,t.inst_key,t.uid AS key,t.projected,t.manual,t.pending,t.ignored FROM tx t LEFT JOIN cards c ON c.id=t.card_id WHERE ${w.join(' AND ')} ORDER BY t.charge_date DESC, t.id DESC LIMIT 2000`).all(...a);
  // Assinaturas previstas entram como linhas "assinatura prevista" (o mesmo total do resumo). Não são lançamentos: o id é texto (rec:ID:AAAA-MM).
  const m = MONTH_RE.test(sp.get('month') || '') ? sp.get('month') : null;
  const cc = new Map(db.prepare('SELECT id,color FROM cards').all().map((c) => [c.id, c.color]));
  const recBrand = new Map(db.prepare('SELECT id,brand FROM recurrences').all().map((r) => [r.id, r.brand]));
  const horizon = L.addMonthsYM(nowMonth(), 12); // mesmo horizonte do resumo: assinaturas previstas só até 12 meses à frente
  const pred = (ik || (m && m > horizon) ? [] : Rec.predictedRows(db, m ? { from: m, to: m } : { to: horizon })).filter((r) => (!sp.get('card') || r.card_id === Number(sp.get('card'))) && (!sp.get('category') || r.category === sp.get('category')) && (!sp.get('source') || r.source === sp.get('source'))
    && (!sp.get('q') || L.norm(r.descr).includes(L.norm(sp.get('q'))))).map((r) => {
    const bm = recBrand.get(r.rec_id) ? L.loadManifest().find((e) => e.key === recBrand.get(r.rec_id)) : null;
    return { id: r.id, source: r.source, card_id: r.card_id, card: r.card_id ? r.source : null, card_color: cc.get(r.card_id) || null, date: r.date, due_date: r.due_date, charge_date: r.charge_date, month: r.month, descr: r.descr, base: r.base, merchant: r.merchant,
      merchant_key: groupKeyOf(r), amount: r.amount, kind: 'despesa', category: r.category, modality: r.modality, inst_n: null, inst_total: null, inst_key: null, key: r.uid, projected: 0, predicted: 1, manual: 0, pending: 0, ignored: 0, rec_id: r.rec_id,
      brand: bm ? { key: bm.key, name: bm.name, file: bm.file ?? null, color: bm.color ?? null } : L.brandOf(r.base) };
  });
  return [...pred, ...rows].sort((x, y) => (x.charge_date < y.charge_date ? 1 : x.charge_date > y.charge_date ? -1 : 0)).slice(0, 2000).map((r) => withBrand({ predicted: 0, merchant_key: groupKeyOf(r), ...r }));
}

// Contexto puro para buildInsights.
function insightsContext(db, month) {
  const S = summary(db, month, null, { noPattern: true }); // alertas não usam a estimativa pelo padrão: não a calcula
  const m = S.month, pm = L.addMonthsYM(m, -1);
  const P = summary(db, pm, null, { noPattern: true });
  const tx = db.prepare(`SELECT t.id,t.descr,t.base,t.merchant,t.amount,t.kind,t.category,t.modality,t.date,t.due_date,t.card_id,c.name AS card,t.inst_n,t.inst_total,t.inst_key,t.uid AS key,t.projected
    FROM tx t LEFT JOIN cards c ON c.id=t.card_id WHERE t.month=? AND t.kind IN ('despesa','estorno') AND t.ignored=0 ORDER BY t.date DESC, t.id`).all(m).map((r) => withBrand(r));
  const predRows = Rec.predictedRows(db, { from: m, to: m }).map((r) => withBrand({ ...r, card: r.card_id ? r.source : null }));
  const occ = Rec.occurrences(db, { today: Clock.todayISO(), from: m, to: m });
  const ov = Rec.overview(db, Clock.todayISO());
  return {
    predictedTotal: S.totals.gastosPrevistos, subs: { monthly: ov.totals.monthly, yearly: ov.totals.yearly, count: ov.totals.count, items: ov.items.filter((i) => i.status === 'ativa').map((i) => ({ id: i.id, name: i.name, monthly: i.monthly, yearly: i.yearly, freq: i.freq })) }, recOcc: occ, recItems: ov.items,
    onlyKnown: !!S.totals.onlyKnown, lastKnownMonth: S.lastKnownMonth,
    month: m, nowMonth: S.nowMonth, hasIncome: S.hasIncome, income: S.income.total, recurringIncome: S.income.recurring, conjuntaFixa: S.totals.conjuntaFixa, conjuntaExtra: S.totals.conjuntaExtra, conjunta: S.totals.conjunta, gastos: S.totals.gastos, emprestimos: S.totals.emprestimos, loans: S.loans.items,
    realMonth: S.totals.real, projectedTotal: S.totals.gastosProjetados, tx: [...tx, ...predRows], byCard: S.byCard, prevMonth: P.month === pm ? pm : null,
    prevByCard: P.month === pm ? P.byCard : [], contracts: S.parcelas, limits: S.limits.pools,
    pixRows: db.prepare(`SELECT t.month,t.descr,t.amount,t.kind,t.date,t.projected FROM tx t WHERE t.month>=? AND t.month<=? AND t.kind IN ('despesa','estorno') AND t.ignored=0 AND t.projected=0 AND UPPER(t.descr) LIKE '%SAQUE PIX%'`).all(L.addMonthsYM(m, -11), m), // Task 9 A2: custo do Pix no crédito em 12 meses
  };
}

module.exports = { defConj, summary, cardCredits, listTransactions, insightsContext, incomeFor, nowMonth, getSet, MONTH_RE, monthsBetween, lastKnownMonth };
