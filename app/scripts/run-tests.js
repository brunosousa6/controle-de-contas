#!/usr/bin/env node
'use strict';
// Roda a suíte: test/*.test.js (pública, sintética) e, se existir nesta máquina, test/local/*.test.js (dados reais do dono; fora do Git).
// `--public` roda só a pública. Sem test/local (CI, clone limpo) não há falha por padrão sem correspondência.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const list = (d) => (fs.existsSync(path.join(root, d)) ? fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.test.js')).sort().map((f) => `${d}/${f}`) : []);
const publicOnly = process.argv.includes('--public');
const files = [...list('test'), ...(publicOnly ? [] : list('test/local'))];
if (!files.length) { console.error('Nenhum arquivo de teste encontrado.'); process.exit(1); }
const extra = process.argv.slice(2).filter((a) => a !== '--public');
const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...extra, ...files], { cwd: root, stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
