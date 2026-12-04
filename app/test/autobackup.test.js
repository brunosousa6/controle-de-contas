'use strict';
// Task 9 A4: backup automático diário. Todos os testes usam pasta temporária (nunca a pasta real de backups).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const AB = require('../autobackup');
const { mkTmp, FIXED_TODAY } = require('./helpers');
const { createApp } = require('../server');

const mkDb = () => { const dir = mkTmp('ab'); const db = new DatabaseSync(path.join(dir, 'x.sqlite')); db.exec("CREATE TABLE t(a TEXT); INSERT INTO t VALUES('um'),('dois')"); return { dir, db }; };
const days = (n, from = '2026-11-01') => Array.from({ length: n }, (_, i) => { const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); });

test('A4 liga/desliga: normal liga; AUTO_BACKUP=0 desliga; com DB_PATH de teste só liga com AUTO_BACKUP=1', () => {
  assert.equal(AB.enabled({}, false), true); assert.equal(AB.enabled({ AUTO_BACKUP: '0' }, false), false); assert.equal(AB.enabled({ AUTO_BACKUP: '1' }, false), true);
  assert.equal(AB.enabled({}, true), false, 'teste: desligado'); assert.equal(AB.enabled({ AUTO_BACKUP: '0' }, true), false); assert.equal(AB.enabled({ AUTO_BACKUP: '1' }, true), true);
});

test('A4 cria a cópia do dia (banco legível, sem arquivo temporário) e não repete no mesmo dia', () => {
  const { dir, db } = mkDb(); const out = path.join(dir, 'auto');
  const r = AB.runBackup(db, { dir: out, today: '2026-12-03' }); assert.equal(r.ok, true); assert.equal(r.created, true);
  assert.deepEqual(fs.readdirSync(out), ['contas-auto-2026-12-03.sqlite']);
  const c = new DatabaseSync(path.join(out, 'contas-auto-2026-12-03.sqlite')); assert.equal(c.prepare('SELECT COUNT(*) n FROM t').get().n, 2); c.close();
  db.exec("INSERT INTO t VALUES('tres')"); const r2 = AB.runBackup(db, { dir: out, today: '2026-12-03' }); assert.equal(r2.ok, true); assert.equal(r2.created, false, 'já existe a do dia');
  const c2 = new DatabaseSync(path.join(out, 'contas-auto-2026-12-03.sqlite')); assert.equal(c2.prepare('SELECT COUNT(*) n FROM t').get().n, 2, 'a cópia do dia não é sobrescrita'); c2.close();
  const r3 = AB.runBackup(db, { dir: out, today: '2026-12-04' }); assert.equal(r3.created, true); assert.equal(fs.readdirSync(out).length, 2);
});

test('A4 rotação: guarda só as 14 mais recentes e NUNCA apaga o que não é desta rotina (backups manuais)', () => {
  const { dir, db } = mkDb(); const out = path.join(dir, 'auto'); fs.mkdirSync(out);
  const manual = ['contas.backup-v4.sqlite', 'manual-2026-01-01.sqlite', 'contas-auto-2026-10-01.sqlite.bak', 'contas-auto-2026-10-01.sqlite.old', 'anotacao.txt', 'contas-2026-10-01.sqlite'];
  for (const f of manual) fs.writeFileSync(path.join(out, f), 'meu backup manual');
  const sub = path.join(out, 'contas-auto-2026-09-09.sqlite'); // um nome da rotina mais antigo que todos: este SIM pode sair
  fs.writeFileSync(sub, 'antigo');
  for (const d of days(20)) AB.runBackup(db, { dir: out, today: d });
  const left = fs.readdirSync(out).filter((f) => AB.NAME_RE.test(f)).sort(); assert.equal(left.length, 14); assert.deepEqual(left, days(20).slice(6).map(AB.nameOf));
  for (const f of manual) assert.equal(fs.readFileSync(path.join(out, f), 'utf8'), 'meu backup manual', `${f} intacto`);
  assert.equal(fs.existsSync(sub), false);
  assert.equal(AB.runBackup(db, { dir: out, today: days(21)[20] }).removed.length, 1, 'cada dia novo remove só 1');
});

test('A4 falha só avisa: pasta impossível devolve erro sem lançar; o agendador loga aviso e o servidor segue com o aviso na tela', () => {
  const { dir, db } = mkDb(); const bloqueio = path.join(dir, 'arquivo'); fs.writeFileSync(bloqueio, 'x');
  const r = AB.runBackup(db, { dir: path.join(bloqueio, 'auto'), today: '2026-12-03' }); assert.equal(r.ok, false); assert.ok(r.error);
  assert.equal(AB.runBackup(db, { dir: null, today: '2026-12-03' }).ok, false); assert.equal(AB.runBackup(db, { dir: dir, today: 'ontem' }).ok, false);
  const logs = []; const s = AB.schedule(db, { dir: path.join(bloqueio, 'auto'), todayISO: () => '2026-12-03', env: {}, testMode: false, log: { log: (m) => logs.push(['log', m]), warn: (m) => logs.push(['warn', m]) } });
  assert.equal(logs.filter((l) => l[0] === 'warn').length, 1); assert.match(logs[0][1], /Backup automático falhou \(o app segue funcionando\)/); assert.ok(s.status().failed); s.stop();
});

test('A4 servidor: com DB_PATH de teste NÃO cria backup; com AUTO_BACKUP=1 cria na pasta pedida (temporária); falha não derruba o app', () => {
  const mkApp = (env) => { const dir = mkTmp('abs'); const app = createApp({ dbPath: path.join(dir, 'x.sqlite'), inboxDir: path.join(dir, 'in'), port: 3110, env: { TEST_USER: 'teste', TEST_PASS: 'teste123', ...env(dir) }, testAllowed: true, today: FIXED_TODAY }); return { dir, app }; };
  const a = mkApp((d) => ({ AUTO_BACKUP_DIR: path.join(d, 'bk') })); assert.equal(fs.existsSync(path.join(a.dir, 'bk')), false, 'desligado em teste'); a.app.close();
  const b = mkApp((d) => ({ AUTO_BACKUP: '1', AUTO_BACKUP_DIR: path.join(d, 'bk') })); assert.deepEqual(fs.readdirSync(path.join(b.dir, 'bk')).filter((f) => f !== 'backup-status.json'), [`contas-auto-${FIXED_TODAY}.sqlite`]); /* 3.5: backup-status.json (estado em disco) fica ao lado das cópias */ b.app.close();
  const c = mkApp((d) => { fs.writeFileSync(path.join(d, 'arq'), 'x'); return { AUTO_BACKUP: '1', AUTO_BACKUP_DIR: path.join(d, 'arq', 'bk') }; }); assert.ok(c.app.db.prepare('SELECT COUNT(*) n FROM tx').get().n >= 0, 'o app subiu mesmo assim'); c.app.close();
});
