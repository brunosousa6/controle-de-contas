'use strict';
// Fatura PDF do cartão Mercado Pago. Sem dependência npm: o texto vem de `pdftotext -layout` (poppler/xpdf), chamado por execFile sem shell.
// O texto do PDF é dado NÃO confiável: só é lido por expressões regulares, nunca executado, e todo texto exibido é escapado na tela.
// Regra de ouro: só importa se a conta FECHA (soma das compras = "Consumos"; total anterior + consumos + encargos − pagamentos/créditos = total).
// Não fechou (ou texto embaralhado) = recusa com motivo, nada é gravado. Sem OCR.
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const L = require('./lib');

// A leitura síncrona trava o servidor enquanto roda: PDF de fatura lê em milissegundos; se o pdftotext não responde em 6 s (arquivo corrompido, programa travado) a fatura é recusada e o servidor segue.
const MAX_PDF_BYTES = 8 * 1024 * 1024, MAX_TEXT = 4 * 1024 * 1024, TIMEOUT_MS = 20000, SYNC_TIMEOUT_MS = 6000, READER_PROBE_MS = 2000;
// Escolha do leitor (Task 9 A5): o poppler é o único validado (o xpdf desalinha linhas e a conferência recusa a fatura). PDFTOTEXT, se definido, manda;
// sem ele, entre TODOS os pdftotext do PATH escolhe-se o primeiro poppler, mesmo que um xpdf venha antes; sem poppler, o primeiro que responde; sem nenhum, 'pdftotext' (vira "sem leitor").
const isPopplerText = (t) => /poppler/i.test(String(t || ''));
function chooseReader(cands) { const ok = (cands || []).filter((c) => c && c.ok); return ok.find((c) => isPopplerText(c.text)) || ok[0] || null; }
function pathCandidates() {
  const { spawnSync } = require('node:child_process'); const win = process.platform === 'win32';
  const r = spawnSync(win ? 'where.exe' : 'which', win ? ['pdftotext'] : ['-a', 'pdftotext'], { encoding: 'utf8', timeout: READER_PROBE_MS, windowsHide: true });
  const list = r.error ? [] : String(r.stdout || '').split(String.fromCharCode(10)).map((x) => x.trim()).filter(Boolean);
  return [...new Set(list)];
}
function probeReader(bin) { const { spawnSync } = require('node:child_process'); const r = spawnSync(bin, ['-v'], { encoding: 'utf8', timeout: READER_PROBE_MS, windowsHide: true }); return { bin, ok: !r.error, text: r.error ? '' : String(r.stderr || '') + String(r.stdout || '') }; }
// list/probe injetáveis nos testes; o resultado fica guardado até o PATH ou o PDFTOTEXT mudarem.
function detectReader(list = pathCandidates, probe = probeReader) { const c = chooseReader(list().map(probe)); return c ? { bin: c.bin, text: c.text, poppler: isPopplerText(c.text) } : { bin: 'pdftotext', text: '', poppler: false }; }
let detectCache = null;
function pdftotextBin() {
  if (process.env.PDFTOTEXT) return process.env.PDFTOTEXT;
  const key = process.env.PATH || process.env.Path || '';
  if (!detectCache || detectCache.key !== key) detectCache = { key, ...detectReader() };
  return detectCache.bin;
}

// Detecção ASSÍNCRONA e guardada (nada de spawnSync no servidor em marcha): `where.exe`/`which` e `-v` rodam em execFile, em paralelo, uma vez por PATH/PDFTOTEXT.
// Depois do aquecimento, pdftotextBin() e readerId() só leem o cache; sem aquecer, continuam funcionando (síncronos, uma vez) para os testes e a CLI.
const { execFile: execFileCb } = require('node:child_process');
const runP = (bin, args) => new Promise((resolve) => execFileCb(bin, args, { encoding: 'utf8', timeout: READER_PROBE_MS, windowsHide: true }, (err, so, se) => resolve({ spawnFail: !!err && (typeof err.code !== 'number' || !!err.killed), so: String(so || ''), se: String(se || '') })));
const probeReaderAsync = async (bin) => { const r = await runP(bin, ['-v']); return { bin, ok: !r.spawnFail, text: r.spawnFail ? '' : r.se + r.so }; };
async function pathCandidatesAsync() {
  const win = process.platform === 'win32'; const r = await runP(win ? 'where.exe' : 'which', win ? ['pdftotext'] : ['-a', 'pdftotext']);
  return [...new Set(r.spawnFail ? [] : r.so.split(String.fromCharCode(10)).map((x) => x.trim()).filter(Boolean))];
}
const idOf = (bin, c) => (c && c.ok ? `${bin}|${String(c.se !== undefined ? c.se || c.so : c.text).split(String.fromCharCode(10))[0].trim().slice(0, 80)}` : `${bin}|ausente`);
let warming = null;
function warmReader() {
  const key = `${process.env.PDFTOTEXT || ''}|${process.env.PATH || process.env.Path || ''}`;
  if (warming && warming.key === key) return warming.p;
  const p = (async () => {
    if (process.env.PDFTOTEXT) { const bin = process.env.PDFTOTEXT; const r = await runP(bin, ['-v']); readerCache = { bin, id: idOf(bin, { ok: !r.spawnFail, se: r.se, so: r.so }) }; return readerCache.id; }
    const pk = process.env.PATH || process.env.Path || '';
    const cands = await Promise.all((await pathCandidatesAsync()).map(probeReaderAsync)); const c = chooseReader(cands);
    detectCache = { key: pk, ...(c ? { bin: c.bin, text: c.text, poppler: isPopplerText(c.text) } : { bin: 'pdftotext', text: '', poppler: false }) };
    const bin = detectCache.bin; const r = c ? { ok: true, text: c.text } : (await probeReaderAsync(bin));
    readerCache = { bin, id: idOf(bin, r.ok ? { ok: true, text: r.text } : null) }; return readerCache.id;
  })();
  warming = { key, p }; return p;
}

// Lê o PDF com pdftotext. Devolve { text } ou { error: 'sem-leitor' | 'falha', message }.
async function readPdfText(file) {
  await warmReader();
  return new Promise((resolve) => {
    let st; try { st = fs.statSync(file); } catch (e) { return resolve({ error: 'falha', message: 'Não consegui abrir o arquivo.' }); }
    if (!st.isFile() || st.size > MAX_PDF_BYTES) return resolve({ error: 'falha', message: 'PDF grande demais (limite de 8 MB) ou não é um arquivo.' });
    execFile(pdftotextBin(), ['-layout', '-enc', 'UTF-8', file, '-'], { timeout: TIMEOUT_MS, maxBuffer: MAX_TEXT, windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
      if (err) {
        if (err.code === 'ENOENT') return resolve({ error: 'sem-leitor', message: 'O programa pdftotext (poppler) não foi encontrado: instale o poppler ou defina PDFTOTEXT com o caminho. Faturas em PDF não são lidas até lá.' });
        return resolve({ error: 'falha', message: err.killed ? 'pdftotext demorou demais e foi interrompido.' : 'pdftotext não conseguiu ler o PDF.' });
      }
      resolve({ text: String(stdout || '') });
    });
  });
}
// Versão síncrona para a importação (a sincronização da pasta é síncrona): mesma chamada, execFileSync.
function readPdfTextSync(file) {
  const { execFileSync } = require('node:child_process');
  let st; try { st = fs.statSync(file); } catch (e) { return { error: 'falha', message: 'Não consegui abrir o arquivo.' }; }
  if (!st.isFile() || st.size > MAX_PDF_BYTES) return { error: 'falha', message: 'PDF grande demais (limite de 8 MB) ou não é um arquivo.' };
  try {
    return { text: String(execFileSync(pdftotextBin(), ['-layout', '-enc', 'UTF-8', file, '-'], { timeout: SYNC_TIMEOUT_MS, maxBuffer: MAX_TEXT, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) || '') };
  } catch (e) {
    if (e.code === 'ENOENT') return { error: 'sem-leitor', message: 'O programa pdftotext (poppler) não foi encontrado: instale o poppler ou defina PDFTOTEXT com o caminho. Faturas em PDF não são lidas até lá.' };
    return { error: 'falha', message: e.killed || e.code === 'ETIMEDOUT' ? 'pdftotext demorou demais e foi interrompido.' : 'pdftotext não conseguiu ler o PDF.' };
  }
}

// Identidade do leitor (caminho + primeira linha de `-v`): recusa feita por um leitor ruim (ex.: xpdf) é relida quando o leitor muda.
let readerCache = null;
function readerId() {
  const bin = pdftotextBin(); if (readerCache && readerCache.bin === bin) return readerCache.id;
  const { spawnSync } = require('node:child_process'); const r = spawnSync(bin, ['-v'], { encoding: 'utf8', timeout: READER_PROBE_MS, windowsHide: true });
  const id = r.error ? `${bin}|ausente` : `${bin}|${String(r.stderr || r.stdout || '').split('\n')[0].trim().slice(0, 80)}`;
  readerCache = { bin, id }; return id;
}

const cents = (s) => { const m = /^(-?)([\d.]+),(\d{2})$/.exec(String(s).trim()); return m ? (m[1] ? -1 : 1) * Number(m[2].replace(/\./g, '') + m[3]) : null; };
const money2 = (c) => Math.round(c) / 100;
const AMT = '(-?[\\d.]+,\\d{2})';
const fmtBR = (c) => `R$ ${(c / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
const pad = (n) => String(n).padStart(2, '0');

// Primeiro "R$ x" depois do rótulo, na mesma linha ou na próxima linha não vazia.
function amountAfter(lines, labelRe) {
  for (let i = 0; i < lines.length; i++) {
    const m = labelRe.exec(lines[i]); if (!m) continue;
    const rest = lines[i].slice(m.index + m[0].length); let a = new RegExp(`R\\$\\s*${AMT}`).exec(rest);
    if (!a) for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) { if (!lines[j].trim()) continue; a = new RegExp(`^\\s*R\\$\\s*${AMT}`).exec(lines[j]); break; }
    if (a) return cents(a[1]);
  }
  return null;
}

// Ano da compra a partir do vencimento. Parcelada n: a 1ª fatura vence (n−1) meses antes do vencimento e a compra fica até ~40 dias antes dela.
function purchaseDate(dd, mm, due, n) {
  const dueY = Number(due.slice(0, 4)); const base = n && n > 1 ? L.addMonths(due, -(n - 1)) : due;
  for (const y of [Number(base.slice(0, 4)), Number(base.slice(0, 4)) - 1, Number(base.slice(0, 4)) + 1]) {
    const iso = `${y}-${pad(mm)}-${pad(dd)}`; if (!L.validDate(iso)) continue;
    const days = (Date.parse(`${base}T12:00:00Z`) - Date.parse(`${iso}T12:00:00Z`)) / 864e5;
    if (n && n > 1) { if (days >= -2 && days <= 45) return iso; } else if (days >= 0 && days <= 400) return iso;
  }
  const y = `${dueY}-${pad(mm)}-${pad(dd)}`; return L.validDate(y) && y <= due ? y : `${dueY - 1}-${pad(mm)}-${pad(dd)}`;
}

// Versão do parser: sobe quando a leitura do PDF muda (ex.: passou a gerar linhas de pagamento). O importador relê PDFs gravados com versão diferente/ausente, sem o arquivo mudar.
const PARSER_VERSION = '2';

// Devolve { status:'ignorado'|'recusado', reason } ou { status:'ok', parsed, check, suggest }.
function parseMercadoPago(text, file = '') {
  const t = String(text || '').replace(/\r/g, '');
  if (!/Mercado\s*Pago/i.test(t) || !/Detalhes de consumo/.test(t) || !/Resumo da fatura/.test(t)) {
    return { status: 'ignorado', reason: 'PDF que não é fatura de cartão Mercado Pago (layout não reconhecido): ignorado.' };
  }
  const lines = t.split('\n');
  const dueM = /Vencimento:\s*(\d{2})\/(\d{2})\/(\d{4})/.exec(t);
  if (!dueM) return { status: 'recusado', reason: 'Fatura Mercado Pago com texto ilegível (a fonte do PDF embaralha as letras e os números): não importada. Lance as compras à mão.' };
  const due = `${dueM[3]}-${dueM[2]}-${dueM[1]}`; if (!L.validDate(due)) return { status: 'recusado', reason: 'Vencimento do PDF inválido: não importada.' };
  const holderLine = lines[lines.findIndex((s) => /Vencimento:/.test(s)) - 1] || ''; const holder = /^[\p{L} .'-]{5,60}$/u.test(holderLine.trim()) ? holderLine.trim() : '';
  const iDet = lines.findIndex((s) => /Detalhes de consumo/.test(s)); const iEnd = lines.findIndex((s, i) => i > iDet && /^\s*Parcele a fatura/.test(s));
  const sum = lines.slice(0, iDet); const det = lines.slice(iDet, iEnd < 0 ? lines.length : iEnd);
  const consumos = amountAfter(sum, /Consumos de \d{2}\/\d{2} a \d{2}\/\d{2}/), tarifas = amountAfter(sum, /Tarifas e encargos/), multas = amountAfter(sum, /Multas por atraso/),
    juros = amountAfter(sum, /Juros do m[eê]s anterior/), pagCred = amountAfter(sum, /Pagamentos e cr[eé]ditos devolvidos/), prev = amountAfter(sum, /Total da fatura de \S+/);
  let total = null; for (const s of sum) { const m = new RegExp(`^\\s*Total\\s+R\\$\\s*${AMT}\\s*$`).exec(s); if (m) total = cents(m[1]); }
  if ([consumos, tarifas, multas, juros, pagCred, prev, total].some((v) => v === null)) return { status: 'recusado', reason: 'Não consegui ler o resumo da fatura (valores ausentes): não importada.' };
  // lançamentos
  const iCard = det.findIndex((s) => /^\s*Cart[aã]o\s+\S+\s+\[\*+\d{4}\]/.test(s));
  const moves = det.slice(0, iCard < 0 ? det.length : iCard); const buys = iCard < 0 ? [] : det.slice(iCard);
  const rowRe = new RegExp(`^\\s*(\\d{2})/(\\d{2})\\s+(.*?)\\s+(?:Parcela\\s+(\\d{1,2})\\s+de\\s+(\\d{1,2})\\s+)?R\\$\\s*${AMT}\\s*$`);
  // Movimentações (pagamentos e créditos): em alguns leitores de PDF o valor sobe uma linha em relação à descrição; por isso descrições e valores são lidos em ordem e pareados 1 a 1
  // (só se a quantidade bater; senão a fatura é recusada). Tipos aceitos: pagamento/débito automático da fatura e "Crédito concedido".
  const rows = []; let credits = 0, payments = 0; const seen = {};
  const mvDesc = moves.map((s) => /^\s*(\d{2})\/(\d{2})\s+(\S.*?)(?:\s{2,}R\$.*)?$/.exec(s)).filter((m) => m && !/^Data\b/.test(m[3]));
  const mvAmt = []; for (const s of moves) for (const a of s.matchAll(new RegExp(`R\\$\\s*${AMT}`, 'g'))) mvAmt.push(cents(a[1]));
  if (mvDesc.length !== mvAmt.length) return { status: 'recusado', reason: 'Movimentações da fatura (pagamentos/créditos) não puderam ser pareadas com seus valores: fatura não importada.' };
  for (let i = 0; i < mvDesc.length; i++) {
    const m = mvDesc[i]; const desc = m[3].replace(/\s+/g, ' ').trim(); const c = mvAmt[i];
    if (/^(Pagamento|D[eé]bito autom[aá]tico)/i.test(desc)) { // pagamento da fatura anterior/antecipado: vira linha kind 'pagamento' (não entra em consumos nem em nenhum total de fatura); a soma da conferência segue igual
      payments += c; if (!(c > 0)) continue; const date = purchaseDate(+m[1], +m[2], due, null); const k0 = L.sha(['mp-pdf', due, date, 'Pagamento da fatura', c].join('|')); const occ = seen[k0] = (seen[k0] || 0) + 1;
      rows.push({ date, desc: 'Pagamento da fatura', raw: desc, merchant: 'Pagamento da fatura', base: 'Pagamento da fatura', amount: money2(c), kind: 'pagamento', inst_n: null, inst_total: null, uid: `${k0}#${occ}` }); continue;
    }
    if (!/^Cr[eé]dito concedido/i.test(desc) || !(c > 0)) return { status: 'recusado', reason: `Movimentação não reconhecida na fatura ("${desc.slice(0, 40)}"): não importada.` };
    credits += c; const date = purchaseDate(+m[1], +m[2], due, null); const k0 = L.sha(['mp-pdf', due, date, 'Crédito concedido', c].join('|')); const occ = seen[k0] = (seen[k0] || 0) + 1;
    rows.push({ date, desc: 'Crédito concedido (estorno)', raw: desc, merchant: 'Crédito concedido', base: 'Crédito concedido', amount: money2(c), kind: 'estorno', inst_n: null, inst_total: null, uid: `${k0}#${occ}` });
  }
  let buyC = 0; const totals = [];
  for (const s of buys) {
    const tm = new RegExp(`^\\s*Total\\s+R\\$\\s*${AMT}\\s*$`).exec(s); if (tm) { totals.push(cents(tm[1])); continue; }
    const m = rowRe.exec(s); if (!m) continue;
    const desc = m[3].replace(/\s+/g, ' ').trim(); const n = m[4] ? +m[4] : null, tot = m[5] ? +m[5] : null; const c = cents(m[6]);
    if (!desc || c === null || c <= 0) continue;
    if (n !== null && (tot < 2 || n < 1 || n > tot)) return { status: 'recusado', reason: `Parcela inválida (${n} de ${tot}) no PDF: não importada.` };
    const date = purchaseDate(+m[1], +m[2], due, n); const k0 = L.sha(['mp-pdf', due, date, desc, c, n, tot].join('|')); const occ = seen[k0] = (seen[k0] || 0) + 1;
    buyC += c;
    rows.push({ date, desc: n ? `${desc} - Parcela ${n}/${tot}` : desc, raw: desc, merchant: L.merchantOf(desc), base: desc, amount: money2(c), kind: 'despesa', inst_n: n, inst_total: tot, uid: `${k0}#${occ}` });
  }
  // Encargos do resumo (juros do mês anterior, tarifas e multa por atraso) viram linhas de despesa na data do vencimento: o total do mês fecha com o "Total" do PDF.
  for (const [label, c] of [['Juros do mês anterior', juros], ['Tarifas e encargos', tarifas], ['Multas por atraso', multas]]) {
    if (!(c > 0)) continue; const k0 = L.sha(['mp-pdf', due, due, label, c].join('|'));
    rows.push({ date: due, desc: label, raw: label, merchant: label, base: label, amount: money2(c), kind: 'despesa', inst_n: null, inst_total: null, uid: `${k0}#1` });
  }
  // validação: nada de aproximação, tudo em centavos
  const problems = [];
  // Alguns leitores de PDF desalinham o rótulo "Parcela n de m" e o valor de linhas vizinhas: a soma continua fechando, mas os valores trocam de lugar.
  // Parcelas do MESMO contrato (loja + total + data) só diferem em centavos; diferença maior = leitura desalinhada, recusa.
  const byBuy = new Map();
  for (const r of rows) if (r.kind === 'despesa' && r.inst_total) { const k = `${r.base}|${r.inst_total}|${r.date}`; if (!byBuy.has(k)) byBuy.set(k, []); byBuy.get(k).push(r.amount); }
  for (const [k, a] of byBuy) if (Math.max(...a) - Math.min(...a) > Math.max(0.10, 0.01 * Math.max(...a)) + 1e-9) problems.push(`parcelas de ${k.split('|')[0]} com valores muito diferentes (leitura desalinhada do PDF; use o poppler)`);
  if (rows.some((r) => r.kind === 'despesa' && !r.inst_total && /Parcela/i.test(r.base))) problems.push('descrição com "Parcela" sem número');
  if (buyC !== consumos) problems.push(`soma das compras ${fmtBR(buyC)} ≠ consumos ${fmtBR(consumos)}`);
  if (totals.some((x) => x !== consumos)) problems.push('o total da tabela de compras difere dos consumos');
  const calc = prev + consumos + juros + tarifas + multas - pagCred;
  if (calc !== total) problems.push(`fatura anterior + consumos + encargos − pagamentos/créditos = ${fmtBR(calc)} ≠ total ${fmtBR(total)}`);
  if (credits > pagCred || payments + credits !== pagCred) problems.push('pagamentos e créditos não batem com o resumo');
  if (!rows.some((r) => r.kind === 'despesa') && consumos > 0) problems.push('nenhuma compra lida');
  if (problems.length) return { status: 'recusado', reason: `A conta não fecha (${problems.join('; ')}): fatura não importada.` };
  const head = /R\$\s*([\d.]+,\d{2})\s+(\d{2}\/\d{2}\/\d{4})\s+R\$\s*([\d.]+,\d{2})/.exec(lines.slice(0, 40).join('\n'));
  const last4 = (/Cart[aã]o\s+\S+\s+\[\*+(\d{4})\]/.exec(t) || [])[1] || null;
  return {
    status: 'ok',
    parsed: { format: 'pdf', holder, source: 'Mercado Pago', acct: '', last4: '', org: 'Mercado Pago', dtserver: null, open: false, dtasof: due, rows, balance: { amount: money2(-total), date: due.replace(/-/g, '') } },
    check: { consumos: money2(consumos), creditos: money2(credits), encargos: money2(tarifas + multas + juros), total: money2(total), anterior: money2(prev), pagamentos: money2(pagCred - credits) },
    suggest: { limit: head ? money2(cents(head[3])) : null, last4 },
  };
}

// Alocação provada pelo emissor (G2/T11/T19), a partir do resumo conferido: fatura anterior zerada = todo pagamento é adiantamento DESTA fatura; pagamentos > anterior e exatamente UMA linha
// com a diferença = só ela é adiantamento desta fatura. O resto não tem prova (o sync propõe a fatura anterior como 'sugerido'). Devolve [{ uid, evidence }].
function paymentAllocations(check, rows) {
  const pays = (rows || []).filter((r) => r.kind === 'pagamento'); if (!pays.length || !check) return [];
  const cents2 = (v) => Math.round(Number(v) * 100); const prev = cents2(check.anterior), paid = cents2(check.pagamentos);
  if (prev === 0) return pays.map((r) => ({ uid: r.uid, evidence: ['fatura anterior zerada no PDF'] }));
  const extra = paid - prev; const hit = extra > 0 ? pays.filter((r) => cents2(r.amount) === extra) : [];
  return hit.length === 1 ? [{ uid: hit[0].uid, evidence: ['pagamentos maiores que a fatura anterior no PDF'] }] : [];
}

module.exports = { SYNC_TIMEOUT_MS, READER_PROBE_MS, warmReader, readerId, pdftotextBin, chooseReader, detectReader, isPopplerText, readPdfText, readPdfTextSync, parseMercadoPago, purchaseDate, MAX_PDF_BYTES, PARSER_VERSION, paymentAllocations };
