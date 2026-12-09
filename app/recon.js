'use strict';
// Central de revisão da conciliação (3.3): lista os itens persistidos (recon_items) e executa as ações do usuário (Confirmar, Vincular, Ignorar, Desfazer).
// Toda baixa passa por cashflow.mark (com a origem em auto_marks.by_user=1), então "Desfazer" no Saldo e aqui usam o mesmo mecanismo de lápide.
const M = require('./money');
const Cash = require('./cashflow');
const R = require('./reconcile');
const IP = require('./invoicepay');

const STATES = ['sugerido', 'ambiguo', 'nao_conciliado', 'confirmado', 'desfeito', 'ignorado'];
const OUT = new Set(['fatura', 'parcela', 'conjunta', 'conjunta-extra']);
const jparse = (s, d) => { try { const v = JSON.parse(s); return v ?? d; } catch { return d; } };
const nowSql = "datetime('now','localtime')";
const fail = (error, status = 400) => ({ error, status });
// Ação do usuário atômica: qualquer erro (resultado com `error` ou exceção) desfaz tudo (nenhuma baixa pela metade).
function atomic(db, fn) { db.exec('BEGIN'); try { const r = fn(); db.exec(r && r.error ? 'ROLLBACK' : 'COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } }

function openEvents(db, today) {
  const input = Cash.collect(db, { today, flow: [] });
  return input.events;
}
function outItem(r, evByKey) {
  const keys = jparse(r.keys, []); const info = jparse(r.info, {}); const cmt = (k) => { const e = evByKey.get(k); return e ? { key: k, label: e.label, date: e.date, amount: e.amount, paid: !!e.paid } : { key: k, label: k, date: null, amount: null, paid: null }; };
  return { id: r.id, state: r.state, kind: r.kind, file: r.file, accountId: r.account_id, date: r.row_date, amount: r.row_amount, desc: r.row_desc, name: r.row_name, diff: r.diff, reason: r.reason,
    evidence: info.evidence || [], commitments: keys.map(cmt), candidates: (info.cands || []).map(cmt), decided: !!r.decided_at, at: r.at, decidedAt: r.decided_at };
}
function list(db, { today, state = null, limit = 200 } = {}) {
  R.backfill(db);
  const events = openEvents(db, today); const evByKey = new Map(events.map((e) => [e.key, e]));
  const counts = Object.fromEntries(STATES.map((s) => [s, 0])); for (const c of db.prepare('SELECT state, COUNT(*) n FROM recon_items GROUP BY state').all()) counts[c.state] = c.n;
  const items = {}; for (const s of STATES) { if (state && s !== state) continue; items[s] = db.prepare('SELECT * FROM recon_items WHERE state=? ORDER BY row_date DESC, id DESC LIMIT ?').all(s, limit).map((r) => outItem(r, evByKey)); }
  const from = new Date(Date.parse(today + 'T00:00:00Z') - 120 * 864e5).toISOString().slice(0, 10);
  const open = events.filter((e) => !e.paid && e.date >= from && (OUT.has(e.kind) || e.kind === 'receita')).map((e) => ({ key: e.key, label: e.label, kind: e.kind, date: e.date, amount: e.amount }));
  const pending = db.prepare('SELECT file, recon_error error FROM imports WHERE recon_error IS NOT NULL ORDER BY file').all();
  return { today, counts, items, events: open, pendingRuns: pending, holder: (db.prepare("SELECT value FROM settings WHERE key='holder_name'").get() || {}).value || '' };
}
const getItem = (db, id) => db.prepare('SELECT * FROM recon_items WHERE id=?').get(id);
function reply(db, id, today) { const evs = openEvents(db, today); return { ok: true, item: outItem(getItem(db, id), new Map(evs.map((e) => [e.key, e]))) }; }
const done = (db, id, state, reason, keys) => db.prepare(`UPDATE recon_items SET state=?, reason=?, ${keys ? 'keys=?, ' : ''}decided_at=${nowSql}, at=${nowSql} WHERE id=?`).run(...[state, reason, ...(keys ? [JSON.stringify(keys)] : []), id]);

// Aplica a baixa de um item sobre as chaves informadas (todas precisam estar abertas, sem baixa).
function settle(db, it, keys, today, reason) {
  const evs = openEvents(db, today); const by = new Map(evs.map((e) => [e.key, e]));
  const want = it.kind === 'entrada' ? (e) => e.kind === 'receita' : (e) => OUT.has(e.kind);
  for (const k of keys) { const e = by.get(k); if (!e) return fail('Compromisso não encontrado no fluxo atual.', 404); if (e.paid) return fail('Este compromisso já está baixado.', 409); if (!want(e)) return fail('O compromisso não combina com o tipo da linha do extrato.'); }
  const diff = M.fromCents(M.toCents(it.row_amount) - M.sumCents(keys, (k) => Math.abs(by.get(k).amount))); // centavos inteiros
  const ok = R.applyKeys(db, keys, { uid: it.row_uid, date: it.row_date, amount: it.row_amount, desc: it.row_desc, diff, accountId: it.account_id }, { today, file: it.file, byUser: 1 });
  if (ok.length !== keys.length) return fail('Não foi possível marcar o compromisso como pago.', 409);
  db.prepare('UPDATE recon_items SET diff=?, kind=? WHERE id=?').run(diff, it.kind === 'entrada' ? 'entrada' : 'pagamento', it.id);
  done(db, it.id, 'confirmado', reason, ok);
  return { ok: true };
}
function confirm(db, id, today) { return atomic(db, () => confirm0(db, id, today)); }
function confirm0(db, id, today) {
  const it = getItem(db, id); if (!it) return fail('Item não encontrado.', 404);
  if (it.state !== 'sugerido') return fail('Só itens sugeridos podem ser confirmados; para os demais use Vincular.', 409);
  const keys = jparse(it.keys, []); if (!keys.length) return fail('Item sem compromisso sugerido: use Vincular.', 409);
  if (it.kind === 'parcial') {
    const f = IP.faturaKey(keys[0]); // fatura de cartão: o parcial vira pagamento registrado (abate o restante; nunca quita sozinho)
    if (f) { const r = IP.record(db, { ...f, amount: it.row_amount, date: it.row_date, sourceType: 'extrato', sourceRef: it.row_uid, accountId: it.account_id, reactivate: true, note: 'pagamento parcial confirmado na central', evidence: ['pagamento parcial confirmado pelo usuário'] }); if (r.error) return fail(r.error, r.status); }
    done(db, id,'confirmado', 'pagamento parcial confirmado pelo usuário (o compromisso continua em aberto pelo restante)', keys); return reply(db, id, today); }
  if (it.kind === 'estorno') { for (const k of keys) { const r = Cash.mark(db, k, { action: 'clear' }, today); if (r.error) return fail(r.error, 409); } done(db, id, 'confirmado', 'estorno confirmado: compromisso reaberto', keys); return reply(db, id, today); }
  const r = settle(db, it, keys, today, 'confirmado pelo usuário'); return r.error ? r : reply(db, id, today);
}
function link(db, id, keys, today) { return atomic(db, () => link0(db, id, keys, today)); }
function link0(db, id, keys, today) {
  const it = getItem(db, id); if (!it) return fail('Item não encontrado.', 404);
  if (it.state === 'confirmado') return fail('Item já confirmado: desfaça antes de vincular a outro compromisso.', 409);
  if (it.kind === 'estorno') return fail('Estorno não se vincula a compromisso: confirme ou ignore.', 409);
  if (!Array.isArray(keys) || !keys.length || keys.length > 2 || keys.some((k) => typeof k !== 'string') || new Set(keys).size !== keys.length) return fail('Informe 1 ou 2 compromissos.');
  const r = settle(db, it, keys, today, 'vinculado pelo usuário'); return r.error ? r : reply(db, id, today);
}
function ignore(db, id, today) {
  const it = getItem(db, id); if (!it) return fail('Item não encontrado.', 404);
  if (it.state === 'confirmado') return fail('Desfaça a baixa antes de ignorar.', 409);
  done(db, id, 'ignorado', 'ignorado pelo usuário'); return reply(db, id, today);
}
function undo(db, id, today) { return atomic(db, () => undo0(db, id, today)); }
function undo0(db, id, today) {
  const it = getItem(db, id); if (!it) return fail('Item não encontrado.', 404);
  if (it.state === 'ignorado') { db.prepare(`UPDATE recon_items SET state='nao_conciliado', reason='sem compromisso compatível', decided_at=NULL, at=${nowSql} WHERE id=?`).run(id); return reply(db, id, today); }
  if (it.state !== 'confirmado') return fail('Não há o que desfazer neste item.', 409);
  if (it.kind === 'estorno') return fail('O estorno confirmado não é desfeito aqui: marque o compromisso como pago no Saldo, se necessário.', 409);
  if (it.kind === 'parcial') IP.reverseRef(db, 'extrato', it.row_uid, 'pagamento parcial desfeito na central');
  if (it.kind !== 'parcial') for (const k of jparse(it.keys, [])) { const live = db.prepare('SELECT 1 x FROM auto_marks WHERE key=? AND row_uid=? AND undone=0').get(k, it.row_uid); if (live) { const r = Cash.mark(db, k, { action: 'clear' }, today); if (r.error) return fail(r.error, 409); } }
  db.prepare(`UPDATE recon_items SET state='desfeito', reason='baixa desfeita pelo usuário', decided_at=COALESCE(decided_at, ${nowSql}), at=${nowSql} WHERE id=?`).run(id); // lápide: a próxima importação não reaplica
  return reply(db, id, today);
}
function setHolder(db, name) {
  const v = String(name ?? '').replace(/\s+/g, ' ').trim(); if (v.length > 80) return fail('Nome longo demais (até 80 caracteres).');
  if (!v) db.prepare("DELETE FROM settings WHERE key='holder_name'").run(); else db.prepare("INSERT INTO settings(key,value) VALUES('holder_name',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(v);
  return { ok: true, holder: v };
}

module.exports = { list, confirm, link, ignore, undo, setHolder, STATES };
