'use strict';
// Task 8: previsões de gasto (manuais e calculadas pelo padrão de compras), estornos casados e sugestões.
// Regra de ouro: sugestão NUNCA soma sozinha; previsão soma só o que ainda não foi realizado (max(0, previsto − realizado)) e nada em fatura fechada.
// Mês de uma previsão no cartão = mês de VENCIMENTO da fatura em que cai (o mesmo `tx.month`); na conta, o mês do débito (dia `day`).
const L = require('./lib');
const Cat = require('./categories');
const C = require('./cards');
const Rec = require('./recurrences');
const Clock = require('./clock');

const MONTH_RE = { test: (s) => L.isYM(s) }; // 01–12 e ano plausível
const FREQS = ['mensal', 'unica'], PAYS = ['cartao', 'conta'];
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100);
const dayN = (d) => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5);
const atDay = (ym, d) => `${ym}-${L.pad(Math.min(d, L.daysIn(+ym.slice(0, 4), +ym.slice(5, 7))))}`;
const DEFAULT_CONTA_DAY = 15;

// ---------------------------------------------------------------- CRUD
const SEL = 'SELECT id,name,category_id,amount,freq,month,start,"end" AS end,pay,card_id,account_id,day,origin,active,last_calc,note,sugg_key,suggested,edited FROM forecasts';
const rowOut = (r) => (r ? { ...r, active: !!r.active, edited: !!r.edited } : null);
const getRow = (db, id) => db.prepare(`${SEL} WHERE id=?`).get(id);

function validate(db, b, cur = null) {
  const o = {};
  if (b.name !== undefined || !cur) { o.name = String(b.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60); if (!o.name) return { error: 'Informe o nome da previsão.' }; }
  if (b.amount !== undefined || !cur) { const n = L.parseMoney(b.amount); if (!(n > 0) || n > 1e6) return { error: 'Informe um valor maior que zero.' }; o.amount = r2(n); }
  if (b.freq !== undefined) { if (!FREQS.includes(b.freq)) return { error: "freq deve ser 'mensal' ou 'unica'." }; o.freq = b.freq; }
  if (b.pay !== undefined) { if (!PAYS.includes(b.pay)) return { error: "pay deve ser 'cartao' ou 'conta'." }; o.pay = b.pay; }
  for (const k of ['month', 'start']) if (b[k] !== undefined) { if (b[k] === null || b[k] === '') o[k] = null; else if (!MONTH_RE.test(String(b[k]))) return { error: `Mês inválido em ${k} (AAAA-MM).` }; else o[k] = b[k]; }
  if (b.end !== undefined) { if (b.end === null || b.end === '') o.end = null; else if (!MONTH_RE.test(String(b.end))) return { error: 'Mês final inválido (AAAA-MM).' }; else o.end = b.end; }
  if (b.day !== undefined) { if (b.day === null || b.day === '') o.day = null; else { const n = Number(b.day); if (!Number.isInteger(n) || n < 1 || n > 31) return { error: 'Informe o dia do mês (1 a 31).' }; o.day = n; } }
  if (b.card_id !== undefined) {
    if (b.card_id === null || b.card_id === '') o.card_id = null;
    else if (!/^\d+$/.test(String(b.card_id)) || !C.getCard(db, Number(b.card_id))) return { error: 'Cartão inválido ou não encontrado.' };
    else o.card_id = Number(b.card_id);
  }
  if (b.account_id !== undefined) {
    if (b.account_id === null || b.account_id === '') o.account_id = null;
    else if (!/^\d+$/.test(String(b.account_id)) || !db.prepare('SELECT 1 FROM accounts WHERE id=?').get(Number(b.account_id))) return { error: 'Conta inválida ou não encontrada.' };
    else o.account_id = Number(b.account_id);
  }
  if (b.category_id !== undefined || !cur) {
    if (b.category_id === null || b.category_id === '' || b.category_id === undefined) return { error: 'Informe a categoria.' };
    if (!/^\d+$/.test(String(b.category_id)) || !Cat.get(db, Number(b.category_id))) return { error: 'Categoria não encontrada.' };
    o.category_id = Number(b.category_id);
  }
  if (b.active !== undefined) { const a = L.parseBool(b.active); if (a === undefined) return { error: "active deve ser verdadeiro ou falso." }; o.active = a ? 1 : 0; }
  if (b.note !== undefined) o.note = String(b.note ?? '').trim().slice(0, 200);
  // a forma de pagamento manda: na conta não há cartão; no cartão não há conta (sobra de uma escolha anterior mudaria a fatura/saldo errado)
  if (o.pay === 'conta' && b.card_id === undefined) o.card_id = null;
  if (o.pay === 'cartao' && b.account_id === undefined) o.account_id = null;
  const n = { freq: 'mensal', pay: 'cartao', ...(cur || {}), ...o };
  if (n.pay === 'cartao' && !n.card_id) return { error: 'Informe o cartão (a previsão cai na fatura dele).' };
  if (n.freq === 'unica' && !n.month) return { error: 'Previsão única precisa do mês (AAAA-MM).' };
  if (n.freq === 'mensal' && !n.start) return { error: 'Previsão mensal precisa do mês inicial (AAAA-MM).' };
  if (n.freq === 'mensal' && n.end && n.end < n.start) return { error: 'O mês final não pode ser antes do inicial.' };
  return { value: o };
}
function create(db, b, extra = {}) {
  const v = validate(db, b || {}); if (v.error) return v;
  const c = { freq: 'mensal', month: null, start: null, end: null, pay: 'cartao', card_id: null, account_id: null, day: null, active: 1, note: '', ...v.value, origin: extra.origin || 'manual', sugg_key: extra.sugg_key || null, suggested: extra.suggested ?? null, last_calc: extra.last_calc || null };
  if (c.freq === 'unica') { c.start = null; c.end = null; } else c.month = null;
  const r = db.prepare('INSERT INTO forecasts(name,category_id,amount,freq,month,start,"end",pay,card_id,account_id,day,origin,active,last_calc,note,sugg_key,suggested,edited) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)')
    .run(c.name, c.category_id, c.amount, c.freq, c.month, c.start, c.end, c.pay, c.card_id, c.account_id, c.day, c.origin, c.active, c.last_calc, c.note, c.sugg_key, c.suggested);
  return { forecast: rowOut(getRow(db, Number(r.lastInsertRowid))) };
}
function update(db, id, b) {
  const cur = getRow(db, id); if (!cur) return { error: 'Previsão não encontrada.', status: 404 };
  const v = validate(db, b || {}, cur); if (v.error) return v;
  const n = { ...cur, ...v.value };
  if (n.freq === 'unica') { n.start = null; n.end = null; } else n.month = null;
  const edited = cur.edited || (v.value.amount !== undefined && cents(v.value.amount) !== cents(cur.amount)) ? 1 : 0; // valor editado à mão nunca é sobrescrito pelo recálculo
  db.prepare('UPDATE forecasts SET name=?,category_id=?,amount=?,freq=?,month=?,start=?,"end"=?,pay=?,card_id=?,account_id=?,day=?,active=?,note=?,edited=? WHERE id=?')
    .run(n.name, n.category_id, n.amount, n.freq, n.month, n.start, n.end, n.pay, n.card_id, n.account_id, n.day, n.active ? 1 : 0, n.note, edited, id);
  return { forecast: rowOut(getRow(db, id)) };
}
function remove(db, id) { if (!getRow(db, id)) return { error: 'Previsão não encontrada.', status: 404 }; db.prepare('DELETE FROM forecasts WHERE id=?').run(id); return { ok: true }; }

// ---------------------------------------------------------------- estornos (B)
// Casamento do crédito com a compra estornada: MESMO cartão + MESMA loja (marca; senão as 2 primeiras palavras do estabelecimento) + valor.
// 1) compra de valor igual ao crédito ('valor-exato'); 2) até 3 compras que somam o crédito ('soma'); 3) abate a(s) compra(s) mais recente(s) da loja ('recentes').
// A compra só vale até 400 dias antes do crédito (e até 3 dias depois). Crédito sem compra visível (anterior ao histórico) fica 'sem-compra'.
const stemOf = (r) => {
  const b = L.brandOf(r.descr || r.base || '');
  if (b) return `b:${b.key}`;
  const t = L.norm(r.merchant || r.base || r.descr || '').replace(/"/g, ' ').replace(/^(ESTORNO( DE)?|DEVOLUCAO|QUEST ?-?)\s+/, '').replace(/[0-9*#.\/\-_]+/g, ' ').replace(/\s+BR$/, '').replace(/\s+/g, ' ').trim();
  return `m:${t.split(' ').slice(0, 2).join(' ')}`;
};
// mesma loja: marca igual, nome igual, ou um é o começo do outro (ESTORNO ANUIDADE x ANUIDADE DIFERENCIADA)
const sameStem = (a, b) => a === b || (a.startsWith('m:') && b.startsWith('m:') && (a.startsWith(`${b} `) || b.startsWith(`${a} `)));
function matchRefunds(rows) {
  const buys = rows.filter((r) => r.kind === 'despesa'); const credits = rows.filter((r) => r.kind === 'estorno').sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const left = new Map(buys.map((r) => [r.uid, cents(r.amount)])); const reduction = new Map(); const matches = [];
  const stemB = new Map(buys.map((b) => [b.uid, stemOf(b)])); const dayB = new Map(buys.map((b) => [b.uid, dayN(b.date)])); // calculados UMA vez (antes: de novo a cada crédito x cada compra)
  const take = (b, c) => { left.set(b.uid, left.get(b.uid) - c); reduction.set(b.uid, (reduction.get(b.uid) || 0) + c); };
  for (const e of credits) {
    const ec = cents(e.amount); const st = stemOf(e); const de = dayN(e.date);
    // "Crédito concedido" (fatura PDF do Mercado Pago) não traz a loja: só casa por valor exato ou pela soma de um contrato inteiro; nunca consome compras "recentes".
    const storeless = /^CREDITO CONCEDIDO/.test(L.norm(e.descr));
    const cand = buys.filter((b) => b.card_id === e.card_id && (storeless || sameStem(stemB.get(b.uid), st)) && left.get(b.uid) > 0 && dayB.get(b.uid) <= de + 3 && de - dayB.get(b.uid) <= 400)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const out = { uid: e.uid, card_id: e.card_id, date: e.date, descr: e.descr, amount: r2(e.amount), rule: 'sem-compra', purchases: [], unmatched: r2(e.amount) };
    let rest = ec; const alloc = [];
    const exact = (storeless && cand.find((b) => left.get(b.uid) === ec && !((b.inst_total || 0) > 1))) || cand.find((b) => left.get(b.uid) === ec);
    if (exact) { alloc.push([exact, ec]); rest = 0; out.rule = 'valor-exato'; }
    if (storeless && rest) { // um contrato parcelado inteiro (mesma loja, mesma data de compra) cuja soma é o crédito
      const grp = new Map(); for (const b of cand) if ((b.inst_total || 0) > 1) { const k = `${b.base}|${b.date}|${b.inst_total}`; if (!grp.has(k)) grp.set(k, []); grp.get(k).push(b); }
      for (const g of grp.values()) if (g.reduce((a, b) => a + left.get(b.uid), 0) === ec) { for (const b of g) alloc.push([b, left.get(b.uid)]); rest = 0; out.rule = 'contrato'; break; }
    }
    if (rest && !storeless && cand.length >= 2) {
      const k = Math.min(cand.length, 12); const pool = cand.slice(0, k);
      outer: for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
        const s2 = left.get(pool[i].uid) + left.get(pool[j].uid); if (s2 === ec) { alloc.push([pool[i], left.get(pool[i].uid)], [pool[j], left.get(pool[j].uid)]); rest = 0; break outer; }
        for (let m = j + 1; m < pool.length; m++) if (s2 + left.get(pool[m].uid) === ec) { alloc.push([pool[i], left.get(pool[i].uid)], [pool[j], left.get(pool[j].uid)], [pool[m], left.get(pool[m].uid)]); rest = 0; break outer; }
      }
      if (!rest) out.rule = 'soma';
    }
    if (rest && !storeless) { // recentes: consome as compras mais recentes da loja até acabar o crédito
      for (const b of cand) { if (!rest) break; const c = Math.min(rest, left.get(b.uid)); alloc.push([b, c]); rest -= c; }
      if (alloc.length) out.rule = 'recentes';
    }
    for (const [b, c] of alloc) { take(b, c); out.purchases.push({ uid: b.uid, date: b.date, descr: b.descr, amount: r2(b.amount), abatido: r2(c / 100) }); }
    out.unmatched = r2(rest / 100); matches.push(out);
  }
  return { matches, reduction: new Map([...reduction].map(([k, v]) => [k, v / 100])) };
}

// ---------------------------------------------------------------- base comum: o que conta como "compra à vista não recorrente"
const NOT_PATTERN = /JUROS|\bIOF\b|ANUIDADE|PGTO|PAGAMENTO|LIMITE CONVERTIDO|SEGURO FATURA|MULTA|ENCARGO/;
// Recorrência em QUALQUER situação (ativa, pausada ou cancelada) tira a cobrança do padrão: o histórico dela, inclusive com preço antigo, não é gasto à vista.
// Casa pelo mesmo critério das ocorrências (cartão da recorrência + trecho do texto), nunca pela marca: compra avulsa da mesma marca continua valendo. 'sugerida' ainda não é assinatura.
const recPatterns = (db) => db.prepare("SELECT card_id,match,status FROM recurrences WHERE status IN ('ativa','pausada','cancelada')").all().map((r) => ({ card_id: r.card_id, status: r.status, pats: String(r.match || '').split('|').map((p) => L.norm(p)).filter(Boolean) }));
const recOf = (recs, r) => { const d = ` ${L.norm(r.descr)} `; return recs.find((x) => (!x.card_id || x.card_id === r.card_id) && x.pats.some((p) => d.includes(p))) || null; };
const matchesRec = (recs, r) => !!recOf(recs, r);
const closedSet = (db) => new Set(db.prepare('SELECT card_id,month FROM imports WHERE open=0 AND balance IS NOT NULL AND card_id IS NOT NULL AND month IS NOT NULL').all().map((r) => `${r.card_id}|${r.month}`));
const quantile = (xs, q) => { const a = xs.slice().sort((x, y) => x - y); if (!a.length) return 0; const p = (a.length - 1) * q; const lo = Math.floor(p), hi = Math.ceil(p); return a[lo] + (a[hi] - a[lo]) * (p - lo); };

// Linhas reais por mês de vencimento (despesa à vista, sem parcela, sem assinatura ativa), já com os estornos abatidos da compra estornada.
// O casamento de estornos é caro e várias telas o pedem na mesma requisição: guarda o resultado enquanto as linhas (campos que ele usa) forem exatamente as mesmas.
const mrCache = new WeakMap();
function cachedMatch(db, all) {
  let h = 5381 | 0; for (const r of all) { const s = `${r.uid}|${r.card_id}|${r.date}|${r.amount}|${r.kind}|${r.descr}|${r.merchant}|${r.base}`; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; }
  const key = `${all.length}:${h}`; const c = mrCache.get(db); if (c && c.key === key) return c.v;
  const v = matchRefunds(all); mrCache.set(db, { key, v }); return v;
}
function realBuys(db, { from, to }) {
  const all = db.prepare("SELECT uid,card_id,month,date,descr,merchant,base,amount,kind,category,manual,pending,inst_total,modality FROM tx WHERE ignored=0 AND projected=0 AND kind IN ('despesa','estorno') AND " + L.OK_MONTH_SQL).all();
  const { reduction, matches } = cachedMatch(db, all);
  const recs = recPatterns(db);
  const buys = all.filter((r) => r.kind === 'despesa' && r.month >= from && r.month <= to && !((r.inst_total || 0) > 1) && !matchesRec(recs, r));
  return { buys: buys.map((r) => ({ ...r, eff: r2(r.amount - (reduction.get(r.uid) || 0)) })), matches, reduction, recs };
}

// ---------------------------------------------------------------- ocorrências (um único serviço de agregação)
const occursIn = (f, m) => (f.freq === 'unica' ? f.month === m : m >= f.start && (!f.end || m <= f.end));
function occurrences(db, { today = Clock.todayISO(), from, to } = {}) {
  const fcs = db.prepare(`${SEL} WHERE active=1`).all().map(rowOut).filter((f) => (f.freq === 'unica' ? L.isYM(f.month) : L.isYM(f.start)) && (!f.end || L.isYM(f.end))); if (!fcs.length) return [];
  const nowM = today.slice(0, 7); const pendingPast = require('./carryover').pendingPast(db, nowM);
  const cats = new Map(db.prepare('SELECT id,name FROM categories').all().map((c) => [c.id, c.name]));
  const cards = new Map(db.prepare('SELECT * FROM cards').all().map((c) => [c.id, c]));
  const lo = from || nowM, hi = to || L.addMonthsYM(nowM, 12);
  if (lo > hi) return [];
  const { buys } = realBuys(db, { from: lo, to: hi });
  const closed = closedSet(db);
  const real = new Map();
  for (const r of buys) { const k = `${r.category}|${r.card_id}|${r.month}`; real.set(k, (real.get(k) || 0) + cents(r.eff)); }
  const out = [];
  for (let m = lo; m <= hi; m = L.addMonthsYM(m, 1)) {
    for (const f of fcs) {
      if (!occursIn(f, m)) continue;
      const card = f.card_id ? cards.get(f.card_id) : null; const cat = cats.get(f.category_id) || 'Outros';
      const realized = f.pay === 'cartao' ? (real.get(`${cat}|${f.card_id}|${m}`) || 0) / 100 : 0;
      let add = Math.max(0, r2(f.amount - realized)); let state = 'prevista';
      if (m < nowM && !(f.pay === 'cartao' && pendingPast(f.card_id, m))) { add = 0; state = 'passado'; }
      else if (f.pay === 'cartao' && closed.has(`${f.card_id}|${m}`)) { add = 0; state = 'fatura-fechada'; }
      else if (f.pay === 'cartao' && card && !card.active) { add = 0; state = 'cartao-arquivado'; }
      else if (add === 0) state = 'coberta';
      else if (realized > 0) state = 'parcial';
      const day = f.day || (card && card.due_day) || DEFAULT_CONTA_DAY;
      out.push({ id: `fc:${f.id}:${m}`, forecastId: f.id, name: f.name, category: cat, category_id: f.category_id, month: m, pay: f.pay, card_id: f.pay === 'cartao' ? f.card_id : null, account_id: f.pay === 'conta' ? f.account_id : null,
        date: f.pay === 'conta' ? atDay(m, f.day || DEFAULT_CONTA_DAY) : atDay(m, day), amount: f.amount, realized: r2(realized), add, state, origin: f.origin, assumedDay: f.pay === 'conta' && !f.day });
    }
  }
  return out;
}
// Linhas virtuais (no formato de lançamento) das previsões no CARTÃO que ainda somam; as da conta vêm por `accountItems`.
function rows(db, o) {
  const cards = new Map(db.prepare('SELECT * FROM cards').all().map((c) => [c.id, c]));
  return occurrences(db, o).filter((x) => x.pay === 'cartao' && x.add > 0).map((x) => {
    const card = cards.get(x.card_id); const due = atDay(x.month, (card && card.due_day) || 10);
    return { id: x.id, uid: `fc|${x.forecastId}|${x.month}`, source: card ? card.name : 'Sem cartão', card_id: x.card_id, date: due, due_date: due, charge_date: due, month: x.month, descr: `${x.name} (previsão)`, base: x.name, merchant: x.name,
      amount: x.add, kind: 'despesa', category: x.category, modality: 'Previsão', inst_n: null, inst_total: null, inst_key: null, projected: 0, predicted: 0, forecast: 1, manual: 0, pending: 0, ignored: 0, due_real: 0, forecast_id: x.forecastId };
  });
}
const accountItems = (db, o) => occurrences(db, o).filter((x) => x.pay === 'conta' && x.add > 0);

// ---------------------------------------------------------------- sugestões (E)
// Por categoria e cartão: mediana (zeros contam) dos meses de 2026 em que o cartão tem fatura FECHADA; faixa p25–p75; confiança; tendência dos 3 últimos.
// Janela = os ÚLTIMOS 12 MESES COM FATURA FECHADA de cada cartão (não um ano fixo): vira o ano sozinha e cada cartão usa o seu próprio histórico.
const WINDOW_MONTHS = 12;
// Base comum às sugestões (Task 8 E) e ao cenário "Se mantiver o padrão" (Task 9 A1): janela por cartão, compras à vista elegíveis (líquidas de estornos) e atípicas.
// excludeSaque: A1 deixa de fora o SAQUE/Pix com juros e IOF à parte (modalidade 'PIX / saque no crédito', ex.: "PIX - NOME" do Ourocard); o Pix no crédito (modalidade 'Pix no crédito', ex.: MP*NOME DO TITULAR, ou "Pix no Crédito - Fulano" do Nubank), à vista ou parcelado, é gasto real financiado e ENTRA. As sugestões continuam como na Task 8.
const isPix = (r) => r.modality === 'PIX / saque no crédito' || r.modality === 'Pix no crédito';
// Pix no crédito do titular: modalidade "Pix no crédito" (MP*NOME do Mercado Pago) ou o rótulo "Pix no Crédito - Fulano" do Nubank (que a modalidade padrão classifica como saque; tolera o texto com acento quebrado).
const isPixCredito = (r) => r.modality === 'Pix no crédito' || /^PIX NO CR.{0,3}DITO/.test(L.norm(r.descr));
// Saque/Pix com encargos à parte ("PIX - NOME" e "JUROS/IOF SAQUE PIX" do Ourocard): fica fora do padrão; Pix no crédito do titular não.
const isSaque = (r) => r.modality === 'PIX / saque no crédito' && !isPixCredito(r);
const notPatternRow = (r) => NOT_PATTERN.test(L.norm(r.descr)) || r.category === 'Taxas e juros' || r.category === 'Empréstimo / limite convertido';
function eligibility(db, today, { excludeSaque = false } = {}) {
  const closedRows = db.prepare('SELECT card_id,month FROM imports WHERE open=0 AND balance IS NOT NULL AND card_id IS NOT NULL AND month IS NOT NULL AND ' + L.OK_MONTH_SQL).all();
  const monthsOf = new Map(); for (const r of closedRows) { if (!monthsOf.has(r.card_id)) monthsOf.set(r.card_id, new Set()); monthsOf.get(r.card_id).add(r.month); }
  for (const [cid, set] of monthsOf) monthsOf.set(cid, new Set([...set].sort().slice(-WINDOW_MONTHS)));
  const allM = [...monthsOf.values()].flatMap((s) => [...s]).sort(); const wFrom = allM[0] || today.slice(0, 7), wTo = allM[allM.length - 1] || today.slice(0, 7); const year = wTo.slice(0, 4);
  const { buys, matches, reduction, recs } = realBuys(db, { from: wFrom, to: wTo });
  const elig = buys.filter((r) => !notPatternRow(r) && !(excludeSaque && isSaque(r)) && monthsOf.get(r.card_id) && monthsOf.get(r.card_id).has(r.month) && r.eff > 0);
  // compras atípicas únicas: valor acima da cerca externa de Tukey (Q3 + 3·IQR) do par categoria+cartão, com 8+ compras e pelo menos R$ 200
  const groups = new Map(); for (const r of elig) { const k = `${r.category}|${r.card_id}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const atypical = new Set(); const atypicalList = [];
  for (const [, rs] of groups) {
    if (rs.length < 8) continue; const a = rs.map((r) => r.eff); const q1 = quantile(a, 0.25), q3 = quantile(a, 0.75); const fence = q3 + 3 * (q3 - q1);
    for (const r of rs) if (r.eff > fence && r.eff >= 200) { atypical.add(r.uid); atypicalList.push({ uid: r.uid, date: r.date, descr: r.descr, amount: r.eff, card_id: r.card_id, category: r.category }); }
  }
  return { monthsOf, wFrom, wTo, year, buys, matches, reduction, recs, elig, groups, atypical, atypicalList };
}
function suggestions(db, today = Clock.todayISO()) {
  const { monthsOf, wFrom, wTo, year, matches, recs, groups, atypical, atypicalList } = eligibility(db, today);
  const cards = new Map(db.prepare('SELECT id,name FROM cards').all().map((c) => [c.id, c.name]));
  const cats = new Map(db.prepare('SELECT id,name FROM categories').all().map((c) => [c.name, c.id]));
  const excluded = { assinaturaAtiva: 0, parcelado: 0, taxasEAnuidade: 0, atipicas: atypicalList, estornosAbatidos: matches.filter((m) => m.purchases.length).length };
  const all = db.prepare("SELECT uid,descr,category,inst_total,card_id,month,amount FROM tx WHERE ignored=0 AND projected=0 AND kind='despesa' AND month>=? AND month<=? AND " + L.OK_MONTH_SQL).all(wFrom, wTo);
  for (const r of all) { if ((r.inst_total || 0) > 1) excluded.parcelado++; else if (matchesRec(recs, r)) excluded.assinaturaAtiva++; else if (NOT_PATTERN.test(L.norm(r.descr)) || r.category === 'Taxas e juros' || r.category === 'Empréstimo / limite convertido') excluded.taxasEAnuidade++; }
  const existing = db.prepare("SELECT id,sugg_key,amount,active,origin,category_id,card_id FROM forecasts WHERE sugg_key IS NOT NULL").all();
  const items = [];
  for (const [k, rs] of groups) {
    const [category, cid] = k.split('|'); const cardId = Number(cid); const months = [...monthsOf.get(cardId)].sort();
    const by = new Map(months.map((m) => [m, 0])); for (const r of rs) if (!atypical.has(r.uid)) by.set(r.month, by.get(r.month) + cents(r.eff));
    const vals = months.map((m) => by.get(m) / 100); const nz = vals.filter((v) => v > 0).length;
    const med = quantile(vals, 0.5); if (!(med > 0) || months.length < 3 || nz < 2) continue;
    const p25 = quantile(vals, 0.25), p75 = quantile(vals, 0.75); const spread = (p75 - p25) / med;
    const confidence = months.length >= 8 && spread <= 0.5 ? 'alta' : months.length >= 5 && spread <= 1 ? 'média' : 'baixa';
    const last3 = vals.slice(-3); const avg3 = last3.reduce((a, b) => a + b, 0) / last3.length; const ratio = avg3 / med;
    const catId = cats.get(category) ?? null; const legacyKey = `${cardId}|${category}`; const key = catId != null ? `${cardId}|#${catId}` : legacyKey; // chave por category_id: renomear a categoria não solta a previsão
    const ex = existing.find((e) => e.sugg_key === key || e.sugg_key === legacyKey || (e.origin === 'padrao' && catId != null && e.category_id === catId && e.card_id === cardId));
    items.push({ key, legacyKey, category, category_id: catId, card_id: cardId, card: cards.get(cardId) || null, median: r2(med), p25: r2(p25), p75: r2(p75), months: months.length, monthsWithSpend: nz, confidence,
      trend: ratio > 1.15 ? 'subindo' : ratio < 0.85 ? 'caindo' : 'estável', last3: last3.map(r2), history: months.map((m, i) => ({ month: m, value: r2(vals[i]) })), forecastId: ex ? ex.id : null, active: !!(ex && ex.active), suggestedAmount: r2(med) });
  }
  items.sort((a, b) => (a.category === 'Outros') - (b.category === 'Outros') || b.median - a.median); // "Outros" sempre por último
  const refunds = matches.filter((m) => m.date.slice(0, 7) >= L.addMonthsYM(wFrom, -12)).map((m) => ({ date: m.date, descr: m.descr, card_id: m.card_id, amount: m.amount, rule: m.rule, unmatched: m.unmatched, purchases: m.purchases.map((p) => ({ date: p.date, descr: p.descr, amount: p.amount, abatido: p.abatido })) }));
  return { year, window: { from: wFrom, to: wTo, months: WINDOW_MONTHS, rule: 'últimos 12 meses com fatura fechada de cada cartão' }, generatedAt: today, items, excluded, refunds, note: 'Mediana dos meses com fatura fechada (meses sem gasto contam como zero). Compras parceladas, assinaturas (ativas, pausadas ou canceladas), anuidade, juros/IOF, empréstimo, pagamentos e compras atípicas únicas ficam de fora; estornos abatem a compra estornada. Sugestão não soma nada até ser ativada.' };
}
// aceita tambem a chave antiga (por nome)
function acceptSuggestion(db, b, today = Clock.todayISO()) {
  if (b.start !== undefined && b.start !== null && b.start !== '' && !MONTH_RE.test(String(b.start))) return { error: 'Mês inicial inválido (AAAA-MM, mês 01 a 12).', status: 400 };
  const s = suggestions(db, today).items.find((x) => x.key === String(b.key || '') || x.legacyKey === String(b.key || '')); if (!s) return { error: 'Sugestão não encontrada.', status: 404 };
  if (s.forecastId) return { error: 'Essa sugestão já foi ativada.', status: 409 };
  const amount = b.amount === undefined || b.amount === null || b.amount === '' ? s.median : b.amount;
  const start = b.start ? b.start : today.slice(0, 7);
  const r = create(db, { name: `${s.category} (${s.card})`, category_id: s.category_id, amount, freq: 'mensal', start, end: b.end ?? null, pay: 'cartao', card_id: s.card_id, active: true }, { origin: 'padrao', sugg_key: s.key, suggested: s.median, last_calc: today });
  if (r.error) return r;
  if (cents(amount) !== cents(s.median)) db.prepare('UPDATE forecasts SET edited=1 WHERE id=?').run(r.forecast.id);
  return { forecast: rowOut(getRow(db, r.forecast.id)) };
}
// Recalcula as previsões de origem 'padrao': o valor só muda se o usuário nunca o editou; `suggested` e `last_calc` sempre atualizam.
function recalc(db, today = Clock.todayISO()) {
  const items = suggestions(db, today).items; const sug = new Map(); for (const s of items) { sug.set(s.key, s); if (!sug.has(s.legacyKey)) sug.set(s.legacyKey, s); } let updated = 0, kept = 0;
  for (const f of db.prepare("SELECT id,amount,edited,sugg_key,category_id,card_id FROM forecasts WHERE origin='padrao' AND sugg_key IS NOT NULL").all()) {
    const s = sug.get(f.sugg_key) || items.find((x) => x.category_id != null && x.category_id === f.category_id && x.card_id === f.card_id); if (!s) continue;
    if (f.sugg_key !== s.key) db.prepare('UPDATE forecasts SET sugg_key=? WHERE id=?').run(s.key, f.id); // migra a chave antiga (por nome) para a nova (por id)
    if (f.edited) { db.prepare('UPDATE forecasts SET suggested=?, last_calc=? WHERE id=?').run(s.median, today, f.id); kept++; }
    else { db.prepare('UPDATE forecasts SET amount=?, suggested=?, last_calc=? WHERE id=?').run(s.median, s.median, today, f.id); updated++; }
  }
  return { ok: true, updated, kept };
}

function list(db, today = Clock.todayISO()) {
  const cats = new Map(db.prepare('SELECT id,name FROM categories').all().map((c) => [c.id, c.name]));
  const cards = new Map(db.prepare('SELECT id,name FROM cards').all().map((c) => [c.id, c.name]));
  const accs = new Map(db.prepare('SELECT id,name FROM accounts').all().map((c) => [c.id, c.name]));
  const occ = occurrences(db, { today, from: today.slice(0, 7), to: L.addMonthsYM(today.slice(0, 7), 12) });
  const items = db.prepare(`${SEL} ORDER BY id`).all().map(rowOut).map((f) => ({ ...f, category: cats.get(f.category_id) || null, card: f.card_id ? cards.get(f.card_id) || null : null, account: f.account_id ? accs.get(f.account_id) || null : null,
    next: occ.find((o) => o.forecastId === f.id && o.state !== 'passado') || null }));
  items.sort((a, b) => (a.category === 'Outros') - (b.category === 'Outros')); // "Outros" sempre por último (ordenação estável: o resto segue por id)
  return { items, totals: { active: items.filter((i) => i.active).length, monthly: r2(items.filter((i) => i.active && i.freq === 'mensal').reduce((a, i) => a + i.amount, 0)) } };
}

module.exports = { FREQS, PAYS, create, update, remove, getRow, list, validate, matchRefunds, occurrences, rows, accountItems, suggestions, acceptSuggestion, recalc, stemOf,
  eligibility, realBuys, closedSet, quantile, matchesRec, recOf, notPatternRow, isPix, isPixCredito, isSaque, WINDOW_MONTHS };
