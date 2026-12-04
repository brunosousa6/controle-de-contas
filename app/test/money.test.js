'use strict';
// 3.4: dinheiro em centavos inteiros. Política de arredondamento, soma sem ruído, inventário de colunas e verificação "lint" dos agregadores críticos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mk } = require('./helpers');
const M = require('../money');
const L = require('../lib');

test('toCents: metade se afasta do zero no 3º decimal e ignora ruído binário', () => {
  const casos = [[1.005, 101], [2.675, 268], [1.115, 112], [0.285, 29], [-1.005, -101], [-2.675, -268], [-0.005, -1], [0.005, 1], [0.004, 0], [-0.004, 0],
    [10, 1000], [0.1, 10], [0.07, 7], [19.99, 1999], [1000000.005, 100000001], [123456.78, 12345678], [0, 0], [-0, 0], [-19.99, -1999], [4.35, 435], [1.4, 140]];
  for (const [v, c] of casos) assert.equal(M.toCents(v), c, `toCents(${v})`);
  assert.ok(Object.is(M.toCents(-0.004), 0), 'nunca -0');
  assert.equal(M.toCents('12.34'), 1234); assert.equal(M.toCents(' 5 '), 500);
  for (const v of [NaN, Infinity, null, undefined, '', 'abc']) assert.ok(Number.isNaN(M.toCents(v)), `não finito: ${v}`); // propaga; nunca vira 0 em silêncio
});

test('fromCents/round2: sem -0, ida e volta e mesma política do lib.round2', () => {
  assert.ok(Object.is(M.fromCents(-0), 0)); assert.ok(Object.is(M.fromCents(-0.4), 0));
  assert.equal(M.fromCents(1999), 19.99); assert.equal(M.fromCents(-5), -0.05);
  for (let c = -5000; c <= 5000; c += 7) assert.equal(M.toCents(M.fromCents(c)), c); // ida e volta exata
  assert.equal(L.round2, M.round2, 'lib.round2 usa a política única');
  assert.equal(M.round2(1.005), 1.01); assert.equal(M.round2(-1.005), -1.01);
});

test('sumCents/sumReais/addReais: somar centavos não acumula ruído de ponto flutuante', () => {
  const dez = Array(10).fill(0.1);
  assert.notEqual(dez.reduce((a, b) => a + b, 0), 1, 'a soma em float erra (0,9999999999999999)');
  assert.equal(M.sumCents(dez), 100); assert.equal(M.sumReais(dez), 1);
  assert.equal(M.sumReais([{ a: 0.1 }, { a: 0.2 }], (x) => x.a), 0.3);
  assert.equal(M.addReais(0.1, 0.2), 0.3); assert.equal(M.addReais(1000.1, -0.1), 1000);
  const mil = Array.from({ length: 1000 }, (_, i) => (i % 2 ? 19.99 : -3.33));
  assert.equal(M.sumCents(mil), 500 * 1999 - 500 * 333);
  assert.equal(M.sumCents([]), 0); assert.ok(Number.isNaN(M.sumCents([1, null])), 'ausência de dado não vira zero');
});

test('splitCents: a última parcela absorve o resto e a soma sempre fecha', () => {
  assert.deepEqual(M.splitCents(10000, 3), [3333, 3333, 3334]); // 100,00 / 3
  assert.deepEqual(M.splitCents(10000, 1), [10000]);
  assert.deepEqual(M.splitCents(1, 3), [0, 0, 1]);
  assert.deepEqual(M.splitCents(-10000, 3), [-3333, -3333, -3334]); // estorno parcelado
  for (const [t, n] of [[9999, 7], [100, 12], [123457, 11], [5, 5], [0, 4]]) { const p = M.splitCents(t, n); assert.equal(p.length, n); assert.equal(p.reduce((a, b) => a + b, 0), t); assert.ok(p[n - 1] - p[0] < n, 'resto menor que n centavos'); }
  assert.throws(() => M.splitCents(10.5, 3)); assert.throws(() => M.splitCents(100, 0));
});

test('isNoisy: critério único do auditor e da migração (> 1e-6 centavo de distância de 2 casas)', () => {
  for (const v of [0, 10, 19.99, 0.1 + 0.2, 1234.56, -5.05]) assert.equal(M.isNoisy(v), false, String(v));
  for (const v of [10.005, 0.0049, 19.991, 1 / 3]) assert.equal(M.isNoisy(v), true, String(v));
  assert.equal(M.isNoisy('x'), false); assert.equal(M.isNoisy(null), false);
});

test('inventário: toda coluna REAL do esquema é monetária (MONEY_COLUMNS) ou taxa (RATE_COLUMNS), e vice-versa', () => {
  const { db } = mk();
  const real = new Set(); const all = new Set();
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    for (const c of db.prepare(`PRAGMA table_info(${name})`).all()) { all.add(`${name}.${c.name}`); if (/REAL/i.test(c.type)) real.add(`${name}.${c.name}`); }
  }
  const money = new Set(Object.entries(M.MONEY_COLUMNS).flatMap(([t, cs]) => cs.map((c) => `${t}.${c}`)));
  const rate = new Set(Object.entries(M.RATE_COLUMNS).flatMap(([t, cs]) => cs.map((c) => `${t}.${c}`)));
  for (const c of real) assert.ok(money.has(c) || rate.has(c), `coluna REAL fora do inventário: ${c}`);
  for (const c of money) { assert.ok(real.has(c), `inventário lista ${c}, que não é REAL`); }
  for (const c of rate) assert.ok(real.has(c), `taxa ${c} inexistente`);
  for (const c of [...money, ...rate]) assert.ok(all.has(c));
  for (const k of M.MONEY_SETTINGS) assert.equal(typeof k, 'string');
});

// "Lint" simples: os agregadores críticos usam o módulo de dinheiro e não voltaram ao idioma de soma em ponto flutuante.
const CRITICOS = ['queries.js', 'credits.js', 'limits.js', 'loans.js', 'cashflow.js', 'forecasts.js', 'pattern.js', 'insights.js', 'recurrences.js'];
test('lint: agregadores críticos importam money.js e não somam reais em ponto flutuante', () => {
  const FLOAT_SUM = /\.reduce\(\(\s*\w+\s*,\s*\w+\s*\)\s*=>\s*\w+\s*\+\s*(?:\w+\.)?(?:amount|add|used|value|total|v)\s*,\s*0\s*\)/; // reduce((a, r) => a + r.amount, 0); o valor presente descontado (a + p.amount / fator) não é soma de reais
  const OWN_ROUND = /Math\.round\(\(\s*\w+\s*\+\s*Number\.EPSILON\s*\)\s*\*\s*100\)\s*\/\s*100/; // cópia local de round2
  const PLUS_EQ = /\b(?:gastos|gastosProjetados|gastosPrevistos|creditoGerado|creditoCartao)\s*\+=/; // acumulador de dinheiro em float
  for (const f of CRITICOS) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.match(src, /require\('\.\/money'\)|require\('\.\/lib'\)/, `${f} deve usar money.js (direto ou via lib.round2)`);
    assert.doesNotMatch(src, FLOAT_SUM, `${f}: soma de reais em ponto flutuante; use M.sumReais/sumCents`);
    assert.doesNotMatch(src, OWN_ROUND, `${f}: cópia local de round2; use M.round2`);
    assert.doesNotMatch(src, PLUS_EQ, `${f}: acumulador de dinheiro em reais; acumule em centavos`);
  }
  for (const f of ['queries.js', 'credits.js', 'limits.js', 'loans.js', 'forecasts.js', 'insights.js', 'recurrences.js']) assert.match(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), /require\('\.\/money'\)/, `${f} importa money.js`);
});
