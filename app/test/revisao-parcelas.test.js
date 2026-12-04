'use strict';
// Itens 1 e 6 da revisão: parcela digitada à mão + a mesma parcela real não conta nem projeta em dobro; uid projetado estável por contrato.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newApp, ofx, acct, serve, cardId } = require('./revisao-helpers');
const L = require('../lib');

const pdfRows = (list) => list.map(([date, base, n, total, amt, k]) => ({ date, desc: `${base} - Parcela ${n}/${total}`, raw: base, merchant: L.merchantOf(base), base, amount: amt, kind: 'despesa', inst_n: n, inst_total: total, uid: `${L.sha(k)}#1` }));
const parsedPdf = (rows) => ({ format: 'pdf', holder: '', source: 'Mercado Pago', acct: '', last4: '', org: 'Mercado Pago', dtserver: null, open: false, dtasof: '2026-12-14', rows: pdfRows(rows), balance: { amount: -150, date: '20261214' } });
const PRINT = [['2026-09-20', 'MERCADOLIVRE*LOJAUM', 3, 12, 100, 'a'], ['2026-07-10', 'MERCADOLIVRE*LOJADOIS', 9, 12, 50, 'b']];
const addPrint = (app, mp) => { for (const [v, n, date] of [[100, 3, '2026-09-20'], [50, 9, '2026-07-10']]) app.imp.addInstallment({ uid: `manual|print|${n}`, descr: 'MERCADO LIVRE', amount: v, n, total: 12, date, month: '2026-12', due_date: '2026-12-14', card_id: mp }); };
const sums = (app, mp) => app.db.prepare("SELECT month, ROUND(SUM(amount),2) s, COUNT(*) n FROM tx WHERE card_id=? AND ignored=0 AND kind='despesa' GROUP BY month ORDER BY month").all(mp).map((r) => `${r.month}:${r.s}/${r.n}`).join(' ');
const importPdf = (app, rows = PRINT) => app.imp.importText('fatura-cartao-mercado-pago-2026-12.pdf', null, { mtimeMs: 5, size: 5 }, parsedPdf(rows));

test('item 1: PDF de dez/26 sobre as linhas manuais do print: cada parcela conta e projeta uma vez só; manual fica guardada para desfazer', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago');
  try {
    addPrint(app, mp);
    const antes = sums(app, mp);
    assert.match(antes, /2026-12:150\/2/);
    importPdf(app);
    assert.equal(sums(app, mp), antes, 'mesmos meses, mesmos totais e mesma contagem (nada em dobro)');
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM tx WHERE manual=1 AND card_id=? AND projected=0 AND inst_total>1').get(mp).c, 0, 'a manual deu lugar à real');
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM tx_superseded').get().c, 2, 'cópia guardada');
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE projected=1 AND card_id=?").get(mp).c, 9 + 3, 'projeções: 4..12 e 10..12, uma só por n');
    // reimportar o PDF e reconstruir não muda nada
    importPdf(app); app.imp.rebuild(); assert.equal(sums(app, mp), antes);
  } finally { app.close(); }
});

test('item 1: ordem inversa (real primeiro, manual depois) dá o mesmo resultado; real herda categoria manual e ignorado', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago');
  try {
    importPdf(app); const base = sums(app, mp);
    addPrint(app, mp);
    assert.equal(sums(app, mp), base);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM tx WHERE manual=1 AND card_id=? AND projected=0 AND inst_total>1').get(mp).c, 0);
  } finally { app.close(); }
  const b = await newApp(); const mp2 = cardId(b, 'Mercado Pago');
  try {
    addPrint(b, mp2);
    b.db.prepare("UPDATE tx SET category='Compras', cat_manual=1 WHERE manual=1 AND inst_n=3 AND card_id=?").run(mp2);
    b.db.prepare("UPDATE tx SET ignored=1 WHERE manual=1 AND inst_n=9 AND card_id=?").run(mp2);
    importPdf(b);
    const r3 = b.db.prepare("SELECT category,cat_manual,ignored FROM tx WHERE projected=0 AND inst_n=3 AND card_id=?").get(mp2);
    const r9 = b.db.prepare("SELECT category,cat_manual,ignored FROM tx WHERE projected=0 AND inst_n=9 AND card_id=?").get(mp2);
    assert.deepEqual([r3.category, r3.cat_manual, r3.ignored], ['Compras', 1, 0]);
    assert.equal(r9.ignored, 1);
  } finally { b.close(); }
});

test('item 1: quase-par (data diferente, valor fora de ±0,10, outro cartão, outro n) NÃO é fundido nem apagado', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago'); const visa = cardId(app, 'Ourocard Visa');
  try {
    app.imp.addInstallment({ uid: 'manual|q1', descr: 'MERCADO LIVRE', amount: 100, n: 3, total: 12, date: '2026-09-21', month: '2026-12', card_id: mp }); // data difere 1 dia
    app.imp.addInstallment({ uid: 'manual|q2', descr: 'MERCADO LIVRE', amount: 50.59, n: 9, total: 12, date: '2026-07-10', month: '2026-12', card_id: mp }); // valor difere 0,59
    app.imp.addInstallment({ uid: 'manual|q3', descr: 'MERCADO LIVRE', amount: 100, n: 3, total: 12, date: '2026-09-20', month: '2026-12', card_id: visa }); // outro cartão
    importPdf(app);
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE manual=1 AND projected=0 AND inst_total>1").get().c, 3, 'as 3 manuais continuam');
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM tx_superseded').get().c, 0);
  } finally { app.close(); }
});

test('item 1: pareamento 1 a 1 (duas manuais iguais x uma real: só uma é substituída)', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago');
  try {
    for (const u of ['a', 'b']) app.imp.addInstallment({ uid: `manual|d${u}`, descr: 'MERCADO LIVRE', amount: 100, n: 3, total: 12, date: '2026-09-20', month: '2026-12', card_id: mp });
    importPdf(app, [PRINT[0]]);
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE manual=1 AND projected=0 AND inst_n=3").get().c, 1, 'sobra uma manual: a outra não tem par');
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE manual=0 AND projected=0 AND inst_n=3").get().c, 1);
  } finally { app.close(); }
});

test('item 1 (via HTTP): desfazer a substituição e excluir parcelamento manual', async () => {
  const app = await newApp(); const mp = cardId(app, 'Mercado Pago'); const s = await serve(app);
  try {
    addPrint(app, mp); importPdf(app);
    const lst = (await s.req('GET', '/api/installments/superseded')).json; assert.equal(lst.items.length, 2);
    const uid = lst.items.find((i) => i.inst_n === 3).uid;
    const r = await s.req('POST', '/api/installments/restore', { uid }); assert.equal(r.status, 200, r.text);
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE manual=1 AND projected=0 AND inst_n=3 AND ignored=0").get().c, 1, 'manual de volta');
    assert.equal(app.db.prepare("SELECT ignored FROM tx WHERE manual=0 AND projected=0 AND inst_n=3").get().ignored, 1, 'a real fica ignorada para não contar em dobro');
    app.imp.rebuild(); assert.equal(app.db.prepare("SELECT COUNT(*) c FROM tx WHERE manual=1 AND projected=0 AND inst_n=3").get().c, 1, 'o desfazer não é refeito sozinho');
    assert.equal((await s.req('POST', '/api/installments/restore', { uid: 'nao-existe' })).status, 404);
    // exclusão de parcelamento manual (contrato inteiro)
    const b = await newApp(); const mp2 = cardId(b, 'Mercado Pago'); const s2 = await serve(b);
    try {
      b.imp.addInstallment({ uid: 'manual|z', descr: 'TV XYZ', amount: 100, n: 2, total: 6, date: '2026-11-20', month: '2026-12', card_id: mp2 });
      const key = b.db.prepare("SELECT inst_key FROM tx WHERE descr LIKE 'TV XYZ%' AND manual=1 AND projected=0").get().inst_key;
      assert.ok(b.db.prepare("SELECT COUNT(*) c FROM tx WHERE inst_key=?").get(key).c > 1, 'tem projeções');
      const d = await s2.req('DELETE', `/api/installments/${encodeURIComponent(key)}`); assert.equal(d.status, 200, d.text);
      assert.equal(b.db.prepare("SELECT COUNT(*) c FROM tx WHERE descr LIKE 'TV XYZ%'").get().c, 0, 'real manual e projeções saem');
      assert.equal((await s2.req('DELETE', `/api/installments/${encodeURIComponent(key)}`)).status, 404);
      assert.equal((await s2.req('DELETE', `/api/installments/${encodeURIComponent('3|NAO|6|100|2026-01')}`)).status, 404);
    } finally { s2.close(); }
  } finally { s.close(); }
});

test('item 6: uid projetado é estável por contrato; chegada de contrato mais antigo da mesma loja não perde a marca', async () => {
  const app = await newApp();
  try {
    const mem = (n, t) => `MERCADOLIVRE*LOJAB PARC ${String(n).padStart(2, '0')}/${t} OSASCO BR`;
    app.drop('OUROCARD_VISA-Dez_26.ofx', ofx({ acc: acct.visa, dtasof: '20261205', bal: -100, rows: [['20261015', -100, mem(2, 6)]] })); app.sync();
    const proj = () => app.db.prepare("SELECT id,uid,month,ignored,amount,inst_n FROM tx WHERE projected=1 AND descr LIKE '%LOJAB%' ORDER BY month,amount").all();
    const p0 = proj(); app.db.prepare('UPDATE tx SET ignored=1, cat_manual=1, category=? WHERE id=?').run('Compras', p0[0].id);
    app.imp.rebuild(); assert.equal(proj()[0].ignored, 1);
    app.drop('OUROCARD_VISA-Nov_26.ofx', ofx({ acc: acct.visa, dtasof: '20261105', bal: -50, rows: [['20260815', -50, mem(3, 6)]] }));
    app.drop('OUROCARD_VISA-Dez_26.ofx', ofx({ acc: acct.visa, dtasof: '20261205', bal: -150, rows: [['20261015', -100, mem(2, 6)], ['20260815', -50, mem(4, 6)]] }));
    app.sync();
    const p1 = proj().filter((p) => p.amount === 100);
    const marked = p1.filter((p) => p.ignored === 1);
    assert.equal(marked.length, 1, JSON.stringify(proj())); assert.equal(marked[0].inst_n, p0[0].inst_n); assert.equal(marked[0].month, p0[0].month);
    assert.equal(app.db.prepare('SELECT category FROM tx WHERE id=?').get(marked[0].id).category, 'Compras');
  } finally { app.close(); }
});
