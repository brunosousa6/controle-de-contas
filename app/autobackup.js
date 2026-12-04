'use strict';
// Backup automático diário do banco local (Task 9 A4): uma cópia consistente por dia (VACUUM INTO), 14 cópias no máximo.
// Só mexe em arquivos com o NOME DESTA ROTINA (contas-auto-AAAA-MM-DD.sqlite) dentro da pasta de backups automáticos:
// backups manuais (ou qualquer outro arquivo) nunca são apagados. Falha só avisa; nunca derruba o servidor nem a importação.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const KEEP = 14;
const NAME_RE = /^contas-auto-(\d{4}-\d{2}-\d{2})\.sqlite$/;
const nameOf = (day) => `contas-auto-${day}.sqlite`;

// integrity_check da cópia recém-criada (null = ok). Abre só leitura e fecha sempre: no Windows um handle aberto impede renomear/apagar o arquivo.
function integrity(file) {
  let d; try { d = new DatabaseSync(file, { readOnly: true }); const r = d.prepare('PRAGMA integrity_check').all(); return r.length === 1 && Object.values(r[0])[0] === 'ok' ? null : 'a verificação de integridade da cópia falhou'; }
  catch (e) { return `cópia ilegível (${String((e && e.message) || e).slice(0, 80)})`; } finally { try { if (d) d.close(); } catch { /* já fechado */ } }
}

// Liga/desliga: em uso normal liga (AUTO_BACKUP=0 desliga). Com DB_PATH de teste (testMode) fica DESLIGADO, a menos que AUTO_BACKUP=1 (e então AUTO_BACKUP_DIR deve apontar para pasta temporária).
function enabled(env, testMode) {
  const v = String((env && env.AUTO_BACKUP) ?? '').trim();
  if (testMode) return v === '1';
  return v !== '0';
}

// Pura quanto ao relógio: recebe o dia (AAAA-MM-DD). Devolve { ok, created, file, removed[], skipped?, error? }.
function runBackup(db, { dir, today, keep = KEEP }) {
  try {
    if (!dir || !/^\d{4}-\d{2}-\d{2}$/.test(String(today))) return { ok: false, created: false, error: 'parâmetros inválidos' };
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, nameOf(today)); let created = false;
    if (!fs.existsSync(file)) {
      const tmp = path.join(dir, `.${nameOf(today)}.tmp`);
      try { fs.rmSync(tmp, { force: true }); } catch { /* sem sobra anterior */ }
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const bad = integrity(tmp); if (bad) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignora */ } throw new Error(bad); } // cópia inválida nunca ganha o nome final
      fs.renameSync(tmp, file); created = true; // cópia completa só aparece com o nome final depois de pronta
    }
    // Rotação: só os nomes desta rotina; fica(m) a(s) `keep` mais recente(s).
    const mine = fs.readdirSync(dir).filter((f) => NAME_RE.test(f)).sort(); const removed = [];
    for (const f of mine.slice(0, Math.max(0, mine.length - keep))) { try { fs.unlinkSync(path.join(dir, f)); removed.push(f); } catch { /* fica para a próxima */ } }
    return { ok: true, created, file, removed };
  } catch (e) { return { ok: false, created: false, error: String((e && e.message) || e).slice(0, 200) }; }
}

// Roda agora e depois de hora em hora (o dia pode virar com o servidor aberto). Devolve { stop, status() }.
// onResult(r): recebe o resultado de cada rodada (usado para guardar a última cópia válida e a última falha em disco).
function schedule(db, { dir, todayISO, env, testMode, keep = KEEP, intervalMs = 60 * 60 * 1000, log = console, onResult = null }) {
  const st = { enabled: enabled(env, testMode), dir, last: null, failed: null };
  if (!st.enabled) return { stop() {}, status: () => st, tick() {} };
  const tick = () => {
    const r = runBackup(db, { dir, today: todayISO(), keep });
    if (r.ok) { st.failed = null; st.last = { at: todayISO(), file: path.basename(r.file), created: r.created }; if (r.created) log.log(`Backup automático: ${r.file}${r.removed.length ? ` (removidas ${r.removed.length} antigas)` : ''}`); }
    else { st.failed = r.error; log.warn(`Backup automático falhou (o app segue funcionando): ${r.error}`); }
    if (onResult) { try { onResult(r); } catch { /* informativo */ } }
    return r;
  };
  tick(); const timer = setInterval(tick, intervalMs); timer.unref();
  return { stop() { clearInterval(timer); }, status: () => st, tick };
}

module.exports = { integrity, KEEP, NAME_RE, nameOf, enabled, runBackup, schedule };
