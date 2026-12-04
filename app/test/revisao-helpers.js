'use strict';
// Utilitários dos testes da revisão independente (03/12/2026): app em processo (createApp), servidor em porta efêmera, OFX sintético e fluxo mensal.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { mkTmp, FIXED_TODAY } = require('./helpers');
const Q = require('../queries');
const { createApp } = require('../server');

const acct = { visa: '5522000000001111', elo: '5522000000002222', mc: '5522000000003333' };
let seq = 0;
// Cada chamada cria banco e pasta de entrada novos (temporários). `today` fixo (relógio de teste).
const freePort = () => new Promise((ok) => { const n = require('node:net').createServer(); n.listen(0, '127.0.0.1', () => { const p = n.address().port; n.close(() => ok(p)); }); });
async function newApp({ today = FIXED_TODAY, files = null } = {}) {
  const port = await freePort();
  const dir = mkTmp('rev'); const inbox = path.join(dir, 'inbox'); fs.mkdirSync(inbox);
  const app = createApp({ dbPath: path.join(dir, 'c.sqlite'), inboxDir: inbox, port, env: { TEST_USER: 'teste', TEST_PASS: 'teste123' }, testAllowed: true, today });
  app.db.exec("DELETE FROM tx WHERE manual=1 OR projected=1"); // tira as sementes do app (print do Mercado Pago, pendente do Elo) para isolar o cenário de cada teste
  const drop = (name, text) => { const p = path.join(inbox, name); fs.writeFileSync(p, text, 'latin1'); const t = new Date(Date.now() + (++seq) * 2000); fs.utimesSync(p, t, t); return p; };
  if (files) for (const [n, t] of Object.entries(files)) drop(n, t);
  return { ...app, port, dir, inbox, drop, sync: () => app.imp.syncInbox() };
}
// rows: [AAAAMMDD, valor (negativo = compra), memo]
function ofx({ acc, dtasof, bal, rows }) {
  const tr = rows.map(([d, a, m], i) => `<STMTTRN><TRNTYPE>${a > 0 ? 'CREDIT' : 'DEBIT'}</TRNTYPE>\n<DTPOSTED>${d}</DTPOSTED>\n<TRNAMT>${a.toFixed(2)}</TRNAMT>\n<FITID>${d}${i}</FITID>\n<MEMO>${m}</MEMO>\n</STMTTRN>\n`).join('');
  return `OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\nENCODING:USASCII\nCHARSET:1252\nCOMPRESSION:NONE\nOLDFILEUID:NONE\nNEWFILEUID:NONE\n<OFX>\n<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0</CODE><SEVERITY>INFO</SEVERITY></STATUS><DTSERVER>20261203090833</DTSERVER><LANGUAGE>POR</LANGUAGE><FI><ORG>Banco do Brasil</ORG><FID>1</FID></FI></SONRS></SIGNONMSGSRSV1>\n<CREDITCARDMSGSRSV1><CCSTMTTRNRS><TRNUID>1</TRNUID><STATUS><CODE>0</CODE><SEVERITY>INFO</SEVERITY></STATUS><CCSTMTRS><CURDEF>BRL</CURDEF><CCACCTFROM><ACCTID>\n${acc}\n</ACCTID></CCACCTFROM><BANKTRANLIST>\n<DTSTART>20260101</DTSTART>\n<DTEND>${dtasof}</DTEND>\n${tr}</BANKTRANLIST><LEDGERBAL>\n<BALAMT>${bal.toFixed(2)}</BALAMT>\n<DTASOF>${dtasof}</DTASOF>\n</LEDGERBAL></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>\n`;
}
const flow = (app, m = '2026-12') => Object.fromEntries(Q.summary(app.db, m).flow.map((x) => [x.month, x]));

// Servidor HTTP em porta efêmera (127.0.0.1) sobre o app em processo; devolve req(method,path,body).
async function serve(app) {
  const port = app.port; await new Promise((ok) => app.server.listen(port, '127.0.0.1', ok));
  let cookie = '';
  const req = (method, p, body) => new Promise((ok, no) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const h = { Host: `127.0.0.1:${port}`, Cookie: cookie };
    if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = data.length; } else if (method !== 'GET') h['Content-Type'] = 'application/json';
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => { const sc = res.headers['set-cookie']; if (sc) cookie = sc[0].split(';')[0]; const t = Buffer.concat(c).toString('utf8'); let j = null; try { j = JSON.parse(t); } catch { /* texto */ } ok({ status: res.statusCode, json: j, text: t }); });
    });
    r.on('error', no); if (data) r.write(data); r.end();
  });
  const lg = await req('POST', '/api/login', { username: 'teste', password: 'teste123' });
  if (lg.status !== 200) throw new Error('login de teste falhou: ' + lg.text);
  return { req, port, close: () => app.close() };
}
const cardId = (app, name) => app.db.prepare('SELECT id FROM cards WHERE name=?').get(name).id;

module.exports = { newApp, ofx, acct, flow, serve, Q, cardId };

// Reabre o MESMO banco (simula reiniciar o servidor): fecha o app e cria outro na mesma pasta.
async function reopen(app) {
  const dbPath = require('node:path').join(app.dir, 'c.sqlite'); app.close();
  const port = await freePort();
  const again = createApp({ dbPath, inboxDir: app.inbox, port, env: { TEST_USER: 'teste', TEST_PASS: 'teste123' }, testAllowed: true, today: FIXED_TODAY });
  return { ...again, port, dir: app.dir, inbox: app.inbox, sync: () => again.imp.syncInbox() };
}
module.exports.reopen = reopen;
