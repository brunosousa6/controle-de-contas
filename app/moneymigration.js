'use strict';
// Auditoria de paridade e ENSAIO (dry-run) da migração REAL -> INTEGER centavos (Fase 1, 3.4). A conversão física NÃO é feita aqui: ver docs/DECISOES_TECNICAS.md.
// Tudo devolve só CONTAGENS e DIFERENÇAS EM CENTAVOS por tabela/coluna/mês; nunca valores nem descrições (pode rodar sobre o banco real).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const M = require('./money');

// Expressão SQL do "mês" de cada tabela (agrupa os totais antigos x novos); tabelas sem data ficam em um único grupo '(total)'.
const MONTH_EXPR = {
  tx: 'month', imports: 'month', loan_payments: 'substr(due_date,1,7)', account_balances: 'substr(date,1,7)',
  incomes: "COALESCE(substr(date,1,7), start_month)", recon_items: 'substr(row_date,1,7)', auto_marks: 'substr(row_date,1,7)',
};
const hasTable = (db, t) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?").get(t);
const columnsOf = (db, t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));

// Percorre as colunas monetárias existentes: cb(tabela, coluna, linhas[{v, m, kind?}]). Para tx entrega também o sinal (estorno = -1) no campo s.
function* monetaryRows(db) {
  for (const [t, cols] of Object.entries(M.MONEY_COLUMNS)) {
    if (!hasTable(db, t)) continue;
    const have = columnsOf(db, t);
    for (const c of cols) {
      if (!have.has(c)) continue;
      const mexp = MONTH_EXPR[t] && (t !== 'incomes' || (have.has('date') && have.has('start_month'))) ? MONTH_EXPR[t] : "'(total)'";
      const sign = t === 'tx' && have.has('kind') ? "CASE WHEN kind='estorno' THEN -1 ELSE 1 END" : '1';
      yield { t, c, rows: db.prepare(`SELECT ${c} AS v, ${mexp} AS m, ${sign} AS s FROM ${t} ORDER BY rowid`).all() };
    }
  }
}

// Compara, por mês, a soma em ponto flutuante (como o código antigo somava; convertida a centavos pela política) com a soma em centavos inteiros.
function compareMonths(rows, signed = false) {
  const f = new Map(); const c = new Map();
  for (const r of rows) {
    if (typeof r.v !== 'number' || !Number.isFinite(r.v)) continue;
    const k = r.m ?? '(sem mês)'; const sg = signed ? r.s : 1;
    f.set(k, (f.get(k) || 0) + sg * r.v); c.set(k, (c.get(k) || 0) + sg * M.toCents(r.v));
  }
  let diffMonths = 0, maxAbs = 0, net = 0;
  for (const [k, fs_] of f) { const d = M.toCents(fs_) - c.get(k); if (d !== 0) { diffMonths++; net += d; maxAbs = Math.max(maxAbs, Math.abs(d)); } }
  return { months: f.size, diffMonths, maxAbsDiffCents: maxAbs, netDiffCents: net };
}

// Auditoria somente leitura. Devolve { columns:[...], tables:{...}, summary:{...} }; nenhuma linha/valor individual aparece no resultado.
function auditDb(db) {
  const columns = []; const tables = {};
  for (const { t, c, rows } of monetaryRows(db)) {
    let nulls = 0, nonNumeric = 0, noisy = 0, maxNoise = 0, n = 0;
    for (const r of rows) {
      if (r.v === null || r.v === undefined) { nulls++; continue; }
      if (typeof r.v !== 'number' || !Number.isFinite(r.v)) { nonNumeric++; continue; }
      n++; const z = M.centsNoise(r.v); if (z > M.NOISE_EPS) { noisy++; maxNoise = Math.max(maxNoise, z); }
    }
    const cmp = compareMonths(rows);
    columns.push({ table: t, column: c, rows: rows.length, values: n, nulls, nonNumeric, noisy, maxNoiseCents: Number(maxNoise.toFixed(6)), ...cmp });
    const tb = tables[t] || (tables[t] = { rows: rows.length, noisy: 0, nonNumeric: 0, diffMonths: 0, months: 0, maxAbsDiffCents: 0 });
    tb.noisy += noisy; tb.nonNumeric += nonNumeric; tb.diffMonths += cmp.diffMonths; tb.months += cmp.months; tb.maxAbsDiffCents = Math.max(tb.maxAbsDiffCents, cmp.maxAbsDiffCents);
  }
  // O agregado real do app: tx com sinal (estorno abate), por mês.
  if (tables.tx) { const r = [...monetaryRows(db)].find((x) => x.t === 'tx' && x.c === 'amount'); tables.tx.signed = r ? compareMonths(r.rows, true) : null; }
  const total = (k) => columns.reduce((a, x) => a + x[k], 0);
  const summary = { columns: columns.length, noisy: total('noisy'), nonNumeric: total('nonNumeric'), diffMonths: total('diffMonths') + (tables.tx && tables.tx.signed ? tables.tx.signed.diffMonths : 0) };
  summary.parity = summary.noisy === 0 && summary.nonNumeric === 0 && summary.diffMonths === 0;
  return { columns, tables, summary };
}

// ENSAIO da migração: converte numa CÓPIA (VACUUM INTO em pasta temporária, apagada no `finally`), adicionando <coluna>_c INTEGER preenchida por toCents (a mesma política do app),
// e confere por tabela/mês: soma antiga (ponto flutuante -> centavos) == SUM(<coluna>_c), e ida e volta fromCents(c) === round2(v) linha a linha. O banco de origem nunca é alterado.
// Devolve só contagens/diferenças em centavos. ok = paridade total; clean = ok e nenhum valor com ruído (critério para executar a migração de verdade).
function dryRunCentsMigration(src, { tmpDir = os.tmpdir() } = {}) {
  const dir = fs.mkdtempSync(path.join(tmpDir, 'contas-dryrun-')); const file = path.join(dir, 'copia.sqlite');
  let cp = null;
  try {
    src.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    cp = new DatabaseSync(file);
    const out = { tables: {}, ok: true, clean: true, converted: 0 };
    cp.exec('BEGIN');
    for (const { t, c, rows } of [...monetaryRows(cp)]) {
      const col = `${c}_c`;
      cp.exec(`ALTER TABLE ${t} ADD COLUMN ${col} INTEGER`);
      const ids = cp.prepare(`SELECT rowid AS id, ${c} AS v FROM ${t} ORDER BY rowid`).all();
      const up = cp.prepare(`UPDATE ${t} SET ${col}=? WHERE rowid=?`);
      let noisy = 0, roundtrip = 0, nonNumeric = 0;
      for (const r of ids) {
        if (r.v === null || r.v === undefined) continue;
        if (typeof r.v !== 'number' || !Number.isFinite(r.v)) { nonNumeric++; continue; }
        const cc = M.toCents(r.v); up.run(cc, r.id); out.converted++;
        if (M.isNoisy(r.v)) noisy++;
        if (M.fromCents(cc) !== M.round2(r.v)) roundtrip++;
      }
      // soma por mês: antiga (float -> centavos) x nova (SUM da coluna inteira)
      const mexp = MONTH_EXPR[t] && (t !== 'incomes' || (columnsOf(cp, t).has('date') && columnsOf(cp, t).has('start_month'))) ? MONTH_EXPR[t] : "'(total)'";
      const newByM = new Map(cp.prepare(`SELECT ${mexp} AS m, SUM(${col}) AS s FROM ${t} WHERE ${col} IS NOT NULL GROUP BY m`).all().map((x) => [x.m ?? '(sem mês)', Number(x.s)]));
      const f = new Map();
      for (const r of rows) if (typeof r.v === 'number' && Number.isFinite(r.v)) { const k = r.m ?? '(sem mês)'; f.set(k, (f.get(k) || 0) + r.v); }
      let diffMonths = 0, maxAbs = 0;
      for (const [k, v] of f) { const d = M.toCents(v) - (newByM.get(k) || 0); if (d !== 0) { diffMonths++; maxAbs = Math.max(maxAbs, Math.abs(d)); } }
      const tb = out.tables[t] || (out.tables[t] = { columns: 0, noisy: 0, nonNumeric: 0, roundtripMismatch: 0, diffMonths: 0, maxAbsDiffCents: 0 });
      tb.columns++; tb.noisy += noisy; tb.nonNumeric += nonNumeric; tb.roundtripMismatch += roundtrip; tb.diffMonths += diffMonths; tb.maxAbsDiffCents = Math.max(tb.maxAbsDiffCents, maxAbs);
    }
    cp.exec('ROLLBACK'); // a cópia é descartável; nada precisa ficar gravado nela
    for (const tb of Object.values(out.tables)) {
      if (tb.diffMonths || tb.roundtripMismatch) out.ok = false;
      if (tb.noisy || tb.nonNumeric || tb.diffMonths || tb.roundtripMismatch) out.clean = false;
    }
    return out;
  } finally {
    try { if (cp) cp.close(); } catch { /* já fechada */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { auditDb, dryRunCentsMigration, compareMonths, MONTH_EXPR };
