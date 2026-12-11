#!/usr/bin/env node
'use strict';
// Instância de desenvolvimento 100% SINTÉTICA (para QA e capturas de tela), em paralelo ao servidor real.
// Cria uma pasta temporária com banco novo, inbox/ e backups/, preenche a inbox com OFX/CSV fictícios (nomes inventados, valores redondos),
// sobe `node app/server.js` com DB_PATH/INBOX_DIR/AUTO_BACKUP_DIR temporários e SEED_LOCAL = seed.local.example.js (nunca a semente pessoal),
// cria conta, receitas e vínculo do extrato pela própria API e mantém o servidor no ar até Ctrl+C.
// Uso: npm run dev:sintetico -- [--port 3100] [--dir <pasta>] [--today AAAA-MM-DD] [--user u] [--pass p] [--keep]
// Recusa a porta 3000 e qualquer banco que seja app/contas.sqlite. Nunca lê Dados Base, backups/ reais nem seed.local.js.
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const APP = path.resolve(__dirname, '..');
const SERVER = path.join(APP, 'server.js');
const FIXTURES = path.join(APP, 'test', 'fixtures');
const SEED_EXAMPLE = path.join(APP, 'seed.local.example.js');
const REAL_DB = path.join(APP, 'contas.sqlite');
const REAL_PORT = 3000;
const DEFAULT_TODAY = '2026-12-03'; // mesma data fixa dos testes: as datas dos dados abaixo giram em torno dela

// ---------- dados fictícios ----------
const r2 = (n) => Math.round(n * 100) / 100;
// OFX de cartão. rows: [AAAAMMDD, valor (negativo = compra), memo]; saldo = -(compras - créditos), como a fatura real.
function ofxCartao(acct, dtasof, rows) {
  const total = r2(rows.reduce((s, [, a]) => s + a, 0));
  const tr = rows.map(([d, a, m], i) => `<STMTTRN><TRNTYPE>${a < 0 ? 'DEBIT' : 'CREDIT'}</TRNTYPE><DTPOSTED>${d}000000[-3:BRT]</DTPOSTED><TRNAMT>${a.toFixed(2)}</TRNAMT><FITID>S${d}${i}</FITID><MEMO>${m}</MEMO></STMTTRN>`).join('\n');
  return `OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n<OFX>\n<SIGNONMSGSRSV1><SONRS><DTSERVER>20261203120000[-3:BRT]</DTSERVER><FI><ORG>Banco Exemplo</ORG></FI></SONRS></SIGNONMSGSRSV1>\n`
    + `<CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>BRL</CURDEF>\n<CCACCTFROM><ACCTID>${acct}</ACCTID></CCACCTFROM>\n<BANKTRANLIST>\n${tr}\n</BANKTRANLIST>\n`
    + `<LEDGERBAL><BALAMT>${total.toFixed(2)}</BALAMT><DTASOF>${dtasof}000000[-3:BRT]</DTASOF></LEDGERBAL>\n</CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1>\n</OFX>\n`;
}
const VISA = '5522000000001111';
const ELO = '5522000000002222';
const FATURAS = {
  // fatura de novembro do Visa soma exatamente 304,20: o "Pagamento fatura" do extrato (fixture) casa com ela
  'OUROCARD_VISA-Nov_26.ofx': ofxCartao(VISA, '20261109', [
    ['20261102', -70, 'POSTO EXEMPLO'], ['20261105', -74.2, 'MERCADO EXEMPLO'], ['20261108', -100, 'SEGURO EXEMPLO'], ['20261115', -60, 'RESTAURANTE EXEMPLO'],
  ]),
  'OUROCARD_VISA-Dez_26.ofx': ofxCartao(VISA, '20261209', [
    ['20261128', -138.4, 'MERCADO EXEMPLO'], ['20261129', -86.5, 'RESTAURANTE EXEMPLO'], ['20261130', -47.9, 'FARMACIA EXEMPLO'], ['20261201', -63.2, 'IFOOD *PEDIDO EXEMPLO'],
    ['20261201', -22.4, 'UBER *TRIP'], ['20261202', -120, 'LOJA TESTE - Parcela 2/3'], ['20261202', -250, 'ELETRO EXEMPLO - Parcela 4/10'],
    ['20261202', -100, 'SEGURO EXEMPLO'], ['20261203', 30, 'ESTORNO LOJA TESTE'],
  ]),
  'OUROCARD_ELO-Nov_26.ofx': ofxCartao(ELO, '20261109', [
    ['20261102', -20, 'GOOGLE GOOGLE'], ['20261103', -110.3, 'MERCADO EXEMPLO'], ['20261110', -25, 'PADARIA EXEMPLO'], ['20261112', -40, 'NETFLIX'],
  ]),
  'OUROCARD_ELO-Dez_26.ofx': ofxCartao(ELO, '20261209', [
    ['20261128', -92.1, 'MERCADO EXEMPLO'], ['20261130', -18.5, 'PADARIA EXEMPLO'], ['20261201', -90, 'LIVRARIA EXEMPLO - Parcela 1/3'],
    ['20261202', -20, 'GOOGLE GOOGLE'], ['20261203', -40, 'NETFLIX'],
  ]),
};
// Fixtures públicas copiadas como estão (a leitura ignora as linhas inválidas delas, de propósito).
const FIXTURES_INBOX = ['nubank-exemplo-2026-12-10.csv']; // cartão Nubank (o nome do arquivo casa com o cartão semeado)
// Extratos de conta: só entram DEPOIS de criar a conta pela API (a 1ª origem vincula sozinha quando há uma única conta ativa).
const EXTRATO_VINCULADO = { from: 'conta-exemplo-vinculada.ofx', as: 'Extrato conta corrente - 122026.ofx' };
// Sem número de conta: vai para a fila de revisão (tela Importar/Conciliação), nunca muda saldo sozinho.
const EXTRATO_REVISAO = { from: 'conta-exemplo-sem-identidade.ofx', as: 'Extrato conta poupanca - 122026.ofx' };

// ---------- salvaguardas ----------
function assertSafe({ port, dbPath, env }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Porta inválida: ${port}`);
  if (port === REAL_PORT) throw new Error(`Recusado: a porta ${REAL_PORT} é do servidor real.`);
  if (path.resolve(dbPath).toLowerCase() === REAL_DB.toLowerCase()) throw new Error('Recusado: o banco apontaria para app/contas.sqlite (banco real).');
  if (path.resolve(env.SEED_LOCAL || '').toLowerCase() !== SEED_EXAMPLE.toLowerCase()) throw new Error('Recusado: SEED_LOCAL deve ser seed.local.example.js (semente fictícia).');
  if (!env.DB_PATH || !env.INBOX_DIR || !env.AUTO_BACKUP_DIR) throw new Error('Recusado: DB_PATH, INBOX_DIR e AUTO_BACKUP_DIR são obrigatórios.');
}

// Variáveis do servidor filho. Parte do env atual, mas SEMPRE fixa os caminhos temporários e a semente de exemplo.
function buildEnv({ port, dir, today = DEFAULT_TODAY, user = 'sintetico', pass = 'sintetico123' }) {
  const env = { ...process.env, PORT: String(port), DB_PATH: path.join(dir, 'contas-sintetico.sqlite'), INBOX_DIR: path.join(dir, 'inbox'), AUTO_BACKUP_DIR: path.join(dir, 'backups'), SEED_LOCAL: SEED_EXAMPLE, TEST_USER: user, TEST_PASS: pass };
  if (today) env.TEST_TODAY = today; else delete env.TEST_TODAY;
  delete env.DADOS_BASE; // nenhum caminho de dados reais herdado
  return env;
}

const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.on('error', no); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });

// Cliente HTTP mínimo (cookie de sessão guardado).
function client(port) {
  let cookie = ''; const agent = new http.Agent({ keepAlive: false });
  const call = (method, p, body) => new Promise((ok, no) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { ...(data !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(cookie ? { Cookie: cookie } : {}) };
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers, agent }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => { const t = Buffer.concat(c).toString('utf8'); let b = t; try { b = JSON.parse(t); } catch { /* texto */ } const sc = res.headers['set-cookie']; if (sc && sc[0]) cookie = sc[0].split(';')[0]; ok({ status: res.statusCode, body: b }); });
    });
    r.on('error', no); r.setTimeout(30000, () => r.destroy(new Error('timeout ' + p))); if (data !== null) r.write(data); r.end();
  });
  return { call, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b === undefined ? {} : b), login: async (username, password) => { const r = await call('POST', '/api/login', { username, password }); if (r.status !== 200) throw new Error('login falhou: ' + r.status); return r; } };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp(port, child, tailOf, ms = 30000) {
  const t0 = Date.now(); const c = client(port);
  while (Date.now() - t0 < ms) {
    if (child.exitCode !== null) throw new Error(`O servidor encerrou (código ${child.exitCode}): ${tailOf()}`);
    try { await c.get('/api/me'); return; } catch { await sleep(150); }
  }
  throw new Error(`O servidor não respondeu na porta ${port} em ${ms / 1000}s: ${tailOf()}`);
}

function rmDir(d) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* arquivo ainda preso: segue */ } }

// Sobe a instância. { port (null = livre), dir (null = temporária), today, user, pass, keep } -> { url, port, dir, dbPath, inbox, backups, env, user, pass, child, api, close }
async function startSintetico({ port = null, dir = null, today = DEFAULT_TODAY, user = 'sintetico', pass = 'sintetico123', keep = false, quiet = true } = {}) {
  const ownDir = !dir;
  const root = dir ? path.resolve(dir) : path.join(os.tmpdir(), `controle-contas-sintetico-${Date.now()}-${process.pid}`);
  if (root === APP || root === path.dirname(APP)) throw new Error('Recusado: a pasta de trabalho não pode ser a do app nem a do projeto.');
  if (fs.existsSync(root) && fs.readdirSync(root).length) throw new Error(`A pasta ${root} não está vazia; informe outra ou apague-a.`);
  const p = port === null || port === undefined ? await freePort() : Number(port);
  const env = buildEnv({ port: p, dir: root, today, user, pass });
  assertSafe({ port: p, dbPath: env.DB_PATH, env });
  const inbox = env.INBOX_DIR; const backups = env.AUTO_BACKUP_DIR;
  fs.mkdirSync(inbox, { recursive: true }); fs.mkdirSync(backups, { recursive: true });
  for (const [n, t] of Object.entries(FATURAS)) fs.writeFileSync(path.join(inbox, n), t, 'latin1');
  for (const f of FIXTURES_INBOX) fs.copyFileSync(path.join(FIXTURES, f), path.join(inbox, f));

  let tail = '';
  const child = spawn(process.execPath, [SERVER], { cwd: APP, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const onData = (d) => { tail = (tail + d.toString('utf8')).slice(-1500); if (!quiet) process.stdout.write(d); };
  child.stdout.on('data', onData); child.stderr.on('data', onData);
  const exited = new Promise((ok) => child.once('exit', ok));
  let closed = false;
  const close = async () => {
    if (closed) return; closed = true;
    if (child.exitCode === null) { child.kill(); await Promise.race([exited, sleep(5000)]); if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* já saiu */ } await Promise.race([exited, sleep(2000)]); } }
    if (ownDir && !keep) rmDir(root);
  };
  try {
    await waitUp(p, child, () => tail.trim().split('\n').slice(-3).join(' | '));
    const api = client(p); await api.login(user, pass);
    // Conta + extrato vinculado (primeira importação inequívoca) + extrato sem identidade (fila de revisão).
    const ac = await api.post('/api/accounts', { name: 'Conta Corrente Exemplo' }); if (ac.status !== 201) throw new Error('criar conta: ' + ac.status);
    fs.copyFileSync(path.join(FIXTURES, EXTRATO_VINCULADO.from), path.join(inbox, EXTRATO_VINCULADO.as));
    fs.copyFileSync(path.join(FIXTURES, EXTRATO_REVISAO.from), path.join(inbox, EXTRATO_REVISAO.as));
    const [y, m] = (today || DEFAULT_TODAY).split('-').map(Number); const ym = (k) => { const d = new Date(Date.UTC(y, m - 1 + k, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
    const receitas = [
      { descr: 'Salário Exemplo', amount: 6500, recurring: true, day: 5, start_month: ym(-2), weekend_rule: 'prev_business', category: 'Salário' },
      { descr: 'Freela Exemplo', amount: 800, recurring: false, date: `${ym(0)}-15`, category: 'Extra' },
    ];
    for (const r of receitas) { const x = await api.post('/api/incomes', r); if (x.status !== 200) throw new Error('criar receita: ' + x.status + ' ' + JSON.stringify(x.body)); }
    // Previsões (tela Previsões): uma mensal no cartão e uma única na conta.
    const cats = (await api.get('/api/categories')).body; const cat = (cats.find((c) => /supermercado/i.test(c.name)) || cats[0]);
    const cartoes = (await api.get('/api/cards')).body; const visa = cartoes.find((c) => /visa/i.test(c.name)) || cartoes[0];
    const contas = (await api.get('/api/accounts')).body;
    if (cat && visa) {
      const prev = [
        { name: 'Compras do mês (previsão)', amount: 600, freq: 'mensal', pay: 'cartao', card_id: visa.id, start: ym(0), category_id: cat.id },
        { name: 'IPVA Exemplo', amount: 900, freq: 'unica', pay: 'conta', account_id: contas[0] && contas[0].id, month: ym(2), day: 10, category_id: cat.id },
      ];
      for (const f of prev) { const x = await api.post('/api/forecasts', f); if (x.status !== 201) throw new Error('criar previsão: ' + x.status + ' ' + JSON.stringify(x.body)); }
    }
    const sy = await api.post('/api/sync'); if (sy.status !== 200) throw new Error('sync: ' + sy.status);
    const url = `http://127.0.0.1:${p}`;
    return { url, port: p, dir: root, dbPath: env.DB_PATH, inbox, backups, env, user, pass, child, api, close };
  } catch (e) { await close(); throw e; }
}

// ---------- CLI ----------
function parseArgs(argv) {
  const o = { port: 3100, dir: null, today: DEFAULT_TODAY, user: 'sintetico', pass: 'sintetico123', keep: false };
  const val = (i, n) => { if (i + 1 >= argv.length) throw new Error(`${n} precisa de um valor`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') o.port = Number(val(i++, a)); else if (a === '--dir') o.dir = val(i++, a); else if (a === '--today') o.today = val(i++, a);
    else if (a === '--user') o.user = val(i++, a); else if (a === '--pass') o.pass = val(i++, a); else if (a === '--keep') o.keep = true;
    else throw new Error(`Argumento desconhecido: ${a}`);
  }
  return o;
}

async function main() {
  let inst; let opts;
  try { opts = parseArgs(process.argv.slice(2)); inst = await startSintetico({ ...opts, quiet: false }); }
  catch (e) { console.error('ERRO: ' + e.message); process.exit(1); }
  const apaga = !opts.dir && !opts.keep;
  console.log(`\nInstância SINTÉTICA no ar: ${inst.url}\n  usuário: ${inst.user}   senha: ${inst.pass}\n  pasta temporária: ${inst.dir}\n  banco: ${inst.dbPath}\n  data simulada: ${inst.env.TEST_TODAY || '(hoje)'}\nCtrl+C encerra${apaga ? ' e apaga a pasta temporária (use --keep para guardar)' : ''}.`);
  let stopping = false;
  const stop = async () => { stopping = true; await inst.close(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  inst.child.once('exit', (c) => { if (stopping) return; console.error(`O servidor encerrou (código ${c}).`); process.exit(c || 1); });
}

if (require.main === module) main();
module.exports = { startSintetico, client, buildEnv, assertSafe, freePort, parseArgs, FATURAS, SEED_EXAMPLE, REAL_DB, DEFAULT_TODAY };
