'use strict';
// Task 9 A1: cenário "Se mantiver o padrão" (ESTIMATIVA). Por cartão, sobre os últimos 12 meses com fatura FECHADA (mesma janela e mesmos critérios das sugestões, Task 8 E):
//  - compras à vista novas = mediana mensal (zeros contam) das compras à vista líquidas de estornos, sem assinaturas ativas, parcelas, anuidade, empréstimo, juros/IOF, saque/Pix com juros (modalidade 'PIX / saque no crédito') e compras atípicas. Pix no crédito (MP*NOME, "Pix no Crédito - Fulano"), à vista ou parcelado, ENTRA como compra comum;
//    fatura fechada com linhas faltando (total oficial do arquivo > soma das linhas em mais de R$ 1,00, ver invoicegap.js): a diferença entra como à vista "não detalhado" daquele mês;
//  - novos parcelados = mediana mensal do valor CONTRATADO (uma vez por contrato: parcela 1 x total de parcelas; contratos estornados, de anuidade, empréstimo, saque no crédito e assinatura ficam fora; Pix no crédito parcelado conta),
//    diluída na mediana (arredondada) do nº de parcelas. Cada mês de fatura não fechada abre uma "safra" que paga valor/N por N meses: a soma é a rampa. O que já foi lançado como contrato novo
//    na fatura aberta abate a safra desse mês (max(0, safra − já contratado)); parcelas dos contratos já lançados continuam só no "Só conhecido" (nunca contadas aqui).
//  - mês com fatura fechada = 0; mês passado = 0; fatura aberta: à vista = max(0, padrão − já lançado à vista).
//  - FAIXA PROVÁVEL (metade dos cenários) do saldo ACUMULADO: reamostragem determinística (semente fixa, 2000 cenários) dos totais mensais HISTÓRICOS. Em cada cenário, cada mês futuro sorteia (com reposição)
//    UM mês do histórico e todos os cartões usam o valor desse mesmo mês (bloco por mês: preserva a correlação entre cartões); a safra de parcelas usa o contratado sorteado em cada mês de abertura.
//    A faixa é o percentil 25–75 do gasto acumulado do cenário até cada mês e a LINHA CENTRAL é a MEDIANA (p50) desse mesmo gasto acumulado: p25 <= central <= p75 sempre. O gasto de cada mês exibido é a diferença entre
//    medianas acumuladas consecutivas (a soma dos meses bate com o acumulado central); é repartido entre cartões e à vista/parcelas na proporção da média dos cenários, fechando em centavos. Veja `band`.
// Nunca entra em "Só conhecido", "Com previsão", teto nem alertas; não soma com as previsões do usuário. Menos de 6 faturas fechadas = sem estimativa, com o motivo.
const L = require('./lib');
const Fc = require('./forecasts');
const Clock = require('./clock');
const InvGap = require('./invoicegap');

const MIN_CLOSED = 6;
const M = require('./money'); // centavos inteiros (política única de arredondamento)
const cents = M.toCents;
const reais = M.fromCents;
const mIdx = (m) => +m.slice(0, 4) * 12 + (+m.slice(5, 7) - 1);
const qc = (xs, q) => Math.round(Fc.quantile(xs, q)); // quantil em centavos inteiros
const SEED = 20261203, SCENARIOS = 2000; // semente e nº de cenários fixos: o mesmo histórico dá sempre a mesma faixa
function mulberry32(a) { return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const PIX_NOTE = 'Pix no crédito parcelado entra no padrão como qualquer compra parcelada (é gasto real financiado). Ficam de fora: saque/Pix com juros e IOF cobrados à parte ("PIX - NOME" e "JUROS SAQUE PIX" do Ourocard), limite convertido, anuidade, estornos e assinaturas.';

// Contratos parcelados reais (uma linha por contrato), com a parcela 1 e o motivo de exclusão, se houver.
function contractsOf(db, E, nowM) {
  const rows = db.prepare("SELECT uid,card_id,month,date,descr,base,amount,category,modality,inst_n,inst_total,inst_key FROM tx WHERE ignored=0 AND projected=0 AND manual=0 AND kind='despesa' AND inst_total>1 AND card_id IS NOT NULL AND " + L.OK_MONTH_SQL + ' ORDER BY month, id').all();
  const by = new Map(); for (const r of rows) { const k = r.inst_key || `${r.card_id}|${r.base}|${r.inst_total}`; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  const out = [];
  for (const [key, rs] of by) {
    const first = rs.filter((r) => r.inst_n === 1).sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))[0]; if (!first) continue; // já em andamento antes do histórico: não é contrato novo
    let reason = null;
    if (Fc.notPatternRow(first)) reason = /LIMITE CONVERTIDO/.test(L.norm(first.descr)) ? 'empréstimo (limite convertido)' : /ANUIDADE/.test(L.norm(first.descr)) ? 'anuidade' : 'juros/IOF/encargo';
    else if (Fc.isSaque(first)) reason = 'saque/Pix com juros no crédito (empréstimo no cartão)';
    else if (Fc.matchesRec(E.recs, first)) reason = `assinatura ${Fc.recOf(E.recs, first).status}`;
    else if (rs.some((r) => (E.reduction.get(r.uid) || 0) > 0)) reason = 'estornado';
    out.push({ key, card_id: first.card_id, name: String(first.base || first.descr), descr: first.descr, month: first.month, date: first.date, parcela: first.amount, n: first.inst_total, contractedC: cents(first.amount) * first.inst_total, reason });
  }
  return out;
}

// Reamostragem do gasto ACUMULADO (ver o cabeçalho). Devolve, por mês do horizonte: percentis 25/50/75 do gasto acumulado dos cenários (em reais; `mid` = `median` = linha central) e, em `weights`,
// a média dos cenários por cartão e mês (à vista e parcelas) usada só para repartir o gasto do mês entre cartões. Mês sorteado que um cartão não tem na própria janela: usa a posição equivalente do próprio histórico (determinístico).
function bandOf(sims, ms) {
  const base = { method: 'Reamostragem determinística (semente fixa) dos totais mensais históricos, em blocos por mês: cada mês futuro sorteia um mês do histórico e todos os cartões usam esse mesmo mês. A linha central é a mediana do gasto acumulado dos cenários e a faixa são os percentis 25 a 75 desse mesmo gasto acumulado (a linha central fica sempre dentro da faixa).', scenarios: SCENARIOS, seed: SEED, label: 'faixa provável (metade dos cenários)', blockMonths: 0, byMonth: {}, weights: new Map() };
  if (!sims.length || !ms.length) return base;
  const hist = [...new Set(sims.flatMap((x) => x.months))].sort(); base.blockMonths = hist.length; const H = hist.length;
  const t0 = mIdx(ms[0]), T = mIdx(ms[ms.length - 1]) - t0 + 1; const tOf = (m) => mIdx(m) - t0;
  // tabelas por cartão (centavos): à vista do mês t se o histórico sorteado for h; parcela da safra aberta em s se o contratado sorteado for h
  const tabs = sims.map((x) => {
    const at = (arr, h) => { const i = x.months.indexOf(hist[h]); return i >= 0 ? arr[i] : arr[Math.min(arr.length - 1, Math.floor((h / H) * arr.length))]; };
    const av = new Array(T).fill(null), coh = new Array(T).fill(null), isOpen = new Array(T).fill(false);
    for (const m of x.open) { const t = tOf(m); isOpen[t] = true; av[t] = hist.map((_, h) => Math.max(0, at(x.avV, h) - x.la(m))); if (x.N) coh[t] = hist.map((_, h) => Math.round(Math.max(0, at(x.cV, h) - x.ln(m)) / x.N)); }
    return { av, coh, isOpen, N: x.N, wAv: new Float64Array(T), wPa: new Float64Array(T) };
  });
  const rng = mulberry32(SEED); const cum = ms.map(() => new Float64Array(SCENARIOS)); const draw = new Array(T);
  for (let k = 0; k < SCENARIOS; k++) {
    for (let t = 0; t < T; t++) draw[t] = Math.floor(rng() * H);
    let acc = 0;
    for (let t = 0, mi = 0; t < T; t++) {
      for (const x of tabs) {
        if (!x.isOpen[t]) continue;
        const a = x.av[t][draw[t]]; acc += a; x.wAv[t] += a;
        if (x.N) for (let s = Math.max(0, t - x.N + 1); s <= t; s++) if (x.isOpen[s]) { const p = x.coh[s][draw[s]]; acc += p; x.wPa[t] += p; }
      }
      if (ms[mi] && tOf(ms[mi]) === t) { cum[mi][k] = acc; mi++; }
    }
  }
  ms.forEach((m, i) => { const p50 = reais(qc(cum[i], 0.5)); base.byMonth[m] = { mid: p50, p25: reais(qc(cum[i], 0.25)), median: p50, p75: reais(qc(cum[i], 0.75)) }; });
  sims.forEach((x, i) => { for (const m of ms) { const t = tOf(m); base.weights.set(`${x.card_id}|${m}`, { av: tabs[i].wAv[t], pa: tabs[i].wPa[t] }); } });
  return base;
}

// Reparte `total` (centavos) entre as células pelo peso (maior resto; empate pela ordem): soma exata, determinístico.
function allocate(total, weights) {
  const W = weights.reduce((a, b) => a + b, 0); const out = weights.map(() => 0);
  if (total <= 0 || !weights.length) return out;
  if (!(W > 0)) { out[0] = total; return out; }
  const raw = weights.map((w) => (total * w) / W); let left = total; raw.forEach((r, i) => { out[i] = Math.floor(r); left -= out[i]; });
  const order = raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let j = 0; left > 0; j++, left--) out[order[j % order.length][1]]++;
  return out;
}

function compute(db, today = Clock.todayISO()) {
  const nowM = today.slice(0, 7); const horizon = L.addMonthsYM(nowM, 12);
  const E = Fc.eligibility(db, today, { excludeSaque: true });
  const closed = Fc.closedSet(db);
  const cards = db.prepare('SELECT id,name,active FROM cards ORDER BY id').all();
  // à vista já lançado (todos os meses), com os mesmos critérios de exclusão (inclui compras atípicas: elas JÁ foram lançadas)
  const wide = Fc.realBuys(db, { from: '0000-01', to: '9999-12' });
  const launchedA = new Map(); for (const r of wide.buys) if (!Fc.notPatternRow(r) && !Fc.isSaque(r) && r.eff > 0) { const k = `${r.card_id}|${r.month}`; launchedA.set(k, (launchedA.get(k) || 0) + cents(r.eff)); }
  const contracts = contractsOf(db, E, nowM);
  const gaps = InvGap.gapCents(db); // fatura fechada com linhas faltando: diferença (total oficial − soma das linhas) entra como à vista "não detalhado"
  const out = { available: false, reason: '', method: 'Estimativa pelo seu padrão dos últimos 12 meses com fatura fechada de cada cartão. Não é lançamento nem compromisso.', minClosed: MIN_CLOSED, horizon, generatedAt: today, window: E.wFrom && E.wTo ? { from: E.wFrom, to: E.wTo } : null, cards: [], months: {}, notes: [PIX_NOTE] };
  const monthRows = new Map(); // mês -> { cards: [...] }
  const sims = []; // por cartão estimado: o necessário para a reamostragem da faixa
  for (const c of cards) {
    const months = E.monthsOf.get(c.id) ? [...E.monthsOf.get(c.id)].sort() : [];
    const card = { card_id: c.id, name: c.name, estimated: false, reason: '', closedMonths: months.length, window: months.length ? { from: months[0], to: months[months.length - 1], months } : null };
    out.cards.push(card);
    if (!c.active) { card.reason = 'Cartão arquivado: não entra na estimativa.'; continue; }
    if (months.length < MIN_CLOSED) { card.reason = months.length ? `Só ${months.length} fatura(s) fechada(s) no histórico (${months.map((m) => `${m.slice(5)}/${m.slice(2, 4)}`).join(', ')}); são necessárias pelo menos ${MIN_CLOSED} para estimar um padrão.` : 'Sem histórico de faturas fechadas deste cartão: não há como estimar.'; continue; }
    // à vista por mês da janela
    const av = new Map(months.map((m) => [m, 0])); for (const r of E.elig) if (r.card_id === c.id && !E.atypical.has(r.uid) && av.has(r.month)) av.set(r.month, av.get(r.month) + cents(r.eff));
    const undetailed = []; for (const m of months) { const g = gaps.get(`${c.id}|${m}`); if (g > 0) { av.set(m, av.get(m) + g); undetailed.push({ month: m, value: reais(g) }); } }
    const avV = months.map((m) => av.get(m));
    // contratos novos por mês da janela (parcela 1 dentro da janela)
    const mine = contracts.filter((x) => x.card_id === c.id); const inW = mine.filter((x) => av.has(x.month));
    const okC = inW.filter((x) => !x.reason); const cm = new Map(months.map((m) => [m, 0])); for (const x of okC) cm.set(x.month, cm.get(x.month) + x.contractedC);
    const cV = months.map((m) => cm.get(m));
    const nMed = okC.length ? Fc.quantile(okC.map((x) => x.n), 0.5) : null; const N = okC.length ? Math.max(2, Math.round(nMed)) : null;
    const st = { avista: { median: qc(avV, 0.5), p25: qc(avV, 0.25), p75: qc(avV, 0.75) }, contratado: { median: qc(cV, 0.5), p25: qc(cV, 0.25), p75: qc(cV, 0.75) } };
    card.estimated = true;
    card.avista = { median: reais(st.avista.median), p25: reais(st.avista.p25), p75: reais(st.avista.p75), undetailed, history: months.map((m, i) => ({ month: m, value: reais(avV[i]) })) };
    card.contratado = { median: reais(st.contratado.median), p25: reais(st.contratado.p25), p75: reais(st.contratado.p75), count: okC.length, medianN: nMed, N, nRounded: N !== null && nMed !== N,
      history: months.map((m, i) => ({ month: m, value: reais(cV[i]) })), items: okC.map((x) => ({ descr: x.descr, month: x.month, parcela: x.parcela, n: x.n, contratado: reais(x.contractedC) })),
      excluded: inW.filter((x) => x.reason).map((x) => ({ descr: x.descr, month: x.month, parcela: x.parcela, n: x.n, contratado: reais(x.contractedC), reason: x.reason })) };
    card.atypical = E.atypicalList.filter((a) => a.card_id === c.id).map((a) => ({ date: a.date, descr: a.descr, amount: a.amount }));
    // projeção mês a mês: da fatura aberta (ou do mês corrente) até o horizonte
    const launchedNew = new Map(); for (const x of mine) if (!x.reason) launchedNew.set(x.month, (launchedNew.get(x.month) || 0) + x.contractedC);
    const open = []; for (let m = nowM; m <= horizon; m = L.addMonthsYM(m, 1)) if (!closed.has(`${c.id}|${m}`)) open.push(m);
    const firstOpen = open[0] || null; card.firstOpenMonth = firstOpen;
    sims.push({ card_id: c.id, months, avV, cV, N, open, la: (m) => launchedA.get(`${c.id}|${m}`) || 0, ln: (m) => launchedNew.get(m) || 0 });
    for (const m of open) {
      const la = launchedA.get(`${c.id}|${m}`) || 0;
      const piece = (A, C) => { // A, C em centavos (padrão mensal); devolve { avista, parcelas }
        let parc = 0;
        if (N) for (const s of open) { if (s > m) break; if (mIdx(m) - mIdx(s) >= N) continue; parc += Math.round(Math.max(0, C - (launchedNew.get(s) || 0)) / N); }
        return { avista: Math.max(0, A - la), parcelas: parc };
      };
      const mid = piece(st.avista.median, st.contratado.median);
      const k = mIdx(m) - mIdx(firstOpen) + 1; const total = mid.avista + mid.parcelas;
      if (!monthRows.has(m)) monthRows.set(m, []);
      monthRows.get(m).push({ card_id: c.id, card: c.name, avista: reais(mid.avista), parcelas: reais(mid.parcelas), total: reais(total), k, N,
        launchedAvista: reais(la), launchedNovos: reais(launchedNew.get(m) || 0), avistaMedian: card.avista.median, contratadoMedian: card.contratado.median, openInvoice: la > 0 || (launchedNew.get(m) || 0) > 0 });
    }
  }
  const sumC = (arr, f) => arr.reduce((a, x) => a + cents(x[f]), 0);
  for (const [m, rs] of [...monthRows].sort()) out.months[m] = { month: m, total: reais(sumC(rs, 'total')), avista: reais(sumC(rs, 'avista')), parcelas: reais(sumC(rs, 'parcelas')), cards: rs };
  out.band = bandOf(sims, Object.keys(out.months).sort());
  // o gasto exibido de cada mês = diferença entre medianas acumuladas consecutivas (a soma dos meses bate com o acumulado central); repartido entre cartões e à vista/parcelas pelo peso médio dos cenários
  let prevC = 0;
  for (const m of Object.keys(out.months).sort()) {
    const o = out.months[m]; const b = out.band.byMonth[m]; if (!b) continue;
    const medC = cents(b.median); const totalC = Math.max(0, medC - prevC); prevC = Math.max(prevC, medC);
    const cells = []; for (const r of o.cards) { const w = out.band.weights.get(`${r.card_id}|${m}`) || { av: 0, pa: 0 }; cells.push(w.av, w.pa); }
    const al = allocate(totalC, cells);
    o.cards.forEach((r, i) => { r.avista = reais(al[2 * i]); r.parcelas = reais(al[2 * i + 1]); r.total = reais(al[2 * i] + al[2 * i + 1]); });
    o.avista = reais(o.cards.reduce((a, r) => a + cents(r.avista), 0)); o.parcelas = reais(o.cards.reduce((a, r) => a + cents(r.parcelas), 0)); o.total = reais(totalC);
  }
  delete out.band.weights;
  const und = out.cards.flatMap((c) => (c.avista && c.avista.undetailed ? c.avista.undetailed.map((u) => ({ card: c.name, ...u })) : []));
  if (und.length) out.notes.push('Faturas fechadas com linhas faltando no arquivo (total oficial maior que a soma das linhas): a diferença entra no à vista do mês como "não detalhado": ' + und.map((u) => `${u.card} ${u.month.slice(5)}/${u.month.slice(0, 4)} (+R$ ${u.value.toFixed(2).replace('.', ',')})`).join('; ') + '.');
  if (sims.length) out.notes.push('Linha central: é a mediana do gasto acumulado dos cenários (o cenário do meio), por isso fica sempre dentro da faixa provável (metade dos cenários, percentis 25 a 75 do acumulado). O gasto de cada mês é a diferença entre duas medianas acumuladas seguidas. ' + out.band.scenarios + ' cenários, semente fixa.');
  out.available = out.cards.some((c) => c.estimated);
  if (!out.available) out.reason = `Nenhum cartão tem ${MIN_CLOSED} ou mais faturas fechadas no histórico: sem estimativa. Importe mais faturas fechadas para ver este cenário.`;
  return out;
}

// Linhas por cartão e mês (para eventos do fluxo): { card_id, month, amount } em reais.
const flatRows = (pat) => Object.values(pat.months || {}).flatMap((m) => m.cards.map((c) => ({ card_id: c.card_id, month: m.month, amount: c.total })));
module.exports = { compute, flatRows, MIN_CLOSED };
