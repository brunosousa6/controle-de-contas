'use strict';
// "Próxima Fatura" do Ourocard: o pagamento da fatura anterior vem com TRNAMT NEGATIVO (sinal de compra) e TRNTYPE=CREDIT. Não pode virar compra. Sintético.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../lib');
const { mk } = require('./helpers');
const Q = require('../queries');

const tr = (type, d, a, m) => `<STMTTRN><TRNTYPE>${type}</TRNTYPE>\n<DTPOSTED>${d}</DTPOSTED>\n<TRNAMT>${a}</TRNAMT>\n<FITID>1</FITID>\n<MEMO>${m}</MEMO>\n</STMTTRN>\n`;
const card = (trs, bal = '0.00') => `OFXHEADER:100\n<OFX><DTSERVER>20261208</DTSERVER><FI><ORG>Banco do Brasil</ORG></FI><CCACCTFROM><ACCTID>\n5522000000001111\n</ACCTID></CCACCTFROM>\n<BANKTRANLIST>\n${trs.join('')}</BANKTRANLIST>\n<LEDGERBAL>\n<BALAMT>${bal}</BALAMT>\n<DTASOF>20261207</DTASOF>\n</LEDGERBAL></OFX>`;
const ROWS = [tr('CREDIT', '20261207', '-950.00', 'PGTO DEBITO CONTA 1234 000001111 200'), tr('PAYMENT', '20261202', '-50.00', 'LOJA TESTE CURITIBA'), tr('DEBIT', '20261203', '-30.00', 'PAGAMENTOS ONLINE LTDA')];

test('parser: CREDIT negativo com texto PGTO é pagamento; compra com "PAGAMENTO" no nome (DEBIT) continua compra; extrato de conta não muda', () => {
  const p = L.parseOFX(card(ROWS), 'OUROCARD_VISA-Proxima_Fatura.ofx');
  assert.deepEqual(p.rows.map((r) => [r.desc.slice(0, 10), r.kind, r.amount]), [['PGTO DEBIT', 'pagamento', 950], ['LOJA TESTE', 'despesa', 50], ['PAGAMENTOS', 'despesa', 30]]);
  const bank = card(ROWS).replace('<CCACCTFROM>', '<BANKACCTFROM>').replace('</CCACCTFROM>', '</BANKACCTFROM>');
  assert.equal(L.parseOFX(bank, 'extrato.ofx').rows[0].kind, 'despesa', 'só vale para extrato de cartão');
});

test('importação: a fatura aberta não soma o pagamento da anterior como gasto', () => {
  const t = mk(); t.write('OUROCARD_VISA-Proxima_Fatura.ofx', card(ROWS)); t.sync();
  const kinds = t.db.prepare("SELECT kind, amount FROM tx WHERE file LIKE '%Proxima%' AND projected=0 ORDER BY amount DESC").all().map((r) => [r.kind, r.amount]);
  assert.deepEqual(kinds, [['pagamento', 950], ['despesa', 50], ['despesa', 30]]);
  const m = t.db.prepare("SELECT month FROM tx WHERE kind='despesa' AND file LIKE '%Proxima%'").get().month;
  assert.equal(Q.summary(t.db, m).byCard.find((c) => c.name === 'Ourocard Visa').total, 80);
});
