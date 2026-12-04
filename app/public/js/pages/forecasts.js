// Previsões: gastos que você AINDA vai ter (ex.: combustível), manuais ou calculados pelo seu padrão de compras.
// Só entram no gráfico "Com previsão"; nunca somam sozinhas e nunca alteram o "Só conhecido". O que já foi lançado na fatura é descontado da previsão.
import { S, $, $$, esc, money, mlabel, mlong, api } from '../util.js';
import { icon, toast, fail, formModal, confirmModal, emptyState, errorState } from '../ui.js';
import { enter } from '../motion.js';

const refresh = (keep) => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: !!keep } }));
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const nowMonth = () => S.nowMonth || new Date().toISOString().slice(0, 7);
const pill = (cls, t, title = '') => `<span class="pill ${cls}"${title ? ` title="${esc(title)}"` : ''}>${esc(t)}</span>`;
const skel = '<div class="skel" aria-busy="true" aria-label="Carregando"></div>';

// Estado da ocorrência na lista: texto sempre, a cor só reforça.
const STATE = { prevista: ['previsão soma tudo', 'est'], parcial: ['parte já lançada', 'proj'], coberta: ['já coberta pelo que foi lançado', 'good'], 'fatura-fechada': ['fatura fechada: não soma', ''], passado: ['mês passado', ''], 'cartao-arquivado': ['cartão arquivado', 'bad'] };
const CONF = { alta: ['confiança alta', 'good', 'Muitos meses e valores parecidos: a previsão tende a acertar.'], média: ['confiança média', 'proj', 'Alguns meses ou valores que variam: use como referência.'], baixa: ['confiança baixa', 'bad', 'Poucos meses ou valores muito diferentes: confira antes de ativar.'] };
const trendText = (t, med, last3) => {
  const avg = last3 && last3.length ? last3.reduce((a, b) => a + b, 0) / last3.length : null; const av = avg === null ? '' : ` (média dos 3 últimos meses: ${money(avg)})`;
  return t === 'subindo' ? `Está subindo: os últimos meses ficaram acima da mediana${av}.` : t === 'caindo' ? `Está caindo: os últimos meses ficaram abaixo da mediana${av}.` : `Estável: os últimos meses seguem perto da mediana${av}.`;
};

// ---------- formulário de previsão manual ----------
function catOptions(cats, sel) { return `<option value="">Escolha…</option>${cats.filter((c) => !c.archived).map((c) => `<option value="${c.id}" ${Number(sel) === c.id ? 'selected' : ''}>${c.parent_id ? '— ' : ''}${esc(c.name)}</option>`).join('')}`; }
function formBody(f, ctx) {
  const e = f || {}; const unica = e.freq === 'unica'; const conta = e.pay === 'conta';
  return `<div class="form">
    <label class="wide">Nome<input name="name" required maxlength="60" value="${esc(e.name || '')}" autocomplete="off" placeholder="Combustível do mês"></label>
    <label>Categoria<select name="category_id" required>${catOptions(ctx.cats, e.category_id)}</select></label>
    <label>Valor (R$)<input name="amount" required inputmode="decimal" value="${e.amount != null ? esc(String(e.amount).replace('.', ',')) : ''}" placeholder="500,00"></label>
    <label>Repetição<select name="freq" data-freq><option value="mensal" ${!unica ? 'selected' : ''}>Todo mês</option><option value="unica" ${unica ? 'selected' : ''}>Só uma vez</option></select></label>
    <label data-only="mensal" ${unica ? 'hidden' : ''}>Primeiro mês<input name="start" type="month" value="${esc(e.start || nowMonth())}"></label>
    <label data-only="mensal" ${unica ? 'hidden' : ''}>Último mês (opcional)<input name="end" type="month" value="${esc(e.end || '')}"></label>
    <label data-only="unica" ${unica ? '' : 'hidden'}>Mês<input name="month" type="month" value="${esc(e.month || nowMonth())}"></label>
    <label>Como paga<select name="pay" data-pay><option value="cartao" ${!conta ? 'selected' : ''}>No cartão (cai na fatura)</option><option value="conta" ${conta ? 'selected' : ''}>Direto na conta</option></select></label>
    <label data-only-pay="cartao" ${conta ? 'hidden' : ''}>Cartão<select name="card_id"><option value="">Escolha…</option>${ctx.cards.map((c) => `<option value="${c.id}" ${e.card_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label data-only-pay="conta" ${conta ? '' : 'hidden'}>Conta<select name="account_id"><option value="">Qualquer conta</option>${ctx.accounts.filter((a) => a.active !== false).map((a) => `<option value="${a.id}" ${e.account_id === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
    <label data-only-pay="conta" ${conta ? '' : 'hidden'}>Dia do débito<input name="day" type="number" min="1" max="31" value="${esc(e.day || '')}" placeholder="15"><span class="help">Sem dia, usamos o 15.</span></label>
    <label class="wide">Observação (opcional)<input name="note" maxlength="200" value="${esc(e.note || '')}"></label></div>`;
}
// Mostra só os campos que valem para a escolha (mensal x única, cartão x conta); campos escondidos não são enviados.
function wireForm(dlg) {
  const sync = () => {
    const fq = dlg.querySelector('[data-freq]').value; const py = dlg.querySelector('[data-pay]').value;
    dlg.querySelectorAll('[data-only]').forEach((l) => { l.hidden = l.dataset.only !== fq; l.querySelectorAll('input,select').forEach((i) => { i.disabled = l.hidden; }); });
    dlg.querySelectorAll('[data-only-pay]').forEach((l) => { l.hidden = l.dataset.onlyPay !== py; l.querySelectorAll('input,select').forEach((i) => { i.disabled = l.hidden; }); });
  };
  dlg.querySelector('[data-freq]').addEventListener('change', sync); dlg.querySelector('[data-pay]').addEventListener('change', sync); sync();
}
function bodyOf(f) {
  const b = { name: String(f.get('name') || '').trim(), category_id: f.get('category_id') ? Number(f.get('category_id')) : null, amount: String(f.get('amount') || ''), freq: f.get('freq'), pay: f.get('pay'), note: String(f.get('note') || '').trim() };
  if (b.freq === 'unica') { b.month = f.get('month') || null; b.start = null; b.end = null; } else { b.start = f.get('start') || null; b.end = f.get('end') || null; b.month = null; }
  if (b.pay === 'cartao') { b.card_id = f.get('card_id') ? Number(f.get('card_id')) : null; b.account_id = null; b.day = null; } else { b.card_id = null; b.account_id = f.get('account_id') ? Number(f.get('account_id')) : null; b.day = f.get('day') ? Number(f.get('day')) : null; }
  return b;
}
async function editForecast(f, ctx) {
  const created = !f;
  const ok = await formModal({ title: f ? `Editar ${f.name}` : 'Nova previsão', body: formBody(f, ctx), submitLabel: f ? 'Salvar' : 'Criar previsão',
    intro: f ? '' : 'Quanto você ainda espera gastar. Aparece só no gráfico "Com previsão"; o que já foi lançado na fatura é descontado, então nada conta duas vezes.', onMount: (dlg) => wireForm(dlg),
    onSubmit: async (fd) => { const b = bodyOf(fd); if (f) await api(`/api/forecasts/${f.id}`, { method: 'PUT', body: b }); else await api('/api/forecasts', { method: 'POST', body: { ...b, active: true } }); } });
  if (ok) { toast(created ? 'Previsão criada' : 'Previsão atualizada'); refresh(true); }
}
async function toggleActive(f) {
  try { await api(`/api/forecasts/${f.id}`, { method: 'PUT', body: { active: !f.active } }); toast(f.active ? 'Previsão pausada: deixou de somar' : 'Previsão ativa de novo'); refresh(true); } catch (e) { fail(e); }
}
async function removeForecast(f) {
  const ok = await confirmModal({ title: `Excluir ${f.name}?`, message: `A previsão <b>${esc(f.name)}</b> será apagada e deixa de aparecer no gráfico. Para só parar de somar por um tempo, use <b>Pausar</b>.`, confirmLabel: 'Excluir', danger: true });
  if (!ok) return;
  try { await api(`/api/forecasts/${f.id}`, { method: 'DELETE' }); toast('Previsão excluída'); refresh(true); } catch (e) { fail(e); }
}

// ---------- ativar uma sugestão (valor editável) ----------
async function acceptSuggestion(s) {
  const outros = s.category === 'Outros';
  const ok = await formModal({ title: `Ativar previsão: ${s.category} (${s.card})`, submitLabel: 'Ativar previsão',
    intro: `${esc(plain(s))} ${outros ? '<br><b>Atenção:</b> "Outros" mistura tudo o que não foi classificado; convém categorizar melhor os lançamentos antes de ativar.' : ''}`,
    body: `<div class="form"><label>Valor por mês (R$)<input name="amount" required inputmode="decimal" value="${esc(String(s.suggestedAmount).replace('.', ','))}"><span class="help">Sugerido: a mediana, ${esc(money(s.median))}. Pode ajustar; se você editar, o recálculo não troca o seu valor.</span></label>
      <label>Primeiro mês<input name="start" type="month" value="${esc(nowMonth())}"></label>
      <label>Último mês (opcional)<input name="end" type="month"></label></div>`,
    onSubmit: async (fd) => { const body = { key: s.key, amount: String(fd.get('amount') || ''), start: fd.get('start') || nowMonth() }; if (fd.get('end')) body.end = fd.get('end'); await api('/api/forecasts/suggestions/accept', { method: 'POST', body }); } });
  if (ok) { toast('Previsão ativada'); refresh(true); }
}
const plain = (s) => `Mediana de ${money(s.median)} por mês em ${plural(s.months, 'mês', 'meses')} com fatura fechada; normalmente entre ${money(s.p25)} e ${money(s.p75)}.`;

// ---------- cenário "Se mantiver o padrão" (estimativa por cartão) ----------
const rng = (a, b) => `${money(a)} (${money(b[0])} a ${money(b[1])})`;
function patternHTML(P) {
  if (!P || !P.available) return `<p class="notice-inline">${icon('info', 'sm')} <span>${esc((P && P.reason) || 'Estimativa indisponível.')}</span></p>`;
  const est = P.cards.filter((c) => c.estimated), out = P.cards.filter((c) => !c.estimated);
  const rows = est.map((c) => `<tr><td class="first"><b>${esc(c.name)}</b></td><td class="r num" data-l="Meses">${c.closedMonths} (${esc(mlabel(c.window.from))} a ${esc(mlabel(c.window.to))})</td>
    <td class="r num" data-l="À vista por mês">${rng(c.avista.median, [c.avista.p25, c.avista.p75])}</td>
    <td class="r num" data-l="Contrato novo por mês">${c.contratado.count ? rng(c.contratado.median, [c.contratado.p25, c.contratado.p75]) : money(0)}</td>
    <td class="r num" data-l="Parcelas (n mediano)">${c.contratado.count ? `${c.contratado.N}${c.contratado.nRounded ? ' (arredondado)' : ''}` : '—'}</td>
    <td class="r num" data-l="Contratos nos meses">${c.contratado.count}</td></tr>`).join('');
  const det = est.map((c) => { const ex = c.contratado.excluded || [], at = c.atypical || [], und = c.avista.undetailed || []; if (!ex.length && !at.length && !und.length) return '';
    return `<details class="alt" style="margin-top:8px"><summary class="link">${esc(c.name)}: o que ficou fora (ou entrou à parte) na conta</summary><ul class="muted" style="margin:6px 0 0;padding-left:18px">${ex.map((x) => `<li>${esc(x.descr)}${x.parcela ? ` (parcela ${esc(String(x.parcela))})` : ''}, ${esc(mlabel(x.month))}, contrato de ${esc(money(x.contratado))}: ${esc(x.reason)}</li>`).join('')}${und.map((x) => `<li>Fatura de ${esc(mlabel(x.month))} com linhas faltando no arquivo: ${esc(money(x.value))} entram como à vista não detalhado (total oficial da fatura)</li>`).join('')}${at.map((x) => `<li>Compra atípica à vista: ${esc(x.descr)}, ${esc(money(x.amount))} (${esc(x.date || '')})</li>`).join('')}</ul></details>`; }).join('');
  return `<div class="tablewrap"><table class="stack-m"><caption class="sr-only">Estimativa pelo padrão por cartão</caption><thead><tr><th>Cartão</th><th class="r">Faturas fechadas</th><th class="r">À vista por mês: mediana (p25 a p75)</th><th class="r">Contrato novo por mês: mediana (p25 a p75)</th><th class="r">Parcelas típicas</th><th class="r">Contratos</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + (out.length ? `<p class="muted" style="margin-top:8px">Sem estimativa: ${out.map((c) => `<b>${esc(c.name)}</b> (${esc(c.reason || '')})`).join('; ')}.</p>` : '') + det
    + `<ul class="muted" style="margin:10px 0 0;padding-left:18px">${(P.notes || []).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`;
}

// ---------- blocos ----------
function forecastHTML(f) {
  const per = f.freq === 'unica' ? `só em ${mlabel(f.month)}` : `todo mês a partir de ${mlabel(f.start)}${f.end ? ` até ${mlabel(f.end)}` : ''}`;
  const how = f.pay === 'conta' ? `direto na conta${f.account ? ` ${esc(f.account)}` : ''}, dia ${f.day || '15 (padrão)'}` : `no cartão ${esc(f.card || '')}`;
  const n = f.next; const st = n && STATE[n.state];
  const nxt = n ? `<span class="num"><b>${money(n.add)}</b></span> <small class="muted">soma em ${esc(mlabel(n.month))}${n.realized > 0 ? ` (previsto ${esc(money(n.amount))}, já lançado ${esc(money(n.realized))})` : ''}</small> ${st ? pill(st[1], st[0]) : ''}` : '<span class="muted">sem mês pela frente</span>';
  return `<li class="rec card" aria-labelledby="fc${f.id}"><div class="rec-head"><div class="rec-t"><h4 id="fc${f.id}">${esc(f.name)} ${pill(f.active ? 'good' : 'warn', f.active ? 'ativa' : 'pausada')} ${f.origin === 'padrao' ? pill('est', 'pelo padrão de compras', 'Veio de uma sugestão calculada.') : pill('', 'manual')}${f.edited && f.origin === 'padrao' ? ' ' + pill('proj', 'valor editado') : ''}</h4>
      <p class="muted">${esc(f.category || 'sem categoria')} · ${per} · ${how}</p></div>
      <div class="rec-v"><b class="num">${money(f.amount)}</b><small class="muted">${f.freq === 'unica' ? 'uma vez' : 'por mês'}</small></div></div>
    <div class="rec-next"><span class="k">Próximo mês</span> ${f.active ? nxt : '<span class="muted">pausada: não soma</span>'}</div>
    ${f.origin === 'padrao' && f.suggested != null && f.edited ? `<p class="muted" style="margin:0 0 8px">Sugestão atual: ${esc(money(f.suggested))} (calculada em ${esc(f.last_calc || '—')}). Seu valor foi mantido.</p>` : ''}${f.note ? `<p class="muted">${esc(f.note)}</p>` : ''}
    <div class="rec-act"><button class="btn sm" type="button" data-fc="edit" data-id="${f.id}">${icon('edit', 'sm')} Editar</button><button class="btn sm" type="button" data-fc="toggle" data-id="${f.id}">${f.active ? 'Pausar' : 'Retomar'}</button><button class="btn sm danger" type="button" data-fc="del" data-id="${f.id}">${icon('trash', 'sm')} Excluir</button></div></li>`;
}

function suggestionHTML(s) {
  const c = CONF[s.confidence] || ['', '', '']; const outros = s.category === 'Outros'; const done = !!s.forecastId;
  const tr = s.trend === 'subindo' ? ['up', 'trending-up'] : s.trend === 'caindo' ? ['down', 'trending-down'] : ['flat', 'minus'];
  const avg = s.last3 && s.last3.length ? s.last3.reduce((a, b) => a + b, 0) / s.last3.length : null;
  const histo = `${plural(s.months, 'mês', 'meses')} com fatura fechada (${s.monthsWithSpend} com gasto)`;
  const range = `faixa típica ${money(s.p25)} a ${money(s.p75)}`;
  const tTxt = trendText(s.trend, s.median, s.last3);
  const full = `Mediana ${money(s.median)} por mês · ${range} · ${histo}. ${tTxt}${c[0] ? ` ${c[0][0].toUpperCase()}${c[0].slice(1)}: ${c[2]}` : ''}`;
  const trendLab = s.trend === 'subindo' ? 'subindo' : s.trend === 'caindo' ? 'caindo' : 'estável';
  return `<li class="psg${outros ? ' psg-outros' : ''}" title="${esc(full)}">
    <span class="psg-ico" aria-hidden="true">${icon(outros ? 'alert' : 'tag', 'sm')}</span>
    <div class="psg-id"><b>${esc(s.category)}</b><small>${esc(s.card || '')}</small></div>
    <span class="sr-only">${esc(full)}</span>
    <div class="psg-mid" aria-hidden="true">
      <div class="psg-val" title="${esc(`Mediana dos últimos meses · ${range} · ${histo}`)}"><span><b class="num">${money(s.median)}</b><small>/mês</small></span><small class="num">${money(s.p25)} a ${money(s.p75)}</small></div>
      <span class="psg-chip ${tr[0]}" title="${esc(tTxt)}">${icon(tr[1], 'sm')}<span>${trendLab}${avg === null ? '' : ` <span class="num">${money(avg)}</span>`}</span></span>
      ${c[0] ? `<span class="psg-conf ${esc(c[1])}" title="${esc(c[2])}"><i></i>${esc(c[0])}</span>` : ''}
    </div>
    <div class="psg-act">${done ? `${pill(s.active ? 'good' : 'warn', s.active ? 'já ativada' : 'ativada e pausada')}` : `<button class="btn sm ${outros ? '' : 'primary'}" type="button" data-sg="accept" data-key="${esc(s.key)}" aria-label="${esc(`${outros ? 'Ativar mesmo assim' : 'Ativar'} a previsão ${s.category} (${s.card || ''})`)}">${outros ? 'Ativar mesmo assim…' : 'Ativar…'}</button>`}</div>
    ${outros ? `<p class="psg-warn">${icon('info', 'sm')}<span><b>"Outros" mistura tudo o que não foi classificado.</b> Convém categorizar esses lançamentos antes de ativar; a previsão fica vaga.</span></p>` : ''}</li>`;
}

export async function render() {
  const v = $('#view'); let ctx = null;
  v.innerHTML = `<div class="stack">
    <div class="grid g-kpi" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))" id="fcKpi"></div>
    <div class="row-between"><p class="muted" style="max-width:70ch">Previsão é o que você <b>ainda espera gastar</b> (combustível, mercado…). Ela só aparece no gráfico <i>Com previsão</i>, como barra hachurada. Se a compra já foi lançada na fatura, a previsão cobre só a diferença: nada conta duas vezes. O gráfico <i>Só conhecido</i> nunca muda.</p><button class="btn primary" type="button" id="fcNew">${icon('plus', 'sm')} Nova previsão</button></div>
    <section aria-labelledby="fcH"><h3 id="fcH" style="margin:0 0 10px">Suas previsões</h3><div id="fcList" aria-live="polite">${skel}</div></section>
    <section class="card" aria-labelledby="sgH"><h3 id="sgH">Sugestões pelo seu padrão de compras</h3><p class="sub">Mediana dos últimos 12 meses com fatura fechada de cada cartão (mês sem gasto conta como zero). Passe o mouse para ver os detalhes. Nada soma sozinho: só vale quando você ativa.</p><div id="sgList" aria-live="polite">${skel}</div></section>
    <section class="card" aria-labelledby="ptH"><h3 id="ptH">Se mantiver o padrão (estimativa)</h3><p class="sub">Terceira opção do gráfico de fluxo. Para cada cartão, o histórico dos últimos 12 meses de fatura fechada dá o à vista de cada mês (estornos descontados; Pix no crédito parcelado conta como compra parcelada; fatura fechada com linhas faltando no arquivo conta pelo total oficial) e o valor contratado em compras parceladas novas, diluído no número de parcelas típico a partir da próxima fatura aberta. Milhares de cenários (sorteios determinísticos dos meses do histórico) geram o gasto ACUMULADO: a linha central do saldo é o cenário do meio (a mediana do acumulado) e a faixa provável são os percentis 25 a 75 do mesmo acumulado, então a linha fica sempre dentro da faixa. O gasto de cada mês é a diferença entre duas medianas acumuladas seguidas. Fatura fechada não recebe estimativa e a aberta recebe só o que falta. É uma estimativa: não é lançamento, não soma com as suas previsões e nunca entra em Só conhecido, Com previsão, teto nem alertas. Cartão com menos de 6 faturas fechadas fica sem estimativa.</p><div id="ptBox" aria-live="polite">${skel}</div></section></div>`;
  const getCtx = async () => { if (ctx) return ctx; const [cats, cards, accounts] = await Promise.all([api('/api/categories'), api('/api/cards'), api('/api/accounts').catch(() => [])]); ctx = { cats, cards: cards.filter((c) => c.active), accounts }; return ctx; };
  const open = (fn) => getCtx().then(fn).catch(fail);
  $('#fcNew').addEventListener('click', () => open((c) => editForecast(null, c)));
  let items = [];
  const drawList = async () => {
    const box = $('#fcList'); if (!box) return;
    try {
      const r = await api('/api/forecasts'); if (!$('#fcList')) return; items = r.items || [];
      $('#fcKpi').innerHTML = `<div class="card kpi"><div class="lab">Previsões ativas</div><div class="val num">${r.totals.active}</div><div class="hint">${plural(items.length, 'cadastrada', 'cadastradas')}</div></div>
        <div class="card kpi"><div class="lab">Previsto por mês</div><div class="val num">${money(r.totals.monthly)}</div><div class="hint">soma das ativas mensais; o gráfico desconta o que já foi lançado</div></div>`;
      box.innerHTML = items.length ? `<ul class="rec-list">${items.slice().sort((a, b) => (b.active - a.active) || (b.amount - a.amount)).map(forecastHTML).join('')}</ul>` : `<div class="card">${emptyState('Nenhuma previsão ainda. Crie uma (ex.: combustível, R$ 500 por mês) ou ative uma sugestão abaixo.', '<button class="btn primary" type="button" data-empty-new>Criar a primeira</button>')}</div>`;
      const en = $('[data-empty-new]', box); if (en) en.addEventListener('click', () => open((c) => editForecast(null, c)));
      $$('[data-fc]', box).forEach((b) => b.addEventListener('click', () => {
        const f = items.find((x) => x.id === Number(b.dataset.id)); if (!f) return;
        if (b.dataset.fc === 'edit') open((c) => editForecast(f, c)); else if (b.dataset.fc === 'toggle') toggleActive(f); else removeForecast(f);
      }));
      enter(box);
    } catch (e) { box.innerHTML = errorState(e.message); const b = $('[data-retry]', box); if (b) b.addEventListener('click', () => { box.innerHTML = skel; drawList(); }); }
  };
  const drawPattern = async () => { const box = $('#ptBox'); if (!box) return; try { const P = await api('/api/forecasts/pattern'); if ($('#ptBox')) { box.innerHTML = patternHTML(P); enter(box); } } catch (e) { box.innerHTML = errorState(e.message); } };
  const drawSugg = async () => {
    const box = $('#sgList'); if (!box) return;
    try {
      const r = await api('/api/forecasts/suggestions'); if (!$('#sgList')) return; const it = r.items || [];
      const ex = r.excluded || {}; const outros = it.some((s) => s.category === 'Outros' && !s.forecastId);
      box.innerHTML = `${it.length ? `<ul class="psg-list">${it.map(suggestionHTML).join('')}</ul>` : emptyState('Ainda não há histórico suficiente (precisa de 3+ meses de fatura fechada e 2+ com gasto na categoria).')}
        <details style="margin-top:12px"><summary class="link">O que ficou de fora do cálculo</summary><p class="muted" style="margin-top:8px">Assinaturas ativas (${ex.assinaturaAtiva || 0} lançamentos), parcelados (${ex.parcelado || 0}), anuidade, juros e empréstimo (${ex.taxasEAnuidade || 0}), pagamentos e compras atípicas únicas (${(ex.atipicas || []).length}). Estornos abatem a compra estornada (${ex.estornosAbatidos || 0} casados).${(ex.atipicas || []).length ? ` Atípicas: ${(ex.atipicas || []).slice(0, 5).map((a) => `${esc(a.descr)} (${esc(money(a.amount))})`).join('; ')}.` : ''}</p></details>
        ${outros ? '' : ''}`;
      $$('[data-sg=accept]', box).forEach((b) => b.addEventListener('click', () => { const s = it.find((x) => x.key === b.dataset.key); if (s) acceptSuggestion(s).catch(fail); }));
      enter(box);
    } catch (e) { box.innerHTML = errorState(e.message); const b = $('[data-retry]', box); if (b) b.addEventListener('click', () => { box.innerHTML = skel; drawSugg(); }); }
  };
  drawList(); drawSugg(); drawPattern(); enter(v);
}
