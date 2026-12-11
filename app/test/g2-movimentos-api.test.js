'use strict';
// G2/T25: API de movimentos bancários (consulta paginada, cobertura, decisão manual reversível, reprocessar) + prova de não vazamento via homologar. Tudo SINTÉTICO.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { newApp, serve } = require('./revisao-helpers');
const { mkTmp } = require('./helpers');
const { bank, scene } = require('./recon-helpers');
const BM = require('../bankmovements');
const H = require('../scripts/homologar');

const HOJE = '2026-12-03';
const UIDS = [];
const rows = (acc, list) => list.map(([date, v, name, memo], i) => { const uid = `uid-secreto-${acc}-${date}-${i}-${v}`; UIDS.push(uid); return { uid, date, signed: v, name, desc: memo || name }; });

async function boot() {
  const app = await newApp(); const s = scene({ db: app.db }, { loan: true, invoice: 1000 });
  BM.record(app.db, { accountId: s.acc, file: 'nov.ofx', rows: rows(s.acc, [['2026-11-01', 500, 'Pix - Recebido', 'PIX DE FULANO EXEMPLO'], ['2026-11-05', -80, 'Pix - Enviado', 'PIX MERCADO TESTE'], ['2026-11-05', -12.5, 'Pix - Enviado', 'PIX PADARIA TESTE'],
    ['2026-11-10', -3, 'Tarifa', 'TARIFA MENSAL'], ['2026-12-04', -950, 'Pix - Enviado', 'FINANCIAMENTO ALFA']]) });
  BM.record(app.db, { accountId: s.acc, file: 'dez.ofx', rows: rows(s.acc, [['2026-12-01', -40, 'Compra no debito', 'COMPRA DEBITO LOJA TESTE'], ['2026-12-02', 1000, 'Pix - Recebido', 'PIX EMPRESA TESTE']]) });
  BM.classify(app.db);
  const c = await serve(app); return { app, s, ...c };
}
const snapDb = (db) => JSON.stringify(db.prepare('SELECT memo,movement_type,status,link_kind,link_ref,cat_manual,auto_class,category FROM bank_movements ORDER BY memo').all()); // sem id: reimportar linhas que saíram do arquivo recria ids
const get = async (b, qs = '') => { const r = await b.req('GET', `/api/bank-movements${qs}`); assert.equal(r.status, 200, r.text); return r.json; };

test('sem sessão: 401 em todas as rotas de movimentos e na mesclagem', async () => {
  const b = await boot();
  try {
    for (const [m, p] of [['GET', '/api/bank-movements'], ['GET', '/api/bank-movements/coverage'], ['POST', '/api/bank-movements/reprocess'], ['PATCH', '/api/bank-movements/1'], ['POST', '/api/bank-movements/1/undo-manual'], ['POST', '/api/invoice-payments/1/merge']]) {
      const r = await fetch(`http://127.0.0.1:${b.port}${p}`, { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'GET' ? undefined : '{}' }); assert.equal(r.status, 401, `${m} ${p}`);
    }
  } finally { b.close(); }
});

test('listagem: filtros (conta, período, tipo, status, texto), ordem estável data desc/id desc, paginação com total estável, per <= 200, filtros inválidos 400', async () => {
  const b = await boot();
  try {
    const all = await get(b); assert.equal(all.total, 7); assert.equal(all.items.length, 7); assert.equal(all.page, 1);
    const ord = all.items.map((i) => [i.date, i.id]); assert.deepEqual(ord, [...ord].sort((x, y) => (x[0] === y[0] ? y[1] - x[1] : x[0] < y[0] ? 1 : -1)), 'data desc, id desc');
    const p1 = await get(b, '?per=3&page=1'), p2 = await get(b, '?per=3&page=2'), p3 = await get(b, '?per=3&page=3');
    assert.deepEqual([p1.total, p2.total, p3.total], [7, 7, 7]); assert.equal(p1.pages, 3); assert.deepEqual([p1.items.length, p2.items.length, p3.items.length], [3, 3, 1]);
    assert.deepEqual([...p1.items, ...p2.items, ...p3.items].map((i) => i.id), all.items.map((i) => i.id), 'páginas concatenadas = lista inteira, sem repetir nem pular');
    assert.equal((await get(b, `?account=${b.s.acc}`)).total, 7); assert.equal((await get(b, '?account=9999')).total, 0);
    assert.equal((await get(b, '?from=2026-11-05&to=2026-11-10')).total, 3); assert.equal((await get(b, '?from=2026-12-01')).total, 3);
    assert.equal((await get(b, '?type=tarifa')).total, 1); assert.equal((await get(b, '?type=parcela_emprestimo')).total, 1);
    assert.equal((await get(b, '?q=padaria')).total, 1); assert.equal((await get(b, '?q=pix')).total >= 4, true); assert.equal((await get(b, '?q=%25')).total, 0, 'curinga é literal');
    const st = (await get(b, '?status=revisao')).items; assert.ok(st.length >= 1 && st.every((i) => i.status === 'revisao'));
    for (const bad of ['?per=201', '?per=0', '?page=0', '?page=x', '?from=2026-13-01', '?type=zzz', '?status=zzz', '?account=a']) assert.equal((await b.req('GET', `/api/bank-movements${bad}`)).status, 400, bad);
    assert.equal((await get(b, '?per=200')).per, 200);
  } finally { b.close(); }
});

test('privacidade: a resposta não traz uid, número de conta nem identificador de origem; só campos permitidos e nomes de arquivo', async () => {
  const b = await boot();
  try {
    const r = await b.req('GET', '/api/bank-movements?per=200'); const txt = r.text;
    for (const u of UIDS) assert.ok(!txt.includes(u), 'uid vazou'); assert.ok(!/"uid"|acct|origin|account_number|hash/i.test(txt), 'campo de identidade na resposta');
    const it = r.json.items[0]; assert.deepEqual(Object.keys(it).sort(), ['account_id', 'account_name', 'amount_cents', 'category', 'date', 'id', 'link', 'manual', 'memo', 'movement_type', 'name', 'sources', 'status']);
    assert.equal(it.account_name, 'Conta A'); assert.ok(it.sources.every((f) => /\.ofx$/.test(f))); assert.ok(Number.isInteger(it.amount_cents));
    const cv = await b.req('GET', '/api/bank-movements/coverage'); for (const u of UIDS) assert.ok(!cv.text.includes(u)); assert.ok(!/"uid"|acct|account_number|hash/i.test(cv.text));
  } finally { b.close(); }
});

test('cobertura: rota devolve estados por conta; sem âncoras = sem_cobertura (nunca zero/completa)', async () => {
  const b = await boot();
  try {
    let c = (await b.req('GET', '/api/bank-movements/coverage')).json; assert.equal(c.accounts.length, 1); assert.equal(c.accounts[0].status, 'sem_cobertura'); assert.ok(c.accounts[0].alerts.some((x) => x.code === 'ancoras_insuficientes'));
    b.app.db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,?,?,'manual')").run(b.s.acc, '2026-10-31', 0);
    b.app.db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,?,?,'manual')").run(b.s.acc, '2026-11-22', 454.5); // 500 - 80 - 12,5 - 3 = 404,5 => não fecha
    c = (await b.req('GET', `/api/bank-movements/coverage?account=${b.s.acc}`)).json.accounts[0]; assert.notEqual(c.status, 'completa'); assert.equal(c.intervals[0].diff_cents, 5000); assert.equal((await b.req('GET', '/api/bank-movements/coverage?account=x')).status, 400);
    b.app.db.prepare("UPDATE account_balances SET balance=404.5 WHERE date='2026-11-22'").run();
    assert.equal((await b.req('GET', '/api/bank-movements/coverage')).json.accounts[0].status, 'completa');
  } finally { b.close(); }
});

test('PATCH manual: aceita só category/status/movement_type/link; valida; sobrevive a reclassificar, reimportar e reprocessar; undo-manual restaura o automático (reversível)', async () => {
  const b = await boot();
  try {
    const cat = b.app.db.prepare('SELECT name FROM categories ORDER BY id LIMIT 1').get().name;
    const pix = (await get(b, '?q=MERCADO')).items[0]; assert.equal(pix.movement_type, 'pix_saida'); assert.equal(pix.manual, false); const auto = snapDb(b.app.db);
    const url = `/api/bank-movements/${pix.id}`;
    for (const bad of [{}, { amount_cents: 1 }, { date: '2026-01-01' }, { status: 'x' }, { movement_type: 'x' }, { category: 'Categoria Inexistente Zzz' }, { link_kind: 'x', link_ref: '1' }, { link_kind: 'receita', link_ref: '99999' }, { link_kind: 'transferencia', link_ref: String(pix.id) }, { link_kind: 'fatura_pagamento', link_ref: '99999' }, { link_kind: 'parcela_emprestimo', link_ref: '99:9' }, { link_ref: '1' }]) {
      assert.ok([400, 404].includes((await b.req('PATCH', url, bad)).status), JSON.stringify(bad));
    }
    assert.equal((await b.req('PATCH', '/api/bank-movements/99999', { category: cat })).status, 404); assert.equal(snapDb(b.app.db), auto, 'pedidos inválidos não alteram nada');
    const ok = await b.req('PATCH', url, { category: cat, movement_type: 'debito', status: 'revisao' }); assert.equal(ok.status, 200, ok.text);
    assert.deepEqual([ok.json.item.category, ok.json.item.movement_type, ok.json.item.status, ok.json.item.manual], [cat, 'debito', 'revisao', true]);
    const manual = snapDb(b.app.db);
    BM.classify(b.app.db); BM.classify(b.app.db); assert.equal(snapDb(b.app.db), manual, 'reclassificar não sobrescreve');
    BM.record(b.app.db, { accountId: b.s.acc, file: 'nov.ofx', rows: rows(b.s.acc, [['2026-11-01', 500, 'Pix - Recebido', 'PIX DE FULANO EXEMPLO']]) }); // reimportação (o arquivo "perdeu" linhas e ganhou de volta)
    BM.record(b.app.db, { accountId: b.s.acc, file: 'nov.ofx', rows: rows(b.s.acc, [['2026-11-01', 500, 'Pix - Recebido', 'PIX DE FULANO EXEMPLO'], ['2026-11-05', -80, 'Pix - Enviado', 'PIX MERCADO TESTE'], ['2026-11-05', -12.5, 'Pix - Enviado', 'PIX PADARIA TESTE'], ['2026-11-10', -3, 'Tarifa', 'TARIFA MENSAL'], ['2026-12-04', -950, 'Pix - Enviado', 'FINANCIAMENTO ALFA']]) });
    BM.classify(b.app.db); const now = (await get(b, '?q=MERCADO')).items[0]; assert.deepEqual([now.id, now.category, now.movement_type, now.status], [pix.id, cat, 'debito', 'revisao'], 'decisão manual sobrevive à reimportação');
    assert.equal((await b.req('POST', '/api/bank-movements/reprocess', {})).status, 200); assert.equal((await get(b, '?q=MERCADO')).items[0].category, cat);
    // vínculo válido (parcela existente) e remoção do vínculo
    const loan = b.app.db.prepare('SELECT loan_id,n FROM loan_payments ORDER BY n DESC LIMIT 1').get();
    const lk = await b.req('PATCH', url, { link_kind: 'parcela_emprestimo', link_ref: `${loan.loan_id}:${loan.n}` }); assert.equal(lk.status, 200, lk.text); assert.deepEqual(lk.json.item.link, { kind: 'parcela_emprestimo', ref: `${loan.loan_id}:${loan.n}` });
    assert.equal((await b.req('PATCH', url, { link_kind: null })).json.item.link, null);
    // desfazer: volta ao automático, idempotente
    const un = await b.req('POST', `${url}/undo-manual`, {}); assert.equal(un.status, 200); assert.equal(un.json.changed, true);
    assert.deepEqual([un.json.item.category, un.json.item.movement_type, un.json.item.status, un.json.item.manual], [null, 'pix_saida', 'ativo', false]); assert.equal(snapDb(b.app.db), auto, 'estado idêntico ao automático original');
    assert.equal((await b.req('POST', `${url}/undo-manual`, {})).json.changed, false); assert.equal((await b.req('POST', '/api/bank-movements/99999/undo-manual', {})).status, 404);
  } finally { b.close(); }
});

test('PATCH status ignorado: o movimento sai da soma da cobertura e o desfazer o traz de volta', async () => {
  const b = await boot();
  try {
    const db = b.app.db; db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,?,?,'manual')").run(b.s.acc, '2026-10-31', 0); db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,?,?,'manual')").run(b.s.acc, '2026-11-22', 404.5);
    const st = async () => (await b.req('GET', `/api/bank-movements/coverage?account=${b.s.acc}`)).json.accounts[0].intervals[0];
    assert.equal((await st()).status, 'completa'); const tar = (await get(b, '?type=tarifa')).items[0];
    assert.equal((await b.req('PATCH', `/api/bank-movements/${tar.id}`, { status: 'ignorado' })).status, 200); let iv = await st(); assert.equal(iv.status, 'divergente'); assert.equal(iv.diff_cents, -300);
    await b.req('POST', `/api/bank-movements/${tar.id}/undo-manual`, {}); assert.equal((await st()).status, 'completa');
  } finally { b.close(); }
});

test('reprocessar extratos já importados: idempotente (2 chamadas = mesmo ledger e mesma cobertura)', async () => {
  const app = await newApp(); const acc = Number(app.db.prepare("INSERT INTO accounts(name,active) VALUES('Conta A',1)").run().lastInsertRowid);
  app.drop('ext.ofx', bank({ bal: '1000.00', dtasof: '20261203', rows: [['20261201', -7, 'Pix - Enviado', '01/12 PADARIA TESTE'], ['20261202', 100, 'Pix - Recebido', 'PIX EMPRESA TESTE']] })); app.sync();
  const rv = app.db.prepare("SELECT id FROM import_reviews WHERE status='pendente'").get(); if (rv) assert.equal(app.imp.resolveReview(rv.id, { account_id: acc }).ok, true);
  const b = await serve(app);
  try {
    app.db.exec('DELETE FROM bank_movement_sources; DELETE FROM bank_movements'); // ledger "ainda vazio" como na base real antes da homologação
    const r1 = await b.req('POST', '/api/bank-movements/reprocess', {}); assert.equal(r1.status, 200); assert.equal(r1.json.results[0].inserted, 2); const s1 = snapDb(app.db);
    const r2 = await b.req('POST', '/api/bank-movements/reprocess', {}); assert.equal(r2.json.results[0].inserted, 0); assert.equal(r2.json.results[0].existing, 2);
    assert.equal(snapDb(app.db), s1); assert.equal(app.db.prepare('SELECT COUNT(*) n FROM bank_movements').get().n, 2); assert.equal(r2.json.classified.changed, 0);
    assert.ok(!r1.text.includes(app.dir), 'sem caminho de disco na resposta');
  } finally { b.close(); }
});

// ---- prova de não vazamento: homologar copiar/retrato/comparar antes e depois de cobertura + chamadas da API (PATCH, undo, reprocess, listagem) ----
test('NÃO VAZAMENTO (T24/T25): cobertura + GET/PATCH/undo/reprocess não mudam nenhum _cents de summary/cards/fluxo; comparar sem --permitir = zero diferenças', async () => {
  const b = await boot();
  try {
    const db = b.app.db; db.prepare("INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,?,?,'manual')").run(b.s.acc, '2026-11-01', 500);
    const dir = mkTmp('g2api'); const snap = (n) => { const f = path.join(dir, `${n}.sqlite`); db.exec(`VACUUM INTO '${f.replace(/\\/g, '/')}'`); const c = path.join(dir, `${n}-copia.sqlite`); assert.equal(H.copiar(f, c).ok, true); return H.retrato(c, { hoje: HOJE }); };
    const antes = snap('antes'); assert.ok(Object.keys(antes.cartoes).length > 0 && Object.keys(antes.contas).length > 0, 'retrato cobre cartão e conta');
    await b.req('GET', '/api/bank-movements/coverage'); await get(b, '?per=5'); const m = (await get(b)).items[0];
    assert.equal((await b.req('PATCH', `/api/bank-movements/${m.id}`, { status: 'ignorado', movement_type: 'credito' })).status, 200);
    assert.equal((await b.req('PATCH', `/api/bank-movements/${(await get(b, '?type=tarifa')).items[0].id}`, { movement_type: 'outro' })).status, 200);
    await b.req('POST', `/api/bank-movements/${m.id}/undo-manual`, {}); await b.req('POST', '/api/bank-movements/reprocess', {}); await b.req('GET', '/api/bank-movements/coverage');
    const depois = snap('depois'); const cmp = H.comparar(antes, depois, {}); // sem --permitir
    assert.equal(cmp.diffs.filter((d) => d.dinheiro).length, 0, JSON.stringify(cmp.diffs.filter((d) => d.dinheiro))); assert.equal(cmp.diffs.length, 0, JSON.stringify(cmp.diffs)); assert.equal(cmp.ok, true);
    assert.equal(JSON.stringify(antes.cartoes), JSON.stringify(depois.cartoes)); assert.equal(JSON.stringify(antes.contas), JSON.stringify(depois.contas));
  } finally { b.close(); }
});
