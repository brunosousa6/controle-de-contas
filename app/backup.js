'use strict';
// Backup, restauração assistida e cópia criptografada (Fase 1, item 3.5). Só funções sobre arquivos/handles recebidos: nada de estado global.
// Pasta de cópias = a mesma do backup automático. Nomes (a rotação automática só toca em contas-auto-*):
//   contas-auto-AAAA-MM-DD.sqlite · contas-manual-AAAAMMDD-HHMMSS.sqlite · contas-pre-restore-AAAAMMDD-HHMMSS[-bruto].sqlite · contas-importado-AAAAMMDD-HHMMSS.sqlite
// Estado (último backup válido, última falha, última restauração) fica num arquivo ao lado das cópias (backup-status.json), NÃO no banco: uma restauração voltaria o banco no tempo.
// Restauração = marcador `<banco>.restore-pending.json` + troca na próxima partida, antes de abrir o banco (no Windows o arquivo aberto não pode ser trocado; sem -wal/-shm velhos por perto).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const AB = require('./autobackup');

const SQLITE_MAGIC = 'SQLite format 3\0';
const CORE_TABLES = ['users', 'tx', 'settings', 'imports']; // existem desde o esquema v1; as tabelas novas entram por migração ao abrir
const CONFIRM_WORD = 'RESTAURAR';
const MIN_BACKUP_PW = 10, MAX_BACKUP_PW = 256;
const EXT_ENC = '.ccbk';
const KINDS = [['auto', AB.NAME_RE], ['manual', /^contas-manual-\d{8}-\d{6}(?:-\d+)?\.sqlite$/], ['pre-restore', /^contas-pre-restore-\d{8}-\d{6}(?:-\d+)?(?:-bruto)?\.sqlite$/], ['importado', /^contas-importado-\d{8}-\d{6}(?:-\d+)?\.sqlite$/]];
const kindOf = (name) => { const k = KINDS.find(([, re]) => re.test(String(name))); return k ? k[0] : null; };
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const q = (s) => String(s).replace(/'/g, "''");
const rm = (f) => { try { fs.rmSync(f, { force: true }); } catch { /* fica para depois */ } };
const msg = (e) => String((e && e.message) || e).slice(0, 200);
const mkdirPrivate = (dir) => fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); // no Windows o modo é ignorado: ver docs/PRIVACIDADE_E_RECUPERACAO.md
const chmodPrivate = (f) => { try { fs.chmodSync(f, 0o600); } catch { /* sem efeito no Windows */ } };
const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// ---------- validação de uma cópia ----------
// { ok:true, version } ou { ok:false, code, error }. Abre só leitura; fecha sempre (no Windows um handle aberto impede renomear/apagar).
function checkFile(file, { schemaVersion, lenient = false } = {}) {
  const maxV = schemaVersion ?? require('./db').SCHEMA_VERSION;
  let st; try { st = fs.statSync(file); } catch { return { ok: false, code: 'ausente', error: 'Arquivo não encontrado.' }; }
  if (!st.isFile() || st.size < 512) return { ok: false, code: 'nao_sqlite', error: 'O arquivo não é um banco SQLite válido.' };
  const fd = fs.openSync(file, 'r'); const head = Buffer.alloc(16);
  try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
  if (head.toString('latin1') !== SQLITE_MAGIC) return { ok: false, code: 'nao_sqlite', error: 'O arquivo não é um banco SQLite válido.' };
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const ic = db.prepare('PRAGMA integrity_check').all();
    if (!(ic.length === 1 && Object.values(ic[0])[0] === 'ok')) return { ok: false, code: 'corrompido', error: 'A verificação de integridade do banco falhou: a cópia está corrompida.' };
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (!lenient && version > maxV) return { ok: false, code: 'versao_futura', version, error: `A cópia é de uma versão mais nova do aplicativo (esquema ${version}; este aplicativo entende até ${maxV}). Atualize o aplicativo antes de restaurar.` };
    const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
    const miss = lenient ? [] : CORE_TABLES.filter((t) => !have.has(t));
    if (miss.length) return { ok: false, code: 'tabelas_ausentes', version, error: `Faltam tabelas essenciais na cópia (${miss.join(', ')}).` };
    return { ok: true, version };
  } catch (e) { return { ok: false, code: 'corrompido', error: `Não foi possível ler a cópia (${msg(e)}).` }; }
  finally { try { if (db) db.close(); } catch { /* já fechado */ } }
}

// ---------- estado persistido ----------
const statusFile = (dir) => path.join(dir, 'backup-status.json');
function readStatus(dir) { try { const j = JSON.parse(fs.readFileSync(statusFile(dir), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } }
function patchStatus(dir, patch) {
  try {
    mkdirPrivate(dir); const cur = readStatus(dir); const next = { ...cur, ...patch }; const tmp = `${statusFile(dir)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 1), { mode: 0o600 }); fs.renameSync(tmp, statusFile(dir)); return next;
  } catch { return null; } // o estado é só informativo: nunca derruba o fluxo
}
const iso = () => new Date().toISOString();

// Ligado ao backup automático (onResult): guarda a última cópia válida (criada ou já existente do dia) e a última falha.
function recordAuto(dir, r) {
  if (!r.ok) return patchStatus(dir, { lastError: { at: iso(), kind: 'auto', message: String(r.error || 'falha desconhecida').slice(0, 200) } });
  let at = iso(); if (!r.created) { try { at = fs.statSync(r.file).mtime.toISOString(); } catch { return null; } }
  const cur = readStatus(dir); const patch = {};
  if (cur.lastError) patch.lastError = null;
  if (!cur.lastOk || String(cur.lastOk.at) < at) patch.lastOk = { at, file: path.basename(r.file), kind: 'auto' };
  return Object.keys(patch).length ? patchStatus(dir, patch) : null;
}

// ---------- listagem ----------
function listBackups(dir) {
  let names; try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    const kind = kindOf(name); if (!kind) continue;
    try { const s = fs.statSync(path.join(dir, name)); if (s.isFile()) out.push({ name, kind, size: s.size, mtime: s.mtime.toISOString() }); } catch { /* sumiu no meio */ }
  }
  return out.sort((a, b) => (a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : a.name < b.name ? 1 : -1));
}

// ---------- cópia manual / de segurança (VACUUM INTO + integrity_check na cópia) ----------
function uniqueName(dir, kind, st) { let n = `contas-${kind}-${st}.sqlite`, i = 2; while (fs.existsSync(path.join(dir, n))) n = `contas-${kind}-${st}-${i++}.sqlite`; return n; }
function makeCopy(db, dir, { kind = 'manual', st = stamp() } = {}) {
  let tmp = null;
  try {
    mkdirPrivate(dir); const name = uniqueName(dir, kind, st); const file = path.join(dir, name); tmp = path.join(dir, `.${name}.tmp`); rm(tmp);
    db.exec(`VACUUM INTO '${q(tmp)}'`);
    const c = checkFile(tmp, { lenient: kind === 'pre-restore' }); if (!c.ok) throw new Error(c.error);
    fs.renameSync(tmp, file); tmp = null; chmodPrivate(file);
    const r = { ok: true, name, file, bytes: fs.statSync(file).size, version: c.version };
    patchStatus(dir, { lastOk: { at: iso(), file: name, kind, bytes: r.bytes }, lastError: null });
    return r;
  } catch (e) {
    if (tmp) rm(tmp);
    patchStatus(dir, { lastError: { at: iso(), kind, message: msg(e) } });
    return { ok: false, error: `Backup falhou: ${msg(e)}`, status: 500 };
  }
}

// ---------- restauração assistida ----------
const markerOf = (dbPath) => `${dbPath}.restore-pending.json`;
function readMarker(dbPath) { try { return JSON.parse(fs.readFileSync(markerOf(dbPath), 'utf8')); } catch { return null; } }
const inMemory = (dbPath) => !dbPath || dbPath === ':memory:' || String(dbPath).startsWith('file::memory:');

// Passo 1 (servidor em uso): valida a cópia escolhida e deixa o marcador. A troca acontece na próxima partida (applyPendingRestore).
function requestRestore({ dbPath, dir, name, confirm }) {
  if (inMemory(dbPath)) return { error: 'Restauração indisponível com banco em memória.', status: 409 };
  if (confirm !== CONFIRM_WORD) return { error: `Para restaurar, digite ${CONFIRM_WORD} para confirmar.`, status: 400 };
  if (typeof name !== 'string' || path.basename(name) !== name || !kindOf(name)) return { error: 'Cópia inválida: escolha uma cópia da lista.', status: 400 };
  const file = path.join(dir, name); if (!fs.existsSync(file)) return { error: 'Cópia não encontrada na pasta de backups.', status: 404 };
  const c = checkFile(file); if (!c.ok) return { error: c.error, code: c.code, status: 422 };
  const marker = { file: name, sha256: sha256File(file), size: fs.statSync(file).size, version: c.version, requestedAt: iso() };
  fs.writeFileSync(markerOf(dbPath), JSON.stringify(marker), { mode: 0o600 });
  return { ok: true, pending: { file: name, requestedAt: marker.requestedAt, version: c.version }, message: 'Restauração agendada. Feche e abra o aplicativo para aplicar: antes de trocar o banco será feita uma cópia de segurança do banco atual.' };
}
function cancelRestore(dbPath) { const had = !!readMarker(dbPath); rm(markerOf(dbPath)); return { ok: true, cancelled: had }; }

// true se outro processo está com o banco aberto (travamento exclusivo falha). Trocar o arquivo nessas condições corromperia o banco em uso.
function isInUse(dbPath) {
  if (!fs.existsSync(dbPath)) return false; let d;
  try { d = new DatabaseSync(dbPath); d.exec('PRAGMA locking_mode=EXCLUSIVE'); d.exec('BEGIN EXCLUSIVE'); d.exec('ROLLBACK'); return false; }
  catch (e) { return /locked|busy/i.test(String((e && e.message) || e)); }
  finally { try { if (d) d.close(); } catch { /* ignora */ } }
}

// Passo 2 (partida, ANTES de abrir o banco). Devolve null (sem marcador) ou { ok, at, from, preRestore, version, error?, code? }. Nunca lança.
function applyPendingRestore({ dbPath, dir, schemaVersion }) {
  const m = inMemory(dbPath) ? null : readMarker(dbPath); if (!m) return null;
  const done = (r) => { rm(markerOf(dbPath)); const res = { at: iso(), from: m && m.file, ...r }; patchStatus(dir, { lastRestore: res }); return res; };
  const fail = (error, code) => done({ ok: false, error, code, preRestore: null });
  const tmp = `${dbPath}.restoring.tmp`;
  try {
    if (!m || typeof m.file !== 'string' || path.basename(m.file) !== m.file || !kindOf(m.file)) return fail('Marcador de restauração inválido; nada foi alterado.', 'marcador');
    const cand = path.join(dir, m.file);
    if (isInUse(dbPath)) { const res = { at: iso(), from: m.file, ok: false, code: 'em_uso', error: 'O banco está aberto por outro processo; feche o outro aplicativo e abra de novo. Nada foi alterado e a restauração continua agendada.', preRestore: null }; patchStatus(dir, { lastRestore: res }); return res; }
    if (!fs.existsSync(cand)) return fail('A cópia escolhida não está mais na pasta de backups; nada foi alterado.', 'ausente');
    if (sha256File(cand) !== m.sha256) return fail('A cópia mudou depois do pedido de restauração; nada foi alterado.', 'alterada');
    const c = checkFile(cand, { schemaVersion }); if (!c.ok) return fail(`${c.error} Nada foi alterado.`, c.code);
    // Cópia de segurança do banco atual: sem ela não há troca.
    let pre = null;
    if (fs.existsSync(dbPath)) {
      const st = stamp(); let cur = null;
      try {
        cur = new DatabaseSync(dbPath);
        const r = makeCopy(cur, dir, { kind: 'pre-restore', st }); if (!r.ok) throw new Error(r.error);
        pre = r.name; try { cur.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* o close() consolida */ }
      } catch (e) {
        // Banco atual ilegível (é justamente um caso de restauração): guarda os arquivos brutos antes de trocar.
        try { if (cur) cur.close(); } catch { /* ignora */ } cur = null;
        const base = `contas-pre-restore-${uniqueName(dir, 'pre-restore', st).slice(19, -7)}-bruto.sqlite`;
        try { for (const [from, to] of [[dbPath, base], [`${dbPath}-wal`, `${base}-wal`], [`${dbPath}-shm`, `${base}-shm`]]) if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dir, to)); pre = base; }
        catch (e2) { return fail(`Não foi possível guardar o banco atual antes da troca (${msg(e2)}); nada foi alterado.`, 'sem_copia_seguranca'); }
      }
      try { if (cur) cur.close(); } catch { /* ignora */ }
    }
    // Troca: cópia do candidato ao lado do banco, valida, remove -wal/-shm velhos (um WAL antigo ao lado de um arquivo novo seria reaplicado) e renomeia por cima.
    rm(tmp); fs.copyFileSync(cand, tmp);
    const c2 = checkFile(tmp, { schemaVersion }); if (!c2.ok) { rm(tmp); return fail(`${c2.error} Nada foi alterado.`, c2.code); }
    rm(`${dbPath}-wal`); rm(`${dbPath}-shm`);
    try { fs.renameSync(tmp, dbPath); } catch (e) { rm(tmp); return fail(`Não foi possível trocar o banco (${msg(e)}); nada foi alterado. A cópia de segurança está em ${pre || 'não criada'}.`, 'troca'); }
    chmodPrivate(dbPath);
    return done({ ok: true, preRestore: pre, version: c.version });
  } catch (e) { rm(tmp); return fail(`Falha inesperada na restauração (${msg(e)}); verifique o banco e as cópias.`, 'inesperado'); }
}

// ---------- cópia criptografada (AES-256-GCM + scrypt) ----------
// Arquivo .ccbk = cabeçalho (36 bytes, autenticado como AAD) + texto cifrado + etiqueta GCM (16 bytes):
//   0..3 "CCBK" · 4 versão (1) · 5 log2(N) do scrypt · 6 r · 7 p · 8..23 sal (16) · 24..35 iv (12) · 36..-17 cifra · últimos 16 bytes: tag.
// A senha nunca é gravada. A chave de 32 bytes vem de scrypt(senha NFC, sal, N, r, p).
const MAGIC = Buffer.from('CCBK'), HEAD_LEN = 36, TAG_LEN = 16, SCRYPT = { log2N: 15, r: 8, p: 1 };
const scryptP = promisify(crypto.scrypt);
const deriveKey = (pw, salt, { log2N, r, p }) => scryptP(Buffer.from(String(pw).normalize('NFC'), 'utf8'), salt, 32, { N: 2 ** log2N, r, p, maxmem: 256 * 1024 * 1024 });
const pwError = (pw) => (typeof pw !== 'string' || pw.length < MIN_BACKUP_PW ? `A senha do backup precisa ter ${MIN_BACKUP_PW}+ caracteres.` : pw.length > MAX_BACKUP_PW ? 'Senha longa demais.' : null);

async function encryptBuffer(plain, pw) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const head = Buffer.concat([MAGIC, Buffer.from([1, SCRYPT.log2N, SCRYPT.r, SCRYPT.p]), salt, iv]);
  const key = await deriveKey(pw, salt, SCRYPT);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv); c.setAAD(head);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([head, ct, c.getAuthTag()]);
}
async function decryptBuffer(buf, pw) {
  if (buf.length < HEAD_LEN + TAG_LEN + 1 || !buf.subarray(0, 4).equals(MAGIC)) throw Object.assign(new Error('O arquivo não é uma cópia criptografada deste aplicativo.'), { code: 'formato' });
  const [ver, log2N, r, p] = buf.subarray(4, 8);
  if (ver !== 1 || log2N < 14 || log2N > 17 || r !== 8 || p !== 1) throw Object.assign(new Error('Versão ou parâmetros da cópia criptografada não suportados.'), { code: 'formato' });
  const head = buf.subarray(0, HEAD_LEN); const key = await deriveKey(pw, head.subarray(8, 24), { log2N, r, p });
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, head.subarray(24, 36)); d.setAAD(head); d.setAuthTag(buf.subarray(buf.length - TAG_LEN));
    return Buffer.concat([d.update(buf.subarray(HEAD_LEN, buf.length - TAG_LEN)), d.final()]);
  } catch { throw Object.assign(new Error('Senha incorreta ou arquivo corrompido.'), { code: 'senha' }); }
}

// Caminho local escolhido pelo usuário: absoluto, sem UNC (\\servidor), sem URL, sem NUL. Devolve { path } ou { error }.
function localPath(p, label) {
  const s = typeof p === 'string' ? p.trim() : '';
  if (!s || s.length > 400 || s.includes('\0')) return { error: `Informe ${label}.` };
  if (/^(\\\\|\/\/)/.test(s) || /^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return { error: 'Só são aceitos caminhos locais (nada de rede ou endereço da internet).' };
  if (!path.isAbsolute(s)) return { error: 'Informe o caminho completo (ex.: D:\\Backups).' };
  return { path: path.resolve(s) };
}
const inside = (child, parent) => { const r = path.relative(path.resolve(parent), path.resolve(child)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

// Exporta uma cópia consistente (VACUUM INTO verificado) já criptografada. dest = pasta existente (nome gerado) ou arquivo .ccbk novo. Nunca sobrescreve.
async function exportEncrypted(db, { dir, password, dest, publicDir, st = stamp() }) {
  const pe = pwError(password); if (pe) return { error: pe, status: 400 };
  const lp = localPath(dest, 'a pasta ou o arquivo de destino'); if (lp.error) return { error: lp.error, status: 400 };
  let target = lp.path; let isDir = false; try { isDir = fs.statSync(target).isDirectory(); } catch { /* não existe */ }
  if (isDir) target = path.join(target, `contas-${st}${EXT_ENC}`);
  else if (path.extname(target).toLowerCase() !== EXT_ENC || !fs.existsSync(path.dirname(target)) || !fs.statSync(path.dirname(target)).isDirectory()) return { error: `Informe uma pasta existente ou um arquivo novo terminado em ${EXT_ENC}, numa pasta que já exista.`, status: 400 };
  if (publicDir && inside(target, publicDir)) return { error: 'Destino não permitido (pasta servida pelo aplicativo).', status: 400 };
  mkdirPrivate(dir); const tmp = path.join(dir, `.export-${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    db.exec(`VACUUM INTO '${q(tmp)}'`);
    const c = checkFile(tmp); if (!c.ok) throw new Error(c.error);
    const enc = await encryptBuffer(fs.readFileSync(tmp), password);
    fs.writeFileSync(target, enc, { flag: 'wx', mode: 0o600 }); // 'wx': nunca sobrescreve
    patchStatus(dir, { lastExport: { at: iso(), name: path.basename(target), bytes: enc.length } });
    return { ok: true, file: target, name: path.basename(target), bytes: enc.length };
  } catch (e) {
    if (e && e.code === 'EEXIST') return { error: 'Já existe um arquivo com esse nome no destino.', status: 409 };
    patchStatus(dir, { lastError: { at: iso(), kind: 'exportacao', message: msg(e) } });
    return { error: `Exportação falhou: ${msg(e)}`, status: 500 };
  } finally { rm(tmp); }
}

// Importa uma cópia .ccbk: decifra, valida e grava como contas-importado-*.sqlite na pasta de backups (aí entra no fluxo normal de restauração).
async function importEncrypted({ dir, file, password, st = stamp() }) {
  if (typeof password !== 'string' || !password || password.length > MAX_BACKUP_PW) return { error: 'Informe a senha da cópia.', status: 400 };
  const lp = localPath(file, 'o caminho do arquivo criptografado'); if (lp.error) return { error: lp.error, status: 400 };
  let s; try { s = fs.statSync(lp.path); } catch { return { error: 'Arquivo não encontrado.', status: 404 }; }
  if (!s.isFile() || path.extname(lp.path).toLowerCase() !== EXT_ENC || s.size > 1024 ** 3) return { error: `Informe um arquivo ${EXT_ENC} (até 1 GB).`, status: 400 };
  mkdirPrivate(dir); const name = uniqueName(dir, 'importado', st); const out = path.join(dir, name); const tmp = path.join(dir, `.${name}.tmp`);
  try {
    let plain; try { plain = await decryptBuffer(fs.readFileSync(lp.path), password); } catch (e) { return { error: e.message, code: e.code, status: e.code === 'senha' ? 401 : 400 }; }
    fs.writeFileSync(tmp, plain, { mode: 0o600 });
    const c = checkFile(tmp); if (!c.ok) return { error: `A cópia decifrada não é utilizável: ${c.error}`, code: c.code, status: 422 };
    fs.renameSync(tmp, out); patchStatus(dir, { lastImport: { at: iso(), name } });
    return { ok: true, name, version: c.version };
  } catch (e) { return { error: `Importação falhou: ${msg(e)}`, status: 500 }; } finally { rm(tmp); }
}

module.exports = { isInUse, CONFIRM_WORD, MIN_BACKUP_PW, EXT_ENC, SQLITE_MAGIC, kindOf, stamp, checkFile, readStatus, patchStatus, recordAuto, listBackups, makeCopy, requestRestore, cancelRestore, applyPendingRestore, readMarker,
  encryptBuffer, decryptBuffer, exportEncrypted, importEncrypted, localPath, markerOf };
