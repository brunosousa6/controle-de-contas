#!/usr/bin/env node
'use strict';
// Auditoria de valores monetários (Fase 1, 3.4): SOMENTE LEITURA. Uso:
//   DB_PATH=<caminho do .sqlite> node scripts/money-audit.js [--dry-run] [--strict]
//   node scripts/money-audit.js <caminho do .sqlite> [--dry-run] [--strict]
// Imprime só CONTAGENS e DIFERENÇAS EM CENTAVOS por tabela/coluna; nunca valores nem descrições.
//  - ruído = valor que não é exatamente representável em 2 casas (|v*100 - round(v*100)| > 1e-6);
//  - paridade = soma em ponto flutuante (jeito antigo) == soma em centavos inteiros, por tabela e mês;
//  - --dry-run: também converte uma CÓPIA temporária (apagada ao final) para centavos inteiros e confere totais; o banco de origem nunca é alterado;
//  - --strict: sai com código 3 se houver ruído, valor não numérico ou diferença (para uso em verificação).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { auditDb, dryRunCentsMigration } = require('../moneymigration');

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--')) || process.env.DB_PATH;
if (!file) { console.error('Informe o banco: DB_PATH=<arquivo.sqlite> node scripts/money-audit.js'); process.exit(1); }
const full = path.resolve(file);
if (!fs.existsSync(full)) { console.error('Arquivo de banco não encontrado (nada foi criado).'); process.exit(1); }

const db = new DatabaseSync(full, { readOnly: true }); // nunca openDb/migrate: não grava nada
let code = 0;
try {
  const a = auditDb(db);
  console.log('AUDITORIA DE VALORES MONETÁRIOS (somente contagens; nenhum valor é exibido)');
  console.log('tabela.coluna | linhas | nulos | não numéricos | com ruído | meses | meses com diferença | dif. máx (cent) | dif. líquida (cent)');
  for (const c of a.columns) console.log(`${c.table}.${c.column} | ${c.rows} | ${c.nulls} | ${c.nonNumeric} | ${c.noisy} | ${c.months} | ${c.diffMonths} | ${c.maxAbsDiffCents} | ${c.netDiffCents}`);
  if (a.tables.tx && a.tables.tx.signed) { const s = a.tables.tx.signed; console.log(`tx (com sinal: estorno abate) | meses ${s.months} | meses com diferença ${s.diffMonths} | dif. máx (cent) ${s.maxAbsDiffCents} | dif. líquida (cent) ${s.netDiffCents}`); }
  console.log(`RESUMO: colunas ${a.summary.columns} | valores com ruído ${a.summary.noisy} | não numéricos ${a.summary.nonNumeric} | meses com diferença ${a.summary.diffMonths} | paridade ${a.summary.parity ? 'OK' : 'ATENÇÃO'}`);
  let clean = a.summary.parity;
  if (args.includes('--dry-run')) {
    // A cópia temporária vive numa pasta própria, apagada ao final e também em Ctrl+C/encerramento (nunca sobra cópia do banco no %TEMP%).
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'contas-dryrun-root-')); const wipe = () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* melhor esforço */ } };
    for (const sg of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sg, () => { wipe(); process.exit(130); }); process.on('exit', wipe);
    const r = dryRunCentsMigration(db, { tmpDir: tmp }); wipe();
    console.log('ENSAIO DE MIGRAÇÃO (cópia temporária apagada ao final; origem intacta)');
    for (const [t, x] of Object.entries(r.tables)) console.log(`${t} | colunas ${x.columns} | ruído ${x.noisy} | não numéricos ${x.nonNumeric} | ida e volta divergente ${x.roundtripMismatch} | meses com diferença ${x.diffMonths} | dif. máx (cent) ${x.maxAbsDiffCents}`);
    console.log(`ENSAIO: valores convertidos ${r.converted} | paridade ${r.ok ? 'OK' : 'ATENÇÃO'} | limpo para migrar ${r.clean ? 'SIM' : 'NÃO'}`);
    clean = clean && r.clean;
  }
  if (args.includes('--strict') && !clean) code = 3;
} finally { db.close(); }
process.exit(code);
