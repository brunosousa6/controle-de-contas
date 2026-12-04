'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../server');
const DB = require('../db');
const { createAuth } = require('../auth');
const { mkTmp, FIXED_TODAY } = require('./helpers');

const PORT = 3101;
const get = (p) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port: PORT, path: p, headers: { Host: `127.0.0.1:${PORT}` } }, (r) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, buf: Buffer.concat(c) })); }).on('error', no));

test('MIME: png, jpg, jpeg, webp, svg, json com nosniff (diretório public temporário)', async () => {
  const dir = mkTmp('static'); const pub = path.join(dir, 'public'); fs.mkdirSync(path.join(pub, 'logos'), { recursive: true });
  const files = { 'a.png': 'image/png', 'b.jpg': 'image/jpeg', 'c.jpeg': 'image/jpeg', 'd.webp': 'image/webp', 'e.svg': 'image/svg+xml', 'manifest.json': 'application/json' };
  for (const f of Object.keys(files)) fs.writeFileSync(path.join(pub, 'logos', f), 'x');
  fs.writeFileSync(path.join(pub, 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(dir, 'segredo.txt'), 'segredo');
  const app = createApp({ dbPath: path.join(dir, 'x.sqlite'), inboxDir: path.join(dir, 'in'), port: PORT, env: { TEST_USER: 'teste', TEST_PASS: 'teste123' }, testAllowed: true, today: FIXED_TODAY, publicDir: pub });
  await new Promise((ok) => app.server.listen(PORT, '127.0.0.1', ok));
  try {
    for (const [f, mime] of Object.entries(files)) {
      const r = await get(`/logos/${f}`); assert.equal(r.status, 200, f); assert.ok(r.headers['content-type'].startsWith(mime), `${f}: ${r.headers['content-type']}`);
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
    }
    assert.match((await get('/logos/e.svg')).headers['content-security-policy'], /default-src 'none'/);
    assert.equal((await get('/../segredo.txt')).status, 404);
    assert.equal((await get('/%2e%2e/segredo.txt')).status, 404);
    assert.equal((await get('/logos')).status, 404);
  } finally { await new Promise((ok) => app.server.close(ok)); app.close(); }
});

test('usuário inicial: sem credencial falha com mensagem; TEST_USER só vale com DB_PATH; senha mínima 8', () => {
  const dir = mkTmp('auth'); const db = DB.openDb(':memory:'); DB.migrate(db, { dbPath: ':memory:', inboxDir: dir });
  const auth = createAuth(db);
  assert.throws(() => auth.bootstrap({ env: {}, testAllowed: false, envDirs: [dir] }), /Nenhum usuário cadastrado.*user_admin/);
  assert.throws(() => auth.bootstrap({ env: { TEST_USER: 'teste', TEST_PASS: 'teste123' }, testAllowed: false, envDirs: [dir] }), /Nenhum usuário cadastrado/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 0);
  assert.ok(!db.prepare("SELECT 1 FROM users WHERE username='admin'").get());
  fs.writeFileSync(path.join(dir, '.env'), 'user_admin=dono\npass_user_admin=curta\n');
  assert.throws(() => auth.bootstrap({ env: {}, testAllowed: false, envDirs: [dir] }), /inválida/);
  fs.writeFileSync(path.join(dir, '.env'), 'user_admin=dono\npass_user_admin=senhaboa1\n');
  assert.equal(auth.bootstrap({ env: {}, testAllowed: false, envDirs: [dir] }).username, 'dono');
  assert.equal(auth.bootstrap({ env: {}, testAllowed: false, envDirs: [dir] }), null); // só cria com tabela vazia
  const db2 = DB.openDb(':memory:'); DB.migrate(db2, { dbPath: ':memory:', inboxDir: dir });
  assert.equal(createAuth(db2).bootstrap({ env: { TEST_USER: 'teste', TEST_PASS: 'teste123' }, testAllowed: true, envDirs: ['/nao/le'] }).from, 'TEST_USER');
});
