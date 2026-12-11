// Controle de Contas v2 — ponto de entrada: login, tema, navegação por hash, filtros globais (mês de vencimento da fatura e cartão),
// transições entre páginas e interpolação ao trocar de mês. A URL guarda a página e o detalhamento aberto (#/visao?d=...).
import { S, $, $$, esc, api, mlong, destroyCharts, loadInsights, loadCash } from './js/util.js';
import { icon, toast, fail, skeleton, errorState } from './js/ui.js';
import { ranked } from './js/pages/alerts.js';
import { snapshot, flip, finalizeAll, transition, reduced } from './js/motion.js';
import { wire as wireDrill, sync as syncDrill, close as closeDrill } from './js/detail.js';

// Menu em 4 grupos (g = grupo). A ordem aqui é a ordem no menu; todas as 15 rotas #/<id> continuam as mesmas.
const GROUPS = [
  { id: 'inicio', label: 'Início' },
  { id: 'movimentacoes', label: 'Movimentações' },
  { id: 'planejamento', label: 'Planejamento' },
  { id: 'configuracoes', label: 'Configurações' },
];
const PAGES = [
  { id: 'visao', g: 'inicio', label: 'Visão geral', ic: 'home', month: true, card: true, mod: () => import('./js/pages/overview.js') },
  { id: 'saldo', g: 'inicio', label: 'Saldo em conta', ic: 'wallet', month: false, card: false, mod: () => import('./js/pages/saldo.js') },
  { id: 'alertas', g: 'inicio', label: 'Alertas', ic: 'bell', month: true, card: false, mod: () => import('./js/pages/alerts.js') },
  { id: 'lancamentos', g: 'movimentacoes', label: 'Lançamentos', ic: 'list', month: true, card: true, mod: () => import('./js/pages/tx.js') },
  { id: 'cartoes', g: 'movimentacoes', label: 'Cartões', ic: 'card', month: true, card: false, mod: () => import('./js/pages/cards.js') },
  { id: 'parcelas', g: 'movimentacoes', label: 'Parcelas', ic: 'calendar', month: true, card: true, mod: () => import('./js/pages/inst.js') },
  { id: 'emprestimos', g: 'movimentacoes', label: 'Empréstimos', ic: 'bank', month: false, card: false, mod: () => import('./js/pages/loans.js') },
  { id: 'movimentos', g: 'movimentacoes', label: 'Movimentos bancários', ic: 'archive', month: false, card: false, mod: () => import('./js/pages/movimentos.js') },
  { id: 'conciliacao', g: 'movimentacoes', label: 'Conciliação', ic: 'check', month: false, card: false, mod: () => import('./js/pages/conciliacao.js') },
  { id: 'importar', g: 'movimentacoes', label: 'Importar', ic: 'upload', month: false, card: false, mod: () => import('./js/pages/imports.js') },
  { id: 'assinaturas', g: 'planejamento', label: 'Assinaturas', ic: 'repeat', month: false, card: false, mod: () => import('./js/pages/subs.js') },
  { id: 'previsoes', g: 'planejamento', label: 'Previsões', ic: 'target', month: false, card: false, mod: () => import('./js/pages/forecasts.js') },
  { id: 'receitas', g: 'planejamento', label: 'Receitas', ic: 'plus', month: false, card: false, mod: () => import('./js/pages/income.js') },
  { id: 'categorias', g: 'configuracoes', label: 'Categorias', ic: 'tag', month: false, card: false, mod: () => import('./js/pages/categories.js') },
  { id: 'conta', g: 'configuracoes', label: 'Minha conta', ic: 'user', month: false, card: false, mod: () => import('./js/pages/account.js') },
];
let token = 0; let cards = []; let alertCount = 0; let started = false; let lastRoute = '';

// ---------- tema ----------
const sysDark = () => matchMedia('(prefers-color-scheme: dark)').matches;
const effective = () => document.documentElement.dataset.theme || (sysDark() ? 'dark' : 'light');
function applyTheme(t) { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; }
function themeBtn() { const d = effective() === 'dark'; $('#themeBtn').innerHTML = `${icon(d ? 'sun' : 'moon', 'sm')} ${d ? 'Tema claro' : 'Tema escuro'}`; $('#themeBtn').setAttribute('aria-label', d ? 'Mudar para o tema claro' : 'Mudar para o tema escuro'); }
try { applyTheme(localStorage.getItem('tema')); } catch { /* sem storage */ }
$('#themeBtn').addEventListener('click', () => { const t = effective() === 'dark' ? 'light' : 'dark'; applyTheme(t); try { localStorage.setItem('tema', t); } catch { /* ok */ } themeBtn(); if (started) render(true, true); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { themeBtn(); if (started && !document.documentElement.dataset.theme) render(true, true); });

// ---------- login ----------
const mark = icon('mark');
$('#loginMark').innerHTML = mark; $('#brandMark').innerHTML = mark;
$('#menuBtn').innerHTML = icon('menu'); $('#quickImport').insertAdjacentHTML('afterbegin', icon('upload', 'sm') + ' '); $('#prevM').innerHTML = icon('left'); $('#nextM').innerHTML = icon('right');
function showLogin() { started = false; closeDrill(); $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); const u = $('#loginForm [name=username]'); if (u) u.focus(); }
window.addEventListener('auth-required', showLogin);
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const f = new FormData(e.target); $('#loginErr').textContent = '';
  try { await api('/api/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } }); e.target.reset(); boot(); }
  catch (err) { $('#loginErr').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); location.hash = ''; showLogin(); });

// ---------- menu e filtros ----------
function navLink(p, cur) {
  const badge = p.id === 'alertas' && alertCount ? `<span class="count" aria-label="${alertCount} alertas graves">${alertCount}</span>` : '';
  return `<li><a href="#/${p.id}" ${p.id === cur ? 'aria-current="page"' : ''}>${icon(p.ic)}<span>${p.label}</span>${badge}</a></li>`;
}
function buildNav() {
  const cur = route().page.id;
  $('#nav').innerHTML = GROUPS.map((g) => `<section class="nav-group" aria-labelledby="ng-${g.id}"><h2 class="nav-h" id="ng-${g.id}">${g.label}</h2><ul>${PAGES.filter((p) => p.g === g.id).map((p) => navLink(p, cur)).join('')}</ul></section>`).join('');
}
const side = (open) => { $('#side').classList.toggle('open', open); $('#scrim').classList.toggle('open', open); $('#menuBtn').setAttribute('aria-expanded', String(open)); };
$('#menuBtn').addEventListener('click', () => side(!$('#side').classList.contains('open')));
$('#scrim').addEventListener('click', () => side(false));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') side(false); });
$('#nav').addEventListener('click', (e) => { if (e.target.closest('a')) side(false); });
$('#quickImport').addEventListener('click', () => side(false));

function fillMonths() {
  const d = S.data; const sel = $('#monthSel');
  sel.innerHTML = d.months.map((m) => `<option value="${m}">${mlong(m)}${m > d.nowMonth ? ' (proj.)' : ''}</option>`).join('');
  sel.value = S.month; $('#projBadge').classList.toggle('hidden', S.month <= d.nowMonth);
}
function fillCards() {
  const sel = $('#cardSel');
  sel.innerHTML = `<option value="">Todos os cartões</option>${cards.filter((c) => c.active).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}`;
  sel.value = S.card || '';
}
$('#monthSel').addEventListener('change', (e) => { S.month = e.target.value; render(true); });
const step = (k) => { const ms = S.data.months, i = ms.indexOf(S.month) + k; if (i >= 0 && i < ms.length) { S.month = ms[i]; render(true); } };
$('#prevM').addEventListener('click', () => step(-1)); $('#nextM').addEventListener('click', () => step(1));
$('#cardSel').addEventListener('change', (e) => { S.card = e.target.value || null; render(true); });
window.addEventListener('month-picked', () => { render(true); });
window.addEventListener('refresh', (e) => { S.ver++; render(true, !!(e.detail && e.detail.keep)); });

// ---------- rotas ----------
function route() {
  const raw = location.hash.replace(/^#\/?/, ''); const h = raw.split('?')[0].split('/');
  const page = PAGES.find((p) => p.id === h[0]) || PAGES[0];
  return { page, arg: h[1] || null };
}
const routeId = () => { const r = route(); return `${r.page.id}/${r.arg || ''}`; };
// Só a resposta da ÚLTIMA troca pode gravar no estado: respostas antigas (cliques rápidos) são descartadas antes de tocar em S.
async function loadAll(page, my) {
  const q = new URLSearchParams(); if (S.month) q.set('month', S.month); if (S.card && page.card) q.set('card', S.card);
  const [data, cs] = await Promise.all([api('/api/summary?' + q), api('/api/cards'), loadCash()]);
  if (my !== token) return false;
  S.data = data; S.month = data.month; S.nowMonth = data.nowMonth; cards = cs;
  if (S.card && !cards.some((c) => String(c.id) === String(S.card) && c.active)) S.card = null;
  return true;
}
// Trocar de mês/cartão (same) mantém a tela e interpola números, barras e cascata (FLIP); trocar de página mostra o esqueleto e faz a transição.
async function render(same = false, keepScroll = false) {
  const my = ++token; const { page, arg } = route(); const v = $('#view'); const y = window.scrollY;
  finalizeAll(); destroyCharts(); buildNav();
  $('#title').textContent = page.id === 'cartoes' && arg ? 'Cartão' : page.label; document.title = `${page.label} · Controle de Contas`;
  $('#monthpick').classList.toggle('hidden', !page.month); $('#cardpick').classList.toggle('hidden', !page.card);
  const snap = same && v.children.length && !v.querySelector('.skel') ? snapshot(v) : null;
  if (same) v.classList.add('busy'); else v.innerHTML = skeleton();
  try {
    if (!(await loadAll(page, my))) return;
    fillMonths(); fillCards(); $('#cardpick').classList.toggle('hidden', !page.card || !cards.some((c) => c.active));
    const mod = await page.mod(); if (my !== token) return;
    const paint = async () => {
      if (my !== token) return;
      v.classList.toggle('same', same);
      if (page.id === 'cartoes' && arg) { const c = await import('./js/pages/cards.js'); await c.renderDetail(arg); $('#title').textContent = ((cards.find((x) => String(x.id) === arg) || {}).name) || 'Cartão'; }
      else if (page.id === 'cartoes') await mod.renderList();
      else await mod.render();
    };
    if (!same && !keepScroll) await transition(paint); else await paint();
    if (my !== token) return;
    v.classList.remove('busy'); if (snap) flip(v, snap);
    if (keepScroll || same) window.scrollTo(0, y);
    refreshAlertCount(my);
  } catch (e) {
    if (my !== token || e.silent) return;
    v.classList.remove('busy'); v.innerHTML = errorState(e.message); const b = $('[data-retry]', v); if (b) b.addEventListener('click', () => render(true));
  }
}
async function refreshAlertCount(my) {
  try { const r = await loadInsights(); if (my !== token) return; const n = ranked(r.insights || []).filter((i) => i.id === 'saldo-negativo' || i.severity === 'critical' || i.severity === 'warning').length; if (n !== alertCount) { alertCount = n; buildNav(); } } catch { /* silencioso */ }
}
window.addEventListener('hashchange', () => {
  const id = routeId();
  if (id === lastRoute) { syncDrill(); return; } // só o detalhamento mudou (?d=)
  lastRoute = id; closeDrill({ fromPop: true }); render(false); const t = $('#title'); t.focus({ preventScroll: true }); window.scrollTo(0, 0);
});

async function boot() {
  try { const me = await api('/api/me'); $('#whoami').textContent = me.username; } catch { return showLogin(); }
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden'); started = true; themeBtn();
  lastRoute = routeId(); await render(false); syncDrill();
}
wireDrill();
themeBtn();
boot();
