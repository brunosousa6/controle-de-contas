'use strict';
// Dinheiro em centavos inteiros (Fase 1, 3.4). Convenção do núcleo financeiro:
//  - variável/campo `xxxC` ou `cents` = centavos INTEIROS; `reais` = número com no máximo 2 decimais (contrato da API e colunas REAL atuais). Nunca misturar na mesma variável.
//  - acumular SEMPRE em centavos (sumCents/sumReais) e converter na fronteira (fromCents) ao devolver à API ou ao banco.
//  - taxas (%), quantidades e fatores NÃO são dinheiro: ficam fora deste módulo (ver RATE_COLUMNS).
// Política de arredondamento (toCents): metade se afasta do zero no 3º decimal (1,005 -> 1,01; -1,005 -> -1,01), em magnitude, com proteção contra
// ruído binário de ponto flutuante (o produto |v|*100 é normalizado a 15 dígitos significativos antes de arredondar; 1,005*100 = 100,49999999999999 vira 100,5 -> 101).
// Valor não finito (null, '', NaN, Infinity) vira NaN (propaga, como acontecia com a soma em ponto flutuante); nunca vira 0 em silêncio.
// Sem dependências: seguro de carregar de qualquer módulo.

const toCents = (v) => {
  const x = typeof v === 'number' ? v : (v === null || v === undefined || v === '' ? NaN : Number(v));
  if (!Number.isFinite(x)) return NaN;
  const c = Math.round(Number((Math.abs(x) * 100).toPrecision(15)));
  return c === 0 ? 0 : (x < 0 ? -c : c);
};
// `+ 0` elimina o -0 (assert.deepStrictEqual e JSON diferenciam -0 de 0).
const fromCents = (c) => Math.round(c) / 100 + 0;
const round2 = (v) => fromCents(toCents(v));
// Soma em centavos inteiros. `get` devolve REAIS de cada item (padrão: o próprio item); o resultado é em CENTAVOS.
const sumCents = (list, get = (x) => x) => { let s = 0; for (const x of list) s += toCents(get(x)); return s; };
// Mesma soma, devolvida em reais (fronteira com a API).
const sumReais = (list, get = (x) => x) => fromCents(sumCents(list, get));
// a + b + ... em reais, calculado em centavos.
const addReais = (...v) => fromCents(v.reduce((s, x) => s + toCents(x), 0));
// Divide `totalC` centavos em `n` parcelas inteiras: as n-1 primeiras valem trunc(total/n) e a ÚLTIMA absorve o resto (100,00/3 -> 33,33 + 33,33 + 33,34). A soma fecha sempre.
function splitCents(totalC, n) {
  if (!Number.isInteger(totalC) || !Number.isInteger(n) || n < 1) throw new RangeError('splitCents: total em centavos inteiros e n >= 1');
  const base = Math.trunc(totalC / n); const out = Array(n).fill(base);
  out[n - 1] = totalC - base * (n - 1); return out;
}
// Quão longe de 2 casas exatas está um valor (em centavos): 0 = exato; > 1e-6 é "ruído" (o auditor e a migração usam o mesmo critério).
const NOISE_EPS = 1e-6;
const centsNoise = (v) => { const x = Number(v) * 100; return Math.abs(x - Math.round(x)); };
const isNoisy = (v) => typeof v === 'number' && Number.isFinite(v) && centsNoise(v) > NOISE_EPS;

// Inventário das colunas monetárias (tipo REAL hoje). Fonte única do auditor, do dry-run da migração e do teste que confere o esquema.
const MONEY_COLUMNS = {
  tx: ['amount'], incomes: ['amount', 'to_joint'], imports: ['balance'], cards: ['limit_value', 'used_reported'],
  loans: ['principal', 'installment', 'contract_total', 'released', 'iof'], loan_payments: ['amount'], account_balances: ['balance', 'prev_balance'],
  auto_marks: ['row_amount', 'diff'], limit_groups: ['limit_value', 'used_reported', 'external_used', 'external_ref'], recurrences: ['amount'],
  forecasts: ['amount', 'suggested'], import_reviews: ['balance'], recon_items: ['row_amount', 'diff'],
};
// Colunas REAL que NÃO são dinheiro (taxas em %): precisão própria, fora da conversão.
const RATE_COLUMNS = { loans: ['monthly_rate', 'cet_year', 'annual_rate'] };
// Dinheiro fora de colunas REAL: valores em TEXT (settings) e JSON embutido; tratados na fronteira, não migram de tipo.
const MONEY_SETTINGS = ['conj_total', 'conj_invest'];

module.exports = { toCents, fromCents, round2, sumCents, sumReais, addReais, splitCents, centsNoise, isNoisy, NOISE_EPS, MONEY_COLUMNS, RATE_COLUMNS, MONEY_SETTINGS };
