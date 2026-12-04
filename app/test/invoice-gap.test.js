'use strict';
// Fatura fechada com linhas faltando no arquivo (total oficial > soma das linhas): aviso `fatura_incompleta` em /api/imports e /api/sync; textos antigos do método sumiram da tela.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../server');
const { mkTmp, OFX, FIXED_TODAY } = require('./helpers');

const PORT = 3111, VISA = '4984000000001111';
const call = (method, url, { body, cookie } = {}) => new Promise((ok, no) => {
  const data = body !== undefined ? JSON.stringify(body) : undefined; const h = { Host: `127.0.0.1:${PORT}` };
  if (data !== undefined) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); } else if (method !== 'GET') h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  const r = http.request({ host: '127.0.0.1', port: PORT, path: url, method, headers: h }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(c).toString()); } catch { /* ignora */ } ok({ status: res.statusCode, headers: res.headers, body: j }); }); });
  r.on('error', no); if (data !== undefined) r.write(data); r.end();
});

test('aviso fatura_incompleta em /api/imports e /api/sync: dispara com diferença > R$ 1,00 e não com 0,02', async () => {
  const dir = mkTmp('gap'); const inbox = path.join(dir, 'in'); fs.mkdirSync(inbox);
  const rowsOf = (mm) => [[`2026${mm}10`, '-250.00', 'POSTO ALFA CURITIBA BR'], [`2026${mm}12`, '-90.00', 'LOJA B CURITIBA BR']]; // linhas: 340,00 por fatura
  const put = (name, bal, dt) => fs.writeFileSync(path.join(inbox, name), OFX(VISA, dt, rowsOf(dt.slice(4, 6))).replace('<BALAMT>-1.00', `<BALAMT>${bal}`), 'latin1');
  put('OUROCARD_VISA-Abr_26.ofx', '-340.02', '20260405'); // arredondamento: sem aviso
  put('OUROCARD_VISA-Mai_26.ofx', '-540.00', '20260505'); // oficial 540,00 contra 340,00 das linhas: faltam 200,00
  const app = createApp({ dbPath: path.join(dir, 'x.sqlite'), inboxDir: inbox, port: PORT, env: { TEST_USER: 'teste', TEST_PASS: 'teste123' }, testAllowed: true, today: FIXED_TODAY, syncMs: 3600e3 });
  await new Promise((ok) => app.server.listen(PORT, '127.0.0.1', ok));
  try {
    const lg = await call('POST', '/api/login', { body: { username: 'teste', password: 'teste123' } }); const cookie = (lg.headers['set-cookie'] || [''])[0].split(';')[0];
    const sync = await call('POST', '/api/sync', { body: {}, cookie }); assert.equal(sync.status, 200);
    const imp = await call('GET', '/api/imports', { cookie });
    for (const w of [sync.body.warnings, imp.body.warnings]) {
      const g = w.filter((x) => x.type === 'fatura_incompleta'); assert.equal(g.length, 1, 'só a de mai/26');
      assert.deepEqual([g[0].card, g[0].month, g[0].lines, g[0].official, g[0].diff, g[0].file], ['Ourocard Visa', '2026-05', 340, 540, 200, 'OUROCARD_VISA-Mai_26.ofx']);
      assert.match(g[0].message, /Fatura incompleta: Ourocard Visa, 05\/2026.*R\$ 540,00.*R\$ 340,00.*R\$ 200,00/);
    }
  } finally { await new Promise((ok) => app.server.close(ok)); app.close(); }
});

test('tela: o texto antigo "Somar medianas mensais..." não existe mais e o método descreve a linha central como a mediana do acumulado', () => {
  const dir = path.join(__dirname, '..', 'public', 'js'); const files = ['charts.js', 'drill-model.js', 'pages/overview.js', 'pages/forecasts.js', 'svgcharts.js'];
  for (const f of files) assert.ok(!/omar medianas mensais/.test(fs.readFileSync(path.join(dir, f), 'utf8')), f);
  assert.match(fs.readFileSync(path.join(dir, 'pages/overview.js'), 'utf8'), /cenário do meio \(a mediana do gasto acumulado\)/);
  assert.match(fs.readFileSync(path.join(dir, 'pages/forecasts.js'), 'utf8'), /cenário do meio \(a mediana do acumulado\)/);
});
