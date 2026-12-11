'use strict';
// G2/T23: classificação dos movimentos bancários (docs/G2_LEDGER_BANCARIO.md, "Classificação"). Tudo SINTÉTICO (Pessoa Exemplo, Loja Teste, valores inventados, bancos temporários).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mk, mkTmp, OFX } = require('./helpers');
const { bank, one, all, scene } = require('./recon-helpers');
const DB = require('../db');
const BM = require('../bankmovements');
const MC = require('../movementclass');
const Recon = require('../recon');
const H = require('../scripts/homologar');
const { createImporter } = require('../importer');

const HOJE = '2026-12-03';
const addAcc = (t, n) => Number(t.db.prepare('INSERT INTO accounts(name,active) VALUES(?,1)').run(n).lastInsertRowid);
const movs = (t) => all(t.db, 'SELECT * FROM bank_movements ORDER BY date,id');
const byName = (t, memo) => all(t.db, 'SELECT * FROM bank_movements WHERE memo LIKE ? ORDER BY id', `%${memo}%`);
const snap = (t) => JSON.stringify(movs(t).map((m) => [m.id, m.movement_type, m.status, m.link_kind, m.link_ref, m.cat_manual, m.category]));
// Origem nova de extrato cai na revisão: o usuário vincula à conta cadastrada (caminho real) e os movimentos entram.
const vincula = (t, accId) => { const rv = one(t.db, "SELECT id FROM import_reviews WHERE status='pendente'"); assert.equal(t.imp.resolveReview(rv.id, { account_id: accId }).ok, true); };
// Duas contas próprias: a conta A é vinculada pelo primeiro extrato; a B só depois (o vínculo automático exige uma origem solta por vez).
function duas(rowsA, rowsB, { balA = '5000.00', balB = '800.00' } = {}) {
  const t = mk(); addAcc(t, 'Conta A');
  t.write('a.ofx', bank({ acct: '11111-1', bal: balA, rows: rowsA })); t.sync();
  const b = addAcc(t, 'Conta B'); t.write('b.ofx', bank({ acct: '22222-2', bal: balB, rows: rowsB })); t.sync();
  vincula(t, b);
  return { t, b };
}

test('MB09: transferência A->B de 250 entre contas próprias = duas pontas ligadas, neutras; consolidado 0', () => {
  const { t } = duas([['20261110', -250, 'Pix - Enviado', 'TRANSF PARA CONTA B']], [['20261111', 250, 'Pix - Recebido', 'TRANSF DE CONTA A']]);
  const m = movs(t); assert.equal(m.length, 2);
  assert.ok(m.every((x) => x.movement_type === 'transferencia_propria' && x.link_kind === 'transferencia' && x.status === 'ativo'));
  assert.equal(m[0].link_ref, String(m[1].id)); assert.equal(m[1].link_ref, String(m[0].id));
  assert.equal(MC.consolidated(t.db), 0); assert.equal(MC.expenseCandidates(t.db), 0);
});

test('MB09b: a ponta que chega primeiro fica em revisão e é ligada quando a contrapartida chega (qualquer ordem de importação)', () => {
  const t = mk(); const a = addAcc(t, 'Conta A'); const b = addAcc(t, 'Conta B'); t.write('a.ofx', bank({ rows: [['20261110', -250, 'Pix - Enviado', 'TRANSF PARA CONTA B']] })); t.sync(); vincula(t, a);
  const um = movs(t); assert.equal(um[0].movement_type, 'transferencia_propria'); assert.equal(um[0].status, 'revisao'); assert.equal(um[0].link_kind, null, 'sem contrapartida: pendente, sem vínculo inventado');
  t.write('b.ofx', bank({ acct: '22222-2', rows: [['20261112', 250, 'Pix - Recebido', 'TRANSF DE CONTA A']] })); t.sync(); vincula(t, b);
  assert.ok(movs(t).every((x) => x.status === 'ativo' && x.link_kind === 'transferencia'), 'a ponta antiga também foi ligada');
});

test('MB10: transferência A->B 250 + tarifa 3 = só a tarifa é custo; consolidado -3', () => {
  const { t } = duas([['20261110', -250, 'Pix - Enviado', 'TRANSF PARA CONTA B'], ['20261110', -3, 'Tarifa', 'TARIFA TRANSFERENCIA']], [['20261110', 250, 'Pix - Recebido', 'TRANSF DE CONTA A']]);
  const tar = byName(t, 'TARIFA')[0]; assert.equal(tar.movement_type, 'tarifa'); assert.equal(tar.status, 'ativo');
  assert.equal(MC.consolidated(t.db), -300); assert.equal(MC.expenseCandidates(t.db), -300);
  assert.equal(all(t.db, "SELECT COUNT(*) n FROM bank_movements WHERE movement_type='transferencia_propria'")[0].n, 2);
});

test('MB11: entrada ambígua (salário, principal de empréstimo, resgate, desconhecida) = revisão, nunca receita', () => {
  const t = mk(); addAcc(t, 'Conta A');
  t.write('a.ofx', bank({ rows: [['20261102', 4321.09, 'Pix - Recebido', 'PESSOA EXEMPLO'], ['20261103', 9000, 'Crédito', 'CREDITO CONTRATO'], ['20261104', 777.77, 'Resgate', 'RESGATE APLICACAO']] })); t.sync();
  const m = movs(t); assert.equal(m.length, 3);
  assert.ok(m.every((x) => x.status === 'revisao' && x.movement_type !== 'receita' && !x.link_kind), JSON.stringify(m.map((x) => [x.movement_type, x.status])));
  assert.deepEqual(m.map((x) => x.movement_type), ['pix_entrada', 'credito', 'credito']);
});

test('receita: entrada com valor e data de uma receita cadastrada liga a ela (recorrente e única); sem 2ª ligação para a mesma ocorrência', () => {
  const t = mk(); addAcc(t, 'Conta A');
  const i1 = Number(t.db.prepare("INSERT INTO incomes(descr,amount,recurring,day,start_month,category,active) VALUES('Salário Exemplo',3000,1,5,'2026-10','Salário',1)").run().lastInsertRowid);
  const i2 = Number(t.db.prepare("INSERT INTO incomes(descr,amount,recurring,date,category,active) VALUES('Bônus Exemplo',500,0,'2026-11-20','Outros',1)").run().lastInsertRowid);
  t.write('a.ofx', bank({ rows: [['20261106', 3000, 'Pix - Recebido', 'EMPRESA TESTE'], ['20261107', 3000, 'Pix - Recebido', 'EMPRESA TESTE'], ['20261121', 500, 'Pix - Recebido', 'BONUS TESTE']] })); t.sync();
  const m = movs(t);
  assert.deepEqual([m[0].movement_type, m[0].link_kind, m[0].link_ref, m[0].status], ['receita', 'receita', String(i1), 'ativo']);
  assert.deepEqual([m[1].movement_type, m[1].link_kind, m[1].status], ['pix_entrada', null, 'revisao'], 'segunda entrada igual no mesmo mês não duplica a receita');
  assert.deepEqual([m[2].movement_type, m[2].link_ref], ['receita', String(i2)]);
});

test('parcela de empréstimo: saída com valor e data da parcela liga a loan:n; valor diferente não liga', () => {
  const t = mk(); const s = scene(t, { loan: true, invoice: 0 });
  t.write('a.ofx', bank({ rows: [['20261206', -950, 'Pix - Enviado', 'FINANCIAMENTO ALFA'], ['20261201', -951, 'Pix - Enviado', 'OUTRO']] })); t.sync();
  const m = movs(t);
  assert.deepEqual([m[0].movement_type, m[0].link_kind, m[0].link_ref, m[0].status], ['pix_saida', null, null, 'ativo']);
  assert.deepEqual([m[1].movement_type, m[1].link_kind, m[1].link_ref, m[1].status], ['parcela_emprestimo', 'parcela_emprestimo', `${s.loan}:1`, 'ativo']);
  assert.equal(MC.expenseCandidates(t.db), -95100, 'a parcela ligada não é candidata a despesa');
});

test('conta conjunta: transferência por texto ou pelo valor de conj_total = compromisso fixo já contado (vínculo conjunta), nunca despesa; sem vínculo inventado em outro caso', () => {
  const t = mk(); addAcc(t, 'Conta A'); t.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('conj_total','1500')").run();
  t.write('a.ofx', bank({ rows: [['20261105', -1500, 'Pix - Enviado', 'TRANSF MENSAL'], ['20261106', -420.5, 'Pix - Enviado', 'REPASSE CONTA CONJUNTA'], ['20261107', -1500, 'Compra', 'LOJA TESTE'], ['20261108', 90, 'Pix - Recebido', 'CONTA CONJUNTA RETORNO']] })); t.sync();
  const m = movs(t);
  assert.deepEqual([m[0].movement_type, m[0].link_kind, m[0].link_ref, m[0].status], ['transferencia_propria', 'conjunta', 'conj_total', 'ativo']);
  assert.deepEqual([m[1].movement_type, m[1].link_kind, m[1].status], ['transferencia_propria', 'conjunta', 'ativo']);
  assert.deepEqual([m[2].movement_type, m[2].link_kind], ['debito', null], 'mesmo valor, mas sem texto de transferência: não é a conjunta');
  assert.deepEqual([m[3].movement_type, m[3].status, m[3].link_kind], ['transferencia_propria', 'revisao', null], 'entrada da conjunta: revisão, nunca receita');
  assert.equal(MC.expenseCandidates(t.db), -150000, 'só a compra é candidata; a conjunta não conta em dobro');
  // o resumo não muda por causa do ledger
  const Q = require('../queries'); const before = JSON.stringify(Q.summary(t.db, '2026-11'));
  t.db.exec('DELETE FROM bank_movement_sources; DELETE FROM bank_movements'); assert.equal(JSON.stringify(Q.summary(t.db, '2026-11')), before);
});

test('MB06: pagamento de fatura visto no extrato e na fatura do cartão = um pagamento lógico, o movimento do banco liga a ele e não vira despesa', () => {
  const t = mk(); addAcc(t, 'Conta A');
  const cid = one(t.db, "SELECT id FROM cards WHERE name='Ourocard Visa'").id;
  t.db.prepare(`INSERT INTO tx(uid,source,card_id,date,charge_date,month,due_date,due_real,descr,base,amount,kind,category,modality,projected,manual)
    VALUES('sint#ouro','Ourocard Visa',?,'2026-11-20','2026-12-09','2026-12','2026-12-09',1,'Loja Teste','Loja Teste',1000,'despesa','Outros','Crédito à vista',0,0)`).run(cid);
  t.write('ext.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [['20261202', -300, 'Pix - Enviado', '02/12 OUROCARD']] })); t.sync();
  const antes = movs(t)[0]; assert.equal(antes.link_kind, null);
  t.write('OUROCARD_VISA-Jan_27.ofx', OFX('5522000000001111', '20261228', [['20261202', '300.00', 'PAGAMENTO RECEBIDO']]).replace('<BALAMT>-1.00', '<BALAMT>-700.00')); t.sync();
  const it = all(t.db, "SELECT * FROM recon_items WHERE kind='parcial'")[0]; assert.ok(it); assert.equal(Recon.confirm(t.db, it.id, HOJE).ok, true); t.sync();
  assert.equal(one(t.db, 'SELECT COUNT(*) n FROM invoice_payments').n, 1); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM invoice_payment_refs').n, 2);
  const m = movs(t); assert.equal(m.length, 1); const pid = one(t.db, 'SELECT id FROM invoice_payments').id;
  assert.deepEqual([m[0].movement_type, m[0].link_kind, m[0].link_ref, m[0].status], ['pagamento_cartao', 'fatura_pagamento', String(pid), 'ativo']);
  assert.equal(MC.expenseCandidates(t.db), 0, 'zero despesa nova');
  // desvincular a referência do extrato: o movimento perde o vínculo (sem evidência) e volta a revisão pelo texto/Pix, nunca some em silêncio
  const IP = require('../invoicepay'); const ext = one(t.db, "SELECT id FROM invoice_payment_refs WHERE source_type='extrato'");
  assert.equal(IP.unlinkRef(t.db, pid, ext.id, 'conferi').ok, true); MC.classify(t.db);
  const d = movs(t)[0]; assert.equal(d.link_kind, null); assert.notEqual(d.movement_type, 'pagamento_cartao');
});

test('pagamento de cartão só por texto (sem evidência) = revisão, sem vínculo inventado; compra no débito não é pagamento', () => {
  const t = mk(); addAcc(t, 'Conta A');
  t.write('a.ofx', bank({ rows: [['20261105', -480, 'Pagamento', 'PGTO FATURA CARTAO'], ['20261106', -15, 'Compra', 'COMPRA CARTAO DEBITO LOJA TESTE']] })); t.sync();
  const m = movs(t);
  assert.deepEqual([m[0].movement_type, m[0].status, m[0].link_kind], ['pagamento_cartao', 'revisao', null]);
  assert.deepEqual([m[1].movement_type, m[1].status], ['debito', 'ativo']);
});

test('tarifa/juros/IOF por palavra; saídas restantes = pix_saida/debito/outro', () => {
  const t = mk(); addAcc(t, 'Conta A');
  t.write('a.ofx', bank({ rows: [['20261101', -7.9, 'Tarifa', 'TARIFA PACOTE SERVICOS'], ['20261102', -1.1, 'IOF', 'IOF DIARIO'], ['20261103', -22, 'Juros', 'JUROS CHEQUE ESPECIAL'], ['20261104', -33, 'Pix - Enviado', 'PESSOA EXEMPLO'], ['20261105', -44, 'Compra', 'COMPRA NO DEBITO LOJA TESTE'], ['20261106', -55, 'Outros', 'LANCAMENTO DIVERSO']] })); t.sync();
  assert.deepEqual(movs(t).map((x) => x.movement_type), ['tarifa', 'juros', 'juros', 'pix_saida', 'debito', 'outro']);
});

test('decisão manual sobrevive à reclassificação (cat_manual, ignorado, vínculo manual); classificar 3x dá o mesmo resultado', () => {
  const t = mk(); addAcc(t, 'Conta A');
  t.write('a.ofx', bank({ rows: [['20261101', -10, 'Pix - Enviado', 'LOJA UM'], ['20261102', -20, 'Pix - Enviado', 'LOJA DOIS'], ['20261103', -30, 'Pix - Enviado', 'LOJA TRES'], ['20261104', 40, 'Pix - Recebido', 'PESSOA EXEMPLO']] })); t.sync();
  const [a, b, c] = movs(t);
  t.db.prepare("UPDATE bank_movements SET cat_manual=1, category='Mercado', movement_type='debito' WHERE id=?").run(a.id);
  t.db.prepare("UPDATE bank_movements SET status='ignorado', movement_type='outro' WHERE id=?").run(b.id);
  t.db.prepare("UPDATE bank_movements SET link_kind='manual', link_ref='x1', auto_class=0, movement_type='receita', status='ativo' WHERE id=?").run(c.id);
  const antes = movs(t).filter((m) => m.id <= c.id).map((m) => JSON.stringify(m));
  MC.classify(t.db); MC.classify(t.db); const s1 = snap(t); MC.classify(t.db); assert.equal(snap(t), s1, 'idempotente');
  assert.deepEqual(movs(t).filter((m) => m.id <= c.id).map((m) => JSON.stringify(m)), antes, 'nenhum campo das linhas decididas mudou, nem updated_at');
  // reimportar o mesmo arquivo também preserva
  const p = path.join(t.inbox, 'a.ofx'); const d = new Date(Date.now() + 9000); fs.utimesSync(p, d, d); t.sync(); assert.equal(snap(t), s1);
  // vínculo automático some junto com a fonte; vínculo manual fica mesmo sem fonte
  BM.removeFile(t.db, 'a.ofx'); assert.deepEqual(movs(t).map((m) => m.id), [a.id, b.id, c.id]);
});

test('classify(db,{accountId}) só grava na conta pedida e dá o mesmo resultado por movimento', () => {
  const { t, b } = duas([['20261110', -250, 'Pix - Enviado', 'TRANSF PARA CONTA B'], ['20261111', -5, 'Pix - Enviado', 'LOJA TESTE']], [['20261110', 250, 'Pix - Recebido', 'TRANSF DE CONTA A']]);
  const full = snap(t);
  t.db.prepare("UPDATE bank_movements SET movement_type='outro', status='ativo', link_kind=NULL, link_ref=NULL, auto_class=0").run();
  const r = MC.classify(t.db, { accountId: b }); assert.equal(r.total, 1);
  assert.equal(all(t.db, "SELECT COUNT(*) n FROM bank_movements WHERE auto_class=1")[0].n, 1, 'só a conta B foi gravada');
  MC.classify(t.db); assert.equal(snap(t), full);
});

test('reprocessMovements classifica; BM.classify exportado; ledger-sombra: nenhuma tabela fora de bank_movements muda', () => {
  const t = mk(); const s = scene(t, { loan: true, invoice: 1000 });
  t.write('ext.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [['20261202', -300, 'Pix - Enviado', '02/12 AURORA'], ['20261201', 800, 'Pix - Recebido', 'CLIENTE TESTE']] })); t.sync();
  t.db.prepare("UPDATE bank_movements SET movement_type='outro', status='ativo', link_kind=NULL, link_ref=NULL, auto_class=0").run();
  const outras = () => JSON.stringify(['tx', 'invoice_payments', 'invoice_payment_refs', 'cash_marks', 'recon_items', 'account_balances', 'loan_payments', 'incomes'].map((n) => all(t.db, `SELECT * FROM ${n} ORDER BY 1,2`)));
  const antes = outras(); const rp = t.imp.reprocessMovements(); assert.deepEqual(rp.map((x) => x.ok), [true]);
  assert.equal(outras(), antes); assert.equal(typeof BM.classify, 'function'); assert.ok(movs(t).every((m) => m.auto_class === 1)); assert.ok(s.loan);
  assert.deepEqual(movs(t).map((m) => m.movement_type).sort(), ['pix_entrada', 'pix_saida']);
});

// ---- prova de não vazamento: retrato antes x depois da classificação, comparar sem --permitir ----
test('NÃO VAZAMENTO (T23): classificar (cartão + extratos + receita + empréstimo + transferência) não muda nenhum _cents; comparar sem --permitir = zero diferenças', () => {
  const t = mk(); const s = scene(t, { loan: true, invoice: 1000 });
  t.db.prepare("INSERT INTO incomes(descr,amount,recurring,day,start_month,category,active) VALUES('Salário Exemplo',5000,1,2,'2026-11','Salário',1)").run();
  t.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('conj_total','1500')").run();
  t.write('a.ofx', bank({ acct: '11111-1', bal: '5000.00', dtasof: '20261203', rows: [['20261202', -300, 'Pix - Enviado', '02/12 AURORA'], ['20261202', -950, 'Pix - Enviado', 'FINANCIAMENTO ALFA'], ['20261202', 5000, 'Pix - Recebido', 'EMPRESA TESTE'],
    ['20261201', -250, 'Pix - Enviado', 'TRANSF PARA CONTA B'], ['20261201', -1500, 'Pix - Enviado', 'TRANSF MENSAL'], ['20261201', -3, 'Tarifa', 'TARIFA PIX'], ['20261130', 77, 'Pix - Recebido', 'PESSOA EXEMPLO']] })); t.sync();
  const bId = addAcc(t, 'Conta B'); t.write('b.ofx', bank({ acct: '22222-2', bal: '800.00', dtasof: '20261203', rows: [['20261201', 250, 'Pix - Recebido', 'TRANSF DE CONTA A']] })); t.sync(); vincula(t, bId);
  assert.ok(movs(t).some((m) => m.link_kind === 'transferencia') && movs(t).some((m) => m.link_kind === 'conjunta') && movs(t).some((m) => m.link_kind === 'parcela_emprestimo') && movs(t).some((m) => m.link_kind === 'receita'), 'cenário cobre as regras');
  t.db.prepare("UPDATE bank_movements SET movement_type='outro', status='ativo', link_kind=NULL, link_ref=NULL, auto_class=0").run(); // estado ANTES da classificação
  const dir = mkTmp('g2cls'); const f = path.join(dir, 'contas.sqlite'); t.db.exec(`VACUUM INTO '${f.replace(/\\/g, '/')}'`); t.db.close();
  const copia = path.join(dir, 'copia.sqlite'); assert.equal(H.copiar(f, copia).ok, true);
  const antes = H.retrato(copia, { hoje: HOJE });
  assert.ok(Object.keys(antes.cartoes).length > 0 && Object.keys(antes.contas).length > 0);
  const db = DB.openDb(copia); DB.migrate(db, { dbPath: copia, inboxDir: t.inbox });
  const r = BM.classify(db); assert.ok(r.changed >= 8, JSON.stringify(r));
  const imp = createImporter(db, t.inbox); BM.reprocessBankStatements(db, imp); // e pelo caminho de reprocessamento
  const n = db.prepare("SELECT COUNT(*) n FROM bank_movements WHERE movement_type<>'outro'").get().n; assert.ok(n >= 8); db.close();
  const depois = H.retrato(copia, { hoje: HOJE });
  const cmp = H.comparar(antes, depois, {}); // sem --permitir
  assert.equal(cmp.diffs.filter((d) => d.dinheiro).length, 0, JSON.stringify(cmp.diffs.filter((d) => d.dinheiro)));
  assert.equal(cmp.diffs.length, 0, JSON.stringify(cmp.diffs)); assert.equal(cmp.ok, true); assert.equal(JSON.stringify(antes.cartoes), JSON.stringify(depois.cartoes));
});
