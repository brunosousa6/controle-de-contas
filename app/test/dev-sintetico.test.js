'use strict';
// G0/T02: instância sintética paralela (scripts/dev-sintetico.js). Sobe um servidor filho em porta livre, com banco/inbox/backups temporários
// e a semente fictícia, e confere que as telas teriam dados. Nada aqui toca app/contas.sqlite nem a porta 3000.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../scripts/dev-sintetico');

const APP = path.resolve(__dirname, '..');

test('salvaguardas: recusa porta 3000, banco real e semente pessoal', () => {
  const dir = path.join(require('node:os').tmpdir(), 'cc-sint-guard');
  const ok = D.buildEnv({ port: 3199, dir });
  assert.doesNotThrow(() => D.assertSafe({ port: 3199, dbPath: ok.DB_PATH, env: ok }));
  assert.throws(() => D.assertSafe({ port: 3000, dbPath: ok.DB_PATH, env: ok }), /porta 3000/);
  assert.throws(() => D.assertSafe({ port: 3199, dbPath: path.join(APP, 'contas.sqlite'), env: ok }), /banco real/);
  assert.throws(() => D.assertSafe({ port: 3199, dbPath: ok.DB_PATH, env: { ...ok, SEED_LOCAL: path.join(APP, 'seed.local.js') } }), /SEED_LOCAL/);
  assert.throws(() => D.assertSafe({ port: 3199, dbPath: ok.DB_PATH, env: { ...ok, SEED_LOCAL: undefined } }), /SEED_LOCAL/);
});

test('buildEnv: caminhos temporários, semente de exemplo e sem Dados Base herdado', () => {
  const prev = process.env.DADOS_BASE; process.env.DADOS_BASE = 'C:/qualquer';
  try {
    const dir = path.join(require('node:os').tmpdir(), 'cc-sint-env');
    const e = D.buildEnv({ port: 3199, dir, today: '2026-12-03' });
    assert.equal(e.PORT, '3199'); assert.equal(e.SEED_LOCAL, path.join(APP, 'seed.local.example.js'));
    assert.equal(e.DADOS_BASE, undefined);
    assert.equal(e.TEST_USER, 'sintetico'); assert.equal(e.TEST_TODAY, '2026-12-03');
    for (const k of ['DB_PATH', 'INBOX_DIR', 'AUTO_BACKUP_DIR']) assert.ok(e[k].startsWith(dir), k);
    assert.notEqual(path.resolve(e.DB_PATH), path.join(APP, 'contas.sqlite'));
  } finally { if (prev === undefined) delete process.env.DADOS_BASE; else process.env.DADOS_BASE = prev; }
});

test('instância sintética: sobe, loga, as telas têm dados e o encerramento limpa tudo', async (t) => {
  const inst = await D.startSintetico({});
  let closed = false; t.after(async () => { if (!closed) await inst.close(); });
  assert.match(inst.url, /^http:\/\/127\.0\.0\.1:\d+$/); assert.notEqual(inst.port, 3000);
  assert.ok(fs.existsSync(inst.dbPath) && fs.existsSync(inst.inbox) && fs.existsSync(inst.backups));
  // o ambiente do filho nunca aponta para o banco real nem para a semente pessoal
  assert.notEqual(path.resolve(inst.env.DB_PATH).toLowerCase(), path.join(APP, 'contas.sqlite').toLowerCase());
  assert.equal(path.resolve(inst.env.SEED_LOCAL), path.join(APP, 'seed.local.example.js'));
  assert.ok(inst.env.DB_PATH.startsWith(inst.dir) && inst.env.INBOX_DIR.startsWith(inst.dir) && inst.env.AUTO_BACKUP_DIR.startsWith(inst.dir));
  const { api } = inst;
  const get = async (p) => { const r = await api.get(p); assert.equal(r.status, 200, p); return r.body; };
  const arr = (b, k) => (k ? b[k] : b);
  const MES = '2026-12';
  // [rota, onde está a lista (null = o corpo é a lista)]
  const listas = [['/api/cards', null], ['/api/accounts', null], [`/api/transactions?month=${MES}`, null], ['/api/loans', null], ['/api/categories', null],
    ['/api/recurrences', 'items'], ['/api/forecasts', 'items'], [`/api/incomes?month=${MES}`, null], ['/api/rules', 'items'], ['/api/imports', 'items'], ['/api/imports/reviews', 'items']];
  for (const [rota, k] of listas) { const l = arr(await get(rota), k); assert.ok(Array.isArray(l) && l.length > 0, `${rota} vazio`); }
  const sum = await get(`/api/summary?month=${MES}`);
  assert.ok(sum.byCard.length > 0 && sum.byCategory.length > 0 && sum.hasIncome, 'resumo (visão) vazio');
  assert.ok((await get(`/api/insights?month=${MES}`)).insights.length > 0, 'alertas vazios');
  const cf = await get('/api/cashflow'); assert.ok(cf.hasAnchor && cf.daily.length > 0 && cf.events.length > 0, 'saldo/fluxo vazio');
  const rc = await get('/api/reconcile'); assert.ok(Object.values(rc.counts).some((n) => n > 0), 'conciliação vazia');
  const ip = await get('/api/invoice-payments'); assert.ok(ip.items.length > 0 && ip.diagnosis.length > 0, 'pagamentos de fatura vazios');
  const bk = await get('/api/backup/status'); assert.ok(path.resolve(bk.dir).startsWith(path.resolve(inst.dir)), 'backups fora da pasta temporária');
  assert.equal((await get('/api/me')).username, 'sintetico');
  // sem sessão não entra
  assert.equal((await D.client(inst.port).get('/api/cards')).status, 401);
  // encerra: filho morto e pasta temporária apagada
  const { child, dir } = inst;
  await inst.close(); closed = true;
  assert.notEqual(child.exitCode === null && child.signalCode === null, true, 'processo filho ainda vivo');
  assert.equal(fs.existsSync(dir), false, 'pasta temporária não foi apagada');
});

test('--dir informado não é apagado ao encerrar; pasta não vazia é recusada', async () => {
  const dir = path.join(require('node:os').tmpdir(), `cc-sint-dir-${process.pid}-${Date.now()}`);
  const inst = await D.startSintetico({ dir });
  try { await assert.rejects(D.startSintetico({ dir }), /não está vazia/); } finally { await inst.close(); }
  try { assert.ok(fs.existsSync(dir), 'pasta passada por --dir deve permanecer'); } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
