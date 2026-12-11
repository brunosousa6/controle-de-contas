// QA de navegador (gate G3): sobe a instância SINTÉTICA, entra pelo formulário real e percorre as 15 rotas em 4 viewports x 2 temas.
// Usa o Chrome INSTALADO (channel 'chrome'); nunca baixa navegador; nunca toca a porta 3000 nem o banco real.
// Saída (fora do repositório): %TEMP%/controle-contas-e2e/ -> PNGs, report.json, report.md. Uso: npm run e2e  (cd app)
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { startSintetico } = require('../../scripts/dev-sintetico.js');
const audit = require('./audit.js');

const OUT = path.join(os.tmpdir(), 'controle-contas-e2e');
const VIEWPORTS = [{ name: '1440x900', width: 1440, height: 900 }, { name: '1920x1080', width: 1920, height: 1080 }, { name: '390x844', width: 390, height: 844 }, { name: '360x780', width: 360, height: 780 }];
const THEMES = ['light', 'dark'];
const ROUTES = [ // ordem do menu; label = título (#title) esperado; g = seção
  { id: 'visao', label: 'Visão geral', g: 'Início' }, { id: 'saldo', label: 'Saldo em conta', g: 'Início' }, { id: 'alertas', label: 'Alertas', g: 'Início' },
  { id: 'lancamentos', label: 'Lançamentos', g: 'Movimentações' }, { id: 'cartoes', label: 'Cartões', g: 'Movimentações' }, { id: 'parcelas', label: 'Parcelas', g: 'Movimentações' },
  { id: 'emprestimos', label: 'Empréstimos', g: 'Movimentações' }, { id: 'movimentos', label: 'Movimentos bancários', g: 'Movimentações' }, { id: 'conciliacao', label: 'Conciliação', g: 'Movimentações' }, { id: 'importar', label: 'Importar', g: 'Movimentações' },
  { id: 'assinaturas', label: 'Assinaturas', g: 'Planejamento' }, { id: 'previsoes', label: 'Previsões', g: 'Planejamento' }, { id: 'receitas', label: 'Receitas', g: 'Planejamento' },
  { id: 'categorias', label: 'Categorias', g: 'Configurações' }, { id: 'conta', label: 'Minha conta', g: 'Configurações' },
];
const GROUPS = ['Início', 'Movimentações', 'Planejamento', 'Configurações'];
const isMobile = (vp) => vp.width <= 480;
const noise = (s) => /chrome-extension:\/\//.test(s || '');

const results = { startedAt: new Date().toISOString(), pages: [], nav: [], fatal: [] };
const fails = []; // { kind, where, msg }

async function settle(page, label) {
  await page.waitForFunction((l) => {
    const t = document.getElementById('title'); const v = document.getElementById('view');
    return t && (!l || t.textContent.trim() === l) && v && !v.querySelector('.skel') && !v.classList.contains('busy') && v.children.length > 0;
  }, label, { timeout: 15000 });
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(400);
}

async function openContext(browser, inst, vp, theme) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: theme, reducedMotion: 'reduce', locale: 'pt-BR' });
  await ctx.addInitScript((t) => { try { localStorage.setItem('tema', t); } catch { /* sem storage */ } }, theme);
  const page = await ctx.newPage();
  const log = { console: [], failed: [], armed: false };
  page.on('console', (m) => { if (log.armed && m.type() === 'error' && !noise(m.text()) && !noise(m.location().url)) log.console.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => { if (log.armed) log.console.push('pageerror: ' + String(e.message).slice(0, 200)); });
  page.on('requestfailed', (r) => { if (log.armed && !noise(r.url())) log.failed.push(`${r.method()} ${new URL(r.url()).pathname} ${r.failure() && r.failure().errorText}`); });
  page.on('response', (r) => { if (log.armed && r.status() >= 400 && !noise(r.url())) log.failed.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  await page.goto(inst.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#loginForm', { state: 'visible', timeout: 10000 });
  await page.fill('#loginForm [name=username]', inst.user);
  await page.fill('#loginForm [name=password]', inst.pass);
  await Promise.all([page.waitForSelector('#app:not(.hidden)', { timeout: 15000 }), page.click('#loginForm button[type=submit]')]);
  await settle(page, null);
  const th = await page.evaluate(() => document.documentElement.dataset.theme);
  if (th !== theme) throw new Error(`tema não aplicado: esperado ${theme}, veio ${th}`);
  return { ctx, page, log };
}

async function capturePages(page, log, vp, theme) {
  for (const r of ROUTES) {
    const where = { route: r.id, viewport: vp.name, theme };
    const rec = { ...where, ok: true, checks: {} };
    log.console.length = 0; log.failed.length = 0; log.armed = true;
    try {
      await page.evaluate((id) => { location.hash = '#/' + id; }, r.id);
      await settle(page, r.label);
      const a = await page.evaluate(audit, { mobile: isMobile(vp) });
      rec.checks = a;
      const shot = path.join(OUT, `${vp.name}-${theme}-${r.id}.png`);
      await page.screenshot({ path: shot, fullPage: true }); rec.screenshot = shot;
      rec.console = [...new Set(log.console)]; rec.failedRequests = [...new Set(log.failed)];
      if (a.overflow.bad) fails.push({ kind: 'overflow', ...where, msg: `scrollWidth ${a.overflow.scrollWidth} > ${a.overflow.innerWidth}; ${(a.overflow.culprits || []).join('; ')}` });
      for (const c of rec.console) fails.push({ kind: 'console', ...where, msg: c });
      for (const c of rec.failedRequests) fails.push({ kind: 'request', ...where, msg: c });
      if (!a.heading.text) fails.push({ kind: 'heading', ...where, msg: 'sem título de página (#title vazio)' });
    } catch (e) { rec.ok = false; rec.error = String(e.message).split('\n')[0]; fails.push({ kind: 'page', ...where, msg: rec.error }); }
    log.armed = false;
    results.pages.push(rec);
  }
}

// ---------- navegação real ----------
async function openMenuIfMobile(page, vp) {
  if (!isMobile(vp)) return;
  if ((await page.getAttribute('#menuBtn', 'aria-expanded')) !== 'true') { await page.click('#menuBtn'); await page.waitForFunction(() => document.getElementById('menuBtn').getAttribute('aria-expanded') === 'true'); await page.waitForTimeout(350); }
}

async function navTests(page, log, vp, theme) {
  const tag = `${vp.name}-${theme}`;
  const t = async (name, fn) => {
    const rec = { test: name, viewport: vp.name, theme, ok: true };
    log.console.length = 0; log.failed.length = 0; log.armed = true;
    try { const note = await fn(); if (note) rec.note = note; } catch (e) { rec.ok = false; rec.error = String(e.message).split('\n').slice(0, 3).join(' | '); fails.push({ kind: 'nav', route: name, viewport: vp.name, theme, msg: rec.error }); }
    log.armed = false;
    for (const c of [...new Set(log.console)]) fails.push({ kind: 'console', route: name, viewport: vp.name, theme, msg: c });
    for (const c of [...new Set(log.failed)]) fails.push({ kind: 'request', route: name, viewport: vp.name, theme, msg: c });
    results.nav.push(rec);
  };
  const assert = (c, m) => { if (!c) throw new Error(m); };

  await page.evaluate(() => { location.hash = '#/visao'; }); await settle(page, 'Visão geral');

  await t('menu-4-secoes', async () => {
    await openMenuIfMobile(page, vp);
    const groups = await page.$$eval('#nav section.nav-group', (ss) => ss.map((s) => ({ h: s.querySelector('.nav-h').textContent.trim(), links: [...s.querySelectorAll('a')].map((a) => a.getAttribute('href')) })));
    assert(groups.length === 4, `esperava 4 seções, veio ${groups.length}`);
    assert(JSON.stringify(groups.map((g) => g.h)) === JSON.stringify(GROUPS), 'títulos das seções: ' + groups.map((g) => g.h).join(','));
    for (const g of groups) assert(JSON.stringify(g.links) === JSON.stringify(ROUTES.filter((r) => r.g === g.h).map((r) => '#/' + r.id)), `links da seção ${g.h}: ${g.links.join(',')}`);
  });

  await t('clicar-15-links-do-menu', async () => {
    const bad = [];
    for (const r of ROUTES) {
      await openMenuIfMobile(page, vp);
      const sec = page.locator('#nav section.nav-group', { hasText: r.g }).first();
      await sec.locator(`a[href="#/${r.id}"]`).click();
      try { await settle(page, r.label); } catch { bad.push(`${r.id}: título não virou "${r.label}"`); continue; }
      const h = await page.evaluate(() => location.hash);
      if (h !== '#/' + r.id) bad.push(`${r.id}: hash=${h}`);
      const cur = await page.getAttribute(`#nav a[href="#/${r.id}"]`, 'aria-current');
      if (cur !== 'page') bad.push(`${r.id}: sem aria-current=page`);
      if (isMobile(vp)) { await page.waitForTimeout(150); const ex = await page.getAttribute('#menuBtn', 'aria-expanded'); if (ex !== 'false') bad.push(`${r.id}: menu não fechou após o clique`); }
    }
    assert(!bad.length, bad.join('; '));
  });

  await t('voltar-avancar', async () => {
    const seq = ['saldo', 'alertas', 'parcelas'];
    for (const id of seq) { await openMenuIfMobile(page, vp); await page.locator(`#nav a[href="#/${id}"]`).click(); await settle(page, ROUTES.find((r) => r.id === id).label); }
    const lab = (id) => ROUTES.find((r) => r.id === id).label;
    await page.goBack(); await settle(page, lab('alertas')); assert((await page.evaluate(() => location.hash)) === '#/alertas', 'voltar 1');
    await page.goBack(); await settle(page, lab('saldo')); assert((await page.evaluate(() => location.hash)) === '#/saldo', 'voltar 2');
    await page.goForward(); await settle(page, lab('alertas')); assert((await page.evaluate(() => location.hash)) === '#/alertas', 'avançar');
  });

  await t('teclado-tab-foco-visivel', async () => {
    await page.evaluate(() => { location.hash = '#/visao'; }); await settle(page, 'Visão geral');
    await page.evaluate(() => { document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0); });
    if (isMobile(vp)) { await page.click('#menuBtn'); await page.waitForTimeout(350); assert((await page.getAttribute('#menuBtn', 'aria-expanded')) === 'true', 'botão de menu não abriu o menu'); }
    await page.focus('a.skip'); // ponto de partida do Tab: primeira parada da página (o foco do #title após a troca de rota empurraria o Tab para depois do menu)
    const seen = new Map();
    for (let i = 0; i < 60 && seen.size < ROUTES.length; i++) {
      await page.keyboard.press('Tab');
      const r = await page.evaluate(() => {
        const e = document.activeElement; if (!e || !e.closest || !e.closest('#nav')) return null;
        const cs = getComputedStyle(e);
        return { href: e.getAttribute('href'), outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0, shadow: cs.boxShadow !== 'none', focusVisible: e.matches(':focus-visible') };
      });
      if (r && r.href) seen.set(r.href, r);
    }
    const missing = ROUTES.filter((r) => !seen.has('#/' + r.id)).map((r) => r.id);
    assert(!missing.length, 'Tab não alcançou: ' + missing.join(','));
    const noFocus = [...seen.values()].filter((r) => !(r.outline || r.shadow)).map((r) => r.href);
    assert(!noFocus.length, 'sem foco visível (outline/box-shadow none) em: ' + noFocus.join(','));
    if (isMobile(vp)) { await page.keyboard.press('Escape'); await page.waitForTimeout(250); }
  });

  await t('deep-link-cartao', async () => {
    const cards = await (await page.request.get(page.url().split('#')[0] + 'api/cards')).json();
    assert(Array.isArray(cards) && cards.length, '/api/cards vazio');
    const c = cards[0];
    const p2 = await page.context().newPage(); // carga nova (deep link de verdade), mesma sessão
    try {
      await p2.goto(page.url().split('#')[0] + '#/cartoes/' + c.id, { waitUntil: 'domcontentloaded' });
      await p2.waitForSelector('#app:not(.hidden)', { timeout: 15000 });
      await settle(p2, c.name);
      assert((await p2.evaluate(() => location.hash)) === '#/cartoes/' + c.id, 'hash mudou');
      const n = await p2.evaluate(() => document.getElementById('view').innerText.length);
      assert(n > 40, 'detalhe do cartão vazio');
      const a = await p2.evaluate(audit, { mobile: isMobile(vp) });
      assert(!a.overflow.bad, 'overflow horizontal no detalhe do cartão: ' + (a.overflow.culprits || []).join('; '));
      await p2.screenshot({ path: path.join(OUT, `${tag}-deeplink-cartao.png`), fullPage: true });
    } finally { await p2.close(); }
  });

  const modalCase = (name, route, label, btn, minText) => t(name, async () => {
    await page.evaluate((id) => { location.hash = '#/' + id; }, route); await settle(page, label);
    await page.click(btn);
    await page.waitForSelector('dialog[open]', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const d = document.querySelector('dialog[open]'); const r = d.getBoundingClientRect();
      return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, sw: d.scrollWidth, cw: d.clientWidth, docSw: document.documentElement.scrollWidth, text: d.innerText.length, title: (d.querySelector('h3') || {}).textContent };
    });
    assert(m.text > minText, 'modal vazio');
    assert(m.l >= -1 && m.r <= m.vw + 1 && m.t >= -1, `modal fora da viewport (l=${Math.round(m.l)} r=${Math.round(m.r)} t=${Math.round(m.t)} vw=${m.vw})`);
    assert(m.w > 100 && m.h > 100, 'modal sem tamanho');
    assert(m.sw <= m.cw + 1, `overflow horizontal dentro do modal (${m.sw}>${m.cw})`);
    assert(m.docSw <= m.vw + 1, 'overflow horizontal no documento com modal aberto');
    await page.screenshot({ path: path.join(OUT, `${tag}-modal-${route}.png`) });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 3000 }).catch(() => { throw new Error('Escape não fechou o modal'); });
    return `h3="${m.title}" altura ${Math.round(m.h)}/${m.vh}${m.h > m.vh + 1 ? ' (maior que a viewport: rola dentro?)' : ''}`;
  });
  await modalCase('modal-novo-cartao', 'cartoes', 'Cartões', '#newCard', 20);
  await modalCase('modal-lancamento-avulso', 'lancamentos', 'Lançamentos', '#newTx', 20);
}

function md(rep, fails) {
  const L = [];
  const np = rep.pages.length;
  L.push('# Relatório E2E (G3)', '', `Gerado em ${rep.startedAt}. Páginas capturadas: ${rep.pages.filter((p) => p.screenshot).length}/${np} (${VIEWPORTS.length} viewports x ${THEMES.length} temas x ${ROUTES.length} rotas). Testes de navegação: ${rep.nav.filter((n) => n.ok).length}/${rep.nav.length} ok.`, `Pasta de capturas: ${OUT}`, '');
  L.push(`## Falhas (${fails.length})`, '');
  if (!fails.length) L.push('Nenhuma.', '');
  else for (const f of fails) L.push(`- [${f.kind}] ${f.route} | ${f.viewport} | ${f.theme} | ${f.msg}`);
  const warn = (title, key, fmt) => {
    const rows = [];
    for (const p of rep.pages) { const c = p.checks && p.checks[key]; if (c && c.total) rows.push({ p, c }); }
    L.push('', `## ${title} (${rows.length} páginas afetadas)`, '');
    if (!rows.length) L.push('Nenhum.');
    // agrupa por (rota, viewport) e junta os temas
    const grp = new Map();
    for (const { p, c } of rows) for (const it of c.items) { const k = `${p.route} | ${p.viewport} | ${fmt(it)}`; if (!grp.has(k)) grp.set(k, new Set()); grp.get(k).add(p.theme); }
    for (const [k, th] of grp) L.push(`- ${k} | ${[...th].join('+')}`);
    const trunc = rows.filter((r) => r.c.total > r.c.items.length).map((r) => `${r.p.route}/${r.p.viewport}/${r.p.theme}:${r.c.total}`);
    if (trunc.length) L.push(`- (listas truncadas em 10; totais reais: ${trunc.slice(0, 20).join(', ')})`);
  };
  warn('Aviso: texto cortado (overflow hidden/ellipsis)', 'clipping', (i) => `${i.selector} (texto ${i.textLength} chars, ${i.scrollWidth}>${i.clientWidth})`);
  warn('Aviso: sobreposição de controles', 'overlap', (i) => `${i.a} x ${i.b} (${i.area}px2)`);
  warn('Aviso: alvos menores que 24x24 (mobile)', 'smallTargets', (i) => `${i.selector} ${i.w}x${i.h}`);
  const noH1 = rep.pages.filter((p) => p.checks && p.checks.heading && p.checks.heading.visibleH1 === 0).length;
  L.push('', '## Aviso: estrutura de títulos', '', `- ${noH1}/${np} páginas sem <h1> visível (título da página = #title; o menu usa <h2>).`);
  L.push('', '## Navegação', '');
  for (const n of rep.nav) L.push(`- ${n.ok ? 'ok  ' : 'FALHA'} ${n.viewport} ${n.theme} ${n.test}${n.error ? ' -> ' + n.error : ''}${n.note ? ' (' + n.note + ')' : ''}`);
  return L.join('\n') + '\n';
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
  let inst; let browser; let code = 0;
  try {
    inst = await startSintetico({});
    if (new URL(inst.url).port === '3000') throw new Error('Recusado: porta 3000 é do app real.');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    for (const vp of VIEWPORTS) for (const theme of THEMES) {
      const { ctx, page, log } = await openContext(browser, inst, vp, theme);
      try { await capturePages(page, log, vp, theme); await navTests(page, log, vp, theme); }
      catch (e) { fails.push({ kind: 'fatal', route: '-', viewport: vp.name, theme, msg: String(e.message).split('\n')[0] }); }
      await ctx.close();
      console.log(`feito ${vp.name} ${theme}`);
    }
  } catch (e) { results.fatal.push(String(e.stack || e)); fails.push({ kind: 'fatal', route: '-', viewport: '-', theme: '-', msg: String(e.message).split('\n')[0] }); }
  finally { if (browser) await browser.close().catch(() => {}); if (inst) await inst.close().catch(() => {}); }
  results.failures = fails; results.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(OUT, 'report.md'), md(results, fails));
  const bad = fails.length > 0;
  console.log(`\nE2E: ${results.pages.filter((p) => p.screenshot).length}/${results.pages.length} páginas, ${results.nav.filter((n) => n.ok).length}/${results.nav.length} testes de navegação, ${fails.length} falhas.\nRelatório: ${path.join(OUT, 'report.md')}`);
  code = bad ? 1 : 0;
  process.exit(code);
}
main();
