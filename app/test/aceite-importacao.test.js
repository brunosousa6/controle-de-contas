'use strict';
// Aceite de importação (T06-T18): cenários SINTÉTICOS (nomes e valores inventados) rodando contra o código atual.
// Cada teste afirma o comportamento ESPERADO; o que o código ainda não cumpre fica marcado com `todo` (e o motivo).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mk, OFX, CSV } = require('./helpers');
const { bank, one, all, scene } = require('./recon-helpers');
const Q = require('../queries');
const Cash = require('../cashflow');
const Recon = require('../recon');
const Gap = require('../invoicegap');
const Credits = require('../credits');
const L = require('../lib');

const TODAY = '2026-12-03';
const VISA = '5522000000001111';
const FAT_DEZ = 'OUROCARD_VISA-Dez_26.ofx';
const FAT_NOV = 'OUROCARD_VISA-Nov_26.ofx';
const ABERTA = 'OUROCARD_VISA-Proxima_Fatura.ofx';
// OFX de cartão: rows [AAAAMMDD, valor (negativo = compra), memo]; bal = BALAMT (negativo = a pagar)
const cartao = (bal, dtasof, rows) => OFX(VISA, dtasof, rows.map(([d, a, m]) => [d, Number(a).toFixed(2), m])).replace('<BALAMT>-1.00', `<BALAMT>${Number(bal).toFixed(2)}`);
const cardId = (db) => one(db, "SELECT id FROM cards WHERE name='Ourocard Visa'").id;
const byCard = (db, month, id) => Q.summary(db, month).byCard.find((c) => c.id === id);
const touch = (p, ms = 7000) => { const d = new Date(Date.now() + ms); fs.utimesSync(p, d, d); };
const incomesN = (db) => one(db, 'SELECT COUNT(*) n FROM incomes').n;
const kinds = (db, where = '1=1', ...a) => all(db, `SELECT descr,amount,kind,month,due_real,file,category,cat_manual FROM tx WHERE ${where} ORDER BY date,amount,id`, ...a);

test('T06: estorno de compra no cartão (sem pagamento bancário) reduz o consumo, não é pagamento nem receita', () => {
  const t = mk({ files: { [FAT_DEZ]: cartao(-50, '20261209', [['20261110', -100, 'LOJA TESTE'], ['20261112', -50, 'MERCADO TESTE'], ['20261115', 100, 'ESTORNO LOJA TESTE']]) } });
  t.sync();
  const id = cardId(t.db);
  const est = kinds(t.db, "descr LIKE 'ESTORNO%'");
  assert.equal(est.length, 1); assert.equal(est[0].kind, 'estorno'); assert.equal(est[0].amount, 100);
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM tx WHERE kind='pagamento'").n, 0, 'estorno nunca vira pagamento');
  assert.equal(incomesN(t.db), 0, 'estorno não cria receita/salário');
  const dez = byCard(t.db, '2026-12', id);
  assert.equal(dez.total, 50, 'consumo de 150 cai 100 com o estorno');
  const flow = Object.fromEntries(Q.summary(t.db, '2026-12').flow.map((x) => [x.month, x]));
  assert.equal(flow['2026-12'].receitas, 0, 'estorno não soma como receita'); assert.equal(flow['2026-12'].gastos, 50);
});

test('T06b: estorno no CSV Nubank (valor negativo, título "Estorno ...") não deveria virar pagamento', { todo: 'lib.js:parseNubankCSV classifica todo valor negativo como pagamento (linha kind: amt < 0), sem distinguir "Estorno"' }, () => {
  const t = mk({ files: { 'Nubank_2026-12-10.csv': CSV([['2026-11-10', 'Loja Teste', '100.00'], ['2026-11-15', 'Estorno Loja Teste', '-100.00'], ['2026-11-20', 'Mercado Teste', '30.00']]) } });
  t.sync();
  const est = kinds(t.db, "descr LIKE 'Estorno%'");
  assert.equal(est.length, 1); assert.equal(est[0].kind, 'estorno', 'estorno deve ser estorno, não pagamento');
  assert.equal(incomesN(t.db), 0);
  assert.equal(byCard(t.db, '2026-12', one(t.db, "SELECT id FROM cards WHERE name='Nubank'").id).total, 30);
});

test('T07: pagamento de fatura (OFX positivo, CSV Nubank negativo) vira kind pagamento e fica fora do total da fatura', () => {
  const t = mk({ files: {
    [FAT_DEZ]: cartao(-200, '20261209', [['20261102', 300, 'PAGAMENTO RECEBIDO'], ['20261103', 120, 'Pagamento de fatura'], ['20261110', -150, 'LOJA TESTE'], ['20261112', -50, 'MERCADO TESTE']]),
    'Nubank_2026-12-10.csv': CSV([['2026-11-02', 'Pagamento recebido', '-300.00'], ['2026-11-10', 'Loja Teste', '80.00']]),
  } });
  t.sync();
  const ofxPay = kinds(t.db, "file=? AND amount IN (300,120)", FAT_DEZ);
  assert.equal(ofxPay.length, 2); assert.ok(ofxPay.every((r) => r.kind === 'pagamento'), JSON.stringify(ofxPay));
  const csvPay = kinds(t.db, "file='Nubank_2026-12-10.csv' AND amount=300");
  assert.equal(csvPay.length, 1); assert.equal(csvPay[0].kind, 'pagamento', 'CSV: negativo "Pagamento recebido" é pagamento');
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM tx WHERE kind='estorno'").n, 0, 'pagamento não é estorno');
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM tx WHERE kind='despesa' AND amount IN (300,120)").n, 0, 'pagamento não é despesa');
  assert.equal(byCard(t.db, '2026-12', cardId(t.db)).total, 200, 'total da fatura OFX sem o pagamento');
  assert.equal(byCard(t.db, '2026-12', one(t.db, "SELECT id FROM cards WHERE name='Nubank'").id).total, 80, 'total da fatura CSV sem o pagamento');
  assert.deepEqual(Gap.compute(t.db), [], 'pagamento não entra na soma de linhas (sem falso aviso de fatura incompleta)');
  assert.equal(incomesN(t.db), 0);
});

test('T08: OFX de cartão com o MESMO FITID para compra e estorno distintos: as duas ficam; reimportar/renomear não duplica', () => {
  // OFX() do helper usa FITID=1 em todas as linhas; compra e estorno têm mesma data/memo, valores de sinal oposto
  const txt = cartao(-30, '20261209', [['20261110', -80, 'LOJA TESTE'], ['20261110', 80, 'LOJA TESTE'], ['20261111', -30, 'MERCADO TESTE']]);
  assert.equal((txt.match(/<FITID>1<\/FITID>/g) || []).length, 3, 'todas as linhas com o mesmo FITID');
  const t = mk({ files: { [FAT_DEZ]: txt } });
  t.sync();
  assert.deepEqual(kinds(t.db, "descr='LOJA TESTE'").map((r) => `${r.kind}:${r.amount}`).sort(), ['despesa:80', 'estorno:80'], 'compra e estorno preservados');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM tx').n, 3);
  const p = path.join(t.inbox, FAT_DEZ); touch(p); t.sync();
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM tx').n, 3, 'mesmo arquivo tocado: sem duplicar');
  t.write('OUROCARD_VISA-Dez_26 (1).ofx', txt); t.sync();
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM tx').n, 3, 'mesmo conteúdo em arquivo renomeado: sem duplicar');
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM tx WHERE kind='estorno'").n, 1);
  assert.equal(byCard(t.db, '2026-12', cardId(t.db)).total, 30);
});

test('T09: duas compras legítimas iguais (mesmo dia/loja/valor) permanecem; o mesmo conteúdo em outro arquivo não multiplica o total', () => {
  const rows = [['20261110', -40, 'LOJA TESTE'], ['20261110', -40, 'LOJA TESTE'], ['20261112', -20, 'MERCADO TESTE']];
  const t = mk({ files: { [FAT_DEZ]: cartao(-100, '20261209', rows) } });
  t.sync();
  const compras = () => one(t.db, "SELECT COUNT(*) n FROM tx WHERE descr='LOJA TESTE' AND kind='despesa'").n;
  assert.equal(compras(), 2, 'as duas compras iguais ficam');
  assert.equal(byCard(t.db, '2026-12', cardId(t.db)).total, 100);
  t.write('OUROCARD_VISA-Dez_26_copia.ofx', cartao(-100, '20261209', rows)); t.sync();
  assert.equal(compras(), 2, 'segundo arquivo com o mesmo conteúdo: ainda duas compras');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM tx').n, 3);
  assert.equal(byCard(t.db, '2026-12', cardId(t.db)).total, 100, 'total da fatura não multiplica');
  assert.deepEqual(Gap.compute(t.db), []);
});

test('T10: fatura aberta importada antes da fechada do mesmo mês: a fechada substitui o provisório, sem duplicar, e preserva categoria manual', () => {
  const aberta = cartao(0, '20261203', [['20261120', -120, 'LOJA ALFA'], ['20261125', -60, 'LOJA BETA'], ['20261126', -20, 'LOJA DELTA']]);
  const t = mk({ files: { [ABERTA]: aberta } });
  t.sync();
  assert.equal(one(t.db, 'SELECT open FROM imports').open, 1, 'detectada como aberta');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM tx').n, 3);
  t.db.prepare("UPDATE tx SET category='Saúde', cat_manual=1 WHERE descr='LOJA ALFA'").run();
  t.write(FAT_DEZ, cartao(-210, '20261209', [['20261120', -120, 'LOJA ALFA'], ['20261125', -60, 'LOJA BETA'], ['20261128', -30, 'LOJA GAMA']]));
  t.sync();
  const dez = kinds(t.db, "kind='despesa'");
  assert.deepEqual(dez.map((r) => r.descr).sort(), ['LOJA ALFA', 'LOJA BETA', 'LOJA GAMA'], 'sem duplicar; o provisório que não está na fechada sai: ' + JSON.stringify(dez));
  assert.ok(dez.every((r) => r.due_real === 1 && r.month === '2026-12'), 'tudo na fatura fechada de dezembro: ' + JSON.stringify(dez));
  const alfa = one(t.db, "SELECT category,cat_manual FROM tx WHERE descr='LOJA ALFA'");
  assert.deepEqual([alfa.category, alfa.cat_manual], ['Saúde', 1], 'categoria manual preservada');
  assert.equal(byCard(t.db, '2026-12', cardId(t.db)).total, 210);
});

test('T13: fatura fechada com total oficial maior que a soma das linhas: avisa a diferença e não cria lançamento de ajuste', () => {
  const t = mk({ files: { [FAT_DEZ]: cartao(-540, '20261209', [['20261110', -250, 'POSTO TESTE'], ['20261112', -90, 'LOJA TESTE']]) } });
  t.sync();
  const g = Gap.compute(t.db);
  assert.equal(g.length, 1); assert.deepEqual([g[0].month, g[0].lines, g[0].official, g[0].diff], ['2026-12', 340, 540, 200]);
  assert.match(g[0].message, /Fatura incompleta/);
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM tx').n, 2, 'nenhum lançamento a mais');
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM tx WHERE manual=1 OR projected=1 OR LOWER(descr) LIKE '%ajuste%'").n, 0, 'sem ajuste');
  assert.equal(byCard(t.db, '2026-12', cardId(t.db)).total, 340, 'totais do app seguem só nas linhas');
});

test('T14: extrato bancário com duas contas ativas e origem sem vínculo inequívoco: nenhum saldo muda e vai para a revisão', () => {
  const t = mk({ files: { 'ext1.ofx': bank({ acct: '22222-2', bal: '500.00', rows: [['20261201', -10, 'Pix - Enviado', '01/12 PADARIA TESTE']] }) } });
  const a = Number(t.db.prepare("INSERT INTO accounts(name,active) VALUES('Conta A',1)").run().lastInsertRowid);
  const b = Number(t.db.prepare("INSERT INTO accounts(name,active) VALUES('Conta B',1)").run().lastInsertRowid);
  t.db.prepare("INSERT INTO account_balances(account_id,date,balance) VALUES(?,'2026-11-30',100),(?,'2026-11-30',200)").run(a, b);
  const snap = () => JSON.stringify(all(t.db, 'SELECT account_id,date,balance,source FROM account_balances ORDER BY account_id,date'));
  const before = snap();
  const r = t.sync().find((x) => x.file === 'ext1.ofx');
  assert.equal(r.status, 'revisao');
  assert.equal(snap(), before, 'nenhum saldo de nenhuma conta muda');
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM import_reviews WHERE status='pendente' AND file='ext1.ofx'").n, 1);
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_origins').n, 0, 'sem vínculo automático');
});

// ---- conciliação (T15, T17)
const ROW_PAY = ['20261202', -98.2, 'Pix - Enviado', '02/12 10:00 AURORA PAGAMENTOS'];
function setup(rows, sceneOpts) {
  const t = mk(); const s = scene(t, sceneOpts); const file = 'ext.ofx';
  const put = (rr = rows) => t.write(file, bank({ bal: '1000.00', dtasof: '20261203', rows: rr }));
  put(); return { t, s, file, put };
}

test('T15: baixa automática desfeita (Recon.undo ou Saldo/clear) não é reaplicada ao sincronizar o mesmo extrato de novo', () => {
  const { t, s, file, put } = setup([ROW_PAY]); t.sync();
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s.fatura).n, 1, 'baixa automática feita na 1a importação');
  const id = one(t.db, "SELECT id FROM recon_items WHERE state='confirmado'").id;
  assert.equal(Recon.undo(t.db, id, TODAY).ok, true);
  const check = (msg) => {
    assert.equal(one(t.db, 'SELECT undone FROM auto_marks WHERE key=?', s.fatura).undone, 1, msg);
    assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s.fatura).n, 0, msg);
  };
  check('após desfazer');
  put([ROW_PAY, ['20261202', -12, 'Pix - Enviado', '02/12 PADARIA']]); touch(path.join(t.inbox, file)); t.sync(); check('mesmo extrato modificado e sincronizado de novo');
  t.write('copia.ofx', fs.readFileSync(path.join(t.inbox, file), 'latin1')); t.sync(); check('mesmo extrato em arquivo renomeado');
  // pelo Saldo (cashflow.mark clear)
  const { t: t2, s: s2 } = setup([ROW_PAY]); t2.sync();
  assert.equal(Cash.mark(t2.db, s2.fatura, { action: 'clear' }, TODAY).ok, true);
  t2.write('copia.ofx', fs.readFileSync(path.join(t2.inbox, 'ext.ofx'), 'latin1')); t2.sync();
  assert.equal(one(t2.db, 'SELECT undone FROM auto_marks WHERE key=?', s2.fatura).undone, 1);
  assert.equal(one(t2.db, 'SELECT COUNT(*) n FROM cash_marks WHERE key=?', s2.fatura).n, 0);
});

const PIX_950 = ['20261202', -950, 'Pix - Enviado', '02/12 10:00 FULANO TESTE'];

test('T17: parcela de empréstimo e fatura com o mesmo valor e janela de data: o Pix não baixa nenhum automaticamente', () => {
  const { t, s } = setup([PIX_950], { invoice: 950 }); t.sync();
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM cash_marks').n, 0, 'nenhuma baixa');
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM auto_marks WHERE undone=0').n, 0);
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM recon_items WHERE state='confirmado'").n, 0);
  assert.notEqual(one(t.db, 'SELECT status FROM loan_payments WHERE loan_id=? AND n=1', s.loan).status, 'paga', 'parcela não baixada');
  assert.equal(one(t.db, "SELECT state FROM recon_items WHERE row_amount=950").state, 'ambiguo');
});

test('T17b: depois de baixa manual (cashflow.mark paid) da fatura, nova sincronização não a altera', () => {
  const { t, s, file, put } = setup([PIX_950], { invoice: 950 }); t.sync();
  assert.equal(Cash.mark(t.db, s.fatura, { action: 'paid', paid_date: '2026-12-02' }, TODAY).ok, true);
  const mark = () => JSON.stringify(all(t.db, 'SELECT key,paid_date,include_today FROM cash_marks ORDER BY key'));
  const before = mark(); assert.match(before, /fatura/);
  put([PIX_950, ['20261202', -12, 'Pix - Enviado', '02/12 PADARIA']]); touch(path.join(t.inbox, file)); t.sync();
  assert.equal(mark(), before, 'baixa manual preservada e nenhuma outra baixa criada (parcela não é baixada pelo mesmo Pix)');
});

test('T18: fatura fechada credora (+150) e compras de 100 no mês seguinte: sem receita; fatura seguinte 0 e sobra crédito de 50', () => {
  const t = mk({ files: {
    [FAT_NOV]: cartao(150, '20261109', [['20261015', -50, 'LOJA A'], ['20261020', 200, 'ESTORNO LOJA B']]),
    [ABERTA]: cartao(0, '20261203', [['20261120', -100, 'LOJA C']]),
  } });
  t.sync();
  const id = cardId(t.db);
  assert.equal(incomesN(t.db), 0, 'crédito não vira receita');
  const s = Q.summary(t.db, '2026-12');
  const dez = s.byCard.find((c) => c.id === id);
  assert.equal(dez.total, 0, 'fatura seguinte fica 0'); assert.equal(dez.creditUsed, 100);
  const cr = s.credits.find((c) => c.card_id === id); assert.equal(cr.available, 50, 'sobra crédito disponível de 50');
  const direto = Credits.compute(t.db, { totals: new Map([[`${id}|2026-12`, 100]]) }).get(id); assert.equal(direto.available, 50);
  for (const x of Q.summary(t.db, '2026-11').flow.filter((f) => f.month >= '2026-11' && f.month <= '2026-12')) assert.equal(x.receitas, 0, `receitas ${x.month}`);
  assert.ok(Q.summary(t.db, '2026-11').byCard.every((c) => c.total >= 0), 'fatura credora não vira gasto negativo');
});
