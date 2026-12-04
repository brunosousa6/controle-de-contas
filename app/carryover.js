'use strict';
// Virada de mês: compromissos de um mês que já passou, mas é POSTERIOR à âncora de saldo e cuja fatura do cartão ainda não chegou (nem fechada nem CSV), continuam valendo.
// Sem isso, no dia 1º o saldo ficava otimista: as parcelas projetadas e as assinaturas previstas de um mês "passado" sumiam antes de a fatura real existir.
// Mês passado ANTERIOR à âncora (histórico) continua sem projeção: é o que evita parcelas fantasmas.
// Sem âncora de saldo não há compromisso a carregar (nada depende do saldo).
function anchorMonth(db) { const r = db.prepare('SELECT MAX(date) d FROM account_balances').get(); return r && r.d ? r.d.slice(0, 7) : null; }
// Último mês com fatura REAL (fechada ou CSV: due_real=1) de cada cartão.
function coverage(db) {
  const m = new Map();
  for (const r of db.prepare('SELECT card_id, MAX(month) m FROM tx WHERE due_real=1 AND projected=0 AND manual=0 AND card_id IS NOT NULL GROUP BY card_id').all()) m.set(r.card_id, r.m);
  return m;
}
// Devolve uma função (cardId, month) => true quando o compromisso daquele mês passado ainda vale.
function pendingPast(db, nowM) {
  const am = anchorMonth(db); if (!am) return () => false;
  const cov = coverage(db);
  return (cardId, month) => cardId != null && month < nowM && month >= am && !(cov.get(cardId) >= month);
}
module.exports = { anchorMonth, coverage, pendingPast };
