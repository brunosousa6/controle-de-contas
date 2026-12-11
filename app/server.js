'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const L = require('./lib');
const C = require('./cards');
const Loans = require('./loans');
const Limits = require('./limits');
const DB = require('./db');
const Acc = require('./accounts');
const CF = require('./cashflow');
const Origins = require('./origins');
const Recon = require('./recon');
const Q = require('./queries');
const Cat = require('./categories');
const Rec = require('./recurrences');
const Fc = require('./forecasts');
const Pattern = require('./pattern');
const InvGap = require('./invoicegap');
const IP = require('./invoicepay');
const BM = require('./bankmovements');
const Coverage = require('./coverage');
const AutoBackup = require('./autobackup');
const Inst = require('./installments');
const Clock = require('./clock');
const Backup = require('./backup');
const Integrity = require('./integrity');
const { createAuth, MIN_PW } = require('./auth');
const { createImporter } = require('./importer');
const { buildInsights } = require('./insights');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(__dirname, 'public');
const CHART = path.join(__dirname, 'node_modules', 'chart.js', 'dist', 'chart.umd.js');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon' };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/, MONTH_RE = Q.MONTH_RE;

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const json = (res, code, obj, hdr = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...hdr }); res.end(JSON.stringify(obj)); };
function body(req, limit = 8e6) {
  return new Promise((ok, no) => {
    const c = []; let n = 0; let dead = false;
    const declared = Number(req.headers['content-length']); if (declared > limit) return no(new HttpError(413, 'Arquivo ou corpo grande demais')); // recusa antes de ler
    req.on('data', (d) => { if (dead) return; n += d.length; if (n > limit) { dead = true; no(new HttpError(413, 'Arquivo ou corpo grande demais')); } else c.push(d); });
    req.on('end', () => { if (!dead) ok(Buffer.concat(c)); }); req.on('error', no);
  });
}
async function readJson(req, limit = 1e4) {
  const t = (await body(req, limit)).toString('utf8');
  if (!t.trim()) return {};
  let v; try { v = JSON.parse(t); } catch { throw new HttpError(400, 'JSON inválido'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'JSON inválido');
  return v;
}
const num = (v) => { const n = L.parseMoney(v); return isFinite(n) ? n : NaN; };
const intOrNull = (v) => (v === null || v === '' || v === undefined ? null : (/^\d+$/.test(String(v)) ? Number(v) : NaN));

function safeUploadName(raw) {
  const n = path.basename(String(raw || '').replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"|?*]/g, '_').trim();
  return /\.(ofx|csv|pdf)$/i.test(n) && !n.startsWith('.') && n.length <= 150 ? n : null;
}
// Nunca sobrescreve arquivo diferente: gera "nome (2).ext". Arquivo idêntico já existente é reaproveitado.
function storeUpload(dir, name, buf) {
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(name), stem = name.slice(0, -ext.length);
  for (let i = 1; i < 200; i++) {
    const cand = i === 1 ? name : `${stem} (${i})${ext}`; const p = path.join(dir, cand);
    try { fs.writeFileSync(p, buf, { flag: 'wx' }); return { name: cand, duplicate: false, renamed: i > 1 }; }
    catch (e) { if (e.code !== 'EEXIST') throw e; if (fs.readFileSync(p).equals(buf)) return { name: cand, duplicate: true, renamed: i > 1 }; }
  }
  throw new HttpError(409, 'Muitos arquivos com o mesmo nome');
}

function createApp({ dbPath, inboxDir, port, env = {}, testAllowed = false, syncMs = 5 * 60 * 1000, publicDir = PUBLIC, today = null, asyncPdf = false }) {
  Clock.setToday(testAllowed ? today : null); // relógio simulado SÓ em teste (TEST_TODAY junto com DB_PATH); em uso normal vale a data do sistema
  // Pasta de cópias (automáticas, manuais, de segurança). Em modo de teste NUNCA cai na pasta real: fica ao lado do banco temporário; banco em memória não tem pasta.
  const memDb = !dbPath || dbPath === ':memory:';
  const backupDir = (env && env.AUTO_BACKUP_DIR) || (memDb ? null : testAllowed ? path.join(path.dirname(path.resolve(dbPath)), 'backups') : path.join(ROOT, 'backups', 'auto'));
  // Restauração agendada pelo usuário: a troca do arquivo acontece AQUI, antes de abrir o banco (sem handle aberto e sem -wal/-shm velhos).
  const restored = backupDir && !memDb ? Backup.applyPendingRestore({ dbPath, dir: backupDir, schemaVersion: DB.SCHEMA_VERSION }) : null;
  if (restored) console.log(restored.ok ? `Restauração aplicada a partir de ${restored.from} (cópia de segurança do banco anterior: ${restored.preRestore || 'nenhuma'}).` : `Restauração NÃO aplicada: ${restored.error}`);
  const db = DB.openDb(dbPath);
  const mig = DB.migrate(db, { dbPath, inboxDir });
  if (restored && restored.ok) Backup.patchStatus(backupDir, { lastRestore: { ...restored, migratedFrom: mig.migrated ? mig.from : null, schema: mig.version } });
  const imp = createImporter(db, inboxDir);
  const posNum = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  const auth = createAuth(db, { idleMs: posNum(env && env.SESSION_IDLE_MIN, 7 * 1440) * 60000, maxMs: posNum(env && env.SESSION_MAX_DAYS, 30) * 864e5 });
  const first = auth.bootstrap({ env, testAllowed, envDirs: [ROOT, __dirname] });
  if (first) console.log(`Usuário inicial "${first.username}" criado (${first.from}).`);
  const q = (sql, ...a) => db.prepare(sql).all(...a);
  const q1 = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const effectiveOf = (i, mon) => { const d = L.incomeDate(mon, i.day, i.weekend_rule); return { date_effective: d.effective, nominal_date: d.nominal, moved: d.moved }; };
  const setSet = (k, v) => run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));
  let autoBackup = null;
  const warnings = () => q("SELECT DISTINCT file FROM tx WHERE file IS NOT NULL AND manual=0 AND projected=0").filter((r) => !fs.existsSync(path.join(inboxDir, r.file)))
    .map((r) => ({ type: 'arquivo_ausente', file: r.file, message: `O arquivo ${r.file} não está mais na pasta de entrada; as linhas dele foram mantidas.` }))
    .concat(q("SELECT file,status,reason FROM file_notes WHERE status IN ('recusado','sem-leitor') ORDER BY file").map((n) => ({ type: n.status === 'sem-leitor' ? 'pdf_sem_leitor' : 'pdf_recusado', file: n.file, message: `${n.file}: ${n.reason}` })))
    .concat(InvGap.warnings(db)) // fatura fechada com total oficial maior que a soma das linhas (só avisa)
    .concat(autoBackup && autoBackup.status().failed ? [{ type: 'backup_falhou', message: `Backup automático do banco falhou (o app segue funcionando): ${autoBackup.status().failed}` }] : []);
  // PDFs lidos/ignorados/recusados (com o motivo) e sugestões tiradas do PDF (limite e final do cartão): só SUGERIDAS, nunca gravadas sozinhas.
  const fileNotes = () => q('SELECT file,status,reason,info,at FROM file_notes ORDER BY file').map((n) => {
    let info = null; try { info = n.info ? JSON.parse(n.info) : null; } catch { info = null; }
    const c = info && info.card_id ? C.getCard(db, info.card_id) : null; const sug = [];
    if (c && info.limit && (c.limit_value === null || c.limit_value === undefined)) sug.push({ field: 'limit_value', label: 'Limite do cartão', value: info.limit, card: c.name });
    if (c && info.last4 && !c.last4) sug.push({ field: 'last4', label: 'Final do cartão', value: info.last4, card: c.name });
    return { file: n.file, status: n.status, reason: n.reason, at: n.at, suggestions: sug };
  });
  const cardOut = (c, P = Limits.compute(db, Loans.todayISO()), CR = Q.cardCredits(db)) => ({ ...c, credit: CR.get(c.id) || null, active: !!c.active, issuerBrand: L.brandOf(c.issuer || c.name), networkBrand: c.brand ? L.brandOf(c.brand) : null, limitPool: Limits.miniPool(Limits.poolOfCard(P, c)) });
  const cardParam = (v) => { if (v === null || v === undefined || v === '') return null; if (!/^\d+$/.test(v)) throw new HttpError(400, 'Cartão inválido'); if (!C.getCard(db, +v)) throw new HttpError(404, 'Cartão não encontrado'); return +v; };

  // Regras do fluxo diário: dia da conjunta (null = presumir dia 5) e regra ('fixed_day' | 'salary_day').
  function settingsFlow(b) {
    if (b.conj_rule !== undefined && !['fixed_day', 'salary_day'].includes(b.conj_rule)) return "conj_rule deve ser 'fixed_day' ou 'salary_day'";
    let dia;
    if (b.conj_dia !== undefined) { if (b.conj_dia === null || b.conj_dia === '') dia = ''; else { const n = Number(b.conj_dia); if (!Number.isInteger(n) || n < 1 || n > 31) return 'Dia da conta conjunta inválido (1 a 31).'; dia = String(n); } }
    if (b.conj_rule !== undefined) setSet('conj_rule', b.conj_rule);
    if (dia !== undefined) setSet('conj_dia', dia);
    return null;
  }
  const afterSync = () => { imp.seedPrint(); imp.seedPending(); imp.seedRecurrences(); imp.applyCarry(); Rec.applyCategories(db); };
  const sync = () => { const r = imp.syncInbox(); afterSync(); return r; }; // síncrono (testes): lê os PDFs na hora
  // Servidor: OFX/CSV na hora (milissegundos); PDFs e a detecção do leitor em execFile assíncrono, em fila (nunca duas sincronizações ao mesmo tempo) e sem prender o event loop.
  let chain = Promise.resolve(); let closed = false;
  const syncAsync = () => { const p = chain.then(async () => { if (closed) return []; const r = imp.syncInbox({ pdf: 'skip' }); afterSync(); const pdfs = await imp.syncPdfs(); if (closed) return r; if (pdfs.length) afterSync(); return r.concat(pdfs); }); chain = p.catch(() => {}); return p; };
  Loans.seedLoan(db);
  let pdfReady = Promise.resolve();
  if (asyncPdf) { imp.syncInbox({ pdf: 'skip' }); afterSync(); pdfReady = syncAsync().catch((e) => { if (!closed) console.error(e); }); } else sync();
  const timer = setInterval(() => { syncAsync().catch((e) => { if (!closed) console.error(e); }); }, syncMs); timer.unref();
  // Backup automático diário (Task 9 A4): desligado com DB_PATH de teste, a menos que AUTO_BACKUP=1; pasta própria (AUTO_BACKUP_DIR ou backups/auto), só avisa se falhar.
  autoBackup = backupDir ? AutoBackup.schedule(db, { dir: backupDir, todayISO: () => Clock.todayISO(), env, testMode: testAllowed, onResult: (r) => Backup.recordAuto(backupDir, r) })
    : { stop() {}, status: () => ({ enabled: false, dir: null, last: null, failed: null }), tick() {} };
  // Estado do backup para a tela "Minha conta" (sem caminhos de arquivos pessoais além da pasta de cópias; nada de valores financeiros).
  const backupStatus = () => {
    const st = backupDir ? Backup.readStatus(backupDir) : {}; const as = autoBackup.status(); const mk = backupDir && !memDb ? Backup.readMarker(dbPath) : null;
    return { dir: backupDir, available: !!backupDir && !memDb, autoEnabled: !!as.enabled, keep: AutoBackup.KEEP, schemaVersion: DB.SCHEMA_VERSION, confirmWord: Backup.CONFIRM_WORD, minPassword: Backup.MIN_BACKUP_PW,
      lastOk: st.lastOk || null, lastError: st.lastError || (as.failed ? { at: null, kind: 'auto', message: as.failed } : null), lastRestore: st.lastRestore || null, lastExport: st.lastExport || null,
      pending: mk ? { file: mk.file, requestedAt: mk.requestedAt, version: mk.version } : null, items: backupDir ? Backup.listBackups(backupDir) : [] };
  };
  const noBackupDir = () => (backupDir && !memDb ? null : { error: 'Backup indisponível: banco em memória ou pasta não definida.', status: 409 });

  const hosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  function guard(req) {
    const H = hosts();
    if (!H.has(String(req.headers.host || '').toLowerCase())) throw new HttpError(403, 'Host não permitido');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const o = req.headers.origin;
      if (o !== undefined && !(typeof o === 'string' && /^http:\/\//.test(o) && H.has(o.slice(7).toLowerCase()))) throw new HttpError(403, 'Origem não permitida');
      if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Origem não permitida');
    }
  }

  async function api(req, res, url) {
    res.setHeader('Cache-Control', 'no-store'); // toda resposta /api (inclusive erros e 401) é financeira ou de sessão: nunca em cache
    const ip = req.socket.remoteAddress; const p = url.pathname, M = req.method, sp = url.searchParams;
    if (M !== 'GET' && !/application\/json|octet-stream|text\/plain/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'tipo inválido' });
    if (p === '/api/login' && M === 'POST') {
      if (auth.locked(ip)) return json(res, 429, { error: 'Muitas tentativas. Aguarde um minuto.' });
      const b = await readJson(req);
      const u = q1('SELECT * FROM users WHERE username=?', String(b.username || ''));
      if (!u || !auth.checkPw(u, b.password || '')) { auth.fail(ip); return json(res, 401, { error: 'Usuário ou senha incorretos' }); }
      auth.clearFail(ip);
      return json(res, 200, { ok: true, username: u.username }, { 'Set-Cookie': `sid=${auth.newSession(u.id)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${auth.maxAgeSec}` });
    }
    const user = auth.sessionUser(req);
    if (p === '/api/me') return user ? json(res, 200, { id: user.id, username: user.username }) : json(res, 401, { error: 'não autenticado' });
    if (!user) return json(res, 401, { error: 'não autenticado' });
    if (p === '/api/logout' && M === 'POST') { auth.endSession(user.tok); return json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); }
    if (p === '/api/user' && M === 'POST') {
      const b = await readJson(req);
      const u = q1('SELECT * FROM users WHERE id=?', user.id);
      if (!auth.checkPw(u, b.current_password || '')) return json(res, 403, { error: 'Senha atual incorreta' });
      const name = String(b.username || u.username).trim();
      if (name.length < 3) return json(res, 400, { error: 'Usuário precisa de 3+ caracteres' });
      if (q1('SELECT id FROM users WHERE username=? AND id<>?', name, user.id)) return json(res, 400, { error: 'Usuário já existe' });
      const changing = !!b.new_password; const pw = changing ? String(b.new_password) : String(b.current_password);
      if (changing && pw.length < MIN_PW) return json(res, 400, { error: `Nova senha precisa de ${MIN_PW}+ caracteres` });
      auth.setUser(user.id, name, pw);
      if (changing) auth.endOtherSessions(user.id, user.tok);
      return json(res, 200, { ok: true, username: name });
    }
    // Integridade do banco (3.4): integrity_check, foreign_key_check e referências órfãs (só contagens; nunca valores nem chaves). Só com sessão (acima).
    if (p === '/api/integrity' && M === 'GET') return json(res, 200, Integrity.check(db));
    // Backup, restauração assistida e cópia criptografada (3.5). Só com sessão (acima); erros nunca devolvem senha nem conteúdo.
    if (p === '/api/backup/status' && M === 'GET') return json(res, 200, backupStatus());
    if (p === '/api/backup/run' && M === 'POST') {
      await readJson(req); const r = noBackupDir() || Backup.makeCopy(db, backupDir, { kind: 'manual' });
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, name: r.name, bytes: r.bytes, status: backupStatus() });
    }
    if (p === '/api/backup/restore' && M === 'POST') {
      const b = await readJson(req); const r = noBackupDir() || Backup.requestRestore({ dbPath, dir: backupDir, name: b.file, confirm: b.confirm });
      return r.error ? json(res, r.status || 400, { error: r.error, code: r.code }) : json(res, 200, { ...r, status: backupStatus() });
    }
    if (p === '/api/backup/restore/cancel' && M === 'POST') { await readJson(req); return json(res, 200, { ...(noBackupDir() ? { ok: true, cancelled: false } : Backup.cancelRestore(dbPath)), status: backupStatus() }); }
    if (p === '/api/backup/export' && M === 'POST') {
      const b = await readJson(req); const r = noBackupDir() || await Backup.exportEncrypted(db, { dir: backupDir, password: b.password, dest: b.dest, publicDir });
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, name: r.name, file: r.file, bytes: r.bytes, status: backupStatus() });
    }
    if (p === '/api/backup/import' && M === 'POST') {
      const b = await readJson(req); const key = 'bk:' + ip; if (auth.locked(key)) return json(res, 429, { error: 'Muitas tentativas. Aguarde um minuto.' });
      const r = noBackupDir() || await Backup.importEncrypted({ dir: backupDir, file: b.file, password: b.password });
      if (r.error && r.code === 'senha') auth.fail(key); else if (r.ok) auth.clearFail(key);
      return r.error ? json(res, r.status || 400, { error: r.error, code: r.code }) : json(res, 200, { ok: true, name: r.name, status: backupStatus() });
    }
    if (p === '/api/summary' && M === 'GET') {
      const month = sp.get('month'); const card = cardParam(sp.get('card'));
      return json(res, 200, Q.summary(db, MONTH_RE.test(month || '') ? month : Q.nowMonth(), card));
    }
    if (p === '/api/insights' && M === 'GET') {
      const month = sp.get('month'); const ctx = Q.insightsContext(db, MONTH_RE.test(month || '') ? month : Q.nowMonth());
      ctx.cash = CF.compute(db, { today: Loans.todayISO(), withPattern: false }); // alertas só usam o conhecido: a estimativa do padrão nunca entra
      return json(res, 200, { month: ctx.month, hasIncome: ctx.hasIncome, realInvoice: ctx.realMonth, projectedOnly: !ctx.realMonth && ctx.tx.length > 0, insights: buildInsights(ctx) });
    }
    if (p === '/api/transactions' && M === 'GET') { cardParam(sp.get('card')); return json(res, 200, Q.listTransactions(db, sp)); }
    let m;
    if (p === '/api/transactions' && M === 'POST') {
      const b = await readJson(req); const amount = num(b.amount);
      const descr = String(b.descr || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!descr || !(amount > 0) || !L.validDate(b.date)) return json(res, 400, { error: 'Informe data, valor e descrição' });
      if (b.month && !MONTH_RE.test(b.month)) return json(res, 400, { error: 'Mês inválido' });
      const cid = intOrNull(b.card_id); const card = cid ? C.getCard(db, cid) : null;
      if (Number.isNaN(cid) || (cid && !card)) return json(res, 400, { error: 'Cartão inválido' });
      const id = imp.addManualTx({ uid: crypto.randomUUID(), descr, amount, date: b.date, month: b.month || null, card_id: cid, pending: !!b.pending, note: String(b.note || '').slice(0, 200) });
      return json(res, 201, { ok: true, id });
    }
    if ((m = p.match(/^\/api\/transactions\/(\d+)$/)) && M === 'DELETE') {
      const t = q1('SELECT * FROM tx WHERE id=?', +m[1]); if (!t) return json(res, 404, { error: 'não encontrado' });
      if (!t.manual || t.inst_total > 1) return json(res, 400, { error: 'Só lançamentos manuais avulsos podem ser apagados' });
      run('DELETE FROM tx WHERE id=?', t.id); return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/transactions\/(\d+)$/)) && M === 'PATCH') {
      const b = await readJson(req); const id = +m[1];
      const t = q1('SELECT * FROM tx WHERE id=?', id); if (!t) return json(res, 404, { error: 'não encontrado' });
      if (b.category !== undefined && !(typeof b.category === 'string' && Cat.exists(db, b.category))) return json(res, 400, { error: 'Categoria inválida: informe o nome de uma categoria existente (não arquivada).' });
      if (b.category) {
        run('UPDATE tx SET category=?, cat_manual=1 WHERE id=?', b.category, id);
        if (b.apply_similar) { run('DELETE FROM rule_tombstones WHERE pattern=?', L.norm(t.base)); run('INSERT INTO rules(pattern,category,user) VALUES(?,?,1) ON CONFLICT(pattern) DO UPDATE SET category=excluded.category,user=1', L.norm(t.base), b.category); imp.reclassify(); }
      }
      if (typeof b.ignored === 'boolean') run('UPDATE tx SET ignored=? WHERE id=?', b.ignored ? 1 : 0, id);
      if (typeof b.pending === 'boolean') { if (!t.manual) return json(res, 400, { error: 'Só lançamentos manuais têm status em processamento' }); run('UPDATE tx SET pending=? WHERE id=?', b.pending ? 1 : 0, id); }
      if ('card_id' in b) {
        if (!t.manual) return json(res, 400, { error: 'Só lançamentos manuais podem trocar de cartão' });
        const cid = intOrNull(b.card_id); const c = cid ? C.getCard(db, cid) : null;
        if (Number.isNaN(cid) || (cid && !c)) return json(res, 400, { error: 'Cartão inválido' });
        run('UPDATE tx SET card_id=?, source=? WHERE id=? OR (inst_key=? AND manual=1)', cid, c ? c.name : 'Manual', id, t.inst_key);
        imp.rebuild();
      }
      return json(res, 200, { ok: true });
    }
    if (p === '/api/cards' && M === 'GET') { const P = Limits.compute(db, Loans.todayISO()); const CR = Q.cardCredits(db); return json(res, 200, C.listCards(db).map((c) => cardOut(c, P, CR))); }
    if (p === '/api/limit-groups' && M === 'GET') return json(res, 200, Limits.listGroups(db, Loans.todayISO()));
    if (p === '/api/limit-groups' && M === 'POST') {
      const r = Limits.createGroup(db, await readJson(req));
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 201, { ok: true, group: Limits.groupOut(db, r.group.id, Loans.todayISO()) });
    }
    if ((m = p.match(/^\/api\/limit-groups\/(\d+)$/))) {
      const id = +m[1]; const one = () => Limits.groupOut(db, id, Loans.todayISO());
      if (M === 'GET') return one() ? json(res, 200, one()) : json(res, 404, { error: 'Grupo de limite não encontrado.' });
      if (M === 'PUT') { const r = Limits.updateGroup(db, id, await readJson(req)); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, group: one() }); }
      if (M === 'DELETE') { const r = Limits.removeGroup(db, id); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    }
    if (p === '/api/cards' && M === 'POST') {
      const r = C.createCard(db, await readJson(req));
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 201, { ok: true, card: cardOut(r.card) });
    }
    if ((m = p.match(/^\/api\/cards\/(\d+)$/))) {
      if (M === 'GET') { const c = C.getCard(db, +m[1]); return c ? json(res, 200, cardOut(c)) : json(res, 404, { error: 'Cartão não encontrado.' }); }
      if (M === 'PUT') { const r = C.updateCard(db, +m[1], await readJson(req)); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, card: cardOut(r.card) }); }
      if (M === 'DELETE') { const r = C.removeCard(db, +m[1]); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    }
    if (p === '/api/loans' && M === 'GET') return json(res, 200, Loans.listLoans(db));
    if (p === '/api/loans' && M === 'POST') {
      const r = Loans.createLoan(db, await readJson(req));
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 201, { ok: true, loan: Loans.listLoans(db).find((l) => l.id === r.loan.id) });
    }
    if ((m = p.match(/^\/api\/loans\/(\d+)\/payments(?:\/(\d+))?$/)) && M === 'PATCH') {
      const b = await readJson(req); const id = +m[1];
      const r = m[2] ? Loans.setPayment(db, id, +m[2], b) : Loans.setPaidUntil(db, id, b);
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, loan: Loans.listLoans(db).find((l) => l.id === id) });
    }
    if ((m = p.match(/^\/api\/loans\/(\d+)$/))) {
      const id = +m[1]; const one = () => Loans.listLoans(db).find((l) => l.id === id);
      if (M === 'GET') return one() ? json(res, 200, one()) : json(res, 404, { error: 'Empréstimo não encontrado.' });
      if (M === 'PUT') { const r = Loans.updateLoan(db, id, await readJson(req)); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, loan: one() }); }
      if (M === 'DELETE') { const r = Loans.removeLoan(db, id); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    }
    if (p === '/api/incomes' && M === 'GET') {
      const mon = MONTH_RE.test(sp.get('month') || '') ? sp.get('month') : Q.nowMonth();
      return json(res, 200, q('SELECT * FROM incomes ORDER BY recurring DESC, id DESC').map((i) => (i.recurring ? { ...i, ...effectiveOf(i, mon) } : { ...i, date_effective: i.date, moved: false })));
    }
    if (p === '/api/incomes' && M === 'POST') {
      const b = await readJson(req); const amount = num(b.amount);
      if (!b.descr || !(amount > 0)) return json(res, 400, { error: 'Informe descrição e valor' });
      const rec = b.recurring ? 1 : 0;
      if (rec && !MONTH_RE.test(b.start_month || '')) return json(res, 400, { error: 'Informe o mês inicial (AAAA-MM, mês 01 a 12)' });
      if (rec && b.end_month !== undefined && b.end_month !== null && b.end_month !== '' && !MONTH_RE.test(b.end_month)) return json(res, 400, { error: 'Mês final inválido (AAAA-MM, mês 01 a 12)' });
      if (!rec && !L.validDate(b.date)) return json(res, 400, { error: 'Informe a data' });
      const rule = b.weekend_rule === undefined || b.weekend_rule === null || b.weekend_rule === '' ? 'none' : b.weekend_rule;
      if (!['none', 'prev_business'].includes(rule)) return json(res, 400, { error: "weekend_rule deve ser 'none' ou 'prev_business'" });
      const tj = b.to_joint === undefined || b.to_joint === null || b.to_joint === '' ? 0 : num(b.to_joint);
      if (!(tj >= 0) || tj > amount + 0.0001) return json(res, 400, { error: 'O valor destinado à conta conjunta deve ficar entre 0 e o valor da receita' });
      if (rec && tj > 0) return json(res, 400, { error: 'Só receita única pode ser destinada à conta conjunta' });
      const day = Math.min(31, Math.max(1, parseInt(b.day) || 5));
      const r = run('INSERT INTO incomes(descr,amount,recurring,day,start_month,end_month,date,category,weekend_rule,to_joint) VALUES(?,?,?,?,?,?,?,?,?,?)', String(b.descr).slice(0, 80), amount, rec, day, rec ? b.start_month : null, rec && MONTH_RE.test(b.end_month || '') ? b.end_month : null, rec ? null : b.date, String(b.category || 'Outros').slice(0, 40), rec ? rule : 'none', rec ? 0 : Math.round(tj * 100) / 100);
      return json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
    }
    if ((m = p.match(/^\/api\/incomes\/(\d+)$/))) {
      if (M === 'DELETE') { run('DELETE FROM incomes WHERE id=?', +m[1]); return json(res, 200, { ok: true }); } // a saída extra da conjunta é derivada da receita: some junto
      if (M === 'PATCH') {
        const b = await readJson(req); const cur = q1('SELECT * FROM incomes WHERE id=?', +m[1]); if (!cur) return json(res, 404, { error: 'Receita não encontrada' });
        if (b.weekend_rule !== undefined) { if (!['none', 'prev_business'].includes(b.weekend_rule)) return json(res, 400, { error: "weekend_rule deve ser 'none' ou 'prev_business'" }); if (cur.recurring) run('UPDATE incomes SET weekend_rule=? WHERE id=?', b.weekend_rule, cur.id); }
        if (b.active !== undefined) { const a = L.parseBool(b.active); if (a === undefined) return json(res, 400, { error: 'active deve ser verdadeiro ou falso.' }); run('UPDATE incomes SET active=? WHERE id=?', a ? 1 : 0, cur.id); }
        return json(res, 200, { ok: true });
      }
    }
    if (p === '/api/rules' && M === 'GET') return json(res, 200, { items: Cat.listRules(db) });
    if ((m = p.match(/^\/api\/rules\/(\d+)$/)) && M === 'DELETE') { const r = Cat.removeRule(db, +m[1]); if (r.error) return json(res, r.status || 400, { error: r.error }); imp.reclassify(); return json(res, 200, r); }
    if (p === '/api/categories' && M === 'GET') return json(res, 200, Cat.list(db));
    if (p === '/api/categories' && M === 'POST') { const r = Cat.create(db, await readJson(req)); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 201, { ok: true, category: r.category }); }
    if ((m = p.match(/^\/api\/categories\/(\d+)\/merge$/)) && M === 'POST') {
      const b = await readJson(req); if (!/^\d+$/.test(String(b.into ?? ''))) return json(res, 400, { error: 'Informe a categoria de destino (into).' });
      const r = Cat.merge(db, +m[1], Number(b.into)); if (r.error) return json(res, r.status || 400, { error: r.error });
      imp.reclassify(); return json(res, 200, r);
    }
    if ((m = p.match(/^\/api\/categories\/(\d+)$/))) {
      if (M === 'GET') { const c = Cat.get(db, +m[1]); return c ? json(res, 200, { ...c, archived: !!c.archived }) : json(res, 404, { error: 'Categoria não encontrada.' }); }
      if (M === 'PUT') { const r = Cat.update(db, +m[1], await readJson(req)); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, category: r.category }); }
      if (M === 'DELETE') { const r = Cat.remove(db, +m[1]); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    }
    if (p === '/api/recurrences' && M === 'GET') return json(res, 200, Rec.overview(db, Loans.todayISO()));
    if (p === '/api/recurrences' && M === 'POST') { const r = Rec.createRecurrence(db, await readJson(req)); if (r.error) return json(res, r.status || 400, { error: r.error }); Rec.applyCategories(db); return json(res, 201, { ok: true, recurrence: r.recurrence }); }
    if (p === '/api/recurrences/dismiss' && M === 'POST') { const b = await readJson(req); return b.key ? json(res, 200, Rec.dismiss(db, String(b.key))) : json(res, 400, { error: 'Informe a sugestão (key).' }); }
    if (p === '/api/recurrences/occurrences' && M === 'GET') { const f = sp.get('from'), t = sp.get('to'); return json(res, 200, Rec.occurrences(db, { today: Loans.todayISO(), from: MONTH_RE.test(f || '') ? f : null, to: MONTH_RE.test(t || '') ? t : null })); }
    if ((m = p.match(/^\/api\/recurrences\/(\d+)\/links$/)) && M === 'POST') {
      const b = await readJson(req); const id = +m[1]; const uid = String(b.uid || '');
      const r = b.action === 'clear' ? Rec.clearLink(db, id, uid) : b.action === 'link' ? Rec.linkTx(db, id, uid) : b.action === 'unlink' ? Rec.unlink(db, id, uid) : { error: "action deve ser 'link', 'unlink' ou 'clear'." };
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r);
    }
    if ((m = p.match(/^\/api\/recurrences\/(\d+)$/))) {
      const id = +m[1];
      if (M === 'GET') { const r = Rec.getRow(db, id); return r ? json(res, 200, r) : json(res, 404, { error: 'Recorrência não encontrada.' }); }
      if (M === 'PUT') { const r = Rec.updateRecurrence(db, id, await readJson(req)); if (r.error) return json(res, r.status || 400, { error: r.error }); Rec.applyCategories(db); return json(res, 200, { ok: true, recurrence: r.recurrence }); }
      if (M === 'DELETE') { const r = Rec.removeRecurrence(db, id); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    }
    // Previsões de gasto (Task 8). Sugestão nunca soma sozinha: só vira previsão ativa quando o usuário a aceita (valor editável).
    if (p === '/api/forecasts/pattern' && M === 'GET') return json(res, 200, Pattern.compute(db, Loans.todayISO())); // Task 9 A1: cenário "Se mantiver o padrão" por cartão (estimativa, nunca soma com previsões)
    if (p === '/api/forecasts/suggestions' && M === 'GET') return json(res, 200, Fc.suggestions(db, Loans.todayISO()));
    if (p === '/api/forecasts/suggestions/accept' && M === 'POST') { const r = Fc.acceptSuggestion(db, await readJson(req), Loans.todayISO()); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 201, { ok: true, forecast: r.forecast }); }
    if (p === '/api/forecasts/recalc' && M === 'POST') return json(res, 200, Fc.recalc(db, Loans.todayISO()));
    if (p === '/api/forecasts' && M === 'GET') return json(res, 200, Fc.list(db, Loans.todayISO()));
    if (p === '/api/forecasts' && M === 'POST') { const r = Fc.create(db, await readJson(req)); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 201, { ok: true, forecast: r.forecast }); }
    if ((m = p.match(/^\/api\/forecasts\/(\d+)$/))) {
      const id = +m[1];
      if (M === 'GET') { const r = Fc.getRow(db, id); return r ? json(res, 200, { ...r, active: !!r.active, edited: !!r.edited }) : json(res, 404, { error: 'Previsão não encontrada.' }); }
      if (M === 'PUT') { const r = Fc.update(db, id, await readJson(req)); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, forecast: r.forecast }); }
      if (M === 'DELETE') { const r = Fc.remove(db, id); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    }
    if (p === '/api/accounts' && M === 'GET') return json(res, 200, Acc.listAccounts(db, Loans.todayISO()));
    if (p === '/api/accounts' && M === 'POST') { const r = Acc.createAccount(db, await readJson(req), Loans.todayISO()); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 201, { ok: true, account: r.account }); }
    if ((m = p.match(/^\/api\/accounts\/(\d+)\/balances(?:\/(\d+))?$/))) {
      const id = +m[1];
      if (M === 'GET' && !m[2]) return Acc.getAccount(db, id) ? json(res, 200, Acc.listBalances(db, id)) : json(res, 404, { error: 'Conta não encontrada.' });
      if (M === 'POST' && !m[2]) { const r = Acc.addBalance(db, id, await readJson(req), Loans.todayISO()); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 201, { ok: true, ...r }); }
      if (M === 'DELETE' && m[2]) { const r = Acc.removeBalance(db, id, +m[2], Loans.todayISO()); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    }
    if ((m = p.match(/^\/api\/accounts\/(\d+)$/))) {
      const id = +m[1];
      if (M === 'PUT') { const r = Acc.updateAccount(db, id, await readJson(req), Loans.todayISO()); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, account: r.account }); }
      if (M === 'DELETE') { const r = Acc.removeAccount(db, id); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    }
    if (p === '/api/cashflow' && M === 'GET') return json(res, 200, CF.compute(db, { today: Loans.todayISO() }));
    if (p === '/api/cashflow/mark' && M === 'POST') {
      const b = await readJson(req); const r = CF.mark(db, b.key, b, Loans.todayISO());
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, cashflow: CF.compute(db, { today: Loans.todayISO() }) });
    }
    if (p === '/api/installments/superseded' && M === 'GET') return json(res, 200, { items: Inst.listSuperseded(db), note: 'Parcelas digitadas à mão que foram substituídas pela parcela real do mesmo contrato (cartão, n/total, data exata, valor ±0,10). POST /api/installments/restore {uid} desfaz.' });
    if (p === '/api/installments/restore' && M === 'POST') {
      const b = await readJson(req); const r = Inst.restoreSuperseded(db, String(b.uid || '')); if (!r) return json(res, 404, { error: 'Parcela substituída não encontrada (ou já restaurada).' });
      imp.rebuild(); return json(res, 200, { ok: true, restored: r.uid, ignoredReal: r.real_uid, note: 'A parcela real do par ficou ignorada para não contar em dobro.' });
    }
    if ((m = p.match(/^\/api\/installments\/(.+)$/)) && M === 'DELETE') { // exclui o parcelamento digitado à mão (contrato inteiro, chave inst_key codificada na URL)
      let key; try { key = decodeURIComponent(m[1]); } catch { return json(res, 400, { error: 'Chave inválida' }); }
      const n = Inst.deleteManualContract(db, key); if (!n) return json(res, 404, { error: 'Parcelamento manual não encontrado (só parcelas digitadas à mão podem ser excluídas).' });
      imp.rebuild(); return json(res, 200, { ok: true, deleted: n });
    }
    if (p === '/api/installments' && M === 'POST') {
      const b = await readJson(req); const amount = num(b.amount), n = parseInt(b.n), total = parseInt(b.total);
      if (!b.descr || !(amount > 0) || !(n >= 1 && total >= n && total <= 60) || !L.validDate(b.date)) return json(res, 400, { error: 'Dados inválidos' });
      if (b.month && !MONTH_RE.test(b.month)) return json(res, 400, { error: 'Mês inválido' });
      const cid = intOrNull(b.card_id); const card = cid ? C.getCard(db, cid) : null;
      if (Number.isNaN(cid) || (cid && !card)) return json(res, 400, { error: 'Cartão inválido' });
      imp.addInstallment({ uid: `manual|${crypto.randomUUID()}`, descr: String(b.descr).slice(0, 80), amount, n, total, date: b.date, month: b.month || null, card_id: cid, source: String(b.source || 'Manual').slice(0, 40) });
      return json(res, 200, { ok: true });
    }
    if (p === '/api/settings' && M === 'PUT') {
      const b = await readJson(req);
      if (b.conj_total === undefined && (b.conj_dia !== undefined || b.conj_rule !== undefined)) { // só as regras do fluxo diário
        const e = settingsFlow(b); if (e) return json(res, 400, { error: e });
        return json(res, 200, { ok: true });
      }
      const t = num(b.conj_total), i = num(b.conj_invest || 0);
      if (!(t >= 0) || !(i >= 0) || i > t || !MONTH_RE.test(b.conj_inicio || '')) return json(res, 400, { error: 'Valores inválidos' });
      const e = settingsFlow(b); if (e) return json(res, 400, { error: e });
      setSet('conj_total', t); setSet('conj_invest', i); setSet('conj_inicio', b.conj_inicio);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/sync' && M === 'POST') return json(res, 200, { results: await syncAsync(), inbox: inboxDir, warnings: warnings() });
    if (p === '/api/imports' && M === 'GET') return json(res, 200, { inbox: inboxDir, items: q('SELECT id,file,mtime,size,source,rows,added,balance,balance_date,at,card_id,month,due_date,open,account_id,origin_id,recon_error FROM imports ORDER BY at DESC'), notes: fileNotes(), warnings: warnings(), reviews: Origins.listReviews(db), accounts: Acc.listAccounts(db, Loans.todayISO()).filter((a) => a.active).map((a) => ({ id: a.id, name: a.name })) });
    // Extratos de conta sem vínculo inequívoco com uma conta (3.2): nada foi alterado até o usuário vincular a origem a uma conta (existente ou nova) ou descartar o arquivo.
    if (p === '/api/imports/reviews' && M === 'GET') return json(res, 200, { items: Origins.listReviews(db), accounts: Acc.listAccounts(db, Loans.todayISO()).filter((a) => a.active) });
    if ((m = p.match(/^\/api\/imports\/reviews\/(\d+)\/(link|dismiss)$/)) && M === 'POST') {
      const b = await readJson(req); const r = m[2] === 'link' ? imp.resolveReview(+m[1], b) : imp.dismissReview(+m[1]);
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ...r, reviews: Origins.listReviews(db) });
    }
    if ((m = p.match(/^\/api\/accounts\/(\d+)\/origins\/(\d+)$/)) && M === 'DELETE') { const r = Origins.unlink(db, +m[1], +m[2]); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    // Central de revisão da conciliação (3.3): estados confirmado | sugerido | ambiguo | nao_conciliado | desfeito | ignorado.
    if (p === '/api/reconcile' && M === 'GET') {
      const st = sp.get('state'); if (st && !Recon.STATES.includes(st)) return json(res, 400, { error: 'Estado inválido' });
      return json(res, 200, Recon.list(db, { today: Loans.todayISO(), state: st || null }));
    }
    if ((m = p.match(/^\/api\/reconcile\/items\/(\d+)\/(confirm|link|ignore|undo)$/)) && M === 'POST') {
      const id = +m[1], b = await readJson(req), t = Loans.todayISO();
      const r = m[2] === 'confirm' ? Recon.confirm(db, id, t) : m[2] === 'link' ? Recon.link(db, id, b.keys !== undefined ? b.keys : (b.key ? [b.key] : []), t) : m[2] === 'ignore' ? Recon.ignore(db, id, t) : Recon.undo(db, id, t);
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ...r, cashflow: CF.compute(db, { today: t }) });
    }
    if (p === '/api/reconcile/reprocess' && M === 'POST') { // reprocessa a conciliação dos extratos que falharam (o saldo já foi gravado e não é tocado)
      const b = await readJson(req); const f = b.file === undefined || b.file === null ? null : String(b.file); if (f !== null && (f.length > 150 || f.includes('/') || f.includes('\\'))) return json(res, 400, { error: 'Arquivo inválido' });
      return json(res, 200, { ok: true, results: imp.reprocessReconcile(f), cashflow: CF.compute(db, { today: Loans.todayISO() }) });
    }
    // Pagamentos de fatura (parciais/antecipados/integrais): histórico, registro manual, desfazer (sem apagar) e alocação de sugestão. Valores em reais na API; centavos no banco.
    if (p === '/api/invoice-payments' && M === 'GET') {
      const cid = sp.get('card_id'), mo = sp.get('month'), st = sp.get('status');
      if ((cid && !/^\d+$/.test(cid)) || (mo && !L.isYM(mo)) || (st && !IP.STATUSES.includes(st))) return json(res, 400, { error: 'Filtro inválido' });
      return json(res, 200, { items: IP.list(db, { cardId: cid ? +cid : null, month: mo || null, status: st || null }), diagnosis: InvGap.diagnose(db, { cardId: cid ? +cid : null, month: mo || null }) });
    }
    if (p === '/api/invoice-payments' && M === 'POST') {
      const b = await readJson(req); const amount = Number(b.amount);
      if (!/^\d+$/.test(String(b.card_id)) || !L.isYM(b.month) || !(amount > 0) || !L.validDate(b.date)) return json(res, 400, { error: 'Informe card_id, month (AAAA-MM), amount (> 0) e date (AAAA-MM-DD).' });
      const r = IP.record(db, { cardId: +b.card_id, month: b.month, amount, date: b.date, sourceType: 'manual', sourceRef: 'manual:' + crypto.randomUUID(), status: 'aplicado', note: String(b.note || '').slice(0, 200), evidence: ['informado pelo usuário'] });
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, payment: r.payment, cashflow: CF.compute(db, { today: Loans.todayISO() }) });
    }
    // T11: um pagamento visto em várias fontes é UM pagamento. Desvincular uma fonte (refs/:refId/unlink) não desfaz o pagamento; desfazer o pagamento (undo) exige confirm:true e tem prévia sem escrita.
    if ((m = p.match(/^\/api\/invoice-payments\/(\d+)\/undo-preview$/)) && M === 'GET') {
      const r = IP.previewUndo(db, +m[1]); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, preview: r });
    }
    if ((m = p.match(/^\/api\/invoice-payments\/(\d+)\/refs\/(\d+)\/unlink$/)) && M === 'POST') {
      const b = await readJson(req); const r = IP.unlinkRef(db, +m[1], +m[2], String(b.reason || 'evidência desvinculada pelo usuário'));
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, unlinked: r.unlinked, review: !!r.review, payment: r.payment, cashflow: CF.compute(db, { today: Loans.todayISO() }) });
    }
    if ((m = p.match(/^\/api\/invoice-payments\/(\d+)\/(reverse|allocate|undo|reactivate)$/)) && M === 'POST') {
      const b = await readJson(req); const id = +m[1];
      if ((m[2] === 'undo' || m[2] === 'reactivate') && b.confirm !== true) return json(res, 400, { error: 'Confirmação obrigatória (confirm: true). Consulte antes a prévia em undo-preview.' });
      const r = m[2] === 'reverse' || m[2] === 'undo' ? IP.reverse(db, id, String(b.reason || 'desfeito pelo usuário')) : m[2] === 'reactivate' ? IP.reactivate(db, id) : IP.allocate(db, id, { cardId: b.card_id, month: b.month, acknowledge: b.acknowledge === true });
      return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ok: true, payment: r.payment, ...(r.merge_candidate ? { merge_candidate: r.merge_candidate, warning: r.warning } : {}), cashflow: CF.compute(db, { today: Loans.todayISO() }) });
    }
    // T11/merge: mesclar um item divergente em outro pagamento do mesmo cartão (um pagamento lógico; refs preservadas; o item fica desfeito, não conta). Exige confirm:true; idempotente.
    if ((m = p.match(/^\/api\/invoice-payments\/(\d+)\/merge$/)) && M === 'POST') {
      const b = await readJson(req);
      if (b.confirm !== true) return json(res, 400, { error: 'Confirmação obrigatória (confirm: true).' });
      if (!/^\d+$/.test(String(b.into))) return json(res, 400, { error: 'Informe o pagamento de destino (into).' });
      const r = IP.merge(db, +m[1], +b.into); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, { ...r, cashflow: CF.compute(db, { today: Loans.todayISO() }) });
    }
    // G2/T25: movimentos bancários (ledger-sombra: não alimenta summary/cards/cashflow). Respostas sem uid, número de conta nem identificador de origem.
    if (p === '/api/bank-movements' && M === 'GET') {
      const g = (k) => { const v = sp.get(k); return v === null || v === '' ? null : v; };
      const acc = g('account'), from = g('from'), to = g('to'), type = g('type'), st = g('status'), qq = g('q'), page = g('page'), per = g('per');
      if ((acc && !/^\d+$/.test(acc)) || (from && !L.validDate(from)) || (to && !L.validDate(to)) || (type && !BM.TYPES.includes(type)) || (st && !BM.STATUSES.includes(st))
        || (page && !/^[1-9]\d{0,6}$/.test(page)) || (per && !/^[1-9]\d{0,2}$/.test(per)) || (per && +per > 200) || (qq && qq.length > 100)) return json(res, 400, { error: 'Filtro inválido' });
      return json(res, 200, BM.search(db, { account: acc, from, to, type, status: st, q: qq, page, per }));
    }
    if (p === '/api/bank-movements/coverage' && M === 'GET') {
      const acc = sp.get('account'); if (acc && !/^\d+$/.test(acc)) return json(res, 400, { error: 'Filtro inválido' });
      return json(res, 200, Coverage.compute(db, { accountId: acc ? +acc : null }));
    }
    if (p === '/api/bank-movements/reprocess' && M === 'POST') { // idempotente: relê os extratos já importados (sem tocar em saldo nem conciliação) e reclassifica
      const results = imp.reprocessMovements(); return json(res, 200, { ok: true, results, classified: BM.classify(db), coverage: Coverage.compute(db) });
    }
    if ((m = p.match(/^\/api\/bank-movements\/(\d+)$/)) && M === 'PATCH') {
      const r = BM.updateManual(db, +m[1], await readJson(req)); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r);
    }
    if ((m = p.match(/^\/api\/bank-movements\/(\d+)\/undo-manual$/)) && M === 'POST') { const r = BM.undoManual(db, +m[1]); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    if (p === '/api/reconcile/holder' && M === 'PUT') { const r = Recon.setHolder(db, (await readJson(req)).name); return r.error ? json(res, r.status || 400, { error: r.error }) : json(res, 200, r); }
    if (p === '/api/upload' && M === 'POST') {
      const name = safeUploadName(url.searchParams.get('name'));
      if (!name) return json(res, 400, { error: 'Envie .ofx, .csv ou .pdf' });
      const buf = await body(req, 20e6);
      if (!buf.length) return json(res, 400, { error: 'Arquivo vazio' });
      if (/\.pdf$/i.test(name) && (buf.length > 8 * 1024 * 1024 || buf.subarray(0, 5).toString('latin1') !== '%PDF-')) return json(res, 400, { error: 'PDF inválido ou maior que 8 MB.' });
      const st = storeUpload(inboxDir, name, buf);
      return json(res, 200, { file: st.name, renamed: st.renamed, duplicate: st.duplicate, results: await syncAsync() });
    }
    return json(res, 404, { error: 'rota inexistente' });
  }

  function serveStatic(req, res, url) {
    let dec; try { dec = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end('400'); }
    if (dec.includes('\0')) { res.writeHead(400); return res.end('400'); }
    const rel = dec === '/' ? '/index.html' : dec;
    const file = rel === '/vendor/chart.js' ? CHART : path.resolve(publicDir, '.' + rel);
    if (file !== CHART && !file.startsWith(path.resolve(publicDir) + path.sep)) { res.writeHead(404); return res.end('404'); }
    let st; try { st = fs.statSync(file); } catch { st = null; }
    if (!st || !st.isFile()) { res.writeHead(404); return res.end('404'); }
    const ext = path.extname(file).toLowerCase();
    const h = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Length': st.size };
    if (ext === '.svg') h['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";
    res.writeHead(200, h);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:");
    try {
      guard(req);
      const url = new URL(req.url, 'http://x');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('405'); }
      return serveStatic(req, res, url);
    } catch (e) {
      if (e instanceof HttpError) { if (!res.headersSent) json(res, e.status, { error: e.message }, e.status === 413 ? { Connection: 'close' } : {}); else res.end(); return; }
      console.error(e); if (!res.headersSent) json(res, 500, { error: 'erro interno' }); else res.end();
    }
  });
  const close = () => { closed = true; clearInterval(timer); if (autoBackup) autoBackup.stop(); server.close(); try { db.close(); } catch { /* já fechado */ } };
  return { server, db, imp, close, migration: mig, syncAsync, pdfReady, restored, backupDir };
}

function start() {
  const port = Number(process.env.PORT || 3000);
  const inboxDir = process.env.INBOX_DIR || path.join(ROOT, 'Dados Base');
  const dbPath = process.env.DB_PATH || path.join(__dirname, 'contas.sqlite');
  let app;
  if (process.env.TEST_TODAY && !process.env.DB_PATH) console.log('TEST_TODAY ignorado: só vale junto com DB_PATH (modo de teste).');
  try { app = createApp({ dbPath, inboxDir, port, env: process.env, testAllowed: !!process.env.DB_PATH, today: process.env.TEST_TODAY || null, asyncPdf: true }); }
  catch (e) { console.error(`ERRO: ${e.message}`); process.exit(1); }
  if (app.migration.migrated) console.log(`Banco v${app.migration.from || 1} migrado para v${DB.SCHEMA_VERSION}. Backup: ${app.migration.backup}`);
  app.server.listen(port, '127.0.0.1', () => console.log(`Controle de contas em http://localhost:${port}  (pasta de entrada: ${inboxDir})`));
  // Integridade na partida (3.4): não bloqueia a abertura do servidor; só contagens no log (nunca valores).
  setTimeout(() => { try { console.log(Integrity.logLine(app.db)); } catch { /* banco já fechado */ } }, 1500).unref();
}

if (require.main === module) start();
module.exports = { createApp, safeUploadName, storeUpload };
