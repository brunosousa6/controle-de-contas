'use strict';
// Item 15 da revisão: sugestão de assinatura só se vista numa das 2 últimas faturas fechadas do cartão; dedupe marca/valor entre cartões; sem recorrência ativa/cancelada nem histórico de preço.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, ofx, cardId } = require('./revisao-helpers');
const Rec = require('../recurrences');

const ACC = { visa: '5522000000001111', elo: '5522000000002222' };
// fatura fechada do mês MM/2026 de um cartão com as linhas dadas ([dia, valor, memo])
const fechada = (app, card, mm, linhas) => app.drop(`OUROCARD_${card.toUpperCase()}-${mm}_26.ofx`, ofx({ acc: ACC[card], dtasof: `2026${mm}10`, bal: -100, rows: linhas.map(([d, v, m]) => [`2026${mm}${d}`, -v, m]) }));

test('item 15: só o que aparece em uma das 2 últimas faturas fechadas do cartão; mesma marca/valor em 2 cartões = 1 sugestão', async () => {
  const app = await newApp();
  try {
    for (const mm of ['06', '07', '08', '09', '10']) {
      fechada(app, 'visa', mm, [['05', 39.9, 'STREAMFLIX SAO PAULO BR'], ...(mm <= '08' ? [['06', 29.9, 'ANTIGAFLIX SAO PAULO BR']] : [])]);
      fechada(app, 'elo', mm, [['05', 39.9, 'STREAMFLIX SAO PAULO BR']]);
    }
    app.sync();
    const todas = Rec.suggest(app.db, '2026-12-03');
    const sug = todas.filter((s) => /STREAMFLIX/i.test(s.name + s.match));
    assert.equal(sug.length, 1, 'mesma marca e valor em 2 cartões: uma só'); assert.equal(sug[0].also.length, 1);
    assert.ok(!todas.some((s) => /ANTIGAFLIX/i.test(s.name + s.match)), 'cobrança só em fatura antiga (fora das 2 últimas): não sugere');
  } finally { app.close(); }
});

test('item 15: recorrência cancelada (em qualquer cartão) e recorrência ativa com o mesmo texto cobrem a sugestão', async () => {
  const app = await newApp();
  try {
    const elo = cardId(app, 'Ourocard Elo'), visa = cardId(app, 'Ourocard Visa');
    for (const mm of ['09', '10']) fechada(app, 'visa', mm, [['05', 120.9, 'ZETAX TECHNOLOGY BELO HORIZONT BR'], ['06', 200, 'ACADEMIAX SAO PAULO BR']]);
    app.sync();
    const nomes = () => Rec.suggest(app.db, '2026-12-03').map((s) => s.name + ' ' + s.match);
    assert.ok(nomes().some((n) => /ZETAX/i.test(n)), 'sem recorrência: é sugerida'); assert.ok(nomes().some((n) => /ACADEMIAX/i.test(n)));
    assert.ok(!Rec.createRecurrence(app.db, { name: 'Zetax', amount: '120.90', amount_mode: 'fixo', freq: 'mensal', day: 5, start: '2026-01', end: '2026-10', status: 'cancelada', card_id: elo, match: 'ZETAX' }).error);
    assert.ok(!nomes().some((n) => /ZETAX/i.test(n)), 'cancelada em outro cartão (migrou Elo -> Visa) cobre');
    assert.ok(!Rec.createRecurrence(app.db, { name: 'Academia X', amount: '150.00', amount_mode: 'fixo', freq: 'mensal', day: 5, start: '2027-01', status: 'ativa', card_id: visa, match: 'ACADEMIAX' }).error);
    assert.ok(!nomes().some((n) => /ACADEMIAX/i.test(n)), 'ativa com o mesmo texto (preço antigo 200,00 = histórico) cobre');
  } finally { app.close(); }
});
