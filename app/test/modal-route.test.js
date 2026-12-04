'use strict';
// Correção 3 do portão do Lote A: modal aberto fecha quando a rota (#/pagina) muda; só mudar o detalhamento (?d=) não fecha.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { mkTmp } = require('./helpers');

test('modal de formulário/confirmação fecha (como cancelado) ao mudar de rota; ?d= não fecha; sem listener sobrando', async () => {
  const dir = mkTmp('uim'); const src = path.join(__dirname, '..', 'public', 'js'); fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  for (const f of fs.readdirSync(src)) if (f.endsWith('.js')) fs.copyFileSync(path.join(src, f), path.join(dir, f));
  // DOM mínimo: só o que formModal/confirmModal tocam
  const listeners = new Map(); const dialogs = [];
  const el = () => ({ addEventListener() {}, focus() {}, querySelector: () => null, textContent: '', disabled: false });
  globalThis.window = { addEventListener: (t, f) => { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(f); }, removeEventListener: (t, f) => { if (listeners.has(t)) listeners.get(t).delete(f); } };
  globalThis.location = { hash: '#/previsoes' };
  globalThis.document = { addEventListener() {}, activeElement: null, body: { appendChild: (d) => dialogs.push(d) },
    createElement: () => { const d = { open: false, showModal() { d.open = true; }, close() { d.open = false; }, remove() { d.removed = true; }, addEventListener() {}, innerHTML: '', querySelector: (q) => (q === 'form' ? { addEventListener() {}, querySelector: () => null } : el()) }; return d; } };
  try {
    const UI = await import(pathToFileURL(path.join(dir, 'ui.js')).href);
    const fire = () => [...(listeners.get('hashchange') || [])].forEach((f) => f());
    const p = UI.formModal({ title: 'Nova previsão', body: '', onSubmit: async () => {} }); const d = dialogs[0]; assert.equal(d.open, true);
    location.hash = '#/previsoes?d=month:2027-01:e'; fire(); assert.equal(d.open, true, 'só o detalhamento mudou: continua aberto');
    location.hash = '#/categorias'; fire(); assert.equal(d.open, false, 'rota mudou: fecha'); assert.equal(d.removed, true);
    assert.equal(await p, false, 'a promessa resolve como cancelado');
    assert.equal((listeners.get('hashchange') || new Set()).size, 0, 'o listener sai junto com o modal');
    location.hash = '#/categorias'; const c = UI.confirmModal({ title: 'Apagar regra?', message: 'x' }); assert.equal(dialogs[1].open, true);
    location.hash = '#/cartoes'; fire(); assert.equal(await c, false); assert.equal(dialogs[1].open, false);
  } finally { delete globalThis.window; delete globalThis.location; delete globalThis.document; }
});
