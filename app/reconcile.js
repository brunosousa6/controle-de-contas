'use strict';
// Conciliação do extrato de conta corrente (OFX) com os compromissos projetados do fluxo de caixa. O usuário costuma pagar ANTES do vencimento
// (ex.: fatura de 09/12 paga em 04/12) e o novo saldo informado já reflete isso: sem baixa, o evento futuro seria descontado duas vezes.
// `matchPayments` é puro (sem banco). `applyReconcile` marca como pago o que casa de forma ÚNICA; na dúvida (ambíguo) não marca.
// Nunca sobrescreve marca manual; o "Desfazer" de uma baixa automática vira lápide (auto_marks.undone) e não é reaplicado.
const Loans = require('./loans');
const Cash = require('./cashflow');
const { inTx } = require('./db');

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
function matchPayments(rows, events) {
  const used = new Set(); const dead = new Set(); const out = [];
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
      if (w.length > 1) dead.add(r.uid);
      else if (w.length === 1) props.push({ r, evs: w[0].evs, diff: w[0].diff });
    }
    for (const p of props) {
      const rivals = props.filter((q) => q !== p && q.evs.some((e) => p.evs.includes(e)));
      if (rivals.length && !(p.diff === 0 && rivals.every((q) => q.diff !== 0))) { dead.add(p.r.uid); continue; }
      p.evs.forEach((e) => used.add(e.key)); used.add('row:' + p.r.uid);
      if (p.evs.some((e) => e.locked)) continue;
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

// Lê os eventos do fluxo, descarta os já pagos ou com QUALQUER marca (manual, "ainda não paguei", baixa automática desfeita) e baixa o que casa.
function applyReconcile(db, parsed, { today = Loans.todayISO(), file = null } = {}) {
  const input = Cash.collect(db, { today, flow: [] });
  if (!input.anchors.length) return [];
  const touched = new Set([...db.prepare('SELECT key FROM cash_marks').all(), ...db.prepare('SELECT key FROM auto_marks').all()].map((r) => r.key));
  const events = input.events.map((e) => ({ ...e, locked: touched.has(e.key) }));
  const label = new Map(input.events.map((e) => [e.key, e.label]));
  const seen = new Set(db.prepare('SELECT row_uid FROM auto_marks').all().map((r) => r.row_uid));
  const matches = matchPayments((parsed.rows || []).filter((r) => !seen.has(r.uid)), events);
  const done = [];
  inTx(db, () => {
    for (const m of matches) {
      const ok = [];
      for (const key of m.keys) {
        if (Cash.mark(db, key, { action: 'paid', paid_date: m.rowDate }, today).error) continue;
        db.prepare("UPDATE cash_marks SET source='extrato' WHERE key=?").run(key);
        db.prepare("INSERT OR REPLACE INTO auto_marks(key,file,row_uid,row_date,row_amount,row_desc,diff,at,undone) VALUES(?,?,?,?,?,?,?,datetime('now','localtime'),0)").run(key, file, m.rowUid, m.rowDate, m.rowAmount, m.rowDesc, m.diff);
        ok.push(key);
      }
      if (ok.length) done.push({ ...m, keys: ok, labels: ok.map((k) => label.get(k) || k) });
    }
  });
  return done;
}

module.exports = { matchPayments, applyReconcile, IGNORE };
