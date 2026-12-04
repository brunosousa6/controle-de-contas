'use strict';
// buildInsights(ctx): regras puras (sem acesso a banco). Valores em reais; projeção nunca é tratada como gasto completo.
// Texto de ação: informa e oferece opções; nunca dá ordem. Anualização: só rotulada quando vem de 1 mês ("se repetir todo mês");
// excesso de teto não é anualizado; parcelas finitas usam a soma restante.
const L = require('./lib');

const M = require('./money');
const r2 = M.round2;
// Sinal antes do símbolo: "-R$ 123,45" (nunca "R$ -123,45").
const brl = (n) => { const v = r2(n); return `${v < 0 ? '-' : ''}R$ ${Math.abs(v).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d),)/g, '.')}`; };
const SEV = { critical: 0, warning: 1, info: 2, good: 3 };
const ev = (rows, n = 5) => rows.slice().sort((a, b) => b.amount - a.amount).slice(0, n).map((t) => ({ descr: t.descr, amount: t.amount, date: t.date || null }));
const sum = (rows) => M.sumReais(rows, (t) => t.amount); // centavos inteiros
const DELIVERY = /\bIFD\b|IFOOD|UBER ?EATS|RAPPI|99 ?FOOD|KEETA/;
const dbr = (d) => d.split('-').reverse().slice(0, 2).join('/');

// Ordem: saldo negativo projetado primeiro; depois o que exige atenção (crítico/atenção) pelo impacto mensal em R$; depois informativos; por fim os positivos.
// Parcelas já assumidas são informativas (compromisso, não excesso): nunca passam à frente de "faturas acima do teto".
const tier = (i) => (i.id === 'saldo-negativo' ? 0 : i.severity === 'critical' || i.severity === 'warning' ? 1 : i.severity === 'info' ? 2 : 3);
const rankInsights = (list) => list.slice().sort((a, b) => (tier(a) - tier(b)) || (b.impactMonthly - a.impactMonthly) || (b.impactYearly - a.impactYearly) || (SEV[a.severity] - SEV[b.severity]));

// Base da anualização: 'repetir' (1 mês x 12, só vale se repetir todo mês), 'restante' (soma que ainda falta pagar), 'recorrente' (compromisso ativo mensal), 'nenhuma'.
const yearlyLabelOf = (basis, y) => (!(y > 0) || basis === 'nenhuma' ? '' : basis === 'repetir' ? `${brl(y)} em 12 meses, se repetir todo mês` : basis === 'restante' ? `${brl(y)} ainda a pagar (soma restante)` : `${brl(y)} por ano (compromisso ativo)`);

function buildInsights(ctx) {
  const out = [];
  const add = (id, severity, title, detail, impactMonthly, impactYearly, evidence, action, extra) => {
    const { yearlyBasis = 'repetir', ...rest } = extra || {};
    const y = yearlyBasis === 'nenhuma' ? 0 : r2(impactYearly || 0);
    out.push({ id, severity, title, detail, impactMonthly: r2(impactMonthly || 0), impactYearly: y, yearlyBasis, yearlyLabel: yearlyLabelOf(yearlyBasis, y), evidence: evidence || [], action: action || '', ...rest });
  };
  const tx = ctx.tx || [];
  const real = !!ctx.realMonth;
  const spent = tx.filter((t) => t.kind === 'despesa' && !t.projected && !t.predicted); // gasto efetivo de fatura (não projeção, não previsão)
  const income = ctx.hasIncome ? ctx.income : 0;
  const openNames = (ctx.byCard || []).filter((c) => c.open).map((c) => c.name);
  const notaAberta = openNames.length ? ` Fatura(s) aberta(s)/parcial(is) neste mês: ${openNames.join(', ')} (ainda podem receber compras até o fechamento).` : '';
  const nota = notaAberta + (ctx.projectedTotal > 0 ? ` O total inclui ${brl(ctx.projectedTotal)} de parcelas projetadas (faturas ainda não importadas).` : '')
    + (ctx.predictedTotal > 0 ? ` O total inclui ${brl(ctx.predictedTotal)} de assinaturas previstas (ainda não vieram na fatura).` : '');

  if (!ctx.hasIncome) add('sem-receita', 'info', 'Receita ainda não cadastrada', 'Sem receita cadastrada neste mês não dá para calcular sobra nem percentuais de comprometimento. Os alertas que dependem disso foram omitidos.', 0, 0, [], 'A tela de Receitas permite cadastrar a receita.', { yearlyBasis: 'nenhuma' });
  if (!real) add('so-projecao', 'info', 'Mês só com projeção', 'Este mês não tem fatura importada: aparecem apenas parcelas já contratadas e assinaturas previstas, que não representam o gasto completo.', 0, 0, [], 'Quando a fatura fechar, importar o arquivo completa o mês.', { yearlyBasis: 'nenhuma' });

  // 1/2. Sobra negativa (fluxo total do mês) e comprometimento da RECEITA RECORRENTE. 13º, férias e outras receitas únicas não inflam o percentual
  // nem o teto de cartões; a parte delas destinada à conta conjunta também fica fora do percentual (é saída extra no mesmo mês).
  let pct = null;
  const recur = ctx.recurringIncome ?? income; const conjFixa = ctx.conjuntaFixa ?? ctx.conjunta; const conjExtra = ctx.conjuntaExtra || 0; const emp = ctx.emprestimos || 0;
  if (real && ctx.hasIncome) {
    const base = ctx.gastos + ctx.conjunta + emp; const baseRec = ctx.gastos + conjFixa + emp;
    pct = recur > 0 ? (baseRec / recur) * 100 : null;
    const fora = income - recur > 0 || conjExtra > 0 ? ` Receitas únicas (13º, férias etc.) e a parte delas enviada à conta conjunta não entram no percentual: a base é só a receita recorrente.` : '';
    const detailTotal = `Cartões ${brl(ctx.gastos)} + conta conjunta ${brl(ctx.conjunta)}${conjExtra ? ` (fixa ${brl(conjFixa)} + extra ${brl(conjExtra)})` : ''}${emp ? ` + empréstimos ${brl(emp)}` : ''} = ${brl(base)} contra receitas de ${brl(income)}.${nota}`;
    const detailPct = `Cartões ${brl(ctx.gastos)} + conta conjunta fixa ${brl(conjFixa)}${emp ? ` + empréstimos ${brl(emp)}` : ''} = ${brl(baseRec)}, ${Math.round(pct || 0)}% da receita recorrente de ${brl(recur)}.${fora}${nota}`;
    if (base > income) add('sobra-negativa', 'critical', `Sobra negativa de ${brl(base - income)}`, detailTotal, base - income, (base - income) * 12, ev(spent), 'Os maiores gastos estão listados abaixo; dá para ver o que pode ser renegociado, adiado ou reduzido.');
    else if (pct !== null && pct > 100) add('comprometimento', 'critical', `Gastos e conta conjunta consomem ${Math.round(pct)}% da receita recorrente`, detailPct, baseRec - recur, (baseRec - recur) * 12, ev(spent), 'Só a receita única (13º, férias, reembolso) cobre a diferença neste mês; os maiores gastos estão listados abaixo para comparar.');
    else if (pct !== null && pct >= 80) add('comprometimento', 'warning', `Gastos e conta conjunta consomem ${Math.round(pct)}% da receita recorrente`, detailPct, baseRec - 0.8 * recur, (baseRec - 0.8 * recur) * 12, ev(spent), 'Acima de 80% sobra pouca folga para imprevistos; acompanhar os maiores gastos ajuda a ver para onde vai a diferença.');
  }
  // Teto de cartões = receita recorrente - conta conjunta fixa - empréstimos. Mostra quanto as faturas passam dele.
  if (real && recur > 0) {
    const teto = r2(recur - conjFixa - emp); const exc = r2(ctx.gastos - teto);
    const comp = [{ descr: 'Receita recorrente', amount: r2(recur), date: null }, { descr: 'Conta conjunta fixa', amount: r2(-conjFixa), date: null }, { descr: 'Empréstimos', amount: r2(-emp), date: null }, { descr: 'Teto de cartões', amount: teto, date: null }, { descr: 'Faturas dos cartões no mês', amount: r2(ctx.gastos), date: null }];
    const how = `Teto de cartões = receita recorrente ${brl(recur)} − conta conjunta fixa ${brl(conjFixa)} − empréstimos ${brl(emp)} = ${brl(teto)}. Não conta 13º, férias nem outras receitas únicas. Faturas do mês: ${brl(ctx.gastos)}.${nota}`;
    if (teto <= 0) add('teto-cartoes', 'critical', 'Sem folga para cartões: os compromissos fixos já consomem a receita recorrente', how, ctx.gastos, ctx.gastos * 12, comp, 'Os compromissos fixos já consomem a receita recorrente; as opções são rever esses compromissos ou ampliar a receita recorrente antes de usar os cartões.');
    else if (exc > 0) add('teto-cartoes', 'critical', `As faturas passam ${brl(exc)} do teto de cartões (${brl(teto)})`, how, exc, 0, comp, `As faturas passaram do teto em ${brl(exc)} neste mês. Opções: segurar novas compras nos meses seguintes ou cobrir a diferença com receita única (13º, férias), se fizer sentido. O excesso é deste mês e não é multiplicado por 12.`, { yearlyBasis: 'nenhuma' });
    else if (ctx.gastos >= 0.9 * teto) add('teto-cartoes', 'info', `As faturas já usam ${Math.round((ctx.gastos / teto) * 100)}% do teto de cartões (${brl(teto)})`, how, 0, 0, comp, `Faltam ${brl(teto - ctx.gastos)} até o teto; novas compras antes da próxima fatura podem ultrapassá-lo.`, { yearlyBasis: 'nenhuma' });
  }

  // 2b. Saldo em conta (fluxo diário a partir do último saldo informado). Saldo não é receita: não entra em % nem no teto.
  const cash = ctx.cash && ctx.cash.hasAnchor ? ctx.cash : null;
  if (cash) {
    const who = cash.anchor.account ? ` (${cash.anchor.account})` : '';
    const old = cash.stale ? ` O saldo foi informado há ${cash.anchorAgeDays} dias: atualizar deixa a projeção mais confiável.` : '';
    if (cash.firstNegative) {
      const fn = cash.firstNegative, mn = cash.min;
      const evs = cash.events.filter((e) => e.balanceAfter !== null && e.effDate <= mn.date);
      add('saldo-negativo', 'critical', `Saldo em conta fica negativo em ${dbr(fn.date)} e chega a ${brl(mn.balance)}`,
        `A partir do saldo de ${brl(cash.anchor.balance)} informado em ${dbr(cash.anchor.date)}${who}, as saídas agendadas deixam a conta em ${brl(fn.balance)} em ${dbr(fn.date)} e o menor saldo é ${brl(mn.balance)} em ${dbr(mn.date)}`
        + (mn.known ? '' : ' (mínimo conhecido: faturas abertas ou projetadas ainda podem crescer)') + `. Faltam ${brl(mn.shortfall)} para não ficar negativo.${old}`,
        mn.shortfall, 0, [{ descr: `Saldo informado${who}`, amount: cash.anchor.balance, date: cash.anchor.date }, ...evs.map((e) => ({ descr: e.label, amount: e.amount, date: e.effDate }))].slice(0, 14),
        `Para não ficar negativo faltam ${brl(mn.shortfall)} até ${dbr(mn.date)}. Opções: transferir de outra conta, antecipar uma receita ou ver se algum vencimento pode mudar de data. O saldo real está no app do banco.`, { oneOff: true, yearlyBasis: 'nenhuma' });
    }
    if (cash.stale && !cash.firstNegative) add('saldo-desatualizado', 'info', `Saldo em conta informado há ${cash.anchorAgeDays} dias`, `A projeção diária parte do saldo informado em ${dbr(cash.anchor.date)}${who}. Com mais de 7 dias, as datas e valores podem estar defasados.`, 0, 0, [], 'A página Saldo em conta tem o botão "Atualizar saldo".', { yearlyBasis: 'nenhuma' });
    if ((cash.askToday || []).length) add('saldo-pendente-hoje', 'info', `Falta confirmar se já saiu: ${cash.askToday.map((e) => e.label).join(', ')}`, 'Há itens com vencimento no mesmo dia do saldo informado. O app não presume se o saldo já os inclui.', 0, 0, cash.askToday.map((e) => ({ descr: e.label, amount: e.amount, date: e.effDate })), 'Na agenda dá para marcar cada item como "já foi pago" ou "ainda não saiu".', { yearlyBasis: 'nenhuma' });
  }

  // 3. Delivery
  const deliv = spent.filter((t) => DELIVERY.test(L.norm(t.descr)));
  if (real && deliv.length >= 3 && sum(deliv) >= 100) add('delivery', sum(deliv) >= 300 ? 'warning' : 'info', `Delivery: ${brl(sum(deliv))} em ${deliv.length} pedidos`, `Pedidos de delivery somam ${brl(sum(deliv))} no mês (${brl(sum(deliv) * 12)} em 12 meses, se repetir todo mês).`, sum(deliv), sum(deliv) * 12, ev(deliv), 'Um teto mensal para delivery é uma das opções para acompanhar esse gasto.');

  // 4. Assinaturas: vêm das recorrências ATIVAS confirmadas (mensal e anual somadas). Sem nenhuma cadastrada, usa a categoria como aproximação.
  const sb = ctx.subs;
  if (sb && sb.count > 0) {
    const s = sb.monthly;
    add('assinaturas', income && s / income >= 0.03 ? 'warning' : 'info', `Assinaturas ativas: ${brl(s)}/mês (${brl(sb.yearly)}/ano)`, `Soma de ${sb.count} assinatura(s) que você confirmou como ativas (valores anuais entram divididos por 12). Anualizar aqui é correto porque são compromissos mensais confirmados, não uma amostra de 1 mês.`, s, sb.yearly,
      sb.items.slice().sort((a, b) => b.monthly - a.monthly).slice(0, 6).map((i) => ({ descr: i.name, amount: i.monthly, date: null })), 'Cada assinatura pode ser mantida, pausada ou cancelada na página Assinaturas.', { yearlyBasis: 'recorrente' });
  } else {
    const subs = spent.filter((t) => ['Assinaturas', 'Serviços digitais avulsos', 'Assinaturas e digital'].includes(t.category));
    if (real && subs.length) {
      const s = sum(subs); const by = {}; for (const t of subs) by[t.merchant] = (by[t.merchant] || 0) + M.toCents(t.amount);
      add('assinaturas', income && s / income >= 0.03 ? 'warning' : 'info', `Assinaturas e serviços digitais: ${brl(s)} neste mês (${brl(s * 12)} em 12 meses, se repetir todo mês)`, 'Soma das cobranças de assinaturas e serviços digitais do mês; ainda não há assinaturas confirmadas na página Assinaturas.', s, s * 12,
        Object.entries(by).map(([d, a]) => ({ descr: d, amount: M.fromCents(a), date: null })).sort((a, b) => b.amount - a.amount).slice(0, 6), 'Cada uma pode ser mantida ou cancelada; confirmar na página Assinaturas deixa a previsão mais precisa.');
    }
  }
  for (const o of ctx.recOcc || []) {
    const name = o.name;
    if (o.state === 'preco-mudou') {
      const diff = r2(o.newAmount - o.recAmount);
      add(`preco-assinatura-${o.recId}`, diff > 0 ? 'warning' : 'info', `${name}: o preço mudou de ${brl(o.recAmount)} para ${brl(o.newAmount)}`,
        `A cobrança de ${dbr(o.date)} veio com ${brl(o.newAmount)} e o valor cadastrado é ${brl(o.recAmount)} (${diff >= 0 ? '+' : '-'}${brl(Math.abs(diff))} por mês). Se a mudança foi informada por você, o valor cadastrado pode ser atualizado na página Assinaturas.`,
        Math.max(0, diff), Math.max(0, diff) * 12, [{ descr: `${name} (cadastrado)`, amount: o.recAmount, date: null }, { descr: `${name} (cobrado)`, amount: o.newAmount, date: o.date }],
        'Dá para aceitar o novo valor (atualizar o cadastro) ou conferir a cobrança no app do cartão.', { yearlyBasis: 'recorrente' });
    } else if (o.state === 'nao-cobrada') {
      add(`assinatura-nao-cobrada-${o.recId}`, 'info', `${name}: não apareceu na fatura fechada (cancelou?)`, `A fatura de ${o.month.slice(5)}/${o.month.slice(0, 4)} já fechou e não traz ${name} (esperado ${brl(o.recAmount)}). O valor previsto deixou de somar nesta fatura.`, 0, 0, [{ descr: name, amount: o.recAmount, date: o.expected }],
        'Se foi cancelada, a assinatura pode ser marcada como cancelada; se foi engano, dá para conferir no app do cartão.', { yearlyBasis: 'nenhuma' });
    } else if (o.state === 'conferir') {
      add(`assinatura-conferir-${o.recId}`, 'info', `${name}: há uma cobrança que pode ser desta ou de outra assinatura`, 'A mesma cobrança serve a mais de uma assinatura cadastrada; o previsto não soma enquanto isso. Na página Assinaturas dá para vincular a cobrança à assinatura certa.', 0, 0, [], 'Vincular a cobrança resolve; o previsto fica de fora até lá.', { yearlyBasis: 'nenhuma' });
    }
  }

  // 5. Juros, IOF e saque no crédito (Task 9 A2: custo exato do Pix/saque no crédito, mês e 12 meses). IOF de compra no exterior NÃO é saque: vira só um aviso informativo (5b).
  // Custo do Pix = JUROS SAQUE PIX + IOF ADICIONAL/DIARIO SAQUE PIX − DEVOLUCAO JUROS (valores dos lançamentos; nada estimado, nada anualizado; parcelas do Pix do Mercado Pago ficam de fora).
  const isExt = (t) => /IOF/.test(L.norm(t.descr)) && /EXTERIOR/.test(L.norm(t.descr));
  const isPixFee = (t) => t.kind === 'despesa' && /(JUROS|IOF).*SAQUE PIX/.test(L.norm(t.descr)) && !/DEVOLUCAO/.test(L.norm(t.descr));
  const isPixRefund = (t) => t.kind === 'estorno' && /DEVOLUCAO.*JUROS.*SAQUE PIX|DEVOLUCAO.*IOF.*SAQUE PIX/.test(L.norm(t.descr));
  const pixTx = tx.filter((t) => !t.projected && !t.predicted);
  const pixFees = pixTx.filter(isPixFee), pixRefunds = pixTx.filter(isPixRefund);
  const fees = spent.filter((t) => t.category === 'Taxas e juros' && !isExt(t) && !isPixFee(t));
  const saques = spent.filter((t) => t.modality === 'PIX / saque no crédito' && t.category !== 'Taxas e juros');
  if (real && (fees.length || saques.length || pixFees.length || pixRefunds.length)) {
    const pixMonth = r2(sum(pixFees) - sum(pixRefunds)); const f = r2(sum(fees) + pixMonth);
    // 12 meses até o mês visto: por mês de fatura, só lançamentos reais (nunca projeção).
    const rows12 = (ctx.pixRows || []).filter((t) => !t.projected); const byM = new Map();
    for (const t of rows12) { const fee = isPixFee(t), ref = isPixRefund(t); if (!fee && !ref) continue; const e = byM.get(t.month) || { month: t.month, charges: 0, refunds: 0, n: 0 }; if (fee) e.charges += t.amount; else e.refunds += t.amount; e.n++; byM.set(t.month, e); }
    const monthly = [...byM.values()].sort((x, y) => (x.month < y.month ? -1 : 1)).map((e) => ({ month: e.month, charges: r2(e.charges), refunds: r2(e.refunds), cost: r2(e.charges - e.refunds), n: e.n }));
    const cost12 = r2(monthly.reduce((a2, e) => a2 + e.cost, 0));
    const withdrawn = r2(sum(saques));
    const ev2 = [...pixFees, ...saques, ...pixRefunds.map((t) => ({ ...t, amount: -t.amount }))].sort((x, y) => Math.abs(y.amount) - Math.abs(x.amount)).slice(0, 8).map((t) => ({ descr: t.descr, amount: t.amount, date: t.date || null }));
    add('juros-iof-saque', f >= 100 ? 'critical' : 'warning', `Juros, IOF e saque no crédito: ${brl(f)} em encargos${monthly.length ? ` (${brl(cost12)} em 12 meses)` : ''}`,
      `Saque ou PIX no cartão de crédito gera juros e IOF desde o primeiro dia${saques.length ? `; valor sacado no mês: ${brl(withdrawn)}` : ''}. Encargos do mês: ${brl(f)}${pixRefunds.length ? ` (já descontadas as devoluções de juros: ${brl(sum(pixRefunds))})` : ''}.${monthly.length ? ` Custo do Pix/saque no crédito nos últimos 12 meses (valores dos lançamentos, sem estimativa): ${brl(cost12)}.` : ''}`,
      f, 0, ev2, 'Débito ou saldo em conta evitam esses encargos; saque/PIX no crédito os cobra desde o primeiro dia.',
      { yearlyBasis: 'nenhuma', exact: true, pix: { month: ctx.month || null, cost: pixMonth, charges: sum(pixFees), refunds: sum(pixRefunds), withdrawn, cost12, monthly, note: 'Inclui só JUROS/IOF SAQUE PIX menos DEVOLUCAO JUROS. O Pix parcelado do Mercado Pago não entra: os juros já vêm dentro das parcelas.' } });
  }
  const ext = spent.filter(isExt);
  if (real && ext.length) add('iof-exterior', 'info', `IOF de compra no exterior: ${brl(sum(ext))} neste mês`, 'Compras em moeda estrangeira ou em sites do exterior geram IOF cobrado na fatura. É só um aviso: não é erro nem cobrança indevida.', 0, 0, ev(ext), 'Se quiser reduzir, dá para avaliar se a compra precisa ser feita em dólar.', { yearlyBasis: 'nenhuma' });

  // 6. Empréstimo de limite convertido
  const loanRows = tx.filter((t) => t.kind === 'despesa' && /LIMITE CONVERTIDO/.test(L.norm(t.descr)));
  const loans = (ctx.contracts || []).filter((c) => c.loan);
  if (loanRows.length || loans.some((c) => c.remaining)) {
    const monthly = sum(loanRows); const left = M.sumReais(loans, (c) => c.remainingValue); const parcels = loans.reduce((a, c) => a + c.remaining, 0);
    const yearly = r2(monthly + loans.reduce((a, c) => a + c.amount * Math.min(11, c.remaining), 0));
    add('emprestimo-limite', 'warning', `Limite convertido em empréstimo: ${brl(monthly)} neste mês`, `Compras como "Limite convertido" costumam indicar conversão de limite em saldo, que é um empréstimo com juros. ${left > 0 ? `Ainda restam ${brl(left)} em ${parcels} parcela(s) já contratadas.` : 'Nenhuma parcela futura contratada além das deste mês.'}`, monthly, yearly, ev(loanRows), 'No app do banco dá para conferir as parcelas, os juros e o valor para quitar; se quiser, informe aqui o que encontrar.', { yearlyBasis: 'restante' });
  }

  // 6b. Empréstimos com débito em conta (parcela contratada, não é projeção)
  for (const ln of ctx.loans || []) {
    if (!ln.active || !ln.openCount || ctx.month < ln.first_due.slice(0, 7) || ctx.month > ln.last_due.slice(0, 7)) continue;
    const monthly = ln.installment; const yearly = monthly * Math.min(12, ln.openCount);
    const peso = ctx.hasIncome && income > 0 ? (monthly / income) * 100 : null;
    const clause = /cláusula 5/i.test(ln.note || '') ? ' O contrato prevê redução proporcional dos juros na antecipação (cláusula 5); o valor de quitação deve ser consultado no app da instituição.' : '';
    add(`emprestimo-${ln.id}`, peso !== null && peso >= 20 ? 'warning' : 'info', `${ln.name}: ${brl(monthly)}/mês até ${ln.last_due.slice(5, 7)}/${ln.last_due.slice(0, 4)}`,
      `Faltam ${ln.openCount} parcela(s), ${brl(ln.aPagar)} a pagar. Juros totais do contrato: ${brl(ln.jurosTotais)}${ln.monthly_rate != null ? ` (taxa de ${String(ln.monthly_rate).replace('.', ',')}% ao mês` + (ln.cet_year != null ? `, CET ${String(ln.cet_year).replace('.', ',')}% ao ano)` : ')') : ''}.`
      + (peso !== null ? ` A parcela pesa ${Math.round(peso * 10) / 10}% da receita.` : ' Sem receita cadastrada, o peso na renda não foi calculado.')
      + (ln.saldoDevedorEstimado != null ? ` Saldo devedor estimado: ${brl(ln.saldoDevedorEstimado)} (estimativa).` : '') + clause,
      monthly, yearly, [{ descr: 'Parcelas em aberto', amount: ln.aPagar, date: ln.nextDue ? ln.nextDue.due_date : null }, { descr: 'Juros totais do contrato', amount: ln.jurosTotais, date: null }], 'Os vencimentos e valores podem ser confirmados no app da instituição.', { yearlyBasis: 'restante' });
    if (ln.conferirCount) add(`emprestimo-conferir-${ln.id}`, 'info', `${ln.name}: ${ln.conferirCount} parcela(s) vencida(s) sem marcação`, 'Parcelas com vencimento passado que não foram marcadas como pagas. Isto não significa atraso: confira no app da instituição e marque a parcela.', 0, 0, [], 'As parcelas pagas podem ser marcadas na tela de empréstimos.', { yearlyBasis: 'nenhuma' });
  }

  // 7. Parcelas já assumidas (exceto empréstimo, que tem regra própria). É compromisso já contratado, não excesso: sempre informativo.
  const cts = (ctx.contracts || []).filter((c) => !c.loan && (c.current || c.remaining));
  const instRows = tx.filter((t) => t.kind === 'despesa' && t.inst_total > 1 && !/LIMITE CONVERTIDO/.test(L.norm(t.descr)));
  if (cts.length && instRows.length) {
    const monthly = sum(instRows); const left = M.sumReais(cts, (c) => c.remainingValue);
    add('parcelas', 'info', `Parcelas já assumidas: ${brl(monthly)} neste mês`, `${cts.length} parcelamento(s) ativos. É um compromisso já assumido, não um excesso: ainda restam ${brl(left)} a pagar nos próximos meses (inclui parcelas projetadas) e cada parcelamento termina na última parcela.`, monthly, left,
      cts.slice(0, 6).map((c) => ({ descr: `${c.name} (${c.current || '-'}/${c.total})`, amount: c.amount, date: null })), 'Esses valores já estão contratados; quem pesa nas próximas faturas pode ser visto na página Parcelas, e novos parcelamentos entram por cima deles.', { yearlyBasis: 'restante' });
  }

  // 8. Cobrança possivelmente duplicada: só pede verificação (pode ser legítimo). Sem impacto, para não virar "dinheiro perdido".
  const dup = {};
  for (const t of spent) { const k = [t.card_id, L.norm(t.merchant), t.date, t.amount].join('|'); (dup[k] = dup[k] || []).push(t); }
  const dups = Object.values(dup).filter((g) => g.length >= 2);
  if (real && dups.length) {
    const extra = r2(dups.reduce((a, g) => a + (g.length - 1) * g[0].amount, 0));
    add('duplicada', 'info', `${dups.length === 1 ? 'Possível cobrança repetida' : 'Possíveis cobranças repetidas'}: ${brl(dups[0][0].amount)} em ${dups[0][0].merchant}${dups.length > 1 ? ` e mais ${dups.length - 1}` : ''} (${brl(extra)} em jogo)`, 'Mesma loja, mesmo dia e mesmo valor aparecem mais de uma vez. Pode ser legítimo (duas compras iguais); a fatura mostra se houve cobrança em duplicidade.', 0, 0, ev(dups.flat()), 'No app do banco dá para conferir; se a cobrança não for reconhecida, existe a opção de contestar.', { yearlyBasis: 'nenhuma' });
  }

  // 9. Gastos formiga
  const ants = spent.filter((t) => t.amount <= 30 && !(t.inst_total > 1) && !['Taxas e juros', 'Assinaturas', 'Assinaturas e digital', 'Serviços digitais avulsos'].includes(t.category));
  if (real && ants.length >= 5) {
    const s = sum(ants); const by = {}; for (const t of ants) { const b = by[t.merchant] = by[t.merchant] || { a: 0, n: 0 }; b.a += M.toCents(t.amount); b.n++; }
    add('formiga', 'info', `Gastos pequenos somam ${brl(s)} em ${ants.length} compras`, `Compras de até R$ 30,00 passam despercebidas, mas somam ${brl(s)} no mês (${brl(s * 12)} em 12 meses, se repetir todo mês).`, s, s * 12,
      Object.entries(by).map(([d, b]) => ({ descr: `${d} (${b.n}x)`, amount: M.fromCents(b.a), date: null })).sort((a, b) => b.amount - a.amount).slice(0, 5), 'Dá para olhar quais se repetem e decidir quais valem a pena.');
  }

  // 10. Concentração por cartão e 11. limite
  const cards = (ctx.byCard || []).filter((c) => c.total > 0 && c.realInvoice);
  const tot = M.sumReais(cards, (c) => c.total);
  if (real && cards.length >= 2 && tot > 0) {
    const top = cards.slice().sort((a, b) => b.total - a.total)[0]; const share = (top.total / tot) * 100;
    if (share >= 70) add('concentracao-cartao', 'info', `${Math.round(share)}% do gasto está em um cartão (${top.name})`, `${top.name} concentra ${brl(top.total)} de ${brl(tot)} nas faturas do mês.`, 0, 0, cards.map((c) => ({ descr: c.name, amount: c.total, date: c.dueDate || null })), 'O vencimento e o limite desse cartão são os pontos a acompanhar.', { yearlyBasis: 'nenhuma' });
  }
  // Limite por pool (grupo compartilhado ou cartão sem grupo): um alerta por pool, nunca um por cartão do grupo.
  for (const p of ctx.limits || []) {
    if (!(p.limit > 0)) continue;
    const when = p.usedBasis === 'informado' && p.reportedAt ? ` (posição de ${p.reportedAt.split('-').reverse().join('/')})` : ' (estimado pelas faturas e parcelas conhecidas)';
    if (p.usedPct > 70) {
      const exc = Math.max(0, p.usedValue - 0.7 * p.limit);
      add(p.kind === 'group' ? `limite-${p.key}` : `limite-${p.id}`, p.usedPct >= 90 ? 'critical' : 'warning', `${p.name}: ${Math.round(p.usedPct)}% do limite usado`,
        `Usado ${brl(p.usedValue)} de ${brl(p.limit)}${when}.${p.kind === 'group' ? ` Limite compartilhado por ${p.cards.map((c) => c.name).join(', ')}.` : ''}${p.external ? ` O usado inclui ${brl(p.external.value)} de ${p.external.note.toLowerCase()} (informado por você; não entra nos gastos, no fluxo nem nas dívidas).` : ''}`, exc, exc,
        [{ descr: `${p.name} (${p.usedBasis})`, amount: p.usedValue, date: p.reportedAt || null }], 'Novas compras nesse limite diminuem a folga até a fatura baixar.', { yearlyBasis: 'nenhuma' });
    }
    // Conciliação: usado informado x faturas abertas + parcelas futuras que aparecem nos extratos. Só hipóteses; nada disso é dívida nem entra no fluxo.
    const rc = p.reconciliation;
    if (rc && rc.status === 'faltam-extratos') {
      add(`limite-conciliacao-${p.key}`, 'warning', `${brl(rc.diff)} do limite ${p.name} não aparecem nos extratos enviados`,
        `O usado informado${when} é ${brl(p.usedValue)}, mas o que aparece nos extratos soma ${brl(p.known.total)} (${p.known.items.map((i) => `${i.label.toLowerCase()} ${brl(i.value)}`).join(' + ')}). Diferença: ${brl(rc.diff)} (tolerância ${brl(rc.tolerance)}). `
        + 'Possíveis causas (hipóteses, não confirmadas): compras feitas depois do fechamento da fatura, parcelas de compras antigas que não aparecem nos extratos, ou outros usos do limite. Isto não é uma dívida confirmada e não entra no fluxo de caixa. '
        + `Para conferir, envie a "Próxima fatura" dos cartões do grupo${p.kind === 'group' ? ` (${p.cards.map((c) => c.name).join(', ')})` : ''}.`, 0, 0,
        [{ descr: 'Usado informado', amount: p.usedReported ?? p.usedValue, date: p.reportedAt || null }, ...p.known.items.map((i) => ({ descr: i.label, amount: i.value, date: null })), { descr: 'Diferença não explicada', amount: rc.diff, date: null }],
        'Enviar a "Próxima fatura" dos cartões deste limite ajuda a conferir compras feitas depois do fechamento.', { yearlyBasis: 'nenhuma' });
    } else if (rc && rc.status === 'nova-posicao') {
      add(`limite-externo-${p.key}`, 'info', `${p.name}: nova posição do limite, confira a parte da conta conjunta`,
        `O usado informado mudou para ${brl(p.usedValue)}${when}, mas o valor de ${p.external.note.toLowerCase()} (${brl(p.external.value)}) foi calculado com o usado de ${brl(p.external.calculatedWith)}. Seus cartões somam ${brl(p.known.total)} nos extratos. `
        + 'Edite o grupo e confirme o recálculo, ou ajuste o valor à mão. Nada disso é dívida e não entra no fluxo de caixa.', 0, 0,
        [{ descr: 'Usado informado agora', amount: p.usedValue, date: p.reportedAt || null }, { descr: `${p.external.note} (valor guardado)`, amount: p.external.value, date: null }, { descr: 'Seus cartões (extratos)', amount: p.known.total, date: null }], 'No grupo do limite dá para confirmar o recálculo da conta conjunta.', { yearlyBasis: 'nenhuma' });
    } else if (rc && rc.status === 'extratos-maiores') {
      add(`limite-conciliacao-${p.key}`, 'info', `${p.name}: os extratos somam ${brl(-rc.diff)} a mais que o usado informado`, `Faturas e parcelas conhecidas somam ${brl(p.known.total)} contra ${brl(p.usedValue)} informados. A posição informada pode estar desatualizada; atualizar o usado do limite resolve a diferença.`, 0, 0, [], 'Atualizar o usado informado do limite resolve a diferença.', { yearlyBasis: 'nenhuma' });
    }
  }

  // 12. Aumento vs mês anterior: só entre cartões com fatura real nos dois meses
  if (real && ctx.prevMonth) {
    const prev = new Map((ctx.prevByCard || []).filter((c) => c.realInvoice && !c.open).map((c) => [c.id, c]));
    const both = (ctx.byCard || []).filter((c) => c.realInvoice && !c.open && prev.has(c.id));
    const cur = M.sumReais(both, (c) => c.total), old = M.sumReais(both, (c) => prev.get(c.id).total); const diff = M.addReais(cur, -old);
    if (both.length && old > 0 && diff >= 100 && diff / old >= 0.15) {
      add('aumento', 'warning', `Faturas ${brl(diff)} maiores que no mês anterior (+${Math.round((diff / old) * 100)}%)`, `Nos cartões com fatura real nos dois meses: ${brl(old)} em ${ctx.prevMonth} contra ${brl(cur)} agora. Se mantido todo mês, são ${brl(diff * 12)} a mais por ano.`, diff, diff * 12,
        both.map((c) => ({ descr: c.name, amount: r2(c.total - prev.get(c.id).total), date: c.dueDate || null })).filter((e) => e.amount > 0), 'Comparar os lançamentos dos dois meses mostra o que mudou.');
    }
  }

  // 13. Sinal positivo
  if (real && ctx.hasIncome && pct !== null && pct < 60 && !out.some((i) => i.severity === 'critical' || i.severity === 'warning')) {
    add('sob-controle', 'good', 'Gastos sob controle neste mês', `Cartões + conta conjunta usam ${Math.round(pct)}% da receita.${nota}`, 0, 0, [], 'Nada a ajustar por enquanto.', { yearlyBasis: 'nenhuma' });
  }

  return rankInsights(out);
}

module.exports = { buildInsights, rankInsights, brl };
