// Central de conciliação: linhas do extrato de conta x compromissos. Só o que é forte e único baixa sozinho; o resto espera aqui (Confirmar, Vincular, Ignorar, Desfazer).
import { S, $, esc, api, money, fshort, fdate } from '../util.js';
import { icon, formModal, toast, fail, emptyState } from '../ui.js';
import { enter } from '../motion.js';

const refresh = () => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: true } }));
const SECTIONS = [
  ['sugerido', 'Sugeridos', 'Plausíveis, mas sem evidência suficiente para baixar sozinho. Confira e confirme.', true],
  ['ambiguo', 'Ambíguos', 'Mais de um compromisso combina com a linha. Escolha qual.', true],
  ['nao_conciliado', 'Não conciliados', 'Saídas e entradas sem compromisso compatível (juros, tarifas e aplicações não entram aqui).', false],
  ['confirmado', 'Confirmados', 'Baixas aplicadas (automáticas ou por você). Desfazer reabre o compromisso e a linha não volta sozinha.', false],
  ['desfeito', 'Desfeitos', 'Baixas que você desfez: o extrato não as reaplica.', false],
  ['ignorado', 'Ignorados', 'Linhas que você descartou.', false],
];
const KIND = { parcial: 'pagamento parcial', estorno: 'possível estorno', entrada: 'entrada' };
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

function cmtText(c) { return `${esc(c.label)}${c.date ? ` · ${esc(fshort(c.date))}` : ''}${c.amount !== null && c.amount !== undefined ? ` · ${esc(money(Math.abs(c.amount)))}` : ''}`; }
function rowHTML(it) {
  const inflow = it.kind === 'entrada' || it.kind === 'estorno';
  const bits = [];
  if (it.commitments.length) bits.push(`<span>${icon('check', 'sm')} ${it.commitments.map(cmtText).join(' + ')}</span>`);
  if (it.candidates.length) bits.push(`<span>candidatos: ${it.candidates.map(cmtText).join(' | ')}</span>`);
  if (it.diff) bits.push(`<span>diferença ${esc(money(Math.abs(it.diff)))} ${it.diff < 0 ? 'a menos' : 'a mais'}</span>`);
  if (it.reason) bits.push(`<span>${esc(it.reason)}</span>`);
  const b = (act, label, cls = '', ic = '') => `<button class="btn sm ${cls}" type="button" data-rc="${act}" data-rid="${it.id}">${ic ? icon(ic, 'sm') + ' ' : ''}${label}</button>`;
  const acts = it.state === 'sugerido' ? (it.commitments.length ? b('confirm', it.kind === 'parcial' ? 'Registrar parcial' : it.kind === 'estorno' ? 'Reabrir' : 'Confirmar', 'primary', 'check') : '') + (it.kind === 'estorno' ? '' : b('link', 'Vincular')) + b('ignore', 'Ignorar')
    : it.state === 'ambiguo' || it.state === 'nao_conciliado' || it.state === 'desfeito' ? (it.kind === 'estorno' ? '' : b('link', 'Vincular')) + b('ignore', 'Ignorar')
    : it.state === 'confirmado' ? b('undo', 'Desfazer') : b('undo', 'Desfazer');
  return `<li class="rc-row ${esc(it.state)}" title="${esc(it.evidence.length ? 'Evidência: ' + it.evidence.join('; ') : '')}"><span class="dot" aria-hidden="true"></span>
    <div class="t"><b>${esc(fshort(it.date))}</b> ${esc(it.desc || '—')}${KIND[it.kind] ? ` <span class="tag">${KIND[it.kind]}</span>` : ''}<small>${bits.join(' · ') || ''}</small></div>
    <div class="v num ${inflow ? 'pos' : ''}">${inflow ? '+' : '−'}${esc(money(it.amount))}</div><div class="acts">${acts}</div></li>`;
}

export async function render() {
  const v = $('#view'); const r = await api('/api/reconcile'); const cnt = r.counts;
  const head = `<section class="card" aria-labelledby="h-rc"><div class="row-between"><div><h3 id="h-rc">Conciliação do extrato</h3>
    <p class="sub">O app só dá baixa sozinho quando o valor bate, o compromisso é único e o favorecido não aponta para um terceiro. Valor igual não basta: um Pix comum do mesmo valor de uma fatura vira sugestão, não baixa.</p></div></div>
    <form id="holderForm" class="toolbar" style="margin-top:8px;gap:8px"><label class="muted" style="font-size:13px">Seu nome como aparece no extrato (reconhece transferência entre contas próprias; fica só neste computador)
      <input name="name" maxlength="80" value="${esc(r.holder)}" placeholder="Ex.: Nome Sobrenome" style="margin-left:6px"></label><button class="btn sm" type="submit">Salvar</button></form></section>`;
  const errs = r.pendingRuns.length ? `<div class="notice warn">${icon('alert')}<div><b>Conciliação pendente:</b> o saldo de ${r.pendingRuns.length} extrato(s) foi gravado, mas a conciliação falhou (${r.pendingRuns.map((p) => esc(p.file)).join(', ')}). Até reprocessar, os compromissos já pagos podem estar descontados de novo.
    <button class="btn sm primary" type="button" id="reproc" style="margin-left:8px">${icon('refresh', 'sm')} Reprocessar</button></div></div>` : '';
  const sec = SECTIONS.map(([st, title, sub, open]) => {
    const list = r.items[st] || []; if (!cnt[st] && !list.length) return '';
    return `<details class="card rc-sec" ${open && list.length ? 'open' : ''}><summary><h3>${title} <span class="pill ${st === 'sugerido' || st === 'ambiguo' ? 'proj' : ''}">${cnt[st] || 0}</span></h3><p class="sub">${sub}</p></summary>
      ${list.length ? `<ul class="rc-rows">${list.map(rowHTML).join('')}</ul>${cnt[st] > list.length ? `<p class="muted" style="font-size:12.5px">Mostrando os ${list.length} mais recentes de ${cnt[st]}.</p>` : ''}` : ''}</details>`;
  }).join('');
  const empty = Object.values(cnt).every((n) => !n) ? emptyState('Nada para revisar ainda. Importe um extrato de conta corrente (.ofx) na página Importar.') : '';
  v.innerHTML = `<div class="stack">${head}${errs}${sec}${empty}</div>`;
  const items = new Map(Object.values(r.items).flat().map((i) => [i.id, i]));

  $('#holderForm').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/reconcile/holder', { method: 'PUT', body: { name: new FormData(e.target).get('name') } }); toast('Nome salvo'); } catch (er) { fail(er); } });
  const rp = $('#reproc'); if (rp) rp.addEventListener('click', async () => { rp.disabled = true; try { const x = await api('/api/reconcile/reprocess', { method: 'POST', body: '{}' }); const bad = x.results.filter((y) => y.error).length; toast(bad ? `${bad} arquivo(s) ainda com erro` : 'Conciliação reprocessada'); S.ver++; refresh(); } catch (er) { fail(er); rp.disabled = false; } });
  v.onclick = async (e) => {
    const b = e.target.closest('[data-rc]'); if (!b) return; const it = items.get(+b.dataset.rid); if (!it) return;
    if (b.dataset.rc === 'link') return linkForm(it, r.events);
    b.disabled = true;
    try { await api(`/api/reconcile/items/${it.id}/${b.dataset.rc}`, { method: 'POST', body: '{}' }); toast({ confirm: 'Baixa confirmada', ignore: 'Linha ignorada', undo: 'Desfeito' }[b.dataset.rc]); S.ver++; refresh(); }
    catch (er) { fail(er); b.disabled = false; }
  };
  enter(v);
}

// Vincular: escolhe 1 (ou 2, pagamento agrupado) compromisso em aberto na janela da data da linha.
function linkForm(it, events) {
  const inflow = it.kind === 'entrada';
  const opts = events.filter((e) => (inflow ? e.kind === 'receita' : e.kind !== 'receita') && e.date >= addDays(it.date, -10) && e.date <= addDays(it.date, 45));
  if (!opts.length) { toast('Não há compromisso em aberto perto desta data.', 'bad'); return; }
  const sel = (n, blank) => `<select name="${n}">${blank ? '<option value="">— nenhum —</option>' : ''}${opts.map((e) => `<option value="${esc(e.key)}">${esc(e.label)} · ${esc(fdate(e.date))} · ${esc(money(Math.abs(e.amount)))}</option>`).join('')}</select>`;
  return formModal({ title: 'Vincular a um compromisso', intro: `${esc(it.desc || 'Linha do extrato')} · ${esc(fdate(it.date))} · ${esc(money(it.amount))}. O compromisso será marcado como pago na data da linha.`, submitLabel: 'Vincular e baixar',
    body: `<label>Compromisso${sel('k1', false)}</label>${inflow ? '' : `<label>Também quita (opcional)${sel('k2', true)}</label>`}`,
    onSubmit: async (f) => { const keys = [f.get('k1'), f.get('k2')].filter(Boolean); await api(`/api/reconcile/items/${it.id}/link`, { method: 'POST', body: { keys } }); toast('Compromisso baixado'); S.ver++; refresh(); } });
}
