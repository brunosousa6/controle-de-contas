// Dados e tabelas do fluxo mensal (o desenho fica em svgcharts.js). Cores dos tokens CSS, validadas nos dois temas.
// Modo "Só conhecido" x "Com previsão" x "Se mantiver o padrão": troca barras, linha, legenda e tabela; a escolha fica guardada neste navegador.
import { S, money, mlabel, esc } from './util.js';
import { FLOW_SERIES, FLOW_FORECAST, FLOW_PATTERN, FLOW_BAND_LABEL, NEED_BALANCE, flowMix, flowView } from './svgcharts.js';

export const SERIES = FLOW_SERIES;
const MODE_KEY = 'fluxoModo';
const MODES = ['conhecido', 'previsao', 'padrao'];
export function getFlowMode() { try { const m = localStorage.getItem(MODE_KEY); return MODES.includes(m) ? m : 'conhecido'; } catch { return 'conhecido'; } }
export function setFlowMode(m) { try { localStorage.setItem(MODE_KEY, MODES.includes(m) ? m : 'conhecido'); } catch { /* sem storage: vale só nesta visita */ } }

// "Próximos 12 meses": a partir do mês corrente (a janela do servidor inclui o histórico, que deixaria as barras sobrepostas).
export function flowRows() {
  const d = S.data; const set = new Set(d.flowWindow.months); const all = d.flow.filter((f) => set.has(f.month)); const now = d.nowMonth || S.nowMonth;
  const fut = now ? all.filter((f) => f.month >= now).slice(0, 12) : [];
  return fut.length ? fut : all.slice(-12);
}
const nz = (v) => v !== null && v !== undefined;
const swatch = (c, extra = '') => `<i style="background:${c}${extra}"></i>`;
const HATCH = ';background:repeating-linear-gradient(45deg,var(--s2) 0 2px,var(--surface) 2px 5px);border:1px solid var(--s2)';

// Legenda com os valores do mês escolhido (texto nos tokens de texto; só o marcador leva a cor da série).
export function flowLegendHTML(row, mode = 'conhecido') {
  const v = flowView(row, mode); const pm = mode === 'previsao', em = mode === 'padrao';
  const val = (s) => (s.key === 'saldo' ? (nz(v.resultado) ? money(v.resultado) : 'cadastre sua receita') : s.key === 'gastos' ? money(row.gastos) : money(row[s.key]));
  const items = SERIES.filter((s) => s.key !== 'saldo').map((s) => `<span>${swatch(s.c)}${s.label}: <b>${val(s)}</b></span>`);
  if (pm) items.push(`<span>${swatch('transparent', HATCH)}${FLOW_FORECAST.label} (estimativa): <b>${money(v.previsao)}</b></span>`);
  if (em) items.push(`<span>${swatch('transparent', HATCH)}${FLOW_PATTERN.label}: <b>${money(v.padrao)}</b></span>`);
  items.push(`<span>${swatch(SERIES.find((s) => s.key === 'saldo').c)}Resultado do mês: <b>${val({ key: 'saldo' })}</b></span>`);
  items.push(`<span><i class="line" style="background:var(--text)"></i>Saldo anterior: <b>${nz(v.ini) ? money(v.ini) : NEED_BALANCE}</b></span>`);
  items.push(`<span><i class="line${em ? ' dashed' : ''}" style="background:var(--text)"></i>Saldo final${em ? ' (estimativa)' : ''}: <b>${nz(v.fin) ? money(v.fin) : NEED_BALANCE}</b></span>`);
  if (em && nz(v.finLo) && nz(v.finHi)) items.push(`<span>${swatch(FLOW_PATTERN.c, ';opacity:.35')}Saldo final, ${FLOW_BAND_LABEL}: <b>${money(v.finLo)} a ${money(v.finHi)}</b></span>`);
  if (em && v.centroFora) items.push(`<span class="muted">A linha central saiu da faixa neste mês, o que não deveria acontecer. Confira os dados.</span>`);
  if (em && nz(row.saldoFinal)) items.push(`<span><i class="line" style="background:var(--text-3)"></i>Só conhecido: <b>${money(row.saldoFinal)}</b></span>`);
  return `<div class="legend" aria-label="Legenda">${items.join('')}</div>`;
}

export function flowTableHTML(rows, mode = 'conhecido') {
  const pm = mode === 'previsao', em = mode === 'padrao';
  const cols = [...SERIES.filter((s) => s.key !== 'saldo').map((s) => s.label), ...(pm ? ['Previsão (estimativa)'] : []), ...(em ? ['Estimativa pelo padrão', 'Faixa provável do saldo final (metade dos cenários)'] : []), 'Resultado do mês', 'Saldo anterior', em ? 'Saldo final (estimativa)' : 'Saldo final'];
  const cell = (label, html) => `<td class="r num" data-l="${esc(label)}">${html}</td>`;
  const need = '<span class="muted">informe o saldo</span>';
  return `<div class="tablewrap"><table class="stack-m"><caption class="sr-only">Fluxo mensal por mês de vencimento da fatura${pm ? ', com previsão' : em ? ', se mantiver o padrão (estimativa)' : ', só o conhecido'}</caption><thead><tr><th>Mês</th>${cols.map((c) => `<th class="r">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((f) => {
    const v = flowView(f, mode);
    return `<tr><td class="first"><b>${mlabel(f.month)}</b>${f.projetado ? ' <span class="pill proj">projetado</span>' : ''}</td>`
      + cell('Receitas', money(f.receitas))
      + cell('Cartões', `${money(f.gastos)}${flowMix(f).length ? `<div class="muted" style="font-size:12px">inclui ${esc(flowMix(f).join(' e '))}</div>` : ''}`)
      + cell('Conta conjunta', `${money(f.conjunta)}${f.conjuntaExtra > 0 ? `<div class="muted" style="font-size:12px">fixa ${money(f.conjuntaFixa)} + extra ${money(f.conjuntaExtra)}</div>` : ''}`)
      + cell('Empréstimos (débito)', money(f.emprestimos))
      + (pm ? cell('Previsão (estimativa)', v.previsao > 0 ? `<span class="pill est">previsão</span> ${money(v.previsao)}` : money(0)) : '')
      + (em ? cell('Estimativa pelo padrão', v.padrao > 0 ? `<span class="pill est">estimativa</span> ${money(v.padrao)}` : money(0)) + cell('Faixa provável do saldo final (metade dos cenários)', nz(v.finLo) && nz(v.finHi) ? `${money(v.finLo)} a ${money(v.finHi)}` : '<span class="muted">—</span>') : '')
      + cell('Resultado do mês', nz(v.resultado) ? money(v.resultado) : '<span class="muted">cadastre sua receita</span>')
      + cell('Saldo anterior', nz(v.ini) ? `${money(v.ini)}${f.saldoParcial ? '<div class="muted" style="font-size:12px" title="' + esc(f.saldoNota || '') + '">saldo do dia da âncora (mês parcial)</div>' : ''}` : need)
      + cell(em ? 'Saldo final (estimativa)' : 'Saldo final', nz(v.fin) ? money(v.fin) : need)
      + '</tr>';
  }).join('')}</tbody></table></div>`;
}
