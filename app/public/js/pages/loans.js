// Empréstimos (débito em conta): progresso, pago/falta, juros, saldo estimado, próxima parcela, calendário de parcelas e CRUD.
import { S, $, $$, esc, money, pctFmt, fdate, mlabel, api, num, parseBR } from '../util.js';
import { icon, toast, fail, formModal, confirmModal, emptyState } from '../ui.js';
import { donutSVG } from '../svgcharts.js';
import { enter } from '../motion.js';

const refresh = (keep) => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: !!keep } }));
const ST = { paga: ['Paga', 'check'], aberta: ['Aberta', 'calendar'], conferir: ['Conferir', 'clock'] };
const rate = (v) => (v == null ? '—' : `${String(v).replace('.', ',')}% a.m.`);

function payHTML(l, p, nextN) {
  const [lab, ic] = ST[p.status] || ST.aberta;
  const nextAct = p.status === 'paga' ? 'marcar como aberta' : 'marcar como paga';
  return `<li><button type="button" class="pay ${esc(p.status)}${p.n === nextN ? ' next' : ''}" data-loan="${l.id}" data-n="${p.n}" data-to="${p.status === 'paga' ? 'aberta' : 'paga'}" aria-label="Parcela ${p.n} de ${l.total_n}, vence ${esc(fdate(p.due_date))}, ${money(p.amount)}, ${lab}. Clique para ${nextAct}.">
    <span class="n"><span>${p.n}/${l.total_n}</span>${icon(ic, 'sm')}</span><span class="d">${esc(fdate(p.due_date))}</span><span class="num"><b>${money(p.amount)}</b></span><span class="st">${lab}</span></button></li>`;
}

function loanCard(l) {
  const pct = l.total_n ? (l.paidCount / l.total_n) * 100 : 0;
  const nd = l.nextDue; const nextN = nd ? nd.n : null;
  return `<section class="card stack" aria-labelledby="ln${l.id}">
    <div class="row-between"><div><h3 id="ln${l.id}" style="font-size:18px">${esc(l.name)} ${l.active ? '' : '<span class="badge">arquivado</span>'}</h3><p class="muted">${esc(l.lender || '')}${l.purpose ? ` · ${esc(l.purpose)}` : ''}</p></div>
      <span style="display:flex;gap:8px"><button class="btn sm" type="button" data-edit="${l.id}">${icon('edit', 'sm')} Editar</button><button class="btn sm danger" type="button" data-del="${l.id}">${icon('trash', 'sm')} Excluir</button></span></div>
    <div style="display:flex;gap:22px;align-items:center;flex-wrap:wrap">${donutSVG({ pct, size: 132, stroke: 15, center: `${l.paidCount}/${l.total_n}`, sub: 'pagas', ariaLabel: `${l.paidCount} de ${l.total_n} parcelas pagas` })}<div style="flex:1;min-width:220px"><div class="row-between"><b class="num" style="font-size:22px">${l.paidCount}/${l.total_n} parcelas pagas</b><span class="muted">${l.openCount} em aberto${l.conferirCount ? ` · ${l.conferirCount} para conferir` : ''}</span></div>
      <div class="prog" role="progressbar" aria-valuemin="0" aria-valuemax="${l.total_n}" aria-valuenow="${l.paidCount}" aria-label="Parcelas pagas" style="margin-top:8px"><i class="grow-x" style="width:${pct}%"></i></div></div></div>
    <div class="kv">
      <div><div class="k">Pago</div><div class="v num">${money(l.pago)}</div></div>
      <div><div class="k">Falta pagar</div><div class="v num">${money(l.aPagar)}</div></div>
      <div><div class="k">Juros totais do contrato</div><div class="v num">${money(l.jurosTotais)}</div></div>
      <div><div class="k">Saldo devedor <span class="badge warn">estimativa</span></div><div class="v num">${l.saldoDevedorEstimado == null ? '—' : money(l.saldoDevedorEstimado)}</div><div class="muted" style="font-size:12.5px">${l.saldoDevedorEstimado == null ? 'sem taxa informada' : esc(l.estimate.label)}</div></div>
      <div><div class="k">Próxima parcela</div>${nd ? `<div class="v num">${money(nd.amount)}</div><div class="muted" style="font-size:13px">${nd.n}/${l.total_n} · vence ${esc(fdate(nd.due_date))}${nd.status === 'conferir' ? ' · conferir' : ''}</div>` : '<div class="v">—</div><div class="muted">sem parcela em aberto</div>'}</div>
      <div><div class="k">Taxa</div><div class="v" style="font-size:16px">${rate(l.monthly_rate)}</div><div class="muted" style="font-size:12.5px">CET ${l.cet_year == null ? '—' : pctFmt(l.cet_year, 2).replace('.', ',')} a.a. · parcela ${money(l.installment)}</div></div>
    </div>
    ${l.saldoDevedorEstimado != null ? `<details><summary>Como o saldo estimado é calculado</summary><p class="muted" style="margin-top:6px">${esc(l.estimate.method)} (posição de ${esc(fdate(l.estimate.asOf))}). Para quitar, o valor real vem do app da instituição.</p></details>` : ''}
    ${l.conferirCount ? `<div class="notice warn">${icon('info')}<div><b>${l.conferirCount} parcela(s) com vencimento passado sem marcação.</b> Isto não significa atraso: confira no app da instituição e marque abaixo.</div></div>` : ''}
    <div><h4 style="margin-bottom:8px">Calendário de parcelas</h4><p class="muted" style="margin-bottom:8px">Clique numa parcela para alternar entre paga e aberta. "Conferir" = venceu e ainda não foi marcada.</p>
      <ul class="cal">${l.payments.map((p) => payHTML(l, p, nextN)).join('')}</ul></div>
    <form class="toolbar" data-until="${l.id}" style="margin:0"><label class="check" for="u${l.id}">Marcar como pagas até a parcela</label><input id="u${l.id}" name="n" type="number" min="0" max="${l.total_n}" value="${l.paidCount}" style="width:90px" aria-label="Número da última parcela paga"><button class="btn sm" type="submit">Aplicar</button></form>
    ${l.note ? `<p class="muted">${esc(l.note)}</p>` : ''}
  </section>`;
}

function loanForm(l, accounts = []) {
  const e = !!l; const nz = (k) => (e && l[k] != null ? esc(String(l[k]).replace('.', ',')) : '');
  return `<div class="form">
    <label>Nome<input name="name" required maxlength="80" value="${esc(e ? l.name : '')}" placeholder="Financiamento do carro"></label>
    <label>Instituição<input name="lender" maxlength="80" value="${esc(e ? l.lender : '')}"></label>
    <label>Finalidade<input name="purpose" maxlength="80" value="${esc(e ? l.purpose : '')}"></label>
    <label>Valor financiado (R$)<input name="principal" required inputmode="decimal" value="${nz('principal')}"></label>
    <label>Valor da parcela (R$)<input name="installment" required inputmode="decimal" value="${nz('installment')}"></label>
    <label>Nº de parcelas<input name="total_n" type="number" min="1" max="120" required value="${e ? l.total_n : ''}" ${e ? 'disabled' : ''}></label>
    <label>Primeiro vencimento<input name="first_due" type="date" required value="${e ? esc(l.first_due) : ''}" ${e ? 'disabled' : ''}></label>
    ${e ? '' : '<label>Parcelas já pagas<input name="paid_count" type="number" min="0" value="0"></label>'}
    <label>Taxa mensal (%)<input name="monthly_rate" inputmode="decimal" value="${nz('monthly_rate')}" placeholder="1,80"></label>
    <label>CET anual (%)<input name="cet_year" inputmode="decimal" value="${nz('cet_year')}" placeholder="24,50"></label>
    <label>Total do contrato (R$)<input name="contract_total" inputmode="decimal" value="${nz('contract_total')}" placeholder="opcional"></label>
    <label>Categoria<input name="category" maxlength="40" value="${esc(e ? l.category : 'Empréstimos')}"></label>
    ${accounts.length ? `<label>Conta debitada<select name="account_id"><option value="">Conta principal (padrão)</option>${accounts.filter((a) => a.active !== false).map((a) => `<option value="${a.id}" ${e && l.account_id === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select><span class="help">Se a conta não tem saldo informado, o valor sai da conta principal e aparece como transferência.</span></label>` : ''}
    <label class="wide">Observação<input name="note" maxlength="300" value="${esc(e ? l.note : '')}"></label></div>
    ${e ? '<p class="help">Número de parcelas e primeiro vencimento não mudam depois de criados. Mudar o valor da parcela atualiza só as parcelas não pagas.</p>' : ''}`;
}
const numOrNull = (f, k) => { const s = String(f.get(k) ?? '').trim(); if (!s) return null; const n = parseBR(s); return Number.isNaN(n) ? s : n; };
function loanBody(f, e) {
  const b = { name: String(f.get('name')).trim(), lender: String(f.get('lender') || '').trim(), purpose: String(f.get('purpose') || '').trim(), category: String(f.get('category') || '').trim() || 'Empréstimos', note: String(f.get('note') || '').trim(),
    principal: numOrNull(f, 'principal'), installment: numOrNull(f, 'installment'), monthly_rate: numOrNull(f, 'monthly_rate'), cet_year: numOrNull(f, 'cet_year'), contract_total: numOrNull(f, 'contract_total') };
  if (f.has('account_id')) b.account_id = f.get('account_id') ? Number(f.get('account_id')) : null;
  if (!e) { b.total_n = Number(f.get('total_n')); b.first_due = f.get('first_due'); b.paid_count = Number(f.get('paid_count') || 0); }
  for (const k of ['monthly_rate', 'cet_year', 'contract_total']) if (b[k] === null) delete b[k];
  return b;
}
async function editLoan(l) {
  const accounts = await api('/api/accounts').catch(() => []);
  const ok = await formModal({ title: l ? `Editar ${l.name}` : 'Novo empréstimo', body: loanForm(l, accounts), submitLabel: l ? 'Salvar' : 'Criar empréstimo',
    onSubmit: async (f) => { const b = loanBody(f, !!l); if (l) await api('/api/loans/' + l.id, { method: 'PUT', body: b }); else await api('/api/loans', { method: 'POST', body: b }); } });
  if (ok) { toast(l ? 'Empréstimo atualizado' : 'Empréstimo criado'); refresh(); }
}

export async function render() {
  const v = $('#view');
  const loans = await api('/api/loans');
  v.innerHTML = `<div class="stack"><div class="row-between"><p class="muted" style="max-width:66ch">Parcelas debitadas em conta. São valores contratados (não projeções) e entram no fluxo todo mês até o último vencimento.</p><button class="btn primary" type="button" id="newLoan">${icon('plus', 'sm')} Novo empréstimo</button></div>
    ${loans.length ? loans.map(loanCard).join('') : `<div class="card">${emptyState('Nenhum empréstimo cadastrado.')}</div>`}</div>`;
  $('#newLoan').addEventListener('click', () => editLoan(null).catch(fail));
  $$('[data-edit]', v).forEach((b) => b.addEventListener('click', () => editLoan(loans.find((x) => x.id === +b.dataset.edit)).catch(fail)));
  $$('[data-del]', v).forEach((b) => b.addEventListener('click', async () => {
    const l = loans.find((x) => x.id === +b.dataset.del);
    if (!(await confirmModal({ title: `Excluir ${l.name}?`, message: 'Com parcelas pagas o empréstimo é <b>arquivado</b> (deixa de entrar no fluxo); sem parcelas pagas é apagado.', confirmLabel: 'Excluir', danger: true }))) return;
    try { const r = await api('/api/loans/' + l.id, { method: 'DELETE' }); toast(r.archived ? 'Empréstimo arquivado' : 'Empréstimo apagado'); refresh(); } catch (e) { fail(e); }
  }));
  $$('.pay', v).forEach((b) => b.addEventListener('click', async () => { try { await api(`/api/loans/${b.dataset.loan}/payments/${b.dataset.n}`, { method: 'PATCH', body: { status: b.dataset.to } }); refresh(true); } catch (e) { fail(e); } }));
  $$('[data-until]', v).forEach((f) => f.addEventListener('submit', async (e) => { e.preventDefault(); try { await api(`/api/loans/${f.dataset.until}/payments`, { method: 'PATCH', body: { paid_until: Number(f.n.value) } }); toast('Parcelas atualizadas'); refresh(true); } catch (er) { fail(er); } }));
  enter(v);
}
