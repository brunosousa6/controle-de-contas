// Lançamentos: filtros, categoria editável, ignorar, lançamento avulso (inclui "em processamento").
import { S, $, $$, esc, money, fdate, fshort, api, loadSummary, today } from '../util.js';
import { icon, logo, toast, fail, formModal, confirmModal, emptyState } from '../ui.js';
import { txDrillKey, KIND_LABEL } from '../drill-model.js';

export function txTableHTML(rows, { cats = null } = {}) {
  const ed = !!cats; // linhas previstas (assinatura prevista) não são lançamentos: não têm categoria editável nem ignorar
  return `<div class="tablewrap"><table class="stack-m"><thead><tr><th>Estabelecimento</th><th>Compra</th><th>Fatura vence</th><th>Cartão</th><th>Categoria</th><th class="r">Valor</th>${ed ? '<th></th>' : ''}</tr></thead><tbody>${rows.map((r) => {
    const dim = r.ignored || r.kind === 'pagamento';
    const name = r.merchant || r.base || r.descr;
    const tags = `${r.inst_total > 1 ? `<span class="pill ${r.projected ? 'proj' : ''}">${r.inst_n}/${r.inst_total}</span> ` : ''}${r.projected ? `<span class="pill" title="Parcela já contratada, projetada até a fatura chegar. Não é gasto completo.">${KIND_LABEL.projected}</span> ` : ''}${r.predicted ? `<span class="pill est" title="Assinatura ativa ainda não lançada na fatura. Vem de Assinaturas e é substituída pela cobrança real.">${KIND_LABEL.predicted}</span> ` : ''}${r.pending ? `<span class="pill proj" title="Aparece no app do banco, mas ainda não veio no arquivo OFX. Será substituído pelo lançamento real.">${KIND_LABEL.pending}</span> ` : ''}${r.kind === 'pagamento' ? '<span class="pill">pagamento</span> ' : ''}${r.kind === 'estorno' ? '<span class="pill">estorno</span> ' : ''}${r.manual && !r.pending && !(r.inst_total > 1) ? '<span class="pill">manual</span> ' : ''}${r.ignored ? '<span class="pill">ignorado</span>' : ''}`;
    return `<tr style="${dim ? 'opacity:.6' : ''}" data-drill="${esc(txDrillKey(r))}" tabindex="0" aria-label="Ver detalhes de ${esc(name)}">
      <td class="first"><span class="cell-name">${logo(r.brand, name)}<span class="t"><b title="${esc(name)}">${esc(name)}</b><small title="${esc(r.descr)}">${esc(r.descr)}</small>${tags ? `<span>${tags}</span>` : ''}</span></span></td>
      <td class="num" data-l="Compra">${fdate(r.date)}</td><td class="num" data-l="Fatura vence">${r.due_date ? fdate(r.due_date) : '—'}</td>
      <td data-l="Cartão">${r.card ? `<span class="dot" style="background:${esc(r.card_color || '#64748b')}"></span>${esc(r.card)}` : esc(r.source || '—')}</td>
      <td data-l="Categoria">${ed && !r.predicted ? `<select data-id="${Number(r.id)}" aria-label="Categoria de ${esc(name)}">${cats.map((c) => `<option ${c.name === r.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>` : esc(r.category)}</td>
      <td class="r num" data-l="Valor">${r.kind === 'pagamento' || r.kind === 'estorno' ? '+' : '−'}${money(r.amount)}</td>
      ${ed ? `<td class="r" style="white-space:nowrap">${r.predicted ? '<a class="btn sm" href="#/assinaturas">Assinaturas</a>' : ''}${r.pending ? `<button class="btn sm" type="button" data-eff="${Number(r.id)}" title="O lançamento já saiu como compra definitiva">Efetivar</button> ` : ''}${r.predicted ? '' : r.manual && !(r.inst_total > 1) ? `<button class="btn sm danger" type="button" data-del="${Number(r.id)}" aria-label="Excluir ${esc(name)}">${icon('trash', 'sm')}</button>` : `<button class="btn sm ${r.ignored ? '' : 'danger'}" type="button" data-ign="${Number(r.id)}" data-v="${r.ignored ? 0 : 1}">${r.ignored ? 'Restaurar' : 'Ignorar'}</button>`}</td>` : ''}</tr>`;
  }).join('')}</tbody></table></div>`;
}

async function manualForm(onDone) {
  const cards = (await api('/api/cards')).filter((c) => c.active);
  const ok = await formModal({ title: 'Novo lançamento avulso', intro: 'Para compras que aparecem no app do banco mas ainda não chegaram no extrato (OFX/CSV). Quando o lançamento real chegar, ele substitui este.',
    body: `<div class="form"><label>Data da compra<input name="date" type="date" required value="${today()}"></label>
      <label>Cartão<select name="card_id"><option value="">Sem cartão</option>${cards.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
      <label>Valor (R$)<input name="amount" required inputmode="decimal" placeholder="9,90"></label>
      <label>Descrição<input name="descr" required maxlength="80" placeholder="EC*LOJAEXEMPLO"></label>
      <label>Mês de vencimento da fatura (opcional)<input name="month" type="month"><span class="help">Vazio: calcula pelo fechamento e vencimento do cartão.</span></label>
      <label class="check" style="align-self:center"><input type="checkbox" name="pending" checked> Em processamento</label></div>`,
    onSubmit: async (f) => { await api('/api/transactions', { method: 'POST', body: { date: f.get('date'), card_id: f.get('card_id') || null, amount: String(f.get('amount')), descr: String(f.get('descr')), month: f.get('month') || null, pending: f.get('pending') === 'on' } }); } });
  if (ok) { toast('Lançamento adicionado'); onDone(); }
}

export async function render() {
  const d = S.data; const v = $('#view'); const card0 = S.card;
  v.innerHTML = `<div class="card"><div class="toolbar">
    <input type="search" id="fq" placeholder="Buscar descrição…" aria-label="Buscar descrição"><select id="fc" aria-label="Categoria"><option value="">Todas as categorias</option>${d.categories.map((c) => `<option>${esc(c.name)}</option>`).join('')}</select>
    <label class="check"><input type="checkbox" id="fa"> Todos os meses</label><label class="check"><input type="checkbox" id="fx"> Mostrar pagamentos/ignorados</label>
    <label class="check" title="Ao trocar a categoria, cria uma regra para lançamentos com o mesmo estabelecimento"><input type="checkbox" id="fsim" checked> Aplicar a lançamentos parecidos</label>
    <span style="margin-left:auto;display:flex;gap:10px;align-items:center"><span class="muted" id="fcount" role="status"></span><button class="btn primary" type="button" id="newTx">${icon('plus', 'sm')} Lançamento avulso</button></span></div><div id="ttable"></div></div>`;
  const draw = async () => {
    const p = new URLSearchParams(); if (!$('#fa').checked) p.set('month', S.month); if (S.card) p.set('card', S.card);
    if ($('#fq').value) p.set('q', $('#fq').value); if ($('#fc').value) p.set('category', $('#fc').value); if ($('#fx').checked) p.set('all', '1');
    try {
      const rows = await api('/api/transactions?' + p); if (S.month !== d.month || S.card !== card0) return;
      const total = rows.filter((r) => r.kind === 'despesa' && !r.ignored).reduce((a, r) => a + r.amount, 0);
      $('#fcount').textContent = `${rows.length}${rows.length >= 2000 ? '+ (limite de 2000)' : ''} lançamentos · ${money(total)}`;
      $('#ttable').innerHTML = rows.length ? txTableHTML(rows, { cats: d.categories }) : emptyState('Nenhum lançamento com esses filtros.');
    } catch (e) { $('#ttable').innerHTML = `<div class="state" role="alert">${esc(e.message)}</div>`; return; }
    const reload = async () => { await loadSummary(); draw(); };
    $$('#ttable select').forEach((s) => s.addEventListener('change', async () => { try { await api('/api/transactions/' + s.dataset.id, { method: 'PATCH', body: { category: s.value, apply_similar: $('#fsim').checked } }); toast('Categoria atualizada'); await reload(); } catch (e) { fail(e); } }));
    $$('#ttable [data-ign]').forEach((b) => b.addEventListener('click', async () => { try { await api('/api/transactions/' + b.dataset.ign, { method: 'PATCH', body: { ignored: b.dataset.v === '1' } }); await reload(); } catch (e) { fail(e); } }));
    $$('#ttable [data-eff]').forEach((b) => b.addEventListener('click', async () => { try { await api('/api/transactions/' + b.dataset.eff, { method: 'PATCH', body: { pending: false } }); toast('Lançamento efetivado'); await reload(); } catch (e) { fail(e); } }));
    $$('#ttable [data-del]').forEach((b) => b.addEventListener('click', async () => { if (!(await confirmModal({ title: 'Excluir este lançamento?', message: 'Só lançamentos manuais podem ser excluídos.', confirmLabel: 'Excluir', danger: true }))) return; try { await api('/api/transactions/' + b.dataset.del, { method: 'DELETE' }); toast('Lançamento excluído'); await reload(); } catch (e) { fail(e); } }));
  };
  let tm; $('#fq').addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(draw, 250); });
  ['fc', 'fa', 'fx'].forEach((i) => $('#' + i).addEventListener('change', draw));
  $('#newTx').addEventListener('click', () => manualForm(async () => { await loadSummary(); draw(); }).catch(fail));
  await draw();
}
