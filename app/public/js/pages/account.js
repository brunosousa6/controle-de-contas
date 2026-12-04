// Conta: usuário/senha e, abaixo, "Backup e privacidade" (3.5): estado do backup, backup manual, restauração assistida e cópia criptografada.
import { S, $, esc, api } from '../util.js';
import { toast, fail, formModal } from '../ui.js';

export async function render() {
  const me = await api('/api/me'); const v = $('#view');
  v.innerHTML = `<div class="card" style="max-width:520px"><h3>Meu acesso</h3><p class="sub">Troque o usuário e/ou a senha. A senha atual é exigida. Trocar a senha encerra as outras sessões abertas.</p>
  <form id="fUser" class="stack" style="gap:12px"><label>Usuário<input name="username" value="${esc(me.username)}" required minlength="3" autocomplete="username"></label>
  <label>Nova senha (deixe em branco para manter)<input name="new_password" type="password" minlength="8" autocomplete="new-password"><span class="help">Mínimo de 8 caracteres.</span></label>
  <label>Senha atual<input name="current_password" type="password" required autocomplete="current-password"></label><div class="err" id="uErr" role="alert"></div><button class="btn primary" type="submit">Salvar alterações</button></form></div>`;
  $('#fUser').addEventListener('submit', async (e) => { e.preventDefault(); $('#uErr').textContent = '';
    const f = Object.fromEntries(new FormData(e.target)); if (!f.new_password) delete f.new_password;
    try { const r = await api('/api/user', { method: 'POST', body: f }); $('#whoami').textContent = r.username; e.target.new_password.value = ''; e.target.current_password.value = ''; toast('Acesso atualizado'); }
    catch (er) { $('#uErr').textContent = er.message; } });
  v.insertAdjacentHTML('beforeend', '<section class="card" id="bk" style="max-width:760px;margin-top:18px" aria-labelledby="h-bk"></section>');
  await loadBackup();
}

const KIND = { auto: 'Automática', manual: 'Manual', 'pre-restore': 'Segurança (antes de restaurar)', importado: 'Importada (criptografada)' };
const when = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

async function loadBackup() {
  const box = $('#bk'); if (!box) return;
  let b; try { b = await api('/api/backup/status'); } catch (e) { box.innerHTML = `<h3 id="h-bk">Backup e privacidade</h3><div class="err" role="alert">${esc(e.message)}</div>`; return; }
  const ok = b.lastOk, er = b.lastError, lr = b.lastRestore;
  box.innerHTML = `<h3 id="h-bk">Backup e privacidade</h3>
  <p class="sub">Seus dados ficam só neste computador (o servidor atende apenas 127.0.0.1) e nada é enviado para a internet. Cada cópia é um arquivo do banco; proteja a pasta de cópias como protege o banco. Detalhes e recomendação de criptografia do disco (BitLocker): <b>docs/PRIVACIDADE_E_RECUPERACAO.md</b>.</p>
  ${b.pending ? `<div class="state" role="status"><p><b>Restauração agendada:</b> ${esc(b.pending.file)} será aplicada quando você fechar e abrir o aplicativo de novo (antes, o banco atual é copiado para segurança). <button class="btn sm" data-bk="cancel">Cancelar agendamento</button></p></div>` : ''}
  <dl class="kv" style="display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;font-size:14px">
    <dt>Última cópia válida</dt><dd>${ok ? `${esc(when(ok.at))} · ${esc(KIND[ok.kind] || ok.kind)} · ${esc(ok.file)}` : 'Nenhuma cópia verificada ainda'}</dd>
    <dt>Resultado</dt><dd>${er ? `<span class="pill bad">Falhou</span> ${esc(when(er.at))}: ${esc(er.message)}` : ok ? '<span class="pill good">Cópia íntegra (integrity_check ok)</span>' : '—'}</dd>
    <dt>Pasta das cópias</dt><dd>${b.dir ? esc(b.dir) : 'indisponível'}</dd>
    <dt>Retenção</dt><dd>Backup automático diário ${b.autoEnabled ? '<span class="pill good">ligado</span>' : '<span class="pill proj">desligado</span>'}: as ${b.keep} mais recentes. Cópias manuais, de segurança e importadas não são apagadas sozinhas.</dd>
    <dt>Última restauração</dt><dd>${lr ? (lr.ok ? `${esc(when(lr.at))}: aplicada a partir de ${esc(lr.from)}${lr.migratedFrom !== null && lr.migratedFrom !== undefined ? ` (banco migrado do esquema ${esc(lr.migratedFrom)} para ${esc(lr.schema)})` : ''}. Cópia de segurança: ${esc(lr.preRestore || 'nenhuma')}.` : `<span class="pill bad">Não aplicada</span> ${esc(when(lr.at))}: ${esc(lr.error)}`) : '—'}</dd>
  </dl>
  <div class="row-between" style="margin:14px 0 6px"><b>Cópias disponíveis (${b.items.length})</b><button class="btn primary sm" data-bk="run" ${b.available ? '' : 'disabled'}>Fazer backup agora</button></div>
  ${b.items.length ? `<div style="overflow:auto;max-height:260px"><table class="tbl" style="width:100%;font-size:13px"><thead><tr><th align="left">Arquivo</th><th align="left">Tipo</th><th align="left">Data</th><th align="right">Tamanho</th><th></th></tr></thead><tbody>${b.items.map((i) => `<tr><td>${esc(i.name)}</td><td>${esc(KIND[i.kind] || i.kind)}</td><td>${esc(when(i.mtime))}</td><td align="right">${esc(size(i.size))}</td><td align="right"><button class="btn sm" data-bk="restore" data-file="${esc(i.name)}">Restaurar…</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="help">Nenhuma cópia ainda.</p>'}
  <p class="help">Restaurar troca o banco inteiro (inclusive o usuário e a senha) pelo da cópia. Para desfazer, restaure a cópia "Segurança" criada antes da troca.</p>
  <details style="margin-top:14px"><summary><b>Cópia criptografada (para outro disco ou dispositivo)</b></summary>
    <p class="sub" style="margin-top:8px">Gera um arquivo .ccbk protegido por senha (AES-256-GCM). A senha não é gravada em lugar nenhum: sem ela a cópia não abre. Informe uma pasta local que já exista (ex.: D:\\Backups) ou um arquivo novo terminado em .ccbk. Nada é enviado para a nuvem.</p>
    <form id="fExp" class="stack" style="gap:10px"><label>Destino (caminho local)<input name="dest" required placeholder="D:\\Backups" autocomplete="off"></label>
    <label>Senha da cópia (${b.minPassword}+ caracteres)<input name="password" type="password" minlength="${b.minPassword}" required autocomplete="new-password"></label>
    <label>Repita a senha<input name="again" type="password" required autocomplete="new-password"></label><div class="err" id="eErr" role="alert"></div><button class="btn" type="submit" ${b.available ? '' : 'disabled'}>Exportar cópia criptografada</button></form>
    <p class="sub" style="margin:16px 0 8px">Importar uma cópia .ccbk: ela é decifrada para a lista acima e só é aplicada se você escolher "Restaurar…".</p>
    <form id="fImp" class="stack" style="gap:10px"><label>Arquivo .ccbk (caminho local)<input name="file" required autocomplete="off"></label>
    <label>Senha da cópia<input name="password" type="password" required autocomplete="off"></label><div class="err" id="iErr" role="alert"></div><button class="btn" type="submit" ${b.available ? '' : 'disabled'}>Importar cópia criptografada</button></form>
  </details>`;
  box.onclick = async (e) => {
    const btn = e.target.closest('[data-bk]'); if (!btn) return; const act = btn.dataset.bk;
    try {
      if (act === 'run') { btn.disabled = true; const r = await api('/api/backup/run', { method: 'POST', body: {} }); toast(`Backup criado: ${r.name}`); await loadBackup(); }
      else if (act === 'cancel') { await api('/api/backup/restore/cancel', { method: 'POST', body: {} }); toast('Restauração cancelada'); await loadBackup(); }
      else if (act === 'restore') {
        const file = btn.dataset.file;
        const done = await formModal({ title: 'Restaurar cópia', danger: true, submitLabel: 'Agendar restauração',
          intro: `O banco atual será substituído pela cópia <b>${esc(file)}</b> na próxima vez que o aplicativo for aberto. Antes da troca é feita uma cópia de segurança do banco atual e a cópia é validada (integridade, versão e tabelas).`,
          body: `<label>Digite <b>${esc(b.confirmWord)}</b> para confirmar<input name="confirm" autocomplete="off" required></label>`,
          onSubmit: async (fd) => { await api('/api/backup/restore', { method: 'POST', body: { file, confirm: String(fd.get('confirm') || '').trim() } }); } });
        if (done) { toast('Restauração agendada: feche e abra o aplicativo para aplicar'); await loadBackup(); }
      }
    } catch (er) { fail(er); await loadBackup().catch(() => {}); }
  };
  const form = (id, errId, url, pick, okMsg) => { const f = $(id, box); if (!f) return; f.addEventListener('submit', async (e) => { e.preventDefault(); $(errId, box).textContent = '';
    try { const body = pick(Object.fromEntries(new FormData(f))); const r = await api(url, { method: 'POST', body }); toast(okMsg(r)); await loadBackup(); }
    catch (er) { $(errId, box).textContent = er.message; } }); };
  form('#fExp', '#eErr', '/api/backup/export', (f) => { if (f.password !== f.again) throw new Error('As senhas não conferem.'); return { dest: f.dest, password: f.password }; }, (r) => `Cópia criptografada gravada: ${r.name}`);
  form('#fImp', '#iErr', '/api/backup/import', (f) => ({ file: f.file, password: f.password }), (r) => `Cópia importada: ${r.name}`);
}
