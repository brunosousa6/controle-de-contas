'use strict';
// 3.5 (segurança local) e V32: requisição sem sessão, entrada malformada, arquivo grande/inválido, cabeçalhos, sessão (expiração, ociosidade, revogação) e limite de tentativas.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const DB = require('../db');
const { createAuth } = require('../auth');
const { createApp } = require('../server');
const M = require('../mercadopago');
const { mkTmp, FIXED_TODAY, httpClient } = require('./helpers');

async function open(port, env = {}) {
  const dir = mkTmp('sec');
  const app = createApp({ dbPath: path.join(dir, 'contas.sqlite'), inboxDir: path.join(dir, 'in'), port, env: { TEST_USER: 'teste', TEST_PASS: 'teste123', ...env }, testAllowed: true, today: FIXED_TODAY });
  await new Promise((ok) => app.server.listen(port, '127.0.0.1', ok));
  return { app, dir, c: httpClient(port) };
}
const shut = (app) => new Promise((ok) => { app.server.close(ok); app.close(); });
const NEW_ROUTES = [['GET', '/api/backup/status'], ['POST', '/api/backup/run'], ['POST', '/api/backup/restore'], ['POST', '/api/backup/restore/cancel'], ['POST', '/api/backup/export'], ['POST', '/api/backup/import']];

test('V32 sem sessão: todas as rotas de backup respondem 401 (mesmo com corpo malformado), sem vazar dados e sem cache', async () => {
  const { app, c } = await open(3123);
  try {
    for (const [m, p] of NEW_ROUTES) {
      for (const raw of m === 'GET' ? [null] : ['{}', '{ não é json', '[]']) {
        const r = await c.call(m, p, undefined, raw === null ? {} : { raw }); assert.equal(r.status, 401, `${m} ${p}`); assert.deepEqual(Object.keys(r.body), ['error']);
        assert.equal(r.headers['cache-control'], 'no-store');
      }
    }
    assert.equal((await c.call('GET', '/api/summary')).status, 401);
    const me = await c.call('GET', '/api/me'); assert.equal(me.status, 401); assert.equal(me.headers['cache-control'], 'no-store');
  } finally { await shut(app); }
});

test('V32 entrada malformada nas rotas de backup: JSON inválido, não-objeto, tipo de conteúdo errado e corpo grande demais', async () => {
  const { app, c } = await open(3123); await c.login();
  try {
    for (const [m, p] of NEW_ROUTES.filter(([mm]) => mm === 'POST')) {
      assert.equal((await c.call(m, p, undefined, { raw: '{ inválido' })).status, 400, `${p} json inválido`);
      assert.equal((await c.call(m, p, undefined, { raw: '[1,2]' })).status, 400, `${p} array`);
      assert.equal((await c.call(m, p, undefined, { raw: '{}', headers: { 'Content-Type': 'text/xml' } })).status, 415, `${p} tipo`);
      const big = await c.call(m, p, undefined, { raw: JSON.stringify({ x: 'a'.repeat(20000) }) }); assert.equal(big.status, 413, `${p} grande`);
    }
    assert.equal((await c.call('POST', '/api/backup/export', {})).status, 400); assert.equal((await c.call('POST', '/api/backup/import', {})).status, 400);
    assert.equal((await c.call('POST', '/api/backup/restore', {})).status, 400);
    assert.equal((await c.call('GET', '/api/backup/nao-existe')).status, 404);
  } finally { await shut(app); }
});

test('V32 cabeçalho Cache-Control: no-store em toda resposta /api (sucesso, erro, 404, login recusado)', async () => {
  const { app, c } = await open(3123);
  try {
    const bad = await c.call('POST', '/api/login', { username: 'teste', password: 'errada' }); assert.equal(bad.status, 401); assert.equal(bad.headers['cache-control'], 'no-store');
    await c.login();
    for (const [m, p, b] of [['GET', '/api/me'], ['GET', '/api/summary'], ['GET', '/api/cards'], ['GET', '/api/backup/status'], ['GET', '/api/nao-existe'], ['POST', '/api/transactions', {}], ['POST', '/api/logout']]) {
      const r = await c.call(m, p, b); assert.equal(r.headers['cache-control'], 'no-store', `${m} ${p} (${r.status})`);
    }
  } finally { await shut(app); }
});

test('V32 upload: tamanho declarado acima do limite é recusado antes de ler (413); arquivo/nome inválido recusado', async () => {
  const { app, c, dir } = await open(3123); await c.login();
  try {
    // Content-Length declarado de 25 MB: a resposta 413 vem sem esperar o corpo.
    const r = await new Promise((ok, no) => {
      const req = http.request({ host: '127.0.0.1', port: 3123, method: 'POST', path: '/api/upload?name=grande.csv', agent: new http.Agent({ keepAlive: false }),
        headers: { Host: '127.0.0.1:3123', 'Content-Type': 'application/octet-stream', 'Content-Length': 25e6, Cookie: c.cookie } }, (res) => { res.resume(); res.on('end', () => ok({ status: res.statusCode, headers: res.headers })); });
      req.on('error', (e) => (e.code === 'ECONNRESET' ? ok({ status: 'reset' }) : no(e))); req.write('a,b\n'); setTimeout(() => req.destroy(), 3000).unref();
    });
    assert.equal(r.status, 413); assert.equal(r.headers['cache-control'], 'no-store');
    const up = (name, raw) => c.call('POST', `/api/upload?name=${encodeURIComponent(name)}`, undefined, { raw, headers: { 'Content-Type': 'application/octet-stream' } });
    assert.equal((await up('x.exe', 'abc')).status, 400); assert.equal((await up('', 'abc')).status, 400); assert.equal((await up('x.csv', '')).status, 400);
    assert.equal((await up('falso.pdf', 'isto não é um PDF')).status, 400);
    assert.equal((await up('.oculto.csv', 'a')).status, 400);
    assert.equal((await up('x'.repeat(200) + '.csv', 'a')).status, 400);
    // nome com caminho vira só o nome do arquivo, dentro da pasta de entrada
    const ok = await up('..\\..\\fora.csv', 'date,title,amount\n2026-11-03,"Mercado Exemplo",10.00\n'); assert.equal(ok.status, 200); assert.equal(ok.body.file, 'fora.csv');
    assert.ok(fs.existsSync(path.join(dir, 'in', 'fora.csv'))); assert.equal(fs.existsSync(path.join(path.dirname(dir), 'fora.csv')), false);
  } finally { await shut(app); }
});

test('V32 limite de tentativas de login: 5 erros bloqueiam (429), inclusive com a senha certa', async () => {
  const { app, c } = await open(3124);
  try {
    for (let i = 0; i < 5; i++) assert.equal((await c.call('POST', '/api/login', { username: 'teste', password: 'errada' + i })).status, 401);
    const blocked = await c.call('POST', '/api/login', { username: 'teste', password: 'teste123' }); assert.equal(blocked.status, 429); assert.equal(blocked.headers['cache-control'], 'no-store');
    assert.equal((await c.call('GET', '/api/me')).status, 401);
  } finally { await shut(app); }
});

test('V32 importação de cópia criptografada também tem limite de tentativas (senha errada repetida)', async () => {
  const { app, c, dir } = await open(3124); await c.login();
  try {
    const f = path.join(dir, 'x.ccbk'); fs.writeFileSync(f, Buffer.concat([Buffer.from('CCBK'), Buffer.from([1, 14, 8, 1]), Buffer.alloc(100, 3)]));
    for (let i = 0; i < 5; i++) assert.equal((await c.call('POST', '/api/backup/import', { file: f, password: 'senha-errada-' + i })).status, 401);
    assert.equal((await c.call('POST', '/api/backup/import', { file: f, password: 'outra' })).status, 429);
  } finally { await shut(app); }
});

test('sessão: cookie HttpOnly/SameSite, validade configurável, logout revoga, troca de senha encerra as outras', async () => {
  const { app, c } = await open(3123, { SESSION_MAX_DAYS: '2' });
  try {
    const lg = await c.login(); const sc = lg.headers['set-cookie'][0]; assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Max-Age=172800\b/);
    assert.equal((await c.call('GET', '/api/me')).status, 200);
    const c2 = httpClient(3123); await c2.login(); assert.equal((await c2.call('GET', '/api/me')).status, 200);
    const ch = await c.call('POST', '/api/user', { current_password: 'teste123', new_password: 'nova-senha-123' }); assert.equal(ch.status, 200);
    assert.equal((await c2.call('GET', '/api/me')).status, 401, 'a outra sessão foi encerrada'); assert.equal((await c.call('GET', '/api/me')).status, 200, 'a atual continua');
    assert.equal((await c.call('POST', '/api/logout', {})).status, 200); assert.equal((await c.call('GET', '/api/me')).status, 401);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0, 'nenhuma sessão sobra');
  } finally { await shut(app); }
});

test('sessão: expiração por inatividade (configurável) e por tempo absoluto; sessão expirada some do banco', async () => {
  const { app, c } = await open(3123, { SESSION_IDLE_MIN: '5' });
  try {
    await c.login(); assert.equal((await c.call('GET', '/api/me')).status, 200);
    app.db.prepare('UPDATE sessions SET last_seen=?').run(Date.now() - 4 * 60000); assert.equal((await c.call('GET', '/api/me')).status, 200, 'dentro do limite ocioso');
    app.db.prepare('UPDATE sessions SET last_seen=?').run(Date.now() - 6 * 60000); assert.equal((await c.call('GET', '/api/me')).status, 401, 'ociosa por mais de 5 min');
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
    await c.login(); app.db.prepare('UPDATE sessions SET expires=?').run(Date.now() - 1000); assert.equal((await c.call('GET', '/api/summary')).status, 401, 'prazo absoluto vencido');
  } finally { await shut(app); }
});

test('sessão (unidade): last_seen só é regravado após 1 min; sessão antiga sem last_seen vale como vista agora', () => {
  const db = DB.openDb(':memory:'); DB.migrate(db, { dbPath: ':memory:', inboxDir: mkTmp('sec2') });
  let t = 1e12; const auth = createAuth(db, { idleMs: 10 * 60000, maxMs: 3600000, now: () => t });
  auth.setUser(null, 'fulano', 'senha-de-teste'); const uid = db.prepare('SELECT id FROM users').get().id; const tok = auth.newSession(uid);
  const req = { headers: { cookie: `sid=${tok}` } }; const seen = () => db.prepare('SELECT last_seen FROM sessions').get().last_seen;
  assert.equal(seen(), 1e12); t += 10000; assert.ok(auth.sessionUser(req)); assert.equal(seen(), 1e12, 'sem escrita a cada requisição'); t += 51000; assert.ok(auth.sessionUser(req)); assert.equal(seen(), t);
  t += 11 * 60000; assert.equal(auth.sessionUser(req), null, 'ociosa'); assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
  const tok2 = auth.newSession(uid); db.prepare('UPDATE sessions SET last_seen=NULL').run(); assert.ok(auth.sessionUser({ headers: { cookie: `sid=${tok2}` } })); assert.equal(seen(), t);
  t += 2 * 3600000; assert.equal(auth.sessionUser({ headers: { cookie: `sid=${tok2}` } }), null, 'tempo absoluto');
  db.close();
});

test('cabeçalhos e origem: Host/Origin estranhos são recusados e o servidor só escuta em 127.0.0.1', async () => {
  const { app, c } = await open(3123); await c.login();
  try {
    assert.equal((await c.call('GET', '/api/me', undefined, { headers: { Host: 'exemplo.com' } })).status, 403);
    assert.equal((await c.call('POST', '/api/backup/run', {}, { headers: { Origin: 'http://exemplo.com' } })).status, 403);
    assert.equal((await c.call('POST', '/api/backup/run', {}, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    const addr = app.server.address(); assert.equal(addr.address, '127.0.0.1');
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /\.listen\(port, '127\.0\.0\.1'/, 'start() mantém o bind local');
  } finally { await shut(app); }
});

test('PDF: leitura tem tempo limite e tamanho máximo, sem shell, sem temporários; arquivo inválido vira erro, não exceção', () => {
  assert.ok(Number.isFinite(M.SYNC_TIMEOUT_MS) && M.SYNC_TIMEOUT_MS > 0 && M.SYNC_TIMEOUT_MS <= 30000);
  assert.ok(M.MAX_PDF_BYTES > 0 && M.MAX_PDF_BYTES <= 16 * 1024 * 1024);
  const src = fs.readFileSync(path.join(__dirname, '..', 'mercadopago.js'), 'utf8');
  assert.equal(/shell\s*:\s*true/.test(src), false, 'nunca shell'); assert.equal((src.match(/maxBuffer/g) || []).length >= 2, true);
  const dir = mkTmp('pdf'); const f = path.join(dir, 'falso.pdf'); fs.writeFileSync(f, '%PDF-1.4\nisto está corrompido\n%%EOF\n');
  const before = fs.readdirSync(dir); const r = M.readPdfTextSync(f);
  assert.ok(r && (r.error || typeof r.text === 'string')); assert.deepEqual(fs.readdirSync(dir), before, 'nenhum arquivo temporário criado');
  if (r.text !== undefined) assert.equal(M.parseMercadoPago(r.text, 'falso.pdf').status, 'ignorado', 'texto qualquer nunca vira lançamento');
});
