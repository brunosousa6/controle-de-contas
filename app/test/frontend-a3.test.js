'use strict';
// Task 9 A3: o que dá para garantir sem navegador: o CSS que esconde campos, o layout dos cartões e a ligação do botão "Apagar regra". (Aparência real: conferir no navegador.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(P, f), 'utf8');

test('A3 [hidden] vence label{display:grid}: campos que não se aplicam somem de verdade no formulário de previsão', () => {
  const css = read('style.css'); assert.match(css, /label\{display:grid/); assert.match(css, /\[hidden\]\{display:none!important\}/);
  const f = read('js/pages/forecasts.js');
  for (const k of ['data-only="mensal"', 'data-only="unica"', 'data-only-pay="cartao"', 'data-only-pay="conta"']) assert.ok(f.includes(k), k);
  assert.match(f, /l\.hidden = l\.dataset\.only !== fq; l\.querySelectorAll\('input,select'\)\.forEach\(\(i\) => \{ i\.disabled = l\.hidden; \}\)/, 'campo escondido também fica desabilitado: não é enviado');
});
test('A3 cartões: altura pelo conteúdo (sem aspect-ratio + overflow cortando o nome) e textos de baixo reservam o espaço do anel', () => {
  const css = read('style.css'); const face = /\.cc-face\{[^}]*\}/.exec(css)[0];
  assert.ok(!/aspect-ratio/.test(face), 'sem aspect-ratio na face'); assert.match(face, /min-height:\d+px/);
  assert.match(css, /\.cc-face\.has-ring>div:nth-child\(4\),\.cc-face\.has-ring>\.small\{padding-right:\d+px\}/); assert.match(css, /\.cc-face h3\{[^}]*overflow-wrap:anywhere/);
  assert.match(css, /\.cc-face \.amt\.txt\{font-size:17px/);
  const c = read('js/pages/cards.js'); assert.match(c, /cc-face\$\{lp && lp\.limit \? ' has-ring' : ''\}/); assert.match(c, /amt num\$\{m\.invoiceStatus === 'sem-dados' \? ' txt' : ''\}/);
});
test('A3 Categorias: cada regra tem botão "Apagar regra" com confirmação e chama DELETE /api/rules/:id', () => {
  const c = read('js/pages/categories.js');
  assert.match(c, /data-act="delrule"/); assert.match(c, /confirmModal\(\{ title: 'Apagar esta regra\?'/); assert.match(c, /api\(`\/api\/rules\/\$\{r\.id\}`, \{ method: 'DELETE' \}\)/);
  assert.match(c, /api\('\/api\/rules'\)/); assert.ok(c.includes('esc(r.pattern)'), 'texto da regra escapado');
});
test('A3 estilo da lista de regras existe (sem marcadores, item em linha com o botão, quebra no celular)', () => {
  const css = read('style.css'); for (const k of ['.cat-rules{', '.rule-list{list-style:none', '.rule-list li{display:flex', '.rule-pat{min-width:0']) assert.ok(css.includes(k), k);
});
