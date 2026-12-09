'use strict';
// Pagamentos na fatura PDF do Mercado Pago (G2/T11/T12/T19/G4): o pagamento vira linha kind 'pagamento' e invoice_payments; só a prova do emissor aplica na fatura; reprocessar por versão do parser é idempotente.
// Tudo SINTÉTICO. O texto já "extraído" entra pelo leitor trocado (MP.readPdfTextSync), então o teste não depende do pdftotext instalado.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { mk } = require('./helpers');
const MP = require('../mercadopago');
const Q = require('../queries');

const TEXTS = new Map(); let reads = 0;
MP.readPdfTextSync = (p) => { reads++; return { text: TEXTS.get(path.basename(p)) }; };
MP.readerId = () => 'leitor-falso';

const brl = (c) => (c / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
// Fatura de 12/2026 (vence 10/12). valores em centavos; pays = [[dd/mm, c]], credits = [[dd/mm, c]], buys = [[dd/mm, loja, c]]; skew desalinha o total de propósito.
function fatura({ prev = 0, pays = [], credits = [], buys = [], skew = 0 }) {
  const pc = pays.reduce((a, x) => a + x[1], 0) + credits.reduce((a, x) => a + x[1], 0); const cons = buys.reduce((a, x) => a + x[2], 0); const total = prev + cons - pc + skew;
  return ['Mercado Pago', 'Titular Exemplo Silva', 'Vencimento: 10/12/2026', `R$ ${brl(total)}   10/12/2026   R$ 2.000,00`, 'Resumo da fatura',
    `Total da fatura de novembro                 R$ ${brl(prev)}`, `Pagamentos e créditos devolvidos            R$ ${brl(pc)}`, `Consumos de 01/11 a 30/11                   R$ ${brl(cons)}`,
    'Juros do mês anterior                       R$ 0,00', 'Tarifas e encargos                          R$ 0,00', 'Multas por atraso                           R$ 0,00', `Total                                       R$ ${brl(total)}`, '',
    'Detalhes de consumo', 'Movimentações na fatura', 'Data   Movimentações                              Valor',
    ...pays.map(([d, c]) => `${d}  Pagamento da fatura de novembro            R$ ${brl(c)}`), ...credits.map(([d, c]) => `${d}  Crédito concedido                          R$ ${brl(c)}`), '',
    'Cartão Visa [************1234]', 'Data   Descrição                                  Valor', ...buys.map(([d, n, c]) => `${d}  ${n}                               R$ ${brl(c)}`), `Total                                             R$ ${brl(cons)}`, '',
    'Parcele a fatura em até 12x', ''].join('\n');
}
const one = (db, sql, ...a) => db.prepare(sql).get(...a);
const all = (db, sql, ...a) => db.prepare(sql).all(...a).map((r) => ({ ...r }));
function setup(name, texto) { TEXTS.set(name, texto); const t = mk({ files: { [name]: 'pdf-falso' } }); const r = t.sync(); return { t, r }; }
const cardRow = (t) => Q.summary(t.db, '2026-12').byCard.find((c) => c.total > 0 || c.payment);

test('parser: pagamento vira linha kind pagamento (uid estável, contador para iguais) e fora dos totais', () => {
  const txt = fatura({ prev: 100000, pays: [['05/12', 30000], ['06/12', 30000]], buys: [['12/11', 'LOJA A', 50000]] });
  const r = MP.parseMercadoPago(txt, 'f.pdf'); assert.equal(r.status, 'ok', r.reason);
  const pg = r.parsed.rows.filter((x) => x.kind === 'pagamento'); assert.equal(pg.length, 2); assert.ok(pg.every((x) => x.amount === 300));
  assert.equal(r.parsed.rows.filter((x) => x.kind === 'despesa').reduce((a, x) => a + x.amount, 0), 500, 'pagamentos não entram em consumos');
  assert.deepEqual(r.check, { consumos: 500, creditos: 0, encargos: 0, total: 900, anterior: 1000, pagamentos: 600 });
  const dois = MP.parseMercadoPago(fatura({ prev: 100000, pays: [['05/12', 30000], ['05/12', 30000]], buys: [['12/11', 'LOJA A', 50000]] }), 'f.pdf').parsed.rows.filter((x) => x.kind === 'pagamento');
  assert.equal(new Set(dois.map((x) => x.uid)).size, 2, 'dois pagamentos iguais no mesmo dia têm uids distintos'); assert.match(dois[1].uid, /#2$/);
  assert.deepEqual(MP.parseMercadoPago(txt, 'f.pdf').parsed.rows.map((x) => x.uid), r.parsed.rows.map((x) => x.uid), 'uid determinístico');
});

test('paymentAllocations: anterior zerada aloca tudo; excedente com uma só linha igual aloca só ela; o resto fica sem prova', () => {
  const rows = (...v) => v.map((c, i) => ({ kind: 'pagamento', uid: `u${i}`, amount: c / 100 }));
  const zero = MP.paymentAllocations({ anterior: 0, pagamentos: 500 }, rows(30000, 20000)); assert.deepEqual(zero.map((a) => a.uid), ['u0', 'u1']); assert.deepEqual(zero[0].evidence, ['fatura anterior zerada no PDF']);
  const ext = MP.paymentAllocations({ anterior: 500, pagamentos: 700 }, rows(50000, 20000)); assert.deepEqual(ext.map((a) => a.uid), ['u1']); assert.deepEqual(ext[0].evidence, ['pagamentos maiores que a fatura anterior no PDF']);
  assert.deepEqual(MP.paymentAllocations({ anterior: 500, pagamentos: 500 }, rows(50000)), [], 'pagamento da anterior: sem prova');
  assert.deepEqual(MP.paymentAllocations({ anterior: 500, pagamentos: 700 }, rows(20000, 20000, 30000)), [], 'duas linhas com o valor do excedente: ambíguo');
  assert.deepEqual(MP.paymentAllocations({ anterior: 500, pagamentos: 700 }, rows(30000, 40000)), [], 'nenhuma linha com o excedente');
});

test('T19: anterior 0, consumos 1000, pagamento 300, total 700 -> pagamento aplicado nesta fatura; resumo: gasto 1000, aplicado 300, restante 700 (nunca 400)', () => {
  const { t, r } = setup('t19.pdf', fatura({ prev: 0, pays: [['05/12', 30000]], buys: [['12/11', 'LOJA A', 60000], ['13/11', 'LOJA B', 40000]] }));
  assert.equal(r[0].status === undefined ? 'ok' : r[0].status, 'ok'); assert.equal(r[0].month, '2026-12');
  const p = all(t.db, 'SELECT * FROM invoice_payments'); assert.equal(p.length, 1); assert.equal(p[0].status, 'aplicado'); assert.equal(p[0].amount_cents, 30000); assert.equal(p[0].invoice_month, '2026-12'); assert.equal(p[0].origin, 'fatura_pdf');
  assert.match(p[0].evidence, /fatura anterior zerada no PDF/);
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM invoice_payment_refs WHERE source_type='fatura_pdf'").n, 1);
  const c = cardRow(t); assert.equal(c.total, 1000); assert.equal(c.payment.applied, 300); assert.equal(c.payment.residual, 700); assert.equal(c.payment.status, 'parcial');
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM tx WHERE kind='pagamento'").n, 1);
});

test('T11: anterior 500, pagamento 500 (da anterior), consumos 800, crédito 50 -> pagamento NÃO abate esta fatura (sugerido p/ a anterior); gasto 800-50 uma vez só', () => {
  const { t } = setup('t11.pdf', fatura({ prev: 50000, pays: [['05/12', 50000]], credits: [['06/12', 5000]], buys: [['12/11', 'LOJA A', 80000]] }));
  const p = all(t.db, 'SELECT * FROM invoice_payments'); assert.equal(p.length, 1); assert.equal(p[0].status, 'sugerido'); assert.equal(p[0].invoice_month, '2026-11');
  const c = cardRow(t); assert.equal(c.total, 750, 'consumos 800 − crédito 50, uma vez só'); assert.equal(c.payment.applied, 0); assert.equal(c.payment.residual, 750);
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM tx WHERE kind='estorno'").n, 1);
  t.sync(); assert.equal(all(t.db, 'SELECT id FROM invoice_payments').length, 1, 'novo sync não duplica');
});

test('T11b: pagamentos maiores que a anterior e uma só linha com o excedente -> só ela é adiantamento desta fatura', () => {
  const { t } = setup('t11b.pdf', fatura({ prev: 50000, pays: [['03/12', 50000], ['07/12', 20000]], buys: [['12/11', 'LOJA A', 100000]] }));
  const p = all(t.db, 'SELECT amount_cents,status,invoice_month FROM invoice_payments ORDER BY amount_cents');
  assert.deepEqual(p, [{ amount_cents: 20000, status: 'aplicado', invoice_month: '2026-12' }, { amount_cents: 50000, status: 'sugerido', invoice_month: '2026-11' }]);
  const c = cardRow(t); assert.equal(c.total, 1000); assert.equal(c.payment.applied, 200);
});

test('T12: nova versão do parser relê o PDF sem o arquivo mudar; mesma contagem de tx, categoria manual, ignorada e pagamentos preservados', () => {
  const versao = MP.PARSER_VERSION; const r0 = reads;
  try {
    const { t } = setup('t12.pdf', fatura({ prev: 0, pays: [['05/12', 30000]], buys: [['12/11', 'LOJA A', 60000], ['13/11', 'LOJA B', 40000]] }));
    assert.equal(reads, r0 + 1, 'primeira leitura'); t.sync(); assert.equal(reads, r0 + 1, 'mesma versão e arquivo igual: não relê');
    t.db.prepare("UPDATE tx SET category='Saúde', cat_manual=1 WHERE descr='LOJA A'").run(); t.db.prepare("UPDATE tx SET ignored=1 WHERE descr='LOJA B'").run();
    const antes = { tx: all(t.db, 'SELECT uid FROM tx ORDER BY uid'), pay: all(t.db, 'SELECT * FROM invoice_payments'), refs: all(t.db, 'SELECT * FROM invoice_payment_refs') };
    MP.PARSER_VERSION = `${versao}-teste`; const r = t.sync(); // simula mudança do parser: o arquivo continua o mesmo
    assert.equal(reads, r0 + 2, 'versão diferente relê'); assert.equal(r.length, 1); assert.equal(r[0].added, 0, 'nada novo: só atualiza');
    assert.deepEqual(all(t.db, 'SELECT uid FROM tx ORDER BY uid'), antes.tx);
    assert.deepEqual(all(t.db, 'SELECT category,cat_manual FROM tx WHERE descr=\'LOJA A\''), [{ category: 'Saúde', cat_manual: 1 }]);
    assert.equal(one(t.db, "SELECT ignored FROM tx WHERE descr='LOJA B'").ignored, 1);
    assert.deepEqual(all(t.db, 'SELECT * FROM invoice_payments'), antes.pay, 'pagamento intacto (mesmo id, status e evidência)'); assert.deepEqual(all(t.db, 'SELECT * FROM invoice_payment_refs'), antes.refs);
    assert.equal(JSON.parse(one(t.db, "SELECT info FROM file_notes WHERE file='t12.pdf'").info).parser, MP.PARSER_VERSION);
    t.sync(); assert.equal(reads, r0 + 2, 'versão gravada: não relê de novo');
    const c = cardRow(t); assert.equal(c.payment.applied, 300);
  } finally { MP.PARSER_VERSION = versao; }
});

test('T12b: PDF gravado sem versão (importação anterior ao parser novo) é relido uma vez e ganha as linhas de pagamento', () => {
  const { t } = setup('t12b.pdf', fatura({ prev: 0, pays: [['05/12', 30000]], buys: [['12/11', 'LOJA A', 100000]] }));
  t.db.prepare("DELETE FROM invoice_payment_refs").run(); t.db.prepare("DELETE FROM invoice_payments").run(); t.db.prepare("DELETE FROM tx WHERE kind='pagamento'").run();
  t.db.prepare("UPDATE file_notes SET info=json_remove(info,'$.parser') WHERE file='t12b.pdf'").run(); const antes = reads;
  t.sync(); assert.equal(reads, antes + 1); assert.equal(one(t.db, "SELECT COUNT(*) n FROM tx WHERE kind='pagamento'").n, 1); assert.equal(all(t.db, 'SELECT status FROM invoice_payments')[0].status, 'aplicado');
});

test('G4: PDF aritmeticamente inconsistente continua recusado, sem gravar tx, importação nem pagamento', () => {
  const { t, r } = setup('g4.pdf', fatura({ prev: 0, pays: [['05/12', 30000]], buys: [['12/11', 'LOJA A', 100000]], skew: 100 }));
  assert.equal(r[0].status, 'recusado'); assert.match(r[0].reason, /A conta não fecha/);
  for (const tb of ['tx', 'imports', 'invoice_payments', 'invoice_payment_refs']) assert.equal(one(t.db, `SELECT COUNT(*) n FROM ${tb}`).n, 0, tb);
  assert.equal(one(t.db, "SELECT status FROM file_notes WHERE file='g4.pdf'").status, 'recusado');
});
