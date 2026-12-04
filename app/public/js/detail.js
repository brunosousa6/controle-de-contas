// Popup único de detalhamento (<dialog>): qualquer número/gráfico com data-drill abre aqui. Estado na URL (#/pagina?d=chave): botão Voltar do navegador fecha,
// F5 reabre. Acessível: foco preso (showModal), Esc fecha, devolve o foco ao item de origem, título ligado por aria-labelledby, sem diálogos nativos.
import { S, $, esc, api, money, mlong, loadInsights, loadCash, loadSummary } from './util.js';
import { icon, logo, toast, fail } from './ui.js';
import { buildDrill, needs, parseKey, fromC } from './drill-model.js';
import { countUp, openFrom, reduced } from './motion.js';

// Linhas de lançamentos do mês, compartilhadas com a Visão geral (calendário de calor) e com os popups.
export async function txRows(m) { if (cache.ver !== S.ver) { cache.tx.clear(); cache.inst.clear(); cache.all = null; cache.loans = null; cache.ver = S.ver; } const ck = `${m}|`; if (!cache.tx.has(ck)) cache.tx.set(ck, await api(`/api/transactions?month=${encodeURIComponent(m)}`)); return cache.tx.get(ck); }
let dlg = null; let stack = []; let origin = null; let siblings = []; let sibIdx = -1; let my = 0; let lastFocus = null;
const cache = { tx: new Map(), inst: new Map(), all: null, loans: null, ver: -1 };

const sgn = (c) => (c < 0 ? '−' : '');
const fmtC = (c) => `${sgn(c)}${money(Math.abs(c) / 100)}`;
const fmtLine = (l) => (l.tone === 'pos' || (l.c > 0 && l.signedUi) ? `+${money(l.c / 100)}` : l.c < 0 ? `−${money(-l.c / 100)}` : money(l.c / 100));

function hashParts() { const h = location.hash.replace(/^#/, ''); const i = h.indexOf('?'); return { path: i < 0 ? h : h.slice(0, i), q: new URLSearchParams(i < 0 ? '' : h.slice(i + 1)) }; }
const hashWith = (k) => { const { path, q } = hashParts(); if (k) q.set('d', k); else q.delete('d'); const s = q.toString(); return `#${path}${s ? `?${s}` : ''}`; };
export const currentKey = () => hashParts().q.get('d');

function ensure() {
  if (dlg) return dlg;
  dlg = document.createElement('dialog'); dlg.className = 'drill'; dlg.setAttribute('aria-labelledby', 'drTitle');
  document.body.appendChild(dlg);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); const b = e.target.closest && e.target.closest('[data-dr]'); if (b) { act(b); return; } const li = e.target.closest && e.target.closest('.dr-line[data-drill]'); if (li) push(li.dataset.drill); });
  dlg.addEventListener('change', (e) => { const s = e.target.closest && e.target.closest('[data-dr-cat]'); if (s) patchTx(s.dataset.drCat, { category: s.value }, 'Categoria atualizada'); });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { const li = e.target.closest && e.target.closest('.dr-line[data-drill]'); if (li) { e.preventDefault(); push(li.dataset.drill); } }
    else if (e.key === 'ArrowRight' && e.altKey) step(1); else if (e.key === 'ArrowLeft' && e.altKey) step(-1);
  });
  return dlg;
}

async function ctxFor(k) {
  const base = { d: S.data, cash: S.cash, card: S.card, tx: {}, loans: null, insights: null };
  if (cache.ver !== S.ver) { cache.tx.clear(); cache.inst.clear(); cache.all = null; cache.loans = null; cache.ver = S.ver; }
  const nd = needs(k, base);
  for (const m of nd.tx || []) { base.tx[m] = await txRows(m); }
  if (nd.inst) { if (!cache.inst.has(nd.inst)) cache.inst.set(nd.inst, await api('/api/transactions?inst_key=' + encodeURIComponent(nd.inst))); base.txInst = cache.inst.get(nd.inst); }
  if (nd.txAll) { if (!cache.all) cache.all = await api('/api/transactions'); base.txAll = cache.all; }
  if (nd.loans) { if (!cache.loans) cache.loans = await api('/api/loans'); base.loans = cache.loans; }
  if (parseKey(k).kind === 'alert') base.insights = (S.insights && S.insights.month === S.month ? S.insights : await loadInsights()).insights;
  if (!S.cash) await loadCash().catch(() => {}); base.cash = S.cash;
  return base;
}

// Um estilo por tipo de valor; o texto do rótulo continua sendo o sinal principal.
const TAGCLS = { real: 'good', pending: 'proj', predicted: 'est', projected: '', forecast: 'est', credit: 'good' };
function lineHTML(l, i) {
  const lead = l.brand || l.brandKey ? logo(l.brand, l.label) : l.color ? `<span class="dot" style="background:${esc(l.color)};margin:0"></span>` : '<span></span>';
  const val = l.tone === 'pos' ? `+${money(l.c / 100)}` : l.c < 0 ? `−${money(-l.c / 100)}` : money(l.c / 100);
  const go = l.drill ? ` data-drill="${esc(l.drill)}" tabindex="0" role="button"` : '';
  const btn = l.key && (l.state === 'a-pagar' || l.state === 'pago') ? `<button type="button" class="btn sm" data-dr="mark" data-key="${esc(l.key)}" data-to="${l.state === 'pago' ? 'clear' : 'paid'}">${l.state === 'pago' ? 'Desfazer pago' : 'Marcar pago'}</button>` : '';
  const cats = (S.data && S.data.categories) || [];
  const edit = l.txId ? `<select data-dr-cat="${l.txId}" aria-label="Categoria de ${esc(l.label)}">${cats.map((c) => `<option ${c.name === l.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select> <button type="button" class="btn sm" data-dr="ignore" data-id="${l.txId}">Ignorar</button>` : '';
  return `<li class="dr-line rise" style="--i:${Math.min(i, 10)}"${go}>${lead}<div class="lb"><b>${esc(l.label)}</b><small>${esc(l.sub || '')}${l.tag ? ` <span class="pill ${TAGCLS[l.tagKind] || 'proj'}">${esc(l.tag)}</span>` : ''} ${btn}</small>${edit ? `<div class="dr-actions" style="margin-top:4px">${edit}</div>` : ''}</div><div class="vl num ${l.tone === 'pos' ? 'pos' : ''}">${val}${l.drill ? ` ${icon('right', 'sm')}` : ''}</div></li>`;
}

// Minigráfico do popup: linha (ou barras) simples, ponto destacado no item aberto; valores nos aria-label.
function sparkHTML(sp) {
  const s = sp.spark; if (!s) return '';
  const W = 640, H = 96, p = 8; const v = s.points.map((x) => x.value); const lo = Math.min(0, ...v), hi = Math.max(0, ...v); const sp0 = (hi - lo) || 1;
  const bwid = s.bars ? Math.max(4, (W - 2 * p) / v.length - 4) : 0; const x0 = p + bwid / 2, x1 = W - p - bwid / 2; const x = (i) => x0 + (i / Math.max(1, v.length - 1)) * (x1 - x0); const y = (val) => p + (H - 2 * p) * (1 - (val - lo) / sp0); const y0 = y(0);
  let d = ''; if (s.bars) { const bw = bwid; d = v.map((val, i) => `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${Math.min(y(val), y0).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, Math.abs(y(val) - y0)).toFixed(1)}" rx="2" fill="${val < 0 ? 'var(--s-neg)' : 'var(--s1)'}" opacity="${i === s.at ? 1 : 0.55}"/>`).join(''); }
  else { let path = `M${x(0).toFixed(1)} ${y(v[0]).toFixed(1)}`; for (let i = 1; i < v.length; i++) path += s.step ? `L${x(i).toFixed(1)} ${y(v[i - 1]).toFixed(1)}L${x(i).toFixed(1)} ${y(v[i]).toFixed(1)}` : `L${x(i).toFixed(1)} ${y(v[i]).toFixed(1)}`; d = `<path d="${path}" fill="none" stroke="var(--s1)" stroke-width="2" stroke-linejoin="round"/>`; }
  const dot = s.at >= 0 ? `<circle cx="${x(s.at).toFixed(1)}" cy="${y(v[s.at]).toFixed(1)}" r="4" fill="var(--text)" stroke="var(--surface)" stroke-width="2"/>` : '';
  const label = `${s.title}: de ${money(v[0])} a ${money(v[v.length - 1])}; menor ${money(Math.min(...v))}, maior ${money(Math.max(...v))}`;
  return `<div class="dr-sparkbox"><h4>${esc(s.title)}</h4><svg class="dr-spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}"><line x1="${p}" x2="${W - p}" y1="${y0.toFixed(1)}" y2="${y0.toFixed(1)}" stroke="var(--text-3)" stroke-width="1"/>${d}${dot}</svg><p class="dr-note">${esc(s.points[0].label)} a ${esc(s.points[s.points.length - 1].label)}</p></div>`;
}

function body(sp) {
  const chk = sp.check ? (sp.check.ok ? `<span class="dr-tag pill good">confere com o total</span>` : `<span class="dr-tag pill bad">difere em ${esc(money(Math.abs(sp.check.diffC) / 100))} do total</span>`) : '';
  const sumLine = sp.lines.length ? `<li class="dr-line sum"><span></span><div class="lb"><b>Soma dos itens</b><small>${sp.lines.length} linha(s) ${chk}</small></div><div class="vl num">${esc(fmtC(sp.sumC))}</div></li>` : '';
  const extra = (sp.extra || []).map((x) => `<li class="dr-line"><span></span><div class="lb"><b>${esc(x.label)}</b></div><div class="vl num ${x.text ? 'muted' : x.tone === 'neg' ? 'neg' : x.tone === 'pos' ? 'pos' : ''}">${x.text ? esc(x.text) : esc(fmtC(x.c))}</div></li>`).join('');
  const imp = sp.kind === 'alert' ? `<p class="dr-note">${sp.exact ? `Valor exato dos lançamentos no mês: <b>${esc(money(sp.impactMonthly))}</b>. Nada foi estimado nem multiplicado por 12.` : sp.impactMonthly > 0 ? `Impacto estimado: <b>${esc(money(sp.impactMonthly))}</b>/mês · ${esc(money(sp.impactYearly))}/ano.` : 'Sem valor estimado.'}${sp.oneOff ? ` ${esc(sp.oneOff.text || '')}` : ''}</p>${sp.action ? `<p><b>O que fazer:</b> ${esc(sp.action)}</p>` : ''}` : '';
  const links = (sp.links || []).map((l) => `<a class="btn sm" href="${esc(l.href)}" data-dr="nav">${esc(l.label)}</a>`).join('');
  const go = sp.goMonth ? `<button class="btn sm primary" type="button" data-dr="month" data-m="${esc(sp.month)}">Abrir ${esc(mlong(sp.month))} na tela</button>` : '';
  return `<div class="dr-body">${imp}${sparkHTML(sp)}${sp.lines.length ? `<ul class="dr-lines" aria-label="Itens">${sp.lines.map(lineHTML).join('')}${sumLine}</ul>` : `<p class="muted">${esc(sp.emptyText || 'Nenhum item para mostrar.')}</p>`}${extra ? `<ul class="dr-lines" aria-label="Comparação">${extra}</ul>` : ''}${(sp.notes || []).map((n) => `<p class="dr-note">${icon('info', 'sm')} ${esc(n)}</p>`).join('')}${links || go ? `<div class="dr-actions">${go}${links}</div>` : ''}</div>`;
}

function render(sp, k) {
  const d = ensure(); const lead = sp.brand ? logo(sp.brand, sp.title, 'lg') : sp.color ? `<span class="dot" style="background:${esc(sp.color)};width:14px;height:14px"></span>` : '';
  const many = siblings.length > 1; const back = stack.length > 1;
  d.innerHTML = `<div class="dr" role="document"><div class="dr-head"><div class="dr-top"><div class="dr-nav">${back ? `<button type="button" class="btn sm" data-dr="back">${icon('left', 'sm')} Voltar</button>` : ''}${many ? `<button type="button" class="btn sm icon" data-dr="prev" aria-label="Item anterior">${icon('left', 'sm')}</button><button type="button" class="btn sm icon" data-dr="next" aria-label="Próximo item">${icon('right', 'sm')}</button><span class="muted" style="font-size:12.5px">${sibIdx + 1} de ${siblings.length}</span>` : ''}</div>
    <button type="button" class="btn sm icon" data-dr="close" aria-label="Fechar detalhamento">${icon('x', 'sm')}</button></div>
    <div class="dr-title">${lead}<div style="min-width:0"><h3 id="drTitle" tabindex="-1">${esc(sp.title)}</h3><p>${esc(sp.sub || '')}</p></div></div>${sp.total === null || sp.total === undefined ? '' : `<div>${(() => { const t = sp.total; return `<div class="dr-total num ${sp.isCredit && t < 0 ? 'pos' : t < 0 ? 'neg' : ''}" ${sp.isCredit && t < 0 ? '' : `data-count="${fromC(t)}" data-k="dr-total" data-fmt="money"`}>${esc(sp.isCredit && t < 0 ? `Crédito de ${money(-t / 100)}` : fmtC(t))}</div><div class="dr-note">${esc(sp.totalLabel || '')}</div>`; })()}</div>`}</div>${body(sp)}</div>`;
  countUp(d);
}

async function show(k, { replace = false, fromEl = null } = {}) {
  const id = ++my; const d = ensure(); let sp;
  try { const ctx = await ctxFor(k); if (id !== my) return; sp = buildDrill(k, ctx); } catch (e) { if (id !== my) return; fail(e); return; }
  if (!sp) { toast('Não há detalhe para este item.', 'bad'); if (!d.open) return; return; }
  if (stack[stack.length - 1] !== k) stack.push(k);
  render(sp, k);
  const wasOpen = d.open; if (!wasOpen) { lastFocus = fromEl || document.activeElement; d.showModal(); openFrom(d, fromEl); }
  const url = hashWith(k); if (currentKey() !== k) { if (replace || wasOpen) history.replaceState(null, '', url); else history.pushState(null, '', url); }
  const h = d.querySelector('#drTitle'); if (h) h.focus({ preventScroll: true });
}

export function open(k, el, group) {
  stack = []; siblings = []; sibIdx = -1; origin = el || null;
  if (el && el.dataset && el.dataset.drillGroup) { const g = el.dataset.drillGroup; const els = [...document.querySelectorAll(`[data-drill-group="${g}"]`)].filter((x, i, a) => a.findIndex((y) => y.dataset.drill === x.dataset.drill) === i); siblings = els.map((x) => x.dataset.drill); sibIdx = siblings.indexOf(k); }
  return show(k, { fromEl: el });
}
function push(k) { siblings = []; sibIdx = -1; return show(k, { replace: true }); }
function step(n) { if (siblings.length < 2) return; sibIdx = (sibIdx + n + siblings.length) % siblings.length; stack = []; show(siblings[sibIdx], { replace: true }); }
export function close({ fromPop = false } = {}) {
  my++; if (!dlg || !dlg.open) return;
  const run = () => { dlg.close(); dlg.innerHTML = ''; stack = []; if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true }); lastFocus = null; };
  if (!fromPop && currentKey()) { history.replaceState(null, '', hashWith(null)); }
  run();
}
function act(b) {
  const a = b.dataset.dr;
  if (a === 'close') close(); else if (a === 'prev') step(-1); else if (a === 'next') step(1);
  else if (a === 'back') { stack.pop(); const k = stack.pop(); if (k) show(k, { replace: true }); }
  else if (a === 'nav') close();
  else if (a === 'month') { S.month = b.dataset.m; close(); window.dispatchEvent(new CustomEvent('month-picked')); }
  else if (a === 'mark') mark(b);
  else if (a === 'ignore') patchTx(b.dataset.id, { ignored: true }, 'Lançamento ignorado (não entra nas somas)');
}
async function patchTx(id, body, msg) {
  try { await api('/api/transactions/' + id, { method: 'PATCH', body }); toast(msg); S.ver++; await loadSummary(); const k = stack[stack.length - 1]; stack.pop(); await show(k, { replace: true }); window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: true } })); }
  catch (e) { fail(e); }
}
async function mark(b) {
  b.disabled = true;
  try { await api('/api/cashflow/mark', { method: 'POST', body: { key: b.dataset.key, action: b.dataset.to } }); S.ver++; await loadCash(); toast(b.dataset.to === 'paid' ? 'Marcado como pago' : 'Marcação removida'); const k = stack[stack.length - 1]; stack.pop(); await show(k, { replace: true }); window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: true } })); }
  catch (e) { fail(e); b.disabled = false; }
}

// Sincroniza com a URL (botão Voltar/Avançar e F5).
export function sync() {
  const k = currentKey();
  if (!k) { if (dlg && dlg.open) close({ fromPop: true }); return; }
  if (!dlg || !dlg.open || stack[stack.length - 1] !== k) { stack = []; siblings = []; sibIdx = -1; show(k, { replace: true }); }
}
export function wire() {
  // Delegação: qualquer [data-drill] (clique ou Enter/Espaço) abre o popup, exceto dentro do próprio popup (que navega por push).
  document.addEventListener('click', (e) => {
    const t = e.target.closest && e.target.closest('[data-drill]'); if (!t || (dlg && dlg.contains(t))) return;
    if (e.target.closest('a,button:not([data-drill]),select,input') && !t.matches('a,button')) { const inner = e.target.closest('a,select,input,button'); if (inner && inner !== t && t.contains(inner)) return; }
    e.preventDefault(); open(t.dataset.drill, t);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-drill]:not(button):not(a)') && !(dlg && dlg.contains(e.target))) { e.preventDefault(); open(e.target.dataset.drill, e.target); }
  });
  addEventListener('popstate', sync);
}
