'use strict';
// G5: ligação da tela Cartões com os pagamentos de fatura (sem navegador): rotas, rótulos, escape e uso do modal próprio.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'pages', 'cards.js'), 'utf8');

test('G5 cartões: mostra compras, créditos, pagamentos, restante e selos de status', () => {
  for (const t of ['Compras', 'Créditos/estornos', 'Pagamentos/adiantamentos', 'Saldo restante', 'Em aberto', 'Parcialmente paga', 'Quitada', 'Excesso a conferir', 'Sugestão a confirmar', 'calculado pelo app']) assert.ok(src.includes(t), t);
  assert.match(src, /p\.excess > 0/); assert.match(src, /i\.status === 'sugerido'/);
});
test('G5 cartões: formulário e botões chamam as rotas de pagamento com o mês exibido', () => {
  assert.match(src, /api\('\/api\/invoice-payments', \{ method: 'POST'/);
  // T11: desfazer = prévia (undo-preview) + confirmação (confirm: true) pela rota undo; desvincular fonte e reativar têm rota própria; todas pelo helper `post` de /api/invoice-payments/:id/<ação>
  assert.match(src, /\/api\/invoice-payments\/\$\{id\}\/undo-preview/); assert.match(src, /post\(id, 'undo', \{ confirm: true/); assert.match(src, /refs\/\$\{b\.dataset\.ref\}\/unlink/); assert.match(src, /'reactivate', \{ confirm: true/);
  assert.match(src, /\/api\/invoice-payments\/\$\{id\}\/\$\{act\}/); assert.match(src, /post\(b\.dataset\.payAlloc, 'allocate'/); assert.match(src, /Desvincular/); assert.match(src, /Desfazer pagamento/);
  assert.match(src, /card_id: \+cardId, month/);
  assert.match(src, /Desfazer/); assert.match(src, /Confirmar nesta fatura/); assert.match(src, /Registrar pagamento\/adiantamento/);
});
test('G5 cartões: sem confirm()/alert() nativos; texto da API escapado', () => {
  assert.ok(!/\b(window\.)?(confirm|alert)\(/.test(src), 'sem confirm/alert nativos');
  for (const k of ['esc(i.note)', 'esc(money(i.amount))', "esc(PAY_ORIGIN[i.origin] || i.origin", 'esc(fdate(i.date))']) assert.ok(src.includes(k), k);
});
