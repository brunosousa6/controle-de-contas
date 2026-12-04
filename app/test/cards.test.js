'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../cards');
const { mk } = require('./helpers');

const seed = () => mk().db;

test('invoiceDue: compra no dia de fechamento vai para a fatura seguinte', () => {
  const nu = { closing_day: 2, due_day: 9 };
  assert.deepEqual(C.invoiceDue(nu, '2026-11-01'), { closing: '2026-11-02', due: '2026-11-09' });
  assert.deepEqual(C.invoiceDue(nu, '2026-11-02'), { closing: '2026-12-02', due: '2026-12-09' }); // exatamente no fechamento
  assert.deepEqual(C.invoiceDue(nu, '2026-11-03'), { closing: '2026-12-02', due: '2026-12-09' });
  assert.deepEqual(C.invoiceDue(nu, '2026-12-31'), { closing: '2027-01-02', due: '2027-01-09' });
});
test('invoiceDue: vencimento em mês seguinte ao fechamento e dias 29-31', () => {
  assert.equal(C.invoiceDue({ closing_day: 28, due_day: 10 }, '2026-12-02').due, '2027-01-10');
  assert.equal(C.invoiceDue({ closing_day: 24, due_day: 5 }, '2026-11-10').due, '2026-12-05');
  assert.deepEqual(C.invoiceDue({ closing_day: 31, due_day: 31 }, '2027-01-31'), { closing: '2027-02-28', due: '2027-03-31' });
  assert.equal(C.invoiceDue({ closing_day: null, due_day: 9 }, '2026-11-20').due, '2026-12-09');
  assert.equal(C.invoiceDue({ closing_day: 2, due_day: null }, '2026-11-20'), null);
});

test('matchCard: ACCTID por últimos 4, nome por palavra inteira, VELOE não vira ELO', () => {
  const db = seed(); const cards = db.prepare('SELECT * FROM cards').all();
  const n = (r) => (r ? r.name : null);
  assert.equal(n(C.matchCard(cards, { file: 'x.ofx', acct: '4984000000001111' })), 'Ourocard Visa');
  assert.equal(n(C.matchCard(cards, { file: 'OUROCARD_ELO-Dez_26.ofx', acct: '' })), 'Ourocard Elo');
  assert.equal(n(C.matchCard(cards, { file: 'Nubank_2027-02-09 (1).csv' })), 'Nubank');
  assert.equal(n(C.matchCard(cards, { file: 'MercadoPago_2026-12-14.csv' })), 'Mercado Pago');
  assert.equal(n(C.matchCard(cards, { file: 'Mercado Pago dez.csv' })), 'Mercado Pago');
  assert.equal(C.matchCard(cards, { file: 'VELOE_fatura.csv' }), null);
  // arquivo com outra conta não cai em cartão identificado por conta apenas porque o nome tem VISA
  assert.equal(C.matchCard(cards, { file: 'OUROCARD_VISA_NOVO.ofx', acct: '4984000000009999' }), null);
});

test('semente (fictícia): 6 cartões (inclui o extra de limites), Mercado Pago fecha 8 e vence 15, só 4 finais', () => {
  const db = seed(); const all = db.prepare('SELECT * FROM cards ORDER BY id').all();
  assert.equal(all.length, 6);
  const sant = all.find((c) => c.name === 'Banco Beta Visa Gold');
  assert.deepEqual([sant.issuer, sant.brand, sant.last4, sant.limit_value, sant.closing_day, sant.due_day], ['Banco Beta', 'Visa', '4444', 20000, null, null]);
  assert.match(sant.note, /uso raro/i);
  const mp = all.find((c) => c.name === 'Mercado Pago');
  assert.equal(mp.closing_day, 8); assert.equal(mp.due_day, 15);
  assert.ok(all.every((c) => c.last4.length <= 4));
  assert.ok(all.every((c) => !/\d{5,}/.test(c.match)));
});

test('validação: número completo, last4, dias, cor, limite', () => {
  assert.match(C.validateCard({ name: 'X', last4: '1234567890123456' }).error, /4 últimos|4 finais/);
  assert.match(C.validateCard({ name: 'Visa 4984000000001111' }).error, /número completo/);
  assert.match(C.validateCard({ name: 'X', due_day: 32 }).error, /Dia inválido/);
  assert.match(C.validateCard({ name: 'X', color: 'red' }).error, /Cor/);
  assert.match(C.validateCard({ name: 'X', limit_value: -5 }).error, /Limite/);
  assert.match(C.validateCard({}).error, /nome/);
  assert.equal(C.validateCard({ name: 'X', match: 'acct:4984000000001111, VISA' }).value.match, 'acct:1111,VISA');
  assert.equal(C.validateCard({ name: 'X', limit_value: '12.500,00', due_day: '9' }).value.limit_value, 12500);
});

test('CRUD: criar, duplicado 409, atualizar renomeia lançamentos, DELETE arquiva se houver lançamentos', () => {
  const db = seed();
  const a = C.createCard(db, { name: 'Inter', last4: '1234', limit_value: 5000, due_day: 12, closing_day: 5 });
  assert.equal(a.card.match, 'acct:1234'); assert.equal(a.card.active, 1);
  assert.equal(C.createCard(db, { name: 'inter' }).status, 409);
  db.prepare("INSERT INTO tx(uid,source,date,charge_date,month,descr,base,amount,kind,category,modality,card_id) VALUES('u','Inter','2026-12-01','2026-12-01','2026-12','x','x',1,'despesa','Outros','Crédito à vista',?)").run(a.card.id);
  const u = C.updateCard(db, a.card.id, { name: 'Inter Black', limit_value: null });
  assert.equal(u.card.limit_value, null);
  assert.equal(db.prepare('SELECT source FROM tx WHERE card_id=?').get(a.card.id).source, 'Inter Black');
  assert.deepEqual(C.removeCard(db, a.card.id), { ok: true, archived: true, deleted: false });
  assert.equal(C.getCard(db, a.card.id).active, 0);
  assert.equal(C.updateCard(db, a.card.id, { active: true }).card.active, 1);
  const b = C.createCard(db, { name: 'Vazio' });
  assert.deepEqual(C.removeCard(db, b.card.id), { ok: true, archived: false, deleted: true });
  assert.equal(C.removeCard(db, 9999).status, 404);
});
