// Alertas. A ORDEM vem do servidor (insights.rankInsights) e o cliente só a respeita: saldo negativo projetado primeiro; depois crítico e atenção juntos
// pelo impacto em R$ por mês (um alerta de R$ 109 nunca fica acima de um de R$ 1.000); depois informativos. Nada aqui reordena por severidade.
import { S, esc, money, mlong, loadInsights, fresh } from '../util.js';
import { icon, SEV, emptyState } from '../ui.js';
import { key } from '../drill-model.js';

const NOTICES = new Set(['sem-receita', 'so-projecao']); // avisos de contexto: viram faixa, não entram no ranking
export const ranked = (list) => list.filter((i) => !NOTICES.has(i.id) && i.severity !== 'good');
export const top3 = (list) => ranked(list).slice(0, 3);
export const notices = (list) => list.filter((i) => NOTICES.has(i.id));

export const OVERLAP_NOTE = 'Os alertas podem contar a mesma compra mais de uma vez (por exemplo, um pedido pequeno de delivery entra em "Delivery" e em "Gastos pequenos"). Não some os valores dos alertas.';
export const overlapHTML = () => `<p class="overlap">${icon('info', 'sm')}<span>${esc(OVERLAP_NOTE)}</span></p>`;

function impactHTML(i) {
  if (i.oneOff && i.impactMonthly > 0) return `<span class="impact num">${money(i.impactMonthly)} <small>faltando, valor único (não é mensal)</small></span>`;
  if (i.impactMonthly > 0 || i.impactYearly > 0) return `<span class="impact num">${money(i.impactMonthly)}<small>/mês</small> · ${money(i.impactYearly)}<small>/ano</small></span>`;
  return `<span class="badge">${i.id === 'duplicada' ? 'Só verifique' : 'Sem valor estimado'}</span>`;
}

// Versão compacta (Visão geral): uma linha por alerta, a linha inteira abre o detalhe. A página de alertas continua com alertHTML completo.
function impactShort(i) {
  if (i.oneOff && i.impactMonthly > 0) return `${money(i.impactMonthly)} <small>faltando</small>`;
  if (i.impactMonthly > 0) return `${money(i.impactMonthly)}<small>/mês</small>`;
  return `<small>${i.id === 'duplicada' ? 'verificar' : '—'}</small>`;
}
export function alertRowHTML(i) {
  const sv = SEV[i.severity] || SEV.info;
  return `<li><button type="button" class="alert-row ${esc(i.severity)}" data-drill="${esc(key('alert', i.id))}" aria-label="${esc(sv.label)}: ${esc(i.title)}. Ver detalhes">
    <span class="dot" aria-hidden="true"></span><span class="t" title="${esc(i.title)}">${esc(i.title)}</span><span class="v num">${impactShort(i)}</span>${icon('right', 'sm')}</button></li>`;
}

export function alertHTML(i, { full = false, n = 0 } = {}) {
  const sv = SEV[i.severity] || SEV.info; const nEv = (i.evidence || []).length;
  return `<article class="alert ${esc(i.severity)} rise" style="--i:${Math.min(n, 10)}" data-id="${esc(i.id)}">
    <div class="meta"><span class="sev ${esc(i.severity)}">${icon(sv.ic, 'sm')}${sv.label}</span>${impactHTML(i)}</div>
    <h4>${esc(i.title)}</h4>
    ${full && i.detail ? `<p class="detail">${esc(i.detail)}</p>` : ''}
    ${i.action ? `<p class="action"><b>O que fazer:</b> ${esc(i.action)}</p>` : ''}
    <div><button class="btn sm" type="button" data-drill="${esc(key('alert', i.id))}" aria-label="Ver detalhes do alerta: ${esc(i.title)}">${icon('list', 'sm')} Ver detalhes${nEv ? ` (${nEv})` : ''}</button></div></article>`;
}

export function noticeHTML(i) {
  return `<div class="notice ${i.id === 'so-projecao' ? 'warn' : ''}">${icon('info')}<div><b>${esc(i.title)}.</b> ${esc(i.detail)}${i.id === 'sem-receita' ? ' <a href="#/receitas">Cadastrar receita</a>' : ''}</div></div>`;
}

export async function render() {
  const v = document.getElementById('view');
  const d0 = S.data; const r = await loadInsights(); if (!fresh(d0)) return; const list = r.insights || [];
  const rk = ranked(list); const good = list.filter((i) => i.severity === 'good');
  const urgent = rk.filter((i) => i.id === 'saldo-negativo' || i.severity === 'critical' || i.severity === 'warning'); const info = rk.filter((i) => !urgent.includes(i));
  let n = 0;
  v.innerHTML = `<div class="stack">
    ${notices(list).map(noticeHTML).join('')}
    <div class="card"><div class="row-between"><div><h3>Alertas de ${esc(mlong(S.month))}</h3><p class="sub">Saldo em conta negativo vem primeiro; depois, críticos e de atenção ordenados pelo impacto em R$ por mês. Os valores informam o tamanho do problema; confira tudo no app do banco antes de agir.</p></div>
      <div class="muted">${rk.length ? `${rk.length} alerta(s)` : ''}</div></div>${overlapHTML()}</div>
    ${urgent.length ? `<section class="stack" aria-label="Pedem atenção"><h3 style="display:flex;gap:8px;align-items:center">Pedem atenção <span class="muted" style="font-weight:500">${urgent.length}</span></h3><div class="alerts">${urgent.map((i) => alertHTML(i, { full: true, n: n++ })).join('')}</div></section>` : ''}
    ${info.length ? `<section class="stack" aria-label="Para acompanhar"><h3 style="display:flex;gap:8px;align-items:center">Para acompanhar <span class="muted" style="font-weight:500">${info.length}</span></h3><div class="alerts">${info.map((i) => alertHTML(i, { full: true, n: n++ })).join('')}</div></section>` : ''}
    ${good.length ? `<section class="alerts">${good.map((i) => alertHTML(i, { full: true, n: n++ })).join('')}</section>` : ''}
    ${!rk.length && !good.length ? `<div class="card">${emptyState('Nenhum alerta para este mês.')}</div>` : ''}
    </div>`;
}
