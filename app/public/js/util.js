// Utilitários: DOM, formatação pt-BR, escape, API e estado compartilhado.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
// Todo texto vindo de arquivos/banco passa por aqui antes de entrar em innerHTML (inclusive atributos).
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const BRL0 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
export const money = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : BRL.format(Math.abs(Number(v)) < 0.005 ? 0 : Number(v))); // zero (inclusive -0 e -0,004) nunca leva sinal
export const money0 = (v) => BRL0.format(Math.abs(Number(v) || 0) < 0.5 ? 0 : v);
export const pctFmt = (v, d = 0) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(d).replace('.', ',')}%`);
export const MN = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export const MNL = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const mlabel = (m) => `${MN[+m.slice(5) - 1]}/${m.slice(2, 4)}`;
export const mlong = (m) => `${MNL[+m.slice(5) - 1]} de ${m.slice(0, 4)}`;
export const fdate = (d) => (d ? d.split('-').reverse().join('/') : '—');
export const fshort = (d) => (d ? d.split('-').reverse().slice(0, 2).join('/') : '—');
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
// Aceita "1.234,56", "1234,56" e "1234.56".
export function parseBR(v) {
  let s = String(v ?? '').trim().replace(/[R$\s]/g, '');
  if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
export const num = (v) => { const n = parseBR(v); return Number.isNaN(n) ? null : n; };

export class ApiError extends Error { constructor(msg, status, silent) { super(msg); this.status = status; this.silent = !!silent; } }

export async function api(path, opt = {}) {
  const raw = opt.body instanceof Blob || typeof opt.body === 'string';
  let r;
  try {
    r = await fetch(path, { ...opt, headers: { 'Content-Type': 'application/json', ...(opt.headers || {}) }, body: opt.body && !raw ? JSON.stringify(opt.body) : opt.body });
  } catch { throw new ApiError('Sem conexão com o servidor. Verifique se o app está rodando.', 0); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') { window.dispatchEvent(new CustomEvent('auth-required')); throw new ApiError('Sessão expirada', 401, true); }
  if (!r.ok) throw new ApiError(j.error || `Erro ${r.status}`, r.status);
  return j;
}

// Estado compartilhado entre páginas.
export const S = { month: null, card: null, data: null, nowMonth: null, theme: null, charts: [], insights: null, cash: null, ver: 0 };

export async function loadSummary() {
  const q = new URLSearchParams(); if (S.month) q.set('month', S.month); if (S.card) q.set('card', S.card);
  S.data = await api('/api/summary?' + q);
  S.month = S.data.month; S.nowMonth = S.data.nowMonth;
  return S.data;
}
export async function loadInsights() {
  S.insights = await api('/api/insights?month=' + encodeURIComponent(S.month || ''));
  return S.insights;
}
export function destroyCharts() { S.charts.forEach((c) => c.destroy && c.destroy()); S.charts = []; }
// Saldo em conta: se o servidor ainda não tem a rota (404), o resto do app segue funcionando.
export async function loadCash() {
  try { S.cash = await api('/api/cashflow'); }
  catch (e) { if (e.silent) throw e; S.cash = { unavailable: true, hasAnchor: false, error: e.status === 404 ? 'O servidor em execução é anterior ao saldo em conta. Reinicie o app para ativar.' : e.message }; }
  return S.cash;
}
// Uma tela que esperou a rede só pode pintar se o resumo que ela usa ainda é o atual (troca rápida de mês/cartão descarta as antigas).
export const fresh = (d) => S.data === d && S.month === d.month;
// Centavos inteiros: toda soma de popup é feita em centavos para fechar exato com o número clicado.
export const toC = (n) => Math.round((Number(n) + Number.EPSILON) * 100);
export const fromC = (c) => c / 100;
export const pad2 = (n) => String(n).padStart(2, '0');
