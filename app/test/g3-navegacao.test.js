'use strict';
// G3/T31 + T30 (menu): as 15 rotas existem, cada uma em exatamente um dos 4 grupos, na ordem pedida; marcação semântica e foco.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(P, f), 'utf8');
const js = read('app.js'); const css = read('style.css'); const html = read('index.html');

const pages = [...js.matchAll(/\{ id: '(\w+)', g: '(\w+)', label: '([^']+)'/g)].map((m) => ({ id: m[1], g: m[2], label: m[3] }));
const groups = [...js.matchAll(/\{ id: '(\w+)', label: '([^']+)' \},\r?\n/g)].map((m) => ({ id: m[1], label: m[2] }));
const ROUTES = ['visao', 'saldo', 'alertas', 'cartoes', 'emprestimos', 'movimentos', 'lancamentos', 'parcelas', 'assinaturas', 'previsoes', 'categorias', 'receitas', 'conciliacao', 'importar', 'conta'];
const EXPECTED = {
  'Início': ['Visão geral', 'Saldo em conta', 'Alertas'],
  'Movimentações': ['Lançamentos', 'Cartões', 'Parcelas', 'Empréstimos', 'Movimentos bancários', 'Conciliação', 'Importar'],
  'Planejamento': ['Assinaturas', 'Previsões', 'Receitas'],
  'Configurações': ['Categorias', 'Minha conta'],
};

test('G3 as 15 rotas continuam existindo, sem duplicata', () => {
  assert.equal(pages.length, 15);
  assert.deepEqual([...pages.map((p) => p.id)].sort(), [...ROUTES].sort());
});
test('G3 4 grupos na ordem Início, Movimentações, Planejamento, Configurações; cada página em exatamente um', () => {
  assert.deepEqual(groups.map((g) => g.label), Object.keys(EXPECTED));
  for (const p of pages) assert.equal(groups.filter((g) => g.id === p.g).length, 1, `${p.id} em exatamente um grupo`);
  for (const g of groups) assert.deepEqual(pages.filter((p) => p.g === g.id).map((p) => p.label), EXPECTED[g.label], g.label);
});
test('G3 marcação semântica: nav com section aria-labelledby + h2 + lista; selo de alertas e aria-current preservados', () => {
  assert.match(html, /<nav id="nav" aria-label="Páginas"><\/nav>/);
  assert.match(js, /<section class="nav-group" aria-labelledby="ng-\$\{g\.id\}"><h2 class="nav-h" id="ng-\$\{g\.id\}">\$\{g\.label\}<\/h2><ul>/);
  assert.match(js, /href="#\/\$\{p\.id\}" \$\{p\.id === cur \? 'aria-current="page"' : ''\}/);
  assert.match(js, /p\.id === 'alertas' && alertCount \? `<span class="count" aria-label="\$\{alertCount\} alertas graves">/);
  assert.match(js, /if \(n !== alertCount\) \{ alertCount = n; buildNav\(\); \}/, 'selo atualiza o menu');
});
test('G3 rotas por hash intactas: lookup por id, arg de #/cartoes/:id, ?d= ignorado na rota, voltar/avançar via hashchange', () => {
  assert.match(js, /raw\.split\('\?'\)\[0\]\.split\('\/'\)/);
  assert.match(js, /PAGES\.find\(\(p\) => p\.id === h\[0\]\) \|\| PAGES\[0\]/);
  assert.equal(pages[0].id, 'visao', 'rota padrão continua Visão geral');
  assert.match(js, /window\.addEventListener\('hashchange'/);
  assert.match(js, /if \(id === lastRoute\) \{ syncDrill\(\); return; \}/);
});
test('G3 ação rápida Importar fora do nav, apontando para #/importar', () => {
  assert.match(html, /<a id="quickImport" class="btn quick-import" href="#\/importar">/);
  assert.ok(html.indexOf('quickImport') < html.indexOf('id="nav"'), 'vem antes do menu na ordem de foco');
});
test('G3 foco visível, tokens de tema e celular (menu recolhível, fora da tela fechado não recebe foco, reduced-motion)', () => {
  assert.match(css, /nav a:focus-visible,\.quick-import:focus-visible\{outline:2px solid var\(--side-on\)/);
  const nav = css.slice(css.indexOf('nav ul{'), css.indexOf('nav a{display:flex'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(nav), 'sem cor fixa nas regras novas do menu');
  assert.match(css, /\.nav-h\{[^}]*color:var\(--side-text\)/);
  assert.match(css, /@media \(max-width:860px\)\{[^@]*\.side\{position:fixed[^}]*visibility:hidden/);
  assert.match(css, /\.side\.open\{transform:none;visibility:visible/);
  assert.match(css, /\.side-in\{height:100%\}/); assert.match(css, /\.side-in\{[^}]*overflow:auto/, 'menu longo rola dentro do painel');
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{[^@]*transition-duration:\.001ms!important/);
});
test('G3 menu fecha ao clicar num link ou na ação rápida, não no título do grupo', () => {
  assert.match(js, /\$\('#nav'\)\.addEventListener\('click', \(e\) => \{ if \(e\.target\.closest\('a'\)\) side\(false\); \}\)/);
  assert.match(js, /\$\('#quickImport'\)\.addEventListener\('click', \(\) => side\(false\)\)/);
});
