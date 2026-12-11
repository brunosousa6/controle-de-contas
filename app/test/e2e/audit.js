// Auditoria executada DENTRO da página (page.evaluate). Sem dependências; recebe { mobile } e devolve contagens e achados.
'use strict';
module.exports = function audit({ mobile }) {
  const sel = (el) => {
    const parts = []; let n = el;
    for (let i = 0; n && n.nodeType === 1 && i < 3 && n !== document.body; i++, n = n.parentElement) {
      let s = n.tagName.toLowerCase();
      if (n.id) { parts.unshift(s + '#' + n.id); break; }
      const c = [...n.classList].slice(0, 2).join('.'); if (c) s += '.' + c;
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const clipRect = (el) => {
    const r0 = el.getBoundingClientRect();
    let l = r0.left, t = r0.top, r = r0.right, b = r0.bottom;
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.position === 'fixed') break;
      const ox = cs.overflowX !== 'visible', oy = cs.overflowY !== 'visible';
      if (!ox && !oy) continue;
      const pr = p.getBoundingClientRect();
      if (ox) { l = Math.max(l, pr.left); r = Math.min(r, pr.right); }
      if (oy) { t = Math.max(t, pr.top); b = Math.min(b, pr.bottom); }
    }
    return { l, t, r, b, w: r - l, h: b - t, full: r0 };
  };
  const visible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return false;
    for (let p = el.parentElement; p; p = p.parentElement) { const c = getComputedStyle(p); if (c.display === 'none' || c.visibility === 'hidden') return false; }
    return true;
  };
  const inClosedDetails = (el) => { const d = el.closest('details:not([open])'); return !!(d && !(el.closest('summary') && el.closest('summary').parentElement === d)); };
  const offscreenSide = (el) => { const s = document.getElementById('side'); return inClosedDetails(el) || !!(s && s.contains(el) && mobile && !s.classList.contains('open')); };
  const out = {};
  const sw = document.documentElement.scrollWidth, iw = window.innerWidth;
  out.overflow = { scrollWidth: sw, innerWidth: iw, bad: sw > iw + 1 };
  if (out.overflow.bad) { // quem estoura
    out.overflow.culprits = [...document.querySelectorAll('body *')].filter((e) => { if (offscreenSide(e) || !visible(e) || e.getBoundingClientRect().width <= 0) return false; const c = clipRect(e); return c.r > iw + 1 && c.w > 0; }).slice(0, 8).map((e) => `${sel(e)} (right=${Math.round(clipRect(e).r)})`);
  }
  // clipping
  const clip = [];
  for (const el of document.querySelectorAll('body *')) {
    if (clip.length >= 200) break;
    const cs = getComputedStyle(el);
    if (!(cs.overflowX === 'hidden' || cs.textOverflow === 'ellipsis')) continue;
    if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 2 && el.type !== 'file' && visible(el) && !offscreenSide(el)) clip.push({ selector: sel(el), textLength: (el.textContent || '').trim().length, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
  }
  out.clipping = { total: clip.length, items: clip.slice(0, 10) };
  // alvos interativos
  const all = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[tabindex]:not([tabindex="-1"])')]
    .filter((e) => !e.disabled && visible(e) && !offscreenSide(e) && !e.classList.contains('skip'));
  const items = [];
  for (const el of all) {
    const c = clipRect(el);
    if (c.w <= 0.5 || c.h <= 0.5) continue;
    if (c.full.width < 2 || c.full.height < 2) continue; // controles escondidos de propósito (ex.: input de arquivo)
    items.push({ el, c });
  }
  const ov = [];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const a = items[i], b = items[j];
    if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
    if (a.el.tagName === 'LABEL' || b.el.tagName === 'LABEL') continue;
    const iw2 = Math.min(a.c.r, b.c.r) - Math.max(a.c.l, b.c.l), ih = Math.min(a.c.b, b.c.b) - Math.max(a.c.t, b.c.t);
    if (iw2 > 2 && ih > 2) ov.push({ a: sel(a.el), b: sel(b.el), area: Math.round(iw2 * ih) });
  }
  out.overlap = { total: ov.length, items: ov.slice(0, 10) };
  const small = [];
  if (mobile) for (const { el, c } of items) {
    const cs = getComputedStyle(el);
    if (el.tagName === 'A' && cs.display === 'inline') continue; // link em texto corrido: isento (WCAG 2.5.8)
    if (el.type === 'checkbox' || el.type === 'radio') { const l = el.closest('label'); if (l) { const r = l.getBoundingClientRect(); if (r.width >= 24 && r.height >= 24) continue; } }
    if (c.full.width < 24 || c.full.height < 24) small.push({ selector: sel(el), w: Math.round(c.full.width), h: Math.round(c.full.height), textLength: (el.textContent || '').trim().length });
  }
  out.smallTargets = { total: small.length, items: small.slice(0, 10) };
  const t = document.getElementById('title');
  out.heading = { text: t ? t.textContent.trim() : '', tag: t ? t.tagName : null, h1: document.querySelectorAll('h1').length, visibleH1: [...document.querySelectorAll('h1')].filter(visible).length };
  return out;
};
