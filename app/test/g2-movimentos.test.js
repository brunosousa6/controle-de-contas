'use strict';
// G2/T21-T22: ledger-sombra de movimentos bancários (docs/G2_LEDGER_BANCARIO.md). Tudo SINTÉTICO (nomes e valores inventados, bancos temporários).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mk, mkTmp } = require('./helpers');
const { bank, one, all, scene } = require('./recon-helpers');
const DB = require('../db');
const BM = require('../bankmovements');
const H = require('../scripts/homologar');
const { createImporter } = require('../importer');

const HOJE = '2026-12-03';
const addAcc = (t, n = 'Conta A') => Number(t.db.prepare('INSERT INTO accounts(name,active) VALUES(?,1)').run(n).lastInsertRowid);
const mov = (t) => all(t.db, 'SELECT * FROM bank_movements ORDER BY date,id');
const nMov = (t) => one(t.db, 'SELECT COUNT(*) n FROM bank_movements').n;
const nSrc = (t) => one(t.db, 'SELECT COUNT(*) n FROM bank_movement_sources').n;
const touch = (t, f) => { const p = path.join(t.inbox, f); const d = new Date(Date.now() + 5000 + Math.floor(Math.random() * 1e6)); fs.utimesSync(p, d, d); }; // força a releitura (mtime diferente)
const day = (d) => `202611${String(d).padStart(2, '0')}`;
const dayRows = (from, to) => { const r = []; for (let d = from; d <= to; d++) r.push([day(d), -(d * 10), 'Pix - Enviado', `${String(d).padStart(2, '0')}/11 LOJA TESTE ${d}`]); return r; };
const R3 = [['20261101', -10, 'Pix - Enviado', 'LOJA UM'], ['20261102', -20, 'Pix - Enviado', 'LOJA DOIS'], ['20261103', 300, 'Pix - Recebido', 'CLIENTE TESTE']];

test('MB01: mesmo arquivo duas vezes = N movimentos; reimportar não cria nada; cópia renomeada = 0 novos e 2 fontes', () => {
  const t = mk({ files: { 'a.ofx': bank({ rows: R3 }) } }); addAcc(t);
  t.sync(); assert.equal(nMov(t), 3); assert.equal(nSrc(t), 3);
  assert.deepEqual(mov(t).map((m) => m.amount_cents), [-1000, -2000, 30000]);
  touch(t, 'a.ofx'); t.sync(); assert.equal(nMov(t), 3, 'mesmo arquivo relido'); assert.equal(nSrc(t), 3);
  t.write('copia-renomeada.ofx', bank({ rows: R3 })); t.sync();
  assert.equal(nMov(t), 3, 'cópia renomeada não cria movimento'); assert.equal(nSrc(t), 6);
  assert.deepEqual(all(t.db, 'SELECT COUNT(*) n FROM bank_movement_sources GROUP BY movement_id').map((x) => x.n), [2, 2, 2]);
});

test('MB02: arquivos sobrepostos (dias 1-10 e 6-15) em qualquer ordem = mesmo conjunto; sobreposição tem 2 fontes', () => {
  const run = (na, nb) => {
    const t = mk({ files: { [na]: bank({ rows: dayRows(1, 10) }), [nb]: bank({ rows: dayRows(6, 15) }) } }); addAcc(t); t.sync();
    const set = all(t.db, 'SELECT uid,date,amount_cents,(SELECT COUNT(*) FROM bank_movement_sources s WHERE s.movement_id=m.id) src FROM bank_movements m ORDER BY uid');
    return set;
  };
  const x = run('a.ofx', 'b.ofx'); const y = run('z-primeiro-b.ofx', 'a-depois.ofx'); // a ordem de processamento é por nome: inverte quem entra primeiro
  assert.equal(x.length, 15); assert.deepEqual(x, y);
  assert.equal(x.filter((m) => m.src === 2).length, 5, 'dias 6-10 vistos nos dois arquivos');
  assert.equal(x.filter((m) => m.src === 1).length, 10);
});

test('MB03: dois Pix idênticos e legítimos no mesmo dia e arquivo = 2 movimentos (#1 e #2); em arquivo sobreposto continuam 2, nunca 4', () => {
  const rows = [['20261101', -50, 'Pix - Enviado', 'CAFE TESTE'], ['20261101', -50, 'Pix - Enviado', 'CAFE TESTE']];
  const t = mk({ files: { 'a.ofx': bank({ rows }) } }); addAcc(t); t.sync();
  const m = mov(t); assert.equal(m.length, 2); assert.deepEqual(m.map((x) => x.uid.split('#')[1]).sort(), ['1', '2']);
  t.write('b.ofx', bank({ rows: [...rows, ['20261102', -5, 'Pix - Enviado', 'OUTRO']] })); t.sync();
  assert.equal(nMov(t), 3, 'quantidade por chave = máximo entre arquivos, não a soma'); assert.equal(nSrc(t), 5);
});

test('MB04: compra e estorno com o mesmo FITID (sinais diferentes) = 2 movimentos, líquido 0', () => {
  const ofx = bank({ rows: [['20261101', -80, 'Compra', 'LOJA TESTE'], ['20261101', 80, 'Estorno', 'LOJA TESTE']] }).replace(/<FITID>[^<]*<\/FITID>/g, '<FITID>MESMO1</FITID>');
  const t = mk({ files: { 'a.ofx': ofx } }); addAcc(t); t.sync();
  const m = mov(t); assert.equal(m.length, 2); assert.equal(m.reduce((a, x) => a + x.amount_cents, 0), 0); assert.deepEqual(m.map((x) => x.amount_cents).sort((a, b) => a - b), [-8000, 8000]);
});

test('extrato sem saldo (sem LEDGERBAL) também grava movimentos; valor assinado em centavos inteiros; sem número de conta', () => {
  const ofx = bank({ rows: [['20261101', -12.34, 'Pix - Enviado', 'LOJA X'], ['20261102', 0.1 + 0.2, 'Pix - Recebido', 'Y']] }).replace(/<LEDGERBAL>[\s\S]*<\/LEDGERBAL>/, '');
  const t = mk({ files: { 'a.ofx': ofx } }); addAcc(t); const r = t.sync()[0];
  assert.equal(r.balance, null); assert.equal(nMov(t), 2); assert.deepEqual(mov(t).map((m) => m.amount_cents), [-1234, 30]);
  assert.ok(mov(t).every((m) => Number.isInteger(m.amount_cents) && m.currency === 'BRL'));
  assert.deepEqual(mov(t).map((m) => [m.movement_type, m.status]), [['pix_saida', 'ativo'], ['pix_entrada', 'revisao']], 'T23: classificação roda na importação (entrada ambígua vai para revisão)');
  assert.ok(!JSON.stringify(mov(t)).includes('11111-1'), 'número da conta nunca vai para o ledger');
});

test('MB12: conta não vinculada vai para revisão com 0 movimentos; ao resolver os movimentos aparecem uma vez só', () => {
  const t = mk({ files: { 'ext.ofx': bank({ acct: '22222-2', rows: R3 }) } }); addAcc(t, 'Conta A'); const b = addAcc(t, 'Conta B');
  const r = t.sync()[0]; assert.equal(r.status, 'revisao'); assert.equal(nMov(t), 0); assert.equal(nSrc(t), 0);
  const rv = one(t.db, "SELECT id FROM import_reviews WHERE status='pendente'");
  assert.equal(t.imp.resolveReview(rv.id, { account_id: b }).ok, true);
  assert.equal(nMov(t), 3); assert.equal(nSrc(t), 3); assert.ok(mov(t).every((m) => m.account_id === b));
  touch(t, 'ext.ofx'); t.sync(); assert.equal(nMov(t), 3, 'reprocessar não duplica'); assert.equal(nSrc(t), 3);
});

test('MB13: data futura e moeda estrangeira = 0 movimentos', () => {
  const t = mk({ files: { 'fut.ofx': bank({ dtasof: '20261210', rows: R3 }), 'usd.ofx': bank({ cur: 'USD', rows: R3 }), 'sem.ofx': bank({ acct: null, rows: R3 }) } }); addAcc(t);
  const rs = Object.fromEntries(t.sync().map((r) => [r.file, r.code]));
  assert.deepEqual(rs, { 'fut.ofx': 'data_futura', 'usd.ofx': 'moeda', 'sem.ofx': 'sem_identificacao' }); assert.equal(nMov(t), 0); assert.equal(nSrc(t), 0);
});

test('decisão manual (categoria, ignorado) nunca é sobrescrita por reimportação; nome é atualizado', () => {
  const t = mk({ files: { 'a.ofx': bank({ rows: R3 }) } }); addAcc(t); t.sync();
  const [m1, m2] = mov(t);
  t.db.prepare("UPDATE bank_movements SET cat_manual=1, category='Mercado' WHERE id=?").run(m1.id);
  t.db.prepare("UPDATE bank_movements SET status='ignorado' WHERE id=?").run(m2.id);
  touch(t, 'a.ofx'); t.sync(); t.imp.reprocessMovements();
  const [a, b] = mov(t); assert.equal(a.cat_manual, 1); assert.equal(a.category, 'Mercado'); assert.equal(b.status, 'ignorado'); assert.equal(nMov(t), 3);
});

test('removeFile: tira só a referência do arquivo; o movimento sai quando não sobra fonte (decisão manual permanece)', () => {
  const t = mk({ files: { 'a.ofx': bank({ rows: R3 }), 'b.ofx': bank({ rows: R3.slice(0, 2) }) } }); addAcc(t); t.sync();
  assert.equal(nMov(t), 3); assert.equal(nSrc(t), 5);
  let r = BM.removeFile(t.db, 'a.ofx'); assert.equal(r.sources, 3); assert.equal(r.removed, 1, 'só a linha exclusiva de a.ofx saiu'); assert.equal(nMov(t), 2); assert.equal(nSrc(t), 2);
  t.db.prepare("UPDATE bank_movements SET cat_manual=1, category='X' WHERE id=(SELECT MIN(id) FROM bank_movements)").run();
  r = BM.removeFile(t.db, 'b.ofx'); assert.equal(r.removed, 1); assert.equal(nMov(t), 1, 'o movimento com decisão manual fica'); assert.equal(nSrc(t), 0);
});

test('reimportar arquivo alterado: linha que saiu perde só a fonte; list() filtra e não vaza origem', () => {
  const t = mk({ files: { 'a.ofx': bank({ rows: R3 }) } }); const acc = addAcc(t); t.sync();
  t.write('a.ofx', bank({ rows: R3.slice(0, 2) })); touch(t, 'a.ofx'); t.sync(); assert.equal(nMov(t), 2);
  const l = BM.list(t.db, { account: acc, from: '2026-11-02', type: 'pix_saida', status: 'ativo' }); assert.equal(l.total, 1); assert.deepEqual(l.items[0].files, ['a.ofx']); assert.equal(l.items[0].sources, 1);
  assert.ok(!JSON.stringify(BM.list(t.db)).includes('11111-1'));
});

test('reprocessBankStatements: extratos já importados preenchem o ledger; idempotente; relê só do inbox', () => {
  const t = mk({ files: { 'a.ofx': bank({ rows: R3 }), 'b.ofx': bank({ rows: dayRows(5, 6) }) } }); addAcc(t); t.sync();
  t.db.exec('DROP TABLE bank_movement_sources; DROP TABLE bank_movements;'); BM.ensure(t.db); assert.equal(nMov(t), 0);
  const r1 = BM.reprocessBankStatements(t.db, t.imp); assert.deepEqual(r1.map((x) => x.ok), [true, true]); assert.equal(nMov(t), 5);
  BM.reprocessBankStatements(t.db, t.imp); assert.equal(nMov(t), 5); assert.equal(nSrc(t), 5);
  fs.rmSync(path.join(t.inbox, 'b.ofx')); const r3 = BM.reprocessBankStatements(t.db, t.imp);
  assert.match(r3.find((x) => x.file === 'b.ofx').error, /ausente/); assert.equal(nMov(t), 5, 'arquivo ausente não apaga nada');
});

// ---- prova de não vazamento e ensaio de rollback (homologar copiar/retrato/comparar numa cópia sintética) ----
function origemPreMigracao() {
  const t = mk(); const s = scene(t, { loan: false, invoice: 1000 });
  t.write('ext.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [['20261202', -300, 'Pix - Enviado', '02/12 AURORA'], ['20261201', -45, 'Pix - Enviado', 'LOJA TESTE'], ['20261201', 800, 'Pix - Recebido', 'CLIENTE TESTE']] })); t.sync();
  assert.ok(nMov(t) >= 3, 'cenário já importado');
  t.db.exec('DROP TABLE bank_movement_sources; DROP TABLE bank_movements;'); // estado ANTERIOR à migração (sem o ledger)
  const dir = mkTmp('g2mov'); const f = path.join(dir, 'contas.sqlite'); t.db.exec(`VACUUM INTO '${f.replace(/\\/g, '/')}'`); t.db.close();
  return { dir, f, inbox: t.inbox, s };
}

test('NÃO VAZAMENTO: migração + reprocessamento não mudam nenhum _cents; backup pré-movimentos criado uma vez; rollback = retrato original', () => {
  const { dir, f, inbox } = origemPreMigracao();
  const copia = path.join(dir, 'copia.sqlite'); assert.equal(H.copiar(f, copia).ok, true);
  const antes = H.retrato(copia, { hoje: HOJE });
  assert.equal(antes.tabelas.bank_movements, undefined, 'cópia ainda sem o ledger');
  assert.ok(Object.keys(antes.cartoes).length > 0 && Object.keys(antes.contas).length > 0, 'retrato cobre cartão e conta');
  // migra a cópia (backup + tabelas) e reprocessa os extratos
  const db = DB.openDb(copia); const mg = DB.migrate(db, { dbPath: copia, inboxDir: inbox });
  assert.equal(mg.migrated, false);
  const bk = path.join(dir, 'contas.backup-pre-movimentos.sqlite'); assert.ok(fs.existsSync(bk), 'backup antes da primeira criação');
  const bkAntes = fs.statSync(bk).size; const imp = createImporter(db, inbox);
  const rp = BM.reprocessBankStatements(db, imp); assert.deepEqual(rp.map((x) => x.ok), [true]);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM bank_movements').get().n >= 3);
  DB.migrate(db, { dbPath: copia, inboxDir: inbox }); BM.reprocessBankStatements(db, imp); // idempotente; o backup não é sobrescrito
  assert.equal(fs.statSync(bk).size, bkAntes);
  // o backup não tem o ledger
  const { DatabaseSync } = require('node:sqlite'); const b = new DatabaseSync(bk, { readOnly: true });
  assert.equal(b.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='bank_movements'").get().n, 0); b.close();
  db.close();
  const depois = H.retrato(copia, { hoje: HOJE });
  const cmp = H.comparar(antes, depois, {}); // sem --permitir
  assert.equal(cmp.diffs.filter((d) => d.dinheiro).length, 0, JSON.stringify(cmp.diffs.filter((d) => d.dinheiro)));
  assert.equal(cmp.ok, true); assert.ok(depois.tabelas.bank_movements >= 3);
  assert.deepEqual(cmp.diffs.map((d) => d.chave).sort(), ['tabelas.bank_movement_sources', 'tabelas.bank_movements'], 'única diferença: as duas tabelas novas');
  // rollback ensaiado: apagar as duas tabelas devolve o retrato anterior à migração
  const db2 = DB.openDb(copia); db2.exec('DROP TABLE bank_movement_sources; DROP TABLE bank_movements;'); db2.close();
  const volta = H.retrato(copia, { hoje: HOJE });
  assert.equal(JSON.stringify(volta), JSON.stringify(antes)); assert.equal(H.comparar(antes, volta, { estrito: true }).diffs.length, 0);
});
