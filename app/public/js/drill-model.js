// Modelo dos popups de detalhamento. SEM DOM e SEM imports: roda no navegador e nos testes do Node (carregado por data: URL).
// Regra: cada popup soma exatamente o número clicado, em CENTAVOS INTEIROS. O resultado traz `check` calculado (não presumido):
// { ok, expectedC, actualC, diffC }. Se a soma não fechar, a interface mostra a diferença em vez de esconder.
export const toC = (n) => Math.round((Number(n) + Number.EPSILON) * 100);
export const fromC = (c) => c / 100;
const sumC = (lines) => lines.reduce((a, l) => a + l.c, 0);
const signed = (r) => (r.kind === 'estorno' ? -r.amount : r.amount);
const MN = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const mlab = (m) => `${MN[+m.slice(5) - 1]}/${m.slice(2, 4)}`;
// "R$ 1.234,56" (milhar com ponto, vírgula nos centavos); zero e arredondado a zero nunca levam sinal ("-R$ 0,00" não existe).
const money2 = (v) => { const c = Math.round(Number(v) * 100) || 0; return `${c < 0 ? '-' : ''}R$ ${(Math.abs(c) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`; };
const negC = (c) => (c === 0 ? 0 : -c); // evita -0
const fdt = (d) => (d ? d.split('-').reverse().join('/') : '');

export const enc = (s) => encodeURIComponent(String(s ?? ''));
export const key = (kind, ...a) => [kind, ...a.map(enc)].join(':');
// Rótulos dos quatro tipos de valor (mesmos textos em fluxo, tabelas e popups). Só texto: a cor nunca é o único sinal.
export const KIND_LABEL = { real: 'real', pending: 'em processamento', predicted: 'assinatura prevista', projected: 'parcela prevista', forecast: 'previsão', credit: 'crédito', estimate: 'estimativa' };
export const rowKind = (r) => (r.predicted ? 'predicted' : r.projected ? 'projected' : r.pending ? 'pending' : 'real');
// Chaves de popup geradas pelas PÁGINAS (o teste usa as mesmas). O estabelecimento leva o MÊS da linha clicada e a chave de agrupamento da API;
// o contrato de parcelas usa a inst_key (mesma regra de queries.js: sem inst_key, cartão|base|total).
export const txDrillKey = (r) => key('merchant', r.merchant || r.base || r.descr, r.month || '', r.merchant_key || '');
export const instKeyOf = (r) => r.inst_key || `${r.card_id}|${r.base}|${r.inst_total}`;
export const instDrillKey = (p) => key('inst', p.inst_key || p.key);
export function parseKey(k) { const p = String(k || '').split(':'); return { kind: p[0], a: p.slice(1).map((x) => { try { return decodeURIComponent(x); } catch { return x; } }) }; }

// O que o popup precisa buscar antes de montar (a interface faz o fetch e entrega em ctx).
export function needs(k, ctx) {
  const { kind, a } = parseKey(k); const d = ctx.d;
  if (kind === 'merchant') return { tx: [a[1] || d.month] };
  if (kind === 'month') return { tx: [a[0]] };
  if (kind === 'inst') return { inst: a[0] }; // contrato buscado direto no servidor por inst_key (sem o teto de 2000 linhas de 'todos os meses')
  if (kind === 'cat' || kind === 'card' || kind === 'day') return { tx: [d.month] };
  if (kind === 'futuremonth') return { tx: [a[0]] };
  if (kind === 'loans' || (kind === 'kpi' && a[0] === 'emprestimos')) return { loans: true };
  return {};
}
const rowsOf = (ctx, m) => (ctx.tx && ctx.tx[m]) || [];
const byCardFilter = (rows, ctx) => (ctx.card ? rows.filter((r) => String(r.card_id) === String(ctx.card)) : rows);

function finish(spec, expected) {
  for (const l of spec.lines) if (l.c === 0) l.c = 0; // -0 (de "-toC(0)") viraria "-R$ 0,00" na tela
  const actual = sumC(spec.lines);
  spec.sumC = actual;
  spec.check = expected === null || expected === undefined ? null : { ok: actual === expected, expectedC: expected, actualC: actual, diffC: actual - expected };
  return spec;
}
const txLine = (r) => ({ label: r.descr || r.merchant || '—', sub: [fdt(r.date), r.card, r.inst_total > 1 ? `parcela ${r.inst_n}/${r.inst_total}` : ''].filter(Boolean).join(' · '), c: toC(signed(r)), brandKey: r.brand && r.brand.key, brand: r.brand || null, tag: KIND_LABEL[rowKind(r)], tagKind: rowKind(r), color: r.card_color || null, txId: !r.projected && !r.predicted && r.kind === 'despesa' && Number.isInteger(r.id) ? r.id : null, category: r.category || '' });

// ---------- por mês: receitas - cartões - conjunta - empréstimos = resultado do mês ----------
// mode 'p' = Com previsão (a chave é month:AAAA-MM:p); 'e' = Se mantiver o padrão (month:AAAA-MM:e, estimativa por cartão); sem ele, Só conhecido. Todas somam exatamente o resultado do mês do respectivo modo.
function month(ctx, m, mode = '') {
  const f = ctx.d.flow.find((x) => x.month === m); if (!f) return null;
  const withF = mode === 'p', est = mode === 'e'; const V = est ? (f.estimativa || {}) : withF ? (f.comPrevisao || {}) : (f.conhecido || {}); const result = est ? f.saldoPadrao : withF ? f.saldoComPrevisao : f.saldo;
  const cur = m === ctx.d.month;
  const lines = [];
  if (f.hasIncome) lines.push({ label: 'Receitas', sub: f.receitasRecorrentes !== f.receitas ? `recorrentes ${f.receitasRecorrentes.toFixed(2)} + únicas ${(f.receitas - f.receitasRecorrentes).toFixed(2)}`.replace(/\./g, ',') : 'recorrentes', c: toC(f.receitas), drill: cur ? key('kpi', 'receitas') : null, tone: 'pos' });
  const pendC = rowsOf(ctx, m).filter((r) => r.pending && !r.projected && !r.predicted && (r.kind === 'despesa' || r.kind === 'estorno')).reduce((a, r) => a + toC(signed(r)), 0);
  const projC = toC(f.gastosProjetados || 0), predC = toC(f.gastosPrevistos || 0), credC = toC(f.creditoCartao || 0), genC = toC(f.creditoGerado || 0), realC = toC(f.gastos) + credC - genC - projC - predC - pendC;
  if (!pendC && !projC && !predC && !credC && !genC) lines.push({ label: 'Cartões (faturas deste vencimento)', sub: 'só lançamentos reais', c: -toC(f.gastos), drill: cur ? key('kpi', 'cartoes') : null, tag: KIND_LABEL.real, tagKind: 'real' });
  else {
    lines.push({ label: 'Cartões: lançamentos reais', sub: 'faturas deste vencimento', c: -realC, tag: KIND_LABEL.real, tagKind: 'real' });
    if (pendC) lines.push({ label: 'Cartões: em processamento', sub: 'compra no app do banco que ainda não veio no arquivo', c: -pendC, tag: KIND_LABEL.pending, tagKind: 'pending' });
    if (predC) lines.push({ label: 'Assinaturas previstas', sub: 'recorrências ativas ainda não lançadas na fatura', c: -predC, tag: KIND_LABEL.predicted, tagKind: 'predicted' });
    if (projC) lines.push({ label: 'Parcelas previstas', sub: 'parcelas já contratadas, projetadas até a fatura chegar', c: -projC, tag: KIND_LABEL.projected, tagKind: 'projected' });
    if (genC) lines.push({ label: 'Fatura credora: crédito não abatido neste mês', sub: 'o saldo credor não reduz o gasto nem vira entrada na conta; ele abate a próxima fatura do mesmo cartão', c: -genC, tone: 'neg', tag: KIND_LABEL.credit, tagKind: 'credit' });
    if (credC) lines.push({ label: 'Crédito do cartão abatido', sub: 'saldo credor de fatura anterior do mesmo cartão (não é receita nem dinheiro em conta)', c: credC, tone: 'pos', tag: KIND_LABEL.credit, tagKind: 'credit' });
  }
  if (withF && f.previsaoCartao > 0) lines.push({ label: 'Previsão de gastos no cartão', sub: 'o que falta realizar do padrão de compras (previsto menos já lançado), na fatura deste mês', c: -toC(f.previsaoCartao), tag: KIND_LABEL.forecast, tagKind: 'forecast' });
  if (withF && f.previsaoConta > 0) lines.push({ label: 'Previsão de gastos na conta', sub: 'despesas previstas debitadas direto na conta', c: -toC(f.previsaoConta), tag: KIND_LABEL.forecast, tagKind: 'forecast' });
  if (est) for (const c of (f.padraoCartoes || []).filter((x) => toC(x.total) !== 0)) lines.push({ label: `Estimativa pelo padrão: ${c.card}`, sub: `à vista ${money2(c.avista)} (mediana menos o já lançado) + parcelas de compras novas ${money2(c.parcelas)}`, c: negC(toC(c.total)), tag: KIND_LABEL.estimate, tagKind: 'forecast' });
  lines.push({ label: 'Conta conjunta', sub: f.conjuntaExtra > 0 ? 'fixa + receita extra destinada' : 'fixa', c: -toC(f.conjunta), drill: cur ? key('kpi', 'conjunta') : null });
  lines.push({ label: 'Empréstimos (débito em conta)', sub: '', c: -toC(f.emprestimos), drill: cur ? key('kpi', 'emprestimos') : null });
  const rs = (x) => (est ? x.saldoPadrao : withF ? x.saldoComPrevisao : x.saldo);
  // Mesma janela do gráfico: 12 meses a partir do mês corrente, em TODOS os modos (meses além dela, sem estimativa, viravam barras enganosas).
  const win = ctx.d.flowWindow && ctx.d.flowWindow.months ? new Set(ctx.d.flowWindow.months) : null, nowM = ctx.d.nowMonth || null;
  const inWin = ctx.d.flow.filter((x) => !win || win.has(x.month)); const fut = nowM ? inWin.filter((x) => x.month >= nowM).slice(0, 12) : [];
  const strip = (fut.length ? fut : inWin.slice(-12)).filter((x) => rs(x) !== null);
  const spec = { spark: strip.length > 1 ? { title: 'Resultado mês a mês', points: strip.map((x) => ({ label: mlab(x.month), value: rs(x) })), at: strip.findIndex((x) => x.month === m), bars: true } : null, key: key('month', m, ...(est ? ['e'] : withF ? ['p'] : [])), kind: 'month', title: `Resultado de ${mlab(m)}${est ? ' (se mantiver o padrão)' : withF ? ' (com previsão)' : ''}`, sub: 'Receitas menos cartões, conta conjunta e empréstimos do mês de vencimento' + (est ? ', mais a estimativa pelo padrão de cada cartão' : withF ? ', mais a previsão de gastos' : '') + '. É o resultado do mês, não o saldo em conta.', total: result === null ? null : toC(result), totalLabel: result === null ? 'Sem receita cadastrada: o resultado não é calculado' : result >= 0 ? 'resultado do mês: sobra' : 'resultado do mês: falta', lines, month: m, goMonth: !cur, notes: [], extra: [] };
  // O saldo em conta fica FORA da soma (extra): saldo anterior + resultado do mês = saldo final.
  const ini = V.saldoInicial, fin = V.saldoFinal;
  if (ini === null || ini === undefined) spec.extra.push({ label: 'Saldo anterior', text: 'informe o saldo em conta' }, { label: 'Saldo final', text: 'informe o saldo em conta' });
  else {
    spec.extra.push({ label: f.saldoParcial ? 'Saldo no dia da âncora' : 'Saldo anterior', c: toC(ini) }, { label: 'Resultado do mês', c: result === null ? 0 : toC(result), tone: result !== null && result < 0 ? 'neg' : 'pos' });
    const gap = result === null ? 0 : toC(fin) - toC(ini) - toC(result);
    if (gap !== 0 && !f.saldoParcial) spec.extra.push({ label: 'Diferença de datas (movimento por dia de pagamento x mês da fatura)', c: gap });
    spec.extra.push({ label: 'Saldo final', c: toC(fin), tone: toC(fin) < 0 ? 'neg' : 'pos' });
    if (f.saldoParcial && f.saldoNota) spec.notes.push(f.saldoNota);
  }
  if (f.projetado) spec.notes.push('Mês projetado: só parcelas já contratadas, a fatura ainda não foi importada.');
  if (est) { spec.notes.push(`Estimativa pelo seu padrão: cenários dos últimos 12 meses fechados de cada cartão (à vista, inclusive Pix no crédito, mais parcelas de compras novas), sem somar com as suas previsões. O gasto do mês é a diferença entre duas medianas do gasto acumulado. Não é lançamento nem compromisso.`); if (f.saldoFinalPadraoP25 !== null && f.saldoFinalPadraoP25 !== undefined && f.saldoFinalPadraoP75 !== null && f.saldoFinalPadraoP75 !== undefined) spec.notes.push(`Faixa provável do saldo final (metade dos cenários): ${money2(f.saldoFinalPadraoP75)} a ${money2(f.saldoFinalPadraoP25)}. Vem de sorteios determinísticos dos meses do seu histórico (o gasto de todos os meses até aqui acumula), não da soma das faixas de cada cartão. A linha central é o cenário do meio (mediana) do mesmo acumulado.`); if (f.padraoCentroFora) spec.notes.push('A linha central saiu desta faixa, o que não deveria acontecer. Confira os dados.'); if (!(f.padrao > 0)) spec.notes.push('Mês sem estimativa: fatura fechada, ou cartão com histórico insuficiente.'); }
  if (withF) spec.notes.push('Previsão é estimativa pelo seu padrão de compras (mediana dos meses de 2026); não é lançamento nem compromisso.');
  if (f.creditoCartao > 0) spec.notes.push('O crédito de cartão abate só a fatura do mesmo cartão; não soma na sobra como se fosse receita.');
  return finish(spec, result === null ? null : toC(result));
}

function income(ctx) {
  const it = ctx.d.income.items; const lines = it.map((i) => ({ label: i.descr, sub: `${i.recurring ? 'recorrente' : 'única'} · ${i.moved ? `cai em ${fdt(i.nominal_date)}, recebida ${fdt(i.date)}` : `recebida ${fdt(i.date)}`}${i.to_joint > 0 ? ` · ${i.to_joint.toFixed(2).replace('.', ',')} para a conjunta` : ''}`, c: toC(i.amount), tone: 'pos' }));
  return finish({ key: key('kpi', 'receitas'), kind: 'income', title: 'Receitas do mês', sub: 'Todas as entradas do mês, recorrentes e únicas.', total: toC(ctx.d.income.total), totalLabel: '', lines, notes: [], links: [{ label: 'Gerenciar receitas', href: '#/receitas' }] }, toC(ctx.d.income.total));
}

function cardsOfMonth(ctx) {
  const d = ctx.d; const cards = d.byCard.filter((c) => c.total !== 0 || c.invoiceStatus !== 'sem-dados');
  const parts = (c) => [c.pendingTotal ? `${money2(c.pendingTotal)} ${KIND_LABEL.pending}` : '', c.predictedTotal ? `${money2(c.predictedTotal)} ${KIND_LABEL.predicted}` : '', c.projectedTotal ? `${money2(c.projectedTotal)} ${KIND_LABEL.projected}` : ''].filter(Boolean);
  const lines = cards.map((c) => ({ label: c.name, sub: [c.invoiceStatus === 'aberta' ? 'fatura aberta (parcial)' : c.invoiceStatus === 'projetada' ? 'só previsão' : c.invoiceStatus === 'fechada' ? 'fatura fechada' : 'sem fatura importada', ...(parts(c).length ? [`inclui ${parts(c).join(', ')}`] : [])].join(' · '), c: toC(c.total), drill: key('card', c.id), brand: c.issuerBrand, color: c.color }));
  // total global das faturas (o filtro de cartão da tela não muda esta soma)
  return finish({ key: key('kpi', 'cartoes'), kind: 'cards', title: 'Cartões neste vencimento', sub: 'Cada cartão com a fatura que vence neste mês.', total: toC(d.totals.gastosGlobal), totalLabel: '', lines, notes: d.monthStatus.openInvoices.length ? [`Fatura(s) aberta(s): ${d.monthStatus.openInvoices.join(', ')}. O valor ainda pode crescer até o fechamento.`] : [] }, toC(d.totals.gastosGlobal));
}

function joint(ctx) {
  const t = ctx.d.totals; const lines = [{ label: 'Fixa (contas da família)', sub: 'valor mensal configurado', c: toC(t.conjuntaFixa) }];
  if (t.conjuntaExtra > 0) lines.push({ label: 'Receita extra destinada à conjunta', sub: 'receita única com destino', c: toC(t.conjuntaExtra) });
  return finish({ key: key('kpi', 'conjunta'), kind: 'joint', title: 'Conta conjunta', sub: 'O que sai para a conta conjunta neste mês.', total: toC(t.conjunta), totalLabel: '', lines, notes: [], links: [{ label: 'Ajustar regras', href: '#/receitas' }] }, toC(t.conjunta));
}

function loansOfMonth(ctx) {
  const m = ctx.d.month; const lines = []; const L = ctx.loans || [];
  for (const l of L) for (const p of l.payments || []) if (p.due_date.slice(0, 7) === m) lines.push({ label: `${l.name} (${p.n}/${l.total_n})`, sub: `vence ${fdt(p.due_date)} · ${p.status}`, c: toC(p.amount), drill: null });
  return finish({ key: key('kpi', 'emprestimos'), kind: 'loans', title: 'Empréstimos em débito', sub: 'Parcelas que saem da conta neste mês (não são fatura de cartão).', total: toC(ctx.d.totals.emprestimos), totalLabel: '', lines, notes: [], links: [{ label: 'Abrir empréstimos', href: '#/emprestimos' }] }, toC(ctx.d.totals.emprestimos));
}

// ---------- fatura de um cartão: por categoria ----------
function card(ctx, id) {
  const d = ctx.d; const c = d.byCard.find((x) => String(x.id) === String(id)); if (!c) return null;
  const rows = rowsOf(ctx, d.month).filter((r) => String(r.card_id) === String(id));
  const g = new Map(); for (const r of rows) { const k = r.category || 'Sem categoria'; const o = g.get(k) || { n: 0, c: 0 }; o.n++; o.c += toC(signed(r)); g.set(k, o); }
  const lines = [...g].map(([name, o]) => ({ label: name, sub: `${o.n} lançamento(s)`, c: o.c, drill: key('cat', name, id) })).sort((x, y) => y.c - x.c);
  if (c.creditUsed) lines.push({ label: 'Crédito abatido', sub: 'saldo credor de fatura anterior do mesmo cartão', c: -toC(c.creditUsed), drill: null });
  if (c.creditoGerado) lines.push({ label: 'Crédito que segue para a próxima fatura', sub: 'a fatura é credora: não vira gasto negativo nem entrada na conta', c: toC(c.creditoGerado), drill: null });
  return finish({ key: key('card', id), kind: 'card', title: c.name, sub: `Fatura com vencimento em ${mlab(d.month)}`, total: toC(c.total), totalLabel: '', lines, brand: c.issuerBrand, color: c.color, notes: c.invoiceStatus === 'aberta' ? ['Fatura aberta: pode receber compras até o fechamento.'] : [], links: [{ label: 'Abrir cartão', href: `#/cartoes/${c.id}` }] }, toC(c.total));
}

// ---------- categoria / estabelecimento: lançamentos ----------
function cat(ctx, name, cardId) {
  const d = ctx.d; const cardF = cardId || ctx.card;
  let rows = rowsOf(ctx, d.month).filter((r) => (r.category || 'Sem categoria') === name); if (cardF) rows = rows.filter((r) => String(r.card_id) === String(cardF));
  const lines = rows.map(txLine).sort((a, b) => b.c - a.c);
  const row = d.byCategory.find((x) => x.name === name); let expected = cardId ? sumC(lines) : (row ? toC(row.value) : null); const notes = [];
  if (!cardId && !cardF && row) { // categorias de empréstimo vêm do débito em conta, não da fatura
    const rest = toC(row.value) - sumC(lines); const loan = (d.loans.items || []).filter((l) => l.category === name);
    if (rest > 0 && loan.length) { lines.push({ label: loan.map((l) => l.name).join(' + '), sub: 'parcela em débito na conta (valor do resumo do mês)', c: rest, drill: null }); notes.push('Esta categoria inclui a parcela do empréstimo, que sai direto da conta.'); }
  }
  return finish({ key: key('cat', name, cardId || ''), kind: 'cat', title: name, sub: `${lines.length} item(ns) em ${mlab(d.month)}${cardF ? ' (cartão filtrado)' : ''}`, total: expected, totalLabel: '', lines, notes, links: [{ label: 'Ver em Lançamentos', href: '#/lancamentos' }] }, expected);
}
// Estabelecimento: a chave leva o mês da linha clicada (Lançamentos "todos os meses" mostra outros meses) e a chave de agrupamento da API (merchant_key).
// No mês aberto, com a marca entre os maiores gastos, o total confere com o resumo; nos demais casos a soma é a das linhas do mês, sem checagem externa.
function merchant(ctx, name, m, mkey) {
  const d = ctx.d; const month = m || d.month; const row = month === d.month ? d.topMerchants.find((x) => (mkey ? x.key === mkey : x.name === name)) : null;
  const wantKey = mkey || (row ? row.key : '');
  const rows = byCardFilter(rowsOf(ctx, month), ctx).filter((r) => (wantKey && r.merchant_key !== undefined ? r.merchant_key === wantKey : (r.merchant || r.base) === name));
  const lines = rows.map(txLine).sort((a, b) => b.c - a.c); const title = row ? row.name : name;
  const sp = finish({ key: key('merchant', name, m || '', mkey || ''), kind: 'merchant', title, sub: `${lines.length} lançamento(s) em ${mlab(month)}`, total: row ? toC(row.value) : sumC(lines), totalLabel: '', lines, brand: (row && row.brand) || (rows[0] && rows[0].brand) || null, notes: [], links: [{ label: 'Ver em Lançamentos', href: '#/lancamentos' }] }, row ? toC(row.value) : null);
  if (month !== d.month) { sp.notes.push(`Valores da fatura que vence em ${mlab(month)}, não do mês aberto na tela.`); sp.goMonth = true; sp.month = month; }
  return sp;
}
// Contrato de parcelas: as parcelas que FALTAM (fatura depois do mês aberto, reais ou previstas) somam "Falta pagar"; a parcela do mês fica à parte, sem entrar na soma.
function inst(ctx, ik) {
  const d = ctx.d; const p = (d.parcelas || []).find((x) => (x.inst_key || x.key) === ik); if (!p) return null;
  const mine = byCardFilter(ctx.txInst || ctx.txAll || [], ctx).filter((r) => r.inst_total > 1 && !r.predicted && instKeyOf(r) === ik).sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : (a.inst_n || 0) - (b.inst_n || 0)));
  const future = mine.filter((r) => r.month > d.month); const cur = mine.filter((r) => r.month === d.month);
  const lines = future.map((r) => ({ ...txLine(r), sub: [`parcela ${r.inst_n}/${r.inst_total}`, `fatura de ${mlab(r.month)}`, r.card].filter(Boolean).join(' · '), txId: null }));
  const extra = cur.map((r) => ({ label: `Parcela ${r.inst_n}/${r.inst_total} deste mês (${KIND_LABEL[rowKind(r)]}), já nos gastos`, c: toC(signed(r)) }));
  const notes = []; if (!future.length) notes.push(cur.length ? 'Esta é a última parcela: já está na fatura deste mês e nada falta pagar depois.' : 'Nenhuma parcela futura encontrada para este contrato.');
  if (future.some((r) => r.projected)) notes.push('Parcelas futuras são previstas pelo contrato; o valor real vem quando a fatura chegar.');
  return finish({ key: key('inst', ik), kind: 'inst', title: p.name, sub: `${p.total} parcelas · ${p.source || 'sem cartão'}`, total: toC(p.remainingValue), totalLabel: 'falta pagar', emptyText: 'Nada falta pagar neste contrato.', lines, extra, brand: p.brand || null, notes, links: [{ label: 'Ver parcelas', href: '#/parcelas' }] }, toC(p.remainingValue));
}
function day(ctx, date) {
  const d = ctx.d; const rows = byCardFilter(rowsOf(ctx, d.month), ctx).filter((r) => r.date === date && !r.projected && (r.kind === 'despesa' || r.kind === 'estorno'));
  const lines = rows.map(txLine).sort((a, b) => b.c - a.c);
  return finish({ key: key('day', date), kind: 'day', title: `Compras de ${fdt(date)}`, sub: 'Data da compra (a fatura pode vencer em outro mês)', total: sumC(lines), totalLabel: '', lines, notes: [] }, sumC(lines));
}
function futureMonth(ctx, m) {
  const d = ctx.d; const rows = byCardFilter(rowsOf(ctx, m), ctx).filter((r) => r.inst_total > 1 && m > d.nowMonth);
  const lines = rows.map(txLine).sort((a, b) => b.c - a.c); const f = (d.futureInstallments || []).find((x) => x.month === m);
  return finish({ key: key('futuremonth', m), kind: 'future', title: `Parcelas em ${mlab(m)}`, sub: 'Parcelamentos já contratados que caem nesta fatura', total: f ? toC(f.value) : sumC(lines), totalLabel: '', lines, notes: [], links: [{ label: 'Ver parcelas', href: '#/parcelas' }] }, f ? toC(f.value) : null);
}

// ---------- teto de cartões ----------
function ceiling(ctx) {
  const t = ctx.d.totals; if (!(t.receitasRecorrentes > 0)) return null;
  const teto = toC(t.receitasRecorrentes) - toC(t.conjuntaFixa) - toC(t.emprestimos); const over = toC(t.gastosGlobal) - teto;
  const lines = [{ label: 'Receita recorrente', sub: 'só o que se repete todo mês', c: toC(t.receitasRecorrentes), tone: 'pos' }, { label: 'Conta conjunta fixa', c: -toC(t.conjuntaFixa) }, { label: 'Empréstimos em débito', c: -toC(t.emprestimos) }];
  const spec = finish({ key: key('teto'), kind: 'ceiling', title: 'Teto de cartões', sub: 'O que cabe em cartões sem usar receita extra: receita recorrente menos conta conjunta fixa e empréstimos.', total: teto, totalLabel: 'teto', lines, notes: [], extra: [{ label: 'Faturas deste vencimento', c: toC(t.gastosGlobal) }, { label: over > 0 ? 'Acima do teto' : 'Folga até o teto', c: Math.abs(over), tone: over > 0 ? 'neg' : 'pos' }] }, teto);
  if (t.receitas - t.receitasRecorrentes > 0) spec.notes.push(`Há ${(t.receitas - t.receitasRecorrentes).toFixed(2).replace('.', ',')} de receita única no mês; ela não entra no teto porque não se repete.`);
  return spec;
}

// ---------- saldo em conta ----------
function cashDay(ctx, date) {
  const cf = ctx.cash; if (!cf || !cf.daily) return null; const p = cf.daily.find((x) => x.date === date); if (!p) return null;
  const evs = cf.events.filter((e) => e.effDate === date && e.balanceAfter !== null); const other = cf.events.filter((e) => e.effDate === date && e.balanceAfter === null);
  const lines = evs.map((e) => ({ label: e.label, sub: [e.account, e.state === 'pago' ? 'pago' : e.state === 'a-pagar' ? 'a pagar' : e.state, e.assumed ? `suposto: ${e.assumed}` : ''].filter(Boolean).join(' · '), c: toC(e.amount), tone: e.amount >= 0 ? 'pos' : '', key: e.key, state: e.state }));
  const near = cf.daily.slice(Math.max(0, cf.daily.findIndex((x) => x.date === date) - 14), cf.daily.findIndex((x) => x.date === date) + 16);
  const spec = finish({ spark: near.length > 2 ? { title: 'Saldo nos dias ao redor', points: near.map((x) => ({ label: fdt(x.date).slice(0, 5), value: x.balance })), at: near.findIndex((x) => x.date === date), step: true } : null, key: key('cashday', date), kind: 'cashday', title: `Saldo em ${fdt(date)}`, sub: `Saldo no fim do dia: ${p.balance.toFixed(2).replace('.', ',')}`, total: toC(p.delta), totalLabel: 'movimento do dia', lines, notes: other.length ? [`${other.length} compromisso(s) no dia fora do saldo (já pagos antes da data do saldo informado ou aguardando sua resposta).`] : [], endBalance: toC(p.balance), date }, toC(p.delta));
  return spec;
}
function cashMonth(ctx, m) {
  const cf = ctx.cash; if (!cf || !cf.byMonth) return null; const b = cf.byMonth.find((x) => x.month === m); if (!b) return null;
  const evs = cf.events.filter((e) => e.month === m && e.balanceAfter !== null);
  const lines = evs.map((e) => ({ label: e.label, sub: `${fdt(e.effDate)} · ${e.account}`, c: toC(e.amount), drill: key('cashday', e.effDate), tone: e.amount >= 0 ? 'pos' : '' }));
  const mdays = cf.daily.filter((x) => x.date.slice(0, 7) === m);
  return finish({ spark: mdays.length > 2 ? { title: 'Saldo dia a dia no mês', points: mdays.map((x) => ({ label: fdt(x.date).slice(0, 5), value: x.balance })), at: -1, step: true } : null, key: key('cashmonth', m), kind: 'cashmonth', title: `Movimento de ${mlab(m)}`, sub: `Saldo de ${b.opening.toFixed(2).replace('.', ',')} para ${b.closing.toFixed(2).replace('.', ',')}${b.label === 'mínimo conhecido' ? ' (mínimo conhecido: há faturas abertas ou projetadas)' : ''}`, total: toC(b.closing) - toC(b.opening), totalLabel: 'variação do mês', lines, notes: [], month: m }, toC(b.closing) - toC(b.opening));
}
function alertDrill(ctx, id) {
  const i = (ctx.insights || []).find((x) => x.id === id); if (!i) return null;
  const lines = (i.evidence || []).map((e) => ({ label: e.descr, sub: fdt(e.date), c: toC(e.amount) }));
  const px = i.pix || null; // A2: custo do Pix no crédito, valor exato dos lançamentos (mês a mês, 12 meses)
  const extra = px ? [...(px.monthly || []).map((m) => ({ label: `Custo em ${mlab(m.month)}`, c: toC(m.cost) })), { label: 'Total dos 12 meses', c: toC(px.cost12) }] : null;
  return { key: key('alert', id), kind: 'alert', title: i.title, sub: i.detail || '', total: null, totalLabel: '', lines, sumC: sumC(lines), check: null, extra, exact: !!i.exact, notes: [px ? px.note : 'As evidências mostram os lançamentos que originaram o alerta; elas não somam o impacto estimado.'], action: i.action || '', severity: i.severity, impactMonthly: i.impactMonthly, impactYearly: i.impactYearly, oneOff: i.oneOff || null };
}

// Minigráfico de 12 meses do mesmo tema (série do fluxo mensal); o mês aberto fica em destaque.
const STRIP = { receitas: ['receitas', 'Receitas mês a mês'], cartoes: ['gastos', 'Cartões mês a mês'], conjunta: ['conjunta', 'Conta conjunta mês a mês'], emprestimos: ['emprestimos', 'Empréstimos mês a mês'] };
function withStrip(spec, kind, a, ctx) {
  if (!spec || spec.spark) return spec;
  const f = kind === 'kpi' ? STRIP[a[0]] : null; if (!f) return spec;
  const rows = (ctx.d.flow || []).slice(0, 12); if (rows.length < 2) return spec;
  spec.spark = { title: f[1], points: rows.map((x) => ({ label: mlab(x.month), value: x[f[0]] || 0 })), at: rows.findIndex((x) => x.month === ctx.d.month), bars: true, plain: true };
  return spec;
}
export function buildDrill(k, ctx) {
  const { kind, a } = parseKey(k);
  return withStrip(build(kind, a, ctx), kind, a, ctx);
}
function build(kind, a, ctx) {
  switch (kind) {
    case 'month': return month(ctx, a[0], a[1] || '');
    case 'kpi': return a[0] === 'receitas' ? income(ctx) : a[0] === 'cartoes' ? cardsOfMonth(ctx) : a[0] === 'conjunta' ? joint(ctx) : a[0] === 'emprestimos' ? loansOfMonth(ctx) : month(ctx, ctx.d.month);
    case 'card': return card(ctx, a[0]);
    case 'cat': return cat(ctx, a[0], a[1] || '');
    case 'merchant': return merchant(ctx, a[0], a[1] || '', a[2] || '');
    case 'inst': return inst(ctx, a[0]);
    case 'day': return day(ctx, a[0]);
    case 'futuremonth': return futureMonth(ctx, a[0]);
    case 'teto': return ceiling(ctx);
    case 'cashday': return cashDay(ctx, a[0]);
    case 'cashmonth': return cashMonth(ctx, a[0]);
    case 'alert': return alertDrill(ctx, a[0]);
    default: return null;
  }
}
