// Visão geral: herói (saldo em conta ou resultado do mês + veredito), alertas mais graves, KPIs clicáveis, cascata do mês, fluxo de 12 meses,
// categorias, maiores gastos, cartões, teto, parcelas comprometidas e calendário de gastos. Todo número/gráfico com data-drill abre o detalhamento.
import { S, $, esc, money, pctFmt, mlong, mlabel, fdate, fshort, loadInsights, loadCash, fresh } from '../util.js';
import { icon, barList, emptyState, logo } from '../ui.js';
import { top3, notices, noticeHTML, alertRowHTML, ranked } from './alerts.js';
import { flowRows, flowLegendHTML, flowTableHTML, getFlowMode, setFlowMode } from '../charts.js';
import { flowSVG, FLOW_MODES, waterfallSVG, areaSVG, gaugeSVG, heatHTML, balanceSVG, wireTips, altTable, C } from '../svgcharts.js';
import { invoiceBadge, invoiceTotalText, creditHTML } from '../cardparts.js';
import { enter, svgFlip } from '../motion.js';
import { txRows } from '../detail.js';
import { key } from '../drill-model.js';

const sgn = (v) => (v < 0 ? `-${money(-v)}` : money(v));

// Sparkline do herói: 45 dias a partir de hoje. Recalcula a primeira data negativa e o menor saldo só dentro da janela.
const addDays = (iso, n) => { const t = new Date(`${iso}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
function sparkWindow(cash) {
  const t0 = cash.today || cash.daily[0].date; const end = addDays(t0, 44);
  const win = cash.daily.filter((p) => p.date >= t0 && p.date <= end);
  if (win.length < 2) return cash;
  const neg = win.find((p) => p.balance < 0) || null; const mn = win.reduce((a, p) => (p.balance < a.balance ? p : a), win[0]);
  return { ...cash, daily: win, firstNegative: neg ? { date: neg.date, balance: neg.balance } : null, min: { date: mn.date, balance: mn.balance, known: true } };
}

// Aviso do modo "Se mantiver o padrão": o que é a estimativa, o que ela não faz e quais cartões ficaram de fora (com o motivo).
function patternNotes(pat) {
  const out = (pat.cards || []).filter((c) => !c.estimated);
  return `<p class="notice-inline">${icon('info', 'sm')} <span><b>Estimativa, não é lançamento.</b> Para cada cartão, a estimativa usa os últimos 12 meses de fatura fechada: compras à vista (inclui Pix no crédito) mais as parcelas de compras novas. Sorteios determinísticos dos meses do seu histórico geram cenários do gasto acumulado. Linha tracejada = saldo estimado: é o cenário do meio (a mediana do gasto acumulado) e por isso fica sempre dentro da faixa provável (metade dos cenários, percentis 25 a 75). Não soma com as suas previsões e não entra em Só conhecido, Com previsão, teto nem alertas. <a href="#/previsoes">Ver como é calculado</a>.</span></p>`
    + (pat.faixa && pat.faixa.centroForaDaFaixa && pat.faixa.centroForaDaFaixa.length ? `<p class="muted" style="margin-top:8px">Atenção: em ${pat.faixa.centroForaDaFaixa.length} mês(es) a linha central saiu da faixa, o que não deveria acontecer. Confira os dados.</p>` : '')
    + (out.length ? `<p class="muted" style="margin-top:8px">Sem estimativa: ${out.map((c) => `<b>${esc(c.name)}</b> (${esc(c.reason || '')})`).join('; ')}.</p>` : '');
}

// Meses futuros do fluxo: só compromissos conhecidos entram na conta.
const FUT_NOTE = 'Só compromissos conhecidos; não inclui compras novas';
const legendWithNote = (r, mode) => flowLegendHTML(r, mode) + (r.projetado && mode !== 'padrao' ? `<p class="muted" style="margin:8px 0 0;font-size:13px">${FUT_NOTE}</p>` : '');

// Veredito. "Sobra" só quando a conta fecha no positivo SEM depender de receita única; com data negativa projetada, ela vem primeiro.
export function verdictModel(d, cash) {
  const t = d.totals, ms = d.monthStatus, m = mlong(d.month);
  const out = t.gastosGlobal + t.conjunta + t.emprestimos;
  const extraRec = Math.round((t.receitas - t.receitasRecorrentes) * 100) / 100;
  const baseRec = Math.round((t.receitasRecorrentes - t.conjuntaFixa - t.emprestimos - t.gastosGlobal) * 100) / 100; // resultado só com a receita que se repete
  const notes = [];
  if (t.gastosPrevistos > 0) notes.push(`inclui ${money(t.gastosPrevistos)} de assinaturas previstas`);
  if (t.gastosProjetados > 0) notes.push(`inclui ${money(t.gastosProjetados)} de parcelas previstas`);
  if (ms.openInvoices.length) notes.push(`${ms.openInvoices.length === 1 ? 'a fatura' : 'as faturas'} de ${ms.openInvoices.join(' e ')} ${ms.openInvoices.length === 1 ? 'está aberta' : 'estão abertas'} (parcial${ms.openInvoices.length === 1 ? '' : 'is'})`);
  const tail = notes.length ? ` Atenção: ${notes.join('; ')}.` : '';
  let head, tone = 'ok';
  if (ms.projectedOnly) { head = `Em ${m} só há parcelas já contratadas (${money(t.gastosProjetados)}). A fatura ainda não foi importada, então este não é o gasto completo do mês.`; tone = 'warn'; }
  else if (t.saldo === null) { head = `Em ${m}, as saídas conhecidas somam ${money(out)} (cartões ${money(t.gastosGlobal)}, conta conjunta ${money(t.conjunta)}, empréstimos ${money(t.emprestimos)}). Cadastre sua receita para ver o resultado do mês.`; tone = 'warn'; }
  else if (t.saldo < 0) { head = `Em ${m} faltam ${money(-t.saldo)}: as saídas (${money(out)}) passam da receita (${money(t.receitas)}).${extraRec > 0 ? ` Já contando ${money(extraRec)} de receita única.` : ''}`; tone = 'bad'; }
  else if (baseRec < 0 && extraRec > 0) { head = `Em ${m} o resultado fecha em ${money(t.saldo)}, mas só por causa de ${money(extraRec)} de receita única. Com a receita recorrente, as faturas passam do teto em ${money(-baseRec)}.`; tone = 'warn'; }
  else { head = `Em ${m} sobram ${money(t.saldo)} (${pctFmt(t.receitas > 0 ? (t.saldo / t.receitas) * 100 : 0)} da receita do mês) depois de cartões, conta conjunta e empréstimos.`; }
  // Com saldo em conta informado, a primeira data negativa tem prioridade sobre o resultado do mês.
  if (cash && cash.hasAnchor && cash.firstNegative) {
    const fn = cash.firstNegative; const mn = cash.min;
    return { tone: 'bad', headline: `A conta fica negativa em ${fdate(fn.date)}`, text: `Pelo saldo informado em ${fdate(cash.anchor.date)} e o que já está agendado, o saldo chega a ${sgn(fn.balance)} em ${fdate(fn.date)} e o menor valor é ${sgn(mn.balance)} em ${fdate(mn.date)}${mn.known ? '' : ' (mínimo conhecido)'}. Isso é diferente do resultado do mês: ${head}${tail}`, baseRec, extraRec };
  }
  return { tone, headline: null, text: head + tail, baseRec, extraRec };
}

function kpi({ k, label, ic, val, hint, color, drill }) {
  const v = val === null || val === undefined ? '—' : money(val);
  return `<button type="button" class="card kpi clickable plain rise" style="--kc:${color}" ${drill ? `data-drill="${esc(drill)}"` : ''} aria-label="${esc(label)}: ${esc(v)}. Ver detalhes">
    <div class="lab"><span class="ic">${icon(ic)}</span>${label}</div><div class="val num" ${val === null || val === undefined ? '' : `data-count="${val}" data-k="kpi-${k}" data-fmt="money"`}>${esc(v)}</div><div class="hint">${hint}</div><span class="go">${icon('right', 'sm')}</span></button>`;
}

function waterfallItems(d) {
  const t = d.totals; const items = [];
  if (t.hasIncome) items.push({ key: 'rec', kind: 'step', value: t.receitas, color: C.rec, label: 'Receitas', short: 'Receitas', drill: key('kpi', 'receitas') });
  items.push({ key: 'conj', kind: 'step', value: -t.conjunta, color: C.conj, label: 'Conta conjunta', short: 'Conjunta', drill: key('kpi', 'conjunta') });
  if (t.emprestimos > 0) items.push({ key: 'emp', kind: 'step', value: -t.emprestimos, color: C.loan, label: 'Empréstimo em débito', short: 'Empréstimo', drill: key('kpi', 'emprestimos') });
  for (const c of d.byCard.filter((x) => x.total > 0)) items.push({ key: `c${c.id}`, kind: 'step', value: -c.total, color: C.card, label: `Fatura ${c.name}`, short: c.name.replace(/^Ourocard /, '').slice(0, 11), sub: invoiceStatusShort(c), drill: key('card', c.id), note: c.invoiceStatus === 'aberta' ? 'Fatura aberta (parcial)' : '' });
  if (t.hasIncome) items.push({ key: 'res', kind: 'total', value: t.saldo, label: 'Resultado do mês', short: 'Resultado', drill: key('month', d.month) });
  return items;
}
const invoiceStatusShort = (c) => (c.invoiceStatus === 'aberta' ? 'aberta' : c.invoiceStatus === 'projetada' ? 'projetada' : '');

function cardRows(d) {
  return d.byCard.map((c, n) => {
    const pct = c.limitPool ? Math.min(100, c.limitPool.usedPct) : 0;
    return `<li class="bar rise" style="--i:${n}" data-drill="${esc(key('card', c.id))}" data-drill-group="cards" tabindex="0" role="button" aria-label="${esc(c.name)}: ${esc(invoiceTotalText(c))}. Ver a fatura">${logo(c.issuerBrand, c.issuer || c.name)}
      <div class="nm"><span title="${esc(c.name)}"><b>${esc(c.name)}</b> ${invoiceBadge(c)} ${creditHTML(c.credit, { full: false })}</span><span class="num"><b>${invoiceTotalText(c)}</b></span></div>
      <div class="tr" title="${c.limitPool ? `${pctFmt(c.limitPool.usedPct, 1)} do limite usado` : 'sem limite cadastrado'}" aria-hidden="true"><div class="fl grow-x" data-flip="card${c.id}" style="width:${Math.max(c.limitPool ? 2 : 0, pct)}%;--bc:${c.limitPool && c.limitPool.usedPct >= 90 ? 'var(--s-neg)' : 'var(--s1)'}"></div></div></li>`;
  }).join('');
}

export async function render() {
  const d = S.data, t = d.totals, v = $('#view');
  const [ins, cash, rowsAll] = await Promise.all([loadInsights().catch(() => ({ insights: [] })), S.cash ? Promise.resolve(S.cash) : loadCash(), txRows(d.month).catch(() => [])]);
  if (!fresh(d)) return;
  const list = ins.insights || []; const tp = top3(list); const nAll = ranked(list).length;
  const cardOn = !!S.card; const cardName = cardOn ? (d.byCard.find((c) => c.selected) || {}).name : '';
  const rows = flowRows(); const cur = rows.find((f) => f.month === d.month) || rows[0]; let fmode = getFlowMode(); const pat = d.padrao || { available: false, reason: 'Estimativa indisponível.', cards: [] }; if (fmode === 'padrao' && !pat.available) fmode = 'conhecido';
  const cats = d.byCategory.filter((c) => c.value > 0); const catTotal = cats.reduce((a, c) => a + c.value, 0); const shown = cats.slice(0, 8);
  const lim = d.limits.totals; const hasFut = d.futureInstallments.length > 0;
  const vm = verdictModel(d, cash); const anchored = !!(cash && cash.hasAnchor);
  const nowBal = anchored ? (cash.daily.find((p) => p.date === cash.today) || cash.daily[0]) : null;
  const bigVal = anchored ? nowBal.balance : t.saldo; const bigLab = anchored ? 'Saldo em conta hoje' : 'Resultado do mês';
  const heat = heatHTML(rowsAll.filter((r) => !S.card || String(r.card_id) === String(S.card)));
  const wf = waterfallItems(d);
  const teto = t.receitasRecorrentes > 0 ? t.receitasRecorrentes - t.conjuntaFixa - t.emprestimos : 0;
  v.innerHTML = `<div class="stack">
    ${notices(list).map(noticeHTML).join('')}
    ${cardOn ? `<div class="notice">${icon('info')}<div>Filtrando o cartão <b>${esc(cardName)}</b>: só os gastos de cartão mudam. Receitas, conta conjunta, empréstimos e resultado continuam globais. Alertas consideram todos os cartões.</div></div>` : ''}
    <section class="hero2 ${vm.tone === 'bad' ? 'neg-hero' : ''} rise" aria-labelledby="h-verdict"><div class="hero-grid"><div>
      <div class="eyebrow" id="h-verdict">${icon(anchored ? 'bank' : 'mark', 'sm')} ${bigLab}${anchored ? ` <span class="chip">informado em ${esc(fdate(cash.anchor.date))}</span>` : ` <span class="chip">${esc(mlong(d.month))}</span>`}</div>
      ${bigVal === null || bigVal === undefined ? `<div class="big" style="font-size:clamp(26px,4vw,38px)">Cadastre sua receita</div>` : `<div class="big num" data-count="${bigVal}" data-k="${anchored ? 'saldo-hoje' : 'hero-result'}" data-fmt="money">${esc(money(bigVal))}</div>`}
      ${vm.headline ? `<p class="verdict" style="font-weight:720;font-size:19px;margin-bottom:4px">${esc(vm.headline)}</p>` : ''}
      <p class="verdict" ${vm.headline ? 'style="font-weight:500;font-size:15px;opacity:.95"' : ''}>${esc(vm.text)}</p>
      <div class="hero-actions">${anchored ? `<a class="btn primary" href="#/saldo">${icon('bank', 'sm')} Ver saldo dia a dia</a>` : `<a class="btn primary" href="#/saldo">${icon('plus', 'sm')} Informar saldo em conta</a>`}${t.saldo === null ? `<a class="btn" href="#/receitas">${icon('plus', 'sm')} Cadastrar receita</a>` : `<button class="btn" type="button" data-drill="${esc(key('month', d.month))}">Como chegamos nesse resultado</button>`}</div></div>
      <div class="hero-spark">${anchored ? balanceSVG(sparkWindow(cash), { W: 520, H: 150, spark: true }) : `<p style="opacity:.9;font-size:14px">${icon('info', 'sm')} Informe o saldo da sua conta para ver, dia a dia, quando ela pode ficar negativa.</p>`}</div></div></section>
    <div class="grid g-kpi">
      ${kpi({ k: 'rec', label: 'Receitas', ic: 'plus', val: t.hasIncome ? t.receitas : null, color: 'var(--s1)', drill: t.hasIncome ? key('kpi', 'receitas') : '', hint: t.hasIncome ? `${d.income.items.length} entrada(s)${d.income.unique > 0 ? ` · recorrente ${money(d.income.recurring)} + única ${money(d.income.unique)}` : ''}` : 'cadastre sua receita' })}
      ${kpi({ k: 'cartoes', label: `Cartões${cardOn ? ` · ${esc(cardName)}` : ''}`, ic: 'card', val: t.gastos, color: 'var(--s2)', drill: key('kpi', 'cartoes'), hint: `${t.hasIncome && !cardOn && t.receitasRecorrentes > 0 ? `${pctFmt((t.gastos / t.receitasRecorrentes) * 100)} da receita recorrente` : 'faturas deste vencimento'}${d.monthStatus.openInvoices.length ? ' · inclui fatura aberta' : ''}` })}
      ${kpi({ k: 'conj', label: 'Conta conjunta', ic: 'user', val: t.conjunta, color: 'var(--s3)', drill: key('kpi', 'conjunta'), hint: t.conjuntaExtra > 0 ? `${money(t.conjuntaFixa)} fixa + ${money(t.conjuntaExtra)} extra` : 'família, investimento e outros' })}
      ${kpi({ k: 'emp', label: 'Empréstimos (débito)', ic: 'bank', val: t.emprestimos, color: 'var(--s5)', drill: key('kpi', 'emprestimos'), hint: t.emprestimos ? 'parcela contratada do mês' : 'sem parcela neste mês' })}
    </div>
    <div class="grid g2">
      <section class="card" aria-labelledby="h-wf"><h3 id="h-wf">Como o mês fecha</h3><p class="sub">Da receita até o resultado: cada barra é uma saída. Clique para ver a conta.</p>${t.hasIncome || wf.length > 1 ? `<div class="chart chart-scroll">${waterfallSVG(wf, 'wf')}</div>${altTable('Como o mês fecha', ['Item', 'Valor'], wf.map((i) => [i.label, i.kind === 'total' ? money(i.value) : (i.value >= 0 ? '+' : '−') + money(Math.abs(i.value))]))}` : emptyState('Sem dados neste mês.')}</section>
      <section class="card" aria-labelledby="h-gauge"><h3 id="h-gauge">Teto de cartões</h3><p class="sub">Receita recorrente menos conta conjunta fixa e empréstimos. Receita única não conta.</p>
        ${teto > 0 ? `<button type="button" class="plain" data-drill="${esc(key('teto'))}" aria-label="Detalhar o teto de cartões">${gaugeSVG({ used: t.gastosGlobal, cap: teto, label: `${money(t.gastosGlobal)} de ${money(teto)}${t.gastosGlobal > teto ? ` · ${money(t.gastosGlobal - teto)} acima` : ''}` })}</button>` : emptyState('Cadastre uma receita recorrente para ver o teto.')}</section>
    </div>
    <section class="card" aria-labelledby="h-flow"><div class="row-between"><div><h3 id="h-flow">Fluxo dos próximos 12 meses</h3><p class="sub">Por mês de vencimento da fatura. <b>Resultado do mês</b> = receitas menos saídas daquele mês. <b>Saldo</b> = o que fica na conta: saldo anterior + resultado do mês = saldo final, mês a mês. Meses claros são projeção. Clique num mês para ver a conta.</p></div>
      <div class="viewtab"><button class="btn sm" type="button" id="flowToggle" aria-pressed="false">Ver como tabela</button></div></div>
      <div class="viewtab" role="group" aria-label="O que mostrar no fluxo" style="margin:6px 0 10px"><span class="muted" style="align-self:center;font-size:13px">Valores</span>${FLOW_MODES.map(([k, l]) => `<button class="btn sm" type="button" data-fmode="${k}" aria-pressed="${k === fmode}"${k === 'padrao' && !pat.available ? ` disabled title="${esc(pat.reason || '')}"` : ''}>${l}</button>`).join('')}${pat.available ? '' : `<span class="muted" style="align-self:center;font-size:13px">Se mantiver o padrão: ${esc(pat.reason || 'indisponível')}</span>`}</div>
      <div id="flowBody"></div></section>
    <div class="grid g2">
      <section class="card" aria-labelledby="h-cat"><h3 id="h-cat">Gastos por categoria</h3><p class="sub">${esc(mlong(d.month))}, do maior para o menor${cardOn ? ' (cartão filtrado)' : ''}. Clique numa barra.</p>
        ${shown.length ? barList(shown.map((c) => ({ ...c, key: `cat:${c.name}`, drill: key('cat', c.name) })), { total: catTotal, group: 'cat' }) : emptyState('Sem gastos neste mês.')}
        ${cats.length > shown.length ? `<p class="muted" style="margin-top:10px">+ ${cats.length - shown.length} categoria(s) menores. Veja em <a href="#/lancamentos">Lançamentos</a>.</p>` : ''}</section>
      <section class="card" aria-labelledby="h-top"><h3 id="h-top">Maiores gastos</h3><p class="sub">Estabelecimentos do mês</p>
        ${d.topMerchants.length ? barList(d.topMerchants.slice(0, 8).map((m) => ({ ...m, key: `m:${m.name}`, drill: key('merchant', m.name, d.month, m.key) })), { logos: true, group: 'mer' }) : emptyState('Sem gastos neste mês.')}</section>
    </div>
    <div class="grid g2">
      <section class="card" aria-labelledby="h-cards"><div class="row-between"><h3 id="h-cards">Cartões neste vencimento</h3><a href="#/cartoes">Gerenciar cartões</a></div>
        <p class="sub">Limite total ${money(lim.limit)} · usado ${money(lim.usado)} · livre ${money(lim.livre)}. A barra mostra o limite usado de cada cartão ou grupo.</p>
        ${d.byCard.length ? `<ul class="bars">${cardRows(d)}</ul>` : emptyState('Nenhum cartão com lançamentos.')}</section>
      <section class="card" aria-labelledby="h-fut"><h3 id="h-fut">Parcelas já comprometidas</h3><p class="sub">Quanto do futuro já está preso em parcelamentos. Clique num ponto.</p>
        ${hasFut ? `<div class="chart chart-scroll">${areaSVG(d.futureInstallments.map((x) => ({ month: x.month, value: x.value })))}</div>${altTable('Parcelas futuras por mês', ['Mês', 'Parcelas'], d.futureInstallments.map((x) => [mlabel(x.month), money(x.value)]))}` : emptyState('Nenhuma parcela futura.')}</section>
    </div>
    ${heat ? `<section class="card" aria-labelledby="h-heat"><h3 id="h-heat">Quando você gasta</h3><p class="sub">Gastos por dia da compra (últimas semanas desta fatura). Quanto mais forte a cor, maior o gasto do dia. Clique num dia.</p>${heat.html}${altTable('Gastos por dia da compra', ['Dia', 'Gastos'], heat.per.map(([k, v]) => [fdate(k), money(v)]))}</section>` : ''}
    <section class="card slim-alerts" aria-labelledby="h-sink"><div class="row-between"><h3 id="h-sink">Principais alertas</h3><a href="#/alertas">${nAll > 3 ? `Ver todos (${nAll})` : 'Ver alertas'}</a></div>
      ${tp.length ? `<ul class="alert-rows">${tp.map(alertRowHTML).join('')}</ul><p class="muted fine">Um gasto pode aparecer em mais de um alerta: não some os valores.</p>` : `<p class="muted fine">Nada grave neste mês.</p>`}</section>
  </div>`;
  // Só a seção do fluxo é redesenhada ao trocar o modo ou entre gráfico e tabela (a página não pisca).
  let asTable = false; const flowSec = $('#h-flow').closest('section');
  const drawFlow = () => {
    const box = $('#flowBody'); const pm = fmode === 'previsao', em = fmode === 'padrao'; const anyF = rows.some((r) => (r.previsao || 0) > 0);
    const noBal = rows.every((r) => r.saldoFinal === null || r.saldoFinal === undefined);
    box.innerHTML = `${pm && !anyF ? `<p class="notice-inline">${icon('info', 'sm')} Nenhuma previsão ativa que some neste período: "Com previsão" fica igual a "Só conhecido". Crie ou ative em <a href="#/previsoes">Previsões</a>.</p>` : ''}
      ${!pm && !em && !anyF && !noBal ? `<p class="notice-inline">${icon('info', 'sm')} <span>Nenhuma previsão ativa: o saldo acumulado abaixo só conta o que já é conhecido (<b>não inclui compras novas; o saldo real tende a ser menor</b>). <a href="#/previsoes">Criar previsões de gastos</a> para ver uma projeção mais realista.</span></p>` : ''}
      ${noBal ? `<p class="notice-inline">${icon('info', 'sm')} Sem saldo em conta informado: o saldo acumulado mostra "informe o saldo", nunca zero. <a href="#/saldo">Informar saldo</a>.</p>` : ''}
      <div id="flowLegend" class="${asTable ? 'hidden' : ''}">${legendWithNote(cur, fmode)}</div>
      <div id="flowChartBox" class="chart chart-scroll ${asTable ? 'hidden' : ''}"><div style="min-width:680px">${flowSVG(rows, d.month, fmode)}</div></div>
      <div id="flowTable" class="${asTable ? '' : 'hidden'}">${flowTableHTML(rows, fmode)}</div>
      ${em ? patternNotes(pat) : ''}
      ${pm ? '<p class="muted" style="margin-top:8px">Barras hachuradas = <b>previsão</b>: estimativa pelo seu padrão de compras (mediana dos últimos 12 meses de fatura fechada de cada cartão), não é lançamento. A soma dos popups continua igual ao número clicado.</p>' : ''}
      ${rows.some((f) => !f.hasIncome) ? '<p class="muted" style="margin-top:8px">Meses sem receita cadastrada não têm resultado do mês calculado.</p>' : ''}`;
    $('#flowChartBox').addEventListener('pointerover', (e) => { const h = e.target.closest && e.target.closest('.hit'); if (!h) return; const m = (h.dataset.drill || '').split(':')[1]; const r = rows.find((x) => x.month === m); if (r) $('#flowLegend').innerHTML = legendWithNote(r, fmode); });
    flowSec.querySelector('#flowToggle').textContent = asTable ? 'Ver como gráfico' : 'Ver como tabela'; flowSec.querySelector('#flowToggle').setAttribute('aria-pressed', String(asTable));
    wireTips();
  };
  drawFlow();
  $('#flowToggle').addEventListener('click', () => { asTable = !asTable; drawFlow(); });
  flowSec.querySelectorAll('[data-fmode]').forEach((b) => b.addEventListener('click', () => { fmode = b.dataset.fmode; setFlowMode(fmode); flowSec.querySelectorAll('[data-fmode]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.fmode === fmode))); drawFlow(); }));
  wireTips(); svgFlip($('svg[data-wf]'), 'wf'); enter(v);
}
