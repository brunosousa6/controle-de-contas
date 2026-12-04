'use strict';
// Categorias editáveis (tabela `categories`). tx.category, rules.category e loans.category guardam o NOME: renomear/unir atualiza tudo numa transação,
// sem perder lançamentos nem regras. Subcategoria = parent_id. Recebe `db` por parâmetro.
const L = require('./lib');

// [nome, cor, ícone, pai]. Mantém as 13 originais; 'Alimentação fora', 'Assinaturas e digital' e 'Carro' viram grupos com subcategorias.
const SEED = [
  ['Alimentação fora', '#e8710a', 'food', null], ['Delivery', '#f59e0b', 'bag', 'Alimentação fora'], ['Restaurantes/bares', '#ea580c', 'food', 'Alimentação fora'], ['Padaria/café', '#c2410c', 'coffee', 'Alimentação fora'],
  ['Supermercado', '#10b981', 'cart', null], ['Saúde', '#ec4899', 'health', null], ['Transporte', '#2563eb', 'bus', null],
  ['Carro', '#0ea5e9', 'car', null], ['Combustível', '#0284c7', 'fuel', 'Carro'], ['Manutenção do carro', '#0369a1', 'wrench', 'Carro'],
  ['Seguros', '#8b5cf6', 'shield', null],
  ['Assinaturas e digital', '#06b6d4', 'repeat', null], ['Assinaturas', '#0891b2', 'repeat', 'Assinaturas e digital'], ['Serviços digitais avulsos', '#22d3ee', 'cloud', 'Assinaturas e digital'],
  ['Compras', '#d4a017', 'bag', null], ['Cuidado pessoal', '#f472b6', 'spark', null], ['Academia', '#84cc16', 'dumbbell', null],
  ['Empréstimo / limite convertido', '#dc2626', 'bank', null], ['Taxas e juros', '#b45309', 'percent', null], ['Outros', '#64748b', 'dots', null],
];
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

// Id novo = acima de TODO id já usado (marca d'água em settings): o id de uma categoria apagada/unida nunca é reaproveitado por outra (previsões e assinaturas guardam category_id).
function nextId(db) {
  const hwm = Number((db.prepare("SELECT value FROM settings WHERE key='cat_id_hwm'").get() || {}).value) || 0;
  const mx = db.prepare('SELECT COALESCE(MAX(id),0) m FROM categories').get().m;
  const id = Math.max(hwm, mx) + 1;
  db.prepare("INSERT INTO settings(key,value) VALUES('cat_id_hwm',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(id)); return id;
}
const insertCat = (db, name, color, icon, parentId, archived = 0) => { const id = nextId(db); db.prepare('INSERT INTO categories(id,name,color,icon,parent_id,archived) VALUES(?,?,?,?,?,?)').run(id, name, color, icon, parentId, archived); return id; };

function seedCategories(db) {
  if (db.prepare("SELECT 1 x FROM settings WHERE key='seed_categories_v1'").get()) return 0;
  let n = 0;
  const ids = new Map(db.prepare('SELECT id,name FROM categories').all().map((c) => [c.name.toLowerCase(), c.id]));
  const ins = { run: (name, color, icon, parent) => ({ lastInsertRowid: insertCat(db, name, color, icon, parent, 0) }) };
  for (const [name, color, icon, parent] of SEED) {
    if (ids.has(name.toLowerCase())) continue;
    const r = ins.run(name, color, icon, parent ? ids.get(parent.toLowerCase()) ?? null : null); ids.set(name.toLowerCase(), Number(r.lastInsertRowid)); n++;
  }
  // categorias que já existem nos dados (tx manual/regras do usuário/empréstimos) e ainda não estão na tabela
  const extra = db.prepare(`SELECT category AS c FROM tx WHERE category<>'' UNION SELECT category FROM rules UNION SELECT category FROM loans`).all();
  for (const { c } of extra) if (c && !ids.has(c.toLowerCase())) { const r = ins.run(c, '#7c3aed', 'dots', null); ids.set(c.toLowerCase(), Number(r.lastInsertRowid)); n++; }
  db.prepare("INSERT INTO settings(key,value) VALUES('seed_categories_v1','1')").run();
  return n;
}

const get = (db, id) => db.prepare('SELECT * FROM categories WHERE id=?').get(id);
const byName = (db, name) => db.prepare('SELECT * FROM categories WHERE name=? COLLATE NOCASE').get(name);
const out = (c) => ({ ...c, archived: !!c.archived });
// Nome de categoria usado em empréstimos criados depois: garante que exista na tabela.
function ensureCategory(db, name, color = '#7c3aed') {
  name = String(name || '').trim(); if (!name) return null;
  const c = byName(db, name); if (c) return c;
  return get(db, insertCat(db, name, color, 'dots', null, 0));
}
function list(db) {
  const use = new Map(db.prepare('SELECT category AS n, COUNT(*) c FROM tx GROUP BY category').all().map((r) => [r.n, r.c]));
  const rl = new Map(db.prepare('SELECT category AS n, COUNT(*) c FROM rules GROUP BY category').all().map((r) => [r.n, r.c]));
  const rows = db.prepare('SELECT * FROM categories ORDER BY COALESCE(parent_id,id), parent_id IS NOT NULL, id').all();
  const kids = new Map(); for (const c of rows) if (c.parent_id) kids.set(c.parent_id, (kids.get(c.parent_id) || 0) + 1);
  return rows.map((c) => ({ ...out(c), tx_count: use.get(c.name) || 0, rule_count: rl.get(c.name) || 0, children: kids.get(c.id) || 0 }));
}
// Nome do grupo (pai) de cada categoria, para rotular subcategorias.
const parentMap = (db) => new Map(db.prepare('SELECT c.name, p.name AS parent FROM categories c LEFT JOIN categories p ON p.id=c.parent_id').all().map((r) => [r.name, r.parent || null]));
const isDescendant = (db, id, ancestorId) => { let cur = get(db, id); const seen = new Set(); while (cur && cur.parent_id && !seen.has(cur.id)) { if (cur.parent_id === ancestorId) return true; seen.add(cur.id); cur = get(db, cur.parent_id); } return false; };

function validate(db, b, cur = null) {
  const o = {};
  if (b.name !== undefined) { o.name = String(b.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40); if (!o.name) return { error: 'Informe o nome da categoria.' }; }
  else if (!cur) return { error: 'Informe o nome da categoria.' };
  if (b.color !== undefined) { if (!COLOR_RE.test(String(b.color))) return { error: 'Cor inválida (use #RRGGBB).' }; o.color = String(b.color).toLowerCase(); }
  if (b.icon !== undefined) { o.icon = String(b.icon ?? '').replace(/[^a-z0-9-]/gi, '').slice(0, 20); }
  if (b.parent_id !== undefined) {
    if (b.parent_id === null || b.parent_id === '') o.parent_id = null;
    else {
      if (!/^\d+$/.test(String(b.parent_id))) return { error: 'Categoria pai inválida.' };
      const p = get(db, Number(b.parent_id)); if (!p) return { error: 'Categoria pai não encontrada.', status: 404 };
      if (cur && (p.id === cur.id || isDescendant(db, p.id, cur.id))) return { error: 'Uma categoria não pode ser subcategoria dela mesma ou de uma filha.' };
      if (p.parent_id) return { error: 'Só há um nível de subcategoria: escolha uma categoria principal como pai.' };
      o.parent_id = p.id;
    }
  }
  if (b.archived !== undefined) o.archived = b.archived ? 1 : 0;
  return { value: o };
}
function create(db, b) {
  const v = validate(db, b); if (v.error) return v;
  if (byName(db, v.value.name)) return { error: 'Já existe uma categoria com esse nome.', status: 409 };
  const c = { color: '#64748b', icon: 'dots', parent_id: null, archived: 0, ...v.value };
  return { category: out(get(db, insertCat(db, c.name, c.color, c.icon, c.parent_id, c.archived))) };
}
// Renomear atualiza lançamentos, regras e empréstimos que usam o nome (nada se perde).
function update(db, id, b) {
  const cur = get(db, id); if (!cur) return { error: 'Categoria não encontrada.', status: 404 };
  const v = validate(db, b, cur); if (v.error) return v;
  const n = { ...cur, ...v.value };
  const dup = byName(db, n.name); if (dup && dup.id !== id) return { error: 'Já existe uma categoria com esse nome.', status: 409 };
  if (n.parent_id && db.prepare('SELECT 1 FROM categories WHERE parent_id=?').get(id)) return { error: 'Esta categoria tem subcategorias: ela precisa continuar principal.' };
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE categories SET name=?,color=?,icon=?,parent_id=?,archived=? WHERE id=?').run(n.name, n.color, n.icon, n.parent_id, n.archived, id);
    if (n.name !== cur.name) {
      db.prepare('UPDATE tx SET category=? WHERE category=?').run(n.name, cur.name);
      db.prepare('UPDATE rules SET category=? WHERE category=?').run(n.name, cur.name);
      db.prepare('UPDATE loans SET category=? WHERE category=?').run(n.name, cur.name);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { category: out(get(db, id)) };
}
// Unir: tudo de `id` passa para `into`; subcategorias de `id` passam para `into`; `id` deixa de existir.
function merge(db, id, intoId) {
  const a = get(db, id), b = get(db, intoId);
  if (!a || !b) return { error: 'Categoria não encontrada.', status: 404 };
  if (a.id === b.id) return { error: 'Escolha duas categorias diferentes.' };
  if (isDescendant(db, b.id, a.id)) return { error: 'Não dá para unir uma categoria a uma subcategoria dela mesma. Una a subcategoria à principal.' };
  let moved = { tx: 0, rules: 0, loans: 0, recurrences: 0, forecasts: 0 };
  db.exec('BEGIN');
  try {
    moved.tx = Number(db.prepare('UPDATE tx SET category=? WHERE category=?').run(b.name, a.name).changes);
    moved.rules = Number(db.prepare('UPDATE rules SET category=? WHERE category=?').run(b.name, a.name).changes);
    moved.loans = Number(db.prepare('UPDATE loans SET category=? WHERE category=?').run(b.name, a.name).changes);
    moved.recurrences = Number(db.prepare('UPDATE recurrences SET category_id=? WHERE category_id=?').run(b.id, a.id).changes);
    moved.forecasts = Number(db.prepare('UPDATE forecasts SET category_id=? WHERE category_id=?').run(b.id, a.id).changes);
    // subcategorias de A sobem para B (se B já for subcategoria, ficam como filhas do pai de B para manter um só nível)
    db.prepare('UPDATE categories SET parent_id=? WHERE parent_id=?').run(b.parent_id || b.id, a.id);
    db.prepare('DELETE FROM categories WHERE id=?').run(a.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true, merged: { from: a.name, into: b.name, ...moved }, category: out(get(db, b.id)) };
}
// Com uso: arquiva (some das listas de escolha, mantém os lançamentos). Sem uso: apaga.
function remove(db, id) {
  const c = get(db, id); if (!c) return { error: 'Categoria não encontrada.', status: 404 };
  if (db.prepare('SELECT 1 FROM categories WHERE parent_id=?').get(id)) return { error: 'Esta categoria tem subcategorias: mova ou una as subcategorias primeiro.', status: 409 };
  const used = db.prepare('SELECT (SELECT COUNT(*) FROM tx WHERE category=?)+(SELECT COUNT(*) FROM rules WHERE category=?)+(SELECT COUNT(*) FROM loans WHERE category=?)+(SELECT COUNT(*) FROM recurrences WHERE category_id=?)+(SELECT COUNT(*) FROM forecasts WHERE category_id=?) n').get(c.name, c.name, c.name, id, id).n;
  if (used) { db.prepare('UPDATE categories SET archived=1 WHERE id=?').run(id); return { ok: true, archived: true, deleted: false }; }
  db.prepare('DELETE FROM categories WHERE id=?').run(id);
  return { ok: true, archived: false, deleted: true };
}
// Regras de categorização (padrão user=0 e do usuário user=1). Apagar grava o padrão em rule_tombstones: a semente e o aprendizado do PDF não recriam.
const listRules = (db) => db.prepare('SELECT id,pattern,category,user FROM rules ORDER BY category COLLATE NOCASE, user DESC, pattern').all();
function removeRule(db, id) {
  const r = db.prepare('SELECT id,pattern,category,user FROM rules WHERE id=?').get(id); if (!r) return { error: 'Regra não encontrada.', status: 404 };
  db.prepare('DELETE FROM rules WHERE id=?').run(id);
  db.prepare("INSERT INTO rule_tombstones(pattern,at) VALUES(?,datetime('now','localtime')) ON CONFLICT(pattern) DO NOTHING").run(r.pattern);
  return { ok: true, removed: r };
}
const choices = (db) => db.prepare('SELECT c.name, c.color, c.icon, c.id, c.parent_id, p.name AS parent FROM categories c LEFT JOIN categories p ON p.id=c.parent_id WHERE c.archived=0 ORDER BY COALESCE(c.parent_id,c.id), c.parent_id IS NOT NULL, c.id').all();
const exists = (db, name) => !!db.prepare('SELECT 1 FROM categories WHERE name=? AND archived=0').get(name);

module.exports = { listRules, removeRule, SEED, seedCategories, ensureCategory, list, create, update, merge, remove, get, byName, choices, exists, parentMap };
