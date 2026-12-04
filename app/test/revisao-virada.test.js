'use strict';
// Item 10 da revisão: na virada do mês os compromissos posteriores à âncora (parcelas projetadas, assinaturas previstas) continuam até a fatura do cartão chegar:
// o saldo não pode ficar mais otimista só porque o calendário andou; sem ressuscitar fantasmas e sem somar previsto + real.
const test = require('node:test');
const assert = require('node:assert/strict');
const Clock = require('../clock');
const { newApp, ofx, acct, flow } = require('./revisao-helpers');
const A = require('../accounts'); const CF = require('../cashflow');

const jan = (app, today, cardKeyPrefix = 'fatura:2:2027-01') => { const cf = CF.compute(app.db, { today }); const e = cf.events.find((x) => x.key === cardKeyPrefix); return { amount: e ? e.amount : 0, ev: e, cf }; };

async function mundo() {
  const app = await newApp();
  app.db.exec('DELETE FROM recurrences; DELETE FROM forecasts');
  A.createAccount(app.db, { name: 'BB' }, '2026-12-03'); A.addBalance(app.db, 1, { date: '2026-12-01', balance: 5000 }, '2026-12-03');
  app.db.prepare("INSERT INTO recurrences(name,brand,match,card_id,amount,amount_mode,freq,day,start,status) VALUES('NETSUB','','NETSUB',2,50,'fixo','mensal',10,'2026-12','ativa')").run();
  // história que não pode ressuscitar: parcela já terminada em nov
  app.drop('OUROCARD_VISA-Nov_26.ofx', ofx({ acc: acct.visa, dtasof: '20261105', bal: -80, rows: [['20260915', -80, 'LOJA ANTIGA PARC 06/06 CURITIBA BR']] }));
  app.drop('OUROCARD_VISA-Dez_26.ofx', ofx({ acc: acct.visa, dtasof: '20261205', bal: -150, rows: [['20261120', -100, 'LOJA PARC 02/06 CURITIBA BR'], ['20261125', -50, 'NETSUB CURITIBA BR']] }));
  app.sync();
  return app;
}

test('item 10: fatura de jan ainda não chegou: a virada (31/01 -> 02/02) não derruba parcela projetada nem assinatura prevista; saldo de jan igual', async () => {
  const app = await mundo();
  try {
    Clock.setToday('2027-01-31'); app.sync(); const a = jan(app, '2027-01-31'); const fa = flow(app, '2027-01');
    assert.equal(a.amount, -150, JSON.stringify(a.ev && a.ev.meta)); // parcela 3/6 (100) + assinatura prevista (50)
    Clock.setToday('2027-02-02'); app.sync(); const b = jan(app, '2027-02-02'); const fb = flow(app, '2027-02');
    assert.equal(b.amount, -150, 'depois da virada: o compromisso de jan continua até a fatura chegar');
    assert.equal(fb['2027-01'].saldoFinal, fa['2027-01'].saldoFinal, 'saldo de jan não fica mais otimista pela virada');
    // sem fantasmas: nada projetado antes do mês da âncora, nem da parcela já terminada
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE projected=1 AND month<'2026-12'").get().c, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE projected=1 AND descr LIKE 'LOJA ANTIGA%'").get().c, 0);
    // chega a fatura fechada de jan COM as duas cobranças: vale só o real (nada em dobro)
    app.drop('OUROCARD_VISA-Jan_27.ofx', ofx({ acc: acct.visa, dtasof: '20270105', bal: -150, rows: [['20261120', -100, 'LOJA PARC 03/06 CURITIBA BR'], ['20261225', -50, 'NETSUB CURITIBA BR']] })); app.sync();
    assert.equal(jan(app, '2027-02-02').amount, -150, 'real 150, sem somar previsto + real');
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE projected=1 AND month='2027-01'").get().c, 0);
  } finally { Clock.setToday('2026-12-03'); app.close(); }
});

test('item 10: fatura fechada de jan chega SEM a assinatura e SEM a parcela: o previsto sai (cancelou/encerrou) e o saldo só melhora com dado real', async () => {
  const app = await mundo();
  try {
    Clock.setToday('2027-02-02'); app.sync();
    assert.equal(jan(app, '2027-02-02').amount, -150);
    app.drop('OUROCARD_VISA-Jan_27.ofx', ofx({ acc: acct.visa, dtasof: '20270105', bal: -30, rows: [['20261230', -30, 'CAFE CURITIBA BR']] })); app.sync();
    assert.equal(jan(app, '2027-02-02').amount, -30);
    const occ = require('../recurrences').occurrences(app.db, { today: '2027-02-02', from: '2027-01', to: '2027-01' });
    assert.equal(occ[0].state, 'nao-cobrada');
  } finally { Clock.setToday('2026-12-03'); app.close(); }
});
