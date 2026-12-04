'use strict';
// Extrato de conta corrente (OFX com BANKACCTFROM) não pode virar cartão: só atualiza o saldo informado da conta.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mk } = require('./helpers');

const BANK = (bal, dtasof) => `OFXHEADER:100\n<OFX><SIGNONMSGSRSV1><SONRS><DTSERVER>20261201120000[-3:BRT]</DTSERVER></SONRS></SIGNONMSGSRSV1><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL</CURDEF>
<BANKACCTFROM><BANKID>1</BANKID><BRANCHID>1234</BRANCHID><ACCTID>00000-0</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261125000000[-3:BRT]</DTSTART><DTEND>${dtasof}</DTEND>
<STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20261201000000[-3:BRT]</DTPOSTED><TRNAMT>8150.00</TRNAMT><FITID>1</FITID><NAME>Pix - Recebido</NAME><MEMO>01/12 09:23 FULANO</MEMO></STMTTRN>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261201000000[-3:BRT]</DTPOSTED><TRNAMT>-3000.00</TRNAMT><FITID>2</FITID><NAME>Pix - Enviado</NAME><MEMO>01/12 09:24 CONJUNTA</MEMO></STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>${bal}</BALAMT><DTASOF>${dtasof}</DTASOF></LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

test('extrato de conta corrente: vira saldo da conta, sem cartão e sem lançamentos', () => {
  const t = mk({ files: { 'Extrato conta corrente - 122026.ofx': BANK('1234.56', '20261201000000[-3:BRT]') } });
  t.db.prepare("INSERT INTO accounts(name,active) VALUES('Banco do Brasil',1)").run();
  const cards0 = t.db.prepare('SELECT COUNT(*) n FROM cards').get().n;
  const r = t.sync().find((x) => x.file.startsWith('Extrato'));
  assert.equal(r.bank, true);
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM cards').get().n, cards0);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM tx WHERE file LIKE 'Extrato%'").get().n, 0);
  assert.deepEqual({ ...t.db.prepare('SELECT date,balance FROM account_balances').get() }, { date: '2026-12-01', balance: 1234.56 });
  const im = t.db.prepare("SELECT card_id,month FROM imports WHERE file LIKE 'Extrato%'").get();
  assert.equal(im.card_id, null); assert.equal(im.month, null);
});

test('extrato de conta corrente: limpa o cartão fantasma gravado por importação antiga do mesmo arquivo', () => {
  const f = 'Extrato conta corrente - 122026.ofx';
  const t = mk({ files: { [f]: BANK('1234.56', '20261201000000[-3:BRT]') } });
  t.db.prepare("INSERT INTO accounts(name,active) VALUES('Banco do Brasil',1)").run();
  const cid = Number(t.db.prepare("INSERT INTO cards(name,due_day) VALUES('Cartão 9999',4)").run().lastInsertRowid);
  t.db.prepare("INSERT INTO tx(uid,source,card_id,date,charge_date,month,descr,base,amount,kind,category,modality,file,manual,projected) VALUES('x#1','Cartão 9999',?,'2026-12-01','2026-12-01','2026-12','Pix','Pix',3000,'despesa','Outros','avista',?,0,0)").run(cid, f);
  // mesmo mtime/tamanho do arquivo (versão antiga já tinha importado este arquivo): precisa refazer mesmo assim
  const st = require('node:fs').statSync(require('node:path').join(t.inbox, f));
  t.db.prepare("INSERT INTO imports(file,mtime,size,source,rows,added,card_id,month) VALUES(?,?,?,'Cartão 9999',1,1,?,'2026-12')").run(f, st.mtimeMs | 0, st.size, cid);
  t.sync();
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM cards WHERE id=?').get(cid).n, 0);
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM tx WHERE file=?').get(f).n, 0);
  assert.equal(t.db.prepare('SELECT card_id FROM imports WHERE file=?').get(f).card_id, null);
  assert.equal(t.db.prepare('SELECT balance FROM account_balances').get().balance, 1234.56);
});
