'use strict';
// Utilitários puros, categorias e parsers (OFX / CSV). Sem efeitos colaterais ao carregar.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CATS = [
  ['Alimentação fora', '#e8710a'], ['Supermercado', '#10b981'], ['Saúde', '#ec4899'],
  ['Transporte', '#2563eb'], ['Carro', '#0ea5e9'], ['Seguros', '#8b5cf6'],
  ['Assinaturas e digital', '#06b6d4'], ['Compras', '#d4a017'], ['Cuidado pessoal', '#f472b6'],
  ['Academia', '#84cc16'], ['Empréstimo / limite convertido', '#dc2626'], ['Taxas e juros', '#b45309'],
  ['Outros', '#64748b'],
];

// Regras padrão GENÉRICAS (redes e marcas conhecidas). Estabelecimentos do dono entram por seed.local.js (rules = lista completa que substitui esta).
const SEED_RULES = [
  ['IFD ', 'Delivery'], ['IFOOD', 'Delivery'], ['99FOOD', 'Delivery'], ['RAPPI', 'Delivery'], ['KEETA', 'Delivery'],
  ['RESTAURANTE', 'Restaurantes/bares'],
  ['SUPERMERCADO', 'Supermercado'], ['ATACADAO', 'Supermercado'], ['CARREFOUR', 'Supermercado'], ['ASSAI', 'Supermercado'],
  ['FARMAC', 'Saúde'], ['DROG', 'Saúde'], ['FARMA', 'Saúde'], ['HOSPITAL', 'Saúde'], ['UBER', 'Transporte'], ['VELOE', 'Transporte'],
  ['POSTO', 'Combustível'], ['PETRO', 'Combustível'], ['AUTO POST', 'Combustível'], ['SEGUROS', 'Seguros'],
  // Compra no Google/Amazon só vira "Assinaturas" quando casa com uma recorrência ativa
  ['ANTHROPIC', 'Assinaturas'], ['CLAUDE', 'Assinaturas'], ['GOOGLE', 'Serviços digitais avulsos'], ['AMAZON', 'Serviços digitais avulsos'], ['NETFLIX', 'Assinaturas'], ['SPOTIFY', 'Assinaturas'],
  ['MERCADOLIV', 'Compras'], ['MERCADO LIVRE', 'Compras'], ['SHOPEE', 'Compras'], ['HAVAN', 'Compras'],
  ['WELLHUB', 'Academia'], ['LIMITE CONVERTIDO', 'Empréstimo / limite convertido'], ['JUROS', 'Taxas e juros'], ['IOF', 'Taxas e juros'],
];

const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y, m) => new Date(y, m, 0).getDate();
function addMonths(date, k) {
  let [y, m, d] = date.split('-').map(Number);
  const t = (y * 12 + (m - 1)) + k;
  y = Math.floor(t / 12); m = (t % 12) + 1;
  return ymd(y, m, Math.min(d || 1, daysIn(y, m)));
}
const addMonthsYM = (ym, k) => addMonths(`${ym}-01`, k).slice(0, 7);
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const norm = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const round2 = require('./money').round2; // política única de arredondamento (centavos inteiros, metade se afasta do zero); ver money.js
// Data efetiva de uma receita recorrente: com 'prev_business', sábado/domingo é antecipada para a sexta (só fim de semana; feriados não são considerados).
const incomeDate = (month, day, rule) => {
  const [y, m] = month.split('-').map(Number); const nominal = ymd(y, m, Math.min(Math.max(1, day || 1), daysIn(y, m)));
  if (rule !== 'prev_business') return { nominal, effective: nominal, moved: false };
  const wd = new Date(Date.UTC(y, m - 1, +nominal.slice(8))).getUTCDay(); // 0 domingo, 6 sábado
  const back = wd === 6 ? 1 : wd === 0 ? 2 : 0;
  if (!back) return { nominal, effective: nominal, moved: false };
  const d = new Date(Date.UTC(y, m - 1, +nominal.slice(8) - back));
  return { nominal, effective: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, moved: true };
};
// Faixa plausível de ano (2000–2100): '0001-01', '2026-13' e '9999-12' não passam em nenhuma rota.
const YEAR_MIN = 2000, YEAR_MAX = 2100;
const validDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof s === 'string' ? s : ''); return !!m && +m[1] >= YEAR_MIN && +m[1] <= YEAR_MAX && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= daysIn(+m[1], +m[2]); };
// Fragmento SQL: linhas gravadas com mês inválido (2026-13, 0001-01) ficam fora dos cálculos (o resumo avisa).
const OK_MONTH_SQL = "length(month)=7 AND substr(month,5,1)='-' AND substr(month,1,4) BETWEEN '2000' AND '2100' AND substr(month,6,2) BETWEEN '01' AND '12'";
const isYM = (s) => { const m = /^(\d{4})-(\d{2})$/.exec(typeof s === 'string' ? s : ''); return !!m && +m[1] >= YEAR_MIN && +m[1] <= YEAR_MAX && +m[2] >= 1 && +m[2] <= 12; };

// "1.234,56" / "- 654,32" / "98.76" -> número (NaN se inválido). Número de verdade passa como está (0.125 e 1.234 não são milhar).
function parseMoney(s) {
  if (typeof s === 'number') return Number.isFinite(s) ? s : NaN;
  s = String(s).replace(/\s/g, '').replace(/^R\$/, '');
  if (!/^[-+]?[\d.,]+$/.test(s)) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^[-+]?[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return Number(s);
}

// Parser CSV com aspas (RFC 4180): devolve array de registros (arrays de campos)
function parseCSV(text) {
  const recs = []; let rec = [], f = '', q = false, any = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') { q = true; any = true; }
    else if (c === ',') { rec.push(f); f = ''; any = true; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      if (any || f) { rec.push(f); recs.push(rec); }
      rec = []; f = ''; any = false;
    } else { f += c; any = true; }
  }
  if (any || f) { rec.push(f); recs.push(rec); }
  return recs;
}

// Extrai parcela n/m e devolve descrição sem o trecho de parcela
function parseInstallment(desc) {
  const m = desc.match(/\bPARC\s*(\d{1,2})\/(\d{1,2})\b/i) || desc.match(/[-\s]*Parcela\s*(\d{1,2})\/(\d{1,2})\s*$/i) || desc.match(/\s-\s(\d{1,2})\/(\d{1,2})\s*$/);
  if (!m) return { n: null, total: null, base: desc.trim() };
  const base = desc.replace(m[0], ' ').replace(/\s+/g, ' ').replace(/[-\s]+$/, '').trim();
  return { n: +m[1], total: +m[2], base };
}

// Nome limpo do estabelecimento a partir do MEMO bruto do Ourocard (colunas fixas: nome 23 / cidade 14 / país 2)
function merchantOf(raw) {
  raw = String(raw).replace(/\s+$/, '');
  let name;
  const pm = raw.match(/^(.*?)\s*\bPARC\s*\d{1,2}\/\d{1,2}\b/i);
  if (pm) name = pm[1];
  else if (raw.length >= 37 && /\s[A-Za-z]{2}$/.test(raw)) name = raw.slice(0, 23);
  else name = raw.replace(/\s+[A-Za-z]{2}$/, '');
  name = name.replace(/\s+/g, ' ').replace(/\*+$/, '').trim();
  const ifd = name.match(/^IFD\s+[\d\s]*(.*)$/i);
  if (ifd) name = ifd[1].trim().length >= 3 ? ifd[1].trim() : 'IFD';
  return name || raw.replace(/\s+/g, ' ').trim();
}

const last4Of = (s) => { const d = String(s || '').replace(/\D/g, ''); return d.length >= 4 ? d.slice(-4) : ''; };

function guessSource(file, acct) {
  const f = norm(file);
  if (f.includes('NUBANK')) return 'Nubank';
  if (/\bELO\b|OUROCARD[_ ]ELO/.test(f.replace(/_/g, ' '))) return 'Ourocard Elo';
  if (/\bVISA\b/.test(f.replace(/_/g, ' '))) return 'Ourocard Visa';
  if (f.includes('MASTERCARD')) return 'Ourocard Mastercard';
  return acct ? `Cartão ${last4Of(acct)}` : 'Outro';
}

const ofxDate = (s) => { const m = /^(\d{4})(\d{2})(\d{2})/.exec(s || ''); return m && validDate(`${m[1]}-${m[2]}-${m[3]}`) ? `${m[1]}-${m[2]}-${m[3]}` : null; };

// OFX -> { source, acct, last4, org, dtasof, dtserver, rows:[{date,desc,raw,merchant,base,amount,kind,inst_n,inst_total,uid}], balance }
// Nenhuma linha traz mês: todas pertencem à fatura cujo vencimento é DTASOF (ou calculado pelo importador).
function parseOFX(text, file) {
  const acct = (text.match(/<ACCTID>\s*(\S+)/) || [])[1] || '';
  const org = ((text.match(/<ORG>([^\n<]*)/) || [])[1] || '').trim();
  const bal = text.match(/<LEDGERBAL>\s*<BALAMT>([-\d.,]+)(?:<\/BALAMT>)?\s*<DTASOF>(\d+)/);
  const dtserver = ofxDate((text.match(/<DTSERVER>(\d+)/) || [])[1]);
  const rows = []; const seen = {}; const isCard = /<CCACCTFROM>/i.test(text);
  for (const b of text.matchAll(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/g)) {
    const g = (k) => ((b[1].match(new RegExp(`<${k}>([^\\n<]*)`)) || [])[1] || '').trim();
    const dt = ofxDate(g('DTPOSTED')); const amt = parseMoney(g('TRNAMT'));
    if (!dt || !isFinite(amt)) continue;
    const name = g('NAME'); // extrato de conta: "Pix - Enviado", "Pix - Recebido"...
    const raw = ((b[1].match(/<MEMO>([^\n<]*)/) || [])[1] || '').replace(/\s+$/, '');
    const memo = raw.replace(/\s+/g, ' ').trim();
    const inst = parseInstallment(memo);
    // Pagamento da fatura: positivo com PGTO/PAGAMENTO no texto. Na "Próxima Fatura" do Ourocard o MESMO pagamento vem NEGATIVO (sinal de compra), mas com
    // TRNTYPE=CREDIT e texto começando por PGTO/PAGTO/PAGAMENTO: só a combinação dos dois sinais (e só em extrato de cartão) vira pagamento; nenhum sozinho decide.
    const isPay = (amt > 0 && /PGTO|PAGAMENTO/i.test(memo)) || (amt < 0 && isCard && /^CREDIT$/i.test(g('TRNTYPE')) && /^(PGTO|PAGTO|PAGAMENTO)\b/i.test(memo));
    const k0 = sha([acct, dt, amt, memo].join('|'));
    const occ = seen[k0] = (seen[k0] || 0) + 1;
    rows.push({
      date: dt, desc: memo, name, signed: round2(amt), raw, merchant: merchantOf(raw), base: inst.base, amount: round2(Math.abs(amt)),
      kind: isPay ? 'pagamento' : (amt > 0 ? 'estorno' : 'despesa'),
      inst_n: inst.n, inst_total: inst.total, uid: `${k0}#${occ}`,
    });
  }
  // Fatura ABERTA ("Próxima Fatura"): nome contém PROXIMA ou saldo zero com lançamentos. Nela DTASOF é a data da última compra, NUNCA o vencimento.
  const open = /PROXIMA/.test(norm(file)) || (!!bal && parseMoney(bal[1]) === 0 && rows.length > 0);
  // Extrato de CONTA CORRENTE (BANKACCTFROM, sem CCACCTFROM): não é fatura de cartão; o importador só usa o saldo (âncora do saldo em conta).
  const bank = /<BANKACCTFROM>/i.test(text) && !/<CCACCTFROM>/i.test(text);
  // Identidade da origem do extrato de conta (campos limpos; `acct` acima NÃO muda, pois entra no uid de cada linha). O número da conta só vive em memória: quem grava guarda hash + máscara (origins.js).
  const blk = (text.match(/<BANKACCTFROM>([\s\S]*?)(?:<\/BANKACCTFROM>|$)/i) || [])[1] || '';
  const tg = (s, k) => ((s.match(new RegExp(`<${k}>\\s*([^<\\s]+)`, 'i')) || [])[1] || '').trim();
  const bankOrigin = bank ? { bankId: tg(blk, 'BANKID'), branchId: tg(blk, 'BRANCHID'), acctId: tg(blk, 'ACCTID'), org, curdef: tg(text, 'CURDEF').toUpperCase() } : null;
  return {
    format: 'ofx', bank, bankOrigin, bankBalance: bank && bal ? { amount: parseMoney(bal[1]), date: ofxDate(bal[2]) } : null,
    source: guessSource(file, acct), acct, last4: last4Of(acct), org, dtserver, open,
    dtasof: bal && !open ? ofxDate(bal[2]) : null, rows, balance: bal ? { amount: parseMoney(bal[1]), date: bal[2] } : null,
  };
}

// CSV estilo Nubank (date,title,amount[,category]). Vencimento = data no nome do arquivo (AAAA-MM-DD).
function parseNubankCSV(text, file) {
  const recs = parseCSV(text.replace(/^﻿/, ''));
  const head = (recs[0] || []).map((h) => h.trim().toLowerCase());
  const ix = { date: head.indexOf('date'), title: head.indexOf('title'), amount: head.indexOf('amount') };
  if (ix.date < 0 || ix.title < 0 || ix.amount < 0) Object.assign(ix, { date: 0, title: 1, amount: head.length - 1 });
  const source = guessSource(file, '');
  const key = source === 'Outro' ? norm(String(file).replace(/\.csv$/i, '').replace(/\d{4}-\d{2}-\d{2}|\(\d+\)/g, '')) : source;
  const rows = []; const seen = {};
  for (const r of recs.slice(1)) {
    const date = (r[ix.date] || '').trim(); const title = (r[ix.title] || '').replace(/\s+/g, ' ').trim(); const amt = parseMoney(r[ix.amount] || '');
    if (!validDate(date) || !title || !isFinite(amt)) continue;
    const inst = parseInstallment(title);
    const k0 = sha([key, date, title, amt].join('|'));
    const occ = seen[k0] = (seen[k0] || 0) + 1;
    rows.push({
      date, desc: title, raw: title, merchant: inst.base, base: inst.base, amount: round2(Math.abs(amt)),
      kind: amt < 0 ? (/estorno|devolu|reembolso/i.test(title) && !/pagamento/i.test(title) ? 'estorno' : 'pagamento') : 'despesa', inst_n: inst.n, inst_total: inst.total, uid: `${k0}#${occ}`,
    });
  }
  const dn = String(file).match(/(\d{4}-\d{2}-\d{2})/);
  return { format: 'csv', source, acct: '', last4: '', org: '', dtserver: null, dtasof: dn && validDate(dn[1]) ? dn[1] : null, rows, balance: null };
}

function modalityOf(r, category) {
  if (category === 'Pix no crédito') return 'Pix no crédito';
  const d = norm(r.desc);
  if (/LIMITE CONVERTIDO/.test(d)) return 'Empréstimo (limite convertido)';
  if (/^PIX|SAQUE PIX|^JUROS|^IOF(?!.*EXTERIOR)/.test(d)) return 'PIX / saque no crédito';
  if (r.inst_total && r.inst_total > 1) return 'Crédito parcelado';
  return 'Crédito à vista';
}

// ---------- marcas (public/logos/manifest.json, opcional e lido sob demanda) ----------
const MANIFEST_PATH = path.join(__dirname, 'public', 'logos', 'manifest.json');
let mfCache = { mtime: -1, list: [] };
function loadManifest(p = MANIFEST_PATH) {
  try {
    const st = fs.statSync(p);
    if (st.mtimeMs === mfCache.mtime && p === mfCache.path) return mfCache.list;
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    const list = (Array.isArray(data) ? data : []).filter((e) => e && typeof e.key === 'string' && typeof e.name === 'string' && Array.isArray(e.patterns))
      .map((e) => ({ key: e.key, name: e.name, file: typeof e.file === 'string' && /^[\w.-]+$/.test(e.file) ? e.file : null, color: typeof e.color === 'string' ? e.color : null,
        pats: e.patterns.map((x) => String(x).toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')).filter(Boolean) }));
    mfCache = { mtime: st.mtimeMs, list, path: p };
    return list;
  } catch { return []; }
}
// Casa na ORDEM do manifest. Todo pattern exige fronteira de palavra no início; os curtos (<=4) também no fim.
const patRe = new Map(); // regex compilada uma vez por padrão (antes: nova a cada chamada x cada marca)
const brandMemo = new WeakMap(); // por lista do manifest: descrição -> marca (uma lista nova invalida tudo)
function brandOf(descr, manifest) {
  const list = manifest || loadManifest(); const key = String(descr);
  let memo = brandMemo.get(list); if (!memo) { memo = new Map(); brandMemo.set(list, memo); }
  if (memo.has(key)) { const h = memo.get(key); return h ? { ...h } : null; }
  const d = ` ${norm(descr)} `; let hit = null;
  outer: for (const e of list) {
    const pats = e.pats || (e.patterns || []).map(norm);
    for (const p of pats) {
      let re = patRe.get(p);
      if (!re) {
        const lead = /^[A-Z0-9]/.test(p) ? '(?<![A-Z0-9])' : '';
        const tail = p.trim().length <= 4 && /[A-Z0-9]$/.test(p) ? '(?![A-Z0-9])' : '';
        re = new RegExp(lead + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + tail); patRe.set(p, re);
      }
      if (re.test(d)) { hit = { key: e.key, name: e.name, file: e.file ?? null, color: e.color ?? null }; break outer; }
    }
  }
  if (memo.size > 20000) memo.clear();
  memo.set(key, hit);
  return hit ? { ...hit } : null;
}

// Booleano vindo do JSON: true/false, 1/0, "true"/"false" (texto "false" NÃO é verdadeiro). Outro valor = undefined (a rota responde 400).
function parseBool(v) { if (v === true || v === 1 || v === '1') return true; if (v === false || v === 0 || v === '0') return false; if (typeof v === 'string') { const s = v.trim().toLowerCase(); if (s === 'true' || s === 'sim') return true; if (s === 'false' || s === 'nao' || s === 'não') return false; } return undefined; }
module.exports = {
  parseBool,
  CATS, SEED_RULES, addMonths, addMonthsYM, norm, parseOFX, parseNubankCSV, parseCSV, parseMoney, parseBR: parseMoney, parseInstallment,
  incomeDate, merchantOf, modalityOf, sha, pad, ymd, daysIn, round2, validDate, isYM, OK_MONTH_SQL, last4Of, guessSource, brandOf, loadManifest,
};
