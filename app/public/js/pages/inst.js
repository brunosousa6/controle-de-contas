// Parcelas: contratos ativos (cartões) e cadastro manual de parcelamento.
import { S, $, esc, money, mlong, api, today } from '../util.js';
import { icon, logo, toast, emptyState } from '../ui.js';
import { instDrillKey } from '../drill-model.js';

const refresh = (keep) => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: !!keep } }));

export async function render() {
  const d = S.data; const v = $('#view'); const p = d.parcelas;
  const cards = (await api('/api/cards')).filter((c) => c.active);
  if (S.data !== d) return;
  const totalRest = p.reduce((a, c) => a + c.remainingValue, 0);
  v.innerHTML = `<div class="stack"><div class="grid g-kpi" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">
    <div class="card kpi"><div class="lab">Parcelamentos ativos</div><div class="val num">${p.length}</div><div class="hint">em ${esc(mlong(d.month))}${S.card ? ' (cartão filtrado)' : ''}</div></div>
    <div class="card kpi"><div class="lab">Ainda a pagar depois deste mês</div><div class="val num">${money(totalRest)}</div><div class="hint">soma das parcelas restantes (inclui projetadas)</div></div>
    <div class="card kpi"><div class="lab">Parcelas neste mês</div><div class="val num">${money(p.filter((c) => c.current).reduce((a, c) => a + c.amount, 0))}</div><div class="hint">já incluídas nos gastos</div></div></div>
  <section class="card"><h3>Parcelamentos</h3><p class="sub">Parcelas futuras são projetadas e substituídas pelo valor real quando a fatura chegar.</p><div class="tablewrap"><table class="stack-m"><thead><tr><th>Compra</th><th>Cartão</th><th>Parcela</th><th class="r">Valor</th><th class="r">Restantes</th><th class="r">Falta pagar</th></tr></thead><tbody>${p.map((c) => `<tr data-drill="${esc(instDrillKey(c))}" tabindex="0" aria-label="Ver detalhes de ${esc(c.name)}"><td class="first"><span class="cell-name">${logo(c.brand, c.name)}<span class="t"><b>${esc(c.name)}</b>${c.loan ? '<small>limite convertido em empréstimo</small>' : ''}</span></span></td><td data-l="Cartão">${esc(c.source)}</td><td data-l="Parcela">${c.current ? `${c.current}/${c.total}` : `—/${c.total}`}</td><td class="r num" data-l="Valor">${money(c.amount)}</td><td class="r num" data-l="Restantes">${c.remaining}</td><td class="r num" data-l="Falta pagar"><b>${money(c.remainingValue)}</b></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Sem parcelamentos.</td></tr>'}</tbody></table></div></section>
  <section class="card"><h3>Adicionar parcelamento manual</h3><p class="sub">Para uma compra que você viu no app do banco. Gera as parcelas restantes nos meses seguintes.</p>
  <form id="fInst" class="form"><label>Descrição<input name="descr" required maxlength="80"></label>
    <label>Cartão<select name="card_id"><option value="">Sem cartão</option>${cards.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
    <label>Valor da parcela (R$)<input name="amount" required inputmode="decimal"></label>
    <label>Parcela atual<input name="n" type="number" min="1" required></label>
    <label>Total de parcelas<input name="total" type="number" min="1" max="60" required></label>
    <label>Data da compra<input name="date" type="date" required value="${today()}"></label>
    <label>Fatura da parcela atual vence em (opcional)<input name="month" type="month"></label>
    <div class="err" id="instErr" role="alert" style="grid-column:1/-1"></div><button class="btn primary" type="submit">${icon('plus', 'sm')} Adicionar</button></form></section></div>`;
  $('#fInst').addEventListener('submit', async (e) => { e.preventDefault(); $('#instErr').textContent = ''; const f = Object.fromEntries(new FormData(e.target)); f.card_id = f.card_id || null; if (!f.month) delete f.month;
    try { await api('/api/installments', { method: 'POST', body: f }); toast('Parcelamento adicionado'); refresh(); } catch (er) { $('#instErr').textContent = er.message; } });
}
