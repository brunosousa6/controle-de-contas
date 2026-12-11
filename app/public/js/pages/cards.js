// Cartões: grupos de limite (cada grupo conta uma vez), cartões visuais, criar/editar/arquivar e detalhe com categorias, parcelas e lançamentos.
import { S, $, $$, esc, money, mlong, fdate, fshort, MNL, api, num, today } from '../util.js';
import { icon, logo, toast, fail, formModal, confirmModal, barList, emptyState, textOn } from '../ui.js';
import { invoiceBadge, invoiceTotalText, meterHTML, poolText, creditHTML } from '../cardparts.js';
import { txTableHTML } from './tx.js';
import { limitRing } from '../svgcharts.js';
import { enter } from '../motion.js';
import { key } from '../drill-model.js';

const refresh = (keep) => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: !!keep } }));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const val = (f, k) => String(f.get(k) ?? '').trim();

// ---------- formulários ----------
function cardForm(c, groups) {
  const own = !c || !c.limit_group_id;
  return `<div class="form">
    <label>Nome<input name="name" required maxlength="60" value="${esc(c ? c.name : '')}"></label>
    <label>Emissor<input name="issuer" maxlength="60" value="${esc(c ? c.issuer : '')}" placeholder="Banco do Brasil"></label>
    <label>Bandeira<input name="brand" maxlength="40" list="brands" value="${esc(c ? c.brand : '')}"><datalist id="brands"><option>Visa</option><option>Mastercard</option><option>Elo</option><option>Amex</option></datalist></label>
    <label>Final (4 dígitos)<input name="last4" inputmode="numeric" pattern="\\d{4}" maxlength="4" value="${esc(c ? c.last4 : '')}" aria-describedby="h-l4"><span class="help" id="h-l4">Só os 4 últimos dígitos. Nunca digite o número completo.</span></label>
    <label>Dia de fechamento<input name="closing_day" type="number" min="1" max="31" value="${c && c.closing_day ? c.closing_day : ''}" placeholder="não informado"></label>
    <label>Dia de vencimento<input name="due_day" type="number" min="1" max="31" value="${c && c.due_day ? c.due_day : ''}" placeholder="não informado"></label>
    <label>Cor<input name="color" type="color" value="${esc(c ? c.color : '#1b64be')}"></label>
    <label>Grupo de limite<select name="limit_group_id" id="fGroup"><option value="">Limite próprio deste cartão</option>${groups.map((g) => `<option value="${g.id}" ${c && c.limit_group_id === g.id ? 'selected' : ''}>${esc(g.name)} (limite compartilhado)</option>`).join('')}</select></label>
    <label class="own">Limite próprio (R$)<input name="limit_value" inputmode="decimal" value="${c && c.limit_value != null ? esc(String(c.limit_value).replace('.', ',')) : ''}" placeholder="não informado"></label>
    <label class="own">Usado informado (R$)<input name="used_reported" inputmode="decimal" value="${c && c.used_reported != null ? esc(String(c.used_reported).replace('.', ',')) : ''}" placeholder="opcional"></label>
    <label class="own">Data da posição<input name="reported_at" type="date" value="${esc(c && c.reported_at ? c.reported_at : '')}"></label>
    <label class="wide">Palavras para reconhecer o arquivo<input name="match" maxlength="200" value="${esc(c ? c.match : '')}" placeholder="acct:1234, NOME DO ARQUIVO"><span class="help">Separe por vírgula. Use acct:NNNN com os 4 finais da conta do OFX.</span></label>
    <label class="wide">Observação<input name="note" maxlength="200" value="${esc(c ? c.note || '' : '')}" placeholder="ex.: sem anuidade; uso raro"></label>
  </div><p class="help">Fechamento e vencimento podem ficar vazios; o app aprende o vencimento ao importar uma fatura fechada. ${own ? '' : ''}</p>`;
}
function wireOwn(dlg) {
  const sel = dlg.querySelector('#fGroup'); const sync = () => dlg.querySelectorAll('.own').forEach((e) => e.classList.toggle('hidden', !!sel.value));
  sel.addEventListener('change', sync); sync();
}
function cardBody(f) {
  const b = { name: val(f, 'name'), issuer: val(f, 'issuer'), brand: val(f, 'brand'), last4: val(f, 'last4'), color: val(f, 'color'), match: val(f, 'match'), note: val(f, 'note'),
    closing_day: val(f, 'closing_day') || null, due_day: val(f, 'due_day') || null, limit_group_id: val(f, 'limit_group_id') || null };
  if (b.limit_group_id) { b.limit_value = null; b.used_reported = null; b.reported_at = null; }
  else { b.limit_value = val(f, 'limit_value') || null; b.used_reported = val(f, 'used_reported') || null; if (b.used_reported && val(f, 'reported_at')) b.reported_at = val(f, 'reported_at'); }
  if (!b.match) delete b.match;
  return b;
}
export async function editCard(card, focus) {
  const groups = await api('/api/limit-groups');
  const ok = await formModal({ title: card ? `Editar ${card.name}` : 'Novo cartão', body: cardForm(card, groups), submitLabel: card ? 'Salvar' : 'Criar cartão',
    onMount: (dlg) => { wireOwn(dlg); if (focus) { const e = dlg.querySelector(`[name=${focus}]`); if (e && !e.closest('.hidden')) e.focus(); } },
    onSubmit: async (f) => { const b = cardBody(f); if (card) await api('/api/cards/' + card.id, { method: 'PUT', body: b }); else await api('/api/cards', { method: 'POST', body: b }); } });
  if (ok) { toast(card ? 'Cartão atualizado' : 'Cartão criado'); refresh(); }
}
export async function editGroup(g) {
  const ok = await formModal({ title: g ? `Editar grupo ${g.name}` : 'Novo grupo de limite', intro: 'Um limite compartilhado por vários cartões. Ele conta uma vez nos totais.',
    body: `<div class="form"><label>Nome<input name="name" required maxlength="60" value="${esc(g ? g.name : '')}"></label>
      <label>Limite total (R$)<input name="limit_value" required inputmode="decimal" value="${g ? esc(String(g.limit_value).replace('.', ',')) : ''}"></label>
      <label>Usado informado (R$)<input name="used_reported" inputmode="decimal" value="${g && g.used_reported != null ? esc(String(g.used_reported).replace('.', ',')) : ''}" placeholder="opcional"></label>
      <label>Data da posição<input name="reported_at" type="date" value="${esc(g && g.reported_at ? g.reported_at : '')}"></label></div>
      <fieldset class="ext"><legend>Parte usada fora dos seus cartões (opcional)</legend>
        <div class="form"><label>Valor (R$)<input name="external_used" inputmode="decimal" value="${g && g.external_used != null ? esc(String(g.external_used).replace('.', ',')) : ''}" placeholder="0,00"></label>
        <label>Descrição<input name="external_note" maxlength="60" value="${esc(g && g.external_note ? g.external_note : '')}" placeholder="Cartão da conta conjunta"></label></div>
        <p class="help">Quando outro cartão (por exemplo da conta conjunta) usa o mesmo limite. Este valor só explica o usado total: não entra em gastos, fluxo, parcelas, dívidas nem alertas.</p>
        ${g ? `<label class="check"><input type="checkbox" name="recalc_external"> Recalcular essa parte a partir do usado informado (usado menos o que seus cartões explicam)</label>` : ''}
      </fieldset>
      <p class="help">Para escolher quais cartões usam o grupo, edite o cartão e selecione o grupo. Se você mudar o usado informado e não recalcular, o app avisa que há uma nova posição a conferir.</p>`,
    onSubmit: async (f) => {
      const b = { name: val(f, 'name'), limit_value: val(f, 'limit_value'), used_reported: val(f, 'used_reported') || null, external_note: val(f, 'external_note') };
      if (b.used_reported && val(f, 'reported_at')) b.reported_at = val(f, 'reported_at');
      const was = g && g.external_used != null ? String(g.external_used).replace('.', ',') : '';
      if (!g || val(f, 'external_used') !== was) b.external_used = val(f, 'external_used') || null; // só envia se mudou: enviar confirma a posição
      if (f.get('recalc_external') === 'on') b.recalc_external = true;
      if (g) await api('/api/limit-groups/' + g.id, { method: 'PUT', body: b }); else await api('/api/limit-groups', { method: 'POST', body: b });
    } });
  if (ok) { toast(g ? 'Grupo atualizado' : 'Grupo criado'); refresh(); }
}
async function archive(c) {
  const ok = await confirmModal({ title: `Arquivar ${c.name}?`, message: `Se o cartão tiver lançamentos ele é <b>arquivado</b> (os lançamentos ficam); sem lançamentos é apagado. Você pode reativar depois.`, confirmLabel: 'Arquivar', danger: true });
  if (!ok) return;
  try { const r = await api('/api/cards/' + c.id, { method: 'DELETE' }); toast(r.archived ? 'Cartão arquivado' : 'Cartão apagado'); if (location.hash !== '#/cartoes') location.hash = '#/cartoes'; else refresh(); } catch (e) { fail(e); }
}
async function removeGroup(g) {
  const ok = await confirmModal({ title: `Excluir o grupo ${g.name}?`, message: 'Os cartões do grupo ficam sem limite informado (você pode informar o limite de cada um).', confirmLabel: 'Excluir grupo', danger: true });
  if (!ok) return;
  try { await api('/api/limit-groups/' + g.id, { method: 'DELETE' }); toast('Grupo excluído'); refresh(); } catch (e) { fail(e); }
}

// ---------- pagamentos da fatura (G5) ----------
// Compras e créditos vêm dos lançamentos importados; pagamentos e restante são calculados pelo app (restante = obrigação − pagamentos aplicados). O gasto do mês não muda com pagamento.
const PAY_ORIGIN = { extrato: 'extrato da conta', fatura_pdf: 'fatura (PDF)', fatura_ofx: 'fatura (OFX)', fatura_csv: 'fatura (CSV)', manual: 'informado por você' };
const PAY_STATE = { aplicado: ['good', 'aplicado'], sugerido: ['warn', 'sugestão'], nao_alocado: ['warn', 'não alocado'], revertido: ['', 'desfeito'] };
// T11: um pagamento visto em várias fontes é UM pagamento. "Desvincular" tira só a confirmação de uma fonte; "Desfazer pagamento" é a ação financeira (prévia + confirmação).
const reviewLabel = (r) => (String(r || '').startsWith('divergente') ? 'fontes divergentes: confira' : r === 'sem_fonte' ? 'sem fonte válida: confirme ou desfaça' : 'em revisão');
export function payStatusBadges(m) {
  const p = m && m.payment; if (!p || m.invoiceStatus === 'sem-dados') return '';
  const items = p.items || []; const out = [];
  if (p.status === 'quitada') out.push('<span class="badge good">Quitada</span>');
  else if (p.status === 'parcial') out.push('<span class="badge warn">Parcialmente paga</span>');
  else if (p.status === 'em_aberto') out.push('<span class="badge">Em aberto</span>');
  if (p.excess > 0) out.push(`<span class="badge warn" title="Os pagamentos aplicados passam do valor da fatura em ${esc(money(p.excess))}.">Excesso a conferir</span>`);
  if (items.some((i) => i.status === 'sugerido')) out.push('<span class="badge warn">Sugestão a confirmar</span>');
  return out.join(' ');
}
export function payBreakdownHTML(m) {
  const p = m && m.payment; if (!p || m.invoiceStatus === 'sem-dados') return '';
  const credits = (m.refunds || 0) + (m.creditUsed || 0);
  return `<div class="kv pay-kv" style="margin:0"><div><div class="k">Compras</div><div class="v num">${money(m.purchases || 0)}</div></div>
    <div><div class="k">Créditos/estornos</div><div class="v num">${money(credits)}</div></div>
    <div><div class="k">Pagamentos/adiantamentos</div><div class="v num">${money(p.applied || 0)}</div></div>
    <div><div class="k">Saldo restante</div><div class="v num">${money(p.residual || 0)}</div></div></div>
    <p class="muted" style="margin:4px 0 0;font-size:12px">Compras e créditos: somados dos lançamentos importados. Pagamentos e saldo restante: calculado pelo app.</p>`;
}
function paySourcesHTML(i) {
  const refs = i.refs || []; if (!refs.length) return '';
  return `<ul class="pay-sources" style="margin:4px 0 0;padding-left:18px;font-size:13px">${refs.map((r) => {
    const label = PAY_ORIGIN[r.source_type] || r.source_type;
    return `<li><span${r.valid ? '' : ' style="opacity:.6;text-decoration:line-through"'}>${esc(label)}</span>${r.valid ? '' : ` <span class="badge">desvinculada${r.unlinkedAt ? ` em ${esc(fdate(String(r.unlinkedAt).slice(0, 10)))}` : ''}</span>`}`
      + `${r.valid && r.source_type !== 'manual' && i.status !== 'revertido' ? ` <button class="btn sm" type="button" data-pay-unlink="${esc(i.id)}" data-ref="${esc(r.id)}" title="Remove só a confirmação desta fonte; o pagamento continua se houver outra fonte válida.">Desvincular</button>` : ''}</li>`; }).join('')}</ul>`;
}
function payItemsHTML(items) {
  if (!items.length) return '<p class="muted">Nenhum pagamento registrado nesta fatura.</p>';
  return `<ul class="rule-list">${items.map((i) => { const st = i.reviewReason ? ['warn', 'em revisão'] : (PAY_STATE[i.status] || ['', i.status]);
    const merged = i.status === 'revertido' && String(i.reverseReason || '').startsWith('mesma operação');
    return `<li${i.status === 'revertido' ? ' style="opacity:.6"' : ''}><span><b>${esc(fdate(i.date))}</b> · <span class="num">${esc(money(i.amount))}</span> · ${esc(PAY_ORIGIN[i.origin] || i.origin || 'origem desconhecida')} <span class="badge ${st[0]}">${esc(st[1])}</span>${i.note ? ` <small class="muted">${esc(i.note)}</small>` : ''}${i.reviewReason ? ` <small class="muted">${esc(reviewLabel(i.reviewReason))}</small>` : ''}${i.status === 'revertido' && i.reversedAt ? ` <small class="muted">desfeito em ${esc(fdate(String(i.reversedAt).slice(0, 10)))}</small>` : ''}${paySourcesHTML(i)}</span>
      <span class="actions">${i.status === 'aplicado' ? `<button class="btn sm" type="button" data-pay-undo="${esc(i.id)}">Desfazer pagamento</button>` : ''}${i.status === 'sugerido' ? `<button class="btn sm primary" type="button" data-pay-alloc="${esc(i.id)}"${i.reviewReason ? ' data-ack="1"' : ''}>Confirmar nesta fatura</button>` : ''}${i.status === 'revertido' && !merged ? `<button class="btn sm" type="button" data-pay-react="${esc(i.id)}">Reativar</button>` : ''}${i.status !== 'revertido' && i.mergeCandidate && i.mergeCandidate.sameCard ? `<button class="btn sm" type="button" data-pay-merge="${esc(i.id)}" data-into="${esc(i.mergeCandidate.into)}" title="Parece a mesma operação do pagamento #${esc(i.mergeCandidate.into)}">Mesclar com #${esc(i.mergeCandidate.into)}</button>` : ''}</span></li>`; }).join('')}</ul>`;
}
// Prévia do "Desfazer pagamento": fatura antes/depois e efeito no fluxo (centavos vindos da API).
const cents = (c) => money((c || 0) / 100);
function undoPreviewHTML(pv) {
  if (!pv.impact) return `<p>${esc(pv.message || '')}</p>`;
  const b = pv.invoice.before; const a = pv.invoice.after; const row = (k, x, y) => `<tr><th scope="row" style="text-align:left">${k}</th><td class="num">${esc(cents(x))}</td><td class="num">${esc(cents(y))}</td></tr>`;
  const ev = pv.cashflow;
  return `<table class="tbl" style="width:100%"><thead><tr><th></th><th scope="col">Antes</th><th scope="col">Depois</th></tr></thead><tbody>${row('Valor da fatura', b.grossCents, a.grossCents)}${row('Pagamentos aplicados', b.appliedCents, a.appliedCents)}${row('Saldo restante', b.remainingCents, a.remainingCents)}${row('Excesso a conferir', b.excessCents, a.excessCents)}</tbody></table>
    <p style="margin:8px 0 0"><b>Fluxo de caixa:</b> a saída de ${esc(cents(-ev.removedEvent.amountCents))} em ${esc(fdate(ev.removedEvent.date))} deixa de existir${ev.removedEvent.accountId ? ` (conta nº ${esc(ev.removedEvent.accountId)})` : ''}; o vencimento${ev.invoiceEvent.date ? ` de ${esc(fdate(ev.invoiceEvent.date))}` : ''} passa de ${esc(cents(-ev.invoiceEvent.beforeCents))} para ${esc(cents(-ev.invoiceEvent.afterCents))}.</p>
    <p class="muted" style="margin:6px 0 0">${pv.refs.filter((r) => r.valid).length} fonte(s) ficam no histórico. ${esc(pv.tombstone)}</p>`;
}
function paymentSection(m, cardId, month) {
  return `<section class="card" aria-labelledby="h-pay"><h3 id="h-pay">Pagamentos da fatura de ${esc(mlong(month))}</h3>
    <div style="margin:6px 0">${payStatusBadges(m)}</div>${payBreakdownHTML(m)}
    <div id="payItems" style="margin-top:12px">${payItemsHTML((m.payment && m.payment.items) || [])}</div>
    <form id="payForm" class="form" style="margin-top:12px"><label>Valor (R$)<input name="amount" required inputmode="decimal" placeholder="0,00"></label>
      <label>Data<input name="date" type="date" required value="${esc(today())}"></label>
      <label class="wide">Observação<input name="note" maxlength="200" placeholder="opcional"></label>
      <div class="wide"><button class="btn primary" type="submit">Registrar pagamento/adiantamento</button> <span class="err" role="alert" id="payErr"></span></div></form>
    <p class="help">O pagamento reduz só o saldo restante; o gasto do mês não muda. Cada pagamento pode ter várias fontes (extrato, fatura do cartão): Desvincular tira só a confirmação de uma fonte; Desfazer pagamento desfaz o pagamento (com prévia e confirmação) sem apagar o histórico.</p></section>`;
}
function wirePayments(v, cardId, month) {
  const post = (id, act, body) => api(`/api/invoice-payments/${id}/${act}`, { method: 'POST', body });
  const undo = async (id) => {
    const pv = (await api(`/api/invoice-payments/${id}/undo-preview`)).preview;
    const done = await formModal({ title: 'Desfazer este pagamento?', intro: 'Veja o que muda antes de confirmar. Nada é apagado: o pagamento fica no histórico como desfeito e reimportar o extrato ou a fatura não o reativa.',
      body: `${undoPreviewHTML(pv)}<div class="form" style="margin-top:8px"><label class="wide">Motivo (opcional)<input name="reason" maxlength="200"></label></div>`, submitLabel: 'Desfazer pagamento', danger: true,
      onSubmit: async (f) => { await post(id, 'undo', { confirm: true, reason: val(f, 'reason') || 'desfeito pelo usuário' }); } });
    if (done) { toast('Pagamento desfeito'); refresh(true); }
  };
  // Mesclar (T11): prévia em texto e confirmação in-page; o item fica desfeito (conta uma vez só) e as fontes passam para o destino.
  const mergeInto = async (id, into, warn = '') => {
    const done = await formModal({ title: `Mesclar o pagamento #${id} com #${into}?`, intro: `${warn ? esc(warn) + ' ' : ''}Use quando for a mesma operação vista em duas fontes: ela conta uma vez só. O pagamento #${id} fica desfeito (continua no histórico e não conta no saldo da fatura) e as fontes dele passam para o #${into}.`,
      body: '<p class="muted">Se forem pagamentos diferentes, cancele: eles continuam separados.</p>', submitLabel: `Mesclar com #${into}`, danger: true,
      onSubmit: async () => { await post(id, 'merge', { into: +into, confirm: true }); } });
    if (done) toast(`Pagamento #${id} mesclado com #${into}`);
  };
  const wire = (root) => {
    $$('[data-pay-merge]', root).forEach((b) => b.addEventListener('click', async () => { try { await mergeInto(b.dataset.payMerge, b.dataset.into); refresh(true); } catch (e) { fail(e); } }));
    $$('[data-pay-undo]', root).forEach((b) => b.addEventListener('click', () => undo(b.dataset.payUndo).catch(fail)));
    $$('[data-pay-unlink]', root).forEach((b) => b.addEventListener('click', async () => {
      const ok = await confirmModal({ title: 'Desvincular esta fonte?', message: 'Só a confirmação desta fonte é removida e fica no histórico. O pagamento continua aplicado se houver outra fonte válida; se esta for a última, ele vai para revisão e deixa de contar até você decidir.', confirmLabel: 'Desvincular', danger: true });
      if (!ok) return; b.disabled = true;
      try { const r = await post(b.dataset.payUnlink, `refs/${b.dataset.ref}/unlink`, {}); toast(r.review ? 'Fonte desvinculada: pagamento em revisão' : 'Fonte desvinculada'); refresh(true); } catch (e) { b.disabled = false; fail(e); }
    }));
    $$('[data-pay-react]', root).forEach((b) => b.addEventListener('click', async () => {
      const ok = await confirmModal({ title: 'Reativar este pagamento?', message: 'O pagamento volta a abater o saldo restante da fatura.', confirmLabel: 'Reativar' }); if (!ok) return;
      b.disabled = true; try { await post(b.dataset.payReact, 'reactivate', { confirm: true }); toast('Pagamento reativado'); refresh(true); } catch (e) { b.disabled = false; fail(e); }
    }));
    $$('[data-pay-alloc]', root).forEach((b) => b.addEventListener('click', async () => { b.disabled = true; try { const r = await post(b.dataset.payAlloc, 'allocate', { card_id: +cardId, month, acknowledge: b.dataset.ack === '1' }); toast('Pagamento confirmado nesta fatura'); if (r.warning) { const mc = r.merge_candidate && r.merge_candidate.sameCard ? r.merge_candidate.into : null; if (mc) await mergeInto(b.dataset.payAlloc, mc, r.warning); else await confirmModal({ title: 'Atenção', message: esc(r.warning), confirmLabel: 'Entendi' }); } refresh(true); } catch (e) { b.disabled = false; fail(e); } }));
  };
  wire(v);
  // o resumo só traz o tipo das fontes; a lista completa (com cada fonte e se está válida) troca a lista simples e religa os botões
  const box = $('#payItems', v);
  if (box) api(`/api/invoice-payments?card_id=${encodeURIComponent(cardId)}&month=${encodeURIComponent(month)}`).then((r) => {
    if (!r || !Array.isArray(r.items) || !box.isConnected) return; box.innerHTML = payItemsHTML(r.items); wire(box);
  }).catch(() => {});
  const form = $('#payForm', v); if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); const f = new FormData(form); const err = $('#payErr', v); err.textContent = '';
    const amount = num(f.get('amount')); if (!(amount > 0)) { err.textContent = 'Informe um valor maior que zero.'; return; }
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    try { await api('/api/invoice-payments', { method: 'POST', body: { card_id: +cardId, month, amount, date: val(f, 'date'), note: val(f, 'note') } }); toast('Pagamento registrado'); refresh(true); }
    catch (er) { btn.disabled = false; err.textContent = er.message || 'Erro'; }
  });
}

// ---------- limites ----------
function poolTile(p) {
  const rc = p.reconciliation;
  const rcText = !rc ? '' : rc.status === 'confere' ? `<span class="badge good">confere com os extratos${p.external ? ' e a conta conjunta' : ''}</span>` : rc.status === 'nova-posicao' ? `<a class="badge warn" href="#/alertas" style="text-decoration:none">nova posição: confira a parte da conta conjunta</a>` : rc.status === 'faltam-extratos' ? `<a class="badge warn" href="#/alertas" style="text-decoration:none">${money(rc.diff)} do usado não aparecem nos extratos</a>` : `<span class="badge">extratos somam mais que o informado</span>`;
  return `<div class="card"><div class="row-between"><h3>${esc(p.name)}</h3><span class="tag">${p.kind === 'group' ? 'limite compartilhado' : 'limite próprio'}</span></div>
    <div class="kv" style="margin:10px 0"><div><div class="k">Limite</div><div class="v num">${money(p.limit)}</div></div><div><div class="k">Usado ${p.usedBasis === 'informado' ? `(informado em ${esc(fdate(p.reportedAt))})` : '(estimado)'}</div><div class="v num">${money(p.usedValue)}</div></div><div><div class="k">Livre</div><div class="v num">${money(p.free)}</div></div></div>
    ${meterHTML(p)}<p class="muted" style="margin-top:6px">${esc(p.usedPct === null ? '' : `${String(p.usedPct).replace('.', ',')}% do limite`)}${p.usedBasis === 'estimado' ? ' · estimado pelas faturas e parcelas conhecidas, sem usado informado' : ''}${p.kind === 'group' ? ` · cartões: ${esc(p.cards.map((c) => c.name).join(', '))}` : ''}</p>
    ${p.usedSplit && p.external.needsReview ? `<p class="muted" style="margin-top:6px;font-size:13px">O usado informado mudou para <b class="num">${money(p.usedSplit.total)}</b>. A parte de ${esc(p.external.note.toLowerCase())} guardada (<b class="num">${money(p.external.value)}</b>) foi calculada com o usado de ${money(p.external.calculatedWith)}; edite o grupo para recalcular ou ajustar.</p>` : p.usedSplit && Math.abs(p.usedSplit.total - p.usedSplit.yours - p.usedSplit.external) > 0.5 ? `<p class="muted" style="margin-top:6px;font-size:13px">Usado total <b class="num">${money(p.usedSplit.total)}</b>; seus cartões (extratos) <b class="num">${money(p.usedSplit.yours)}</b>; ${esc(p.external.note.toLowerCase())} informado <b class="num">${money(p.usedSplit.external)}</b> (não entra em gastos, fluxo nem dívidas). Os dois não fecham com o usado: diferença de <b class="num">${money(p.reconciliation.diff)}</b>.</p>` : p.usedSplit ? `<p class="muted" style="margin-top:6px;font-size:13px">Usado total <b class="num">${money(p.usedSplit.total)}</b> = seus cartões <b class="num">${money(p.usedSplit.yours)}</b> + ${esc(p.external.note.toLowerCase())} <b class="num">${money(p.usedSplit.external)}</b> (valor informado por você; não entra em gastos, fluxo nem dívidas).</p>` : ''}
    <div class="row-between" style="margin-top:8px">${rcText || '<span></span>'}<span style="display:flex;gap:8px"><button class="btn sm" type="button" data-pool-edit="${esc(p.key)}">${icon('edit', 'sm')} Editar</button>${p.kind === 'group' ? `<button class="btn sm danger" type="button" data-pool-del="${p.id}">${icon('trash', 'sm')} Excluir grupo</button>` : ''}</span></div></div>`;
}

// ---------- página: lista ----------
export async function renderList() {
  const v = $('#view'); const d = S.data;
  const [cards, groups] = await Promise.all([api('/api/cards'), api('/api/limit-groups')]);
  if (S.data !== d) return; // troca rápida de mês: esta resposta já não vale
  const byId = new Map(d.byCard.filter((c) => c.id !== null).map((c) => [c.id, c]));
  const act = cards.filter((c) => c.active), off = cards.filter((c) => !c.active);
  const lim = d.limits.totals; const pools = d.limits.pools;
  const face = (c) => {
    const m0 = byId.get(c.id) || { total: 0, invoiceStatus: 'sem-dados', open: false, installments: 0, dueDate: null };
    const adv = m0.paid && m0.next; // fatura do mês já paga: mostra a próxima em aberto e deixa uma linha com a paga
    const m = adv ? { ...m0, ...m0.next, paid: null } : m0; const fm = adv ? m0.next.month : d.month;
    const fg = textOn(c.color);
    const due = m.dueDate ? `vence ${fdate(m.dueDate)}` : c.due_day ? `vence dia ${c.due_day}` : 'vencimento não informado';
    const lp = c.limitPool;
    return `<article class="cc${c.active ? '' : ' off'}"><div class="cc-face${lp && lp.limit ? ' has-ring' : ''}" style="--cc:${esc(c.color)};--cct:${fg}">
      <div class="top2"><span style="display:flex;gap:6px">${logo(c.issuerBrand, c.issuer || c.name, 'lg')}${c.networkBrand ? logo(c.networkBrand, c.brand, 'lg') : ''}</span><span class="digits num">${c.last4 ? `•••• ${esc(c.last4)}` : 'sem final'}</span></div>
      <div class="chip" aria-hidden="true"></div>
      <h3>${c.active ? `<a href="#/cartoes/${c.id}">${esc(c.name)}</a>` : esc(c.name)}</h3>
      <div><div class="small">Fatura de ${esc(mlong(fm))}</div><div class="amt num${m.invoiceStatus === 'sem-dados' ? ' txt' : ''}">${invoiceTotalText(m)}</div></div>
      <div class="small">${due} ${c.closing_day ? `· fecha dia ${c.closing_day}` : '· fechamento não informado'}</div>${lp && lp.limit ? limitRing(lp.usedPct, lp.usedPct >= 90) : ''}</div>
      <div class="cc-body">
        <div>${invoiceBadge(m)} ${c.active ? '' : '<span class="badge">arquivado</span>'}</div>
        ${creditHTML(c.credit || m.credit) ? `<div>${creditHTML(c.credit || m.credit)}</div>` : ''}
        ${lp && lp.limit ? `<div>${meterHTML(lp)}<p class="muted" style="margin-top:4px;font-size:13px">${esc(poolText(lp))}${lp.shared ? ` · compartilhado: ${esc(lp.name)}` : ''}</p></div>` : `<div><button class="link" type="button" data-limit="${c.id}">informar limite</button> <span class="muted">(limite não informado)</span></div>`}
        ${adv ? `<div class="muted" style="font-size:13px">${esc(cap(MNL[+d.month.slice(5) - 1]))} paga em ${esc(fshort(m0.paid.date))} · <span class="num">${money(m0.total)}</span></div>` : ''}
        ${!adv && m.payment && m.invoiceStatus !== 'sem-dados' ? `<div>${payStatusBadges(m)}</div><div>${payBreakdownHTML(m)}</div>` : ''}
        ${m.installments ? `<div class="muted">Parcelado no mês: <b class="num">${money(m.installments)}</b></div>` : ''}
        ${c.note ? `<div class="muted" style="font-size:13px">${esc(c.note)}</div>` : ''}
        <div class="cc-actions">${c.active ? `<a class="btn sm" href="#/cartoes/${c.id}">Detalhes e pagamentos</a><button class="btn sm" type="button" data-edit="${c.id}">${icon('edit', 'sm')} Editar</button><button class="btn sm danger" type="button" data-arch="${c.id}">${icon('archive', 'sm')} Arquivar</button>`
    : `<button class="btn sm" type="button" data-react="${c.id}">Reativar</button>`}</div></div></article>`;
  };
  v.innerHTML = `<div class="stack">
    <div class="row-between"><p class="muted" style="max-width:62ch">Faturas com vencimento em <b>${esc(mlong(d.month))}</b>. O mês de um lançamento é o do vencimento da fatura, não o da compra.</p>
      <span style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" type="button" id="newGroup">${icon('plus', 'sm')} Novo grupo de limite</button><button class="btn primary" type="button" id="newCard">${icon('plus', 'sm')} Novo cartão</button></span></div>
    <section class="stack" aria-labelledby="h-lim"><div class="card"><div class="row-between"><div><h3 id="h-lim">Limites</h3><p class="sub" style="margin:2px 0 0">Total ${money(lim.limit)} · usado ${money(lim.usado)}${lim.usedPct != null ? ` (${String(lim.usedPct).replace('.', ',')}%)` : ''} · livre ${money(lim.livre)}. Cada grupo de limite conta uma vez; o limite compartilhado não é somado por cartão.${lim.estimados ? ` ${lim.estimados} limite(s) com uso estimado (sem usado informado).` : ''}</p></div></div></div>
      ${pools.length ? `<div class="grid g2">${pools.map(poolTile).join('')}</div>` : emptyState('Nenhum limite informado. Use "informar limite" em um cartão.')}</section>
    <section class="stack" aria-labelledby="h-cards"><h3 id="h-cards">Cartões</h3>${act.length ? `<div class="cards-grid">${act.map(face).join('')}</div>` : emptyState('Nenhum cartão ativo.')}</section>
    ${off.length ? `<section class="stack" aria-labelledby="h-off"><h3 id="h-off">Arquivados</h3><div class="cards-grid">${off.map(face).join('')}</div></section>` : ''}
  </div>`;
  const find = (id) => cards.find((c) => c.id === +id);
  $('#newCard').addEventListener('click', () => editCard(null).catch(fail));
  $('#newGroup').addEventListener('click', () => editGroup(null).catch(fail));
  $$('[data-edit]', v).forEach((b) => b.addEventListener('click', () => editCard(find(b.dataset.edit)).catch(fail)));
  $$('[data-limit]', v).forEach((b) => b.addEventListener('click', () => editCard(find(b.dataset.limit), 'limit_value').catch(fail)));
  $$('[data-arch]', v).forEach((b) => b.addEventListener('click', () => archive(find(b.dataset.arch))));
  $$('[data-react]', v).forEach((b) => b.addEventListener('click', async () => { try { await api('/api/cards/' + b.dataset.react, { method: 'PUT', body: { active: true } }); toast('Cartão reativado'); refresh(); } catch (e) { fail(e); } }));
  $$('[data-pool-edit]', v).forEach((b) => b.addEventListener('click', () => { const p = pools.find((x) => x.key === b.dataset.poolEdit); (p.kind === 'group' ? editGroup(groups.find((g) => g.id === p.id)) : editCard(find(p.id))).catch(fail); }));
  $$('[data-pool-del]', v).forEach((b) => b.addEventListener('click', () => removeGroup(groups.find((g) => g.id === +b.dataset.poolDel))));
  enter(v);
}

// ---------- página: detalhe ----------
export async function renderDetail(id) {
  const v = $('#view');
  const q = new URLSearchParams({ month: S.month, card: id });
  const d0 = S.data;
  const [card, sm, tx] = await Promise.all([api('/api/cards/' + id), api('/api/summary?' + q), api('/api/transactions?' + q)]);
  if (S.data !== d0) return;
  const m = sm.byCard.find((c) => c.id === +id) || { total: 0, invoiceStatus: 'sem-dados', open: false, installments: 0, dueDate: null, categories: [] };
  const cats = (m.categories || []).filter((c) => c.value > 0); const catTotal = cats.reduce((a, c) => a + c.value, 0);
  const lp = card.limitPool; const parc = sm.parcelas;
  v.innerHTML = `<div class="stack">
    <div class="crumb"><a class="btn sm" href="#/cartoes">${icon('left', 'sm')} Cartões</a></div>
    <section class="card"><div class="row-between"><div style="display:flex;gap:12px;align-items:center">${logo(card.issuerBrand, card.issuer || card.name, 'xl')}${card.networkBrand ? logo(card.networkBrand, card.brand, 'xl') : ''}<div><h3 style="font-size:20px">${esc(card.name)}</h3><p class="muted">${card.last4 ? `final ${esc(card.last4)}` : 'sem final informado'}${card.issuer ? ` · ${esc(card.issuer)}` : ''}${card.active ? '' : ' · arquivado'}</p></div></div>
      <span style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" type="button" id="dEdit">${icon('edit', 'sm')} Editar</button>${card.active ? `<button class="btn danger" type="button" id="dArch">${icon('archive', 'sm')} Arquivar</button>` : ''}</span></div>
      <div class="kv" style="margin-top:16px">
        <div><div class="k">Fatura de ${esc(mlong(S.month))}</div><div class="v num">${invoiceTotalText(m)}</div><div style="margin-top:4px">${invoiceBadge(m)}</div>${creditHTML(card.credit || m.credit) ? `<div style="margin-top:6px">${creditHTML(card.credit || m.credit)}</div>` : ''}</div>
        <div><div class="k">Vencimento</div><div class="v">${m.dueDate ? fdate(m.dueDate) : card.due_day ? `dia ${card.due_day}` : 'não informado'}</div><div class="muted">${card.closing_day ? `fecha dia ${card.closing_day}` : 'fechamento não informado'}</div></div>
        <div><div class="k">Parcelado no mês</div><div class="v num">${money(m.installments)}</div></div>
        <div><div class="k">Limite</div>${lp && lp.limit ? `<div class="v num">${money(lp.limit)}</div><div class="muted" style="font-size:13px">${esc(poolText(lp))}${lp.shared ? ` · compartilhado (${esc(lp.name)})` : ''}</div>` : `<div class="v"><button class="link" type="button" id="dLimit">informar limite</button></div>`}</div>
      </div>${lp && lp.limit ? `<div style="margin-top:10px">${meterHTML(lp)}</div>` : ''}
      ${m.open ? `<div class="notice warn" style="margin-top:12px">${icon('info')}<div>Fatura <b>aberta/parcial</b>: ainda pode receber compras até o fechamento. Não compare este valor com outros meses; quando a fatura fechada chegar, ela substitui esta sem duplicar.</div></div>` : ''}
      ${card.note ? `<p class="muted" style="margin-top:10px">${esc(card.note)}</p>` : ''}
    </section>
    ${m.payment && m.invoiceStatus !== 'sem-dados' ? paymentSection(m, id, S.month) : ''}
    <div class="grid g2">
      <section class="card"><h3>Categorias</h3><p class="sub">${esc(mlong(S.month))}, do maior para o menor</p>${cats.length ? barList(cats.map((c) => ({ ...c, key: `cat:${c.name}`, drill: key('cat', c.name, id) })), { total: catTotal, group: 'cardcat' }) : emptyState('Sem lançamentos neste vencimento.')}</section>
      <section class="card"><h3>Parcelas</h3><p class="sub">Parcelamentos ativos neste cartão</p>${parc.length ? `<div class="tablewrap"><table class="stack-m"><thead><tr><th>Compra</th><th>Parcela</th><th class="r">Valor</th><th class="r">Restam</th><th class="r">Falta pagar</th></tr></thead><tbody>${parc.map((p) => `<tr><td class="first"><span class="cell-name">${logo(p.brand, p.name)}<span class="t"><b>${esc(p.name)}</b></span></span></td><td data-l="Parcela">${p.current ? `${p.current}/${p.total}` : `—/${p.total}`}</td><td class="r num" data-l="Valor">${money(p.amount)}</td><td class="r num" data-l="Restam">${p.remaining}</td><td class="r num" data-l="Falta pagar"><b>${money(p.remainingValue)}</b></td></tr>`).join('')}</tbody></table></div>` : emptyState('Sem parcelamentos.')}</section>
    </div>
    <section class="card"><h3>Lançamentos</h3><p class="sub">${tx.length} lançamento(s) · fatura com vencimento em ${esc(mlong(S.month))}</p>${tx.length ? txTableHTML(tx, { cats: null }) : emptyState('Sem lançamentos neste vencimento.')}</section>
  </div>`;
  $('#dEdit').addEventListener('click', () => editCard(card).catch(fail));
  const a = $('#dArch'); if (a) a.addEventListener('click', () => archive(card));
  const l = $('#dLimit'); if (l) l.addEventListener('click', () => editCard(card, 'limit_value').catch(fail));
  wirePayments(v, id, S.month);
  enter(v);
}
