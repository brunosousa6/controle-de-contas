'use strict';
// Recorrências (assinaturas e contas fixas). Ocorrência prevista por fatura: previsto -> em processamento -> na fatura aberta -> consolidado.
// Os vínculos com lançamentos são CALCULADOS a cada leitura (nunca gravados por id: fatura fechada troca as linhas da aberta). Só ficam gravados
// os ajustes manuais (rec_links: vincular/desfazer por uid). Só recorrências ATIVAS entram nos totais; a detecção só SUGERE.
const L = require('./lib');
const C = require('./cards');
const Cat = require('./categories');
const Clock = require('./clock');

const WINDOW_DAYS = 7;
const STATUS = ['sugerida', 'ativa', 'pausada', 'cancelada'];
const MODES = ['fixo', 'variavel'], FREQS = ['mensal', 'anual'];
const MONTH_RE = { test: (s) => L.isYM(s) }; // 01–12 e ano plausível
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100);
const dayDiff = (a, b) => Math.abs(Math.round((Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10)) - Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10))) / 864e5));
const atDay = (ym, d) => `${ym}-${L.pad(Math.min(d, L.daysIn(+ym.slice(0, 4), +ym.slice(5, 7))))}`;
const monthsDiff = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
const LABELS = { previsto: 'prevista', 'em-processamento': 'em processamento', 'na-fatura-aberta': 'na fatura aberta', consolidado: 'consolidada', 'nao-cobrada': 'não cobrada: cancelou?', 'preco-mudou': 'preço mudou', conferir: 'conferir', 'sem-dados': 'sem fatura', parcelada: 'é parcelada: já conta em Parcelas' };
// Marcas que costumam ser assinatura (vale a sugestão com 1 mês). Recarga (Veloe), delivery, transporte etc. nunca.
const TYPICAL = /NETFLIX|SPOTIFY|DISNEY|HBO|MAX\.COM|YOUTUBE ?PREMIUM|GLOBOPLAY|PRIME ?VIDEO|AMAZON ?PRIME|DEEZER|APPLE\.COM\/BILL|ICLOUD|MICROSOFT ?365|CHATGPT|OPENAI|ANTHROPIC|CLAUDE|ADOBE|DROPBOX|NOTION|CANVA|GITHUB|WELLHUB|GYMPASS|TOTALPASS|PARAMOUNT|CRUNCHYROLL|LINKEDIN|ORGANIZZE|STRAVA|DUOLINGO/;
const NEVER = /VELOE|RECARGA|\bPIX\b|SAQUE|JUROS|\bIOF\b|PGTO|PAGAMENTO|\bUBER\b|\bIFD\b|IFOOD|99 ?FOOD|RAPPI|POSTO|SUPERMERCADO|FARMAC|DROG|PADARIA|PANIFICADORA|RESTAURANTE|LIMITE CONVERTIDO/;

const patterns = (rec) => String(rec.match || '').split('|').map((p) => L.norm(p)).filter(Boolean);
const rowOut = (r) => (r ? { id: r.id, name: r.name, brand: r.brand, match: r.match, card_id: r.card_id, amount: r.amount, amount_mode: r.amount_mode, freq: r.freq, day: r.day, start: r.start, end: r.end, status: r.status, category_id: r.category_id, note: r.note } : null);
const SEL = 'SELECT id,name,brand,match,card_id,amount,amount_mode,freq,day,start,"end" AS end,status,category_id,note FROM recurrences';
const getRow = (db, id) => db.prepare(`${SEL} WHERE id=?`).get(id);
const tolOf = (rec) => (rec.amount_mode === 'variavel' ? rec.amount * 0.35 : Math.max(rec.amount * 0.02, 1));
const equivalent = (a, b) => a.card_id === b.card_id && a.amount === b.amount && a.day === b.day && a.freq === b.freq && patterns(a).join('|') === patterns(b).join('|');

// ---------------------------------------------------------------- validação e CRUD
function validate(db, b, cur = null) {
  const o = {};
  if (b.name !== undefined || !cur) { o.name = String(b.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60); if (!o.name) return { error: 'Informe o nome da assinatura.' }; }
  if (b.amount !== undefined || !cur) { const n = L.parseMoney(b.amount); if (!(n > 0) || n > 1e6) return { error: 'Informe um valor maior que zero.' }; o.amount = r2(n); }
  if (b.amount_mode !== undefined) { if (!MODES.includes(b.amount_mode)) return { error: "amount_mode deve ser 'fixo' ou 'variavel'." }; o.amount_mode = b.amount_mode; }
  if (b.freq !== undefined) { if (!FREQS.includes(b.freq)) return { error: "freq deve ser 'mensal' ou 'anual'." }; o.freq = b.freq; }
  if (b.day !== undefined || !cur) { const n = Number(b.day); if (!Number.isInteger(n) || n < 1 || n > 31) return { error: 'Informe o dia do mês (1 a 31).' }; o.day = n; }
  if (b.start !== undefined || !cur) { if (!MONTH_RE.test(String(b.start || ''))) return { error: 'Informe o mês inicial (AAAA-MM): a primeira fatura em que ela aparece.' }; o.start = b.start; }
  if (b.end !== undefined) { if (b.end === null || b.end === '') o.end = null; else if (!MONTH_RE.test(String(b.end))) return { error: 'Mês final inválido (AAAA-MM).' }; else o.end = b.end; }
  if (b.status !== undefined) { if (!STATUS.includes(b.status)) return { error: "status deve ser 'sugerida', 'ativa', 'pausada' ou 'cancelada'." }; o.status = b.status; }
  if (b.brand !== undefined) o.brand = String(b.brand ?? '').trim().slice(0, 40);
  if (b.match !== undefined) o.match = String(b.match ?? '').split('|').map((p) => p.trim()).filter(Boolean).join('|').slice(0, 120);
  if (b.note !== undefined) o.note = String(b.note ?? '').trim().slice(0, 200);
  if (b.card_id !== undefined) {
    if (b.card_id === null || b.card_id === '') o.card_id = null;
    else if (!/^\d+$/.test(String(b.card_id)) || !C.getCard(db, Number(b.card_id))) return { error: 'Cartão inválido ou não encontrado.' };
    else o.card_id = Number(b.card_id);
  }
  if (b.category_id !== undefined) {
    if (b.category_id === null || b.category_id === '') o.category_id = null;
    else if (!/^\d+$/.test(String(b.category_id)) || !Cat.get(db, Number(b.category_id))) return { error: 'Categoria não encontrada.' };
    else o.category_id = Number(b.category_id);
  }
  const start = o.start ?? (cur && cur.start), end = o.end !== undefined ? o.end : cur && cur.end;
  if (end && start && end < start) return { error: 'O mês final não pode ser antes do inicial.' };
  return { value: o };
}
function createRecurrence(db, b) {
  const v = validate(db, b || {}); if (v.error) return v;
  const c = { brand: '', match: '', card_id: null, amount_mode: 'fixo', freq: 'mensal', end: null, status: 'ativa', category_id: null, note: '', ...v.value };
  if (!c.match) c.match = L.norm(c.name);
  if (c.category_id === null && b.category_id === undefined) { const a = Cat.byName(db, 'Assinaturas'); c.category_id = a ? a.id : null; }
  const r = db.prepare('INSERT INTO recurrences(name,brand,match,card_id,amount,amount_mode,freq,day,start,"end",status,category_id,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(c.name, c.brand, c.match, c.card_id, c.amount, c.amount_mode, c.freq, c.day, c.start, c.end, c.status, c.category_id, c.note);
  return { recurrence: rowOut(getRow(db, Number(r.lastInsertRowid))) };
}
function updateRecurrence(db, id, b) {
  const cur = getRow(db, id); if (!cur) return { error: 'Recorrência não encontrada.', status: 404 };
  const v = validate(db, b || {}, cur); if (v.error) return v;
  const n = { ...cur, ...v.value }; if (!n.match) n.match = L.norm(n.name);
  db.prepare('UPDATE recurrences SET name=?,brand=?,match=?,card_id=?,amount=?,amount_mode=?,freq=?,day=?,start=?,"end"=?,status=?,category_id=?,note=? WHERE id=?')
    .run(n.name, n.brand, n.match, n.card_id, n.amount, n.amount_mode, n.freq, n.day, n.start, n.end, n.status, n.category_id, n.note, id);
  return { recurrence: rowOut(getRow(db, id)) };
}
function removeRecurrence(db, id) {
  if (!getRow(db, id)) return { error: 'Recorrência não encontrada.', status: 404 };
  db.prepare('DELETE FROM rec_links WHERE rec_id=?').run(id); db.prepare('DELETE FROM recurrences WHERE id=?').run(id);
  return { ok: true };
}
const list = (db) => db.prepare(`${SEL} ORDER BY id`).all().map(rowOut);
function link(db, recId, uid, action) {
  if (!getRow(db, recId)) return { error: 'Recorrência não encontrada.', status: 404 };
  if (!db.prepare('SELECT 1 FROM tx WHERE uid=?').get(uid)) return { error: 'Lançamento não encontrado.', status: 404 };
  db.prepare('INSERT INTO rec_links(rec_id,uid,action) VALUES(?,?,?) ON CONFLICT(rec_id,uid) DO UPDATE SET action=excluded.action').run(recId, uid, action);
  return { ok: true };
}
const linkTx = (db, recId, uid) => link(db, recId, uid, 'link');
const unlink = (db, recId, uid) => link(db, recId, uid, 'unlink');
function clearLink(db, recId, uid) { db.prepare('DELETE FROM rec_links WHERE rec_id=? AND uid=?').run(recId, uid); return { ok: true }; }

// ---------------------------------------------------------------- ocorrências (um único serviço de agregação)
const occursIn = (rec, m) => m >= rec.start && (!rec.end || m <= rec.end) && (rec.freq === 'anual' ? monthsDiff(rec.start, m) % 12 === 0 : true);
// datas esperadas da compra para a fatura do mês m: o dia da recorrência nos 3 meses que podem cair nela
function expectedDates(rec, card, m) {
  const E = [0, -1, -2].map((k) => atDay(L.addMonthsYM(m, k), rec.day));
  let pick = null;
  if (card) { for (const e of E) { const inv = C.invoiceDue(card, e); if (inv && inv.due.slice(0, 7) === m) { pick = e; break; } } }
  return { E, date: pick || E[1] };
}
function occurrences(db, { today = Clock.todayISO(), from = null, to = null, status = 'ativa' } = {}) {
  const recs = db.prepare(`${SEL} WHERE status=?`).all(status).map(rowOut).filter((r) => L.isYM(r.start) && (!r.end || L.isYM(r.end))); // início/fim inválido já gravado: sem ocorrências (aviso no resumo)
  if (!recs.length) return [];
  const nowM = today.slice(0, 7); const pendingPast = require('./carryover').pendingPast(db, nowM); // virada de mês: compromisso pós-âncora sem fatura continua previsto
  const lo = from || recs.reduce((a, r) => (r.start < a ? r.start : a), recs[0].start);
  const hi = to || L.addMonthsYM(nowM, 12);
  if (lo > hi) return [];
  const cards = new Map(db.prepare('SELECT * FROM cards').all().map((c) => [c.id, c]));
  const txs = db.prepare(`SELECT id,uid,card_id,month,date,due_date,descr,merchant,amount,pending,manual,due_real FROM tx WHERE kind='despesa' AND ignored=0 AND projected=0 AND (inst_total IS NULL OR inst_total<=1) AND month>=? AND month<=? AND ${L.OK_MONTH_SQL}`).all(lo, hi);
  // cobrança PARCELADA (real ou projetada) que casa com a recorrência: já conta em Parcelas, nunca vira assinatura prevista também
  const instTx = db.prepare("SELECT card_id,month,descr FROM tx WHERE kind='despesa' AND ignored=0 AND inst_total>1 AND month>=? AND month<=? AND " + L.OK_MONTH_SQL).all(lo, hi);
  const closed = new Set(db.prepare('SELECT DISTINCT card_id,month FROM tx WHERE projected=0 AND manual=0 AND due_real=1 AND month>=? AND month<=? AND ' + L.OK_MONTH_SQL).all(lo, hi).map((r) => `${r.card_id}|${r.month}`));
  const ov = new Map(); for (const r of db.prepare('SELECT * FROM rec_links').all()) { const o = ov.get(r.rec_id) || { link: new Set(), unlink: new Set() }; o[r.action].add(r.uid); ov.set(r.rec_id, o); }
  const byMonth = new Map(); for (const t of txs) { if (!byMonth.has(t.month)) byMonth.set(t.month, []); byMonth.get(t.month).push(t); }
  const out = [];
  for (let m = lo; m <= hi; m = L.addMonthsYM(m, 1)) {
    const R = recs.filter((r) => occursIn(r, m)); if (!R.length) continue;
    const T = byMonth.get(m) || [];
    const pairs = []; const ctx = new Map();
    for (const r of R) {
      const card = r.card_id ? cards.get(r.card_id) : null; const ex = expectedDates(r, card, m); const pats = patterns(r); const o = ov.get(r.id) || { link: new Set(), unlink: new Set() };
      ctx.set(r.id, { card, ex });
      for (const t of T) {
        if (o.unlink.has(t.uid)) continue;
        if (r.card_id && t.card_id !== r.card_id) continue;
        const forced = o.link.has(t.uid);
        const d = ` ${L.norm(t.descr)} `;
        if (!forced && !(pats.length && pats.some((p) => d.includes(p)))) continue;
        const dd = Math.min(...ex.E.map((e) => dayDiff(e, t.date)));
        if (!forced && dd > WINDOW_DAYS) continue;
        const ad = Math.abs(t.amount - r.amount);
        pairs.push({ r, t, d: forced ? -1 : dd, ad, kind: forced || ad <= tolOf(r) + 1e-9 ? 'match' : 'near' });
      }
    }
    // ambiguidade: a mesma cobrança serve igualmente bem a recorrências NÃO equivalentes
    const ambig = new Map(); const ambigRecs = new Set();
    for (const t of T) {
      const ps = pairs.filter((p) => p.t === t && p.kind === 'match' && p.d >= 0); if (ps.length < 2) continue;
      ps.sort((a, b) => a.d - b.d || a.ad - b.ad);
      const best = ps.filter((p) => p.d === ps[0].d && Math.abs(p.ad - ps[0].ad) < 0.005);
      if (best.length >= 2 && !best.every((p) => equivalent(p.r, best[0].r))) { ambig.set(t.uid, true); for (const p of best) ambigRecs.add(p.r.id); }
    }
    pairs.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'match' ? -1 : 1) || a.d - b.d || a.ad - b.ad || a.r.id - b.r.id);
    const usedR = new Map(), usedT = new Set();
    for (const p of pairs) { if (usedR.has(p.r.id) || usedT.has(p.t.uid) || ambig.has(p.t.uid)) continue; usedR.set(p.r.id, p); usedT.add(p.t.uid); }
    for (const r of R) {
      const { card, ex } = ctx.get(r.id); const p = usedR.get(r.id);
      const base = { recId: r.id, name: r.name, brand: r.brand, card_id: r.card_id, month: m, due_date: card && card.due_day ? atDay(m, card.due_day) : null, expected: ex.date };
      let state, amount = r.amount, date = ex.date, uid = null, txId = null, newAmount = null;
      if (p) {
        uid = p.t.uid; txId = p.t.id; date = p.t.date; amount = p.t.amount; base.due_date = p.t.due_date || base.due_date;
        if (p.kind === 'near') { state = 'preco-mudou'; newAmount = p.t.amount; amount = p.t.amount; }
        else state = p.t.pending ? 'em-processamento' : (p.t.due_real === 0 && !p.t.manual ? 'na-fatura-aberta' : p.t.manual ? 'na-fatura-aberta' : 'consolidado');
      } else if (ambigRecs.has(r.id)) state = 'conferir';
      else if (instTx.some((t) => t.month === m && (!r.card_id || t.card_id === r.card_id) && patterns(r).some((pt) => ` ${L.norm(t.descr)} `.includes(pt)))) state = 'parcelada';
      else if (closed.has(`${r.card_id}|${m}`)) state = 'nao-cobrada';
      else if (m < nowM && !pendingPast(r.card_id, m)) state = 'sem-dados';
      else state = 'previsto';
      out.push({ ...base, state, label: LABELS[state], amount, date, uid, txId, newAmount, recAmount: r.amount, cardActive: card ? !!card.active : true, summable: state === 'previsto' && (card ? !!card.active : true) });
    }
  }
  return out;
}

// Linhas "virtuais" no formato de lançamento: entram nos mesmos agregados (resumo, fluxo, teto, saldo, popups, alertas) como "assinatura prevista".
function predictedRows(db, { today = Clock.todayISO(), from, to } = {}) {
  const occ = occurrences(db, { today, from, to }).filter((o) => o.summable); if (!occ.length) return [];
  const cards = new Map(db.prepare('SELECT * FROM cards').all().map((c) => [c.id, c]));
  const recs = new Map(list(db).map((r) => [r.id, r])); const cats = new Map(db.prepare('SELECT id,name FROM categories').all().map((c) => [c.id, c.name]));
  return occ.map((o) => {
    const r = recs.get(o.recId); const card = o.card_id ? cards.get(o.card_id) : null; const due = o.due_date || `${o.month}-10`;
    const descr = `${r.name} (assinatura prevista)`;
    return { id: `rec:${o.recId}:${o.month}`, uid: `rec|${o.recId}|${o.month}`, source: card ? card.name : 'Sem cartão', card_id: o.card_id, date: o.date, due_date: due, charge_date: due, month: o.month,
      descr, base: r.name, merchant: r.name, amount: o.amount, kind: 'despesa', category: (r.category_id && cats.get(r.category_id)) || 'Assinaturas', modality: 'Assinatura prevista',
      inst_n: null, inst_total: null, inst_key: null, projected: 0, predicted: 1, manual: 0, pending: 0, ignored: 0, due_real: 0, rec_id: o.recId, brandName: r.brand || r.name };
  });
}

// Categoria das cobranças casadas com uma recorrência ativa (só onde o usuário não escolheu a categoria à mão).
function applyCategories(db, today = Clock.todayISO()) {
  if (!db.prepare("SELECT 1 x FROM recurrences WHERE status='ativa' AND category_id IS NOT NULL LIMIT 1").get()) return 0;
  const cats = new Map(db.prepare('SELECT id,name FROM categories').all().map((c) => [c.id, c.name])); const recs = new Map(list(db).map((r) => [r.id, r]));
  const upd = db.prepare('UPDATE tx SET category=? WHERE uid=? AND cat_manual=0 AND category<>?'); let n = 0;
  for (const o of occurrences(db, { today, to: L.addMonthsYM(today.slice(0, 7), 2) })) {
    if (!o.uid) continue;
    const name = cats.get(recs.get(o.recId).category_id); if (name) n += Number(upd.run(name, o.uid, name).changes);
  }
  return n;
}

// ---------------------------------------------------------------- visão da tela Assinaturas
const monthlyEq = (r) => (r.freq === 'anual' ? r.amount / 12 : r.amount);
const yearlyEq = (r) => (r.freq === 'anual' ? r.amount : r.amount * 12);
function overview(db, today = Clock.todayISO()) {
  const nowM = today.slice(0, 7); const recs = list(db);
  const cards = new Map(db.prepare('SELECT id,name,active FROM cards').all().map((c) => [c.id, c]));
  const occ = occurrences(db, { today, from: recs.length ? recs.reduce((a, r) => (r.start < a ? r.start : a), recs[0].start) : nowM, to: L.addMonthsYM(nowM, 12) });
  const by = new Map(); for (const o of occ) { if (!by.has(o.recId)) by.set(o.recId, []); by.get(o.recId).push(o); }
  const items = recs.map((r) => {
    const os = by.get(r.id) || []; const hist = os.filter((o) => o.uid).map((o) => ({ month: o.month, amount: o.amount, date: o.date, state: o.state }));
    const cur = os.find((o) => o.month === nowM) || null; const next = os.find((o) => o.month >= nowM && o.state !== 'consolidado') || os.find((o) => o.month > nowM) || null;
    const change = os.filter((o) => o.state === 'preco-mudou').pop() || null;
    return { ...r, card: r.card_id && cards.get(r.card_id) ? cards.get(r.card_id).name : null, cardActive: r.card_id && cards.get(r.card_id) ? !!cards.get(r.card_id).active : true,
      monthly: r2(monthlyEq(r)), yearly: r2(yearlyEq(r)), current: cur, next: next ? { month: next.month, date: next.date, state: next.state, label: next.label, amount: next.amount } : null,
      history: hist, priceChange: change ? { month: change.month, from: r.amount, to: change.newAmount } : null,
      states: os.slice(0, 14).map((o) => ({ month: o.month, state: o.state, label: o.label, amount: o.amount })) };
  });
  const act = items.filter((i) => i.status === 'ativa');
  const monthlyC = act.reduce((a, i) => a + cents(monthlyEq(i)), 0), yearlyC = act.reduce((a, i) => a + cents(yearlyEq(i)), 0);
  return { items, totals: { monthly: monthlyC / 100, yearly: yearlyC / 100, count: act.length, paused: items.filter((i) => i.status === 'pausada').length, toCheck: occ.filter((o) => o.state === 'conferir' || o.state === 'nao-cobrada' || o.state === 'preco-mudou').length },
    suggestions: suggest(db, today, recs), nowMonth: nowM };
}

// ---------------------------------------------------------------- detecção: só sugere
const stemOf = (descr) => L.norm(descr).replace(/[0-9*#.\/\-_]+/g, ' ').replace(/\s+BR$/, '').replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' ');
// Trecho para casar a cobrança: prefixo comum (até 2 palavras) do texto NORMALIZADO das cobranças do grupo, com a pontuação original ('PG *DOM'), para a recorrência casar com a própria cobrança. O radical (stem) tira * # . e não serve de padrão.
function matchOf(g) {
  const ws = g.tx.map((t) => L.norm(t.descr).split(/\s+/).filter(Boolean)); const out = [];
  for (let i = 0; i < 2; i++) { const w = ws[0][i]; if (!w || !ws.every((x) => x[i] === w)) break; out.push(w); }
  return out.length ? out.join(' ') : g.stem.split(' ').slice(0, 2).join(' ');
}
function suggest(db, today = Clock.todayISO(), recs = null) {
  recs = recs || list(db);
  const dismissed = new Set(JSON.parse((db.prepare("SELECT value FROM settings WHERE key='rec_dismissed'").get() || { value: '[]' }).value || '[]'));
  const cards = new Map(db.prepare('SELECT id,name,active FROM cards').all().map((c) => [c.id, c]));
  const rows = db.prepare("SELECT card_id,month,date,descr,amount FROM tx WHERE kind='despesa' AND ignored=0 AND projected=0 AND manual=0 AND (inst_total IS NULL OR inst_total<=1) AND " + L.OK_MONTH_SQL).all();
  const closedInvoice = new Set(db.prepare('SELECT DISTINCT card_id,month FROM tx WHERE projected=0 AND manual=0 AND due_real=1 AND card_id IS NOT NULL AND ' + L.OK_MONTH_SQL).all().map((r) => `${r.card_id}|${r.month}`));
  // Item 15: só sugere o que apareceu numa das 2 últimas faturas FECHADAS do próprio cartão (o que parou de ser cobrado, ou só existe em fatura antiga, não é assinatura viva).
  const lastClosed = new Map();
  for (const r of db.prepare('SELECT card_id,month FROM imports WHERE open=0 AND card_id IS NOT NULL AND ' + L.OK_MONTH_SQL + ' GROUP BY card_id,month ORDER BY card_id,month DESC').all()) { const a = lastClosed.get(r.card_id) || []; if (a.length < 2) { a.push(r.month); lastClosed.set(r.card_id, a); } }
  // Já coberto por uma recorrência (ATIVA ou CANCELADA): mesmo texto no mesmo cartão (ou recorrência sem cartão); cancelada vale em qualquer cartão (migrou de cartão: ex. LOOVI Elo -> Visa).
  // Mesma marca no mesmo cartão de uma recorrência existente = histórico de preço dela (ex.: assinatura de 200,00 que passa a ser 2 x 120,00), não assinatura nova.
  const covered = (card_id, descr, brand) => recs.some((r) => {
    const sameCard = !r.card_id || r.card_id === card_id; const hit = patterns(r).some((p) => ` ${L.norm(descr)} `.includes(p));
    if (hit && (sameCard || r.status === 'cancelada')) return true;
    return !!brand && r.brand === brand && (sameCard || r.status === 'cancelada');
  });
  const groups = new Map();
  for (const t of rows) {
    const d = L.norm(t.descr); if (NEVER.test(d)) continue; const stem = stemOf(t.descr); if (!stem || stem.length < 3) continue;
    const k = `${t.card_id ?? ''}|${stem}`; const g = groups.get(k) || { card_id: t.card_id, stem, tx: [] }; g.tx.push(t); groups.set(k, g);
  }
  const out = [];
  for (const [key, g] of groups) {
    if (dismissed.has(key) || covered(g.card_id, g.tx[0].descr, (L.brandOf(g.tx[0].descr) || {}).key || '')) continue;
    const months = [...new Set(g.tx.map((t) => t.month))].sort(); const perMonth = months.map((m) => g.tx.filter((t) => t.month === m));
    if (perMonth.some((x) => x.length > 1)) continue; // várias cobranças no mesmo mês = compra comum
    const amts = g.tx.map((t) => t.amount); const lo = Math.min(...amts), hi = Math.max(...amts);
    const typical = TYPICAL.test(L.norm(g.tx[0].descr));
    let reason = null;
    if (months.length >= 2 && hi - lo <= Math.max(hi * 0.02, 1)) reason = `Apareceu em ${months.length} meses (${months.map((m) => `${m.slice(5)}/${m.slice(2, 4)}`).join(', ')}) com o mesmo valor, R$ ${hi.toFixed(2).replace('.', ',')}.`;
    else if (months.length === 1 && typical) reason = `Marca que costuma ser assinatura (${stemOf(g.tx[0].descr)}); só 1 mês de histórico, confirme se é mensal.`;
    if (!reason) continue;
    if (!months.some((m) => (lastClosed.get(g.card_id) || []).includes(m))) continue; // não apareceu nas 2 últimas faturas fechadas do cartão
    const last = g.tx.slice().sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    // Primeira fatura sugerida: nunca no passado. Começar logo depois do último mês visto (às vezes meses atrás, com o histórico completo) criaria uma
    // ocorrência "não cobrada: cancelou?" em cada fatura antiga já fechada. Padrão = mês atual, ou o seguinte quando a fatura do cartão nesse mês já fechou.
    const seen = L.addMonthsYM(months[months.length - 1], 1); const nowM = today.slice(0, 7);
    let next = seen < nowM ? nowM : seen;
    while (g.card_id && closedInvoice.has(`${g.card_id}|${next}`) && next < L.addMonthsYM(nowM, 24)) next = L.addMonthsYM(next, 1);
    out.push({ key, name: (L.brandOf(last.descr) || {}).name || last.descr.replace(/\s+/g, ' ').replace(/\s+BR$/, '').slice(0, 40), match: matchOf(g), brand: (L.brandOf(last.descr) || {}).key || '',
      card_id: g.card_id, card: g.card_id && cards.get(g.card_id) ? cards.get(g.card_id).name : null, amount: r2(last.amount), amount_mode: 'fixo', freq: 'mensal', day: +last.date.slice(8), start: next, reason, months });
  }
  // Mesma marca/estabelecimento e mesmo valor em cartões diferentes: uma sugestão só (a do cartão com a cobrança mais recente); os outros cartões ficam em `also`.
  const byKey = new Map();
  for (const s of out) { const k = `${s.brand || stemOf(s.name)}|${cents(s.amount)}`; const cur = byKey.get(k); if (!cur) { byKey.set(k, { ...s, also: [] }); continue; } const [win, lose] = cur.months[cur.months.length - 1] >= s.months[s.months.length - 1] ? [cur, s] : [{ ...s, also: cur.also }, cur]; win.also.push(lose.card); byKey.set(k, win); }
  return [...byKey.values()].sort((a, b) => b.amount - a.amount);
}
function dismiss(db, key) {
  const cur = JSON.parse((db.prepare("SELECT value FROM settings WHERE key='rec_dismissed'").get() || { value: '[]' }).value || '[]');
  if (!cur.includes(key)) cur.push(key);
  db.prepare("INSERT INTO settings(key,value) VALUES('rec_dismissed',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(cur));
  return { ok: true };
}

// ---------------------------------------------------------------- semente (dados em seed.local.js, pessoal e git-ignored; sem eles é no-op)
function seed(db) {
  const S = require('./localseed')().recurrences; if (!S) return 0;
  if (db.prepare("SELECT 1 x FROM settings WHERE key='seed_recurrences_v1'").get()) return 0;
  const card = (n) => (db.prepare('SELECT id FROM cards WHERE name=? COLLATE NOCASE').get(n) || {}).id; if (S.cards.some((n) => !card(n))) return 0;
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const [name, brand, match, cardName, amount, day, start, cat] of S.items) {
      const c = Cat.byName(db, cat);
      if (db.prepare('SELECT 1 x FROM recurrences WHERE name=? AND card_id=?').get(name, card(cardName))) continue;
      db.prepare('INSERT INTO recurrences(name,brand,match,card_id,amount,amount_mode,freq,day,start,"end",status,category_id,note) VALUES(?,?,?,?,?,\'fixo\',\'mensal\',?,?,NULL,\'ativa\',?,?)')
        .run(name, brand, match, card(cardName), amount, day, start, c ? c.id : null, S.note); n++;
    }
    db.prepare("INSERT INTO settings(key,value) VALUES('seed_recurrences_v1','1')").run();
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  applyCategories(db);
  return n;
}

module.exports = { STATUS, createRecurrence, updateRecurrence, removeRecurrence, list, getRow, linkTx, unlink, clearLink, occurrences, predictedRows, applyCategories, overview, suggest, dismiss, seed, LABELS };
