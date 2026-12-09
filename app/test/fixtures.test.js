'use strict';
// 3.6: fixtures SINTÉTICAS (app/test/fixtures) de OFX (cartão e conta, com origem ambígua/desconhecida), CSV estilo Nubank e texto de fatura Mercado Pago (válida e inválidas),
// mais a verificação de privacidade (scripts/privacy-check.js). Nada aqui vem de dados reais: nomes, contas e valores são inventados.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const L = require('../lib');
const M = require('../mercadopago');
const PC = require('../scripts/privacy-check');
const { mk, mkTmp } = require('./helpers');

const FX = path.join(__dirname, 'fixtures');
const rd = (f, enc = 'utf8') => fs.readFileSync(path.join(FX, f), enc);
const one = (db, sql, ...a) => db.prepare(sql).get(...a);
const all = (db, sql, ...a) => db.prepare(sql).all(...a).map((r) => ({ ...r }));
const addAcc = (t, n) => Number(t.db.prepare('INSERT INTO accounts(name,active) VALUES(?,1)').run(n).lastInsertRowid);

// ---------- OFX ----------
test('fixture OFX de cartão: linhas, parcela, estorno, pagamento, duplicata legítima e valor inválido descartado', () => {
  const p = L.parseOFX(rd('cartao-exemplo-2026-12.ofx', 'latin1'), 'cartao-exemplo-2026-12.ofx');
  assert.equal(p.bank, false); assert.equal(p.rows.length, 6, 'a linha com valor ilegível é descartada');
  assert.deepEqual(p.rows.map((r) => r.kind), ['despesa', 'despesa', 'despesa', 'despesa', 'estorno', 'pagamento']);
  const parcela = p.rows[1]; assert.equal(parcela.inst_n, 2); assert.equal(parcela.inst_total, 3); assert.equal(parcela.amount, 120);
  assert.notEqual(p.rows[2].uid, p.rows[3].uid, 'duas compras idênticas no mesmo dia continuam sendo duas');
  assert.equal(new Set(p.rows.map((r) => r.uid)).size, 6);
  assert.equal(p.balance.amount, -304.2);
});

test('fixture OFX de cartão: importa idempotente (reimportar não duplica)', () => {
  const t = mk({ files: { 'cartao-exemplo-2026-12.ofx': rd('cartao-exemplo-2026-12.ofx', 'latin1') } }); const r = t.sync().find((x) => x.file === 'cartao-exemplo-2026-12.ofx');
  assert.equal(r.added, 6); const n = () => one(t.db, "SELECT COUNT(*) n FROM tx WHERE file='cartao-exemplo-2026-12.ofx' AND projected=0").n; assert.equal(n(), 6);
  t.sync(); assert.equal(n(), 6);
});

test('fixture OFX de conta: origem inequívoca vincula só na 1ª importação; com 2+ contas, sem identidade ou em USD vai para revisão sem mexer em saldo', () => {
  const f = (n) => ({ [n]: rd(n, 'latin1') });
  // 1 conta, nenhuma origem vinculada: vincula e grava o saldo
  let t = mk({ files: f('conta-exemplo-vinculada.ofx') }); addAcc(t, 'Conta A'); let r = t.sync()[0];
  assert.equal(r.status, undefined); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_origins').n, 1); assert.deepEqual(all(t.db, 'SELECT date,balance FROM account_balances'), [{ date: '2026-12-03', balance: 2855.9 }]);
  assert.equal(one(t.db, 'SELECT acct_mask FROM account_origins').acct_mask.includes('00000'), false, 'o número da conta não é gravado (só máscara de 4 + hash)');
  // 2 contas: origem desconhecida/ambígua => revisão
  t = mk({ files: f('conta-exemplo-vinculada.ofx') }); addAcc(t, 'Conta A'); addAcc(t, 'Conta B'); r = t.sync()[0];
  assert.equal(r.status, 'revisao'); assert.equal(r.code, 'origem_desconhecida'); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_balances').n, 0);
  // sem ACCTID
  t = mk({ files: f('conta-exemplo-sem-identidade.ofx') }); addAcc(t, 'Conta A'); r = t.sync()[0];
  assert.equal(r.status, 'revisao'); assert.equal(r.code, 'sem_identificacao'); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_balances').n, 0);
  // moeda estrangeira
  t = mk({ files: f('conta-exemplo-moeda-estrangeira.ofx') }); addAcc(t, 'Conta A'); r = t.sync()[0];
  assert.equal(r.status, 'revisao'); assert.equal(r.code, 'moeda'); assert.equal(one(t.db, 'SELECT COUNT(*) n FROM account_balances').n, 0);
  assert.equal(one(t.db, "SELECT COUNT(*) n FROM import_reviews WHERE status='pendente'").n, 1);
});

// ---------- CSV ----------
test('fixture CSV estilo Nubank: compras, parcela, estorno/pagamento negativos, duplicata e linhas inválidas ignoradas', () => {
  const p = L.parseNubankCSV(rd('nubank-exemplo-2026-12-10.csv'), 'nubank-exemplo-2026-12-10.csv');
  assert.equal(p.rows.length, 7, 'data impossível, título vazio e valor ilegível ficam de fora'); assert.equal(p.dtasof, '2026-12-10'); assert.equal(p.source, 'Nubank');
  // pacote de faturas (T06b): o estorno negativo do CSV é 'estorno' (abate o consumo); antes esta asserção fixava o defeito de tratá-lo como 'pagamento'
  assert.deepEqual(p.rows.map((r) => r.kind), ['despesa', 'despesa', 'despesa', 'despesa', 'estorno', 'pagamento', 'despesa']);
  assert.equal(p.rows[1].inst_n, 2); assert.equal(p.rows[1].inst_total, 3); assert.equal(p.rows[2].amount, 19.9);
  assert.equal(new Set(p.rows.map((r) => r.uid)).size, 7, 'as duas assinaturas iguais têm uids distintos');
  const t = mk({ files: { 'nubank-exemplo-2026-12-10.csv': rd('nubank-exemplo-2026-12-10.csv') } }); assert.equal(t.sync()[0].added, 7);
});

// ---------- Mercado Pago (texto de pdftotext) ----------
test('fixture Mercado Pago: fatura válida fecha em centavos (anterior + consumos − pagamentos/créditos = total)', () => {
  const r = M.parseMercadoPago(rd('mercadopago-fatura-valida.txt'), 'fatura.pdf'); assert.equal(r.status, 'ok', r.reason);
  assert.deepEqual({ ...r.check }, { consumos: 250, creditos: 20, encargos: 0, total: 230, anterior: 100, pagamentos: 100 });
  assert.equal(r.parsed.rows.length, 4); assert.equal(r.parsed.rows.filter((x) => x.kind === 'pagamento').length, 1); assert.equal(r.parsed.dtasof, '2027-01-10'); assert.equal(r.suggest.limit, 2000); assert.equal(r.suggest.last4, '1234');
  const parcela = r.parsed.rows.find((x) => x.inst_total === 3); assert.equal(parcela.inst_n, 2); assert.equal(parcela.amount, 100);
  assert.equal(r.parsed.rows.find((x) => x.kind === 'estorno').amount, 20);
});

test('fixture Mercado Pago: total divergente é recusado ("a conta não fecha"); layout estranho é ignorado; texto ilegível é recusado', () => {
  const bad = M.parseMercadoPago(rd('mercadopago-fatura-total-divergente.txt'), 'fatura.pdf'); assert.equal(bad.status, 'recusado'); assert.match(bad.reason, /A conta não fecha/); assert.equal(bad.parsed, undefined);
  const other = M.parseMercadoPago(rd('mercadopago-nao-e-fatura.txt'), 'x.pdf'); assert.equal(other.status, 'ignorado');
  const junk = M.parseMercadoPago(rd('mercadopago-texto-ilegivel.txt'), 'x.pdf'); assert.equal(junk.status, 'recusado'); assert.match(junk.reason, /ilegível/);
  assert.equal(M.parseMercadoPago('', 'x.pdf').status, 'ignorado'); assert.equal(M.parseMercadoPago(null, 'x.pdf').status, 'ignorado');
});

// PDF de verdade (pdftotext): gera um PDF mínimo a partir do texto sintético. Sem pdftotext na máquina o teste é pulado com o motivo (CI instala poppler-utils).
function pdfFromLines(lines) {
  const esc = (s) => s.replace(/[\\()]/g, '\\$&');
  const content = lines.map((l, i) => `BT /F1 9 Tf 20 ${820 - i * 14} Td (${esc(l)}) Tj ET`).join('\n');
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const hasReader = (() => { const r = spawnSync(M.pdftotextBin(), ['-v'], { encoding: 'utf8', timeout: 6000, windowsHide: true }); return !r.error; })();
test('fixture Mercado Pago em PDF real (pdftotext): lê, valida e não deixa temporários', { skip: hasReader ? false : 'pdftotext (poppler-utils) não encontrado: instale-o ou defina PDFTOTEXT' }, () => {
  const dir = mkTmp('mppdf'); const f = path.join(dir, 'fatura-exemplo.pdf'); fs.writeFileSync(f, pdfFromLines(rd('mercadopago-fatura-valida.txt').split('\n')));
  const t = M.readPdfTextSync(f); assert.equal(t.error, undefined, t.message); const r = M.parseMercadoPago(t.text, 'fatura-exemplo.pdf');
  assert.equal(r.status, 'ok', r.reason); assert.equal(r.check.total, 230); assert.equal(r.parsed.rows.length, 4);
  fs.writeFileSync(f, pdfFromLines(rd('mercadopago-fatura-total-divergente.txt').split('\n')));
  const bad = M.parseMercadoPago(M.readPdfTextSync(f).text, 'fatura-exemplo.pdf'); assert.equal(bad.status, 'recusado'); assert.match(bad.reason, /não fecha/);
  assert.deepEqual(fs.readdirSync(dir), ['fatura-exemplo.pdf']);
});

// ---------- verificação de privacidade ----------
const tok = (...p) => p.join(''); // monta padrões sensíveis em tempo de execução: este arquivo não pode conter um "segredo" literal
test('privacy-check: regras por caminho (banco, dados financeiros fora de fixtures, .env, semente, testes locais, backups)', () => {
  const files = ['app/contas.sqlite', 'app/contas.sqlite-wal', 'extrato.ofx', 'app/test/fixtures/ok.ofx', 'app/test/fixtures/ok.csv', 'docs/fatura.pdf', 'app/x/dados.csv', '.env', 'app/.env.local', '.env.example',
    'app/seed.local.js', 'app/seed.local.example.js', 'app/test/local/a.test.js', 'Dados Base/a.txt', 'backups/auto/x.sqlite', 'copia.ccbk', 'app/servidor.log', 'app/server.js', 'docs/PLANO.md'];
  const got = PC.scan(files, () => null).map((x) => `${x.rule} ${x.file}`);
  for (const bad of ['banco-sqlite app/contas.sqlite', 'banco-sqlite app/contas.sqlite-wal', 'dado-financeiro-fora-de-fixtures extrato.ofx', 'dado-financeiro-fora-de-fixtures docs/fatura.pdf', 'dado-financeiro-fora-de-fixtures app/x/dados.csv',
    'env .env', 'env app/.env.local', 'semente-pessoal app/seed.local.js', 'testes-locais app/test/local/a.test.js', 'pasta-de-dados Dados Base/a.txt', 'pasta-de-dados backups/auto/x.sqlite', 'backup-criptografado copia.ccbk', 'log app/servidor.log']) assert.ok(got.includes(bad), bad);
  for (const ok of ['app/test/fixtures/ok.ofx', 'app/test/fixtures/ok.csv', '.env.example', 'app/seed.local.example.js', 'app/server.js', 'docs/PLANO.md']) assert.equal(got.some((g) => g.endsWith(` ${ok}`)), false, `${ok} é permitido`);
});

test('privacy-check: regras por conteúdo (chaves, tokens, JWT, credencial inicial, CPF válido) sem imprimir o conteúdo; placeholders passam', () => {
  const cases = {
    'segredo:chave-privada': tok('-----BEGIN ', 'RSA PRIVATE KEY-----\nabc\n'), 'segredo:token-github': `t=${tok('gh', 'p_', 'a'.repeat(36))}`, 'segredo:token-aws': tok('AK', 'IA', 'ABCDEFGHIJKLMNOP'),
    'segredo:token-api': tok('s', 'k-', 'a1'.repeat(15)), 'segredo:jwt': tok('ey', 'J', 'a'.repeat(12), '.ey', 'J', 'b'.repeat(12), '.', 'c'.repeat(12)),
    'segredo:credencial-inicial': tok('pass_user_', 'admin=', 'MinhaSenhaReal1'), 'segredo:atribuicao': tok('pass', 'word: "', 'Abcdefghij1234567890Z', '"'), 'pessoal:cpf-valido': tok('CPF 529.982.', '247-25'),
  };
  for (const [rule, text] of Object.entries(cases)) { const r = PC.scan(['app/x.txt'], () => Buffer.from(text)); assert.ok(r.some((x) => x.rule === rule), rule); assert.equal(JSON.stringify(r).includes('MinhaSenhaReal1'), false, 'o conteúdo não aparece no resultado'); }
  const clean = ['# user_admin=', tok('pass_user_', 'admin='), tok('pass_user_', 'admin=seu_usuario'), 'senha: "teste123"', 'CPF 111.111.111-11', 'CPF 123.456.789-00', 'binário\0 ghp', tok('pass', 'word="curta"')];
  for (const text of clean) assert.deepEqual(PC.scan(['app/x.txt'], () => Buffer.from(text)), [], text.slice(0, 20));
  assert.equal(PC.cpfOk('52998224725'), true); assert.equal(PC.cpfOk('12345678900'), false);
  assert.deepEqual(PC.scan(['app/scripts/privacy-check.js'], () => Buffer.from(tok('gh', 'p_', 'a'.repeat(36)))), [], 'o próprio script não é varrido por conteúdo');
});

const gitOk = !spawnSync('git', ['--version']).error;
test('privacy-check (CLI): repositório limpo passa; arquivo sensível falha imprimindo só regra e caminho, nunca o conteúdo', { skip: gitOk ? false : 'git não encontrado' }, () => {
  const dir = mkTmp('privcli'); const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  assert.equal(git('init', '-q').status, 0);
  fs.mkdirSync(path.join(dir, 'app', 'test', 'fixtures'), { recursive: true }); fs.writeFileSync(path.join(dir, 'app', 'a.js'), 'console.log(1)\n'); fs.writeFileSync(path.join(dir, 'app', 'test', 'fixtures', 'f.ofx'), '<OFX></OFX>');
  fs.writeFileSync(path.join(dir, '.gitignore'), '*.sqlite\n');
  const cli = path.join(__dirname, '..', 'scripts', 'privacy-check.js'); const run = () => spawnSync(process.execPath, [cli, '--root', dir], { encoding: 'utf8' });
  let r = run(); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /ok \(\d+ arquivos/);
  fs.writeFileSync(path.join(dir, 'app', 'contas.sqlite'), 'x'); r = run(); assert.equal(r.status, 0, 'arquivo ignorado pelo .gitignore não conta');
  const secret = tok('gh', 'p_', 'Z'.repeat(36)); fs.writeFileSync(path.join(dir, 'app', 'b.js'), `const t = '${secret}';\n`); fs.writeFileSync(path.join(dir, 'extrato.csv'), 'a,b\n1,2\n');
  r = run(); assert.equal(r.status, 1); assert.match(r.stdout, /segredo:token-github app\/b\.js/); assert.match(r.stdout, /dado-financeiro-fora-de-fixtures extrato\.csv/);
  assert.equal(r.stdout.includes(secret), false); assert.equal(r.stderr.includes(secret), false);
});
