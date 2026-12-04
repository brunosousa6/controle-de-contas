// Componentes de interface: ícones SVG inline, toast, modais próprios (sem confirm/alert), logos, barras e estados.
import { $, esc, money, pctFmt } from './util.js';

const ICONS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10 21a2 2 0 0 0 4 0"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
  bank: '<path d="M3 10l9-6 9 6"/><path d="M5 10v8M9 10v8M15 10v8M19 10v8"/><path d="M3 20h18"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  upload: '<path d="M12 16V4"/><path d="M7 9l5-5 5 5"/><path d="M4 20h16"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/>',
  moon: '<path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>',
  wallet: '<path d="M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 7l2-3h12"/><circle cx="16.5" cy="13.5" r="1.2"/>',
  octagon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/>',
  mark: '<path d="M3 17l6-7 4 4 8-10"/>',
  repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.2"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r=".8"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  'trending-up': '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  'trending-down': '<path d="M3 7l6 6 4-4 8 8"/><path d="M15 17h6v-6"/>',
  minus: '<path d="M5 12h14"/>',
};
export const icon = (n, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[n] || ''}</svg>`;

// ---------- toast ----------
export function toast(msg, kind = '') {
  const t = $('#toast'); t.textContent = msg; t.className = `toast ${kind}`;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), kind === 'bad' ? 6000 : 3500);
}
export const fail = (e) => { if (!e || e.silent) return; toast(e.message || 'Erro', 'bad'); };

// ---------- modais (<dialog>) ----------
function mount(html) {
  const dlg = document.createElement('dialog');
  dlg.innerHTML = html;
  document.body.appendChild(dlg);
  const prev = document.activeElement;
  // Mudou a ROTA (#/pagina): o modal da página anterior fecha como cancelado (a mudança só do detalhamento, ?d=, não conta).
  const routeOf = () => String(location.hash || '').split('?')[0]; const route0 = routeOf();
  const onRoute = () => { if (routeOf() !== route0) done(false); };
  const done = (v) => { window.removeEventListener('hashchange', onRoute); if (dlg.open) dlg.close(); dlg.remove(); if (prev && prev.isConnected) prev.focus(); dlg._res(v); };
  window.addEventListener('hashchange', onRoute);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) done(false); });
  const p = new Promise((res) => { dlg._res = res; });
  dlg.showModal();
  return { dlg, done, p };
}

// Formulário em modal. onSubmit(formData, form) pode lançar erro: a mensagem aparece no próprio modal.
export function formModal({ title, intro = '', body, submitLabel = 'Salvar', danger = false, onSubmit, onMount }) {
  const { dlg, done, p } = mount(`<form method="dialog">
    <h3>${esc(title)}</h3>${intro ? `<p class="muted">${intro}</p>` : ''}
    ${body}
    <div class="err" role="alert" data-err></div>
    <div class="actions"><button type="button" class="btn" data-cancel>Cancelar</button><button type="submit" class="btn ${danger ? 'danger solid' : 'primary'}" data-ok>${esc(submitLabel)}</button></div></form>`);
  const form = dlg.querySelector('form'); const err = dlg.querySelector('[data-err]'); const ok = dlg.querySelector('[data-ok]');
  dlg.querySelector('[data-cancel]').addEventListener('click', () => done(false));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = ''; ok.disabled = true;
    try { await onSubmit(new FormData(form), form); done(true); }
    catch (er) { if (!er.silent) err.textContent = er.message || 'Erro'; ok.disabled = false; }
  });
  if (onMount) onMount(dlg, form);
  const first = form.querySelector('input:not([type=hidden]),select,textarea'); if (first && !danger) first.focus();
  return p;
}

export function confirmModal({ title, message, confirmLabel = 'Confirmar', danger = false }) {
  return formModal({ title, body: `<p>${message}</p>`, submitLabel: confirmLabel, danger, onSubmit: async () => {} }).then((v) => !!v);
}

// ---------- logos ----------
const DARK_CHIP = new Set(['brasilparalelo']); // marcas de traço branco: chip escuro nos dois temas
const OVERRIDE = { wellhub: 'derived/wellhub.png', mercadolivre: 'derived/mercadolivre.png' }; // derivados recortados (margens grandes nos originais)
const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const lum = (hex) => { const m = /^#?([\da-f]{6})$/i.exec(hex || ''); if (!m) return null; const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const textOn = (hex) => ((lum(hex) ?? 0) > 0.42 ? '#111' : '#fff');
const initialOf = (s) => (String(s || '?').trim().match(/[A-Za-zÀ-ÿ0-9]/) || ['?'])[0].toUpperCase();
function initialColor(brand, label) {
  const l = brand && lum(brand.color);
  if (brand && brand.color && l !== null && l < 0.5) return brand.color;
  return `hsl(${hash(label || (brand && brand.name) || '?') % 360} 42% 34%)`;
}
export function logo(brand, label, size = '') {
  const sz = size ? ` lg-${size}` : '';
  const name = (brand && brand.name) || label || '';
  if (brand && brand.file) {
    const f = OVERRIDE[brand.key] || brand.file;
    return `<span class="lg${sz}${DARK_CHIP.has(brand.key) ? ' dk' : ''}"><img class="lg-img" src="/logos/${esc(f)}" alt="Logo ${esc(name)}" data-i="${esc(initialOf(name))}" data-c="${esc(initialColor(brand, name))}" loading="lazy" decoding="async"></span>`;
  }
  const c = initialColor(brand, name);
  return `<span class="lg lg-initial${sz}" style="--lgc:${esc(c)};--lgt:${/^#/.test(c) ? textOn(c) : '#fff'}" role="img" aria-label="Sem logo: ${esc(name)}">${esc(initialOf(name))}</span>`;
}
// Imagem quebrada vira inicial colorida (CSP não permite onerror inline).
document.addEventListener('error', (e) => {
  const im = e.target;
  if (!(im instanceof HTMLImageElement) || !im.classList.contains('lg-img')) return;
  const sp = im.parentElement; sp.classList.add('lg-initial'); sp.style.setProperty('--lgc', im.dataset.c); sp.style.setProperty('--lgt', '#fff');
  sp.classList.remove('dk'); sp.setAttribute('role', 'img'); sp.setAttribute('aria-label', im.alt); sp.textContent = im.dataset.i;
}, true);

// ---------- barras ordenadas ----------
// items: [{name,value,brand?}]; max = maior valor; total = para percentual (opcional)
// Todas as linhas têm a MESMA grade (coluna do logo fixa de 40px + trilha), então as trilhas começam no mesmo x; item.drill torna a linha clicável.
export function barList(items, { total = 0, logos = false, group = '' } = {}) {
  if (!items.length) return '';
  const mx = Math.max(...items.map((i) => i.value), 1);
  return `<ul class="bars">${items.map((i, n) => {
    const pc = total > 0 ? `<span class="pc num">${pctFmt((i.value / total) * 100)}</span>` : '';
    const drill = i.drill ? ` data-drill="${esc(i.drill)}" ${group ? `data-drill-group="${esc(group)}" ` : ''}tabindex="0" role="button" aria-label="${esc(i.name)}: ${esc(money(i.value))}. Ver detalhes"` : '';
    return `<li class="bar rise${logos ? '' : ' nolg'}" style="--i:${Math.min(n, 12)}"${drill}>${logos ? logo(i.brand, i.name) : ''}<div class="nm"><span title="${esc(i.name)}">${esc(i.name)}</span><span class="num"><b>${money(i.value)}</b>${pc}</span></div><div class="tr" aria-hidden="true"><div class="fl grow-x" data-flip="${esc(i.key || i.name)}" style="width:${Math.max(2, (i.value / mx) * 100)}%${i.color ? `;--bc:${esc(i.color)}` : ''}"></div></div></li>`;
  }).join('')}</ul>`;
}

// ---------- estados ----------
export const skeleton = (n = 3) => `<div class="stack" aria-busy="true" aria-label="Carregando"><div class="skel hero"></div>${'<div class="skel"></div>'.repeat(Math.max(0, n - 1))}</div>`;
export const emptyState = (msg, extra = '') => `<div class="state">${icon('info')}<p>${msg}</p>${extra}</div>`;
export const errorState = (msg) => `<div class="state" role="alert">${icon('alert')}<p><b>Não foi possível carregar.</b><br>${esc(msg)}</p><button class="btn" type="button" data-retry>${icon('refresh', 'sm')} Tentar de novo</button></div>`;

export const SEV = {
  critical: { label: 'Crítico', ic: 'octagon' },
  warning: { label: 'Atenção', ic: 'alert' },
  info: { label: 'Informativo', ic: 'info' },
  good: { label: 'Tudo certo', ic: 'check' },
};
