// Assinaturas: total por mês e por ano, próximas faturas, status, histórico de preço, sugestões a confirmar/descartar,
// ocorrências por fatura (com conferir, não cobrada e vincular/desvincular) e criar/editar/pausar/cancelar.
// Só as ATIVAS entram no fluxo; a detecção apenas sugere. Previsto e real nunca se somam: a ocorrência muda de estado quando a cobrança chega.
import { S, $, $$, esc, money, mlabel, fdate, api, today } from '../util.js';
import { icon, logo, toast, fail, formModal, confirmModal, emptyState } from '../ui.js';
import { KIND_LABEL } from '../drill-model.js';
import { enter } from '../motion.js';

const refresh = (keep) => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: !!keep } }));
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const addM = (m, k) => { const [y, mo] = m.split('-').map(Number); const t = y * 12 + (mo - 1) + k; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };

// Estado da ocorrência -> texto e estilo. O texto é o sinal principal (cor nunca sozinha).
const OCC = {
  previsto: [KIND_LABEL.predicted, 'est', 'Soma no fluxo até a cobrança chegar na fatura.'],
  'em-processamento': [KIND_LABEL.pending, 'proj', 'Já apareceu no app do banco; o previsto deixou de somar.'],
  'na-fatura-aberta': ['na fatura aberta (real)', 'good', 'Cobrança real na fatura aberta; o previsto deixou de somar.'],
  consolidado: ['real: consolidada', 'good', 'Cobrança real em fatura fechada.'],
  'nao-cobrada': ['não cobrada: cancelou?', 'bad', 'A fatura fechou sem esta cobrança; o previsto deixou de somar.'],
  'preco-mudou': ['preço mudou', 'proj', 'A cobrança veio com outro valor.'],
  conferir: ['conferir', 'proj', 'Mais de uma assinatura combina com a mesma cobrança. Vincule a correta.'],
  'sem-dados': ['sem fatura', 'est', 'Não há fatura importada deste mês.'],
  parcelada: ['é parcelada', 'proj', 'Esta cobrança é um parcelamento: já conta em Parcelas e não soma de novo como assinatura prevista.'],
};
const STATUS = { ativa: ['ativa', 'good'], pausada: ['pausada', 'warn'], cancelada: ['cancelada', 'bad'], sugerida: ['sugerida', ''] };
const pill = (cls, t, title = '') => `<span class="pill ${cls}"${title ? ` title="${esc(title)}"` : ''}>${esc(t)}</span>`;

let manifest = null;
async function brands() {
  if (manifest) return manifest;
  try { const r = await fetch('/logos/manifest.json'); manifest = new Map((await r.json()).map((b) => [b.key, { key: b.key, name: b.name, file: b.file ?? null, color: b.color ?? null }])); } catch { manifest = new Map(); }
  return manifest;
}
const brandOf = (key) => (key && manifest && manifest.get(key)) || null;
let occAhead = 3;

// ---------- formulário ----------
function formBody(r, cards, cats) {
  const e = r || {};
  return `<div class="form">
    <label class="wide">Nome<input name="name" required maxlength="60" value="${esc(e.name || '')}" autocomplete="off"></label>
    <label>Valor (R$)<input name="amount" required inputmode="decimal" value="${e.amount != null ? esc(String(e.amount).replace('.', ',')) : ''}" placeholder="49,90"></label>
    <label>Valor<select name="amount_mode"><option value="fixo" ${e.amount_mode !== 'variavel' ? 'selected' : ''}>Fixo (tolerância de 2% ou R$ 1)</option><option value="variavel" ${e.amount_mode === 'variavel' ? 'selected' : ''}>Variável (até 35%)</option></select></label>
    <label>Frequência<select name="freq"><option value="mensal" ${e.freq !== 'anual' ? 'selected' : ''}>Mensal</option><option value="anual" ${e.freq === 'anual' ? 'selected' : ''}>Anual</option></select></label>
    <label>Dia da compra<input name="day" type="number" min="1" max="31" required value="${esc(String(e.day || 1))}"></label>
    <label>Primeira fatura (mês)<input name="start" type="month" required value="${esc(e.start || addM(S.nowMonth || today().slice(0, 7), 1))}"><span class="help">Fatura em que ela aparece pela primeira vez.</span></label>
    <label>Última fatura (opcional)<input name="end" type="month" value="${esc(e.end || '')}"></label>
    <label>Cartão<select name="card_id"><option value="">Sem cartão</option>${cards.map((c) => `<option value="${c.id}" ${e.card_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label>Categoria<select name="category_id"><option value="">Padrão (Assinaturas)</option>${cats.filter((c) => !c.archived).map((c) => `<option value="${c.id}" ${e.category_id === c.id ? 'selected' : ''}>${c.parent_id ? '— ' : ''}${esc(c.name)}</option>`).join('')}</select></label>
    <label class="wide">Como aparece na fatura (opcional)<input name="match" maxlength="120" value="${esc(e.match || '')}" placeholder="GOOGLE ONE | GOOGLE*ONE"><span class="help">Trechos do texto da cobrança, separados por |. Vazio usa o nome.</span></label>
    <label class="wide">Observação<input name="note" maxlength="200" value="${esc(e.note || '')}"></label></div>`;
}
function bodyOf(f, extra = {}) {
  const b = { name: String(f.get('name')).trim(), amount: String(f.get('amount')), amount_mode: f.get('amount_mode'), freq: f.get('freq'), day: Number(f.get('day')), start: f.get('start'), end: f.get('end') || null,
    card_id: f.get('card_id') ? Number(f.get('card_id')) : null, match: String(f.get('match') || '').trim(), note: String(f.get('note') || '').trim(), ...extra };
  if (f.get('category_id')) b.category_id = Number(f.get('category_id'));
  return b;
}
async function editRec(r, ctx, seed = null) {
  const src = r || seed; const created = !r;
  const ok = await formModal({ title: r ? `Editar ${r.name}` : seed ? `Confirmar ${seed.name}` : 'Nova assinatura', body: formBody(src, ctx.cards, ctx.cats), submitLabel: r ? 'Salvar' : 'Criar assinatura',
    intro: seed ? `${esc(seed.reason)} Ajuste o que precisar e confirme: só assinaturas ativas entram no fluxo.` : r ? '' : 'Entra no fluxo como assinatura prevista até a cobrança chegar na fatura.',
    onSubmit: async (f) => {
      if (r) await api(`/api/recurrences/${r.id}`, { method: 'PUT', body: bodyOf(f) });
      else await api('/api/recurrences', { method: 'POST', body: bodyOf(f, { status: 'ativa', brand: (seed && seed.brand) || '' }) });
    } });
  if (ok) { toast(created ? 'Assinatura criada' : 'Assinatura atualizada'); refresh(true); }
}
async function setStatus(r, status, { title, message, confirmLabel, danger = false, done }) {
  if (message && !(await confirmModal({ title, message, confirmLabel, danger }))) return;
  try { await api(`/api/recurrences/${r.id}`, { method: 'PUT', body: { status } }); toast(done); refresh(true); } catch (e) { fail(e); }
}

// ---------- vincular / desvincular ----------
async function linkDialog(o, name) {
  const q = new URLSearchParams({ month: o.month }); if (o.card_id) q.set('card', o.card_id);
  const rows = (await api('/api/transactions?' + q)).filter((t) => !t.predicted && t.kind === 'despesa' && !(t.inst_total > 1));
  const body = rows.length
    ? `<fieldset class="pick"><legend>Lançamentos da fatura de ${esc(mlabel(o.month))}</legend>${rows.map((t, i) => `<label class="pick-row"><input type="radio" name="uid" value="${esc(t.key)}" ${i === 0 ? 'required' : ''}><span class="pick-t"><b>${esc(t.merchant || t.descr)}</b><small>${esc(fdate(t.date))}${t.card ? ` · ${esc(t.card)}` : ''}${t.pending ? ' · em processamento' : ''}</small></span><span class="num">${money(t.amount)}</span></label>`).join('')}</fieldset>`
    : '<p class="muted">Não há lançamentos avulsos desta fatura para vincular.</p>';
  const ok = await formModal({ title: `Vincular ${name}`, intro: `Escolha a cobrança real da fatura de <b>${esc(mlabel(o.month))}</b> que corresponde a esta assinatura. A previsão deixa de somar.`, body, submitLabel: 'Vincular',
    onSubmit: async (f) => { if (!f.get('uid')) throw new Error('Escolha um lançamento.'); await api(`/api/recurrences/${o.recId}/links`, { method: 'POST', body: { uid: String(f.get('uid')), action: 'link' } }); } });
  if (ok) { toast('Cobrança vinculada'); refresh(true); }
}
async function unlink(o, name) {
  const ok = await confirmModal({ title: `Desvincular ${name}?`, confirmLabel: 'Desvincular', message: `A cobrança de <b>${esc(mlabel(o.month))}</b> deixa de contar como esta assinatura. Você poderá vincular outra.` });
  if (!ok) return;
  try { await api(`/api/recurrences/${o.recId}/links`, { method: 'POST', body: { uid: o.uid, action: 'unlink' } }); toast('Vínculo desfeito'); refresh(true); } catch (e) { fail(e); }
}

// ---------- blocos ----------
function suggestionHTML(s) {
  return `<li class="sg"><div class="sg-main">${logo(brandOf(s.brand), s.name)}<div class="sg-t"><b>${esc(s.name)}</b><small>${esc(s.card || 'sem cartão')} · ${money(s.amount)} · dia ${s.day}</small><span class="muted">${esc(s.reason)}</span></div></div>
    <div class="sg-act"><button class="btn sm primary" type="button" data-sg="ok" data-key="${esc(s.key)}">${icon('check', 'sm')} Confirmar</button><button class="btn sm" type="button" data-sg="no" data-key="${esc(s.key)}">Descartar</button></div></li>`;
}

function nextText(r) {
  if (r.status !== 'ativa') return '<span class="muted">sem cobrança prevista</span>';
  const n = r.next; if (!n) return '<span class="muted">sem cobrança prevista</span>';
  const st = OCC[n.state] || ['', ''];
  return `<span class="num"><b>${money(n.amount)}</b></span> <small class="muted">fatura de ${esc(mlabel(n.month))}${n.date && n.date >= today() ? ` · compra por volta de ${esc(fdate(n.date))}` : ''}</small> ${st[0] ? pill(st[1], st[0]) : ''}`;
}

function recHTML(r) {
  const [sl, sc] = STATUS[r.status] || [r.status, ''];
  const cur = r.current; const cs = cur && OCC[cur.state];
  const pc = r.priceChange ? `<div class="notice warn">${icon('alert')}<div><b>O preço mudou em ${esc(mlabel(r.priceChange.month))}:</b> de ${money(r.priceChange.from)} para ${money(r.priceChange.to)}. Se for o novo valor, edite a assinatura.</div></div>` : '';
  const hist = r.history && r.history.length ? `<table class="stack-m"><caption class="sr-only">Histórico de cobranças de ${esc(r.name)}</caption><thead><tr><th>Fatura</th><th>Situação</th><th class="r">Valor</th></tr></thead><tbody>${r.history.map((h) => `<tr><td class="first" data-l="Fatura">${esc(mlabel(h.month))}</td><td data-l="Situação">${pill((OCC[h.state] || ['', ''])[1], (OCC[h.state] || [h.state])[0])}</td><td class="r num" data-l="Valor">${money(h.amount)}${h.amount !== r.amount ? ' <small class="muted">(contratado ' + esc(money(r.amount)) + ')</small>' : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Ainda sem cobranças reais no histórico.</p>';
  const next = (r.states || []).filter((x) => x.state !== 'consolidado').slice(0, 6);
  const acts = r.status === 'ativa'
    ? `<button class="btn sm" type="button" data-rec="edit" data-id="${r.id}">${icon('edit', 'sm')} Editar</button><button class="btn sm" type="button" data-rec="pause" data-id="${r.id}">Pausar</button><button class="btn sm danger" type="button" data-rec="cancel" data-id="${r.id}">Cancelar</button>`
    : `<button class="btn sm" type="button" data-rec="edit" data-id="${r.id}">${icon('edit', 'sm')} Editar</button><button class="btn sm primary" type="button" data-rec="resume" data-id="${r.id}">${r.status === 'pausada' ? 'Retomar' : 'Reativar'}</button>`;
  return `<li class="rec card" aria-labelledby="rc${r.id}"><div class="rec-head">${logo(brandOf(r.brand), r.name)}<div class="rec-t"><h4 id="rc${r.id}">${esc(r.name)} ${pill(sc, sl)}</h4>
      <p class="muted">${esc(r.card || 'sem cartão')}${r.cardActive === false ? ' (cartão arquivado)' : ''} · ${r.freq === 'anual' ? 'anual' : 'mensal'}, dia ${r.day} · ${r.amount_mode === 'variavel' ? 'valor variável' : 'valor fixo'}</p></div>
      <div class="rec-v"><b class="num">${money(r.amount)}</b><small class="muted">${r.freq === 'anual' ? `${money(r.monthly)} por mês` : `${money(r.yearly)} por ano`}</small></div></div>
    <div class="rec-next"><span class="k">Próxima fatura</span> ${nextText(r)}${cs && r.status === 'ativa' ? ` <span class="k" style="margin-left:10px">Fatura atual</span> ${pill(cs[1], cs[0])}` : ''}</div>
    ${pc}
    <details><summary>Histórico de preço e próximas faturas</summary><div class="stack" style="margin-top:10px">${hist}
      ${next.length ? `<div><h5>Próximas faturas</h5><ul class="chips">${next.map((x) => `<li>${esc(mlabel(x.month))} ${pill((OCC[x.state] || ['', ''])[1], (OCC[x.state] || [x.state])[0])} <span class="num">${money(x.amount)}</span></li>`).join('')}</ul></div>` : ''}${r.note ? `<p class="muted">${esc(r.note)}</p>` : ''}</div></details>
    <div class="rec-act">${acts}</div></li>`;
}

function occTable(occ, names) {
  if (!occ.length) return emptyState('Nenhuma ocorrência neste período. Cadastre assinaturas ativas para ver as faturas.');
  const months = [...new Set(occ.map((o) => o.month))].sort();
  return months.map((m) => `<div class="occ-m"><h4>Fatura de ${esc(mlabel(m))}</h4><div class="tablewrap"><table class="stack-m"><caption class="sr-only">Ocorrências de assinaturas na fatura de ${esc(mlabel(m))}</caption><thead><tr><th>Assinatura</th><th>Situação</th><th class="r">Valor</th><th>Compra</th><th></th></tr></thead><tbody>${occ.filter((o) => o.month === m).map((o) => {
    const [lab, cls, tip] = OCC[o.state] || [o.state, '', '']; const name = names.get(o.recId) || o.name;
    const hasUid = !!o.uid;
    const extra = o.state === 'preco-mudou' && o.newAmount != null ? `<small class="muted">veio ${esc(money(o.newAmount))}, contratado ${esc(money(o.recAmount))}</small>` : o.state === 'nao-cobrada' ? '<small class="muted">Se cancelou, use Cancelar na lista acima.</small>' : '';
    return `<tr><td class="first"><span class="cell-name">${logo(brandOf(o.brand), name)}<span class="t"><b>${esc(name)}</b>${extra}</span></span></td><td data-l="Situação">${pill(cls, lab, tip)}${o.summable ? '' : ''}</td>
      <td class="r num" data-l="Valor">${money(o.amount)}</td><td class="num" data-l="Compra">${o.date ? esc(fdate(o.date)) : '—'}${hasUid ? '' : ' <small class="muted">(esperada)</small>'}</td>
      <td class="r" style="white-space:nowrap">${hasUid ? `<button class="btn sm" type="button" data-occ="unlink" data-rec="${o.recId}" data-m="${esc(o.month)}" data-uid="${esc(o.uid)}">Desvincular</button>` : (o.state === 'sem-dados' ? '' : `<button class="btn sm" type="button" data-occ="link" data-rec="${o.recId}" data-m="${esc(o.month)}" data-card="${o.card_id || ''}">Vincular…</button>`)}</td></tr>`;
  }).join('')}</tbody></table></div></div>`).join('');
}

export async function render() {
  const v = $('#view'); const nowM = S.nowMonth || today().slice(0, 7);
  const [ov, cards, cats] = await Promise.all([api('/api/recurrences'), api('/api/cards'), api('/api/categories'), brands()]);
  const ctx = { cards: cards.filter((c) => c.active), cats };
  const items = ov.items || []; const sugg = ov.suggestions || []; const t = ov.totals || { monthly: 0, yearly: 0, count: 0, paused: 0, toCheck: 0 };
  const names = new Map(items.map((r) => [r.id, r.name]));
  const order = { ativa: 0, pausada: 1, cancelada: 2, sugerida: 3 };
  const sorted = items.slice().sort((a, b) => (order[a.status] - order[b.status]) || (b.monthly - a.monthly));
  v.innerHTML = `<div class="stack">
    <div class="grid g-kpi" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">
      <div class="card kpi"><div class="lab">Total por mês</div><div class="val num">${money(t.monthly)}</div><div class="hint">${plural(t.count, 'assinatura ativa', 'assinaturas ativas')}; anuais divididas por 12</div></div>
      <div class="card kpi"><div class="lab">Total por ano</div><div class="val num">${money(t.yearly)}</div><div class="hint">se todas continuarem ativas</div></div>
      <div class="card kpi"><div class="lab">Pausadas</div><div class="val num">${t.paused}</div><div class="hint">não entram no fluxo</div></div>
      <div class="card kpi"><div class="lab">Para conferir</div><div class="val num">${t.toCheck}</div><div class="hint">${t.toCheck ? 'cobranças ambíguas, não cobradas ou com preço novo' : 'nada pendente'}</div></div></div>
    <div class="row-between"><p class="muted" style="max-width:68ch">Só as assinaturas <b>ativas</b> entram no fluxo, como <i>${esc(KIND_LABEL.predicted)}</i>, até a cobrança aparecer na fatura. Previsto e real nunca são somados juntos.</p><button class="btn primary" type="button" id="recNew">${icon('plus', 'sm')} Nova assinatura</button></div>
    <section class="card" aria-labelledby="sgH"><h3 id="sgH">Sugestões a confirmar</h3><p class="sub">Cobranças que parecem assinatura. Nada entra no fluxo até você confirmar.</p>${sugg.length ? `<ul class="sg-list">${sugg.map(suggestionHTML).join('')}</ul>` : emptyState('Nenhuma sugestão no momento. Quando uma cobrança se repetir em 2 meses, ela aparece aqui.')}</section>
    <section aria-labelledby="rcH"><h3 id="rcH" style="margin:0 0 10px">Suas assinaturas</h3>${sorted.length ? `<ul class="rec-list">${sorted.map(recHTML).join('')}</ul>` : `<div class="card">${emptyState('Nenhuma assinatura cadastrada.', '<button class="btn primary" type="button" data-empty-new>Criar a primeira</button>')}</div>`}</section>
    <section class="card" aria-labelledby="ocH"><div class="row-between"><div><h3 id="ocH">Ocorrências por fatura</h3><p class="sub">O que aconteceu e o que está previsto em cada fatura. Vincule manualmente quando a cobrança não for reconhecida.</p></div>
      <label class="check" for="occAhead">Mostrar até <select id="occAhead" aria-label="Meses à frente">${[3, 6, 12].map((n) => `<option value="${n}" ${n === occAhead ? 'selected' : ''}>${n} meses à frente</option>`).join('')}</select></label></div>
      <div id="occBox" aria-live="polite">${'<div class="skel" aria-busy="true" aria-label="Carregando"></div>'}</div></section></div>`;
  const drawOcc = async () => {
    const box = $('#occBox'); if (!box) return;
    try { const occ = await api(`/api/recurrences/occurrences?from=${addM(nowM, -2)}&to=${addM(nowM, occAhead)}`); if (!$('#occBox')) return; box.innerHTML = occTable(occ, names); wireOcc(box); }
    catch (e) { box.innerHTML = `<div class="state" role="alert">${icon('alert')}<p>${esc(e.message)}</p><button class="btn" type="button" data-retry-occ>${icon('refresh', 'sm')} Tentar de novo</button></div>`; const b = $('[data-retry-occ]', box); if (b) b.addEventListener('click', drawOcc); }
  };
  const wireOcc = (box) => $$('[data-occ]', box).forEach((b) => b.addEventListener('click', () => {
    const o = { recId: Number(b.dataset.rec), month: b.dataset.m, card_id: b.dataset.card ? Number(b.dataset.card) : null, uid: b.dataset.uid };
    (b.dataset.occ === 'link' ? linkDialog(o, names.get(o.recId) || 'assinatura') : unlink(o, names.get(o.recId) || 'assinatura')).catch(fail);
  }));
  $('#occAhead').addEventListener('change', (e) => { occAhead = Number(e.target.value); $('#occBox').innerHTML = '<div class="skel" aria-busy="true" aria-label="Carregando"></div>'; drawOcc(); });
  $('#recNew').addEventListener('click', () => editRec(null, ctx).catch(fail));
  const en = $('[data-empty-new]', v); if (en) en.addEventListener('click', () => editRec(null, ctx).catch(fail));
  $$('[data-sg]', v).forEach((b) => b.addEventListener('click', async () => {
    const s = sugg.find((x) => x.key === b.dataset.key); if (!s) return;
    if (b.dataset.sg === 'ok') editRec(null, ctx, s).catch(fail);
    else { try { await api('/api/recurrences/dismiss', { method: 'POST', body: { key: s.key } }); toast('Sugestão descartada'); refresh(true); } catch (e) { fail(e); } }
  }));
  $$('[data-rec]', v).forEach((b) => b.addEventListener('click', () => {
    const r = items.find((x) => x.id === Number(b.dataset.id)); if (!r) return; const a = b.dataset.rec;
    if (a === 'edit') editRec(r, ctx).catch(fail);
    else if (a === 'pause') setStatus(r, 'pausada', { title: `Pausar ${r.name}?`, message: 'Pausada, ela deixa de entrar no fluxo e nas previsões. Você pode retomar quando quiser.', confirmLabel: 'Pausar', done: 'Assinatura pausada' });
    else if (a === 'cancel') setStatus(r, 'cancelada', { title: `Cancelar ${r.name}?`, message: 'Cancelada, ela sai do fluxo e das previsões. O histórico de cobranças já lançadas continua. Isto não cancela nada no serviço: faça isso no app ou site dele.', confirmLabel: 'Marcar como cancelada', danger: true, done: 'Assinatura cancelada' });
    else if (a === 'resume') setStatus(r, 'ativa', { done: 'Assinatura ativa de novo' });
  }));
  drawOcc();
  enter(v);
}
