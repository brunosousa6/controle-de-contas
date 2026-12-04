// Receitas: recorrentes (com regra de fim de semana) e únicas (13º, férias etc., com destino opcional à conta conjunta) + transferência fixa da conjunta.
import { S, $, $$, esc, money, mlabel, fdate, api, today } from '../util.js';
import { icon, toast, fail, confirmModal } from '../ui.js';
import { effectiveText, labelDate, validateJoint, parseBRL, fmtBRL } from '../dates.js';

const refresh = (keep) => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: !!keep } }));
const TYPES = ['Salário', '13º', 'Férias', 'Reembolso', 'Outros'];

function whenCell(i, month) {
  if (!i.recurring) return `${esc(fdate(i.date))}${i.to_joint > 0 ? `<div class="muted" style="font-size:12.5px">${money(i.to_joint)} vão para a conta conjunta · ficam ${money(i.amount - i.to_joint)}</div>` : ''}`;
  const rule = i.weekend_rule === 'prev_business' ? '<span class="pill" title="Se cair em sábado ou domingo, é antecipada para a sexta (feriados não são considerados)">antecipa p/ sexta</span>' : '';
  const eff = i.moved ? `<b>${esc(labelDate(i.date_effective))}</b> <span class="muted">(dia ${i.day} cai em ${esc(labelDate(i.nominal_date))})</span>` : `<b>${esc(labelDate(i.date_effective))}</b>`;
  return `${mlabel(i.start_month)} → ${i.end_month ? mlabel(i.end_month) : 'sem fim'} · dia ${i.day} ${rule}<div class="muted" style="font-size:12.5px">em ${esc(mlabel(month))}: ${eff}</div>`;
}

export async function render() {
  const d = S.data; const v = $('#view'); const s = d.settings;
  const list = await api('/api/incomes?month=' + encodeURIComponent(S.month || d.nowMonth));
  const month = S.month || d.nowMonth;
  v.innerHTML = `<div class="stack">
  <div class="notice">${icon('info')}<div><b>Base dos percentuais:</b> só as receitas <b>recorrentes</b> entram na porcentagem da renda e no teto de cartões. 13º, férias, reembolsos e outras receitas únicas somam na sobra do mês, mas não inflam esses números.</div></div>
  <section class="card"><h3>Nova receita</h3><p class="sub">Recorrente repete todo mês. Única vale para uma data (13º, férias, reembolso). Sem receita no mês o app não calcula sobra.</p>
  <form id="fInc" class="form" novalidate>
    <label>Frequência<select name="recurring"><option value="1">Recorrente (todo mês)</option><option value="0">Única</option></select></label>
    <label>Tipo<select name="category">${TYPES.map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>
    <label>Descrição<input name="descr" required maxlength="80" list="incTypes" placeholder="Salário"><datalist id="incTypes">${TYPES.map((t) => `<option value="${esc(t)}">`).join('')}</datalist></label>
    <label>Valor (R$)<input name="amount" required inputmode="decimal" placeholder="8.500,00"></label>
    <label class="r1">Dia do mês<input name="day" type="number" min="1" max="31" value="5"></label>
    <label class="r1">Se cair no fim de semana<select name="weekend_rule"><option value="none">Manter a data</option><option value="prev_business">Antecipar para a sexta</option></select></label>
    <label class="r1">A partir de<input name="start_month" type="month" value="${esc(d.nowMonth)}"></label>
    <label class="r1">Até (opcional)<input name="end_month" type="month"></label>
    <label class="r0 hidden">Data<input name="date" type="date" value="${today()}"></label>
    <label class="r0 hidden">Destinar à conta conjunta (R$)<span class="inline"><input name="to_joint" inputmode="decimal" value="0" aria-describedby="jointHelp" style="min-width:0"><button class="btn sm" type="button" id="fullJoint">valor inteiro</button></span><span class="help" id="jointHelp">De 0 até o valor da receita. Soma na receita e sai da conta conjunta no mesmo mês, além da transferência fixa.</span></label>
    <p class="help r1" id="effPrev" role="status" style="grid-column:1/-1"></p>
    <p class="help r0 hidden" id="jointPrev" role="status" style="grid-column:1/-1"></p>
    <div class="err" id="incErr" role="alert" style="grid-column:1/-1"></div>
    <button class="btn primary" type="submit">${icon('plus', 'sm')} Adicionar</button></form></section>
  <section class="card"><h3>Receitas cadastradas</h3><p class="sub">Datas efetivas mostradas para ${esc(mlabel(month))}.</p><div class="tablewrap"><table class="stack-m"><thead><tr><th>Descrição</th><th>Tipo</th><th>Quando</th><th class="r">Valor</th><th></th></tr></thead><tbody>${list.length ? list.map((i) => `<tr style="${i.active ? '' : 'opacity:.55'}"><td class="first">${esc(i.descr)}</td><td data-l="Tipo">${esc(i.category)} · ${i.recurring ? 'recorrente' : 'única'}${i.active ? '' : ' · pausada'}</td><td class="block" data-l="Quando">${whenCell(i, month)}</td><td class="r num pos" data-l="Valor">${money(i.amount)}</td><td class="r" style="white-space:nowrap"><button class="btn sm" type="button" data-t="${i.id}" data-a="${i.active ? 0 : 1}">${i.active ? 'Pausar' : 'Ativar'}</button> <button class="btn sm danger" type="button" data-d="${i.id}" aria-label="Excluir ${esc(i.descr)}">${icon('trash', 'sm')}</button></td></tr>`).join('') : '<tr><td colspan="5" class="muted">Nenhuma receita ainda. Cadastre seu salário acima.</td></tr>'}</tbody></table></div></section>
  <section class="card"><h3>Transferência fixa para a conta conjunta</h3><p class="sub">Sai todo mês do seu bolso para as contas da família, investimento e outros. Receitas únicas destinadas à conjunta são saídas extras, somadas a esta.</p>
  <form id="fSet" class="form"><label>Valor mensal (R$)<input name="conj_total" value="${esc(String(s.conj_total).replace('.', ','))}" inputmode="decimal"></label><label>Desse valor, investimento (R$)<input name="conj_invest" value="${esc(String(s.conj_invest).replace('.', ','))}" inputmode="decimal"></label><label>Vale a partir de<input name="conj_inicio" type="month" value="${esc(s.conj_inicio)}"></label><label>Quando sai para a conjunta<select name="conj_rule" id="conjRule"><option value="fixed_day" ${s.conj_rule === 'salary_day' ? '' : 'selected'}>Em um dia fixo do mês</option><option value="salary_day" ${s.conj_rule === 'salary_day' ? 'selected' : ''}>No dia em que o salário cai</option></select><span class="help">Usado no saldo em conta diário.</span></label><label id="conjDiaL">Dia do mês (1 a 31)<input name="conj_dia" type="number" min="1" max="31" value="${s.conj_dia == null ? '' : esc(String(s.conj_dia))}" placeholder="vazio = dia 5 (suposto)"><span class="help">Se ficar vazio, o app supõe dia 5 e avisa isso no saldo.</span></label><div class="err" id="setErr" role="alert" style="grid-column:1/-1"></div><button class="btn primary" type="submit">Salvar</button></form></section></div>`;

  const f = $('#fInc');
  const prev = () => {
    const rec = f.recurring.value === '1';
    $$('.r1', v).forEach((e) => e.classList.toggle('hidden', !rec)); $$('.r0', v).forEach((e) => e.classList.toggle('hidden', rec));
    if (rec) { const mo = f.start_month.value || d.nowMonth; $('#effPrev').textContent = `Em ${mlabel(mo)} o dia ${f.day.value || 5} ${effectiveText(mo, Number(f.day.value) || 5, f.weekend_rule.value)}.`; }
    else { const r = validateJoint(f.amount.value, f.to_joint.value); $('#jointPrev').textContent = r.ok && r.rest !== null ? `Ficam ${money(r.rest)} na sua conta e ${money(r.joint)} vão para a conta conjunta neste mês (a sobra do mês não muda pela parte enviada).` : ''; }
  };
  ['recurring', 'day', 'weekend_rule', 'start_month', 'amount', 'to_joint'].forEach((n) => { f[n].addEventListener('input', prev); f[n].addEventListener('change', prev); });
  f.category.addEventListener('change', () => { if (!f.descr.value || TYPES.includes(f.descr.value)) f.descr.value = f.category.value; if (f.category.value !== 'Salário' && f.recurring.value === '1' && f.category.value !== 'Outros') { /* sugestão apenas */ } });
  $('#fullJoint').addEventListener('click', () => { const a = parseBRL(f.amount.value); if (Number.isNaN(a) || a <= 0) { $('#incErr').textContent = 'Informe primeiro o valor da receita.'; return; } $('#incErr').textContent = ''; f.to_joint.value = fmtBRL(a); prev(); });
  prev();
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); $('#incErr').textContent = ''; const x = Object.fromEntries(new FormData(f)); const rec = x.recurring === '1'; x.recurring = rec;
    if (!x.descr || Number.isNaN(parseBRL(x.amount)) || parseBRL(x.amount) <= 0) { $('#incErr').textContent = 'Informe a descrição e um valor maior que zero.'; return; }
    if (rec) { delete x.date; delete x.to_joint; if (x.weekend_rule !== 'prev_business') x.weekend_rule = 'none'; if (!x.end_month) delete x.end_month; }
    else { const r = validateJoint(x.amount, x.to_joint); if (!r.ok) { $('#incErr').textContent = r.error; return; } x.to_joint = String(r.joint); delete x.day; delete x.start_month; delete x.end_month; delete x.weekend_rule; }
    try { await api('/api/incomes', { method: 'POST', body: x }); toast('Receita adicionada'); refresh(); } catch (er) { $('#incErr').textContent = er.message; }
  });
  const ruleSync = () => { const l = $('#conjDiaL'); if (l) l.classList.toggle('hidden', $('#conjRule').value === 'salary_day'); }; if ($('#conjRule')) { $('#conjRule').addEventListener('change', ruleSync); ruleSync(); }
  $('#fSet').addEventListener('submit', async (e) => { e.preventDefault(); $('#setErr').textContent = ''; try { await api('/api/settings', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) }); toast('Salvo'); refresh(true); } catch (er) { $('#setErr').textContent = er.message; } });
  $$('[data-t]', v).forEach((b) => b.addEventListener('click', async () => { try { await api('/api/incomes/' + b.dataset.t, { method: 'PATCH', body: { active: b.dataset.a === '1' } }); refresh(true); } catch (e) { fail(e); } }));
  $$('[data-d]', v).forEach((b) => b.addEventListener('click', async () => { if (!(await confirmModal({ title: 'Excluir esta receita?', message: 'Ela deixa de entrar no cálculo de todos os meses, e a parte destinada à conta conjunta (se houver) também some.', confirmLabel: 'Excluir', danger: true }))) return; try { await api('/api/incomes/' + b.dataset.d, { method: 'DELETE' }); toast('Receita excluída'); refresh(true); } catch (e) { fail(e); } }));
}
