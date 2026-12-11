'use strict';
// Fatura FECHADA com linhas faltando: o total oficial do arquivo (BALAMT do OFX; "Total a pagar" do PDF do Mercado Pago, guardados em imports.balance, negativo = a pagar)
// fica MAIOR que a soma das linhas importadas (compras − estornos do cartão naquele mês de fatura). A diferença é gasto que o extrato não detalhou.
//  - Só dispara quando o oficial passa da soma em mais de R$ 1,00 (centavos de arredondamento, ex.: Nubank 0,02, não contam).
//  - O contrário (linhas > oficial) NÃO é aviso: o OFX do Ourocard lista parcelas futuras (datas do mês seguinte em diante) que o saldo da fatura não inclui.
//  - Pagamentos da fatura anterior (kind 'pagamento') ficam fora da soma; linhas ignoradas continuam valendo (estão no arquivo).
//  - Só avisa e alimenta a estimativa "Se mantiver o padrão" (pattern.js). Nenhum total de fatura, fluxo ou gasto do app muda.
const L = require('./lib');

const MIN_GAP_C = 100; // centavos: só diferença acima de R$ 1,00
const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100);
const reais = (c) => Math.round(c) / 100;
const mlabel = (m) => `${m.slice(5)}/${m.slice(0, 4)}`;
const brl = (n) => 'R$ ' + n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');

// [{ card_id, card, month, file, lines, official, diff, message }] ordenado por cartão e mês
function compute(db) {
  const imps = db.prepare('SELECT file,balance,card_id,month,at FROM imports WHERE open=0 AND balance IS NOT NULL AND card_id IS NOT NULL AND month IS NOT NULL AND ' + L.OK_MONTH_SQL + ' ORDER BY at, file').all();
  const last = new Map(); for (const i of imps) last.set(`${i.card_id}|${i.month}`, i); // mais de um arquivo no mesmo mês: vale o importado por último
  const names = new Map(db.prepare('SELECT id,name FROM cards').all().map((c) => [c.id, c.name]));
  const sums = new Map();
  for (const r of db.prepare("SELECT card_id,month,kind,amount FROM tx WHERE kind IN ('despesa','estorno') AND projected=0 AND manual=0 AND card_id IS NOT NULL AND NOT (ignored=1 AND note LIKE 'duplicata%') AND " + L.OK_MONTH_SQL).all()) {
    const k = `${r.card_id}|${r.month}`; sums.set(k, (sums.get(k) || 0) + (r.kind === 'estorno' ? -cents(r.amount) : cents(r.amount)));
  }
  const out = [];
  for (const [k, i] of last) {
    const linesC = sums.get(k) || 0; const officialC = -cents(i.balance); const gapC = officialC - linesC;
    if (gapC <= MIN_GAP_C) continue;
    const card = names.get(i.card_id) || 'cartão';
    out.push({ card_id: i.card_id, card, month: i.month, file: i.file, lines: reais(linesC), official: reais(officialC), diff: reais(gapC),
      message: `Fatura incompleta: ${card}, ${mlabel(i.month)}. O total oficial (${brl(reais(officialC))}) é maior que a soma das linhas importadas (${brl(reais(linesC))}); faltam ${brl(reais(gapC))} que o arquivo não detalhou. Os totais do app usam só as linhas; a estimativa "Se mantiver o padrão" usa o total oficial.` });
  }
  return out.sort((a, b) => a.card_id - b.card_id || (a.month < b.month ? -1 : 1));
}
const warnings = (db) => compute(db).map((g) => ({ type: 'fatura_incompleta', card_id: g.card_id, card: g.card, month: g.month, file: g.file, lines: g.lines, official: g.official, diff: g.diff, message: g.message }));
// Map `${card_id}|${month}` -> diferença em centavos (para a estimativa)
const gapCents = (db) => new Map(compute(db).map((g) => [`${g.card_id}|${g.month}`, cents(g.diff)]));

// Diagnóstico da composição (G4), só leitura: compara grandezas equivalentes. O saldo oficial já desconta os pagamentos feitos ATÉ a data do saldo,
// então o esperado é (compras − estornos) − pagamentos aplicados até essa data. Categorias:
//   confere      oficial = linhas (±R$ 1)
//   explicada    oficial = linhas − pagamentos já embutidos no saldo (adiantamento); nada a fazer, o restante do app usa linhas − pagamentos
//   nao_explicada sobra diferença: o app NÃO inventa compra nem ajuste; mostra as causas possíveis para conferência
// Linhas faltantes só são afirmadas pelo aviso `compute` (oficial maior que as linhas), que continua igual.
const isoOf = (d) => (/^\d{8}$/.test(String(d || '')) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? d : null));
function diagnose(db, { cardId = null, month = null } = {}) {
  const imps = db.prepare('SELECT file,balance,balance_date,due_date,card_id,month,at FROM imports WHERE open=0 AND balance IS NOT NULL AND card_id IS NOT NULL AND month IS NOT NULL AND ' + L.OK_MONTH_SQL + ' ORDER BY at, file').all();
  const last = new Map(); for (const i of imps) if ((cardId == null || i.card_id === cardId) && (!month || i.month === month)) last.set(`${i.card_id}|${i.month}`, i);
  const out = [];
  for (const [k, i] of last) {
    const linesC = db.prepare("SELECT kind,amount FROM tx WHERE card_id=? AND month=? AND kind IN ('despesa','estorno') AND projected=0 AND manual=0 AND NOT (ignored=1 AND note LIKE 'duplicata%')").all(i.card_id, i.month).reduce((a, r) => a + (r.kind === 'estorno' ? -cents(r.amount) : cents(r.amount)), 0);
    const asOf = isoOf(i.balance_date) || i.due_date || null;
    const pays = db.prepare("SELECT amount_cents,date FROM invoice_payments WHERE status='aplicado' AND card_id=? AND invoice_month=?").all(i.card_id, i.month);
    const beforeC = pays.filter((p) => !asOf || p.date <= asOf).reduce((a, p) => a + p.amount_cents, 0);
    const officialC = -cents(i.balance); let expectedC = linesC - beforeC; let restC = officialC - expectedC;
    let category, causes = [];
    // oficial já BRUTO (= linhas): o pagamento antecipado não é divergência; a base esperada é a das linhas e nada fica "sem explicação"
    if (Math.abs(officialC - linesC) <= MIN_GAP_C) { category = 'confere'; expectedC = linesC; restC = officialC - linesC; }
    else if (beforeC > 0 && Math.abs(restC) <= MIN_GAP_C) { category = 'explicada'; causes = ['pagamento(s) antecipado(s) já descontado(s) no saldo oficial']; }
    else { category = 'nao_explicada'; causes = restC > 0 ? ['lançamentos não detalhados no arquivo', 'saldo anterior não pago ou encargos'] : ['parcelas futuras listadas no arquivo', 'pagamento ou crédito não registrado no app']; }
    out.push({ card_id: i.card_id, month: i.month, file: i.file, asOf, lines: reais(linesC), official: reais(officialC), paidBefore: reais(beforeC), expected: reais(expectedC), unexplained: reais(restC), category, causes, key: k });
  }
  return out.sort((a, b) => a.card_id - b.card_id || (a.month < b.month ? -1 : 1));
}

module.exports = { compute, warnings, gapCents, diagnose, MIN_GAP_C };
