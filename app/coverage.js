'use strict';
// Cobertura e saldos do ledger de movimentos bancários (G2/T24, docs/G2_LEDGER_BANCARIO.md, "Cobertura e saldos").
// VERIFICAÇÃO, não fonte do fluxo: nada aqui escreve em banco nem alimenta summary/cards/cashflow. Pendência é sempre visível; nunca há correção automática.
//
// Convenção da âncora: account_balances.date é o DTASOF do extrato (saldo contábil), tratado como saldo AO FIM daquele dia, isto é, já contém os movimentos do dia.
// Logo, entre duas âncoras consecutivas (d1 < d2), os movimentos que explicam a mudança são os do intervalo (d1, d2] (exclui o dia d1, inclui o dia d2):
//     âncora(d1) + Σ movimentos(d1 < data <= d2, status <> 'ignorado') = âncora(d2)   (tolerância de 1 centavo)
// O importador grava a âncora com a data do extrato (importer.js/importBank, limitada a "hoje"); âncora 'manual' segue a mesma convenção.
//
// Estados de cada intervalo (e da conta = o pior deles):
//   completa      a conta fecha (|diferença| <= 1 centavo)
//   divergente    há movimentos cobrindo o período e a conta NÃO fecha: diff_cents mostra a diferença exata (pendência visível)
//   parcial       a conta não fecha E os arquivos importados não cobrem o período inteiro (início/fim/buraco maior que COV_GAP_DAYS): falta extrato
//   sem_cobertura nenhum movimento no intervalo (ou menos de 2 âncoras): desconhecido, nunca tratado como zero (diff_cents = null)
const M = require('./money');

const TOLERANCE_CENTS = 1;
const COV_GAP_DAYS = 5; // um extrato começa no 1º lançamento e termina no último (fim de semana/feriado): folga para não acusar buraco à toa
const RANK = { completa: 0, sem_cobertura: 1, parcial: 2, divergente: 3 };
const STATUSES = Object.keys(RANK);
const tableExists = (db, n) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?").get(n);
const dayNum = (d) => Math.round(Date.parse(`${d}T00:00:00Z`) / 864e5);
const worst = (list) => list.reduce((w, s) => (RANK[s] > RANK[w] ? s : w), 'completa');

// Faixas de datas dos arquivos que têm movimentos da conta, fundidas quando o buraco entre elas cabe na folga.
function mergedRanges(files) {
  const rs = files.map((f) => [dayNum(f.min), dayNum(f.max)]).sort((a, b) => a[0] - b[0]); const out = [];
  for (const r of rs) { const l = out[out.length - 1]; if (l && r[0] <= l[1] + COV_GAP_DAYS + 1) l[1] = Math.max(l[1], r[1]); else out.push([...r]); }
  return out;
}
// O intervalo (from, to] está coberto se alguma faixa fundida alcança o começo (from+1) e o fim (to) dentro da folga.
const covered = (ranges, from, to) => ranges.some((r) => r[0] <= dayNum(from) + 1 + COV_GAP_DAYS && r[1] >= dayNum(to) - COV_GAP_DAYS);

function accountCoverage(db, acc, has) {
  const anchors = db.prepare('SELECT date,balance FROM account_balances WHERE account_id=? ORDER BY date,id').all(acc.id).map((a) => ({ date: a.date, cents: M.toCents(a.balance) }));
  const movs = has ? db.prepare("SELECT date,amount_cents c FROM bank_movements WHERE account_id=? AND status<>'ignorado' ORDER BY date,id").all(acc.id) : [];
  const range = has ? db.prepare('SELECT MIN(date) a, MAX(date) b, COUNT(*) n FROM bank_movements WHERE account_id=?').get(acc.id) : { a: null, b: null, n: 0 };
  const files = has ? db.prepare(`SELECT s.file, MIN(m.date) min, MAX(m.date) max, COUNT(*) n FROM bank_movement_sources s JOIN bank_movements m ON m.id=s.movement_id
    WHERE m.account_id=? GROUP BY s.file`).all(acc.id).map((f) => ({ file: f.file, min: f.min, max: f.max, n: f.n })) : [];
  // arquivos de extrato da conta sem nenhum movimento gravado (ainda não reprocessados ou vazios): cobertura desconhecida
  const known = new Set(files.map((f) => f.file));
  const empty = tableExists(db, 'imports') ? db.prepare('SELECT file FROM imports WHERE account_id=? AND card_id IS NULL ORDER BY file').all(acc.id).map((r) => r.file).filter((f) => !known.has(f)) : [];
  const ranges = mergedRanges(files);
  const intervals = []; const alerts = [];
  for (let i = 0; i + 1 < anchors.length; i++) {
    const a = anchors[i], b = anchors[i + 1];
    const inside = movs.filter((m) => m.date > a.date && m.date <= b.date); const sum = inside.reduce((s, m) => s + m.c, 0);
    const iv = { from: a.date, to: b.date, anchor_from_cents: a.cents, anchor_to_cents: b.cents, anchor_change_cents: b.cents - a.cents, movements_cents: inside.length ? sum : null, movement_count: inside.length, diff_cents: null, status: 'sem_cobertura' };
    if (inside.length) {
      iv.diff_cents = b.cents - a.cents - sum;
      iv.status = Math.abs(iv.diff_cents) <= TOLERANCE_CENTS ? 'completa' : covered(ranges, a.date, b.date) ? 'divergente' : 'parcial';
    }
    intervals.push(iv);
    if (iv.status === 'divergente') alerts.push({ code: 'divergente', from: iv.from, to: iv.to, diff_cents: iv.diff_cents, message: `Os movimentos de ${iv.from} a ${iv.to} não fecham com os saldos informados (diferença registrada). Confira lançamentos ignorados ou extratos incompletos.` });
    else if (iv.status === 'parcial') alerts.push({ code: 'parcial', from: iv.from, to: iv.to, diff_cents: iv.diff_cents, message: `Os extratos importados não cobrem todo o período de ${iv.from} a ${iv.to}: falta importar extrato.` });
    else if (iv.status === 'sem_cobertura') alerts.push({ code: 'sem_cobertura', from: iv.from, to: iv.to, diff_cents: null, message: `Nenhum movimento importado entre ${iv.from} e ${iv.to}: cobertura desconhecida (não é zero).` });
  }
  if (anchors.length < 2) alerts.push({ code: 'ancoras_insuficientes', from: null, to: null, diff_cents: null, message: 'São necessários ao menos dois saldos (âncoras) para verificar a cobertura.' });
  if (empty.length) alerts.push({ code: 'arquivo_sem_movimentos', from: null, to: null, diff_cents: null, files: empty, message: `${empty.length} arquivo(s) de extrato sem movimentos no ledger: reprocesse os extratos.` });
  const first = anchors.length ? anchors[0].date : null, last = anchors.length ? anchors[anchors.length - 1].date : null;
  const outside = first ? movs.filter((m) => m.date <= first || m.date > last).length : movs.length; // movimentos que nenhum par de âncoras verifica
  const status = intervals.length ? worst(intervals.map((x) => x.status)) : 'sem_cobertura';
  return {
    account_id: acc.id, account_name: acc.name, status, anchors: anchors.length, latest_anchor_date: last, latest_anchor_cents: anchors.length ? anchors[anchors.length - 1].cents : null,
    movement_count: range.n, movement_range: range.n ? { from: range.a, to: range.b } : null, unverified_movements: outside,
    files: files.map((f) => ({ file: f.file, from: f.min, to: f.max, movements: f.n })), files_without_movements: empty,
    counts: Object.fromEntries(STATUSES.map((s) => [s, intervals.filter((x) => x.status === s).length])),
    intervals: intervals.slice(-36), intervals_total: intervals.length, alerts: alerts.slice(0, 40),
  };
}

// Cobertura de todas as contas (ou de uma). Só leitura.
function compute(db, { accountId = null } = {}) {
  const has = tableExists(db, 'bank_movements') && tableExists(db, 'bank_movement_sources');
  const accs = db.prepare('SELECT id,name FROM accounts' + (accountId != null ? ' WHERE id=?' : '') + ' ORDER BY id').all(...(accountId != null ? [Number(accountId)] : []));
  const items = accs.map((a) => accountCoverage(db, a, has));
  return { tolerance_cents: TOLERANCE_CENTS, status: items.length ? worst(items.map((x) => x.status)) : 'sem_cobertura', accounts: items };
}

module.exports = { compute, accountCoverage, TOLERANCE_CENTS, COV_GAP_DAYS, STATUSES };
