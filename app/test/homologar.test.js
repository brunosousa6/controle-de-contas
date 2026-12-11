'use strict';
// G1/T13: procedimento de homologação numa CÓPIA do banco (scripts/homologar.js). Tudo SINTÉTICO, só bancos temporários.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { mk, mkTmp } = require('./helpers');
const { bank, scene } = require('./recon-helpers');
const IP = require('../invoicepay');
const H = require('../scripts/homologar');

const HOJE = '2026-12-03';
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// Banco-arquivo sintético: fatura de 1000 em dez/2026, extrato com pix de 300 (parcial confirmado como pagamento) e âncora de 5000.
function origem() {
  const t = mk(); const s = scene(t, { loan: false, invoice: 1000 });
  t.write('ext.ofx', bank({ bal: '5000.00', dtasof: '20261203', rows: [['20261202', -300, 'Pix - Enviado', '02/12 AURORA']] })); t.sync();
  const r = IP.record(t.db, { cardId: s.card, month: '2026-12', amount: 300, date: '2026-12-02', sourceType: 'manual', sourceRef: 'manual:t13' }); assert.equal(r.ok, true);
  const dir = mkTmp('homolog'); const f = path.join(dir, 'origem.sqlite');
  t.db.exec(`VACUUM INTO '${f.replace(/\\/g, '/')}'`); t.db.close();
  return { dir, f, s };
}

test('copiar: cópia consistente; origem intacta (hash); recusa destino existente e destino igual à origem', () => {
  const { dir, f } = origem(); const antes = sha(f);
  const d = path.join(dir, 'copia.sqlite');
  assert.equal(H.copiar(f, f).ok, false, 'destino igual à origem');
  const r = H.copiar(f, d); assert.equal(r.ok, true, r.error); assert.equal(r.fkViolacoes, 0); assert.ok(fs.existsSync(d));
  assert.equal(H.copiar(f, d).ok, false, 'destino existente');
  assert.equal(H.copiar(path.join(dir, 'nao-existe.sqlite'), path.join(dir, 'x.sqlite')).ok, false);
  assert.equal(sha(f), antes, 'origem não muda');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /\.tmp$/.test(n)), [], 'sem temporários');
  // sem WAL/SHM deixados ao lado da origem por causa da leitura
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /-wal$|-shm$/.test(n)), []);
});

test('copiar: arquivo que não é SQLite é recusado e não deixa destino', () => {
  const dir = mkTmp('homolog'); const lixo = path.join(dir, 'lixo.sqlite'); fs.writeFileSync(lixo, 'isto nao e um banco'.repeat(100));
  const r = H.copiar(lixo, path.join(dir, 'c.sqlite')); assert.equal(r.ok, false); assert.equal(fs.existsSync(path.join(dir, 'c.sqlite')), false);
});

test('retrato: só leitura, determinístico, sem descrições; chaves por id interno; métricas em centavos', () => {
  const { dir, f, s } = origem(); const d = path.join(dir, 'c.sqlite'); assert.equal(H.copiar(f, d).ok, true);
  const antes = sha(d);
  const a = H.retrato(d, { hoje: HOJE }); const b = H.retrato(d, { hoje: HOJE });
  assert.deepEqual(a, b); assert.equal(JSON.stringify(a), JSON.stringify(b), 'ordem de chaves estável');
  assert.equal(sha(d), antes, 'retrato não altera o banco (bytes)');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /-wal$|-shm$|-journal$/.test(n)), []);
  const k = `cartao:${s.card}|2026-12`; assert.ok(a.cartoes[k], 'fatura por id de cartão e mês');
  assert.deepEqual([a.cartoes[k].bruto_cents, a.cartoes[k].aplicado_cents, a.cartoes[k].restante_cents, a.cartoes[k].excesso_cents], [100000, 30000, 70000, 0]);
  assert.deepEqual(a.contas[`conta:${s.acc}`], { ancora_data: '2026-12-03', ancora_saldo_cents: 500000 });
  assert.equal(a.pagamentos.aplicado, 1); assert.ok(a.recon && typeof a.recon === 'object'); assert.ok(a.fluxo && Number.isInteger(a.fluxo.saldo_final_cents));
  assert.ok(a.user_version > 0); assert.ok(a.tabelas.tx >= 1);
  const txt = JSON.stringify(a);
  for (const p of ['Aurora', 'Loja Teste', 'Conta A', 'AURORA', 'Pix', 'Banco Teste']) assert.equal(txt.includes(p), false, `não vaza "${p}"`);
});

test('homologação ponta a ponta: copiar -> retrato -> "migração" na cópia -> retrato -> comparar; origem intacta; mudança forçada detectada', () => {
  const { dir, f, s } = origem(); const h0 = sha(f);
  const d = path.join(dir, 'copia.sqlite'); assert.equal(H.copiar(f, d).ok, true);
  const r0 = H.retrato(d, { hoje: HOJE });
  // 1) execução "neutra" do app na cópia (abre, roda DDL idempotente): nenhuma mudança de valor
  let w = new DatabaseSync(d); IP.ensure(w); w.close();
  const r1 = H.retrato(d, { hoje: HOJE });
  const c1 = H.comparar(r0, r1); assert.equal(c1.ok, true); assert.equal(c1.inesperados, 0);
  // 2) mudança forçada: mais um pagamento de 200 na fatura -> aplicado/restante mudam, e o fluxo
  w = new DatabaseSync(d); const rec = IP.record(w, { cardId: s.card, month: '2026-12', amount: 200, date: '2026-12-02', sourceType: 'manual', sourceRef: 'manual:forcado' }); assert.equal(rec.ok, true); w.close();
  const r2 = H.retrato(d, { hoje: HOJE });
  const k = `cartao:${s.card}|2026-12`;
  const c2 = H.comparar(r0, r2); assert.equal(c2.ok, false); assert.ok(c2.inesperados > 0);
  const ap = c2.diffs.find((x) => x.chave === `cartoes.${k}.aplicado_cents`); assert.deepEqual([ap.antes, ap.depois, ap.delta, ap.inesperado], [30000, 50000, 20000, true]);
  assert.equal(c2.diffs.find((x) => x.chave === `cartoes.${k}.bruto_cents`), undefined, 'bruto não muda');
  // --permitir: mudança esperada num prefixo não falha; o resto continua falhando
  const so = H.comparar(r0, r2, { permitir: [`cartoes.${k}.`, 'fluxo.', 'pagamentos.', 'tabelas.'] }); assert.equal(so.ok, true);
  assert.equal(H.comparar(r0, r2, { permitir: [`cartoes.${k}.aplicado_cents`] }).ok, false);
  // contagem muda (tabelas/pagamentos) é informativa, a menos que --estrito
  assert.equal(H.comparar(r0, r2, { permitir: [`cartoes.${k}.`, 'fluxo.'] }).ok, true);
  assert.equal(H.comparar(r0, r2, { permitir: [`cartoes.${k}.`, 'fluxo.'], estrito: true }).ok, false);
  assert.equal(sha(f), h0, 'o banco de origem nunca muda');
});

test('rollback: descartar a cópia e copiar de novo (ou restaurar a cópia anterior) devolve retrato idêntico', () => {
  const { dir, f, s } = origem();
  const d1 = path.join(dir, 'copia1.sqlite'); assert.equal(H.copiar(f, d1).ok, true);
  const base = H.retrato(d1, { hoje: HOJE });
  const guarda = path.join(dir, 'copia1.guardada.sqlite'); fs.copyFileSync(d1, guarda);
  const w = new DatabaseSync(d1); IP.record(w, { cardId: s.card, month: '2026-12', amount: 100, date: '2026-12-02', sourceType: 'manual', sourceRef: 'manual:rb' }); w.close();
  assert.equal(H.comparar(base, H.retrato(d1, { hoje: HOJE })).ok, false);
  fs.copyFileSync(guarda, d1); // rollback = restaurar a cópia guardada
  assert.equal(JSON.stringify(H.retrato(d1, { hoje: HOJE })), JSON.stringify(base));
  fs.rmSync(d1); assert.equal(H.copiar(f, d1).ok, true); // ou descartar e recopiar da origem
  assert.equal(JSON.stringify(H.retrato(d1, { hoje: HOJE })), JSON.stringify(base));
});

test('CLI: copiar, retrato e comparar (códigos de saída 0/1/2); retrato recusa sobrescrever saída', () => {
  const { dir, f, s } = origem(); const d = path.join(dir, 'c.sqlite'); const j0 = path.join(dir, 'a.json'); const j1 = path.join(dir, 'b.json');
  const out = []; const log = console.log; const err = console.error; console.log = (m) => out.push(String(m)); console.error = (m) => out.push(String(m));
  try {
    assert.equal(H.main(['copiar', f, d]), 0); assert.equal(H.main(['copiar', f, d]), 1);
    assert.equal(H.main(['retrato', d, j0, '--hoje', HOJE]), 0); assert.equal(H.main(['retrato', d, j0, '--hoje', HOJE]), 1, 'não sobrescreve');
    assert.equal(H.main(['comparar', j0, j0]), 0);
    const w = new DatabaseSync(d); IP.record(w, { cardId: s.card, month: '2026-12', amount: 50, date: '2026-12-02', sourceType: 'manual', sourceRef: 'manual:cli' }); w.close();
    assert.equal(H.main(['retrato', d, j1, '--hoje', HOJE]), 0);
    assert.equal(H.main(['comparar', j0, j1]), 1);
    assert.equal(H.main(['comparar', j0, j1, '--permitir', 'cartoes.', '--permitir', 'fluxo.']), 0);
    assert.equal(H.main([]), 2);
  } finally { console.log = log; console.error = err; }
  assert.ok(out.some((l) => /INESPERADO cartoes\./.test(l)));
  const txt = fs.readFileSync(j0, 'utf8'); assert.equal(/Aurora|Loja Teste/.test(txt), false);
});
