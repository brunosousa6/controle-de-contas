// Regras de data e valor das receitas (sem DOM: roda no navegador e nos testes do Node). Espelha lib.incomeDate do servidor.
const pad = (n) => String(n).padStart(2, '0');
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

// Receita recorrente em sábado/domingo com regra 'prev_business' é antecipada para a sexta (só fim de semana; sem feriados).
export function incomeDate(month, day, rule) {
  const [y, m] = month.split('-').map(Number); const d = Math.min(Math.max(1, day || 1), daysIn(y, m));
  const nominal = `${y}-${pad(m)}-${pad(d)}`; const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const back = rule === 'prev_business' ? (wd === 6 ? 1 : wd === 0 ? 2 : 0) : 0;
  if (!back) return { nominal, effective: nominal, moved: false, weekday: WD[wd], effWeekday: WD[wd] };
  const e = new Date(Date.UTC(y, m - 1, d - back));
  return { nominal, effective: `${e.getUTCFullYear()}-${pad(e.getUTCMonth() + 1)}-${pad(e.getUTCDate())}`, moved: true, weekday: WD[wd], effWeekday: WD[e.getUTCDay()] };
}
export const weekdayOf = (iso) => WD[new Date(`${iso}T12:00:00Z`).getUTCDay()];
const br = (iso) => iso.split('-').reverse().join('/');
export const labelDate = (iso) => `${weekdayOf(iso)} ${br(iso)}`;

// "9.450,50" | "9450.5" | "9450,5" -> 9450.5; vazio/ inválido -> NaN
export function parseBRL(s) {
  const t = String(s ?? '').trim().replace(/[^\d,.-]/g, ''); if (!t) return NaN;
  const norm = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : (/^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t);
  return Number(norm);
}
export const fmtBRL = (n) => String(Math.round(n * 100) / 100).replace('.', ',');

// Validação do destino à conta conjunta (receita única): 0 <= destino <= valor.
export function validateJoint(amountStr, jointStr) {
  const amount = parseBRL(amountStr); const raw = String(jointStr ?? '').trim();
  const joint = raw === '' ? 0 : parseBRL(raw);
  if (Number.isNaN(joint) || joint < 0) return { ok: false, error: 'Informe um valor de 0 até o valor da receita.' };
  if (!Number.isNaN(amount) && joint > amount + 0.004) return { ok: false, error: 'O valor para a conta conjunta não pode passar do valor da receita.' };
  return { ok: true, joint, rest: Number.isNaN(amount) ? null : Math.round((amount - joint) * 100) / 100 };
}
// Texto de prévia da data efetiva no formulário/lista.
export function effectiveText(month, day, rule) {
  const d = incomeDate(month, day, rule);
  return d.moved ? `cai em ${labelDate(d.nominal)} e será recebida em ${labelDate(d.effective)}` : `cai em ${labelDate(d.nominal)}`;
}
