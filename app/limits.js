'use strict';
// Limites de crédito: grupos compartilhados (um limite para vários cartões), uso informado pelo usuário e conciliação com os extratos.
// Cada "pool" (grupo ou cartão sem grupo) conta UMA vez nos totais; o limite de um grupo nunca é somado por cartão.
const L = require('./lib');
const M = require('./money');

const r2 = M.round2;
const r1 = (n) => Math.round(n * 10) / 10;
const signedC = (r) => (r.kind === 'estorno' ? -M.toCents(r.amount) : M.toCents(r.amount)); // centavos inteiros (estorno abate)
// Tolerância da conciliação: o maior entre R$ 50 e 2% do usado informado.
const tolerance = (used) => Math.max(50, r2(0.02 * Math.abs(used || 0)));

// ---------- semente (idempotente por setting; só preenche o que está vazio, nunca sobrescreve edição) ----------
// Os dados vêm de seed.local.js (pessoal, git-ignored); sem eles a semente é no-op (não grava nem a marca de "feito").
const localSeed = require('./localseed');
// Uso do mesmo limite por um cartão da conta conjunta (não cadastrado como cartão): valor guardado, editável, fora de gastos/fluxo/parcelas/dívidas/alertas.
function seedExternal(db) {
  const SEED = localSeed().limits || {};
  if (!SEED.external || !SEED.group) return false;
  if (db.prepare("SELECT 1 x FROM settings WHERE key='seed_external_v1'").get()) return false;
  const e = SEED.external;
  db.prepare("UPDATE limit_groups SET external_used=?, external_note=?, external_ref=? WHERE name=? COLLATE NOCASE AND external_used IS NULL AND used_reported=?").run(e.value, e.note, e.ref, SEED.group.name, e.ref);
  db.prepare("INSERT INTO settings(key,value) VALUES('seed_external_v1','1')").run();
  return true;
}
function seedLimits(db) {
  const SEED = localSeed().limits || {};
  if (!SEED.group) return false;
  if (db.prepare("SELECT 1 x FROM settings WHERE key='seed_limits_v1'").get()) { seedExternal(db); return false; }
  const g = SEED.group;
  db.prepare('INSERT OR IGNORE INTO limit_groups(name,limit_value,used_reported,reported_at) VALUES(?,?,?,?)').run(g.name, g.limit_value, g.used_reported, g.reported_at);
  const gid = db.prepare('SELECT id FROM limit_groups WHERE name=? COLLATE NOCASE').get(g.name).id;
  for (const n of g.members) db.prepare('UPDATE cards SET limit_group_id=? WHERE name=? COLLATE NOCASE AND limit_group_id IS NULL').run(gid, n);
  const n = SEED.nubank;
  if (n) {
    db.prepare('UPDATE cards SET limit_value=? WHERE name=? COLLATE NOCASE AND limit_value IS NULL AND limit_group_id IS NULL').run(n.limit_value, n.name);
    db.prepare('UPDATE cards SET used_reported=?, reported_at=? WHERE name=? COLLATE NOCASE AND used_reported IS NULL AND limit_group_id IS NULL').run(n.used_reported, n.reported_at, n.name);
  }
  const s = SEED.santander;
  if (s) db.prepare('INSERT OR IGNORE INTO cards(name,issuer,brand,last4,limit_value,closing_day,due_day,color,active,match,note) VALUES(?,?,?,?,?,NULL,NULL,?,1,?,?)')
    .run(s.name, s.issuer, s.brand, s.last4, s.limit_value, s.color, s.match, s.note);
  if (SEED.mastercardName) db.prepare("UPDATE cards SET note=? WHERE name=? COLLATE NOCASE AND note=''").run(SEED.mastercardNote, SEED.mastercardName);
  db.prepare("INSERT INTO settings(key,value) VALUES('seed_limits_v1','1')").run();
  seedExternal(db);
  return true;
}

// ---------- cálculo ----------
// Valor "conhecido" do pool = faturas abertas e parcelas futuras dos cartões membros (despesas - estornos) a partir da data da posição.
function compute(db, todayISO) {
  const groups = db.prepare('SELECT * FROM limit_groups ORDER BY id').all();
  const cards = db.prepare('SELECT id,name,limit_value,limit_group_id,used_reported,reported_at,active FROM cards ORDER BY id').all();
  const tx = db.prepare("SELECT card_id,month,due_date,amount,kind,projected,manual,pending,due_real FROM tx WHERE kind IN ('despesa','estorno') AND ignored=0 AND card_id IS NOT NULL AND " + L.OK_MONTH_SQL).all();
  const build = (base, members) => {
    const ids = new Set(members.map((c) => c.id));
    const ref = base.reportedAt || todayISO;
    const byMonth = {}; const kinds = { fechadas: 0, abertas: 0, processamento: 0, futuras: 0 };
    for (const t of tx) {
      if (!ids.has(t.card_id)) continue;
      const open = t.due_date ? t.due_date >= ref : t.month >= ref.slice(0, 7);
      if (!open) continue;
      byMonth[t.month] = (byMonth[t.month] || 0) + signedC(t); // centavos
      // item a item: parcelas projetadas (ainda não listadas), fatura aberta/parcial ("Próxima Fatura") e faturas fechadas
      kinds[t.projected ? 'futuras' : t.pending ? 'processamento' : (!t.manual && t.due_real === 0 ? 'abertas' : 'fechadas')] += signedC(t);
    }
    const months = Object.keys(byMonth).sort();
    const totalC = months.reduce((a, m) => a + byMonth[m], 0), invoiceC = byMonth[ref.slice(0, 7)] || 0;
    const known = { total: M.fromCents(totalC), asOf: ref, invoiceMonth: ref.slice(0, 7), invoice: M.fromCents(invoiceC), future: 0, byMonth: months.map((m) => ({ month: m, value: M.fromCents(byMonth[m]) })),
      items: [{ key: 'fechadas', label: 'Faturas fechadas', value: M.fromCents(kinds.fechadas) }, { key: 'abertas', label: 'Faturas abertas (parciais)', value: M.fromCents(kinds.abertas) }, { key: 'processamento', label: 'Lançamentos em processamento', value: M.fromCents(kinds.processamento) }, { key: 'futuras', label: 'Parcelas futuras ainda não listadas', value: M.fromCents(kinds.futuras) }] };
    known.future = M.fromCents(totalC - invoiceC);
    const reported = base.usedReported !== null && base.usedReported !== undefined;
    const usedValue = reported ? base.usedReported : known.total;
    const limit = base.limit > 0 ? base.limit : null;
    // Parte do usado que vem de um cartão da conta conjunta (informada pelo usuário). Só explica a diferença; não entra em nenhum total de gasto.
    const extVal = base.externalUsed > 0 ? base.externalUsed : 0;
    const stale = !!extVal && reported && Math.abs(base.usedReported - (base.externalRef ?? base.usedReported)) > 0.005;
    const external = extVal ? { value: r2(extVal), note: base.externalNote || 'Cartão da conta conjunta', calculatedWith: base.externalRef ?? null, needsReview: !!stale } : null;
    let reconciliation = null;
    if (reported) {
      const diff = M.fromCents(M.toCents(base.usedReported) - totalC - M.toCents(extVal)); const tol = tolerance(base.usedReported);
      reconciliation = { status: stale ? 'nova-posicao' : Math.abs(diff) <= tol ? 'confere' : diff > 0 ? 'faltam-extratos' : 'extratos-maiores', diff, tolerance: tol };
    }
    return { ...base, cards: members.map((c) => ({ id: c.id, name: c.name })), cardIds: members.map((c) => c.id), limit, usedValue, usedBasis: reported ? 'informado' : 'estimado',
      usedPct: limit ? r1((usedValue / limit) * 100) : null, free: limit ? M.addReais(limit, -usedValue) : null, known, reconciliation, external,
      usedSplit: external ? { total: usedValue, yours: known.total, external: external.value } : null };
  };
  const pools = [];
  for (const g of groups) pools.push(build({ key: `grupo-${g.id}`, kind: 'group', id: g.id, name: g.name, limit: g.limit_value, usedReported: g.used_reported, reportedAt: g.reported_at, externalUsed: g.external_used, externalNote: g.external_note, externalRef: g.external_ref }, cards.filter((c) => c.limit_group_id === g.id)));
  for (const c of cards) if (!c.limit_group_id && c.limit_value > 0) pools.push(build({ key: `card-${c.id}`, kind: 'card', id: c.id, name: c.name, limit: c.limit_value, usedReported: c.used_reported, reportedAt: c.reported_at }, [c]));
  const withLimit = pools.filter((p) => p.limit);
  const sum = (k) => M.sumReais(withLimit, (p) => p[k] || 0);
  const totals = { limit: sum('limit'), usado: sum('usedValue'), livre: M.addReais(sum('limit'), -sum('usedValue')), pools: withLimit.length, estimados: withLimit.filter((p) => p.usedBasis === 'estimado').length,
    note: 'Cada grupo de limite conta uma vez; o limite compartilhado não é somado por cartão.' };
  totals.usedPct = totals.limit ? r1((totals.usado / totals.limit) * 100) : null;
  return { pools, totals };
}
const poolOfCard = (P, card) => P.pools.find((p) => (card.limit_group_id ? p.kind === 'group' && p.id === card.limit_group_id : p.kind === 'card' && p.id === card.id)) || null;
const miniPool = (p) => (p ? { key: p.key, kind: p.kind, id: p.id, name: p.name, limit: p.limit, usedValue: p.usedValue, usedBasis: p.usedBasis, usedPct: p.usedPct, free: p.free, reportedAt: p.reportedAt, shared: p.kind === 'group', reconciliation: p.reconciliation, external: p.external, usedSplit: p.usedSplit } : null);

// ---------- CRUD de grupos ----------
function validateGroup(db, b, cur = null) {
  const out = {};
  if (b.name !== undefined) { out.name = String(b.name ?? '').trim().slice(0, 60); if (/\d{8,}/.test(out.name)) return { error: 'Nunca informe o número completo do cartão.' }; }
  if (!cur && !out.name) return { error: 'Informe o nome do grupo.' };
  if (out.name !== undefined && !out.name) return { error: 'Informe o nome do grupo.' };
  if (b.limit_value !== undefined || !cur) {
    const n = L.parseMoney(b.limit_value);
    if (!(n > 0) || n > 1e9) return { error: 'Informe o limite total do grupo (maior que zero).' };
    out.limit_value = r2(n);
  }
  if (b.used_reported !== undefined) {
    if (b.used_reported === null || b.used_reported === '') { out.used_reported = null; out.reported_at = null; }
    else { const n = L.parseMoney(b.used_reported); if (!(n >= 0) || n > 1e9) return { error: 'Usado informado inválido.' }; out.used_reported = r2(n); }
  }
  if (b.reported_at !== undefined && out.used_reported !== null) {
    if (b.reported_at === null || b.reported_at === '') out.reported_at = undefined; else if (!L.validDate(b.reported_at)) return { error: 'Data da posição inválida.' }; else out.reported_at = b.reported_at;
  }
  if (b.external_used !== undefined) {
    if (b.external_used === null || b.external_used === '') out.external_used = null;
    else { const n = L.parseMoney(b.external_used); if (!(n >= 0) || n > 1e9) return { error: 'Valor da conta conjunta inválido.' }; out.external_used = n > 0 ? r2(n) : null; }
  }
  if (b.external_note !== undefined) out.external_note = String(b.external_note ?? '').trim().slice(0, 60);
  const used = out.used_reported !== undefined ? out.used_reported : cur && cur.used_reported;
  const lim = out.limit_value !== undefined ? out.limit_value : cur && cur.limit_value;
  if (used !== null && used !== undefined && lim && used > lim) return { error: 'O usado informado não pode passar do limite.' };
  if (used !== null && used !== undefined && !out.reported_at && !(cur && cur.reported_at)) out.reported_at = require('./clock').todayISO();
  if (out.name && db.prepare('SELECT 1 FROM limit_groups WHERE name=? COLLATE NOCASE AND id<>?').get(out.name, cur ? cur.id : 0)) return { error: 'Já existe um grupo com esse nome.', status: 409 };
  return { value: out };
}
const getGroup = (db, id) => db.prepare('SELECT * FROM limit_groups WHERE id=?').get(id);
function createGroup(db, b) {
  const v = validateGroup(db, b); if (v.error) return v;
  const g = { used_reported: null, reported_at: null, external_used: null, external_note: '', ...v.value };
  const r = db.prepare('INSERT INTO limit_groups(name,limit_value,used_reported,reported_at,external_used,external_note,external_ref) VALUES(?,?,?,?,?,?,?)')
    .run(g.name, g.limit_value, g.used_reported, g.reported_at ?? null, g.external_used, g.external_note, g.external_used ? g.used_reported : null);
  return { group: getGroup(db, Number(r.lastInsertRowid)) };
}
function updateGroup(db, id, b) {
  const cur = getGroup(db, id); if (!cur) return { error: 'Grupo de limite não encontrado.', status: 404 };
  const v = validateGroup(db, b, cur); if (v.error) return v;
  const n = { ...cur, ...Object.fromEntries(Object.entries(v.value).filter(([, x]) => x !== undefined)) };
  // external_ref = usado informado com o qual o valor da conta conjunta foi calculado/confirmado; se o usado mudar sem confirmação, vira "nova posição a conferir".
  const ref = v.value.external_used !== undefined ? (n.external_used ? n.used_reported : null) : (n.external_used ? cur.external_ref : null);
  db.prepare('UPDATE limit_groups SET name=?,limit_value=?,used_reported=?,reported_at=?,external_used=?,external_note=?,external_ref=? WHERE id=?')
    .run(n.name, n.limit_value, n.used_reported, n.reported_at, n.external_used ?? null, n.external_note ?? '', ref ?? null, id);
  // Recalcular só quando o usuário confirmou no formulário: conta conjunta = usado informado - o que os seus cartões explicam.
  if (b.recalc_external === true) {
    if (n.used_reported === null || n.used_reported === undefined) return { error: 'Informe o usado do limite para recalcular a parte da conta conjunta.' };
    const p = compute(db, require('./clock').todayISO()).pools.find((x) => x.kind === 'group' && x.id === id);
    const rest = M.addReais(n.used_reported, -p.known.total);
    db.prepare('UPDATE limit_groups SET external_used=?, external_ref=? WHERE id=?').run(rest > 0 ? rest : null, rest > 0 ? n.used_reported : null, id);
  }
  return { group: getGroup(db, id) };
}
function removeGroup(db, id) {
  if (!getGroup(db, id)) return { error: 'Grupo de limite não encontrado.', status: 404 };
  db.prepare('UPDATE cards SET limit_group_id=NULL WHERE limit_group_id=?').run(id);
  db.prepare('DELETE FROM limit_groups WHERE id=?').run(id);
  return { ok: true, deleted: true };
}
const groupOut = (db, id, todayISO) => { const g = getGroup(db, id); if (!g) return null; const p = compute(db, todayISO).pools.find((x) => x.kind === 'group' && x.id === id); return { id: g.id, name: g.name, limit_value: g.limit_value, used_reported: g.used_reported, reported_at: g.reported_at, external_used: g.external_used, external_note: g.external_note, ...p }; };
const listGroups = (db, todayISO) => compute(db, todayISO).pools.filter((p) => p.kind === 'group').map((p) => { const g = getGroup(db, p.id); return { id: g.id, name: g.name, limit_value: g.limit_value, used_reported: g.used_reported, reported_at: g.reported_at, external_used: g.external_used, external_note: g.external_note, ...p }; });

module.exports = { seedLimits, compute, tolerance, poolOfCard, miniPool, validateGroup, createGroup, updateGroup, removeGroup, getGroup, groupOut, listGroups };
