'use strict';
// Cartões: semente, casamento arquivo->cartão, cálculo de vencimento e CRUD. Recebe o `db` (DatabaseSync) por parâmetro.
const L = require('./lib');

// Semente de cartões: só vem de seed.local.js (dados pessoais, git-ignored); sem ele não cria cartão algum (o usuário cadastra na tela).
const localSeed = require('./localseed');
const PALETTE = ['#0F766E', '#7C3AED', '#B45309', '#BE123C', '#1D4ED8', '#4D7C0F', '#0E7490', '#A21CAF'];

function seedCards(db) {
  const ins = db.prepare('INSERT OR IGNORE INTO cards(name,issuer,brand,last4,limit_value,closing_day,due_day,color,active,match) VALUES(?,?,?,?,NULL,?,?,?,1,?)');
  for (const c of localSeed().cards || []) ins.run(c.name, c.issuer, c.brand, c.last4, c.closing_day, c.due_day, c.color, c.match);
}

const tokensOf = (card) => String(card.match || '').split(',').map((s) => s.trim()).filter(Boolean);
const tokenRe = (t) => new RegExp(`(?<![A-Z0-9])${L.norm(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[^A-Z0-9]*')}(?![A-Z0-9])`);

// Casa por ACCTID (últimos 4 dígitos, token "acct:NNNN") ou por palavra no nome do arquivo.
function matchCard(cards, { file, acct }) {
  const l4 = L.last4Of(acct);
  if (l4) { const c = cards.find((x) => tokensOf(x).some((t) => /^acct:/i.test(t) && t.slice(5) === l4)); if (c) return c; }
  const f = ` ${L.norm(String(file || '').replace(/\.[a-z]+$/i, '').replace(/[_.]/g, ' '))} `.replace(/ /g, '-');
  let best = null, bl = 0;
  for (const c of cards) {
    const toks = tokensOf(c); const hasAcct = toks.some((t) => /^acct:/i.test(t));
    if (hasAcct && l4) continue; // cartão identificado por conta não casa por nome quando o arquivo traz outra conta
    for (const t of toks) {
      if (/^acct:/i.test(t)) continue;
      if (tokenRe(t).test(f) && t.length > bl) { best = c; bl = t.length; }
    }
  }
  return best;
}

// Vencimento da fatura em que cai uma compra em `ref` (AAAA-MM-DD). Compra no dia de fechamento vai para a fatura seguinte.
function invoiceDue(card, ref) {
  const D = Number(card.due_day), C = Number(card.closing_day);
  if (!(D >= 1 && D <= 31)) return null;
  const at = (ym, day) => `${ym}-${L.pad(Math.min(day, L.daysIn(+ym.slice(0, 4), +ym.slice(5, 7))))}`;
  let closing = ref;
  if (C >= 1 && C <= 31) {
    closing = at(ref.slice(0, 7), C);
    if (closing <= ref) closing = at(L.addMonthsYM(ref.slice(0, 7), 1), C);
  }
  let due = at(closing.slice(0, 7), D);
  if (due <= closing) due = at(L.addMonthsYM(closing.slice(0, 7), 1), D);
  return { closing, due };
}

// ---------- CRUD ----------
const NO_FULL_NUMBER = /\d{8,}/;
function validateCard(b, cur = null) {
  const out = {}; const str = (k, max) => { if (b[k] === undefined) return; out[k] = String(b[k] ?? '').trim().slice(0, max); };
  str('name', 60); str('issuer', 60); str('brand', 40);
  if (b.last4 !== undefined) out.last4 = String(b.last4 ?? '').replace(/\s/g, '');
  if (b.match !== undefined) {
    out.match = String(b.match ?? '').split(',').map((t) => t.trim()).filter(Boolean).map((t) => {
      const m = /^acct:\s*(\d+)$/i.exec(t); return m ? `acct:${m[1].slice(-4)}` : t;
    }).join(',').slice(0, 200);
  }
  for (const k of ['name', 'issuer', 'brand', 'match']) if (out[k] && NO_FULL_NUMBER.test(out[k])) return { error: 'Nunca informe o número completo do cartão, apenas os 4 finais.' };
  if (out.last4 && !/^\d{4}$/.test(out.last4)) return { error: 'Informe somente os 4 últimos dígitos do cartão.' };
  if (!cur && !out.name) return { error: 'Informe o nome do cartão.' };
  if (out.name !== undefined && !out.name) return { error: 'Informe o nome do cartão.' };
  if (b.limit_value !== undefined) {
    if (b.limit_value === null || b.limit_value === '') out.limit_value = null;
    else { const n = L.parseMoney(b.limit_value); if (!(n >= 0) || n > 1e9) return { error: 'Limite inválido.' }; out.limit_value = L.round2(n); }
  }
  for (const k of ['closing_day', 'due_day']) {
    if (b[k] === undefined) continue;
    if (b[k] === null || b[k] === '') out[k] = null;
    else { const n = Number(b[k]); if (!Number.isInteger(n) || n < 1 || n > 31) return { error: `Dia inválido em ${k === 'due_day' ? 'vencimento' : 'fechamento'} (1 a 31).` }; out[k] = n; }
  }
  if (b.color !== undefined) { if (!/^#[0-9a-fA-F]{6}$/.test(String(b.color))) return { error: 'Cor inválida (use #RRGGBB).' }; out.color = String(b.color).toLowerCase(); }
  if (b.active !== undefined) { const a = L.parseBool(b.active); if (a === undefined) return { error: "active deve ser verdadeiro ou falso." }; out.active = a ? 1 : 0; }
  if (b.note !== undefined) { out.note = String(b.note ?? '').trim().slice(0, 200); if (NO_FULL_NUMBER.test(out.note)) return { error: 'Nunca informe o número completo do cartão, apenas os 4 finais.' }; }
  if (b.account_id !== undefined) { if (b.account_id === null || b.account_id === '') out.account_id = null; else if (!/^\d+$/.test(String(b.account_id))) return { error: 'Conta inválida.' }; else out.account_id = Number(b.account_id); }
  if (b.limit_group_id !== undefined) {
    if (b.limit_group_id === null || b.limit_group_id === '') out.limit_group_id = null;
    else if (!/^\d+$/.test(String(b.limit_group_id))) return { error: 'Grupo de limite inválido.' };
    else out.limit_group_id = Number(b.limit_group_id);
  }
  if (b.used_reported !== undefined) {
    if (b.used_reported === null || b.used_reported === '') { out.used_reported = null; out.reported_at = null; }
    else { const n = L.parseMoney(b.used_reported); if (!(n >= 0) || n > 1e9) return { error: 'Usado informado inválido.' }; out.used_reported = L.round2(n); }
  }
  if (b.reported_at !== undefined && out.used_reported !== null) {
    if (b.reported_at === null || b.reported_at === '') delete out.reported_at; else if (!L.validDate(b.reported_at)) return { error: 'Data da posição inválida.' }; else out.reported_at = b.reported_at;
  }
  return { value: out };
}

const listCards = (db, withCounts = true) => db.prepare(`SELECT c.*${withCounts ? ', (SELECT COUNT(*) FROM tx WHERE tx.card_id=c.id) AS tx_count' : ''} FROM cards c ORDER BY c.active DESC, c.id`).all();
const getCard = (db, id) => db.prepare('SELECT * FROM cards WHERE id=?').get(id);
const nameTaken = (db, name, id = 0) => db.prepare('SELECT id FROM cards WHERE name=? COLLATE NOCASE AND id<>?').get(name, id);

const groupMissing = (db, v) => v.limit_group_id != null && !db.prepare('SELECT 1 FROM limit_groups WHERE id=?').get(v.limit_group_id);
const todayISO = require('./clock').todayISO;
function createCard(db, b) {
  const v = validateCard(b); if (v.error) return v;
  if (groupMissing(db, v.value)) return { error: 'Grupo de limite não encontrado.', status: 400 };
  const c = { issuer: '', brand: '', last4: '', limit_value: null, closing_day: null, due_day: null, color: PALETTE[db.prepare('SELECT COUNT(*) n FROM cards').get().n % PALETTE.length], active: 1, match: '', note: '', limit_group_id: null, used_reported: null, reported_at: null, ...v.value };
  if (c.used_reported != null && !c.reported_at) c.reported_at = todayISO();
  if (nameTaken(db, c.name)) return { error: 'Já existe um cartão com esse nome.', status: 409 };
  if (!c.match) c.match = c.last4 ? `acct:${c.last4}` : L.norm(c.name);
  const r = db.prepare('INSERT INTO cards(name,issuer,brand,last4,limit_value,closing_day,due_day,color,active,match,note,limit_group_id,used_reported,reported_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(c.name, c.issuer, c.brand, c.last4, c.limit_value, c.closing_day, c.due_day, c.color, c.active, c.match, c.note, c.limit_group_id, c.used_reported, c.reported_at);
  return { card: getCard(db, Number(r.lastInsertRowid)) };
}
function updateCard(db, id, b) {
  const cur = getCard(db, id); if (!cur) return { error: 'Cartão não encontrado.', status: 404 };
  const v = validateCard(b, cur); if (v.error) return v;
  if (groupMissing(db, v.value)) return { error: 'Grupo de limite não encontrado.', status: 400 };
  const n = { ...cur, ...v.value };
  if (v.value.used_reported != null && !n.reported_at) n.reported_at = todayISO();
  if (nameTaken(db, n.name, id)) return { error: 'Já existe um cartão com esse nome.', status: 409 };
  db.prepare('UPDATE cards SET name=?,issuer=?,brand=?,last4=?,limit_value=?,closing_day=?,due_day=?,color=?,active=?,match=?,note=?,limit_group_id=?,used_reported=?,reported_at=?,account_id=? WHERE id=?')
    .run(n.name, n.issuer, n.brand, n.last4, n.limit_value, n.closing_day, n.due_day, n.color, n.active, n.match, n.note, n.limit_group_id, n.used_reported, n.reported_at, n.account_id ?? null, id);
  if (n.name !== cur.name) db.prepare('UPDATE tx SET source=? WHERE card_id=?').run(n.name, id);
  return { card: getCard(db, id) };
}
// Arquiva se houver lançamentos; senão apaga de vez.
function removeCard(db, id) {
  const cur = getCard(db, id); if (!cur) return { error: 'Cartão não encontrado.', status: 404 };
  if (db.prepare('SELECT 1 FROM tx WHERE card_id=? LIMIT 1').get(id)) { db.prepare('UPDATE cards SET active=0 WHERE id=?').run(id); return { ok: true, archived: true, deleted: false }; }
  db.prepare('DELETE FROM cards WHERE id=?').run(id);
  return { ok: true, archived: false, deleted: true };
}

// Cartão do arquivo importado: existente ou novo (somente últimos 4 dígitos são guardados).
function cardForImport(db, parsed, file) {
  const cards = db.prepare('SELECT * FROM cards').all();
  const hit = matchCard(cards, { file, acct: parsed.acct });
  if (hit) return hit;
  const stem = String(file).replace(/\.[a-z]+$/i, '');
  const word = L.norm(stem.replace(/[_.]+/g, ' ').replace(/\d{4}-\d{2}-\d{2}|\(\d+\)/g, ' ').replace(/\d.*$/, '')).replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  let name = parsed.source && parsed.source !== 'Outro' ? parsed.source : (parsed.last4 ? `Cartão ${parsed.last4}` : (word || 'Cartão importado'));
  const base = name; let i = 1;
  if (nameTaken(db, name) && parsed.last4) name = `${base} ${parsed.last4}`;
  while (nameTaken(db, name)) name = `${base} (${++i})`;
  const f = ` ${L.norm(stem.replace(/[_.]+/g, ' '))} `;
  const brand = (f.match(/\b(VISA|MASTERCARD|ELO|AMEX|HIPERCARD)\b/) || [''])[0];
  const due_day = parsed.dtasof ? Number(parsed.dtasof.slice(8, 10)) : null;
  const r = db.prepare('INSERT INTO cards(name,issuer,brand,last4,limit_value,closing_day,due_day,color,active,match) VALUES(?,?,?,?,NULL,NULL,?,?,1,?)')
    .run(name, parsed.org || '', brand ? brand[0] + brand.slice(1).toLowerCase() : '', parsed.last4 || '', due_day, PALETTE[cards.length % PALETTE.length], parsed.last4 ? `acct:${parsed.last4}` : (word || L.norm(name)));
  return getCard(db, Number(r.lastInsertRowid));
}

function matchCardByFile(db, file) { return matchCard(db.prepare("SELECT * FROM cards").all(), { file, acct: "" }); }
module.exports = { seedCards, matchCard, invoiceDue, validateCard, listCards, getCard, createCard, updateCard, removeCard, cardForImport, tokensOf, matchCardByFile };
