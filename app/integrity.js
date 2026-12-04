'use strict';
// Verificação de integridade do banco (Fase 1, 3.4). O esquema NÃO declara FOREIGN KEY (acrescentar exigiria reconstruir tabelas), então `foreign_key_check` não vê nada:
// as referências órfãs são conferidas aqui, por LEFT JOIN explícito. Só leitura; devolve CONTAGENS (nunca valores, descrições ou chaves).

// [rótulo, tabela filha, coluna, tabela pai]: referência não nula cujo pai não existe.
const REFS = [
  ['tx.card_id', 'tx', 'card_id', 'cards'], ['loan_payments.loan_id', 'loan_payments', 'loan_id', 'loans'], ['account_balances.account_id', 'account_balances', 'account_id', 'accounts'],
  ['account_origins.account_id', 'account_origins', 'account_id', 'accounts'], ['recon_items.account_id', 'recon_items', 'account_id', 'accounts'],
  ['cards.account_id', 'cards', 'account_id', 'accounts'], ['cards.limit_group_id', 'cards', 'limit_group_id', 'limit_groups'], ['loans.account_id', 'loans', 'account_id', 'accounts'],
  ['imports.card_id', 'imports', 'card_id', 'cards'], ['imports.account_id', 'imports', 'account_id', 'accounts'], ['imports.origin_id', 'imports', 'origin_id', 'account_origins'],
  ['recurrences.card_id', 'recurrences', 'card_id', 'cards'], ['recurrences.category_id', 'recurrences', 'category_id', 'categories'], ['rec_links.rec_id', 'rec_links', 'rec_id', 'recurrences'],
  ['forecasts.card_id', 'forecasts', 'card_id', 'cards'], ['forecasts.account_id', 'forecasts', 'account_id', 'accounts'], ['forecasts.category_id', 'forecasts', 'category_id', 'categories'],
  ['categories.parent_id', 'categories', 'parent_id', 'categories'], ['sessions.user_id', 'sessions', 'user_id', 'users'],
];
const hasTable = (db, t) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?").get(t);
const hasCol = (db, t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);

// Chaves de baixa (cash_marks/auto_marks): `tipo:idDoItem[:resto]`. Devolve 'ok' | 'orfa' (item referenciado não existe) | 'desconhecida' (prefixo que o app não gera).
function keyState(db, key) {
  const p = String(key).split(':'); const id = Number(p[1]);
  const exists = (sql, ...a) => !!db.prepare(sql).get(...a);
  switch (p[0]) {
    case 'receita': case 'conjunta-extra': return exists('SELECT 1 x FROM incomes WHERE id=?', id) ? 'ok' : 'orfa';
    case 'conjunta': return 'ok';
    case 'fatura': return id === 0 || exists('SELECT 1 x FROM cards WHERE id=?', id) ? 'ok' : 'orfa'; // 0 = "Sem cartão"
    case 'padrao': return exists('SELECT 1 x FROM cards WHERE id=?', id) ? 'ok' : 'orfa';
    case 'previsao': return exists('SELECT 1 x FROM forecasts WHERE id=?', id) ? 'ok' : 'orfa';
    case 'parcela': return exists('SELECT 1 x FROM loan_payments WHERE loan_id=? AND n=?', id, Number(p[2])) ? 'ok' : 'orfa';
    default: return 'desconhecida';
  }
}

function check(db) {
  const out = { ok: true, integrity: 'ok', foreignKeyViolations: 0, orphans: {}, orphanTotal: 0, unknownMarkKeys: 0 };
  const ic = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
  out.integrity = ic.length === 1 && ic[0] === 'ok' ? 'ok' : `falhou (${ic.length} ocorrência(s))`;
  out.foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all().length;
  for (const [label, t, c, parent] of REFS) {
    if (!hasTable(db, t) || !hasTable(db, parent) || !hasCol(db, t, c)) continue;
    const n = db.prepare(`SELECT COUNT(*) n FROM ${t} x LEFT JOIN ${parent} p ON p.id=x.${c} WHERE x.${c} IS NOT NULL AND p.id IS NULL`).get().n;
    if (n) out.orphans[label] = n;
  }
  for (const t of ['cash_marks', 'auto_marks']) {
    if (!hasTable(db, t)) continue;
    let orfa = 0, desc = 0;
    for (const { key } of db.prepare(`SELECT key FROM ${t}`).all()) { const s = keyState(db, key); if (s === 'orfa') orfa++; else if (s === 'desconhecida') desc++; }
    if (orfa) out.orphans[`${t}.key`] = orfa;
    out.unknownMarkKeys += desc;
  }
  if (hasTable(db, 'auto_marks') && hasTable(db, 'cash_marks')) {
    const n = db.prepare('SELECT COUNT(*) n FROM auto_marks a LEFT JOIN cash_marks m ON m.key=a.key WHERE a.undone=0 AND (m.key IS NULL OR m.paid_date IS NULL)').get().n;
    if (n) out.orphans['auto_marks.sem_baixa'] = n; // baixa automática viva sem a marca de pagamento correspondente
  }
  if (hasTable(db, 'recon_items') && hasTable(db, 'cash_marks')) {
    let n = 0; const paid = new Set(db.prepare('SELECT key FROM cash_marks WHERE paid_date IS NOT NULL').all().map((r) => r.key));
    for (const r of db.prepare("SELECT keys FROM recon_items WHERE state='confirmado'").all()) { let ks = []; try { ks = JSON.parse(r.keys || '[]'); } catch { n++; continue; } if (ks.some((k) => !paid.has(k))) n++; }
    if (n) out.orphans['recon_items.confirmado_sem_baixa'] = n;
  }
  out.orphanTotal = Object.values(out.orphans).reduce((a, b) => a + b, 0);
  out.ok = out.integrity === 'ok' && out.foreignKeyViolations === 0 && out.orphanTotal === 0;
  return out;
}

// Uma linha de log só com contagens (partida do servidor). Nunca lança: falha vira texto.
function logLine(db) {
  try { const r = check(db); return `[integridade] ${r.ok ? 'ok' : 'ATENÇÃO'}: integrity_check=${r.integrity}, foreign_key_check=${r.foreignKeyViolations}, órfãos=${r.orphanTotal}${r.unknownMarkKeys ? `, chaves de baixa desconhecidas=${r.unknownMarkKeys}` : ''}`; }
  catch (e) { return `[integridade] não foi possível verificar (${e.code || e.name})`; }
}

module.exports = { check, logLine, keyState, REFS };
