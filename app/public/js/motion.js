// Movimento a serviço da leitura. Fora dos canvas só transform/opacity; prefers-reduced-motion desliga tudo (valor final direto no DOM).
// Regra de ouro: o número final está SEMPRE no DOM (data-count) e é reescrito por timeout, mesmo com a aba em segundo plano.
import { money, money0, pctFmt } from './util.js';

const mq = matchMedia('(prefers-reduced-motion: reduce)');
export const reduced = () => mq.matches || document.documentElement.classList.contains('rm');

const FMT = {
  money: (v) => money(v),
  money0: (v) => money0(v),
  pct: (v, d) => pctFmt(v, d),
  pct1: (v) => pctFmt(v, 1),
  int: (v) => String(Math.round(v)),
};
const shown = new Map(); // key -> valor atualmente exibido (também durante a animação), ponto de partida da próxima troca
const running = new Map(); // el -> { raf, to, fmt }
const DUR = 750;

const fmtOf = (el) => (FMT[el.dataset.fmt] || FMT.money);
const writeFinal = (el, to) => { el.textContent = fmtOf(el)(to, Number(el.dataset.dec || 0)); shown.set(el.dataset.k || el.id || '', to); };

// Garante o número final em todos os contadores (chamado antes de renderizar de novo, ao esconder a aba e por timeout).
export function finalizeAll(root = document) {
  for (const [el, r] of running) { cancelAnimationFrame(r.raf); clearTimeout(r.to); if (root.contains(el)) writeFinal(el, Number(el.dataset.count)); running.delete(el); }
  root.querySelectorAll('[data-count]').forEach((el) => { if (el.textContent !== fmtOf(el)(Number(el.dataset.count), Number(el.dataset.dec || 0))) writeFinal(el, Number(el.dataset.count)); });
}
document.addEventListener('visibilitychange', () => { if (document.hidden) finalizeAll(); });

// Conta de um valor ao outro. A origem é o último valor exibido da mesma chave (data-k): trocar de mês interpola valor a valor.
export function countUp(root = document) {
  root.querySelectorAll('[data-count]').forEach((el) => {
    const to = Number(el.dataset.count); if (!Number.isFinite(to)) return;
    const key = el.dataset.k || ''; const from = key && shown.has(key) ? shown.get(key) : 0;
    const old = running.get(el); if (old) { cancelAnimationFrame(old.raf); clearTimeout(old.to); running.delete(el); }
    if (reduced() || from === to || document.hidden) { writeFinal(el, to); return; }
    el.textContent = fmtOf(el)(from, Number(el.dataset.dec || 0)); shown.set(key, from);
    const t0 = performance.now(); const dec = Number(el.dataset.dec || 0); const f = fmtOf(el);
    const r = { raf: 0, to: 0 };
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / DUR); const e = 1 - Math.pow(1 - p, 3); const v = from + (to - from) * e;
      el.textContent = f(v, dec); shown.set(key, v);
      if (p < 1) r.raf = requestAnimationFrame(tick); else { writeFinal(el, to); running.delete(el); }
    };
    r.raf = requestAnimationFrame(tick);
    r.to = setTimeout(() => { cancelAnimationFrame(r.raf); writeFinal(el, to); running.delete(el); }, DUR + 120); // aba em segundo plano: rAF pausa, o timeout fecha o número
    running.set(el, r);
  });
}

// Cascata: cada .rise recebe seu índice (40 ms entre eles; o CSS cuida de 300–450 ms de duração).
export function cascade(root = document, sel = '.rise') {
  let i = 0; root.querySelectorAll(sel).forEach((el) => { el.style.setProperty('--i', String(Math.min(i++, 14))); });
}

// FLIP para elementos HTML (barras de categoria/cartão): [data-flip="chave"]. Mantém o que existia nas duas telas e anima só transform.
export function snapshot(root = document) {
  const m = new Map(); root.querySelectorAll('[data-flip]').forEach((el) => { const r = el.getBoundingClientRect(); if (r.width || r.height) m.set(el.dataset.flip, r); });
  return m;
}
export function flip(root, snap) {
  if (!snap || reduced()) return;
  root.querySelectorAll('[data-flip]').forEach((el) => {
    const o = snap.get(el.dataset.flip); const n = el.getBoundingClientRect(); if (!o || !n.width || !n.height) return;
    const sx = o.width / n.width, sy = o.height / n.height; const dx = o.left - n.left, dy = o.top - n.top;
    if (Math.abs(sx - 1) < .002 && Math.abs(sy - 1) < .002 && Math.abs(dx) < .5 && Math.abs(dy) < .5) return;
    el.style.transformOrigin = '0 0';
    el.animate([{ transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})` }, { transform: 'none' }], { duration: 520, easing: 'cubic-bezier(.2,.7,.2,1)' });
  });
}
// FLIP para retângulos SVG (cascata): geometria anterior guardada por chave em unidades do viewBox.
const svgGeo = new Map();
export function svgFlip(svg, ns) {
  if (!svg) return;
  const next = new Map();
  svg.querySelectorAll('rect[data-geo]').forEach((r) => {
    const k = ns + ':' + r.dataset.geo; const y = +r.getAttribute('y'), h = +r.getAttribute('height'); next.set(k, { y, h });
    const o = svgGeo.get(k);
    if (!o || reduced() || !h) return;
    const dy = o.y - y, sy = o.h / h; if (Math.abs(dy) < .3 && Math.abs(sy - 1) < .003) return;
    r.style.transformBox = 'fill-box'; r.style.transformOrigin = '50% 0';
    r.animate([{ transform: `translateY(${dy}px) scaleY(${sy})` }, { transform: 'none' }], { duration: 520, easing: 'cubic-bezier(.2,.7,.2,1)' });
    r.classList.remove('grow-y');
  });
  for (const [k, v] of next) svgGeo.set(k, v);
}

// Abre o diálogo "crescendo" a partir do item clicado.
export function openFrom(dlg, origin) {
  if (reduced() || !origin || !origin.getBoundingClientRect) return;
  const o = origin.getBoundingClientRect(); const d = dlg.getBoundingClientRect(); if (!d.width) return;
  const dx = o.left + o.width / 2 - (d.left + d.width / 2), dy = o.top + o.height / 2 - (d.top + d.height / 2);
  const s = Math.max(.25, Math.min(.9, Math.max(o.width / d.width, o.height / d.height)));
  dlg.animate([{ transform: `translate(${dx}px,${dy}px) scale(${s})`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.2,.7,.2,1)' });
  const bd = dlg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, pseudoElement: '::backdrop' });
  return bd;
}

// Inclinação leve do cartão no hover (rotação pequena; sem movimento em reduced-motion).
export function tilt(root = document) {
  root.querySelectorAll('.cc-face').forEach((f) => {
    if (f.dataset.tilt) return; f.dataset.tilt = '1';
    f.addEventListener('pointermove', (e) => { if (reduced()) return; const r = f.getBoundingClientRect(); const px = (e.clientX - r.left) / r.width - .5, py = (e.clientY - r.top) / r.height - .5; f.style.setProperty('--ry', `${(px * 7).toFixed(2)}deg`); f.style.setProperty('--rx', `${(-py * 7).toFixed(2)}deg`); });
    f.addEventListener('pointerleave', () => { f.style.setProperty('--ry', '0deg'); f.style.setProperty('--rx', '0deg'); });
  });
}

// Transição entre páginas (View Transitions API com fallback sem animação).
export async function transition(fn) {
  if (!document.startViewTransition || reduced()) return fn();
  let done; const p = new Promise((ok) => { done = ok; });
  const vt = document.startViewTransition(async () => { try { await fn(); } finally { done(); } });
  vt.finished.catch(() => {});
  await p;
}

// Execução única do que anima ao entrar numa tela.
export function enter(root = document) { cascade(root); countUp(root); tilt(root); }
