'use strict';
// Utilitários de teste (genéricos; o que depende de dados reais fica em test/local): diretório temporário (TEST_TMP ou os.tmpdir) e fábrica de banco+importador em memória.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// Testes públicos rodam com a semente FICTÍCIA (seed.local.example.js), independente de existir seed.local.js; os de test/local usam a semente real do dono.
// O env é herdado por servidores/filhos spawnados pelos testes.
if (/[\\/]test[\\/]local[\\/]/.test((require.main && require.main.filename) || '')) delete process.env.SEED_LOCAL;
else process.env.SEED_LOCAL = path.resolve(__dirname, '..', 'seed.local.example.js');
const DB = require('../db');
const Clock = require('../clock');
const { createImporter } = require('../importer');

const tmpRoot = () => process.env.TEST_TMP || os.tmpdir();
const mkTmp = (name) => fs.mkdtempSync(path.join(tmpRoot(), `contas-${name}-`));
const DADOS_BASE = [process.env.DADOS_BASE, path.resolve(__dirname, '..', '..', 'Dados Base'), path.resolve(__dirname, '..', '..', '..', 'Dados Base')]
  .filter(Boolean).find((d) => fs.existsSync(d)) || path.resolve(__dirname, '..', '..', 'Dados Base');

// Data fixa dos testes (o relógio do servidor é injetável: ver clock.js). Cada arquivo de teste roda em processo próprio, então isto vale para todo o arquivo; quem precisa de outra data chama Clock.setToday.
const FIXED_TODAY = '2026-12-03';
Clock.setToday(FIXED_TODAY);
// Servidores de teste (spawn de server.js) recebem a mesma data: TEST_TODAY só vale junto com DB_PATH.
const testEnv = (extra = {}) => ({ ...process.env, TEST_TODAY: FIXED_TODAY, TEST_USER: 'teste', TEST_PASS: 'teste123', ...extra });

// Arquivos reais (listas fixas em test/local/realdata.js, git-ignorado): novas faturas em 'Dados Base' não entram nos testes. Só carregado sob demanda.
const realdata = () => require('./local/realdata');
// Copia só os nomes da lista (os que existirem em Dados Base) para a pasta de entrada do teste. Dados Base nunca é alterado.
function copyBaseFiles(inbox, names = realdata().COM_HISTORICO) { for (const f of names) { const src = path.join(DADOS_BASE, f); if (!fs.existsSync(src)) throw new Error('Arquivo da lista fixa não existe em Dados Base: ' + f); fs.copyFileSync(src, path.join(inbox, f)); } }

function mk({ files = {}, copyBase = false, seed = copyBase } = {}) {
  const dir = mkTmp('imp'); const inbox = path.join(dir, 'inbox'); fs.mkdirSync(inbox);
  // copyBase: true|'historico' = lista fixa COM_HISTORICO; 'original' = base inicial; 'pdf' = histórico + PDFs do Mercado Pago. Nunca varre a pasta (arquivo novo não entra sozinho).
  if (copyBase) { const R = realdata(); copyBaseFiles(inbox, copyBase === 'original' ? R.ORIGINAL : copyBase === 'pdf' ? R.COM_PDF : R.COM_HISTORICO); }
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(inbox, n), t, 'latin1');
  const db = DB.openDb(':memory:');
  DB.migrate(db, { dbPath: ':memory:', inboxDir: inbox });
  if (!seed) db.prepare("INSERT INTO settings(key,value) VALUES('seed_print_v2','1'),('seed_print_v3','1'),('seed_pending_v1','1'),('seed_recurrences_v1','1')").run();
  const imp = createImporter(db, inbox);
  const sync = () => { const r = imp.syncInbox(); imp.seedPrint(); imp.seedPending(); imp.seedRecurrences(); imp.applyCarry(); return r; };
  return { dir, inbox, db, imp, sync, write: (n, t) => fs.writeFileSync(path.join(inbox, n), t, 'latin1') };
}

const OFX = (acct, dtasof, trns) => `OFXHEADER:100\n<OFX><DTSERVER>20261202130258</DTSERVER><FI><ORG>Banco do Brasil</ORG></FI><CCACCTFROM><ACCTID>\n${acct}\n</ACCTID></CCACCTFROM>\n<BANKTRANLIST>\n${trns.map(([d, a, m]) => `<STMTTRN><TRNTYPE>PAYMENT</TRNTYPE>\n<DTPOSTED>${d}</DTPOSTED>\n<TRNAMT>${a}</TRNAMT>\n<FITID>1</FITID>\n<MEMO>${m}</MEMO>\n</STMTTRN>\n`).join('')}</BANKTRANLIST>\n<LEDGERBAL>\n<BALAMT>-1.00</BALAMT>\n<DTASOF>${dtasof}</DTASOF>\n</LEDGERBAL></OFX>`;
const CSV = (rows) => 'date,title,amount\n' + rows.map(([d, t, a]) => `${d},"${String(t).replace(/"/g, '""')}","${a}"`).join('\n') + '\n';

// Cliente HTTP mínimo para servidores de teste (127.0.0.1:porta, Host correto, cookie de sessão guardado). call() devolve { status, headers, body (JSON ou texto) }.
function httpClient(port) {
  const http = require('node:http'); let cookie = ''; const agent = new http.Agent({ keepAlive: false }); // sem reaproveitar conexão: servidores de teste reiniciam na mesma porta
  const call = (method, p, body, { headers = {}, raw = null } = {}) => new Promise((ok, no) => {
    const data = raw !== null ? raw : body === undefined ? null : JSON.stringify(body);
    const h = { Host: `127.0.0.1:${port}`, ...(data !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers };
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: h, agent }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => { const t = Buffer.concat(c).toString('utf8'); let b = t; try { b = JSON.parse(t); } catch { /* texto */ } const sc = res.headers['set-cookie']; if (sc && sc[0]) cookie = sc[0].split(';')[0]; ok({ status: res.statusCode, headers: res.headers, body: b }); });
    });
    r.on('error', no); if (data !== null) r.write(data); r.end();
  });
  const login = async (u = 'teste', p = 'teste123') => { const r = await call('POST', '/api/login', { username: u, password: p }); if (r.status !== 200) throw new Error('login falhou: ' + r.status); return r; };
  return { call, login, get cookie() { return cookie; }, set cookie(v) { cookie = v; } };
}

module.exports = { mk, mkTmp, tmpRoot, OFX, CSV, DADOS_BASE, FIXED_TODAY, testEnv, copyBaseFiles, httpClient };
