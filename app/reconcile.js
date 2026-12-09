'use strict';
// Conciliação do extrato de conta corrente (OFX) com os compromissos projetados do fluxo de caixa. O usuário costuma pagar ANTES do vencimento
// (ex.: fatura de 09/12 paga em 04/12) e o novo saldo informado já reflete isso: sem baixa, o evento futuro seria descontado duas vezes.
// `matchPayments` é puro (sem banco). `applyReconcile` classifica cada linha em estados (ver "estados da conciliação" abaixo) e só marca como pago o que casa de forma ÚNICA E com evidência; na dúvida (ambíguo/sugerido) não marca.
// Nunca sobrescreve marca manual; o "Desfazer" de uma baixa automática vira lápide (auto_marks.undone) e não é reaplicado.
const L = require('./lib');
const Loans = require('./loans');
const Cash = require('./cashflow');
const { inTx } = require('./db');
const IP = require('./invoicepay');

const IGNORE = /juros|\bi\.?o\.?f|aplica|rende f|resgate|tarifa/i; // não são pagamento de compromisso
const OUT_KINDS = new Set(['fatura', 'parcela', 'conjunta', 'conjunta-extra']);
const c100 = (n) => Math.round((Number(n) + Number.EPSILON) * 100);
const r2 = (c) => Math.round(c) / 100;
const addDays = (s, k) => new Date(Date.parse(s + 'T00:00:00Z') + k * 864e5).toISOString().slice(0, 10);
const days = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
const isOut = (r) => (r.signed !== undefined ? r.signed < 0 : r.kind === 'despesa');
const tolOne = (c) => Math.max(100, Math.round(c * 0.003)); // 1,00 ou 0,3%
const tolPair = (c) => Math.max(300, Math.round(c * 0.0025)); // 3,00 ou 0,25%
const tolIn = (c) => Math.max(500, Math.round(c * 0.02)); // 5,00 ou 2%

// rows: linhas do extrato { uid, date, desc, name, amount(ABS), kind, signed? }. events: eventos do fluxo { key, kind, date, amount(+/-), paid, locked }.
// Evento pago ou `locked` (tem marca manual/automática) também disputa as linhas: se o extrato já é explicado por ele, a linha é consumida e NÃO vira baixa de outro evento
// (sem isso, o Pix de 5.000 da conjunta já baixada casaria com a soma de duas faturas). Casamento com evento travado não é devolvido; par misto travado+livre também não.
// Devolve [{ rowUid, rowDate, rowAmount, rowDesc, keys, diff }]; diff = valor do extrato − soma dos eventos (reais, com sinal).
// `info` (opcional, preenchido): info.dead = Map(uid -> chaves dos eventos candidatos) das linhas AMBÍGUAS; info.explained = Set(uid) das linhas já explicadas por evento pago/travado.
function matchPayments(rows, events, info = null) {
  const used = new Set(); const dead = new Set(); const out = [];
  const kill = (uid, evs) => { dead.add(uid); if (info) info.dead.set(uid, [...new Set([...(info.dead.get(uid) || []), ...evs.map((e) => e.key)])]); };
  const usable = (r) => !IGNORE.test(`${r.name || ''} ${r.desc || ''}`) && r.amount > 0;
  const outRows = rows.filter((r) => isOut(r) && usable(r)), inRows = rows.filter((r) => !isOut(r) && usable(r));
  const lock = (e) => !!(e.paid || e.locked);
  const pay = events.filter((e) => e.amount < 0 && OUT_KINDS.has(e.kind)).map((e) => ({ key: e.key, date: e.date, c: c100(-e.amount), locked: lock(e) }));
  const inc = events.filter((e) => e.amount > 0 && e.kind === 'receita').map((e) => ({ key: e.key, date: e.date, c: c100(e.amount), locked: lock(e) }));
  const free = (e) => !used.has(e.key);
  // uma rodada: cands(row) devolve os conjuntos de eventos compatíveis; só vale o conjunto ÚNICO, e dois extratos disputando o mesmo evento se anulam (salvo um deles exato)
  const round = (list, cands) => {
    const props = [];
    for (const r of list) {
      if (dead.has(r.uid) || used.has('row:' + r.uid)) continue;
      const w = cands(r, c100(r.amount));
      if (w.length > 1) kill(r.uid, w.flatMap((x) => x.evs));
      else if (w.length === 1) props.push({ r, evs: w[0].evs, diff: w[0].diff });
    }
    for (const p of props) {
      const rivals = props.filter((q) => q !== p && q.evs.some((e) => p.evs.includes(e)));
      if (rivals.length && !(p.diff === 0 && rivals.every((q) => q.diff !== 0))) { kill(p.r.uid, [...p.evs, ...rivals.flatMap((q) => q.evs)]); continue; }
      p.evs.forEach((e) => used.add(e.key)); used.add('row:' + p.r.uid);
      if (p.evs.some((e) => e.locked)) { if (info) info.explained.add(p.r.uid); continue; }
      out.push({ rowUid: p.r.uid, rowDate: p.r.date, rowAmount: p.r.amount, rowDesc: [p.r.name, p.r.desc].filter(Boolean).join(' · '), keys: p.evs.map((e) => e.key), diff: r2(p.diff) });
    }
  };
  const win = (r) => pay.filter((e) => free(e) && e.date >= addDays(r.date, -3) && e.date <= addDays(r.date, 25));
  const single = (tol) => (r, rc) => win(r).filter((e) => Math.abs(rc - e.c) <= tol(e.c)).map((e) => ({ evs: [e], diff: rc - e.c }));
  round(outRows, single(() => 0)); // 1) valor exato
  round(outRows, single(tolOne)); // 2) um evento com tolerância
  round(outRows, (r, rc) => { // 3) par de eventos (uma transferência pagando dois compromissos)
    const w = win(r), res = [];
    for (let i = 0; i < w.length; i++) for (let j = i + 1; j < w.length; j++) { const s = w[i].c + w[j].c; if (Math.abs(rc - s) <= tolPair(s)) res.push({ evs: [w[i], w[j]], diff: rc - s }); }
    return res;
  });
  round(inRows, (r, rc) => inc.filter((e) => free(e) && Math.abs(days(e.date, r.date)) <= 5 && Math.abs(rc - e.c) <= tolIn(e.c)).map((e) => ({ evs: [e], diff: rc - e.c })));
  return out.sort((a, b) => (a.rowDate < b.rowDate ? -1 : a.rowDate > b.rowDate ? 1 : 0));
}

// ---------------------------------------------------------------- estados da conciliação (camada sobre o casador puro; Fase 1, item 3.3)
// confirmado   baixa APLICADA sozinha: valor dentro da tolerância + evento único + janela de data + movimento de transferência/pagamento (Pix, TED, boleto...) cujo favorecido NÃO aponta
//              para um terceiro sem relação com o compromisso. Favorecido aceito: (a) o titular (settings.holder_name; só vale se conhecido), (b) texto que combina com o nome do cartão/emissor/financeira
//              do compromisso, (c) nenhum favorecido no texto. Conjunta e receita não passam pelo teste de terceiro (o destino da conjunta é, por natureza, outra pessoa).
// sugerido     plausível mas SEM evidência suficiente (não aplicado): memo cita terceiro sem relação (V06: Pix comum de mesmo valor que a fatura), não é transferência/pagamento,
//              conta de origem diferente da esperada (quando a conta esperada tem saldo próprio) ou pagamento PARCIAL (V08: nunca quita a fatura).
// ambiguo      mais de um compromisso/pagamento compatível (não aplicado).   nao_conciliado   saída/entrada sem candidato (juros, tarifas e aplicações ficam de fora).
// desfeito     o usuário desfez a baixa (lápide: nunca reaplicada).          ignorado         o usuário descartou a linha.
const STOP = new Set(('PIX TED DOC ENVIADO ENVIADA ENVIO RECEBIDO RECEBIDA TRANSFERENCIA TRANSF PAGAMENTO PAGTO PGTO PAG BOLETO DEBITO CREDITO AUTOMATICO CONTA CORRENTE POUPANCA CARTAO FATURA PARA DE DA DO DAS DOS COM SEM EM NO NA '
  + 'EFETUADO EFETUADA REALIZADO AGENDADO ONLINE INTERNET MOBILE BANKING APP QR CODE PARCELA CONTRATO EMPRESTIMO FINANCIAMENTO BANCO BCO LTDA EPP CIA HORA DATA VALOR TOTAL REF').split(' '));
const TRANSFER = /\b(PIX|TED|DOC|TRANSF[A-Z]*|PAGAMENTO|PAGTO|PGTO|PAG|BOLETO|TRIBUTO|DEBITO AUTOMATICO)\b/;
const REFUND = /estorno|devolu|reembolso/i;
const toks = (s) => (L.norm(s || '').replace(/\d{1,2}\/\d{1,2}(\/\d{2,4})?/g, ' ').replace(/\d{1,2}:\d{2}(:\d{2})?/g, ' ').match(/[A-Z]{3,}/g) || []).filter((t) => !STOP.has(t));
// o titular cobre o favorecido do texto? (nome truncado pelo banco conta: "FULANO DE T")
const covers = (holder, t) => { const h = toks(holder); return h.length >= 2 && t.every((x) => h.some((y) => y === x || (x.length >= 3 && y.startsWith(x)))); };
function related(t, text, evs, ctx) {
  const hint = evs.map((e) => (ctx.hint ? ctx.hint(e.key) : '')).join(' '); const h = new Set(toks(hint));
  if (t.some((x) => h.has(x))) return true;
  try { const a = L.brandOf(text), b = L.brandOf(hint); return !!(a && b && a.key === b.key); } catch { return false; }
}
// Decide o estado de um casamento ÚNICO de saída. Determinístico; `evidence` mostra o porquê na tela.
function judge(m, row, evs, ctx) {
  const ev = [m.diff === 0 ? 'valor exato' : `valor com diferença de ${r2(Math.round(Math.abs(m.diff) * 100)).toFixed(2)}`, 'data na janela', 'compromisso único'];
  const text = `${row.name || ''} ${row.desc || ''}`;
  if (!TRANSFER.test(L.norm(text))) return { state: 'sugerido', reason: 'o movimento não parece transferência/pagamento (Pix, TED, boleto)', evidence: ev };
  const t = toks(text); const strict = evs.some((e) => e.kind === 'fatura' || e.kind === 'parcela');
  if (!t.length) ev.push('sem favorecido no texto');
  else if (covers(ctx.holder, t)) ev.push('transferência para o próprio titular');
  else if (related(t, text, evs, ctx)) ev.push('favorecido combina com o compromisso');
  else if (strict) return { state: 'sugerido', reason: `o extrato cita "${t.slice(0, 3).join(' ').toLowerCase()}", sem relação conhecida com o compromisso (valor igual não basta)`, evidence: ev };
  else ev.push('conta conjunta: favorecido não verificado');
  const wrong = evs.find((e) => e.accountId != null && ctx.accountId != null && e.accountId !== ctx.accountId && ctx.anchored && ctx.anchored.has(e.accountId));
  if (wrong) return { state: 'sugerido', reason: 'extrato de outra conta que a esperada para este compromisso', evidence: ev };
  return { state: 'confirmado', reason: ev.join(', '), evidence: ev };
}
// rows/events como em matchPayments; ctx: { holder, accountId, anchored:Set, hint(key), today }. Devolve itens [{ rowUid,rowDate,rowAmount,rowDesc,rowName,kind,keys,diff,state,reason,evidence,cands }].
function analyze(rows, events, ctx = {}) {
  const info = { dead: new Map(), explained: new Set() };
  const matches = matchPayments(rows, events, info);
  const byUid = new Map(rows.map((r) => [r.uid, r])); const byKey = new Map(events.map((e) => [e.key, e]));
  const base = (r) => ({ rowUid: r.uid, rowDate: r.date, rowAmount: r.amount, rowDesc: [r.name, r.desc].filter(Boolean).join(' · '), rowName: r.name || '' });
  const items = [];
  for (const m of matches) {
    const r = byUid.get(m.rowUid); const evs = m.keys.map((k) => byKey.get(k)).filter(Boolean);
    const j = !isOut(r) ? { state: 'confirmado', reason: 'valor dentro de 2%, data em ±5 dias, receita única', evidence: ['valor', 'data', 'receita única'] } : judge(m, r, evs, ctx);
    items.push({ ...base(r), kind: isOut(r) ? 'pagamento' : 'entrada', keys: m.keys, diff: m.diff, cands: [], ...j });
  }
  for (const [uid, keys] of info.dead) { const r = byUid.get(uid); if (r) items.push({ ...base(r), kind: isOut(r) ? 'pagamento' : 'entrada', keys: [], diff: null, state: 'ambiguo', reason: 'mais de um compromisso compatível', evidence: [], cands: keys }); }
  const handled = new Set([...items.map((i) => i.rowUid), ...info.explained]);
  const taken = new Set(items.flatMap((i) => i.keys));
  const from = ctx.today ? addDays(ctx.today, -60) : null;
  for (const r of rows) {
    if (handled.has(r.uid) || IGNORE.test(`${r.name || ''} ${r.desc || ''}`) || !(r.amount > 0)) continue;
    const out = isOut(r); const rc = c100(r.amount);
    if (out && TRANSFER.test(L.norm(`${r.name || ''} ${r.desc || ''}`))) { // pagamento PARCIAL (V08): só sugere, nunca quita; exige candidato único e favorecido que não seja terceiro
      const t = toks(`${r.name || ''} ${r.desc || ''}`);
      const cand = events.filter((e) => e.amount < 0 && OUT_KINDS.has(e.kind) && !e.paid && !e.locked && !taken.has(e.key) && e.date >= addDays(r.date, -3) && e.date <= addDays(r.date, 25))
        .filter((e) => { const c = c100(-e.amount); return rc < c - tolOne(c) && rc >= Math.max(1000, c * 0.2); });
      const c1 = cand.filter((e) => e.kind === 'fatura' || e.kind === 'parcela');
      if (c1.length === 1 && (!t.length || covers(ctx.holder, t) || related(t, `${r.name || ''} ${r.desc || ''}`, [c1[0]], ctx))) {
        const e = c1[0]; items.push({ ...base(r), kind: 'parcial', keys: [e.key], diff: r2(rc - c100(-e.amount)), state: 'sugerido', reason: 'pagamento parcial', evidence: ['valor menor que o compromisso', 'data na janela', 'compromisso único'], cands: [] }); continue;
      }
    }
    if (from && r.date < from) continue; // histórico antigo: não vira pendência
    items.push({ ...base(r), kind: out ? 'pagamento' : 'entrada', keys: [], diff: null, state: 'nao_conciliado', reason: 'sem compromisso compatível', evidence: [], cands: [] });
  }
  return items;
}

const SOFT = new Set(['sugerido', 'ambiguo', 'nao_conciliado']); // estados que a próxima importação pode reavaliar (os demais são decisão ou já aplicados)
// Grava/atualiza um item (idempotente por row_uid). Nunca sobrescreve confirmado, desfeito, ignorado nem linha decidida pelo usuário.
function saveItem(db, it, { file = null, accountId = null } = {}) {
  const ex = db.prepare('SELECT id,state,decided_at FROM recon_items WHERE row_uid=?').get(it.rowUid);
  const info = JSON.stringify({ cands: it.cands || [], evidence: it.evidence || [] });
  if (!ex) { db.prepare("INSERT INTO recon_items(row_uid,file,account_id,row_date,row_amount,row_desc,row_name,kind,keys,state,diff,reason,info,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now','localtime'))")
    .run(it.rowUid, file, accountId, it.rowDate, it.rowAmount, it.rowDesc, it.rowName, it.kind, JSON.stringify(it.keys || []), it.state, it.diff ?? null, it.reason || null, info); return true; }
  if (ex.decided_at || !SOFT.has(ex.state)) return false;
  db.prepare("UPDATE recon_items SET file=?,account_id=?,kind=?,keys=?,state=?,diff=?,reason=?,info=?,at=datetime('now','localtime') WHERE id=?").run(file, accountId, it.kind, JSON.stringify(it.keys || []), it.state, it.diff ?? null, it.reason || null, info, ex.id);
  return true;
}
// Baixas automáticas anteriores à tabela recon_items viram itens (confirmado ou desfeito). Idempotente.
function backfill(db) {
  for (const g of db.prepare('SELECT row_uid, MIN(file) file, MIN(row_date) row_date, MIN(row_amount) row_amount, MIN(row_desc) row_desc, MIN(diff) diff, SUM(CASE WHEN undone=0 THEN 1 ELSE 0 END) live, MIN(at) at, json_group_array(key) ks FROM auto_marks WHERE row_uid IS NOT NULL GROUP BY row_uid').all()) {
    db.prepare("INSERT OR IGNORE INTO recon_items(row_uid,file,row_date,row_amount,row_desc,kind,keys,state,diff,reason,at,decided_at) VALUES(?,?,?,?,?,'pagamento',?,?,?,?,?,?)")
      .run(g.row_uid, g.file, g.row_date, g.row_amount, g.row_desc, g.ks, g.live > 0 ? 'confirmado' : 'desfeito', g.diff, g.live > 0 ? 'baixa automática anterior' : 'baixa desfeita pelo usuário', g.at, g.live > 0 ? null : g.at);
  }
}
// Aplica uma baixa vinda do extrato (automática ou confirmada pelo usuário): marca pago com a data da linha e grava a origem (auto_marks). Devolve as chaves realmente marcadas.
function applyKeys(db, keys, row, { today, file = null, byUser = 0 }) {
  const ok = [];
  for (const key of keys) {
    if (Cash.mark(db, key, { action: 'paid', paid_date: row.date }, today).error) continue;
    db.prepare("UPDATE cash_marks SET source='extrato' WHERE key=?").run(key);
    db.prepare("INSERT OR REPLACE INTO auto_marks(key,file,row_uid,row_date,row_amount,row_desc,diff,at,undone,by_user) VALUES(?,?,?,?,?,?,?,datetime('now','localtime'),0,?)").run(key, file, row.uid, row.date, row.amount, row.desc, row.diff, byUser);
    ok.push(key);
  }
  // Uma linha = uma fatura: a linha vira também o pagamento registrado (valor do extrato, que pode passar da fatura: o excesso fica a conferir, nunca receita).
  // Par de compromissos numa linha só: fica só a marca (não há como dividir o valor com evidência).
  const f = ok.length === 1 && keys.length === 1 ? IP.faturaKey(ok[0]) : null;
  if (f) IP.record(db, { ...f, amount: row.amount, date: row.date, sourceType: 'extrato', sourceRef: row.uid, accountId: row.accountId ?? null, reactivate: !!byUser, note: byUser ? 'baixa confirmada pelo usuário' : 'baixa automática pelo extrato', evidence: [row.desc || ''].filter(Boolean) });
  return ok;
}
const settingOf = (db, k) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : ''; };
// Textos que identificam o compromisso (cartão: nome/emissor/marca; empréstimo: nome/financeira) para o teste de favorecido relacionado.
function hinter(db) {
  const cards = new Map(db.prepare('SELECT id,name,issuer,brand,match FROM cards').all().map((c) => [String(c.id), `${c.name} ${c.issuer} ${c.brand} ${c.match}`]));
  const loans = new Map(db.prepare('SELECT id,name,lender FROM loans').all().map((l) => [String(l.id), `${l.name} ${l.lender}`]));
  return (key) => { const m = /^(fatura|parcela):(\d+)/.exec(key); return m ? (m[1] === 'fatura' ? cards : loans).get(m[2]) || '' : ''; };
}

// Lê os eventos do fluxo, descarta os já pagos ou com QUALQUER marca (manual, "ainda não paguei", baixa automática desfeita) e classifica cada linha do extrato (estados acima).
// Só `confirmado` baixa; o resto fica em recon_items para a central de revisão. Devolve as baixas aplicadas (como antes); `.items` (não enumerável) traz todos os itens da rodada.
function applyReconcile(db, parsed, { today = Loans.todayISO(), file = null, accountId = null } = {}) {
  const input = Cash.collect(db, { today, flow: [] });
  if (!input.anchors.length) return [];
  backfill(db);
  const touched = new Set([...db.prepare('SELECT key FROM cash_marks').all(), ...db.prepare('SELECT key FROM auto_marks').all()].map((r) => r.key));
  const events = input.events.map((e) => ({ ...e, locked: touched.has(e.key) }));
  const label = new Map(input.events.map((e) => [e.key, e.label]));
  const seen = new Set([...db.prepare('SELECT row_uid FROM auto_marks').all(), ...db.prepare("SELECT row_uid FROM recon_items WHERE decided_at IS NOT NULL OR state NOT IN ('sugerido','ambiguo','nao_conciliado')").all()].map((r) => r.row_uid));
  const rows = (parsed.rows || []).filter((r) => !seen.has(r.uid));
  const ctx = { holder: settingOf(db, 'holder_name'), accountId, anchored: new Set(input.anchors.map((a) => a.accountId)), hint: hinter(db), today };
  const items = analyze(rows, events, ctx);
  // estorno (V08): entrada com "estorno/devolução" de valor igual a uma baixa automática recente -> sugere reabrir o compromisso (não aplica)
  for (const it of items) {
    if (it.state !== 'nao_conciliado' || it.kind !== 'entrada' || !REFUND.test(it.rowDesc)) continue;
    const gs = new Map(); for (const a of db.prepare('SELECT key,row_uid,row_date,row_amount FROM auto_marks WHERE undone=0').all()) { if (Math.abs(a.row_amount - it.rowAmount) < 0.005 && a.row_date <= it.rowDate && days(it.rowDate, a.row_date) <= 60) { if (!gs.has(a.row_uid)) gs.set(a.row_uid, []); gs.get(a.row_uid).push(a.key); } }
    if (gs.size === 1) { Object.assign(it, { kind: 'estorno', keys: [...gs.values()][0], state: 'sugerido', reason: 'possível estorno de um pagamento já baixado: reabrir o compromisso', evidence: ['valor igual ao pagamento baixado', 'texto de estorno'] }); }
  }
  const done = [];
  inTx(db, () => {
    for (const it of items) {
      if (it.state === 'confirmado') {
        const ok = applyKeys(db, it.keys, { uid: it.rowUid, date: it.rowDate, amount: it.rowAmount, desc: it.rowDesc, diff: it.diff, accountId }, { today, file });
        if (!ok.length) { it.state = 'sugerido'; it.reason = 'não foi possível marcar o compromisso como pago'; it.keys = []; } else { it.keys = ok; done.push({ rowUid: it.rowUid, rowDate: it.rowDate, rowAmount: it.rowAmount, rowDesc: it.rowDesc, keys: ok, diff: it.diff, labels: ok.map((k) => label.get(k) || k) }); }
      }
      saveItem(db, it, { file, accountId });
    }
  });
  Object.defineProperty(done, 'items', { value: items, enumerable: false });
  return done;
}

module.exports = { matchPayments, analyze, applyReconcile, applyKeys, saveItem, backfill, hinter, IGNORE, SOFT };
