'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../lib');

const csv = (rows) => 'date,title,amount\n' + rows.join('\n') + '\n';

test('CSV: vírgula decimal entre aspas não corta o valor', () => {
  const p = L.parseNubankCSV(csv([
    '2026-11-05,Pagamento recebido,"- 654,32"',
    '2026-11-02,"Limite convertido em saldo na sua conta do Nubank - 7/12","98,76"',
    '2026-11-02,Stream Fulano*Streampar - Parcela 9/12,"11,90"',
    '2026-12-11,Limite convertido em saldo na sua conta do Nubank,"432,10"',
    '2026-12-12,"Loja, Filial ""X""","1.234,56"',
  ]), 'Nubank_2026-12-09.csv');
  const by = (re) => p.rows.find((r) => re.test(r.desc));
  assert.equal(by(/Pagamento/).amount, 654.32);
  assert.equal(by(/Pagamento/).kind, 'pagamento');
  assert.equal(by(/7\/12/).amount, 98.76);
  assert.equal(by(/Parcela 9/).amount, 11.9);
  assert.equal(by(/Nubank$/).amount, 432.1);
  assert.equal(by(/Filial/).amount, 1234.56);
  assert.equal(by(/Filial/).desc, 'Loja, Filial "X"');
  assert.equal(by(/Parcela 9/).inst_n, 9);
  assert.equal(by(/Parcela 9/).base, 'Stream Fulano*Streampar');
  assert.equal(p.dtasof, '2026-12-09');
});

test('CSV: data de vencimento no nome, inclusive com " (1)"', () => {
  assert.equal(L.parseNubankCSV(csv([]), 'Nubank_2027-02-09 (1).csv').dtasof, '2027-02-09');
  assert.equal(L.parseNubankCSV(csv([]), 'fatura.csv').dtasof, null);
});

test('CSV: duas compras iguais no mesmo dia geram uids distintos; reimport gera os mesmos', () => {
  const t = csv(['2026-11-02,Padaria,"10,00"', '2026-11-02,Padaria,"10,00"']);
  const a = L.parseNubankCSV(t, 'Nubank_2026-12-09.csv'), b = L.parseNubankCSV(t, 'Nubank_2026-12-09 (1).csv');
  assert.equal(new Set(a.rows.map((r) => r.uid)).size, 2);
  assert.deepEqual(a.rows.map((r) => r.uid), b.rows.map((r) => r.uid));
});

test('parseMoney', () => {
  assert.equal(L.parseMoney('11,90'), 11.9);
  assert.equal(L.parseMoney('- 654,32'), -654.32);
  assert.equal(L.parseMoney('1.234,56'), 1234.56);
  assert.equal(L.parseMoney('98.76'), 98.76);
  assert.equal(L.parseMoney('1.234'), 1234);
  assert.ok(Number.isNaN(L.parseMoney('abc')));
});

const OFX = (dtasof, trns) => `OFXHEADER:100\n<OFX><DTSERVER>20261202130258</DTSERVER><FI><ORG>Banco do Brasil</ORG></FI><CCACCTFROM><ACCTID>\n4984000000001111\n</ACCTID></CCACCTFROM>\n<BANKTRANLIST>\n${trns}</BANKTRANLIST>\n<LEDGERBAL>\n<BALAMT>-10.00</BALAMT>\n<DTASOF>${dtasof}</DTASOF>\n</LEDGERBAL></OFX>`;
const T = (d, a, m) => `<STMTTRN><TRNTYPE>PAYMENT</TRNTYPE>\n<DTPOSTED>${d}</DTPOSTED>\n<TRNAMT>${a}</TRNAMT>\n<FITID>1</FITID>\n<MEMO>${m}</MEMO>\n</STMTTRN>\n`;

test('OFX: DTASOF, nenhum deslocamento de data nas parcelas, merchant limpo', () => {
  const p = L.parseOFX(OFX('20261205', T('20260922', '-45.00', 'Manual        PARC 03/06 CIDADE      BR') + T('20261104', '-71.23', 'BAR DO ZE RESTAURANTE  CURITIBA      BR') + T('20261105', '1500.00', 'PGTO DEBITO CONTA 1234 000001234  000001')), 'OUROCARD_VISA-Dez_26.ofx');
  assert.equal(p.dtasof, '2026-12-05');
  assert.equal(p.last4, '1111');
  assert.equal(p.org, 'Banco do Brasil');
  assert.equal(p.rows[0].date, '2026-09-22');
  assert.equal(p.rows[0].inst_n, 3);
  assert.equal(p.rows[0].merchant, 'Manual');
  assert.equal(p.rows[1].merchant, 'BAR DO ZE RESTAURANTE');
  assert.equal(p.rows[2].kind, 'pagamento');
  assert.equal(p.source, 'Ourocard Visa');
});

test('OFX: DTASOF zerado vira null', () => {
  assert.equal(L.parseOFX(OFX('00000000', ''), 'x.ofx').dtasof, null);
});

test('merchantOf', () => {
  assert.equal(L.merchantOf('IFD 12345678 FULANO DE CURITIBA      BR'), 'FULANO DE');
  assert.equal(L.merchantOf('FARMACIA E DROGARIA EXECURITIBA      BR'), 'FARMACIA E DROGARIA EXE');
  assert.equal(L.merchantOf('MP*MERCADOLIV PARC 02/09 OSASCO      BR'), 'MP*MERCADOLIV');
  assert.equal(L.merchantOf('MERCADOLIVRE* PARC 03/03 JOINVILLE   BR'), 'MERCADOLIVRE');
  assert.equal(L.merchantOf('JUROS SAQUE PIX                      BR'), 'JUROS SAQUE PIX');
});

test('categoria: MP*MERCADOLIV casa com regra de Compras', () => {
  assert.ok(L.SEED_RULES.some(([p, c]) => c === 'Compras' && L.norm('MP*MERCADOLIV PARC 02/09').includes(L.norm(p))));
});

// ---------- marcas ----------
const MF = [
  { key: 'ifood', name: 'iFood', file: null, color: '#EA1D2C', patterns: ['IFOOD', 'IFD '] },
  { key: 'mercadolivre', name: 'Mercado Livre', file: null, patterns: ['MERCADOLIV'] },
  { key: 'visa', name: 'Visa', file: 'visa.png', patterns: ['VISA'] },
  { key: 'elo', name: 'Elo', file: 'elo.png', patterns: ['ELO CARD', 'CARTAO ELO'] },
  { key: 'chatgpt', name: 'ChatGPT', file: 'chatgpt.png', patterns: ['CHATGP', 'OPENAI'] },
  { key: 'veloe', name: 'Veloe', file: 'veloe.svg', patterns: ['VELOE'] },
  { key: 'google', name: 'Google', file: 'google.png', patterns: ['GOOGLE'] },
];
test('brandOf: ordem do manifest e fronteira de palavra', () => {
  assert.equal(L.brandOf('DL GOOGLE ChatGP', MF).key, 'chatgpt');
  assert.equal(L.brandOf('GOOGLE *YouTube', MF).key, 'google');
  assert.equal(L.brandOf('VELOE', MF).key, 'veloe');
  assert.equal(L.brandOf('Veloe Tag Pedagio', MF).key, 'veloe');
  assert.notEqual(L.brandOf('VELOE', MF)?.key, 'elo');
  assert.equal(L.brandOf('MP*MERCADOLIV PARC 02/09', MF).key, 'mercadolivre');
  assert.equal(L.brandOf('IFD 12345678 FULANO DE', MF).key, 'ifood');
  assert.equal(L.brandOf('IFOODCOM AGENCIA DE R', MF).key, 'ifood');
  assert.equal(L.brandOf('PRIVISAO LTDA', MF), null);
  assert.equal(L.brandOf('PADARIA DO ZE', MF), null);
});
test('brandOf: entrada com file null devolve marca sem arquivo', () => {
  const b = L.brandOf('IFOODCOM', MF);
  assert.equal(b.name, 'iFood'); assert.equal(b.file, null); assert.equal(b.color, '#EA1D2C');
});
test('brandOf: sem manifest = null, e manifest real (se existir) respeita regras', () => {
  assert.equal(L.brandOf('QUALQUER', []), null);
  assert.equal(L.loadManifest('/nao/existe.json').length, 0);
  const real = path.join(__dirname, '..', 'public', 'logos', 'manifest.json');
  if (!fs.existsSync(real)) return;
  const m = L.loadManifest(real);
  assert.equal(L.brandOf('DL GOOGLE ChatGP', m).key, 'chatgpt');
  assert.equal(L.brandOf('VELOE', m).key, 'veloe');
  assert.equal(L.brandOf('MP*MERCADOLIV PARC 02/09', m).key, 'mercadolivre');
});
