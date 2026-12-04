'use strict';
// 3.5: backup manual/automático, cópia corrompida, restauração assistida (cópia de segurança + rollback), esquema antigo/futuro e cópia criptografada.
// V31 (backup, corrupção, restauração), V38 (restauração de esquema antigo migra; esquema futuro recusado). Tudo em pastas temporárias e dados sintéticos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const DB = require('../db');
const AB = require('../autobackup');
const B = require('../backup');
const { createApp } = require('../server');
const { mkTmp, FIXED_TODAY, httpClient } = require('./helpers');

const V1 = fs.readFileSync(path.join(__dirname, 'fixtures', 'v1-schema.sql'), 'utf8');
const PORT = 3121;
const RESTORE = { confirm: 'RESTAURAR' };

// Banco de teste num diretório próprio: <dir>/contas.sqlite, cópias em <dir>/backups (padrão do modo de teste: nunca a pasta real).
async function open(dir, env = {}, port = PORT) {
  const app = createApp({ dbPath: path.join(dir, 'contas.sqlite'), inboxDir: path.join(dir, 'in'), port, env: { TEST_USER: 'teste', TEST_PASS: 'teste123', ...env }, testAllowed: true, today: FIXED_TODAY });
  await new Promise((ok) => app.server.listen(port, '127.0.0.1', ok));
  const c = httpClient(port); try { await c.login(); } catch (e) { await shut(app); throw e; }
  return { app, c, bk: app.backupDir };
}
const shut = (app) => new Promise((ok) => { app.server.close(ok); app.close(); });
const setting = (app, k) => { const r = app.db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : null; };
const setSetting = (app, k, v) => app.db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
// Cópia sintética com user_version escolhido (a partir de um banco v5 recém-criado).
function v5Copy(dir, name, version) {
  const f = path.join(dir, name); const db = DB.openDb(':memory:'); DB.migrate(db, { dbPath: ':memory:', inboxDir: dir });
  db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`); db.close();
  const c = new DatabaseSync(f); c.exec('PRAGMA journal_mode=DELETE'); c.exec(`PRAGMA user_version = ${version}`); c.close(); return f;
}
function v1Copy(dir, name) {
  const f = path.join(dir, name); const db = new DatabaseSync(f); db.exec(V1);
  require('../auth').createAuth(db).setUser(null, 'teste', 'teste123'); // mesmo usuário do teste: o login depois da restauração continua valendo
  db.prepare(`INSERT INTO tx(uid,source,date,charge_date,month,descr,base,amount,kind,category,cat_manual,modality,projected,manual,ignored) VALUES('manual|v1','Manual','2026-10-05','2026-10-05','2026-10','Compra antiga sintetica','Compra antiga sintetica',42,'despesa','Outros',1,'Crédito à vista',0,1,0)`).run();
  db.prepare("INSERT INTO settings(key,value) VALUES('marca','v1')").run(); db.close(); return f;
}

// ---------- V31: backup manual e estado ----------
test('V31 backup manual: cópia verificada (integrity_check), nome próprio, sem temporários e estado persistido', async () => {
  const dir = mkTmp('bk1'); const { app, c, bk } = await open(dir);
  try {
    setSetting(app, 'marca', 'A');
    const r = await c.call('POST', '/api/backup/run', {});
    assert.equal(r.status, 200); assert.match(r.body.name, /^contas-manual-\d{8}-\d{6}\.sqlite$/); assert.ok(r.body.bytes > 4096);
    assert.deepEqual(fs.readdirSync(bk).filter((f) => f.endsWith('.tmp')), [], 'sem temporários');
    const chk = B.checkFile(path.join(bk, r.body.name)); assert.equal(chk.ok, true); assert.equal(chk.version, DB.SCHEMA_VERSION);
    const copy = new DatabaseSync(path.join(bk, r.body.name), { readOnly: true }); assert.equal(copy.prepare("SELECT value FROM settings WHERE key='marca'").get().value, 'A'); copy.close();
    const st = (await c.call('GET', '/api/backup/status')).body;
    assert.equal(st.available, true); assert.equal(st.keep, 14); assert.equal(st.dir, bk); assert.equal(st.lastOk.file, r.body.name); assert.equal(st.lastOk.kind, 'manual'); assert.equal(st.lastError, null);
    assert.deepEqual(st.items.map((i) => i.kind), ['manual']); assert.equal(st.confirmWord, 'RESTAURAR');
    // a rotação automática nunca apaga cópia manual
    for (let i = 0; i < 16; i++) AB.runBackup(app.db, { dir: bk, today: `2026-11-${String(i + 1).padStart(2, '0')}` });
    assert.ok(fs.existsSync(path.join(bk, r.body.name)));
    assert.equal(fs.readdirSync(bk).filter((f) => AB.NAME_RE.test(f)).length, AB.KEEP);
  } finally { await shut(app); }
});

test('V31 falha visível: erro do backup automático é guardado em disco e some quando volta a funcionar', () => {
  const dir = mkTmp('bk2'); const db = new DatabaseSync(path.join(dir, 'x.sqlite')); db.exec("CREATE TABLE t(a); INSERT INTO t VALUES(1)");
  const status = path.join(dir, 'st'); fs.mkdirSync(status);
  const blocker = path.join(dir, 'arquivo'); fs.writeFileSync(blocker, 'x'); // pasta de destino impossível: é um arquivo
  const bad = AB.runBackup(db, { dir: path.join(blocker, 'sub'), today: '2026-12-03' }); assert.equal(bad.ok, false);
  B.recordAuto(status, bad); const s1 = B.readStatus(status); assert.equal(s1.lastError.kind, 'auto'); assert.ok(s1.lastError.message.length > 0);
  const good = AB.runBackup(db, { dir: path.join(dir, 'ok'), today: '2026-12-03' }); assert.equal(good.ok, true);
  B.recordAuto(status, good); const s2 = B.readStatus(status); assert.equal(s2.lastError, null); assert.equal(s2.lastOk.kind, 'auto'); assert.equal(s2.lastOk.file, 'contas-auto-2026-12-03.sqlite');
  db.close();
});

test('V31 cópia automática inválida nunca ganha o nome final (integrity_check na criação)', () => {
  assert.match(AB.integrity(path.join(mkTmp('bk3'), 'nao-existe.sqlite')), /ilegível|falhou/);
  const dir = mkTmp('bk3b'); const f = path.join(dir, 'lixo.sqlite'); fs.writeFileSync(f, Buffer.alloc(4096, 1)); assert.ok(AB.integrity(f));
});

// ---------- V31: cópia corrompida é recusada ----------
test('V31 cópia corrompida/inválida é rejeitada na validação e no pedido de restauração (nada é agendado)', async () => {
  const dir = mkTmp('bk4'); const { app, c, bk } = await open(dir);
  try {
    const good = (await c.call('POST', '/api/backup/run', {})).body.name; const bytes = fs.readFileSync(path.join(bk, good));
    const bad = {
      'contas-manual-20260101-000001.sqlite': Buffer.from('isto não é um banco de dados, é só texto repetido. '.repeat(40)), // sem cabeçalho SQLite
      'contas-manual-20260101-000002.sqlite': bytes.subarray(0, bytes.length - 8192), // truncada
      'contas-manual-20260101-000003.sqlite': Buffer.concat([Buffer.alloc(16, 0), bytes.subarray(16)]), // cabeçalho zerado
      'contas-manual-20260101-000004.sqlite': Buffer.alloc(0),
    };
    for (const [n, b] of Object.entries(bad)) {
      fs.writeFileSync(path.join(bk, n), b); assert.equal(B.checkFile(path.join(bk, n)).ok, false, n);
      const r = await c.call('POST', '/api/backup/restore', { file: n, ...RESTORE }); assert.equal(r.status, 422, n); assert.ok(r.body.error);
    }
    assert.equal(fs.existsSync(B.markerOf(path.join(dir, 'contas.sqlite'))), false, 'nenhum marcador');
    assert.equal((await c.call('GET', '/api/backup/status')).body.pending, null);
    // entradas malformadas
    for (const b of [{}, { file: good }, { file: good, confirm: 'restaurar' }, { file: '../contas.sqlite', ...RESTORE }, { file: 'contas.sqlite', ...RESTORE }, { file: path.join(bk, good), ...RESTORE }, { file: 5, ...RESTORE }]) {
      const r = await c.call('POST', '/api/backup/restore', b); assert.equal(r.status, 400, JSON.stringify(b));
    }
    assert.equal((await c.call('POST', '/api/backup/restore', { file: 'contas-manual-29990101-000000.sqlite', ...RESTORE })).status, 404);
    assert.equal((await c.call('GET', '/api/backup/status')).body.pending, null);
  } finally { await shut(app); }
});

// ---------- V31: restauração assistida, cópia de segurança e rollback ----------
test('V31 restaurar: confirmação digitada, troca na próxima partida, cópia pré-restauração e rollback pelo mesmo fluxo', async () => {
  const dir = mkTmp('bk5'); const P = path.join(dir, 'contas.sqlite');
  let { app, c, bk } = await open(dir);
  setSetting(app, 'marca', 'A');
  const name1 = (await c.call('POST', '/api/backup/run', {})).body.name;
  setSetting(app, 'marca', 'B'); // mudança depois do backup: a restauração a descarta; o rollback a recupera
  assert.equal((await c.call('POST', '/api/backup/restore', { file: name1, confirm: 'sim' })).status, 400, 'sem a palavra de confirmação não agenda');
  const rq = await c.call('POST', '/api/backup/restore', { file: name1, ...RESTORE }); assert.equal(rq.status, 200); assert.equal(rq.body.pending.file, name1); assert.match(rq.body.message, /Feche e abra/);
  assert.equal(setting(app, 'marca'), 'B', 'nada muda antes de reiniciar'); assert.equal(rq.body.status.pending.file, name1);
  await shut(app);

  ({ app, c, bk } = await open(dir)); // reinício: a troca acontece antes de abrir o banco
  try {
    assert.equal(app.restored.ok, true); assert.equal(app.restored.from, name1); assert.match(app.restored.preRestore, /^contas-pre-restore-\d{8}-\d{6}\.sqlite$/);
    assert.equal(setting(app, 'marca'), 'A', 'banco voltou ao estado da cópia'); assert.equal(fs.existsSync(B.markerOf(P)), false, 'marcador consumido');
    const pre1 = app.restored.preRestore; const preDb = new DatabaseSync(path.join(bk, pre1), { readOnly: true });
    assert.equal(preDb.prepare("SELECT value FROM settings WHERE key='marca'").get().value, 'B', 'a cópia de segurança guarda o banco de antes'); preDb.close();
    const st = (await c.call('GET', '/api/backup/status')).body;
    assert.equal(st.lastRestore.ok, true); assert.equal(st.lastRestore.preRestore, pre1); assert.equal(st.pending, null); assert.ok(st.items.some((i) => i.kind === 'pre-restore' && i.name === pre1));
    // ROLLBACK = restaurar a cópia pré-restauração pelo mesmo caminho
    assert.equal((await c.call('POST', '/api/backup/restore', { file: pre1, ...RESTORE })).status, 200);
    await shut(app);
    ({ app, c, bk } = await open(dir));
    assert.equal(app.restored.ok, true); assert.equal(setting(app, 'marca'), 'B', 'rollback devolveu o estado anterior');
    assert.equal((await c.call('GET', '/api/backup/status')).body.items.filter((i) => i.kind === 'pre-restore').length, 2, 'o rollback também deixou cópia de segurança');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => /restoring|restore-pending/.test(f)), [], 'sem sobras ao lado do banco');
  } finally { await shut(app); }
});

test('V31 restauração cancelável; cópia alterada entre o pedido e a partida não é aplicada (banco intacto)', async () => {
  const dir = mkTmp('bk6'); const P = path.join(dir, 'contas.sqlite');
  let { app, c, bk } = await open(dir);
  setSetting(app, 'marca', 'A'); const name = (await c.call('POST', '/api/backup/run', {})).body.name; setSetting(app, 'marca', 'B');
  await c.call('POST', '/api/backup/restore', { file: name, ...RESTORE });
  const cn = await c.call('POST', '/api/backup/restore/cancel', {}); assert.equal(cn.body.cancelled, true); assert.equal(cn.body.status.pending, null); assert.equal(fs.existsSync(B.markerOf(P)), false);
  await c.call('POST', '/api/backup/restore', { file: name, ...RESTORE }); await shut(app);
  fs.appendFileSync(path.join(bk, name), 'x'); // a cópia mudou depois do pedido
  ({ app, c, bk } = await open(dir));
  try {
    assert.equal(app.restored.ok, false); assert.equal(app.restored.code, 'alterada'); assert.equal(setting(app, 'marca'), 'B', 'banco intacto');
    const st = (await c.call('GET', '/api/backup/status')).body; assert.equal(st.lastRestore.ok, false); assert.match(st.lastRestore.error, /nada foi alterado/i); assert.equal(st.pending, null);
  } finally { await shut(app); }
});

test('V31 restaurar sobre banco atual ilegível: guarda os arquivos brutos (-bruto) e restaura mesmo assim', async () => {
  const dir = mkTmp('bk7'); const P = path.join(dir, 'contas.sqlite');
  let { app, c, bk } = await open(dir);
  setSetting(app, 'marca', 'A'); const name = (await c.call('POST', '/api/backup/run', {})).body.name; await shut(app);
  for (const s of ['-wal', '-shm']) fs.rmSync(P + s, { force: true });
  fs.writeFileSync(P, Buffer.alloc(8192, 9)); // banco "corrompido"
  assert.equal(B.requestRestore({ dbPath: P, dir: bk, name, confirm: 'RESTAURAR' }).ok, true);
  ({ app, c, bk } = await open(dir));
  try {
    assert.equal(app.restored.ok, true); assert.match(app.restored.preRestore, /-bruto\.sqlite$/); assert.equal(setting(app, 'marca'), 'A');
    assert.equal(fs.readFileSync(path.join(bk, app.restored.preRestore)).length, 8192, 'o arquivo bruto foi preservado');
  } finally { await shut(app); }
});

// ---------- V38: esquema antigo migra; esquema futuro é recusado ----------
test('V38 restaurar cópia de esquema antigo (v1 e v4): migra para o atual, preserva dados e deixa o backup da migração', async () => {
  for (const [label, make, from] of [['v1', (d, n) => v1Copy(d, n), 0], ['v4', (d, n) => v5Copy(d, n, 4), 4]]) {
    const dir = mkTmp(`bk8${label}`); let { app, c, bk } = await open(dir);
    try {
      const name = 'contas-manual-20260101-000000.sqlite'; fs.mkdirSync(bk, { recursive: true }); make(bk, name);
      const chk = B.checkFile(path.join(bk, name)); assert.equal(chk.ok, true, label); assert.equal(chk.version, from);
      assert.equal((await c.call('POST', '/api/backup/restore', { file: name, ...RESTORE })).status, 200); await shut(app);
      ({ app, c, bk } = await open(dir, {}, PORT));
      assert.equal(app.restored.ok, true, label); assert.equal(app.migration.migrated, true, `${label} migrou`); assert.equal(app.migration.from, from); assert.equal(app.db.prepare('PRAGMA user_version').get().user_version, DB.SCHEMA_VERSION);
      assert.equal(fs.existsSync(path.join(dir, from === 0 ? 'contas.backup-v1.sqlite' : 'contas.backup-v4.sqlite')), true, `${label}: backup antes da migração`);
      if (label === 'v1') { assert.equal(setting(app, 'marca'), 'v1'); assert.equal(app.db.prepare("SELECT amount FROM tx WHERE uid='manual|v1'").get().amount, 42); }
      assert.ok(app.db.prepare("SELECT 1 x FROM sqlite_master WHERE name='recon_items'").get(), 'tabelas novas criadas');
      const st = (await c.call('GET', '/api/backup/status')).body; assert.equal(st.lastRestore.migratedFrom, from); assert.equal(st.lastRestore.schema, DB.SCHEMA_VERSION);
    } finally { await shut(app); }
  }
});

test('V38 esquema futuro (user_version maior que o do aplicativo) é recusado no pedido, na importação e na troca', async () => {
  const dir = mkTmp('bk9'); const P = path.join(dir, 'contas.sqlite'); let { app, c, bk } = await open(dir);
  try {
    setSetting(app, 'marca', 'A'); const name = 'contas-manual-20990101-000000.sqlite'; fs.mkdirSync(bk, { recursive: true }); v5Copy(bk, name, DB.SCHEMA_VERSION + 1);
    const chk = B.checkFile(path.join(bk, name)); assert.equal(chk.ok, false); assert.equal(chk.code, 'versao_futura');
    const r = await c.call('POST', '/api/backup/restore', { file: name, ...RESTORE }); assert.equal(r.status, 422); assert.equal(r.body.code, 'versao_futura'); assert.match(r.body.error, /mais nova/);
    assert.equal(fs.existsSync(B.markerOf(P)), false);
    // marcador forjado apontando para a cópia futura: a troca também recusa e o banco fica intacto
    fs.writeFileSync(B.markerOf(P), JSON.stringify({ file: name, sha256: require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(bk, name))).digest('hex'), size: 1 }));
    await shut(app);
    const res = B.applyPendingRestore({ dbPath: P, dir: bk, schemaVersion: DB.SCHEMA_VERSION }); assert.equal(res.ok, false); assert.equal(res.code, 'versao_futura'); assert.equal(fs.existsSync(B.markerOf(P)), false);
    ({ app, c, bk } = await open(dir)); assert.equal(setting(app, 'marca'), 'A', 'banco intacto');
    // cópia criptografada de banco futuro também não vira cópia utilizável
    const dest = mkTmp('bk9d'); const fut = path.join(dest, 'futuro.ccbk');
    fs.writeFileSync(fut, await B.encryptBuffer(fs.readFileSync(path.join(bk, name)), 'senha-de-teste-123'));
    const imp = await c.call('POST', '/api/backup/import', { file: fut, password: 'senha-de-teste-123' }); assert.equal(imp.status, 422); assert.equal(imp.body.code, 'versao_futura');
    assert.deepEqual(fs.readdirSync(bk).filter((f) => f.startsWith('contas-importado')), []);
  } finally { await shut(app); }
});

test('V38 cópia sem tabelas essenciais é recusada', () => {
  const dir = mkTmp('bk10'); const f = path.join(dir, 'x.sqlite'); const d = new DatabaseSync(f); d.exec('CREATE TABLE outra(a TEXT); INSERT INTO outra VALUES(\'x\')'); d.close();
  fs.writeFileSync(f, Buffer.concat([fs.readFileSync(f), Buffer.alloc(8192)])); // tamanho mínimo
  const r = B.checkFile(f); assert.equal(r.ok, false); assert.equal(r.code, 'tabelas_ausentes'); assert.match(r.error, /users/);
});

// ---------- cópia criptografada ----------
test('criptografia: AES-256-GCM + scrypt, formato documentado, round-trip e falha com senha errada ou arquivo adulterado', async () => {
  const plain = Buffer.from('conteudo sintetico '.repeat(500)); const pw = 'uma senha longa de teste';
  const a = await B.encryptBuffer(plain, pw), b = await B.encryptBuffer(plain, pw);
  assert.equal(a.subarray(0, 4).toString(), 'CCBK'); assert.deepEqual([...a.subarray(4, 8)], [1, 15, 8, 1]); assert.equal(a.length, 36 + plain.length + 16);
  assert.notDeepEqual(a.subarray(8, 24), b.subarray(8, 24), 'sal aleatório'); assert.notDeepEqual(a.subarray(24, 36), b.subarray(24, 36), 'iv aleatório'); assert.equal(a.includes('conteudo sintetico'), false);
  assert.deepEqual(await B.decryptBuffer(a, pw), plain);
  await assert.rejects(B.decryptBuffer(a, pw + 'x'), (e) => e.code === 'senha' && !e.message.includes(pw));
  const t = Buffer.from(a); t[100] ^= 1; await assert.rejects(B.decryptBuffer(t, pw), (e) => e.code === 'senha');     // texto cifrado adulterado
  const h = Buffer.from(a); h[10] ^= 1; await assert.rejects(B.decryptBuffer(h, pw), (e) => e.code === 'senha');       // cabeçalho (AAD) adulterado
  const g = Buffer.from(a); g[a.length - 1] ^= 1; await assert.rejects(B.decryptBuffer(g, pw), (e) => e.code === 'senha'); // tag adulterada
  await assert.rejects(B.decryptBuffer(Buffer.from('lixo qualquer sem cabeçalho nenhum, bem comprido para passar do mínimo....'), pw), (e) => e.code === 'formato');
  const p = Buffer.from(a); p[5] = 30; await assert.rejects(B.decryptBuffer(p, pw), (e) => e.code === 'formato', 'parâmetros fora dos limites não disparam scrypt gigante');
});

test('criptografia via API: exporta para pasta escolhida, importa com a senha e a cópia entra no fluxo de restauração; senha nunca é gravada', async () => {
  const dir = mkTmp('bk11'); const dest = mkTmp('bk11d'); const { app, c, bk } = await open(dir); const pw = 'senha-forte-sintetica-42';
  try {
    setSetting(app, 'marca', 'cifrado');
    const ex = await c.call('POST', '/api/backup/export', { password: pw, dest });
    assert.equal(ex.status, 200); assert.match(ex.body.name, /^contas-\d{8}-\d{6}\.ccbk$/); assert.equal(path.dirname(ex.body.file), path.resolve(dest));
    const enc = fs.readFileSync(ex.body.file); assert.equal(enc.subarray(0, 4).toString(), 'CCBK'); assert.equal(enc.includes('SQLite format 3'), false); assert.equal(enc.includes('cifrado'), false);
    assert.deepEqual(fs.readdirSync(bk).filter((f) => f.endsWith('.tmp')), [], 'sem plaintext temporário');
    // arquivo novo informado por nome; nunca sobrescreve
    const one = path.join(dest, 'meu-backup.ccbk'); assert.equal((await c.call('POST', '/api/backup/export', { password: pw, dest: one })).status, 200);
    assert.equal((await c.call('POST', '/api/backup/export', { password: pw, dest: one })).status, 409);
    // senha errada: nada é gravado
    const bad = await c.call('POST', '/api/backup/import', { file: ex.body.file, password: pw + '!' }); assert.equal(bad.status, 401); assert.equal(JSON.stringify(bad.body).includes(pw), false);
    assert.deepEqual(fs.readdirSync(bk).filter((f) => f.startsWith('contas-importado')), []);
    const ok = await c.call('POST', '/api/backup/import', { file: ex.body.file, password: pw }); assert.equal(ok.status, 200); assert.match(ok.body.name, /^contas-importado-/);
    assert.equal(B.checkFile(path.join(bk, ok.body.name)).ok, true);
    const cp = new DatabaseSync(path.join(bk, ok.body.name), { readOnly: true }); assert.equal(cp.prepare("SELECT value FROM settings WHERE key='marca'").get().value, 'cifrado'); cp.close();
    setSetting(app, 'marca', 'depois'); assert.equal((await c.call('POST', '/api/backup/restore', { file: ok.body.name, ...RESTORE })).status, 200);
    // a senha não aparece em nenhum arquivo gerado nem no estado
    for (const d of [dir, bk, dest]) for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isFile()) assert.equal(fs.readFileSync(p).includes(pw), false, f); }
    assert.equal(JSON.stringify((await c.call('GET', '/api/backup/status')).body).includes(pw), false);
    await shut(app);
    const r2 = await open(dir); try { assert.equal(r2.app.restored.ok, true); assert.equal(setting(r2.app, 'marca'), 'cifrado'); } finally { await shut(r2.app); }
  } catch (e) { await shut(app).catch(() => {}); throw e; }
});

test('criptografia via API: senha curta, destino inválido (UNC, URL, relativo, pasta pública) e arquivo corrompido/inexistente', async () => {
  const dir = mkTmp('bk12'); const dest = mkTmp('bk12d'); const { app, c, bk } = await open(dir, {}, PORT + 1); const pw = 'senha-forte-sintetica-42';
  try {
    const ex = (b) => c.call('POST', '/api/backup/export', b);
    assert.equal((await ex({ password: 'curta', dest })).status, 400); assert.equal((await ex({ dest })).status, 400);
    for (const d of ['\\\\servidor\\pasta\\x.ccbk', '//servidor/pasta/x.ccbk', 'https://exemplo.com/x.ccbk', 'ftp://exemplo.com/', 'relativo/x.ccbk', '', null, 5, path.join(__dirname, '..', 'public', 'x.ccbk'), path.join(dest, 'sem-extensao.txt'), path.join(dest, 'pasta-inexistente', 'x.ccbk'), `${dest}\0x`]) {
      const r = await ex({ password: pw, dest: d }); assert.equal(r.status, 400, String(d));
    }
    assert.deepEqual(fs.readdirSync(dest), [], 'nada foi gravado');
    assert.equal((await c.call('POST', '/api/backup/import', { file: path.join(dest, 'nao-existe.ccbk'), password: pw })).status, 404);
    const junk = path.join(dest, 'lixo.ccbk'); fs.writeFileSync(junk, 'texto qualquer que não é uma cópia criptografada, mas é comprido o bastante para o cabeçalho');
    const r = await c.call('POST', '/api/backup/import', { file: junk, password: pw }); assert.equal(r.status, 400); assert.equal(r.body.code, 'formato');
    assert.equal((await c.call('POST', '/api/backup/import', { file: '\\\\srv\\x.ccbk', password: pw })).status, 400);
    assert.equal((await c.call('POST', '/api/backup/import', { file: junk })).status, 400);
    assert.deepEqual(fs.readdirSync(bk).filter((f) => f.startsWith('contas-importado')), []);
  } finally { await shut(app); }
});

// UI (sem navegador): a página "Minha conta" liga as rotas, exige a palavra de confirmação vinda do servidor e escapa nomes de arquivo.
test('UI Minha conta: seção Backup e privacidade usa as rotas novas, confirmação digitada e esc() nos nomes', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'pages', 'account.js'), 'utf8');
  for (const r of ['/api/backup/status', '/api/backup/run', '/api/backup/restore', '/api/backup/restore/cancel', '/api/backup/export', '/api/backup/import']) assert.ok(js.includes(r), r);
  assert.match(js, /confirmWord/); assert.match(js, /esc\(i\.name\)/); assert.match(js, /esc\(b\.pending\.file\)/); assert.match(js, /type="password"/);
  assert.equal(/\$\{(?:i|b\.pending|er|lr|ok)\.(?:name|file|message|error)\}/.test(js), false, 'nada de texto do servidor fora de esc()');
});

test('V31 restauração offline (scripts/restore.js): troca o banco com o aplicativo fechado, recusa sem confirmação e com o banco em uso', async () => {
  const dir = mkTmp('bk13'); const P = path.join(dir, 'contas.sqlite'); const { app, c, bk } = await open(dir, {}, PORT + 2);
  setSetting(app, 'marca', 'A'); const name = (await c.call('POST', '/api/backup/run', {})).body.name; setSetting(app, 'marca', 'B');
  const cli = path.join(__dirname, '..', 'scripts', 'restore.js'); const env = { ...process.env, DB_PATH: P, AUTO_BACKUP_DIR: bk };
  const run = (...a) => require('node:child_process').spawnSync(process.execPath, [cli, ...a], { env, encoding: 'utf8' });
  assert.equal(run(name).status, 2, 'sem --confirm só lista as cópias'); assert.equal(run(name, '--confirm', 'x').status, 1);
  const busy = run(name, '--confirm', 'RESTAURAR'); assert.equal(busy.status, 1); assert.match(busy.stderr, /aberto por outro processo/); assert.equal(setting(app, 'marca'), 'B', 'banco em uso intacto');
  await shut(app);
  const ok = run(name, '--confirm', 'RESTAURAR'); assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /Cópia de segurança do banco anterior: contas-pre-restore-/);
  const r2 = await open(dir, {}, PORT + 2); try { assert.equal(setting(r2.app, 'marca'), 'A'); assert.equal(r2.app.restored, null, 'nada pendente na partida seguinte'); } finally { await shut(r2.app); }
});
