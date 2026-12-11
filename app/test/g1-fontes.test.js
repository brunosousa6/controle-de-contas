'use strict';
// G1/T12: compatibilidade entre fontes (CSV x OFX, convenções de sinal, duplicata real x compra legítima repetida, parcelas, decisão manual). Tudo sintético.
// Já coberto por outros arquivos (não repetido aqui):
//  - mesma fatura CSV+OFX nas duas ordens, 2 compras iguais no mesmo arquivo, pagamento com centavos de diferença: duplicata-arquivos.test.js
//  - CREDIT negativo + PGTO = pagamento; compra TRNTYPE=PAYMENT negativa e "PAGAMENTOS ONLINE" (DEBIT) = despesa; extrato de conta não muda: ofx-pagamento-sinal.test.js
//  - mesmo FITID para compra e estorno (T08), compras iguais no mesmo arquivo e arquivo renomeado (T09), categoria manual na fatura aberta->fechada (T10): aceite-importacao.test.js
//  - parcela manual x real sem dobrar: revisao-parcelas.test.js
// Aqui: o que faltava (igualdade de resultado entre ordens com estorno/pagamento/parcela, pagamento visto nas duas convenções de sinal, arquivos sobrepostos, estorno líquido
// zero, parcela em fatura posterior e decisão manual preservada ao reimportar).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mk, OFX, CSV } = require('./helpers');
const { one, all } = require('./recon-helpers');
const Q = require('../queries');
const L = require('../lib');

const touch = (p, ms = 7000) => { const d = new Date(Date.now() + ms); fs.utimesSync(p, d, d); };
const ofx = (acct, dtasof, rows, bal = '0.00') => OFX(acct, dtasof, rows.map(([d, a, m]) => [d, Number(a).toFixed(2), m])).replace('<BALAMT>-1.00', `<BALAMT>${bal}`);
// OFX de cartão com TRNTYPE e FITID escolhidos por linha: [data, valor, memo, trntype, fitid]
const ofxT = (trs, { acct = '5522000000001111', dtasof = '20261209', bal = '0.00' } = {}) => `OFXHEADER:100\n<OFX><DTSERVER>20261202130258</DTSERVER><FI><ORG>Banco do Brasil</ORG></FI><CCACCTFROM><ACCTID>\n${acct}\n</ACCTID></CCACCTFROM>\n<BANKTRANLIST>\n${trs.map(([d, a, m, ty = 'PAYMENT', f = '1']) => `<STMTTRN><TRNTYPE>${ty}</TRNTYPE>\n<DTPOSTED>${d}</DTPOSTED>\n<TRNAMT>${Number(a).toFixed(2)}</TRNAMT>\n<FITID>${f}</FITID>\n<MEMO>${m}</MEMO>\n</STMTTRN>\n`).join('')}</BANKTRANLIST>\n<LEDGERBAL>\n<BALAMT>${bal}</BALAMT>\n<DTASOF>${dtasof}</DTASOF>\n</LEDGERBAL></OFX>`;
const cardId = (db, name) => one(db, 'SELECT id FROM cards WHERE name=?', name).id;
const byCard = (db, month, id) => Q.summary(db, month).byCard.find((c) => c.id === id);
const live = (db, id) => all(db, "SELECT date,amount,descr FROM tx WHERE card_id=? AND kind='despesa' AND ignored=0 AND projected=0 ORDER BY date,amount,descr", id);

// 1. Mesma fatura em CSV e OFX, nas duas ordens: resultado IDÊNTICO (compras, total, estorno e pagamento), com estorno e parcela.
const CSV_ROWS = [['2026-12-02', 'Loja Teste - Parcela 3/10', '10.90'], ['2026-12-11', 'Mercado Exemplo', '60.00'], ['2026-12-12', 'Padaria Igual', '7.00'], ['2026-12-12', 'Padaria Igual', '7.00'],
  ['2026-12-13', 'Estorno Mercado Exemplo', '-20.00'], ['2026-12-08', 'Pagamento recebido', '-100.00']];
const OFX_ROWS = [['20261202', -10.9, 'Loja Teste - Parcela 3/10'], ['20261211', -60, 'Mercado Exemplo'], ['20261212', -7, 'Padaria Igual'], ['20261212', -7, 'Padaria Igual'],
  ['20261213', 20, 'Estorno Mercado Exemplo'], ['20261208', 100, 'Pagamento recebido']];
function faturaMista(order) {
  const t = mk();
  for (const k of order) { if (k === 'csv') t.write('Nubank_2027-01-09.csv', CSV(CSV_ROWS)); else t.write('Nubank_2027-01-09.ofx', ofx('99887766', '20270102', OFX_ROWS, '-64.90')); t.sync(); }
  const id = cardId(t.db, 'Nubank'); const c = byCard(t.db, '2027-01', id);
  const norm = (k) => all(t.db, `SELECT date,amount,descr FROM tx WHERE card_id=? AND kind=? AND ignored=0 AND projected=0 ORDER BY date,amount,descr`, id, k);
  return { total: c.total, despesas: norm('despesa'), estornos: norm('estorno'), pagamentos: norm('pagamento'), ignoradas: one(t.db, 'SELECT COUNT(*) n FROM tx WHERE ignored=1').n,
    proj: all(t.db, "SELECT month FROM tx WHERE card_id=? AND projected=1 AND ignored=0 ORDER BY month", id).map((r) => r.month).join(',') };
}
test('F-fontes 1: CSV+OFX da mesma fatura (com estorno, pagamento e parcela) dão o MESMO resultado em qualquer ordem; consumo = compras - estorno', () => {
  const a = faturaMista(['csv', 'ofx']); const b = faturaMista(['ofx', 'csv']);
  assert.equal(a.despesas.length, 4); assert.equal(a.estornos.length, 1); assert.equal(a.pagamentos.length, 1);
  assert.equal(a.total, 64.9, '10,90 + 60 + 7 + 7 - 20 (pagamento fora)');
  assert.equal(a.ignoradas, 6, 'as 6 cópias do segundo arquivo ficam ignoradas, nada apagado');
  assert.equal(a.proj, '2027-02,2027-03,2027-04,2027-05,2027-06,2027-07,2027-08', 'parcela 3/10 vista nas duas fontes projeta 4..10 UMA vez por mês (não em dobro)');
  assert.equal(b.proj, a.proj);
  assert.equal(b.total, a.total, 'total da fatura igual nas duas ordens');
  assert.deepEqual(b.despesas.map((r) => [r.date, r.amount]), a.despesas.map((r) => [r.date, r.amount]));
  assert.deepEqual([b.estornos.length, b.pagamentos.length, b.ignoradas], [a.estornos.length, a.pagamentos.length, a.ignoradas]);
});

// 2. Sinais invertidos no OFX de cartão.
const PROX = (rows) => ofxT(rows, { dtasof: '20261203', bal: '0.00' }); // saldo 0 com lançamentos = fatura aberta
test('F-fontes 2a: o mesmo pagamento, negativo (CREDIT/PGTO) na fatura aberta e positivo na fechada, é UM pagamento e nunca gasto; compra PAYMENT negativa com "PAGAMENTO" no nome continua compra', () => {
  const t = mk();
  t.write('OUROCARD_VISA-Proxima_Fatura.ofx', PROX([['20261202', -50, 'LOJA TESTE', 'PAYMENT', 'a'], ['20261203', -80, 'PAGAMENTO DE CONTA XPTO', 'PAYMENT', 'b'], ['20261201', -950, 'PGTO DEBITO CONTA 1234', 'CREDIT', 'c']]));
  t.sync();
  const id = cardId(t.db, 'Ourocard Visa');
  assert.deepEqual(all(t.db, "SELECT kind,amount FROM tx WHERE card_id=? ORDER BY amount", id).map((r) => `${r.kind}:${r.amount}`), ['despesa:50', 'despesa:80', 'pagamento:950'], 'compras PAYMENT negativas não são descartadas nem viram pagamento');
  t.write('OUROCARD_VISA-Dez_26.ofx', ofxT([['20261201', 950, 'PGTO DEBITO CONTA 1234', 'CREDIT', 'c'], ['20261202', -50, 'LOJA TESTE', 'PAYMENT', 'a'], ['20261203', -80, 'PAGAMENTO DE CONTA XPTO', 'PAYMENT', 'b']], { dtasof: '20261209', bal: '-130.00' }));
  t.sync();
  const pg = all(t.db, "SELECT amount,ignored FROM tx WHERE card_id=? AND kind='pagamento' AND projected=0 ORDER BY ignored", id);
  assert.equal(pg.filter((p) => !p.ignored).length, 1, 'pagamento visto nas duas convenções conta uma vez: ' + JSON.stringify(pg));
  assert.equal(live(t.db, id).length, 2, 'as duas compras continuam uma vez cada');
  assert.equal(byCard(t.db, '2026-12', id).total, 130, 'pagamento não entra como gasto');
});

// 3. Sobreposição e duplicata real x compra legítima repetida.
test('F-fontes 3a: arquivos SOBREPOSTOS por data (reexport renomeado) colapsam a duplicata real; as 2 compras idênticas na sobreposição ficam e a união não dobra', () => {
  const t = mk(); const A = ofxT([['20261110', -40, 'LOJA TESTE'], ['20261110', -40, 'LOJA TESTE'], ['20261112', -20, 'MERCADO TESTE']], { bal: '-100.00' });
  const B = ofxT([['20261110', -40, 'LOJA TESTE'], ['20261110', -40, 'LOJA TESTE'], ['20261112', -20, 'MERCADO TESTE'], ['20261115', -15, 'PADARIA TESTE']], { bal: '-115.00' });
  t.write('OUROCARD_VISA-Dez_26.ofx', A); t.sync(); t.write('OUROCARD_VISA-Dez_26_reexport.ofx', B); t.sync();
  const id = cardId(t.db, 'Ourocard Visa');
  assert.deepEqual(live(t.db, id).map((r) => `${r.descr}:${r.amount}`), ['LOJA TESTE:40', 'LOJA TESTE:40', 'MERCADO TESTE:20', 'PADARIA TESTE:15'], 'união sem repetir; 2 compras idênticas preservadas');
  assert.equal(byCard(t.db, '2026-12', id).total, 115);
  t.sync(); assert.equal(byCard(t.db, '2026-12', id).total, 115, 'sincronizar de novo não muda');
});
// Limite conhecido (NÃO corrigido): o uid do OFX é igual entre arquivos do mesmo cartão, então a coluna `file` da linha fica com o ÚLTIMO arquivo importado. Se um 2º arquivo
// repete só UMA de duas compras idênticas do 1º (recorte que parte um par idêntico do mesmo dia, o que export por data não faz), a dedupe vê 1 x 1 e ignora uma das duas.
test('F-fontes 3a-limite: 2 compras idênticas em A e só 1 delas em B (recorte artificial) mantêm as duas', { todo: 'uid do OFX igual entre arquivos: `file` fica com o último; ver relatório G1/T12' }, () => {
  const t = mk();
  t.write('OUROCARD_VISA-Dez_26.ofx', ofxT([['20261110', -40, 'LOJA TESTE'], ['20261110', -40, 'LOJA TESTE']], { bal: '-80.00' })); t.sync();
  t.write('OUROCARD_VISA-Dez_26_reexport.ofx', ofxT([['20261110', -40, 'LOJA TESTE'], ['20261115', -15, 'PADARIA TESTE']], { bal: '-55.00' })); t.sync();
  assert.equal(live(t.db, cardId(t.db, 'Ourocard Visa')).filter((r) => r.descr === 'LOJA TESTE').length, 2);
});
test('F-fontes 3b: CSV com duas compras idênticas + OFX com UMA delas: ficam as duas (vale a maior contagem de um arquivo), nunca três nem uma', () => {
  const t = mk();
  t.write('Nubank_2027-01-09.csv', CSV([['2026-12-12', 'Padaria Igual', '7.00'], ['2026-12-12', 'Padaria Igual', '7.00']])); t.sync();
  t.write('Nubank_2027-01-09.ofx', ofx('99887766', '20270102', [['20261212', -7, 'Padaria Igual']])); t.sync();
  assert.equal(live(t.db, cardId(t.db, 'Nubank')).length, 2);
  assert.equal(byCard(t.db, '2027-01', cardId(t.db, 'Nubank')).total, 14);
});
test('F-fontes 3c (F04): mesmo FITID para compra e estorno em datas/sinais diferentes = 2 movimentos distintos e consumo líquido zero; reimportar e renomear mantêm', () => {
  const t = mk(); const rows = [['20261110', -80, 'LOJA TESTE', 'PAYMENT', '77'], ['20261120', 80, 'LOJA TESTE', 'CREDIT', '77']];
  t.write('OUROCARD_VISA-Dez_26.ofx', ofxT(rows)); t.sync();
  const id = cardId(t.db, 'Ourocard Visa');
  const mov = () => all(t.db, "SELECT kind,amount,date FROM tx WHERE card_id=? AND ignored=0 AND projected=0 ORDER BY date", id).map((r) => `${r.kind}:${r.amount}@${r.date}`);
  assert.deepEqual(mov(), ['despesa:80@2026-11-10', 'estorno:80@2026-11-20']);
  assert.equal(byCard(t.db, '2026-12', id).total, 0, 'consumo líquido zero');
  touch(path.join(t.inbox, 'OUROCARD_VISA-Dez_26.ofx')); t.sync(); t.write('OUROCARD_VISA-Dez_26 (1).ofx', ofxT(rows)); t.sync();
  assert.deepEqual(mov(), ['despesa:80@2026-11-10', 'estorno:80@2026-11-20']);
  assert.equal(byCard(t.db, '2026-12', id).total, 0);
});

// 4. Parcelas reaparecendo em faturas posteriores.
test('F-fontes 4: parcela 02/10 na fatura de dez e 03/10 na de jan: cada parcela fica na sua fatura, reimportar/renomear não cria consumo extra, projeção uma por mês', () => {
  const t = mk(); const dez = ofxT([['20261102', -100, 'LOJA TESTE PARC 02/10'], ['20261110', -30, 'MERCADO TESTE']], { dtasof: '20261209', bal: '-130.00' });
  const jan = ofxT([['20261102', -100, 'LOJA TESTE PARC 03/10'], ['20261215', -25, 'PADARIA TESTE']], { dtasof: '20270109', bal: '-125.00' });
  t.write('OUROCARD_VISA-Dez_26.ofx', dez); t.sync(); t.write('OUROCARD_VISA-Jan_27.ofx', jan); t.sync();
  const id = cardId(t.db, 'Ourocard Visa');
  const snap = () => {
    const meses = all(t.db, "SELECT month, ROUND(SUM(amount),2) s, COUNT(*) n FROM tx WHERE card_id=? AND kind='despesa' AND ignored=0 AND projected=0 AND inst_total>1 GROUP BY month ORDER BY month", id).map((r) => `${r.month}:${r.s}/${r.n}`);
    const proj = all(t.db, "SELECT month, COUNT(*) n FROM tx WHERE card_id=? AND projected=1 AND ignored=0 GROUP BY month ORDER BY month", id).map((r) => `${r.month}:${r.n}`);
    return JSON.stringify({ meses, proj, dez: byCard(t.db, '2026-12', id).total, jan: byCard(t.db, '2027-01', id).total });
  };
  const s0 = snap(); const o = JSON.parse(s0);
  assert.deepEqual(o.meses, ['2026-12:100/1', '2027-01:100/1'], 'uma parcela real em cada fatura');
  assert.deepEqual(o.proj, ['2027-02:1', '2027-03:1', '2027-04:1', '2027-05:1', '2027-06:1', '2027-07:1', '2027-08:1'], 'projeção 04..10: uma por mês, nenhuma duplicada');
  assert.equal(o.dez, 130); assert.equal(o.jan, 125);
  t.write('OUROCARD_VISA-Dez_26_copia.ofx', dez); t.sync(); touch(path.join(t.inbox, 'OUROCARD_VISA-Jan_27.ofx')); t.sync(); t.imp.rebuild();
  assert.equal(snap(), s0, 'reimportar/renomear/reconstruir não muda consumo nem projeção');
});

// 5. Decisão manual preservada ao reimportar (F10). A descrição de lançamento importado não tem edição pelo produto (PATCH aceita só categoria e ignorar).
test('F-fontes 5 (F10): reimportar o arquivo (tocado, e com linhas novas) preserva categoria manual e "ignorar" manual; o que sumiu do arquivo e não foi tocado sai', () => {
  const t = mk(); const f = 'OUROCARD_VISA-Dez_26.ofx';
  const rows = [['20261110', -40, 'LOJA TESTE'], ['20261112', -20, 'MERCADO TESTE'], ['20261114', -9, 'PADARIA TESTE']];
  t.write(f, ofxT(rows, { bal: '-69.00' })); t.sync();
  t.db.prepare("UPDATE tx SET category='Saúde', cat_manual=1 WHERE descr='LOJA TESTE'").run();
  t.db.prepare("UPDATE tx SET ignored=1 WHERE descr='MERCADO TESTE'").run();
  t.write(f, ofxT([...rows, ['20261116', -5, 'CAFE TESTE']], { bal: '-74.00' })); touch(path.join(t.inbox, f)); t.sync();
  const g = (d) => one(t.db, 'SELECT category,cat_manual,ignored FROM tx WHERE descr=?', d);
  assert.deepEqual({ ...g('LOJA TESTE') }, { category: 'Saúde', cat_manual: 1, ignored: 0 });
  assert.equal(g('MERCADO TESTE').ignored, 1, 'ignorar manual preservado');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM tx').n, 4, 'linha nova entrou, nenhuma duplicada');
  assert.equal(byCard(t.db, '2026-12', cardId(t.db, 'Ourocard Visa')).total, 54, '40 + 9 + 5 (a ignorada fica fora)');
  // arquivo renomeado com o mesmo conteúdo também não desfaz a decisão
  t.write('OUROCARD_VISA-Dez_26 (1).ofx', ofxT([...rows, ['20261116', -5, 'CAFE TESTE']], { bal: '-74.00' })); t.sync();
  assert.deepEqual({ ...g('LOJA TESTE') }, { category: 'Saúde', cat_manual: 1, ignored: 0 });
  assert.equal(g('MERCADO TESTE').ignored, 1);
});

test('parser: sinais por TRNTYPE (sem banco)', () => {
  const p = L.parseOFX(ofxT([['20261201', -10, 'PAGAMENTO LOJA', 'PAYMENT'], ['20261201', -10, 'LOJA SEM TEXTO', 'CREDIT'], ['20261201', 10, 'ESTORNO LOJA', 'CREDIT']]), 'OUROCARD_VISA-Dez_26.ofx');
  assert.deepEqual(p.rows.map((r) => r.kind), ['despesa', 'despesa', 'estorno']);
});
