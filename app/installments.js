'use strict';
// Reconstrói as projeções de parcelas a partir dos lançamentos reais (importados ou manuais).
// Série ENCERRADA: se o mesmo cartão tem fatura FECHADA (OFX com saldo; 'Próxima Fatura', CSV do Nubank e lançamento manual não contam) no mês da próxima parcela ou depois
// e a série não aparece nela, nada mais é projetado (adiantada, estornada, cancelada). Mês passado nunca recebe projeção.
// Contrato = cartão + loja + total de parcelas + compra (data exata; ±3 dias só se uma data for derivada) + valor (centavos de arredondamento). Projeção de k = mês real da última parcela + (k - n).
const L = require('./lib');
const Clock = require('./clock');
const Carry = require('./carryover');

const TOL = 0.05;
// Só compõe o `inst_key` (chave persistida: não mudar o formato). Parcelas reais entram como vêm (centavos residuais incluídos) e a projeção copia a última parcela real; comparações de valor usam tolerância (TOL/PAIR_TOL), não soma. Ver money.js (splitCents: resto na última).
const cents = (v) => Math.round(v * 100);

// Último mês de fatura fechada de cada cartão (imports de OFX com saldo informado e que não é a aberta).
function lastClosedByCard(db) {
  const m = new Map();
  for (const r of db.prepare('SELECT card_id, MAX(month) m FROM imports WHERE open=0 AND balance IS NOT NULL AND card_id IS NOT NULL AND month IS NOT NULL GROUP BY card_id').all()) m.set(r.card_id, r.m);
  return m;
}

// Parcela digitada à mão x a MESMA parcela real (importada): conta e projeta uma vez só. Par seguro = mesmo cartão, mesmo n/total, data EXATA e valor a ±0,10, pareado 1 a 1.
// A real prevalece e herda categoria manual e ignorado; a linha digitada vai para tx_superseded (desfazer: restoreSuperseded) em vez de ser apagada. Quase-par não é fundido.
const PAIR_TOL = 0.10;
function pairManualReal(db) {
  const blocked = new Set(db.prepare('SELECT uid FROM tx_superseded WHERE restored=1').all().map((r) => r.uid));
  const rows = db.prepare("SELECT * FROM tx WHERE projected=0 AND kind='despesa' AND inst_total>1 AND card_id IS NOT NULL").all();
  const reals = rows.filter((r) => !r.manual); const mans = rows.filter((r) => r.manual && !blocked.has(r.uid)).sort((a, b) => a.id - b.id);
  if (!mans.length || !reals.length) return 0;
  const taken = new Set(); let n = 0;
  for (const m of mans) {
    let best = null;
    for (const r of reals) {
      if (taken.has(r.id) || r.card_id !== m.card_id || r.inst_n !== m.inst_n || r.inst_total !== m.inst_total || r.date !== m.date) continue;
      const d = Math.abs(r.amount - m.amount); if (d > PAIR_TOL + 1e-9) continue;
      if (!best || d < best.d - 1e-9) best = { r, d };
    }
    if (!best) continue;
    taken.add(best.r.id); const r = best.r;
    if (m.cat_manual && !r.cat_manual) db.prepare('UPDATE tx SET category=?, cat_manual=1 WHERE id=?').run(m.category, r.id);
    if (m.ignored) db.prepare('UPDATE tx SET ignored=1 WHERE id=?').run(r.id);
    db.prepare("INSERT OR REPLACE INTO tx_superseded(uid,real_uid,row_json,at,restored) VALUES(?,?,?,datetime('now','localtime'),0)").run(m.uid, r.uid, JSON.stringify(m));
    db.prepare('UPDATE OR IGNORE rec_links SET uid=? WHERE uid=?').run(r.uid, m.uid); db.prepare('DELETE FROM rec_links WHERE uid=?').run(m.uid);
    db.prepare('DELETE FROM tx WHERE id=?').run(m.id); n++;
  }
  return n;
}
// Se a real que substituiu a manual sumiu (arquivo trocado/recusado), a manual volta sozinha.
function restoreOrphans(db) {
  for (const s of db.prepare('SELECT uid,real_uid,row_json FROM tx_superseded WHERE restored=0').all()) {
    if (db.prepare('SELECT 1 x FROM tx WHERE uid=?').get(s.real_uid)) continue;
    insertRow(db, JSON.parse(s.row_json)); db.prepare('DELETE FROM tx_superseded WHERE uid=?').run(s.uid);
  }
}
function insertRow(db, row) {
  const r = { ...row }; delete r.id; const cols = Object.keys(r);
  db.prepare(`INSERT OR IGNORE INTO tx(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map((c) => r[c]));
}
function listSuperseded(db) {
  return db.prepare('SELECT uid,real_uid,row_json,at,restored FROM tx_superseded ORDER BY at DESC, uid').all().map((s) => { const m = JSON.parse(s.row_json); return { uid: s.uid, real_uid: s.real_uid, at: s.at, restored: !!s.restored, descr: m.descr, amount: m.amount, date: m.date, inst_n: m.inst_n, inst_total: m.inst_total, card_id: m.card_id, month: m.month }; });
}
// Desfazer: a linha digitada volta; a real do par fica ignorada (para não contar em dobro) e a fusão não é refeita.
function restoreSuperseded(db, uid) {
  const s = db.prepare('SELECT uid,real_uid,row_json,restored FROM tx_superseded WHERE uid=?').get(uid); if (!s || s.restored) return null;
  insertRow(db, JSON.parse(s.row_json));
  db.prepare("UPDATE tx SET ignored=1, note=COALESCE(note || ' · ', '') || 'Ignorada: a parcela digitada à mão foi restaurada' WHERE uid=?").run(s.real_uid);
  db.prepare('UPDATE tx_superseded SET restored=1 WHERE uid=?').run(uid); return { uid, real_uid: s.real_uid };
}
// Excluir parcelamento digitado à mão (contrato inteiro): as parcelas manuais saem e as projeções são refeitas (somem se não há parcela real).
function deleteManualContract(db, key) {
  const r = db.prepare('DELETE FROM tx WHERE inst_key=? AND manual=1 AND projected=0 AND inst_total>1').run(key); return Number(r.changes);
}

function rebuildInstallments(db, categorize) {
  restoreOrphans(db); pairManualReal(db);
  const nowM = Clock.nowMonth();
  const lastClosed = lastClosedByCard(db);
  const pendingPast = Carry.pendingPast(db, nowM); // mês passado, depois da âncora, sem fatura do cartão ainda: a parcela continua valendo
  // cópia marcada pela dedupe entre arquivos (mesma compra em CSV e OFX) não é outra parcela: sem isto a projeção sai em dobro
  const real = db.prepare("SELECT * FROM tx WHERE projected=0 AND kind='despesa' AND inst_total>1 AND inst_n>=1 AND inst_n<=inst_total AND NOT (ignored=1 AND COALESCE(note,'') LIKE 'duplicata%') ORDER BY month, id").all();
  const keep = new Map(db.prepare('SELECT uid,category,cat_manual,ignored FROM tx WHERE projected=1').all().map((r) => [r.uid, r]));
  // marcas de projeções cujo uid mudou (formato antigo com c0/c1, ou loja genérica -> específica): cartão|total|origem|k#cópia, só se for único
  const altOf = (uid) => { const p = uid.split('|'); if (p[0] !== 'proj' || p.length !== 7) return null; const origin = /^c\d+$/.test(p[4]) ? p[5] : p[4]; return `${p[1]}|${p[3]}|${origin}|${p[6]}`; };
  const keepAlt = new Map(); for (const [uid, r] of keep) { const a = altOf(uid); if (a) { if (!keepAlt.has(a)) keepAlt.set(a, []); keepAlt.get(a).push({ uid, ...r }); } }
  const usedOld = new Set();
  db.exec('DELETE FROM tx WHERE projected=1');
  const groups = new Map();
  for (const r of real) {
    // o país no fim do MEMO ("... OSASCO BR") some em alguns extratos (fatura aberta): não pode separar o mesmo contrato
    const g = `${r.card_id ?? `S:${r.source}`}|${r.inst_total}`; // a loja entra na comparação (sameBuy): lançamento manual genérico "MERCADO LIVRE" consolida com "MERCADOLIVRE*LOJA"
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  const setKey = db.prepare('UPDATE tx SET inst_key=? WHERE id=?');
  const ins = db.prepare(`INSERT INTO tx(uid,source,date,charge_date,month,due_date,descr,base,merchant,amount,kind,category,cat_manual,modality,inst_n,inst_total,inst_key,
    projected,manual,ignored,file,card_id,due_real) VALUES(?,?,?,?,?,?,?,?,?,?,'despesa',?,?,?,?,?,?,1,?,?,?,?,0)`);
  let created = 0; const usedKeys = new Map();
  for (const [g, rows] of groups) {
    // Cada linha real é uma parcela; contrato = mesma loja + total de parcelas + COMPRA (data ±3 dias, ou mês de origem = mês − (n−1) quando a data não é da compra, como no Nubank).
    // Com a compra confirmada pela data, a diferença de centavos da parcela (arredondamento: a 1ª costuma levar o resto) cabe em max(0,10; 1%); sem data, vale a tolerância de 0,05.
    // Duas linhas com o MESMO n no MESMO arquivo são compras distintas (nunca se fundem). Valor projetado = o da última parcela real do contrato.
    const idx = rows.map((_, i) => i); const find = (i) => { while (idx[i] !== i) { idx[i] = idx[idx[i]]; i = idx[i]; } return i; };
    const originOf = (r) => L.addMonthsYM(r.month, -(r.inst_n - 1));
    const storeOf = (r) => L.norm(r.base).replace(/\s+BR$/, '');
    const generic = (s) => s.replace(/ /g, '') === 'MERCADOLIVRE'; // descrição genérica (digitada à mão): casa com qualquer loja do Mercado Livre
    const storeOK = (sa, sb) => sa === sb || (generic(sa) && /^MERCADO ?LIVRE/.test(sb)) || (generic(sb) && /^MERCADO ?LIVRE/.test(sa));
    const sameBuy = (a, b) => {
      if (!storeOK(storeOf(a), storeOf(b))) return false;
      if (a.inst_n === b.inst_n && (a.file || '') === (b.file || '') && !(a.manual && b.manual && a.id === b.id)) return false; // mesmo n no mesmo arquivo: compras distintas
      const dAmt = Math.abs(a.amount - b.amount); const oa = originOf(a), ob = originOf(b);
      const dd = Math.abs(Date.parse(`${a.date}T12:00:00Z`) - Date.parse(`${b.date}T12:00:00Z`)) / 864e5;
      // data de compra EXATA quando as duas são confiáveis (OFX, PDF, manual); ±3 dias só quando uma é derivada (CSV do Nubank traz a data da fatura)
      const tolDays = /\.csv$/i.test(a.file || '') || /\.csv$/i.test(b.file || '') ? 3 : 0;
      const datesAgree = dd <= tolDays && (oa === ob || L.addMonthsYM(oa, 1) === ob || L.addMonthsYM(ob, 1) === oa);
      return (datesAgree && dAmt <= Math.max(0.10, 0.01 * Math.max(a.amount, b.amount)) + 1e-9) || (oa === ob && dAmt <= TOL + 1e-9);
    };
    // loja específica de cada componente (a genérica não conta): a fusão nunca junta duas lojas específicas diferentes
    const spec = rows.map((r) => (generic(storeOf(r)) ? null : storeOf(r)));
    for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
      const ri = find(i), rj = find(j); if (ri === rj || !sameBuy(rows[i], rows[j])) continue;
      if (spec[ri] && spec[rj] && spec[ri] !== spec[rj]) continue;
      idx[rj] = ri; spec[ri] = spec[ri] || spec[rj];
    }
    // a fusão por transitividade nunca pode juntar duas linhas com o mesmo n no mesmo arquivo: se juntou, separa o contrato em partes por arquivo+n (pareamento 1 a 1)
    const comp = new Map(); rows.forEach((r, i) => { const k = find(i); if (!comp.has(k)) comp.set(k, []); comp.get(k).push(r); });
    const clusters = [];
    for (const rs0 of comp.values()) {
      const seen = new Map(); const bad = rs0.some((r) => { const k = `${r.inst_n}|${r.file || ''}`; if (seen.has(k)) return true; seen.set(k, 1); return false; });
      if (!bad) { clusters.push(rs0); continue; }
      const parts = []; for (const r of rs0.slice().sort((a, b) => a.inst_n - b.inst_n || a.id - b.id)) { const p = parts.find((x) => !x.some((y) => y.inst_n === r.inst_n && (y.file || '') === (r.file || '')) && sameBuy(x[x.length - 1], r)) || (parts.push([]), parts[parts.length - 1]); p.push(r); }
      clusters.push(...parts);
    }
    clusters.sort((a, b) => (originOf(a[0]) < originOf(b[0]) ? -1 : originOf(a[0]) > originOf(b[0]) ? 1 : a[0].id - b[0].id));
    const dupBy = new Map();
    clusters.forEach((rs) => {
      rs.sort((a, b) => a.inst_n - b.inst_n || a.id - b.id);
      const origin = rs.map(originOf).sort()[0];
      const maxN = Math.max(...rs.map((r) => r.inst_n));
      const last = rs.filter((r) => r.inst_n === maxN);
      const store = rs.map(storeOf).find((x) => !generic(x)) || storeOf(rs[0]); const [gCard, gTotal] = g.split('|');
      const stable = `${gCard}|${store}|${gTotal}|${origin}`; const dj = dupBy.get(stable) || 0; dupBy.set(stable, dj + 1); // uid estável: não depende de outros contratos da mesma loja
      let key = `${gCard}|${store}|${gTotal}|${cents(last[last.length - 1].amount)}|${origin}`; // duas compras iguais (mesmo dia, mesmo n/total) são contratos separados: chave com sufixo
      const nUsed = usedKeys.get(key) || 0; usedKeys.set(key, nUsed + 1); if (nUsed) key += `#${nUsed + 1}`;
      for (const r of rs) setKey.run(key, r.id);
      const closedTo = last[0].card_id != null ? lastClosed.get(last[0].card_id) : null;
      if (closedTo && closedTo >= L.addMonthsYM(last[0].month, 1)) return; // série encerrada: fatura fechada posterior sem a parcela
      const ref = last[last.length - 1];
      for (let k = maxN + 1; k <= ref.inst_total; k++) {
        const month = L.addMonthsYM(ref.month, k - maxN);
        if (month < nowM && !pendingPast(last[0].card_id, month)) continue; // mês passado (antes da âncora ou já com fatura do cartão) nunca recebe projeção
        const due = ref.due_date ? L.addMonths(ref.due_date, k - maxN) : null;
        for (let copy = 1; copy <= last.length; copy++) {
          const uid = `proj|${stable}|d${dj}|${k}#${copy}`;
          let old = keep.get(uid);
          if (!old) { const alt = keepAlt.get(altOf(uid)); if (alt && alt.length === 1 && !usedOld.has(alt[0].uid)) old = alt[0]; }
          if (old) usedOld.add(old.uid || uid); const cat = old && old.cat_manual ? old.category : categorize(ref.base);
          ins.run(uid, ref.source, due || `${month}-01`, due || `${month}-01`, month, due, `${ref.base} (parcela ${k}/${ref.inst_total} — projetada)`, ref.base,
            ref.merchant || ref.base, ref.amount, cat, old ? old.cat_manual : 0,
            L.modalityOf({ desc: ref.base, inst_total: ref.inst_total }, cat), k, ref.inst_total, key, ref.manual, old ? old.ignored : 0, ref.file, ref.card_id);
          created++;
        }
      }
    });
  }
  return created;
}

module.exports = { rebuildInstallments, listSuperseded, restoreSuperseded, deleteManualContract };
