#!/usr/bin/env node
'use strict';
// Homologação numa CÓPIA do banco (G1/T13). Nada aqui escreve no banco de origem.
//   copiar  <origem.sqlite> <destino.sqlite>        cópia consistente (VACUUM INTO) + integrity_check + foreign_key_check na cópia; recusa destino existente ou igual à origem
//   retrato <db.sqlite> <saida.json> [--hoje AAAA-MM-DD]   retrato SOMENTE LEITURA, só agregados (ids internos, centavos; sem nomes nem descrições)
//   comparar <antes.json> <depois.json> [--permitir <prefixo>]... [--estrito]   diferenças; sai com 1 se algum valor em centavos mudou sem ser permitido
// Ver docs/HOMOLOGACAO_BASE_REAL.md.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const B = require('../backup');
const Clock = require('../clock');
const M = require('../money');

const msg = (e) => String((e && e.message) || e);
const qs = (s) => String(s).replace(/'/g, "''");
const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;
const same = (a, b) => { const x = path.resolve(a); const y = path.resolve(b); return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y; };

// ---------- copiar ----------
function copiar(origem, destino) {
  if (!origem || !destino) return { ok: false, error: 'Informe origem e destino.' };
  if (!fs.existsSync(origem) || !fs.statSync(origem).isFile()) return { ok: false, error: 'Banco de origem não encontrado.' };
  if (same(origem, destino)) return { ok: false, error: 'Destino igual à origem: recusado.' };
  if (fs.existsSync(destino)) return { ok: false, error: 'O destino já existe: recusado (nunca sobrescreve).' };
  fs.mkdirSync(path.dirname(path.resolve(destino)), { recursive: true });
  const tmp = `${path.resolve(destino)}.tmp`;
  try { fs.rmSync(tmp, { force: true }); } catch { /* sem resto */ }
  let src;
  try {
    src = new DatabaseSync(origem, { readOnly: true }); // a origem só é lida
    src.exec(`VACUUM INTO '${qs(path.resolve(tmp))}'`);
  } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nada */ } return { ok: false, error: `Cópia falhou: ${msg(e)}` }; } finally { try { if (src) src.close(); } catch { /* fechado */ } }
  const c = B.checkFile(tmp, { lenient: true }); // integrity_check; lenient: homologa também banco de esquema anterior ao da versão atual
  if (!c.ok) { try { fs.rmSync(tmp, { force: true }); } catch { /* nada */ } return { ok: false, error: c.error }; }
  let fk = 0; let cp;
  try { cp = new DatabaseSync(tmp, { readOnly: true }); fk = cp.prepare('PRAGMA foreign_key_check').all().length; } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nada */ } return { ok: false, error: `foreign_key_check falhou: ${msg(e)}` }; } finally { try { if (cp) cp.close(); } catch { /* fechado */ } }
  fs.renameSync(tmp, destino);
  return { ok: true, destino: path.resolve(destino), bytes: fs.statSync(destino).size, userVersion: c.version, fkViolacoes: fk };
}

// ---------- retrato ----------
const hasTable = (db, n) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?").get(n);
const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);

function retrato(dbFile, { hoje = null } = {}) {
  const prev = Clock.isFixed() ? Clock.todayISO() : null;
  if (hoje) Clock.setToday(hoje);
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const R = { versao: 1, hoje: Clock.todayISO(), user_version: db.prepare('PRAGMA user_version').get().user_version, avisos: [] };
    // contagem de linhas por tabela
    R.tabelas = {};
    for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) R.tabelas[t.name] = db.prepare(`SELECT COUNT(*) n FROM ${ident(t.name)}`).get().n;
    // saldo oficial (âncora) mais recente por conta
    R.contas = {};
    if (hasTable(db, 'account_balances')) {
      for (const r of db.prepare('SELECT b.account_id id, b.date, b.balance FROM account_balances b WHERE b.date=(SELECT MAX(date) FROM account_balances WHERE account_id=b.account_id) ORDER BY b.account_id').all()) R.contas[`conta:${r.id}`] = { ancora_data: r.date, ancora_saldo_cents: M.toCents(r.balance) };
    }
    // recon_items por estado, invoice_payments por status
    R.recon = {}; R.pagamentos = {};
    if (hasTable(db, 'recon_items')) for (const r of db.prepare('SELECT state, COUNT(*) n FROM recon_items GROUP BY state ORDER BY state').all()) R.recon[r.state] = r.n;
    if (hasTable(db, 'invoice_payments')) for (const r of db.prepare('SELECT status, COUNT(*) n FROM invoice_payments GROUP BY status ORDER BY status').all()) R.pagamentos[r.status] = r.n;
    // faturas por cartão x mês (mesma função do resumo da tela) e fluxo de caixa
    R.cartoes = {}; R.fluxo = null;
    try {
      const Q = require('../queries'); const Cash = require('../cashflow');
      const meses = db.prepare('SELECT DISTINCT card_id c, month m FROM tx WHERE card_id IS NOT NULL AND month IS NOT NULL ORDER BY card_id, month').all().map((r) => `${r.c}|${r.m}`);
      if (hasTable(db, 'invoice_payments')) for (const r of db.prepare('SELECT DISTINCT card_id c, invoice_month m FROM invoice_payments WHERE card_id IS NOT NULL AND invoice_month IS NOT NULL').all()) meses.push(`${r.c}|${r.m}`);
      const porMes = new Map();
      for (const k of [...new Set(meses)].sort()) { const [c, m] = k.split('|'); if (!porMes.has(m)) porMes.set(m, new Set()); porMes.get(m).add(Number(c)); }
      for (const [m, cards] of [...porMes].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const S = Q.summary(db, m, null, { noPattern: true, noNext: true });
        for (const c of S.byCard) {
          if (c.id === null || !cards.has(c.id)) continue;
          R.cartoes[`cartao:${c.id}|${m}`] = { bruto_cents: M.toCents(c.total), aplicado_cents: M.toCents(c.payment.applied), restante_cents: M.toCents(c.payment.residual), excesso_cents: M.toCents(c.payment.excess), status: c.payment.status };
        }
      }
      const f = Cash.compute(db, { today: R.hoje, withPattern: false });
      if (f.hasAnchor) {
        R.fluxo = { saldo_inicial_cents: M.toCents(f.openingBalance), data_fim: f.endDate, saldo_final_cents: M.toCents(f.daily.length ? f.daily[f.daily.length - 1].balance : f.openingBalance), minimo_cents: f.min ? M.toCents(f.min.balance) : null, meses: {} };
        for (const b of f.byMonth) R.fluxo.meses[b.month] = { abertura_cents: M.toCents(b.opening), fechamento_cents: M.toCents(b.closing) };
      } else R.avisos.push('sem âncora: fluxo de caixa não calculado');
    } catch (e) { R.avisos.push(`faturas/fluxo não calculados (esquema antigo ou incompleto?): ${msg(e).slice(0, 120)}`); }
    return sortKeys(R);
  } finally { try { db.close(); } catch { /* fechado */ } Clock.setToday(prev); }
}

// ---------- comparar ----------
function flat(o, p = '', out = {}) {
  for (const [k, v] of Object.entries(o || {})) { const key = p ? `${p}.${k}` : k; if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, key, out); else out[key] = v; }
  return out;
}
const isMoney = (k) => /_cents$/.test(k);
function comparar(antes, depois, { permitir = [], estrito = false } = {}) {
  const a = flat(antes); const b = flat(depois); const diffs = [];
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (k === 'hoje' || k === 'avisos') continue;
    if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
    const dinheiro = isMoney(k); const ok = permitir.some((p) => k.startsWith(p));
    const delta = typeof a[k] === 'number' && typeof b[k] === 'number' ? b[k] - a[k] : null;
    diffs.push({ chave: k, antes: a[k] ?? null, depois: b[k] ?? null, delta, dinheiro, permitido: ok, inesperado: !ok && (dinheiro || estrito) });
  }
  return { diffs, inesperados: diffs.filter((d) => d.inesperado).length, ok: !diffs.some((d) => d.inesperado) };
}

// ---------- CLI ----------
function main(argv) {
  const [cmd, ...rest] = argv; const pos = []; const permitir = []; let estrito = false; let hoje = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--permitir') permitir.push(rest[++i]); else if (rest[i] === '--estrito') estrito = true; else if (rest[i] === '--hoje') hoje = rest[++i]; else pos.push(rest[i]);
  }
  const uso = 'Uso:\n  homologar copiar <origem.sqlite> <destino.sqlite>\n  homologar retrato <db.sqlite> <saida.json> [--hoje AAAA-MM-DD]\n  homologar comparar <antes.json> <depois.json> [--permitir <prefixo>]... [--estrito]';
  if (cmd === 'copiar' && pos.length === 2) {
    const r = copiar(pos[0], pos[1]); if (!r.ok) { console.error(`Recusado: ${r.error}`); return 1; }
    console.log(`Cópia criada: ${r.destino} (${r.bytes} bytes, esquema ${r.userVersion}). integrity_check ok; foreign_key_check: ${r.fkViolacoes} violação(ões).`); return 0;
  }
  if (cmd === 'retrato' && pos.length === 2) {
    if (fs.existsSync(pos[1])) { console.error('A saída já existe: recusado (apague ou escolha outro nome).'); return 1; }
    let r; try { r = retrato(pos[0], { hoje }); } catch (e) { console.error(`Retrato falhou: ${msg(e)}`); return 1; }
    fs.mkdirSync(path.dirname(path.resolve(pos[1])), { recursive: true }); fs.writeFileSync(pos[1], JSON.stringify(r, null, 1), { mode: 0o600 });
    console.log(`Retrato gravado em ${path.resolve(pos[1])} (esquema ${r.user_version}; ${Object.keys(r.cartoes).length} fatura(s); ${r.avisos.length} aviso(s)).`); return 0;
  }
  if (cmd === 'comparar' && pos.length === 2) {
    let x; let y; try { x = JSON.parse(fs.readFileSync(pos[0], 'utf8')); y = JSON.parse(fs.readFileSync(pos[1], 'utf8')); } catch (e) { console.error(`Não foi possível ler os retratos: ${msg(e)}`); return 1; }
    const r = comparar(x, y, { permitir, estrito });
    if (!r.diffs.length) console.log('Sem diferenças.');
    for (const d of r.diffs) console.log(`${d.inesperado ? 'INESPERADO' : d.permitido ? 'permitido ' : 'informativo'} ${d.chave}: ${d.antes} -> ${d.depois}${d.delta !== null ? ` (${d.delta > 0 ? '+' : ''}${d.delta})` : ''}`);
    console.log(r.ok ? 'Resultado: OK (nenhuma mudança de valor inesperada).' : `Resultado: FALHOU (${r.inesperados} mudança(s) inesperada(s)).`);
    return r.ok ? 0 : 1;
  }
  console.error(uso); return 2;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { copiar, retrato, comparar, flat, main };
