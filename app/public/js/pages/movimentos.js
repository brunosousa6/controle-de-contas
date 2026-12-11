// Movimentos bancários (G2/T26): extrato da conta corrente = CAIXA, separado dos lançamentos do cartão (CONSUMO). Tela de verificação: nada aqui altera os totais do resumo nem do fluxo.
import { $, $$, esc, api, money, fdate } from '../util.js';
import { icon, formModal, confirmModal, toast, fail, emptyState } from '../ui.js';

const TYPES = { pix_saida: 'Pix enviado', pix_entrada: 'Pix recebido', debito: 'Débito', tarifa: 'Tarifa', juros: 'Juros', credito: 'Crédito', transferencia_propria: 'Transferência entre contas próprias', pagamento_cartao: 'Pagamento de cartão', parcela_emprestimo: 'Parcela de empréstimo', receita: 'Receita', outro: 'Outro' };
const STATUS = { ativo: ['good', 'Ativo'], revisao: ['warn', 'Em revisão'], ignorado: ['', 'Ignorado'] };
const COV = { completa: ['good', 'Completa'], divergente: ['bad', 'Divergente'], parcial: ['warn', 'Parcial'], sem_cobertura: ['warn', 'Sem cobertura'] };
const LINK = { fatura_pagamento: 'pagamento de fatura', parcela_emprestimo: 'parcela de empréstimo', receita: 'receita', transferencia: 'transferência', conjunta: 'conta conjunta' };
const cents = (c) => money((c || 0) / 100);
const sgn = (c) => `${c < 0 ? '−' : '+'}${money(Math.abs(c) / 100)}`;
const opts = (map, cur, all) => `${all ? `<option value="">${all}</option>` : ''}${Object.entries(map).map(([k, v]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(Array.isArray(v) ? v[1] : v)}</option>`).join('')}`;
const F = { view: 'caixa', account: '', from: '', to: '', type: '', status: '', q: '', page: 1 };
let accounts = []; let cats = [];

// Cobertura por conta: sem_cobertura é "desconhecida", nunca zero.
function coverageHTML(cov) {
  if (!cov.accounts.length) return '<p class="muted">Nenhuma conta cadastrada.</p>';
  return `<ul class="rule-list">${cov.accounts.map((a) => {
    const st = COV[a.status] || ['', a.status]; const bad = (a.intervals || []).filter((i) => i.status === 'divergente' || i.status === 'parcial');
    const note = a.status === 'sem_cobertura' ? 'Cobertura desconhecida (não é zero): importe os extratos e informe saldos em Saldo em conta.' : `${a.movement_count} movimentos${a.movement_range ? ` de ${fdate(a.movement_range.from)} a ${fdate(a.movement_range.to)}` : ''} · ${a.anchors} saldos informados`;
    return `<li><span><b>${esc(a.account_name)}</b> <span class="badge ${st[0]}">${esc(st[1])}</span> <small class="muted">${esc(note)}</small>${bad.length ? `<small class="muted" style="display:block">${bad.slice(-3).map((i) => `${esc(fdate(i.from))} a ${esc(fdate(i.to))}: ${i.diff_cents === null ? 'diferença desconhecida' : `diferença ${esc(cents(i.diff_cents))}`} (${esc(COV[i.status][1].toLowerCase())})`).join(' · ')}</small>` : ''}</span></li>`;
  }).join('')}</ul>`;
}
function rowHTML(m) {
  const st = STATUS[m.status] || ['', m.status]; const src = m.sources || [];
  const link = m.link ? `<small class="muted">vínculo: ${esc(LINK[m.link.kind] || m.link.kind)}${m.link.ref && m.link.kind !== 'conjunta' ? ` ${esc(m.link.ref)}` : ''}</small>` : '';
  return `<tr><td class="first" data-l="Data"><span class="num">${esc(fdate(m.date))}</span></td>
    <td data-l="Descrição"><span class="t"><b title="${esc(m.name)}">${esc(m.name || '—')}</b>${m.memo ? `<small title="${esc(m.memo)}">${esc(m.memo)}</small>` : ''}${link}
      <details class="bm-src"><summary>Origem (${src.length} arquivo${src.length === 1 ? '' : 's'})</summary>${src.length ? `<ul>${src.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : '<p class="muted">Sem arquivo de origem registrado.</p>'}</details></span></td>
    <td data-l="Conta">${esc(m.account_name || '—')}</td><td data-l="Tipo">${esc(TYPES[m.movement_type] || m.movement_type)}${m.manual ? ' <span class="tag" title="Ajustado por você">manual</span>' : ''}</td>
    <td data-l="Categoria">${esc(m.category || '—')}</td><td data-l="Status"><span class="badge ${st[0]}">${esc(st[1])}</span></td>
    <td class="r num ${m.amount_cents >= 0 ? 'pos' : ''}" data-l="Valor"><span class="pill est" title="Movimento do extrato bancário (caixa)">caixa</span> ${sgn(m.amount_cents)}</td>
    <td class="r" style="white-space:nowrap"><button class="btn sm" type="button" data-bm-edit="${Number(m.id)}">${icon('edit', 'sm')} Corrigir</button>${m.manual ? ` <button class="btn sm" type="button" data-bm-undo="${Number(m.id)}">Desfazer ajuste manual</button>` : ''}</td></tr>`;
}
function tableHTML(r) {
  if (!r.items.length) return emptyState('Nenhum movimento bancário com esses filtros. Importe extratos (.ofx) em Importar ou use Reprocessar extratos.');
  return `<div class="tablewrap"><table class="stack-m"><thead><tr><th>Data</th><th>Descrição</th><th>Conta</th><th>Tipo</th><th>Categoria</th><th>Status</th><th class="r">Valor</th><th></th></tr></thead><tbody>${r.items.map(rowHTML).join('')}</tbody></table></div>
    <div class="toolbar" style="margin:12px 0 0"><button class="btn sm" type="button" id="bmPrev" ${r.page <= 1 ? 'disabled' : ''}>${icon('left', 'sm')} Anterior</button><span class="muted" role="status">Página ${r.page} de ${r.pages} · ${r.total} movimentos</span><button class="btn sm" type="button" id="bmNext" ${r.page >= r.pages ? 'disabled' : ''}>Próxima ${icon('right', 'sm')}</button></div>`;
}
function editForm(m, reload) {
  return formModal({ title: 'Corrigir movimento', intro: `${esc(fdate(m.date))} · ${esc(m.name || '')} · ${esc(sgn(m.amount_cents))}. A correção só vale para este movimento, fica marcada como manual e pode ser desfeita; não altera totais do resumo nem do fluxo.`,
    body: `<div class="form"><label>Tipo<select name="movement_type">${opts(TYPES, m.movement_type)}</select></label>
      <label>Categoria<select name="category"><option value="">Sem categoria</option>${cats.map((c) => `<option ${c === m.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>Status<select name="status">${opts(STATUS, m.status)}</select></label></div>`, submitLabel: 'Salvar correção',
    onSubmit: async (f) => {
      const body = {}; if (f.get('movement_type') !== m.movement_type) body.movement_type = f.get('movement_type');
      if (f.get('status') !== m.status) body.status = f.get('status'); if ((f.get('category') || null) !== (m.category || null)) body.category = f.get('category') || null;
      if (!Object.keys(body).length) throw new Error('Nada foi alterado.');
      await api('/api/bank-movements/' + m.id, { method: 'PATCH', body });
    } }).then((ok) => { if (ok) { toast('Correção salva'); reload(); } });
}

export async function render() {
  const v = $('#view');
  [accounts, cats] = await Promise.all([api('/api/accounts'), api('/api/categories').then((l) => l.map((c) => c.name))]);
  v.innerHTML = `<div class="stack"><div class="notice">${icon('info')}<div><b>Caixa x consumo.</b> Aqui ficam os movimentos do extrato bancário (<span class="pill est">caixa</span>): o que entrou e saiu da conta. O consumo são os lançamentos do cartão, em <a href="#/lancamentos">Lançamentos</a> e <a href="#/cartoes">Cartões</a>. Esta tela é de verificação e não altera os totais do resumo nem do fluxo.</div></div>
    <section class="card" aria-labelledby="h-cov"><div class="row-between"><div><h3 id="h-cov">Cobertura dos extratos</h3><p class="sub">Compara os movimentos importados com os saldos informados de cada conta.</p></div>
      <button class="btn" type="button" id="bmReproc">${icon('refresh', 'sm')} Reprocessar extratos</button></div><div id="bmCov" aria-live="polite"></div></section>
    <section class="card" aria-labelledby="h-mv"><h3 id="h-mv">Movimentos do extrato</h3><div class="toolbar">
      <label class="check">Ver <select id="bmView" aria-label="Caixa ou consumo"><option value="caixa">Caixa (movimentos bancários)</option><option value="consumo">Consumo (lançamentos do cartão)</option></select></label>
      <select id="bmAcc" aria-label="Conta"><option value="">Todas as contas</option>${accounts.map((a) => `<option value="${Number(a.id)}">${esc(a.name)}</option>`).join('')}</select>
      <label class="check">De <input type="date" id="bmFrom"></label><label class="check">Até <input type="date" id="bmTo"></label>
      <select id="bmType" aria-label="Tipo">${opts(TYPES, '', 'Todos os tipos')}</select><select id="bmSt" aria-label="Status">${opts(STATUS, '', 'Todos os status')}</select>
      <input type="search" id="bmQ" placeholder="Buscar descrição…" aria-label="Buscar descrição"></div><div id="bmTable"></div></section></div>`;
  const covBox = $('#bmCov', v); const tbl = $('#bmTable', v);
  const loadCov = () => api('/api/bank-movements/coverage' + (F.account ? `?account=${F.account}` : '')).then((c) => { covBox.innerHTML = coverageHTML(c); }).catch((e) => { covBox.innerHTML = `<div class="state" role="alert">${esc(e.message)}</div>`; });
  const draw = async () => {
    if (F.view === 'consumo') { tbl.innerHTML = emptyState('Consumo são os lançamentos do cartão. Veja em Lançamentos e Cartões; o extrato bancário (caixa) não entra no consumo.', '<a class="btn" href="#/lancamentos">Abrir Lançamentos</a>'); return; }
    const p = new URLSearchParams({ page: F.page, per: 50 }); for (const k of ['account', 'from', 'to', 'type', 'status', 'q']) if (F[k]) p.set(k, F[k]);
    let r; try { r = await api('/api/bank-movements?' + p); } catch (e) { tbl.innerHTML = `<div class="state" role="alert">${esc(e.message)}</div>`; return; }
    tbl.innerHTML = tableHTML(r); const go = (n) => { F.page = n; draw(); };
    const pv = $('#bmPrev', tbl), nx = $('#bmNext', tbl); if (pv) pv.addEventListener('click', () => go(r.page - 1)); if (nx) nx.addEventListener('click', () => go(r.page + 1));
    const by = new Map(r.items.map((m) => [String(m.id), m])); const reload = () => { loadCov(); draw(); };
    $$('[data-bm-edit]', tbl).forEach((b) => b.addEventListener('click', () => editForm(by.get(b.dataset.bmEdit), reload).catch(fail)));
    $$('[data-bm-undo]', tbl).forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmModal({ title: 'Desfazer o ajuste manual?', message: 'O movimento volta à classificação automática (tipo, categoria, status e vínculo). O extrato original não muda.', confirmLabel: 'Desfazer ajuste' }))) return;
      b.disabled = true; try { await api(`/api/bank-movements/${b.dataset.bmUndo}/undo-manual`, { method: 'POST', body: {} }); toast('Ajuste manual desfeito'); reload(); } catch (e) { b.disabled = false; fail(e); }
    }));
  };
  const bind = (id, k, ev = 'change') => $('#' + id, v).addEventListener(ev, (e) => { F[k] = e.target.value; F.page = 1; if (k === 'account') loadCov(); draw(); });
  bind('bmView', 'view'); bind('bmAcc', 'account'); bind('bmFrom', 'from'); bind('bmTo', 'to'); bind('bmType', 'type'); bind('bmSt', 'status');
  let tm; $('#bmQ', v).addEventListener('input', (e) => { clearTimeout(tm); tm = setTimeout(() => { F.q = e.target.value.trim(); F.page = 1; draw(); }, 250); });
  for (const [id, k] of [['bmView', 'view'], ['bmAcc', 'account'], ['bmFrom', 'from'], ['bmTo', 'to'], ['bmType', 'type'], ['bmSt', 'status'], ['bmQ', 'q']]) $('#' + id, v).value = F[k];
  $('#bmReproc', v).addEventListener('click', async () => {
    if (!(await confirmModal({ title: 'Reprocessar extratos?', message: 'Relê os extratos já importados e reclassifica os movimentos. É seguro repetir (não duplica). Não altera saldos, conciliação nem os ajustes manuais.', confirmLabel: 'Reprocessar' }))) return;
    const b = $('#bmReproc', v); b.disabled = true;
    try { await api('/api/bank-movements/reprocess', { method: 'POST', body: {} }); toast('Extratos reprocessados'); loadCov(); draw(); } catch (e) { fail(e); } finally { b.disabled = false; }
  });
  await Promise.all([loadCov(), draw()]);
}
