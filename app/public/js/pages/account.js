// Conta: usuário/senha e tema.
import { S, $, esc, api } from '../util.js';
import { toast } from '../ui.js';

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
}
