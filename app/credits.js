'use strict';
// Crédito de cartão: fatura FECHADA com saldo credor (BALAMT positivo no OFX; negativo = deve, positivo = crédito).
// Regra geral, sem nome de cartão:
//  - vale o crédito da ÚLTIMA fatura fechada do cartão (imports.open=0 e saldo informado); "Próxima Fatura" aberta/zerada (-0.00) não prova nada e é ignorada;
//  - abate as faturas seguintes do MESMO cartão, mês a mês, até o limite de cada uma: max(0, compras − crédito); o resto transporta;
//  - nunca vira receita nem dinheiro em conta, não abate outro cartão e não entra na sobra além do que abate da própria fatura;
//  - o que sobra é o "crédito disponível", com a data do saldo e o aviso de conferir no app do banco;
//  - pagamento de fatura (kind 'pagamento') não é crédito: só o saldo da fatura conta, então estorno já líquido no saldo não é abatido duas vezes.
const L = require('./lib');
const M = require('./money');

const r2 = M.round2;
const isoOf = (d) => (/^\d{8}$/.test(String(d || '')) && d !== '00000000' ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? d : null));

function originOf(db, cardId, month) {
  const rows = db.prepare("SELECT descr FROM tx WHERE card_id=? AND month=? AND kind='estorno' AND ignored=0 ORDER BY date").all(cardId, month);
  if (!rows.length) return 'saldo credor da fatura';
  const names = [...new Set(rows.map((r) => (/ANUIDADE/.test(L.norm(r.descr)) ? 'estorno da anuidade' : `estorno: ${String(r.descr).replace(/\s+/g, ' ').replace(/\s+BR$/, '').trim().slice(0, 40)}`)))];
  return names.slice(0, 2).join(' e ');
}

// totals: Map `${card_id}|${AAAA-MM}` -> total (despesas − estornos, reais + projetadas + previstas) das faturas seguintes. Devolve Map cardId -> crédito (ou ausente).
function compute(db, { totals = new Map(), horizon = null } = {}) {
  const out = new Map();
  const last = new Map();
  for (const r of db.prepare('SELECT file,balance,balance_date,card_id,month,due_date FROM imports WHERE open=0 AND balance IS NOT NULL AND card_id IS NOT NULL').all()) {
    const cur = last.get(r.card_id);
    if (!cur || r.month > cur.month || (r.month === cur.month && String(r.due_date || '') > String(cur.due_date || ''))) last.set(r.card_id, r);
  }
  for (const [cardId, inv] of last) {
    if (!(inv.balance > 0)) continue; // saldo devedor ou zero: nada de crédito (Jan/26, pagamento com saldo -0.00)
    let restC = M.toCents(inv.balance); const used = []; // tudo em centavos inteiros; reais só na saída
    const months = [...new Set([...totals.keys()].filter((k) => k.startsWith(`${cardId}|`)).map((k) => k.split('|')[1]).filter((m) => m > inv.month))].sort();
    for (const m of months) {
      if (horizon && m > horizon) break;
      const tC = M.toCents(totals.get(`${cardId}|${m}`) || 0); const takeC = Math.min(restC, Math.max(0, tC));
      if (takeC > 0) { used.push({ month: m, used: M.fromCents(takeC), invoice: M.fromCents(tC) }); restC -= takeC; }
      if (restC <= 0) break;
    }
    const date = isoOf(inv.balance_date) || inv.due_date || null;
    out.set(cardId, {
      available: M.fromCents(restC), original: r2(inv.balance), invoiceMonth: inv.month, dueDate: inv.due_date || null, balanceDate: date, file: inv.file, origin: originOf(db, cardId, inv.month),
      used, usedTotal: M.sumReais(used, (u) => u.used),
      note: `Dado da fatura de ${inv.month.slice(5)}/${inv.month.slice(0, 4)}${date ? ` (saldo de ${date.split('-').reverse().join('/')})` : ''}. Confira no app do banco. O crédito abate só a próxima fatura deste cartão; não é receita nem dinheiro em conta.`,
    });
  }
  return out;
}
const usedFor = (map, cardId, month) => { const c = map.get(cardId); const u = c && c.used.find((x) => x.month === month); return u ? u.used : 0; };

module.exports = { compute, usedFor };
