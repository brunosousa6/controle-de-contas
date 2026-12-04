'use strict';
// Senhas, sessões, usuário inicial e limite de tentativas. Recebe `db` por parâmetro.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MIN_PW = 8;
const tokHash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');

function readEnvFile(dirs) {
  const out = {};
  for (const p of dirs.map((d) => path.join(d, '.env'))) {
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([\w.]+)\s*=\s*(.*?)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

// Sessão: expira por tempo absoluto (maxMs, padrão 30 dias) e por inatividade (idleMs, padrão 7 dias; last_seen só é regravado se passou 1 min). now é injetável nos testes.
const DAY = 864e5, TOUCH_MS = 60000;
function createAuth(db, { idleMs = 7 * DAY, maxMs = 30 * DAY, now = Date.now } = {}) {
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const q1 = (sql, ...a) => db.prepare(sql).get(...a);
  function setUser(id, username, pw) {
    const salt = crypto.randomBytes(16).toString('hex');
    if (id) run('UPDATE users SET username=?, salt=?, hash=? WHERE id=?', username, salt, hashPw(pw, salt), id);
    else run('INSERT INTO users(username,salt,hash) VALUES(?,?,?)', username, salt, hashPw(pw, salt));
  }
  function checkPw(user, pw) {
    const a = Buffer.from(hashPw(String(pw), user.salt), 'hex'), b = Buffer.from(user.hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  // Cria o 1º usuário só se a tabela estiver vazia. Sem credencial: falha com mensagem (não existe senha padrão).
  // TEST_USER/TEST_PASS só valem quando DB_PATH foi informado (banco de teste); só então o .env deixa de ser lido.
  function bootstrap({ env, testAllowed, envDirs }) {
    if (q1('SELECT id FROM users LIMIT 1')) return null;
    let u, p, from;
    if (env.TEST_USER && testAllowed) { u = env.TEST_USER; p = env.TEST_PASS; from = 'TEST_USER'; }
    else {
      if (env.TEST_USER) console.warn('TEST_USER ignorado: só vale junto com DB_PATH.');
      const e = readEnvFile(envDirs); u = e.user_admin; p = e.pass_user_admin; from = '.env';
    }
    if (!u || !p) throw new Error('Nenhum usuário cadastrado e nenhuma credencial inicial. Defina user_admin e pass_user_admin no arquivo .env (senha de 8+ caracteres) e reinicie.');
    if (String(u).trim().length < 3 || String(p).length < MIN_PW) throw new Error(`Credencial inicial inválida: usuário com 3+ e senha com ${MIN_PW}+ caracteres.`);
    setUser(null, String(u).trim(), String(p));
    return { username: String(u).trim(), from };
  }
  function newSession(uid) {
    const t = crypto.randomBytes(32).toString('hex');
    run('DELETE FROM sessions WHERE expires<?', now());
    run('INSERT INTO sessions(token,user_id,expires,last_seen) VALUES(?,?,?,?)', tokHash(t), uid, now() + maxMs, now());
    return t;
  }
  // Devolve { id, username, tok } (tok = hash da sessão atual) ou null
  function sessionUser(req) {
    const m = (req.headers.cookie || '').match(/(?:^|;\s*)sid=([a-f0-9]{64})/);
    if (!m) return null;
    const tok = tokHash(m[1]);
    const s = q1('SELECT * FROM sessions WHERE token=?', tok);
    if (!s) return null;
    const t = now(), seen = s.last_seen === null || s.last_seen === undefined ? t : s.last_seen;
    if (s.expires < t || t - seen > idleMs) { run('DELETE FROM sessions WHERE token=?', tok); return null; } // expirada (tempo absoluto ou ociosa): some do banco
    if (t - seen >= TOUCH_MS || s.last_seen === null || s.last_seen === undefined) run('UPDATE sessions SET last_seen=? WHERE token=?', t, tok);
    const u = q1('SELECT id,username FROM users WHERE id=?', s.user_id);
    return u ? { ...u, tok } : null;
  }
  const endSession = (tok) => run('DELETE FROM sessions WHERE token=?', tok);
  const endOtherSessions = (uid, tok) => run('DELETE FROM sessions WHERE user_id=? AND token<>?', uid, tok);
  const fails = new Map();
  const locked = (ip) => { const f = fails.get(ip); return !!f && f.n >= 5 && Date.now() < f.until; };
  const fail = (ip) => { const f = fails.get(ip) || { n: 0 }; f.n++; f.until = Date.now() + 60000 * Math.min(f.n - 4, 15); fails.set(ip, f); };
  return { setUser, checkPw, bootstrap, newSession, sessionUser, endSession, endOtherSessions, locked, fail, clearFail: (ip) => fails.delete(ip), MIN_PW, maxAgeSec: Math.floor(maxMs / 1000) };
}

module.exports = { createAuth, MIN_PW };
