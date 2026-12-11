'use strict';
// G2/T26 + T11 (UI, sem navegador): rota Movimentos bancários no grupo Movimentações, uso da API, caixa x consumo, modal próprio; Mesclar e aviso no Cartões.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(P, f), 'utf8');
const app = read('app.js'); const mov = read('js/pages/movimentos.js'); const cards = read('js/pages/cards.js');

test('T26 rota #/movimentos no grupo Movimentações, carregando a página própria', () => {
  assert.match(app, /\{ id: 'movimentos', g: 'movimentacoes', label: 'Movimentos bancários', [^}]*import\('\.\/js\/pages\/movimentos\.js'\)/);
  assert.equal((app.match(/id: 'movimentos'/g) || []).length, 1);
});
test('T26 usa as rotas da API: busca com filtros, cobertura, reprocessar, corrigir e desfazer ajuste manual', () => {
  assert.match(mov, /\/api\/bank-movements\?'/); assert.match(mov, /\/api\/bank-movements\/coverage/); assert.match(mov, /\/api\/bank-movements\/reprocess', \{ method: 'POST'/);
  assert.match(mov, /'\/api\/bank-movements\/' \+ m\.id, \{ method: 'PATCH'/); assert.match(mov, /undo-manual`, \{ method: 'POST'/);
  for (const k of ['account', 'from', 'to', 'type', 'status', 'q']) assert.ok(mov.includes(`'${k}'`), k);
  assert.match(mov, /page: F\.page, per: 50/);
});
test('T26 rótulos pt-BR dos 11 tipos, 3 status e 4 estados de cobertura (sem_cobertura não é zero)', () => {
  const bm = require('../bankmovements.js');
  for (const t of bm.TYPES) assert.ok(new RegExp(`\\b${t}: '`).test(mov), `rótulo do tipo ${t}`);
  for (const s of bm.STATUSES) assert.ok(new RegExp(`\\b${s}: \\[`).test(mov), `rótulo do status ${s}`);
  for (const c of ['completa', 'divergente', 'parcial', 'sem_cobertura']) assert.ok(new RegExp(`\\b${c}: \\[`).test(mov), c);
  assert.match(mov, /Cobertura desconhecida \(não é zero\)/);
});
test('T26 caixa x consumo explícitos, aviso de que não altera totais, drill até a origem (sources)', () => {
  assert.match(mov, /<option value="caixa">Caixa/); assert.match(mov, /<option value="consumo">Consumo/); assert.match(mov, />caixa<\/span>/);
  assert.match(mov, /não altera os totais do resumo nem do fluxo/); assert.match(mov, /m\.sources/); assert.match(mov, /Origem \(/);
});
test('T26 sem alert/confirm/prompt nativos; confirmações pelo modal do app; texto da API escapado; valores em centavos pelo formatador de moeda', () => {
  assert.ok(!/\b(window\.)?(confirm|alert|prompt)\(/.test(mov), 'sem diálogos nativos');
  assert.match(mov, /confirmModal\(\{ title: 'Reprocessar extratos\?'/); assert.match(mov, /confirmModal\(\{ title: 'Desfazer o ajuste manual\?'/); assert.match(mov, /formModal\(\{ title: 'Corrigir movimento'/);
  for (const k of ['esc(m.name', 'esc(f)', 'esc(m.account_name', 'esc(m.category']) assert.ok(mov.includes(k), k);
  assert.match(mov, /money\(\(c \|\| 0\) \/ 100\)/);
});
test('T11 Cartões: botão Mesclar com #N só para candidato do mesmo cartão, com prévia e confirmação in-page (confirm: true)', () => {
  assert.match(cards, /i\.mergeCandidate && i\.mergeCandidate\.sameCard/); assert.match(cards, /Mesclar com #\$\{esc\(i\.mergeCandidate\.into\)\}/);
  assert.match(cards, /post\(id, 'merge', \{ into: \+into, confirm: true \}\)/);
  assert.match(cards, /conta uma vez só/); assert.match(cards, /fica desfeito/); assert.match(cards, /as fontes dele passam para o #\$\{into\}/);
  assert.match(cards, /formModal\(\{ title: `Mesclar o pagamento/); assert.ok(!/\b(window\.)?(confirm|alert|prompt)\(/.test(cards));
});
test('T11 Cartões: confirmar nesta fatura exibe o warning da API (e oferece Mesclar quando há candidato)', () => {
  assert.match(cards, /r\.warning/); assert.match(cards, /r\.merge_candidate/); assert.match(cards, /mergeInto\(b\.dataset\.payAlloc, mc, r\.warning\)/); assert.match(cards, /esc\(r\.warning\)/);
});
