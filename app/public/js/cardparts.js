// Peças compartilhadas de cartão: situação da fatura e limite (pool compartilhado conta uma vez).
import { esc, money, pctFmt, fdate, fshort } from './util.js';

// Selo verde "paga em dd/mm" (fatura baixada: à mão ou pelo extrato) ao lado da situação da fatura.
const paidBadge = (c) => (c.paid && c.paid.date ? ` <span class="badge good" title="${c.paid.auto ? 'Baixa automática pelo extrato da conta' : 'Marcada como paga'} em ${esc(fdate(c.paid.date))}">paga em ${esc(fshort(c.paid.date))}</span>` : '');
export const invoiceBadge = (c) => baseBadge(c) + paidBadge(c);
function baseBadge(c) {
  switch (c.invoiceStatus) {
    case 'aberta': return '<span class="badge warn" title="Fatura ainda aberta: pode receber compras até o fechamento. Não compare com outros meses.">aberta / parcial</span>';
    case 'fechada': return c.total < 0 ? '<span class="badge good" title="Saldo credor: você não deve nada nesta fatura.">fechada · crédito</span>' : '<span class="badge good">fechada</span>';
    case 'projetada': return '<span class="badge warn" title="Só parcelas já contratadas; a fatura ainda não foi importada.">só projeção</span>';
    default: return '<span class="badge">sem fatura importada</span>';
  }
}
// Sinal preservado: total negativo = CRÉDITO (nunca valor a pagar).
export const invoiceTotalText = (c) => (c.invoiceStatus === 'sem-dados' ? 'sem fatura importada' : c.total < 0 ? `Crédito de ${money(-c.total)}` : money(c.total));
// Crédito disponível do cartão (saldo credor da última fatura fechada ainda não consumido por faturas seguintes). Texto, nunca só cor.
export function creditHTML(credit, { full = true } = {}) {
  if (!credit || !(credit.available > 0)) return '';
  const d = credit.balanceDate ? fdate(credit.balanceDate) : '';
  return `<span class="credit-note"><span class="pill good">Crédito de ${esc(money(credit.available))} disponível</span>${full ? ` <small class="muted">${esc(credit.origin)} · dado de ${esc(d)} · confira no app do banco. Abate só a próxima fatura deste cartão; não é receita nem dinheiro em conta.</small>` : ''}</span>`;
}

// Linha de limite. pool = limitPool (mini) ou pool completo. O percentual é usado informado / limite, com a data da posição; sem informado, o conhecido e rotulado "estimado".
export function poolText(p) {
  if (!p || !p.limit) return '';
  const basis = p.usedBasis === 'informado' ? `usado informado em ${fdate(p.reportedAt)}` : 'usado estimado pelas faturas e parcelas conhecidas';
  return `${pctFmt(p.usedPct, 1)} do limite (${money(p.usedValue)} de ${money(p.limit)}) · livre ${money(p.free)} · ${basis}`;
}
export function meterHTML(p) {
  if (!p || !p.limit) return '';
  return `<div class="meter" role="img" aria-label="${esc(pctFmt(p.usedPct, 1))} do limite usado"><i class="${p.usedPct >= 90 ? 'hot' : ''}" style="width:${Math.min(100, Math.max(1, p.usedPct))}%"></i></div>`;
}
