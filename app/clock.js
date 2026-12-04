'use strict';
// Relógio único do servidor. Só os testes (ou TEST_TODAY junto com DB_PATH) podem injetar "hoje"; em uso normal vale a data do sistema.
const pad = (n) => String(n).padStart(2, '0');
let fixed = null;
function setToday(v) {
  if (v === null || v === undefined || v === '') { fixed = null; return null; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new Error(`TEST_TODAY inválido: ${v} (use AAAA-MM-DD)`);
  fixed = String(v); return fixed;
}
const todayISO = () => { if (fixed) return fixed; const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const nowMonth = () => todayISO().slice(0, 7);
const isFixed = () => fixed !== null;
module.exports = { setToday, todayISO, nowMonth, isFixed };
