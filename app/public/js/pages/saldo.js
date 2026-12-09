// Saldo em conta: saldo informado + agenda de compromissos = linha diária projetada. Mostra a primeira data negativa, o menor saldo e o que foi suposto.
import { S, $, $$, esc, api, money, fdate, fshort, mlabel, mlong, today, parseBR, loadCash } from '../util.js';
import { icon, formModal, confirmModal, toast, fail, emptyState } from '../ui.js';
import { balanceSVG, wireBalance, wireTips } from '../svgcharts.js';
import { enter, svgFlip } from '../motion.js';
import { open } from '../detail.js';
import { key } from '../drill-model.js';

let range = 90; // dias exibidos na linha (a simulação sempre cobre 12 meses)
const slice = (cf) => ({ ...cf, daily: cf.daily.slice(0, range) });
const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const wd = (iso) => WD[new Date(`${iso}T12:00:00Z`).getUTCDay()];
const refresh = () => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: true } }));
const sgn = (v) => (v < 0 ? `-${money(-v)}` : money(v));

function stateOf(e) { return e.state === 'pago' ? 'pago' : e.state === 'perguntar' ? 'perguntar' : e.balanceAfter === null ? 'fora' : 'a-pagar'; }

// Baixa automática pelo extrato: de onde veio (Pix de R$ X em dd/mm) e a diferença (desconto por pagar antes, etc.)
function autoNote(e) {
  const a = e.meta && e.meta.auto; if (!a) return '';
  return `<small class="muted" style="margin-right:8px">${a.byUser ? 'Baixa pelo extrato (confirmada por você)' : 'Baixa automática pelo extrato'}: Pix de ${esc(money(a.amount))} em ${esc(fshort(a.date))}${a.diff ? ` · diferença ${esc(money(Math.abs(a.diff)))}` : ''}</small>`;
}
function agendaRow(e, i) {
  const st = stateOf(e);
  const btns = e.kind === 'pagamento-fatura' ? '<small class="muted">pagamento registrado · desfaça na tela Cartões</small>' // pagamento de fatura: não é marca do fluxo; o histórico e o Desfazer ficam no cartão
    : st === 'a-pagar' && e.kind !== 'receita' && e.markable !== false ? `<button class="btn sm" type="button" data-mark="${esc(e.key)}" data-act="paid">${icon('check', 'sm')} Marcar pago</button>`
    : st === 'pago' ? `${autoNote(e)}<button class="btn sm" type="button" data-mark="${esc(e.key)}" data-act="clear">Desfazer</button>`
    : st === 'perguntar' ? `<button class="btn sm primary" type="button" data-mark="${esc(e.key)}" data-act="paid">Já paguei</button><button class="btn sm" type="button" data-mark="${esc(e.key)}" data-act="unpaid">Ainda não paguei</button>` : '';
  const sub = [e.account, e.assumed ? `suposto: ${e.assumed}` : '', st === 'pago' ? 'pago' : '', st === 'fora' ? 'fora do saldo (pago antes da data do saldo)' : '', e.status === 'aberta' ? 'fatura aberta (parcial)' : ''].filter(Boolean).join(' · ');
  return `<li class="ag rise ${st === 'perguntar' ? 'ask' : ''} ${st === 'pago' ? 'paid' : ''} ${e.balanceAfter !== null && e.balanceAfter < 0 ? 'neg-after' : ''}" style="--i:${Math.min(i, 12)}" data-drill="${esc(key('cashday', e.effDate))}" tabindex="0" role="button" aria-label="${esc(e.label)}, ${esc(fdate(e.effDate))}, ${esc(sgn(e.amount))}. Ver a conta do dia">
    <div class="dt">${esc(fshort(e.effDate))}<small>${wd(e.effDate)}</small></div>
    <div class="what"><b>${esc(e.label)}</b><small>${esc(sub)}</small></div>
    <div class="amt num ${e.amount >= 0 ? 'pos' : ''}">${e.amount >= 0 ? '+' : '−'}${money(Math.abs(e.amount))}</div>
    <div class="after num">${e.balanceAfter === null ? '' : `saldo ${sgn(e.balanceAfter)}`}</div>
    ${btns ? `<div class="act">${btns}</div>` : ''}</li>`;
}

// Pendências da conciliação (3.2/3.3): extratos sem vínculo, linhas esperando confirmação e conciliação que falhou (o saldo já foi gravado).
function reconNotice(cf) {
  const r = cf.recon || {}; const out = [];
  if (r.reviews) out.push(`<div class="notice warn">${icon('alert')}<div><b>${r.reviews} extrato(s) aguardando vínculo com uma conta.</b> Nenhum saldo foi alterado por eles. <a href="#/importar">Vincular em Importar</a></div></div>`);
  if (r.errors) out.push(`<div class="notice warn">${icon('alert')}<div><b>Conciliação pendente em ${r.errors} extrato(s):</b> o saldo foi atualizado, mas as baixas não foram aplicadas; pagamentos já feitos podem estar descontados de novo. <button class="btn sm primary" type="button" id="reprocS" style="margin-left:6px">${icon('refresh', 'sm')} Reprocessar</button></div></div>`);
  if (r.items) out.push(`<div class="notice">${icon('info')}<div><b>${r.items} lançamento(s) do extrato aguardam sua confirmação.</b> <a href="#/conciliacao">Abrir a central de conciliação</a></div></div>`);
  return out.join('');
}
// V11: compromisso anterior ao saldo informado e sem baixa: continua visível e NÃO é descontado de novo (o saldo informado já reflete o que saiu).
function overdueCard(cf) {
  const o = cf.overdue || []; if (!o.length) return '';
  return `<section class="card" aria-labelledby="h-od"><h3 id="h-od">Vencidos, a confirmar <span class="pill proj">${o.length}</span></h3><p class="sub">Venceram antes do último saldo informado e não têm baixa. O app não os desconta de novo (o saldo informado já reflete o que saiu da conta). Se já foram pagos, confirme para tirar daqui; se não foram, pague e atualize o saldo.</p>
    <ul class="agenda">${o.map((e) => `<li class="ag" style="grid-template-columns:minmax(0,1fr) auto auto"><div class="what"><b>${esc(e.label)}</b><small>venceu em ${esc(fdate(e.date))} · saldo informado em ${esc(fdate(e.anchorDate))}${e.account ? ` · ${esc(e.account)}` : ''}</small></div><div class="amt num">−${money(Math.abs(e.amount))}</div><div class="act" style="grid-column:auto"><button class="btn sm primary" type="button" data-mark="${esc(e.key)}" data-act="paid" data-date="${esc(e.date)}">Já foi pago</button></div></li>`).join('')}</ul></section>`;
}

function monthCards(cf) {
  return `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(210px,1fr))">${cf.byMonth.slice(0, 12).map((b, i) => `
    <button type="button" class="card clickable plain rise" style="--i:${i};padding:14px 16px" data-drill="${esc(key('cashmonth', b.month))}" data-drill-group="cm" aria-label="${esc(mlong(b.month))}: abre com ${esc(sgn(b.opening))}, fecha com ${esc(sgn(b.closing))}">
      <div class="row-between"><b>${mlabel(b.month)}</b><span class="pill ${b.known ? 'good' : 'proj'}">${esc(b.label)}</span></div>
      <div class="muted" style="font-size:12.5px;margin-top:6px">abre ${esc(sgn(b.opening))}</div>
      <div class="num ${b.closing < 0 ? 'neg' : ''}" style="font-size:19px;font-weight:720">fecha ${esc(sgn(b.closing))}</div>
      <div class="muted" style="font-size:12.5px">resultado do mês <b class="num ${b.result < 0 ? 'neg' : 'pos'}">${esc(sgn(b.result))}</b>${b.min < b.opening && b.min < 0 ? ` · menor ${esc(sgn(b.min))} em ${esc(fshort(b.minDate))}` : ''}</div>${b.month > (cf.today || new Date().toISOString().slice(0, 10)).slice(0, 7) ? '<div class="muted" style="font-size:12.5px;margin-top:6px">Só compromissos conhecidos; não inclui compras novas</div>' : ''}</button>`).join('')}</div>`;
}
function tableHTML(cf) {
  return `<div class="tablewrap"><table class="stack-m"><caption class="sr-only">Saldo por mês: abertura, fechamento, menor saldo e resultado</caption><thead><tr><th>Mês</th><th class="r">Abre</th><th class="r">Menor saldo</th><th class="r">Fecha</th><th class="r">Resultado do mês</th><th>Situação</th></tr></thead><tbody>${cf.byMonth.map((b) => `<tr><td class="first"><b>${mlabel(b.month)}</b></td><td class="r num" data-l="Abre">${money(b.opening)}</td><td class="r num" data-l="Menor saldo">${money(b.min)} <span class="muted">${esc(fshort(b.minDate))}</span></td><td class="r num" data-l="Fecha">${money(b.closing)}</td><td class="r num ${b.result < 0 ? 'neg' : 'pos'}" data-l="Resultado">${money(b.result)}</td><td data-l="Situação">${esc(b.label)}</td></tr>`).join('')}</tbody></table></div>`;
}

function accountsCard(cf) {
  const list = cf.accounts || [];
  return `<section class="card" aria-labelledby="h-acc"><div class="row-between"><div><h3 id="h-acc">Contas e saldos informados</h3><p class="sub">O app não lê o banco: o saldo é o que você informa. Atualize quando quiser (o último saldo vale como ponto de partida).</p></div>
    <button class="btn sm" type="button" id="accNew">${icon('plus', 'sm')} Nova conta</button></div>
    ${list.length ? `<ul class="agenda">${list.map((a) => `<li class="ag" style="grid-template-columns:minmax(0,1fr) auto auto"><div class="what"><b>${esc(a.name)}${a.active ? '' : ' <span class="tag">arquivada</span>'}</b><small>${a.balance === null || a.balance === undefined ? 'sem saldo informado: os compromissos ligados a ela saem da conta principal' : `informado em ${esc(fdate(a.balance_date))}${a.stale ? ` · <span class="neg">desatualizado há ${a.daysOld} dias</span>` : a.daysOld ? ` · há ${a.daysOld} dia(s)` : ' · hoje'}`}${(a.origins || []).map((o) => ` · extrato vinculado: ${esc(o.org || 'banco')} ${esc(o.acct_mask)} <button class="link" type="button" data-unlink="${a.id}:${o.id}" aria-label="Desvincular extrato ${esc(o.acct_mask)}">desvincular</button>`).join('')}</small></div>
      <div class="amt num">${a.balance === null || a.balance === undefined ? '—' : esc(sgn(a.balance))}</div>
      <div class="act" style="grid-column:auto;display:flex;gap:6px"><button class="btn sm primary" type="button" data-bal="${a.id}">Atualizar saldo</button><button class="btn sm" type="button" data-ren="${a.id}" aria-label="Renomear ${esc(a.name)}">${icon('edit', 'sm')}</button><button class="btn sm danger" type="button" data-del="${a.id}" aria-label="Remover ${esc(a.name)}">${icon('trash', 'sm')}</button></div></li>`).join('')}</ul>` : emptyState('Nenhuma conta cadastrada ainda.')}</section>`;
}

export async function render() {
  const v = $('#view'); const cf = S.cash || await loadCash();
  if (cf.unavailable) { v.innerHTML = `<div class="notice warn">${icon('alert')}<div>${esc(cf.error)}</div></div>`; return; }
  const accounts = cf.accounts || [];
  if (!cf.hasAnchor) {
    v.innerHTML = `<div class="stack">${reconNotice(cf)}<section class="hero2 rise"><div class="eyebrow">${icon('bank', 'sm')} Saldo em conta</div><div class="big">Informe seu saldo de hoje</div><p class="verdict">Com o saldo de hoje e os compromissos já conhecidos (receitas, conta conjunta, faturas e parcelas), o app projeta dia a dia quando a conta pode ficar negativa. Nenhum dado sai deste computador.</p>
      <div class="hero-actions"><button class="btn primary" type="button" id="balFirst">${icon('plus', 'sm')} Informar saldo</button></div></section>${accountsCard({ accounts })}</div>`;
    $('#balFirst').addEventListener('click', () => balanceForm(accounts));
    wireCommon(accounts); enter(v); return;
  }
  const todayISO = cf.today || today(); const now = cf.daily.find((p) => p.date === todayISO) || cf.daily[cf.daily.length ? 0 : 0];
  const neg = cf.firstNegative; const known = cf.min.known;
  const verdict = neg
    ? `A conta fica negativa em ${fdate(neg.date)} (${wd(neg.date)}), ${sgn(neg.balance)}. O menor saldo é ${sgn(cf.min.balance)} em ${fdate(cf.min.date)}${known ? '' : ' (mínimo conhecido: há faturas abertas ou projetadas que ainda podem pesar)'}. Faltam ${money(cf.min.shortfall)} para não ficar no vermelho.`
    : `Sem data negativa até ${fdate(cf.endDate)} com o que já é conhecido. O menor saldo é ${sgn(cf.min.balance)} em ${fdate(cf.min.date)}${known ? '' : ' (mínimo conhecido)'}.`;
  const ask = (cf.askToday || []);
  const upcoming = cf.events.filter((e) => e.effDate >= todayISO || stateOf(e) === 'perguntar'); const showAll = $('#agAll') && $('#agAll').dataset.on === '1';
  const near = upcoming.filter((e) => e.effDate <= addDays(todayISO, 45)); const rows = (showAll ? upcoming : near).slice(0, 80);
  v.innerHTML = `<div class="stack">
    ${reconNotice(cf)}
    ${cf.stale ? `<div class="notice warn">${icon('alert')}<div>O saldo mais recente foi informado há <b>${cf.anchorAgeDays} dias</b>. A projeção parte dele e perde precisão com o tempo. <button class="link" type="button" data-bal="${cf.anchor.accountId}">Atualizar saldo agora</button></div></div>` : ''}
    <section class="hero2 ${neg ? 'neg-hero' : ''} rise" aria-label="Saldo em conta"><div class="hero-grid"><div>
      <div class="eyebrow">${icon('bank', 'sm')} Saldo em conta <span class="chip">${esc(cf.primary.name)}${cf.anchors.length > 1 ? ' + outras contas' : ''}</span><span class="chip">informado em ${esc(fdate(cf.anchor.date))}</span></div>
      <div class="big num" data-count="${now ? now.balance : cf.openingBalance}" data-k="saldo-hoje" data-fmt="money">${esc(sgn(now ? now.balance : cf.openingBalance))}</div>
      <p class="verdict">${esc(verdict)}</p>
      <div class="meta"><span>${icon('calendar', 'sm')} <b>${esc(fdate(cf.endDate))}</b> fim da projeção</span><span>1ª data negativa <b>${neg ? esc(fshort(neg.date)) : 'nenhuma'}</b></span><span>menor saldo <b>${esc(sgn(cf.min.balance))}</b></span></div>
      <div class="hero-actions"><button class="btn primary" type="button" data-bal="${cf.anchor.accountId}">${icon('refresh', 'sm')} Atualizar saldo</button>${neg ? `<button class="btn" type="button" data-drill="${esc(key('cashday', neg.date))}">Ver conta do dia ${esc(fshort(neg.date))}</button>` : ''}</div></div>
      <div class="hero-spark" id="spark" aria-hidden="true">${balanceSVG(cf, { W: 520, H: 150, spark: true })}</div></div></section>
    ${cf.assumptions.length ? `<div class="notice">${icon('info')}<div><b>O que foi suposto:</b><ul style="margin:4px 0 0;padding-left:18px">${cf.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div></div>` : ''}
    ${overdueCard(cf)}
    ${ask.length ? `<section class="card" aria-labelledby="h-ask"><h3 id="h-ask">Precisamos saber de hoje</h3><p class="sub">Estes compromissos caem no mesmo dia do saldo informado. Se você já pagou, o saldo informado já os considera; se não, o app desconta.</p><ul class="agenda">${ask.map(agendaRow).join('')}</ul></section>` : ''}
    <section class="card" aria-labelledby="h-line"><div class="row-between"><div><h3 id="h-line">Saldo projetado, dia a dia</h3><p class="sub">Parte do saldo informado e aplica cada receita, conta conjunta, fatura e parcela na data efetiva. A linha vermelha abaixo do zero é o cheque especial: passe o mouse ou use as setas para ler cada dia; clique para ver a conta do dia.</p></div>
      <div class="viewtab"><span class="muted" style="align-self:center;font-size:13px">Período</span>${[[30, '30 dias'], [90, '90 dias'], [180, '6 meses'], [400, '12 meses']].map(([n, l]) => `<button class="btn sm" type="button" data-range="${n}" aria-pressed="${range === n}">${l}</button>`).join('')}<button class="btn sm" type="button" id="vwChart" aria-pressed="true">Gráfico</button><button class="btn sm" type="button" id="vwTable" aria-pressed="false">Tabela por mês</button></div></div>
      <div class="legend"><span><i class="line" style="background:var(--s1)"></i>Saldo acima de zero</span><span><i class="line" style="background:var(--s-neg)"></i>Saldo negativo</span><span><i style="background:var(--s-pos);border-radius:50%"></i>Entradas do dia (salário, receitas): o saldo sobe antes das saídas do mesmo dia</span><span><i style="background:var(--s1);border-radius:50%"></i>Saldo informado ${esc(money(cf.anchor.balance))}</span><span><i style="background:var(--s-neg);border-radius:50%"></i>1ª data negativa</span></div>
      <div id="balBox" class="chart chart-scroll"><div class="chart" style="min-width:640px">${balanceSVG(slice(cf), { sel: null })}</div></div><div id="balTable" class="hidden">${tableHTML(cf)}</div></section>
    <section class="stack" aria-labelledby="h-months"><h3 id="h-months">Mês a mês</h3>${monthCards(cf)}<p class="muted" style="font-size:12.5px">“mínimo conhecido” = o mês ainda tem fatura aberta ou só parcelas projetadas; o valor real pode ser pior. O resultado do mês é receitas menos saídas do mês de vencimento, diferente do saldo.</p></section>
    <div class="grid g2">
      <section class="card" aria-labelledby="h-ag"><div class="row-between"><div><h3 id="h-ag">Agenda de compromissos</h3><p class="sub">${showAll ? 'Todos os próximos' : 'Próximos 45 dias'}, com o saldo depois de cada um.</p></div>${upcoming.length > near.length ? `<button class="btn sm" type="button" id="agAll" data-on="${showAll ? 1 : 0}">${showAll ? 'Só 45 dias' : `Ver tudo (${upcoming.length})`}</button>` : ''}</div>
        ${rows.length ? `<ul class="agenda">${rows.map(agendaRow).join('')}</ul>` : emptyState('Nenhum compromisso previsto.')}</section>
      <div class="stack">
        ${cf.transfers.length ? `<section class="card" aria-labelledby="h-tr"><h3 id="h-tr">Transferências a fazer</h3><p class="sub">Compromissos de contas sem saldo informado que saem da sua conta principal.</p><ul class="agenda">${cf.transfers.slice(0, 5).map((t) => `<li class="ag" style="grid-template-columns:minmax(0,1fr)"><div class="what"><b style="white-space:normal">${esc(t.text)}</b><small>${esc(t.note)}</small></div></li>`).join('')}</ul>${cf.transfers.length > 5 ? `<p class="muted" style="margin-top:8px">+ ${cf.transfers.length - 5} nos próximos meses.</p>` : ''}</section>` : ''}
        ${(cf.suggestions || []).length ? `<section class="card" aria-labelledby="h-sg"><h3 id="h-sg">Parece que já foi pago</h3><p class="sub">Encontramos nos extratos importados lançamentos com o mesmo valor. Só marcamos se você confirmar.</p><ul class="agenda">${cf.suggestions.map((s) => `<li class="ag" style="grid-template-columns:minmax(0,1fr) auto"><div class="what"><b style="white-space:normal">${esc(s.label)}</b><small>${esc(s.descr)} · ${esc(fdate(s.txDate))} · ${esc(money(s.amount))}</small></div><button class="btn sm primary" type="button" data-mark="${esc(s.key)}" data-act="paid" data-date="${esc(s.txDate)}">Marcar pago</button></li>`).join('')}</ul></section>` : ''}
        ${accountsCard(cf)}</div></div></div>`;
  const draw = () => { const box = $('#balBox .chart'); box.innerHTML = balanceSVG(slice(cf), { sel: null }); const s = $('#balBox svg'); if (s) wireBalance(s, slice(cf), (date, el) => open(key('cashday', date), el)); $$('[data-range]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.range === range))); };
  $$('[data-range]').forEach((b) => b.addEventListener('click', () => { range = +b.dataset.range; draw(); }));
  const svg = $('#balBox svg'); if (svg) wireBalance(svg, slice(cf), (date, el) => open(key('cashday', date), el));
  wireTips();
  $('#vwChart').addEventListener('click', () => view(false)); $('#vwTable').addEventListener('click', () => view(true));
  const all = $('#agAll'); if (all) all.addEventListener('click', () => { all.dataset.on = all.dataset.on === '1' ? '0' : '1'; refresh(); });
  wireCommon(accounts); enter(v);
}
function view(tbl) { $('#balBox').classList.toggle('hidden', tbl); $('#balTable').classList.toggle('hidden', !tbl); $('#vwTable').setAttribute('aria-pressed', String(tbl)); $('#vwChart').setAttribute('aria-pressed', String(!tbl)); }
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function wireCommon(accounts) {
  const v = $('#view');
  v.addEventListener('click', onClick); // listener substituído a cada render (a view é recriada)
  async function onClick(e) {
    const b = e.target.closest('[data-mark],[data-bal],[data-ren],[data-del],[data-unlink],#accNew,#reprocS'); if (!b) return;
    e.stopPropagation();
    if (b.id === 'reprocS') { b.disabled = true; try { const x = await api('/api/reconcile/reprocess', { method: 'POST', body: '{}' }); const bad = x.results.filter((y) => y.error).length; toast(bad ? `${bad} arquivo(s) ainda com erro` : 'Conciliação reprocessada'); S.ver++; refresh(); } catch (er) { fail(er); b.disabled = false; } return; }
    if (b.dataset.unlink) { const [aid, oid] = b.dataset.unlink.split(':'); if (!(await confirmModal({ title: 'Desvincular extrato', message: 'Os próximos extratos desta origem voltarão a pedir vínculo. Saldos já importados não mudam.', confirmLabel: 'Desvincular' }))) return; try { await api(`/api/accounts/${aid}/origins/${oid}`, { method: 'DELETE' }); toast('Vínculo removido'); S.ver++; refresh(); } catch (er) { fail(er); } return; }
    if (b.dataset.mark && b.dataset.act === 'paid' && !b.dataset.date) { markForm(b.dataset.mark); return; }
    if (b.dataset.mark) { b.disabled = true; try { await api('/api/cashflow/mark', { method: 'POST', body: { key: b.dataset.mark, action: b.dataset.act, ...(b.dataset.date ? { paid_date: b.dataset.date } : {}) } }); toast(b.dataset.act === 'paid' ? 'Marcado como pago' : b.dataset.act === 'unpaid' ? 'Ok, o app desconta do saldo' : 'Marcação removida'); S.ver++; refresh(); } catch (er) { fail(er); b.disabled = false; } }
    else if (b.dataset.bal) balanceForm(accounts, +b.dataset.bal);
    else if (b.dataset.ren) renameForm(accounts.find((a) => a.id === +b.dataset.ren));
    else if (b.dataset.del) removeAccount(accounts.find((a) => a.id === +b.dataset.del));
    else if (b.id === 'accNew') newAccount();
  }
  v._h && v.removeEventListener('click', v._h); v._h = onClick;
}

// Marcar como pago COM DATA (padrão: hoje; o backend também aceita datas passadas).
function markForm(k) {
  return formModal({ title: 'Marcar como pago', intro: 'Em que dia saiu da conta? O pagamento feito antes da data do saldo informado não é descontado de novo.', submitLabel: 'Marcar pago',
    body: `<label>Data do pagamento<input name="date" type="date" value="${today()}" max="${today()}" required></label>`,
    onSubmit: async (f) => { await api('/api/cashflow/mark', { method: 'POST', body: { key: k, action: 'paid', paid_date: f.get('date') } }); toast('Marcado como pago'); S.ver++; refresh(); } });
}
function balanceForm(accounts, id = null) {
  const sel = id || (accounts[0] && accounts[0].id) || 0;
  return formModal({ title: 'Atualizar saldo', intro: 'Informe o saldo que aparece no app do banco agora. Pode ser negativo.', submitLabel: 'Salvar saldo',
    body: `<label>Conta<select name="account">${accounts.filter((a) => a.active !== false).map((a) => `<option value="${a.id}" ${a.id === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}<option value="new">+ Nova conta…</option></select></label>
      <label class="hidden" id="nn">Nome da nova conta<input name="newname" maxlength="60" placeholder="Ex.: Banco do Brasil"></label>
      <label>Saldo (R$)<input name="balance" inputmode="decimal" required placeholder="0,00" autocomplete="off"></label>
      <label>Data do saldo<input name="date" type="date" value="${today()}" max="${today()}" required></label>`,
    onMount: (dlg) => { const s = dlg.querySelector('[name=account]'); const nn = dlg.querySelector('#nn'); const f = () => { nn.classList.toggle('hidden', s.value !== 'new'); if (!accounts.length) { s.value = 'new'; nn.classList.remove('hidden'); } }; s.addEventListener('change', f); f(); },
    onSubmit: async (f) => {
      let acc = f.get('account'); const bal = parseBR(f.get('balance')); if (Number.isNaN(bal)) throw new Error('Informe o saldo, por exemplo 1.250,40 ou -300,00.');
      if (acc === 'new') { const nm = String(f.get('newname') || '').trim(); if (!nm) throw new Error('Dê um nome à conta.'); acc = (await api('/api/accounts', { method: 'POST', body: { name: nm } })).account.id; }
      await api(`/api/accounts/${acc}/balances`, { method: 'POST', body: { balance: bal, date: f.get('date') } });
      toast('Saldo atualizado'); S.ver++; refresh();
    } });
}
function newAccount() { return formModal({ title: 'Nova conta', body: '<label>Nome<input name="name" required maxlength="60" placeholder="Ex.: Nubank"></label>', submitLabel: 'Criar conta', onSubmit: async (f) => { await api('/api/accounts', { method: 'POST', body: { name: f.get('name') } }); toast('Conta criada'); refresh(); } }); }
function renameForm(a) { if (!a) return; return formModal({ title: 'Renomear conta', body: `<label>Nome<input name="name" required maxlength="60" value="${esc(a.name)}"></label>`, submitLabel: 'Salvar', onSubmit: async (f) => { await api(`/api/accounts/${a.id}`, { method: 'PUT', body: { name: f.get('name') } }); toast('Conta renomeada'); refresh(); } }); }
async function removeAccount(a) {
  if (!a) return;
  const ok = await confirmModal({ title: 'Remover conta', message: `Remover <b>${esc(a.name)}</b>? Se ela tiver saldo informado ou compromissos ligados, será apenas arquivada (os dados ficam).`, confirmLabel: 'Remover', danger: true });
  if (!ok) return; try { const r = await api(`/api/accounts/${a.id}`, { method: 'DELETE' }); toast(r.archived ? 'Conta arquivada' : 'Conta removida'); S.ver++; refresh(); } catch (e) { fail(e); }
}
