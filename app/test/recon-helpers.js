'use strict';
// Cenários SINTÉTICOS (nomes e valores inventados) para os testes de vínculo de extrato e de conciliação.
const Loans = require('../loans');

// Extrato de conta corrente (OFX com BANKACCTFROM). rows: [AAAAMMDD, valor (negativo = saída), NAME, MEMO]
function bank({ acct = '11111-1', bankId = '001', branch = '0001', cur = 'BRL', dtasof = '20261203', bal = '1000.00', org = 'Banco Teste', rows = [] } = {}) {
  const acctTag = acct === null ? '' : `<ACCTID>${acct}</ACCTID>`;
  const tr = rows.map(([d, a, n, m], i) => `<STMTTRN><TRNTYPE>${a > 0 ? 'CREDIT' : 'DEBIT'}</TRNTYPE><DTPOSTED>${d}000000[-3:BRT]</DTPOSTED><TRNAMT>${a.toFixed(2)}</TRNAMT><FITID>${d}${i}</FITID><NAME>${n}</NAME><MEMO>${m}</MEMO></STMTTRN>`).join('\n');
  return `OFXHEADER:100\n<OFX><SIGNONMSGSRSV1><SONRS><DTSERVER>20261203120000[-3:BRT]</DTSERVER><FI><ORG>${org}</ORG></FI></SONRS></SIGNONMSGSRSV1><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>${cur}</CURDEF>\n`
    + `<BANKACCTFROM><BANKID>${bankId}</BANKID><BRANCHID>${branch}</BRANCHID>${acctTag}<ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM>\n<BANKTRANLIST><DTSTART>20261101000000[-3:BRT]</DTSTART><DTEND>${dtasof}000000[-3:BRT]</DTEND>\n${tr}\n</BANKTRANLIST>`
    + `<LEDGERBAL><BALAMT>${bal}</BALAMT><DTASOF>${dtasof}000000[-3:BRT]</DTASOF></LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
}
const one = (db, sql, ...a) => db.prepare(sql).get(...a);
const all = (db, sql, ...a) => db.prepare(sql).all(...a).map((r) => ({ ...r }));

// Conta "Conta A"; cartão "Cartão Aurora" com fatura de dezembro (R$ 98,20, vence 09/12) e financiamento "Financiamento Alfa" (parcela de R$ 950,00 vence 07/12).
function scene(t, { loan = true, invoice = 98.2 } = {}) {
  const { db } = t;
  const acc = Number(db.prepare("INSERT INTO accounts(name,active) VALUES('Conta A',1)").run().lastInsertRowid);
  const card = Number(db.prepare("INSERT INTO cards(name,issuer,due_day,closing_day) VALUES('Cartão Aurora','Aurora',9,2)").run().lastInsertRowid);
  if (invoice) db.prepare(`INSERT INTO tx(uid,source,card_id,date,charge_date,month,due_date,due_real,descr,base,amount,kind,category,modality,projected,manual)
    VALUES('sint#1','Cartão Aurora',?,'2026-11-20','2026-12-09','2026-12','2026-12-09',1,'Loja Teste','Loja Teste',?,'despesa','Outros','Crédito à vista',0,0)`).run(card, invoice);
  const l = loan ? Loans.createLoan(db, { name: 'Financiamento Alfa', lender: 'Banco Alfa', principal: 9000, installment: 950, total_n: 12, first_due: '2026-12-07' }).loan : null;
  return { acc, card, loan: l && l.id, fatura: `fatura:${card}:2026-12`, parcela: l ? `parcela:${l.id}:1` : null };
}

module.exports = { bank, one, all, scene };
