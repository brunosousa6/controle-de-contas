'use strict';
// Conciliação do extrato de conta com os compromissos projetados (casador puro, valores sintéticos): baixa automática só quando o casamento é ÚNICO.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../reconcile');

const out = (uid, date, amount, name = 'Pix - Enviado', desc = '04/12 09:23 FULANO') => ({ uid, date, desc, name, amount, signed: -amount, kind: 'despesa' });
const inn = (uid, date, amount, name = 'Pix - Recebido') => ({ uid, date, desc: '', name, amount, signed: amount, kind: 'estorno' });
const ev = (key, kind, date, amount) => ({ key, kind, label: key, date, amount, paid: false });
const EVS = [ev('conjunta:2026-12', 'conjunta', '2026-12-04', -3000), ev('fatura:1:2026-12', 'fatura', '2026-12-09', -98.2), ev('parcela:1:5', 'parcela', '2026-12-07', -950),
  ev('fatura:5:2026-12', 'fatura', '2026-12-14', -180.4), ev('fatura:2:2026-12', 'fatura', '2026-12-05', -2349.7), ev('receita:1:2026-12-05', 'receita', '2026-12-05', 8000)];
const ROWS = [out('a', '2026-12-04', 3000), out('b', '2026-12-04', 1045.74), out('c', '2026-12-04', 180.4), inn('d', '2026-12-04', 8150),
  out('e', '2026-12-04', 12.34, 'Cobrança de Juros'), out('f', '2026-12-04', 1000, 'Aplicação CDB'), out('g', '2026-12-04', 300, 'BB Rende Fácil')];
const by = (ms) => Object.fromEntries(ms.map((m) => [m.rowUid, m]));

test('exemplo sintético: conjunta, fatura+parcela (par com desconto), fatura MP e salário; juros/aplicação/rende fácil nunca casam', () => {
  const ms = R.matchPayments(ROWS, EVS), m = by(ms);
  assert.deepEqual(m.a.keys, ['conjunta:2026-12']); assert.equal(m.a.diff, 0);
  assert.deepEqual(m.b.keys.slice().sort(), ['fatura:1:2026-12', 'parcela:1:5']); assert.equal(m.b.diff, -2.46); assert.equal(m.b.rowAmount, 1045.74);
  assert.deepEqual(m.c.keys, ['fatura:5:2026-12']);
  assert.deepEqual(m.d.keys, ['receita:1:2026-12-05']); assert.equal(m.d.diff, 150); // 8.150 vs 8.000: dentro de 2%
  assert.equal(ms.length, 4); assert.ok(!m.e && !m.f && !m.g);
});

test('entrada com valor fora de 2% do salário não casa; mais de um salário candidato = ambíguo', () => {
  assert.equal(R.matchPayments([inn('x', '2026-12-04', 9000)], EVS).length, 0);
  assert.equal(R.matchPayments([inn('x', '2026-12-04', 8000)], [...EVS, ev('receita:2:2026-12-04', 'receita', '2026-12-04', 7950)]).length, 0);
  assert.equal(R.matchPayments([inn('x', '2026-12-04', 8000)], EVS.filter((e) => e.kind !== 'receita')).length, 0); // sem receita prevista
  assert.equal(R.matchPayments([inn('x', '2026-12-20', 8150)], EVS).length, 0); // fora de ±5 dias
});

test('ambiguidade: dois eventos que cabem no mesmo valor = não casa; extratos idênticos para 1 evento = não casa', () => {
  const dup = [ev('fatura:1:2026-12', 'fatura', '2026-12-09', -300), ev('fatura:2:2026-12', 'fatura', '2026-12-10', -300)];
  assert.deepEqual(R.matchPayments([out('a', '2026-12-04', 300)], dup), []);
  assert.deepEqual(R.matchPayments([out('a', '2026-12-04', 300)], [dup[0], ev('fatura:2:2026-12', 'fatura', '2026-12-10', -300.5)]).map((m) => m.keys), [['fatura:1:2026-12']]); // exato vence o aproximado
  assert.deepEqual(R.matchPayments([out('a', '2026-12-04', 300), out('b', '2026-12-04', 300)], [dup[0]]), []); // dois extratos disputando um evento
  // tolerância de um evento: 0,3% de 3000 = 9,00; 10,00 de diferença não casa
  assert.equal(R.matchPayments([out('a', '2026-12-04', 2991.5)], EVS).length, 1);
  assert.equal(R.matchPayments([out('a', '2026-12-04', 2990)], EVS).length, 0);
});

test('janela de datas [-3, +25] dias do extrato; evento pago ou receita nunca entra em saída', () => {
  const e = (d) => [ev('fatura:1:2026-12', 'fatura', d, -500)];
  const m = (d) => R.matchPayments([out('a', '2026-12-10', 500)], e(d)).length;
  assert.equal(m('2026-12-07'), 1); assert.equal(m('2026-12-06'), 0); assert.equal(m('2027-01-04'), 1); assert.equal(m('2027-01-05'), 0);
  assert.equal(R.matchPayments([out('a', '2026-12-10', 500)], [{ ...e('2026-12-12')[0], paid: true }]).length, 0);
  assert.equal(R.matchPayments([out('a', '2026-12-10', 500)], [ev('receita:1:2026-12-12', 'receita', '2026-12-12', 500)]).length, 0);
});

test('sem reuso: cada evento e cada linha do extrato entram em no máximo um casamento', () => {
  const ms = R.matchPayments([out('a', '2026-12-04', 3000), out('b', '2026-12-04', 3000.4)], EVS); // o exato leva o evento; a outra linha não reaproveita
  assert.equal(ms.length, 1); assert.equal(ms[0].rowUid, 'a');
  const keys = R.matchPayments(ROWS, EVS).flatMap((m) => m.keys); assert.equal(new Set(keys).size, keys.length);
});

test('evento já pago/travado explica a linha do extrato: o Pix de 3.000 da conjunta já baixada não casa com Visa+Elo (2.990,00)', () => {
  const evs = [{ ...EVS[0], paid: true }, ev('fatura:3:2026-12', 'fatura', '2026-12-10', -640.3), EVS[4]];
  assert.deepEqual(R.matchPayments([out('a', '2026-12-04', 3000)], evs), []);
  assert.deepEqual(R.matchPayments([out('a', '2026-12-04', 3000)], [{ ...EVS[0], locked: true }, evs[1], evs[2]]), []);
  assert.equal(R.matchPayments([out('a', '2026-12-04', 3000)], [EVS[0], evs[1], evs[2]]).length, 1); // sem trava, o exato leva
  // par misto (um pago + um livre): não marca o livre
  assert.deepEqual(R.matchPayments([out('b', '2026-12-04', 1045.74)], [{ ...EVS[1], paid: true }, EVS[2]]), []);
});
