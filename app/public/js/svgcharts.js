// Gráficos em SVG inline (sem canvas, sem biblioteca). Cores vêm dos tokens CSS (--s1..--s5, validados nos dois temas), então o tema troca sem redesenhar.
// Alinhamento por construção: barra/ponto e rótulo usam o MESMO x. Todo texto vindo de dados passa por esc(); tooltips usam textContent.
import { esc, money, money0, mlabel, fshort, fdate, pctFmt } from './util.js';
import { KIND_LABEL } from './drill-model.js';
// Composição do total de cartões de um mês, com os rótulos distintos (o total continua o mesmo número).
export const flowMix = (r) => [r.gastosPrevistos > 0 ? `${money(r.gastosPrevistos)} ${KIND_LABEL.predicted}` : '', r.gastosProjetados > 0 ? `${money(r.gastosProjetados)} ${KIND_LABEL.projected}` : ''].filter(Boolean);

export const C = { rec: 'var(--s1)', card: 'var(--s2)', conj: 'var(--s3)', loan: 'var(--s5)', sobra: 'var(--s4)', neg: 'var(--s-neg)', ink: 'var(--text-2)' };
const f1 = (n) => Math.round(n * 10) / 10;
const axisFmt = (v) => { const a = Math.abs(v); const s = v < 0 ? '-' : ''; return a >= 1000 ? `${s}R$ ${(a / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : `${s}R$ ${a.toLocaleString('pt-BR')}`; };
const tipAttr = (o) => `data-tip="${esc(JSON.stringify(o))}"`;

// Valores redondos para o eixo.
export function niceScale(lo, hi, n = 5) {
  if (hi === lo) { hi = lo + 1; }
  const raw = (hi - lo) / n; const p = Math.pow(10, Math.floor(Math.log10(raw))); const m = raw / p;
  const step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
  const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step; const ticks = [];
  for (let v = a; v <= b + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
  return { min: a, max: b, ticks };
}
// Retângulo com cantos arredondados só no topo (extremo do dado). Para barras para baixo, flip=true arredonda a base.
function barPath(x, y, w, h, r = 4, flip = false) {
  if (h <= 0 || w <= 0) return '';
  r = Math.min(r, h, w / 2);
  if (!flip) return `M${f1(x)} ${f1(y + h)}V${f1(y + r)}Q${f1(x)} ${f1(y)} ${f1(x + r)} ${f1(y)}H${f1(x + w - r)}Q${f1(x + w)} ${f1(y)} ${f1(x + w)} ${f1(y + r)}V${f1(y + h)}Z`;
  return `M${f1(x)} ${f1(y)}V${f1(y + h - r)}Q${f1(x)} ${f1(y + h)} ${f1(x + r)} ${f1(y + h)}H${f1(x + w - r)}Q${f1(x + w)} ${f1(y + h)} ${f1(x + w)} ${f1(y + h - r)}V${f1(y)}Z`;
}

// ---------- fluxo mensal: Receitas | Saídas empilhadas (cartões, conjunta, empréstimos, previsão hachurada) | Resultado do mês, lado a lado, com a linha do SALDO acumulado por cima ----------
// Resultado do mês = receitas − saídas do mês (fluxo). Saldo = o que sobra NA CONTA: saldo anterior + resultado do mês = saldo final, transportado de mês em mês a partir do saldo informado.
export const FLOW_SERIES = [
  { key: 'receitas', label: 'Receitas', c: C.rec }, { key: 'gastos', label: 'Cartões', c: C.card }, { key: 'conjunta', label: 'Conta conjunta', c: C.conj },
  { key: 'emprestimos', label: 'Empréstimos (débito)', c: C.loan }, { key: 'saldo', label: 'Resultado do mês', c: C.sobra },
];
export const FLOW_FORECAST = { key: 'previsao', label: 'Previsão', c: C.card };
export const FLOW_LINE = { key: 'saldoFinal', label: 'Saldo final (acumulado)', c: 'var(--text)' };
export const NEED_BALANCE = 'informe o saldo';
export const FLOW_MODES = [['conhecido', 'Só conhecido'], ['previsao', 'Com previsão'], ['padrao', 'Se mantiver o padrão']];
export const FLOW_PATTERN = { key: 'padrao', label: 'Estimativa pelo padrão', c: C.card };
// Visão de um mês do fluxo no modo escolhido. 'conhecido' = só o que já está lançado ou contratado; 'previsao' = conhecido + previsão de gastos (hachurada);
// 'padrao' = conhecido + estimativa pelo padrão de cada cartão (hachurada; saldo tracejado com faixa provável do saldo acumulado). Previsão do usuário e padrão nunca se somam.
export function flowView(r, mode) {
  const p = mode === 'previsao', e = mode === 'padrao';
  return { gastos: r.gastos, previsao: p ? r.previsao || 0 : 0, previsaoCartao: p ? r.previsaoCartao || 0 : 0, previsaoConta: p ? r.previsaoConta || 0 : 0, padrao: e ? r.padrao || 0 : 0,
    finLo: e ? r.saldoFinalPadraoP75 : null, finHi: e ? r.saldoFinalPadraoP25 : null, known: r.saldoFinal, centroFora: e ? !!r.padraoCentroFora : false, // faixa = percentis 25–75 do gasto acumulado: p75 de gasto = saldo mais baixo; p25 = mais alto
    resultado: e ? r.saldoPadrao : p ? r.saldoComPrevisao : r.saldo, ini: e ? r.saldoInicialPadrao : p ? r.saldoInicialComPrevisao : r.saldoInicial, fin: e ? r.saldoFinalPadrao : p ? r.saldoFinalComPrevisao : r.saldoFinal };
}
const nz = (v) => v !== null && v !== undefined;
// Dois painéis alinhados no MESMO eixo de meses, cada um com a sua escala: em cima as barras (receitas | saídas empilhadas | resultado do mês), embaixo o saldo acumulado em conta.
// A zona vermelha só existe onde o saldo é negativo (área entre a linha e o zero, recortada abaixo do zero). Rótulos de valor no 1º, no menor e no último mês.
export const FLOW_BAND_LABEL = 'faixa provável (metade dos cenários)';
export const FLOW_PATTERN_NOTE = 'Estimativa pelo padrão (linha tracejada, ' + FLOW_BAND_LABEL + '); não é lançamento';
export const FLOW_KNOWN_NOTE = 'Só conhecido: não inclui compras novas; o saldo real tende a ser menor';
export function flowSVG(rows, sel, mode = 'conhecido') {
  const W = 1000, ml = 78, mr = 8; const n = rows.length || 1; const slot = (W - ml - mr) / n; const pm = mode === 'previsao', em = mode === 'padrao';
  const T1 = 26, B1 = 250, T2 = 308, B2 = 410, H = 436; // painel das barras: T1..B1; painel do saldo: T2..B2; meses em H-8
  const vs = rows.map((r) => flowView(r, mode));
  const stackTot = (r, v) => (r.gastos || 0) + (r.conjunta || 0) + (r.emprestimos || 0) + v.previsao + v.padrao;
  const lo = Math.min(0, ...vs.map((v) => (nz(v.resultado) ? v.resultado : 0))), hi = Math.max(1, ...rows.map((r, i) => Math.max(r.receitas || 0, stackTot(r, vs[i]))));
  const sc = niceScale(lo, hi, 5); const y = (v) => T1 + (B1 - T1) * (1 - (v - sc.min) / (sc.max - sc.min)); const y0 = y(0);
  const fins = vs.map((v) => (nz(v.fin) ? v.fin : null)); const finV = fins.filter((v) => v !== null);
  const bandV = em ? vs.flatMap((v) => [v.finLo, v.finHi].filter(nz)) : []; const sc2 = niceScale(Math.min(0, ...finV, ...bandV), Math.max(0, ...finV, ...bandV), 3); const yb = (v) => T2 + (B2 - T2) * (1 - (v - sc2.min) / (sc2.max - sc2.min)); const yb0 = yb(0);
  const bw = 18, gap = 0; /* o vão de 2 px é um traço da cor da superfície (CSS .mk path), constante em qualquer largura de tela */
  const grid = sc.ticks.map((t) => `<line class="gl" x1="${ml}" x2="${W - mr}" y1="${f1(y(t))}" y2="${f1(y(t))}"/><text x="${ml - 8}" y="${f1(y(t)) + 4}" text-anchor="end" class="ax">${axisFmt(t)}</text>`).join('');
  const grid2 = finV.length ? sc2.ticks.map((t) => `<line class="gl" x1="${ml}" x2="${W - mr}" y1="${f1(yb(t))}" y2="${f1(yb(t))}"/><text x="${ml - 8}" y="${f1(yb(t)) + 4}" text-anchor="end" class="ax">${axisFmt(t)}</text>`).join('') : '';
  const defs = `<defs><pattern id="flowHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="var(--surface)"/><rect width="2.4" height="6" fill="${C.card}"/></pattern>`
    + `<clipPath id="flowNeg"><rect x="0" y="${f1(yb0)}" width="${W}" height="${f1(Math.max(0, B2 + 6 - yb0))}"/></clipPath><clipPath id="flowDraw"><rect class="draw-clip" x="0" y="0" width="${W}" height="${H}"/></clipPath></defs>`;
  let bars = ''; let idx = 0; let hits = '';
  const pts = [];
  rows.forEach((r, i) => {
    const v = vs[i]; const cx = ml + slot * (i + .5); const x1 = cx - (bw * 1.5 + gap), x2 = cx - bw / 2, x3 = cx + bw / 2 + gap; const op = r.projetado ? .55 : 1; const k = idx++;
    const stack = [[r.gastos, C.card, 'Cartões'], [r.conjunta, C.conj, 'Conta conjunta'], [r.emprestimos, C.loan, 'Empréstimos (débito)'], [v.previsao, 'url(#flowHatch)', 'Previsão'], [v.padrao, 'url(#flowHatch)', 'Estimativa pelo padrão']].filter((s) => s[0] > 0);
    let acc = 0; let seg = '';
    stack.forEach(([val, col], j) => { const top = y(acc + val), bot = y(acc); const h = Math.max(0, bot - top - 0); const last = j === stack.length - 1; const hatch = col.startsWith('url'); const extra = hatch ? ` stroke="${C.card}" stroke-width="1.4"` : ''; seg += `<path d="${last ? barPath(x2, top, bw, h, 4) : `M${x2} ${f1(top)}h${bw}v${f1(h)}h${-bw}Z`}" fill="${col}"${extra} class="grow-y${hatch ? ' fc' : ''}" style="--i:${k}"/>`; acc += val; });
    const rec = r.receitas > 0 ? `<path d="${barPath(x1, y(r.receitas), bw, y0 - y(r.receitas), 4)}" fill="${C.rec}" class="grow-y" style="--i:${k}"/>` : '';
    let sob = '';
    if (nz(v.resultado) && v.resultado !== 0) sob = v.resultado > 0 ? `<path d="${barPath(x3, y(v.resultado), bw, y0 - y(v.resultado), 4)}" fill="${C.sobra}" class="grow-y" style="--i:${k}"/>` : `<path d="${barPath(x3, y0, bw, y(v.resultado) - y0, 4, true)}" fill="${C.sobra}" class="grow-y" style="--i:${k}"/>`;
    pts.push(nz(v.fin) ? { x: cx, y: yb(v.fin), v: v.fin, i } : null);
    const parcial = r.saldoParcial ? 'Mês da âncora: saldo anterior é o do dia informado; o resultado considera o mês inteiro.' : '';
    const tip = { t: `${mlabel(r.month)}${r.projetado ? ' (projetado)' : ''}${pm ? ' · com previsão' : em ? ' · se mantiver o padrão' : ''}`, rows: [['Receitas', r.receitas, 'rec'], ['Cartões', r.gastos, 'card'], ['Conta conjunta', r.conjunta, 'conj'], ['Empréstimos', r.emprestimos, 'loan'],
      ...(pm ? [['Previsão (estimativa)', v.previsao, 'forecast']] : []), ...(em ? [['Estimativa pelo padrão', v.padrao, 'forecast'], ['Saldo final: ' + FLOW_BAND_LABEL, nz(v.finLo) && nz(v.finHi) ? `${money(v.finLo)} a ${money(v.finHi)}` : '—']] : []), ['Resultado do mês', nz(v.resultado) ? v.resultado : 'cadastre sua receita', 'sobra'],
      [r.saldoParcial ? 'Saldo no dia da âncora' : 'Saldo anterior', nz(v.ini) ? v.ini : NEED_BALANCE, 'line'], ['Saldo final', nz(v.fin) ? v.fin : NEED_BALANCE, 'line']],
    note: [!nz(v.resultado) ? 'Sem receita cadastrada: resultado não calculado' : r.real ? '' : 'Só valores previstos', flowMix(r).length ? `Cartões incluem ${flowMix(r).join(' e ')}` : '', pm && v.previsao > 0 ? 'Previsão é estimativa pelo seu padrão de compras, não é lançamento' : '', em ? 'Estimativa pelo padrão dos últimos 12 meses fechados de cada cartão; não é lançamento e não soma com as previsões' : '', 'Saldo anterior + resultado do mês = saldo final', parcial, !pm && !em ? 'Só conhecido: não inclui compras novas; o saldo real tende a ser menor' : ''].filter(Boolean).join('. ') };
    bars += `<g class="mk" style="opacity:${op}">${rec}${seg}${sob}</g>`;
    hits += `<rect class="hit" x="${f1(ml + slot * i)}" y="${T1}" width="${f1(slot)}" height="${B2 - T1}" tabindex="0" role="button" data-drill="month:${r.month}${pm ? ':p' : em ? ':e' : ''}" data-drill-group="month" aria-label="${esc(mlabel(r.month))}${pm ? ' com previsão' : em ? ' se mantiver o padrão' : ''}: receitas ${esc(money(r.receitas))}, saídas ${esc(money((r.gastos || 0) + (r.conjunta || 0) + (r.emprestimos || 0) + v.previsao))}, resultado do mês ${nz(v.resultado) ? esc(money(v.resultado)) : 'não calculado'}, saldo final ${nz(v.fin) ? esc(money(v.fin)) : NEED_BALANCE}" ${tipAttr(tip)}/>`;
  });
  // linha do saldo acumulado: um segmento por sequência de meses com saldo; mês sem saldo (null) quebra a linha, nunca vira zero
  let d = ''; let area = ''; let dots = ''; let seg = [];
  const flush = () => { if (seg.length > 1) { d += `M${seg.map((p) => `${f1(p.x)} ${f1(p.y)}`).join('L')}`; area += `M${f1(seg[0].x)} ${f1(yb0)}L${seg.map((p) => `${f1(p.x)} ${f1(p.y)}`).join('L')}L${f1(seg[seg.length - 1].x)} ${f1(yb0)}Z`; } seg = []; };
  pts.forEach((p) => { if (p) seg.push(p); else flush(); }); flush();
  pts.forEach((p) => { if (p) dots += `<circle cx="${f1(p.x)}" cy="${f1(p.y)}" r="4" fill="${p.v < 0 ? C.neg : 'var(--surface)'}" stroke="${p.v < 0 ? C.neg : 'var(--text)'}" stroke-width="2.2"/>`; });
  // rótulos de valor: 1º mês, menor saldo e último mês (sem repetir o mesmo mês); halo da cor da superfície mantém a leitura sobre a linha
  const have = pts.filter(Boolean); let labs = '';
  if (have.length) {
    const first = have[0], lastP = have[have.length - 1]; const minP = have.reduce((a, p) => (p.v < a.v ? p : a), have[0]);
    const chosen = []; for (const [p, tag] of [[first, 'início'], [minP, 'menor'], [lastP, 'fim']]) if (!chosen.some((c) => c.p.i === p.i)) chosen.push({ p, tag });
    for (const { p, tag } of chosen) {
      const txt = `${tag === 'menor' && chosen.length > 1 ? 'menor ' : ''}${money0(p.v)}`; const above = p.y - 11 > T2 + 8 && !(tag === 'menor' && p.v < 0 && p.y + 20 < B2 + 14);
      const ty = above ? p.y - 10 : p.y + 20; const anchor = p.x < ml + 70 ? 'start' : p.x > W - mr - 70 ? 'end' : 'middle'; const tx = anchor === 'start' ? p.x - 8 : anchor === 'end' ? p.x + 8 : p.x;
      labs += `<text class="vlab" x="${f1(tx)}" y="${f1(ty)}" text-anchor="${anchor}" style="font-weight:650;fill:${p.v < 0 ? C.neg : 'var(--text)'};paint-order:stroke;stroke:var(--surface);stroke-width:4px;stroke-linejoin:round">${esc(txt)}</text>`;
    }
  }
  // modo padrão: faixa provável (área), linha do conhecido (fina, só de referência) e a estimativa tracejada
  let ebd = ''; if (em) {
    const xs = (i) => ml + slot * (i + .5); let run = []; const bflush = () => { if (run.length > 1) ebd += `M${run.map((q) => `${f1(xs(q.i))} ${f1(yb(q.hi))}`).join('L')}L${run.slice().reverse().map((q) => `${f1(xs(q.i))} ${f1(yb(q.lo))}`).join('L')}Z`; run = []; };
    vs.forEach((v, i) => { if (nz(v.finLo) && nz(v.finHi)) run.push({ i, lo: v.finLo, hi: v.finHi }); else bflush(); }); bflush();
  }
  const dash = em ? ' stroke-dasharray="9 6"' : '';
  const line = pts.some(Boolean) ? `<g clip-path="url(#flowDraw)">${em && ebd ? `<path class="estband" d="${ebd}" fill="${C.card}" opacity=".16"/>` : ''}<g clip-path="url(#flowNeg)"><path class="negzone" d="${area}" fill="${C.neg}" opacity=".24"/></g><path class="saldoline" d="${d}" fill="none" stroke="var(--text)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"${dash}/><g clip-path="url(#flowNeg)"><path d="${d}" fill="none" stroke="${C.neg}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"${dash}/></g>${dots}${labs}</g>` : `<text class="ax" x="${ml + 8}" y="${f1((T2 + B2) / 2)}">${NEED_BALANCE}: sem saldo em conta não há como calcular o acumulado.</text>`;
  const si = rows.findIndex((r) => r.month === sel);
  const bx = f1(ml + slot * si + 2), bwid = f1(slot - 4); const band = si >= 0 ? `<rect class="selband" x="${bx}" y="${T1}" width="${bwid}" height="${B1 - T1}" rx="8"/><rect class="selband" x="${bx}" y="${T2}" width="${bwid}" height="${B2 - T2}" rx="8"/>` : '';
  const labels = rows.map((r, i) => `<text x="${f1(ml + slot * (i + .5))}" y="${H - 8}" text-anchor="middle" class="ax" ${r.month === sel ? 'style="font-weight:700;fill:var(--text)"' : ''}>${mlabel(r.month)}</text>`).join('');
  const titles = `<text class="ax" x="${ml}" y="14" style="font-weight:650;fill:var(--text-2)">Entradas e saídas do mês</text>`
    + `<text class="ax" x="${ml}" y="${T2 - 14}" style="font-weight:650;fill:var(--text-2)">Saldo acumulado em conta</text>`
    + (em ? `<text class="ax estnote" x="${W - mr}" y="${T2 - 14}" text-anchor="end" style="fill:var(--text-2);font-weight:600">${esc(FLOW_PATTERN_NOTE)}</text>` : pm ? '' : `<text class="ax knownnote" x="${W - mr}" y="${T2 - 14}" text-anchor="end" style="fill:var(--s-neg);font-weight:600">${esc(FLOW_KNOWN_NOTE)}</text>`);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Fluxo mensal${pm ? ' com previsão' : em ? ' se mantiver o padrão (estimativa)' : ', só o conhecido'} em dois painéis alinhados nos mesmos meses: em cima receitas, saídas empilhadas${pm ? ' (previsão hachurada)' : em ? ' (estimativa pelo padrão hachurada)' : ''} e resultado do mês por mês de vencimento da fatura; embaixo o saldo acumulado em conta${pm ? '' : em ? ' (linha tracejada = estimativa, com faixa de p25 a p75; o valor do só conhecido fica na legenda)' : ' (não inclui compras novas; o saldo real tende a ser menor)'}. Use Ver como tabela para os valores.">${defs}${band}${titles}${grid}${grid2}<line class="zero" x1="${ml}" x2="${W - mr}" y1="${f1(y0)}" y2="${f1(y0)}"/>${finV.length ? `<line class="zero" x1="${ml}" x2="${W - mr}" y1="${f1(yb0)}" y2="${f1(yb0)}"/>` : ''}${bars}${line}${hits}${labels}</svg>`;
}

// ---------- cascata: salário -> conjunta -> carro -> cada cartão -> resultado ----------
export function waterfallSVG(items, ns = 'wf') {
  const W = Math.max(480, items.length * 80 + 96), H = 300, ml = 78, mr = 10, mt = 26, mb = 46; const n = items.length;
  let run = 0; const geo = items.map((it) => { if (it.kind === 'total') { const a = 0, b = it.value; run = it.value; return { a, b }; } const a = run; run += it.value; return { a, b: run }; });
  const vals = geo.flatMap((g) => [g.a, g.b]); const sc = niceScale(Math.min(0, ...vals), Math.max(1, ...vals), 5);
  const y = (v) => mt + (H - mt - mb) * (1 - (v - sc.min) / (sc.max - sc.min)); const slot = (W - ml - mr) / n; const bw = 36;
  const grid = sc.ticks.map((t) => `<line class="gl" x1="${ml}" x2="${W - mr}" y1="${f1(y(t))}" y2="${f1(y(t))}"/><text x="${ml - 8}" y="${f1(y(t)) + 4}" text-anchor="end" class="ax">${axisFmt(t)}</text>`).join('');
  let out = '';
  items.forEach((it, i) => {
    const g = geo[i]; const cx = ml + slot * (i + .5); const top = Math.min(y(g.a), y(g.b)), h = Math.max(2, Math.abs(y(g.a) - y(g.b)));
    const fill = it.kind === 'total' ? 'var(--text-2)' : it.color; const lab = it.kind === 'total' ? (it.value < 0 ? `−${money(-it.value)}` : money(it.value)) : (it.value >= 0 ? `+${money(it.value)}` : `−${money(-it.value)}`);
    const up = it.value >= 0; const ly = it.kind === 'total' ? (it.value >= 0 ? top - 6 : top + h + 14) : (up ? top - 6 : top + h + 14);
    if (i > 0) out += `<line class="gl" x1="${f1(cx - slot + bw / 2)}" x2="${f1(cx - bw / 2)}" y1="${f1(y(geo[i - 1].b))}" y2="${f1(y(geo[i - 1].b))}" style="stroke:var(--text-3);stroke-dasharray:3 3"/>`;
    out += `<g class="mk"><rect data-geo="${esc(it.key)}" x="${f1(cx - bw / 2)}" y="${f1(top)}" width="${bw}" height="${f1(h)}" rx="4" fill="${fill}" class="grow-y" style="--i:${i}"/>
      <text x="${f1(cx)}" y="${f1(ly)}" text-anchor="middle" style="font-weight:650;fill:var(--text)" class="fade-in" data-i="${i}">${esc(lab)}</text></g>
      <text x="${f1(cx)}" y="${H - 22}" text-anchor="middle" class="ax">${esc(it.short || it.label)}</text>${it.sub ? `<text x="${f1(cx)}" y="${H - 8}" text-anchor="middle" class="ax" style="font-size:10.5px">${esc(it.sub)}</text>` : ''}
      <rect class="hit" x="${f1(cx - slot / 2)}" y="${mt - 14}" width="${f1(slot)}" height="${H - mt - mb + 28}" tabindex="0" role="button" ${it.drill ? `data-drill="${esc(it.drill)}" data-drill-group="wf"` : ''} aria-label="${esc(it.label)}: ${esc(lab)}" ${tipAttr({ t: it.label, rows: [[it.kind === 'total' ? 'Resultado do mês' : it.value >= 0 ? 'Entra' : 'Sai', it.value]], note: it.note || '' })}/>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Cascata do mês: receitas, conta conjunta, empréstimo, cada cartão e resultado." data-wf="${ns}">${grid}<line class="zero" x1="${ml}" x2="${W - mr}" y1="${f1(y(0))}" y2="${f1(y(0))}"/>${out}</svg>`;
}

// ---------- área: parcelas futuras por mês (ponto e rótulo no MESMO x) ----------
export function areaSVG(points, { color = C.card, drillKind = 'futuremonth', ariaLabel = 'Parcelas futuras por mês' } = {}) {
  const W = 560, H = 230, ml = 76, mr = 10, mt = 16, mb = 28; const n = points.length || 1; const slot = (W - ml - mr) / n;
  const sc = niceScale(0, Math.max(1, ...points.map((p) => p.value)), 4); const y = (v) => mt + (H - mt - mb) * (1 - (v - sc.min) / (sc.max - sc.min)); const x = (i) => ml + slot * (i + .5);
  const grid = sc.ticks.map((t) => `<line class="gl" x1="${ml}" x2="${W - mr}" y1="${f1(y(t))}" y2="${f1(y(t))}"/><text x="${ml - 8}" y="${f1(y(t)) + 4}" text-anchor="end" class="ax">${axisFmt(t)}</text>`).join('');
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${f1(x(i))} ${f1(y(p.value))}`).join('');
  const area = points.length ? `${line}L${f1(x(points.length - 1))} ${f1(y(0))}L${f1(x(0))} ${f1(y(0))}Z` : '';
  const dots = points.map((p, i) => `<g class="mk"><circle cx="${f1(x(i))}" cy="${f1(y(p.value))}" r="5" fill="${color}" stroke="var(--surface)" stroke-width="2" class="fade-in" style="--i:${i + 6}"/><circle class="hit" cx="${f1(x(i))}" cy="${f1(y(p.value))}" r="16" tabindex="0" role="button" data-drill="${drillKind}:${p.month}" data-drill-group="fut" aria-label="${esc(mlabel(p.month))}: ${esc(money(p.value))}" ${tipAttr({ t: mlabel(p.month), rows: [['Parcelas', p.value]] })}/></g>`).join('');
  const labels = points.map((p, i) => `<text x="${f1(x(i))}" y="${H - 8}" text-anchor="middle" class="ax">${mlabel(p.month)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(ariaLabel)}"><defs><clipPath id="clipArea"><rect class="draw-clip" x="${ml}" y="0" width="${W - ml}" height="${H}"/></clipPath></defs>${grid}<line class="zero" x1="${ml}" x2="${W - mr}" y1="${f1(y(0))}" y2="${f1(y(0))}"/>
    <g clip-path="url(#clipArea)"><path d="${area}" fill="${color}" opacity=".12"/><path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></g>${dots}${labels}</svg>`;
}

// ---------- linha diária do saldo em conta (passos), zero destacado, zona negativa preenchida, marcador da 1ª data negativa ----------
// Pico do dia: as ENTRADAS (salário, receitas) somadas ao saldo do dia anterior antes das saídas do mesmo dia. Sem isso, um dia com salário e faturas
// só mostra a queda líquida e o salário "some" do gráfico. O saldo no fim do dia não muda.
export function dayPeaks(cash) {
  const d = cash.daily || []; const inBy = new Map();
  for (const e of cash.events || []) if (e.included && e.amount > 0) inBy.set(e.effDate, (inBy.get(e.effDate) || 0) + e.amount);
  return d.map((p, i) => { const inc = i > 0 ? inBy.get(p.date) || 0 : 0; return inc > 0 ? { inc, peak: Math.round((d[i - 1].balance + inc) * 100) / 100 } : null; });
}
export function balanceSVG(cash, { sel = null, W = 960, H = 300, spark = false } = {}) {
  const d = cash.daily; const n = d.length; if (n < 2) return '';
  const ml = spark ? 6 : 78, mr = spark ? 6 : 14, mt = spark ? 10 : 22, mb = spark ? 8 : 30; const bals = d.map((p) => p.balance); const pk = spark ? d.map(() => null) : dayPeaks(cash); const peaks = pk.filter(Boolean).map((q) => q.peak);
  const lo = Math.min(0, ...bals), hi = Math.max(0, ...bals, ...peaks); const span = (hi - lo) || 1; const pad = span * .08;
  const sc = spark ? { min: lo - pad, max: hi + pad, ticks: [] } : niceScale(lo - pad, hi + pad, 5);
  const x = (i) => ml + (i / (n - 1)) * (W - ml - mr); const y = (v) => mt + (H - mt - mb) * (1 - (v - sc.min) / (sc.max - sc.min)); const y0 = y(0);
  const pw = Math.max(3, Math.min(10, (W - ml - mr) / (n - 1) * .6)); // largura do pico (fração de um dia)
  let path = `M${f1(x(0))} ${f1(y(bals[0]))}`; for (let i = 1; i < n; i++) {
    if (pk[i]) path += `L${f1(x(i))} ${f1(y(bals[i - 1]))}L${f1(x(i))} ${f1(y(pk[i].peak))}L${f1(x(i) + pw)} ${f1(y(pk[i].peak))}L${f1(x(i) + pw)} ${f1(y(bals[i]))}`;
    else if (bals[i] !== bals[i - 1]) path += `L${f1(x(i))} ${f1(y(bals[i - 1]))}L${f1(x(i))} ${f1(y(bals[i]))}`;
  }
  path += `L${f1(x(n - 1))} ${f1(y(bals[n - 1]))}`;
  const area = `${path}L${f1(x(n - 1))} ${f1(y0)}L${f1(x(0))} ${f1(y0)}Z`;
  const grid = spark ? '' : sc.ticks.map((t) => `<line class="gl" x1="${ml}" x2="${W - mr}" y1="${f1(y(t))}" y2="${f1(y(t))}"/><text x="${ml - 8}" y="${f1(y(t)) + 4}" text-anchor="end" class="ax">${axisFmt(t)}</text>`).join('');
  // meses no eixo x
  let xl = ''; let band = '';
  if (!spark) {
    d.forEach((p, i) => { if (p.date.endsWith('-01') && i > 0) { xl += `<line class="gl" x1="${f1(x(i))}" x2="${f1(x(i))}" y1="${mt}" y2="${H - mb}" style="stroke-dasharray:2 4"/>${x(i) < W - mr - 48 ? `<text x="${f1(x(i) + 4)}" y="${H - 9}" class="ax">${mlabel(p.date.slice(0, 7))}</text>` : ''}`; } });
    xl += `<text x="${f1(x(0))}" y="${H - 9}" class="ax">${mlabel(d[0].date.slice(0, 7))}</text>`;
    if (sel) { const a = d.findIndex((p) => p.date.slice(0, 7) === sel); let b = -1; for (let i = n - 1; i >= 0; i--) if (d[i].date.slice(0, 7) === sel) { b = i; break; } if (a >= 0) band = `<rect class="selband" x="${f1(x(a))}" y="${mt}" width="${f1(Math.max(2, x(b) - x(a)))}" height="${H - mt - mb}" rx="6"/>`; }
  }
  const idx = (date) => d.findIndex((p) => p.date === date);
  const fn = cash.firstNegative ? idx(cash.firstNegative.date) : -1; const mn = cash.min && cash.min.balance < 0 ? idx(cash.min.date) : -1;
  const sw = spark ? 2.5 : 2;
  const above = `<clipPath id="cpPos${spark ? 'S' : ''}"><rect x="0" y="0" width="${W}" height="${f1(y0)}"/></clipPath><clipPath id="cpNeg${spark ? 'S' : ''}"><rect x="0" y="${f1(y0)}" width="${W}" height="${H}"/></clipPath>`;
  const draw = `<clipPath id="cpDraw${spark ? 'S' : ''}"><rect class="draw-clip" x="0" y="0" width="${W}" height="${H}"/></clipPath>`;
  const sfx = spark ? 'S' : '';
  let marks = '';
  if (!spark) {
    marks += `<circle cx="${f1(x(0))}" cy="${f1(y(bals[0]))}" r="5" fill="${C.rec}" stroke="var(--surface)" stroke-width="2"/>`;
    if (fn >= 0) { const left = x(fn) > W * .62; marks += `<circle cx="${f1(x(fn))}" cy="${f1(y(bals[fn]))}" r="6" fill="${C.neg}" stroke="var(--surface)" stroke-width="2"/><text x="${f1(x(fn) + (left ? -10 : 10))}" y="${f1(y(bals[fn]) + 18)}" text-anchor="${left ? 'end' : 'start'}" style="font-weight:650;fill:var(--text)">1ª data negativa ${fshort(cash.firstNegative.date)}: ${money(cash.firstNegative.balance)}</text>`; }
    if (mn >= 0 && mn !== fn) { marks += `<circle cx="${f1(x(mn))}" cy="${f1(y(bals[mn]))}" r="6" fill="var(--surface)" stroke="${C.neg}" stroke-width="2.5"/><text x="${f1(x(mn) + 10)}" y="${f1(y(bals[mn]) + 38)}" style="font-weight:650;fill:var(--text)">Menor saldo ${fshort(cash.min.date)}: ${money(cash.min.balance)}${cash.min.known ? '' : ' (mínimo conhecido)'}</text>`; }
    pk.forEach((q, i) => { if (q) marks += `<circle class="inmark" cx="${f1(x(i) + pw / 2)}" cy="${f1(y(q.peak))}" r="4" fill="var(--s-pos)" stroke="var(--surface)" stroke-width="1.5"><title>Entradas em ${fshort(d[i].date)}: ${money(q.inc)}</title></circle>`; });
    marks += `<text x="${W - mr}" y="${f1(y0) - 6}" text-anchor="end" style="font-weight:650;fill:var(--text-2)">R$ 0</text>`;
  } else if (fn >= 0) marks += `<circle cx="${f1(x(fn))}" cy="${f1(y(bals[fn]))}" r="5" fill="#fff" stroke="var(--s-neg)" stroke-width="2.5"/>`;
  const cross = spark ? '' : `<line id="balCross" class="gl" x1="0" x2="0" y1="${mt}" y2="${H - mb}" style="stroke:var(--text);opacity:0"/><circle id="balDot" r="5" fill="var(--text)" stroke="var(--surface)" stroke-width="2" style="opacity:0"/><rect id="balHit" class="hit" x="${ml}" y="${mt}" width="${W - ml - mr}" height="${H - mt - mb}" tabindex="0" role="application" aria-label="Linha do saldo projetado por dia. Use as setas para mudar o dia e Enter para abrir o detalhe."/>`;
  const lineBlue = spark ? 'rgba(255,255,255,.95)' : C.rec; const lineRed = spark ? '#ffb4b4' : C.neg;
  const pos = spark ? 'rgba(255,255,255,.16)' : C.rec; const neg = spark ? 'rgba(255,120,120,.35)' : C.neg;
  return `<svg viewBox="0 0 ${W} ${H}" data-balance="${n}" data-ml="${ml}" data-mr="${mr}" data-w="${W}" role="img" aria-label="Saldo projetado por dia a partir do saldo informado. ${cash.firstNegative ? `Primeira data negativa: ${fdate(cash.firstNegative.date)}.` : 'Sem data negativa.'}"><defs>${above}${draw}</defs>
    ${grid}${band}${xl}<line class="zero" x1="${ml}" x2="${W - mr}" y1="${f1(y0)}" y2="${f1(y0)}" ${spark ? 'style="stroke:rgba(255,255,255,.55)"' : ''}/>
    <g clip-path="url(#cpDraw${sfx})"><g clip-path="url(#cpPos${sfx})"><path d="${area}" fill="${pos}" opacity="${spark ? 1 : .11}"/><path d="${path}" fill="none" stroke="${lineBlue}" stroke-width="${sw}" stroke-linejoin="round"/></g>
    <g clip-path="url(#cpNeg${sfx})"><path d="${area}" fill="${neg}" opacity="${spark ? 1 : .24}"/><path d="${path}" fill="none" stroke="${lineRed}" stroke-width="${sw}" stroke-linejoin="round"/></g></g>${marks}${cross}</svg>`;
}
// Crosshair que gruda no dia mais próximo + tooltip; clique/Enter abre o detalhe do dia.
export function wireBalance(svg, cash, onOpen) {
  const hit = svg.querySelector('#balHit'); if (!hit) return;
  const d = cash.daily; const n = d.length; const W = +svg.dataset.w, ml = +svg.dataset.ml, mr = +svg.dataset.mr;
  const cross = svg.querySelector('#balCross'), dot = svg.querySelector('#balDot'); const vb = svg.viewBox.baseVal; let cur = 0;
  const yOf = (v) => { const ys = [...svg.querySelectorAll('.gl')]; return null; };
  const evBy = new Map(); for (const e of cash.events) if (e.balanceAfter !== null) { (evBy.get(e.effDate) || evBy.set(e.effDate, []).get(e.effDate)).push(e); }
  const set = (i, ev) => {
    cur = Math.max(0, Math.min(n - 1, i)); const p = d[cur]; const xx = ml + (cur / (n - 1)) * (W - ml - mr);
    cross.setAttribute('x1', xx); cross.setAttribute('x2', xx); cross.style.opacity = .5;
    const pts = svg.querySelectorAll('path'); // posição vertical do ponto via escala guardada
    const sc = svg._sc; if (sc) { dot.setAttribute('cx', xx); dot.setAttribute('cy', sc(p.balance)); dot.style.opacity = 1; }
    const rows = (evBy.get(p.date) || []).map((e) => [e.label, e.amount]);
    const r = svg.getBoundingClientRect(); const px = r.left + (xx / vb.width) * r.width;
    showTip(ev ? ev.clientX : px, ev ? ev.clientY : r.top + 30, { t: fdate(p.date), rows: [...(pk[cur] ? [['Saldo após as entradas do dia', pk[cur].peak]] : []), ['Saldo no fim do dia', p.balance], ...rows], note: 'Clique para ver a conta do dia' });
  };
  // escala y: reconstruída a partir dos dados (mesma fórmula do desenho)
  const bals = d.map((q) => q.balance); const pk = dayPeaks(cash); const lo = Math.min(0, ...bals), hi = Math.max(0, ...bals, ...pk.filter(Boolean).map((q) => q.peak)); const span = (hi - lo) || 1; const pad = span * .08; const sc0 = niceScale(lo - pad, hi + pad, 5);
  const H = vb.height, mt = 22, mb = 30; svg._sc = (v) => mt + (H - mt - mb) * (1 - (v - sc0.min) / (sc0.max - sc0.min));
  const idxAt = (clientX) => { const r = svg.getBoundingClientRect(); const xx = ((clientX - r.left) / r.width) * vb.width; return Math.round(((xx - ml) / (W - ml - mr)) * (n - 1)); };
  hit.addEventListener('pointermove', (e) => set(idxAt(e.clientX), e));
  hit.addEventListener('pointerleave', () => { cross.style.opacity = 0; dot.style.opacity = 0; hideTip(); });
  hit.addEventListener('click', (e) => onOpen(d[Math.max(0, Math.min(n - 1, idxAt(e.clientX)))].date, hit));
  hit.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); set(cur + (e.shiftKey ? 7 : 1)); } else if (e.key === 'ArrowLeft') { e.preventDefault(); set(cur - (e.shiftKey ? 7 : 1)); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(d[cur].date, hit); } else if (e.key === 'Home') { e.preventDefault(); set(0); } else if (e.key === 'End') { e.preventDefault(); set(n - 1); }
  });
  hit.addEventListener('focus', () => set(cur)); hit.addEventListener('blur', () => { cross.style.opacity = 0; dot.style.opacity = 0; hideTip(); });
}

// ---------- medidor do teto de cartões (agulha gira; zonas estáticas) ----------
export function gaugeSVG({ used, cap, label }) {
  const max = 1.5; const pct = cap > 0 ? used / cap : (used > 0 ? max : 0); const cl = Math.min(max, Math.max(0, pct));
  const cx = 130, cy = 120, r = 94; const ang = (p) => Math.PI * (1 - p / max); const pt = (p, rr = r) => [cx + rr * Math.cos(ang(p)), cy - rr * Math.sin(ang(p))];
  const arc = (a, b, col) => { const [x1, y1] = pt(a), [x2, y2] = pt(b); return `<path d="M${f1(x1)} ${f1(y1)}A${r} ${r} 0 0 1 ${f1(x2)} ${f1(y2)}" fill="none" stroke="${col}" stroke-width="16" stroke-linecap="butt"/>`; };
  const deg = -90 + (cl / max) * 180; const sev = pct > 1 ? 'acima do teto' : pct >= .9 ? 'perto do teto' : 'dentro do teto';
  return `<div class="gauge"><svg viewBox="0 0 260 172" role="img" aria-label="Medidor do teto de cartões: faturas em ${esc(pctFmt(pct * 100))} do teto (${sev})">
    ${arc(0, .895, 'color-mix(in srgb,var(--s1) 55%,var(--surface-3))')}${arc(.905, .995, 'var(--s4)')}${arc(1.005, max, 'var(--s-neg-mark, var(--s-neg))')}
    <text x="${pt(0)[0]}" y="${cy + 16}" text-anchor="middle" style="font-size:11px;fill:var(--text-3)">0%</text><text x="${pt(1)[0]}" y="${pt(1)[1] - 12}" text-anchor="middle" style="font-size:11px;fill:var(--text-3)">100%</text><text x="${pt(max)[0]}" y="${cy + 16}" text-anchor="middle" style="font-size:11px;fill:var(--text-3)">150%</text>
    <g style="transform-origin:${cx}px ${cy}px;transform:rotate(${f1(deg)}deg);animation:needle .9s var(--ease) .2s both" ><path d="M${cx - 4} ${cy}L${cx} ${cy - r + 10}L${cx + 4} ${cy}Z" fill="var(--text)"/></g><circle cx="${cx}" cy="${cy}" r="7" fill="var(--text)" stroke="var(--surface)" stroke-width="2"/>
    <text x="${cx}" y="${cy + 38}" text-anchor="middle" style="font-size:24px;font-weight:760;fill:var(--text)" data-count="${f1(pct * 100)}" data-fmt="pct" data-dec="0" data-k="gauge-pct">${esc(pctFmt(pct * 100))}</text></svg>
    <p class="muted" style="text-align:center;margin-top:2px;font-size:13px">${esc(label || sev)}</p></div>`;
}

// ---------- rosca de progresso (empréstimo) e anel de limite ----------
export function donutSVG({ pct, color = 'var(--s5)', size = 150, stroke = 16, center = '', sub = '', ariaLabel = '' }) {
  const r = (size - stroke) / 2 - 2; const c = 2 * Math.PI * r; const p = Math.max(0, Math.min(100, pct)); const cx = size / 2;
  return `<div class="donut"><svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(ariaLabel)}"><circle class="trk" cx="${cx}" cy="${cx}" r="${f1(r)}" fill="none" stroke-width="${stroke}"/>
    <g style="transform-origin:${cx}px ${cx}px;animation:ringin .8s var(--ease) both"><circle cx="${cx}" cy="${cx}" r="${f1(r)}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-dasharray="${f1(c * p / 100)} ${f1(c)}" transform="rotate(-90 ${cx} ${cx})"/></g>
    <text x="${cx}" y="${cx + 2}" text-anchor="middle" style="font-size:${size * .17}px;font-weight:760;fill:var(--text)">${esc(center)}</text><text x="${cx}" y="${cx + size * .13}" text-anchor="middle" style="font-size:${size * .075}px;fill:var(--text-3)">${esc(sub)}</text></svg></div>`;
}
export function limitRing(pct, hot) {
  const r = 20, c = 2 * Math.PI * r; const p = Math.max(0, Math.min(100, pct));
  return `<svg class="cc-ring" viewBox="0 0 50 50" role="img" aria-label="${esc(pctFmt(pct, 0))} do limite usado"><circle cx="25" cy="25" r="${r}" fill="none" stroke="currentColor" stroke-opacity=".28" stroke-width="5"/>
    <g style="transform-origin:25px 25px;animation:ringin .9s var(--ease) .15s both"><circle cx="25" cy="25" r="${r}" fill="none" stroke="${hot ? '#ffb4b4' : 'currentColor'}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${f1(c * p / 100)} ${f1(c)}" transform="rotate(-90 25 25)"/></g><text x="25" y="29" text-anchor="middle">${Math.round(p)}%</text></svg>`;
}

// ---------- calendário de calor dos gastos por dia de compra ----------
export function heatHTML(rows, { from = null } = {}) {
  const per = new Map();
  for (const r of rows) { if (r.projected || (r.kind !== 'despesa' && r.kind !== 'estorno')) continue; const v = r.kind === 'estorno' ? -r.amount : r.amount; per.set(r.date, Math.round(((per.get(r.date) || 0) + v) * 100) / 100); }
  if (!per.size) return '';
  const dates = [...per.keys()].sort(); let a = dates[0]; const b = dates[dates.length - 1];
  const day = (s) => new Date(`${s}T12:00:00Z`); const iso = (dt) => dt.toISOString().slice(0, 10);
  if ((day(b) - day(a)) / 864e5 > 62) a = iso(new Date(day(b).getTime() - 62 * 864e5));
  const vals = [...per.entries()].filter(([k, v]) => k >= a && v > 0).map(([, v]) => v).sort((x, y) => x - y); const q = (p) => vals.length ? vals[Math.min(vals.length - 1, Math.floor(p * vals.length))] : 0;
  const t1 = q(.25), t2 = q(.5), t3 = q(.8);
  const lvl = (v) => (v <= 0 ? 0 : v <= t1 ? 1 : v <= t2 ? 2 : v <= t3 ? 3 : 4);
  // Semanas (domingo a sábado) do intervalo; semanas vazias só nas pontas (começo/fim) não são renderizadas.
  const sun = new Date(day(a).getTime() - day(a).getUTCDay() * 864e5); const sat = day(b); const endDay = new Date(sat.getTime() + (6 - sat.getUTCDay()) * 864e5);
  const weeks = []; let cur = [];
  for (let t = sun; t <= endDay; t = new Date(t.getTime() + 864e5)) {
    const k = iso(t); const inR = k >= a && k <= b; cur.push({ k, inR }); if (cur.length === 7) { weeks.push(cur); cur = []; }
  }
  const weekHasSpend = (w) => w.some((c) => c.inR && (per.get(c.k) || 0) !== 0);
  let s0 = 0, s1 = weeks.length - 1; while (s0 < s1 && !weekHasSpend(weeks[s0])) s0++; while (s1 > s0 && !weekHasSpend(weeks[s1])) s1--;
  const cells = [];
  const hdr = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'].map((w) => `<div class="hd">${w}</div>`).join('');
  let idx = 0;
  for (const w of weeks.slice(s0, s1 + 1)) for (const { k, inR } of w) {
    if (!inR) { cells.push('<div class="hcell e" aria-hidden="true"></div>'); continue; }
    const v = per.get(k) || 0; const l = lvl(v); const dn = +k.slice(8); const mon = dn === 1 || k === a ? `${dn}/${k.slice(5, 7)}` : String(dn);
    const compact = v ? (Math.abs(v) >= 1000 ? `${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}k` : Math.round(v).toLocaleString('pt-BR')) : '';
    cells.push(`<button type="button" class="hcell ${l ? 'l' + l : ''} rise" style="--i:${Math.min(idx++, 14)}" data-drill="day:${k}" data-drill-group="day" aria-label="${esc(fdate(k))}: ${esc(money(v))}" ${tipAttr({ t: fdate(k), rows: [['Gastos no dia', v]], note: v ? 'Clique para ver as compras' : 'Sem compras' })}><span class="dn">${mon}</span><span class="dv">${compact}</span></button>`);
  }
  return { html: `<div class="heat" role="group" aria-label="Calendário de gastos por dia da compra">${hdr}${cells.join('')}</div>`, per: [...per.entries()].filter(([k]) => k >= a).sort() };
}

// Tabela alternativa de qualquer gráfico (leitores de tela e quem prefere números).
export function altTable(caption, head, rows) {
  return `<details class="alt" style="margin-top:10px"><summary class="link">Ver como tabela</summary><div class="tablewrap"><table><caption class="sr-only">${esc(caption)}</caption><thead><tr>${head.map((h, i) => `<th${i ? ' class="r"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="r num"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
}

// ---------- tooltip único e leve (só leitura rápida; o detalhe fica no popup) ----------
let tipEl = null;
function el() { if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.setAttribute('role', 'tooltip'); document.body.appendChild(tipEl); } return tipEl; }
const KEYC = { rec: C.rec, card: C.card, conj: C.conj, loan: C.loan, sobra: C.sobra, forecast: C.card, line: 'var(--text)' };
export function showTip(x, y, o) {
  const t = el(); t.textContent = '';
  const h = document.createElement('b'); h.textContent = o.t || ''; t.appendChild(h);
  for (const [lab, v, key] of o.rows || []) {
    const r = document.createElement('small'); if (key && KEYC[key]) { const k = document.createElement('span'); k.className = 'k'; k.style.background = KEYC[key]; r.appendChild(k); }
    r.appendChild(document.createTextNode(`${lab}: `)); const b = document.createElement('b'); b.style.display = 'inline'; b.textContent = typeof v === 'string' ? v : v === null || v === undefined ? '—' : money(v); r.appendChild(b); t.appendChild(r);
  }
  if (o.note) { const n = document.createElement('small'); n.textContent = o.note; n.style.marginTop = '4px'; t.appendChild(n); }
  t.classList.add('on');
  const w = t.offsetWidth, hh = t.offsetHeight; let px = x + 14, py = y + 14; if (px + w > innerWidth - 8) px = x - w - 14; if (py + hh > innerHeight - 8) py = y - hh - 14; t.style.left = `${Math.max(8, px)}px`; t.style.top = `${Math.max(8, py)}px`;
}
export function hideTip() { if (tipEl) tipEl.classList.remove('on'); }
let tipWired = false;
export function wireTips() {
  if (tipWired) return; tipWired = true;
  const from = (t) => (t.closest ? t.closest('[data-tip]') : null);
  document.addEventListener('pointermove', (e) => { const t = from(e.target); if (!t) { if (!e.target.closest || !e.target.closest('#balHit')) hideTip(); return; } try { showTip(e.clientX, e.clientY, JSON.parse(t.dataset.tip)); } catch { /* ignora */ } });
  document.addEventListener('focusin', (e) => { const t = from(e.target); if (!t) return; const r = t.getBoundingClientRect(); try { showTip(r.left + r.width / 2, r.top, JSON.parse(t.dataset.tip)); } catch { /* ignora */ } });
  document.addEventListener('focusout', (e) => { if (from(e.target)) hideTip(); });
  document.addEventListener('scroll', hideTip, { passive: true, capture: true });
}
