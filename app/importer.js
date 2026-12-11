'use strict';
// Importação de arquivos OFX/CSV: mês = vencimento da fatura, upsert por uid, categorização e projeções.
const fs = require('node:fs');
const path = require('node:path');
const L = require('./lib');
const C = require('./cards');
const { rebuildInstallments } = require('./installments');
const { inTx } = require('./db');
const Rec = require('./recurrences');
const Cat = require('./categories');
const MP = require('./mercadopago');
const localSeed = require('./localseed'); // semente pessoal (seed.local.js, git-ignored)

function createImporter(db, inboxDir) {
  const q1 = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  let RULES = [];
  const loadRules = () => { RULES = db.prepare('SELECT pattern,category FROM rules ORDER BY user DESC, length(pattern) DESC').all(); };
  const categorize = (desc) => { const d = L.norm(desc); const r = RULES.find((x) => d.includes(x.pattern)); return r ? r.category : 'Outros'; };
  // Semeia as regras padrão (user=0). Regras padrão antigas com categoria diferente são corrigidas; regras do usuário (user=1) e categoria manual nunca são tocadas.
  // A correção de categoria das regras padrão roda UMA vez por versão da semente (seed_rules_v4): depois disso, renomear/unir categorias na tela não é desfeito a cada partida.
  function seedRules() {
    let changed = 0;
    const redo = !q1("SELECT 1 x FROM settings WHERE key='seed_rules_v4'");
    const tomb = new Set(db.prepare('SELECT pattern FROM rule_tombstones').all().map((r) => r.pattern));
    for (const [p, c] of (localSeed().rules || L.SEED_RULES)) {
      if (tomb.has(L.norm(p))) continue; // regra apagada pelo usuário não volta
      changed += Number(run('INSERT OR IGNORE INTO rules(pattern,category,user) VALUES(?,?,0)', L.norm(p), c).changes);
      if (redo) changed += Number(run('UPDATE rules SET category=? WHERE pattern=? AND user=0 AND category<>?', c, L.norm(p), c).changes);
    }
    if (redo) run("INSERT INTO settings(key,value) VALUES('seed_rules_v4','1')");
    loadRules();
    if (changed) reclassify();
  }
  function reclassify() {
    loadRules();
    inTx(db, () => {
      for (const r of db.prepare('SELECT id,descr,inst_total,modality FROM tx WHERE cat_manual=0').all()) {
        const c = categorize(r.descr); const mod = c === 'Pix no crédito' ? 'Pix no crédito' : (r.modality === 'Pix no crédito' ? L.modalityOf({ desc: r.descr, inst_total: r.inst_total }) : r.modality);
        run('UPDATE tx SET category=?, modality=? WHERE id=?', c, mod, r.id);
      }
      Rec.applyCategories(db);
    });
  }

  const INS = `INSERT INTO tx(uid,source,date,charge_date,month,due_date,descr,base,merchant,amount,kind,category,modality,inst_n,inst_total,projected,manual,file,note,card_id,due_real)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)`;
  function insertTx(r, o) {
    const cat = categorize(r.desc);
    return run(INS, r.uid, o.source, r.date, o.due || r.date, o.month, o.due || null, r.desc, r.base, r.merchant || r.base, r.amount, r.kind, cat, L.modalityOf(r, cat),
      r.inst_n ?? null, r.inst_total ?? null, o.manual ? 1 : 0, o.file || null, o.note || null, o.card_id ?? null, o.real ? 1 : 0);
  }

  // Fatura em que cai uma fatura ABERTA ("Próxima Fatura") com última compra em `ref`. Depende só das faturas fechadas que o cartão tem AGORA, nunca da ordem em que os arquivos chegaram
  // (placeOpenFiles refaz isso a cada importação):
  //  - existe fechada que ainda tem compra DEPOIS de `ref` e vence até 45 dias depois dele: a aberta é parcial dela (mesma fatura; a fechada substitui);
  //  - senão, é a fatura seguinte à última fechada cujas compras não passam de `ref`. Sem fechada nenhuma, vale o fechamento/vencimento do cartão.
  function openPlace(card, ref, rows = []) {
    const cl = db.prepare('SELECT due_date d, MAX(date) md FROM tx WHERE card_id=? AND due_real=1 AND projected=0 AND manual=0 AND due_date IS NOT NULL GROUP BY due_date ORDER BY due_date').all(card.id);
    const lim = q1("SELECT date(?, '+45 days') d", ref).d;
    // empate (a fechada termina no mesmo dia da aberta): é parcial dela só se compartilham alguma compra (uid ou data+valor+memo); senão são compras diferentes do mesmo dia
    const shares = (x) => { const cr = db.prepare('SELECT uid,date,amount,kind,base FROM tx WHERE card_id=? AND due_date=? AND due_real=1 AND projected=0 AND manual=0').all(card.id, x.d); const u = new Set(cr.map((r) => r.uid)), k = new Set(cr.map(memoKey)); return rows.some((r) => u.has(r.uid) || k.has(memoKey(r))); };
    const within = cl.find((x) => x.d <= lim && (x.md > ref || (x.md === ref && shares(x)))); if (within) return { due: within.d };
    const prior = cl.filter((x) => x.md <= ref && x.d <= lim).pop(); if (!prior) return null;
    const day = Number(card.due_day) || Number(prior.d.slice(8, 10)); const ym = L.addMonthsYM(prior.d.slice(0, 7), 1);
    const due = `${ym}-${L.pad(Math.min(day, L.daysIn(+ym.slice(0, 4), +ym.slice(5, 7))))}`;
    return due > ref ? { due } : null;
  }
  // Refaz o mês/vencimento de TODAS as abertas do cartão com as fechadas atuais (chega fechada depois da aberta: a aberta muda de fatura em vez de ser apagada).
  function placeOpenFiles(cardId) {
    const card = C.getCard(db, cardId); if (!card) return;
    for (const im of db.prepare('SELECT file,month,due_date FROM imports WHERE open=1 AND card_id=?').all(cardId)) {
      const ref = q1('SELECT MAX(date) d FROM tx WHERE file=? AND card_id=? AND due_real=0 AND manual=0 AND projected=0', im.file, cardId); if (!ref || !ref.d) continue;
      const orows = db.prepare('SELECT uid,date,amount,kind,base FROM tx WHERE file=? AND card_id=? AND due_real=0 AND manual=0 AND projected=0').all(im.file, cardId);
      const calc = openPlace(card, ref.d, orows) || C.invoiceDue(card, ref.d); const due = calc && calc.due; if (!due) continue;
      if (due === im.due_date && due.slice(0, 7) === im.month) continue;
      run('UPDATE tx SET month=?, due_date=?, charge_date=? WHERE file=? AND card_id=? AND due_real=0 AND manual=0 AND projected=0', due.slice(0, 7), due, due, im.file, cardId);
      run('UPDATE imports SET month=?, due_date=? WHERE file=?', due.slice(0, 7), due, im.file);
    }
  }
  // Memo mudou entre a aberta e a fechada (ex.: a fechada acrescenta " BR"): a compra da aberta que não tem o mesmo uid na fechada leva suas marcas (categoria manual, ignorado, vínculo de assinatura)
  // para a linha nova correspondente (cartão + data + valor + memo normalizado, 1 a 1) e a órfã sai; duas compras iguais no mesmo dia continuam duas.
  const memoKey = (r) => `${r.date}|${Math.round(r.amount * 100)}|${r.kind}|${L.norm(r.base || '').replace(/\s+BR$/, '')}`;
  function carryMarks(card, month, file, uids, fresh) {
    if (!fresh.length) return;
    const byKey = new Map();
    for (const o of db.prepare("SELECT id,uid,date,amount,kind,base,category,cat_manual,ignored FROM tx WHERE card_id=? AND month=? AND due_real=0 AND file IS NOT NULL AND file<>? AND manual=0 AND projected=0 ORDER BY id").all(card.id, month, file)) {
      if (uids.has(o.uid)) continue; const k = memoKey(o); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(o);
    }
    for (const f of fresh) {
      const list = byKey.get(memoKey(f)); const o = list && list.shift(); if (!o) continue;
      if (o.cat_manual) run('UPDATE tx SET category=?, cat_manual=1 WHERE id=?', o.category, f.id);
      if (o.ignored) run('UPDATE tx SET ignored=1 WHERE id=?', f.id);
      run('UPDATE OR IGNORE rec_links SET uid=? WHERE uid=?', f.uid, o.uid); run('DELETE FROM rec_links WHERE uid=?', o.uid);
      run('DELETE FROM tx WHERE id=?', o.id);
    }
  }

  // Lançamento manual "em processamento" (aparece no app do banco, ainda não no OFX): quando o real chega (mesmo cartão, data ±3 dias, valor e marca), o real substitui.
  function reconcilePending(cardId) {
    let n = 0;
    for (const p of db.prepare('SELECT * FROM tx WHERE card_id=? AND pending=1 AND manual=1').all(cardId)) {
      const bp = L.brandOf(p.descr); const mp = L.norm(p.merchant || p.base);
      const hit = db.prepare(`SELECT id,descr,merchant FROM tx WHERE card_id=? AND manual=0 AND projected=0 AND kind='despesa' AND ignored=0 AND ABS(amount-?)<0.005 AND ABS(julianday(date)-julianday(?))<=3`).all(cardId, p.amount, p.date)
        .some((r) => { const br = L.brandOf(r.descr); return (bp && br && bp.key === br.key) || (mp && mp === L.norm(r.merchant || r.descr)); });
      if (hit) { run('DELETE FROM tx WHERE id=?', p.id); n++; }
    }
    return n;
  }

  // Seed idempotente (dados de seed.local.js; sem eles é no-op): compra "em processamento" vista no app do banco.
  function seedPending() {
    const P = localSeed().pending; if (!P) return;
    if (q1("SELECT 1 x FROM settings WHERE key='seed_pending_v1'")) return;
    const card = q1('SELECT id,name FROM cards WHERE name=? COLLATE NOCASE', P.card);
    if (!card) return;
    inTx(db, () => {
      run(`INSERT OR IGNORE INTO tx(uid,source,date,charge_date,month,due_date,descr,base,merchant,amount,kind,category,modality,projected,manual,pending,note,card_id,due_real)
        VALUES(?,?,?,?,?,?,?,?,?,?,'despesa',?,'Crédito à vista',0,1,1,?,?,0)`,
      P.uid, card.name, P.date, P.charge_date, P.month, P.due_date, P.descr, P.descr, P.descr, P.amount, categorize(P.descr), P.note, card.id);
      run("INSERT INTO settings(key,value) VALUES('seed_pending_v1','1')");
      reconcilePending(card.id);
    });
  }

  // Lançamento avulso (data, cartão, valor, descrição, em processamento). month = vencimento da fatura; sem ele, calcula pelo cartão.
  function addManualTx(o) {
    const card = o.card_id ? C.getCard(db, o.card_id) : null;
    let month = o.month, due = null;
    if (!month) { const calc = card ? C.invoiceDue(card, o.date) : null; due = (calc && calc.due) || null; month = due ? due.slice(0, 7) : o.date.slice(0, 7); }
    else if (card && card.due_day) due = `${month}-${L.pad(Math.min(card.due_day, L.daysIn(+month.slice(0, 4), +month.slice(5, 7))))}`;
    const r = { uid: `manual|${o.uid}`, date: o.date, desc: o.descr, base: o.descr, merchant: L.merchantOf(o.descr), amount: o.amount, kind: 'despesa', inst_n: null, inst_total: null };
    const res = insertTx(r, { source: card ? card.name : 'Manual', card_id: card ? card.id : null, due, month, real: !o.pending, manual: true, note: o.note || null });
    const id = Number(res.lastInsertRowid);
    if (o.pending) run('UPDATE tx SET pending=1 WHERE id=?', id);
    return id;
  }

  // PIX no crédito parcelado do próprio titular: o estabelecimento aparece como "MP*" + o nome do titular (cortado). O nome vem do PDF (nunca fixo no código)
  // e vira uma regra EDITÁVEL no banco (idempotente: não sobrescreve regra que já exista; o usuário pode trocar a categoria ou apagar a regra).
  function learnPixRules(parsed) {
    const letters = (s) => L.norm(s).replace(/[^A-Z]/g, ''); const holder = letters(parsed.holder || ''); if (holder.length < 8) return 0;
    let n = 0;
    for (const r of parsed.rows) {
      const m = /^MP\*(.+)$/i.exec(r.base || ''); if (!m || !(r.inst_total > 1)) continue;
      const nm = letters(m[1]); if (nm.length < 8 || !holder.startsWith(nm)) continue;
      const pat = L.norm(r.base); // regra já existente (mesmo apontando para outra categoria) ou apagada pelo usuário: não cria regra nem recria a categoria vazia
      if (q1('SELECT 1 x FROM rules WHERE pattern=?', pat) || q1('SELECT 1 x FROM rule_tombstones WHERE pattern=?', pat)) continue;
      const cat = Cat.ensureCategory(db, 'Pix no crédito', '#7c2d12'); if (!cat) continue;
      n += Number(run('INSERT OR IGNORE INTO rules(pattern,category,user) VALUES(?,?,1)', pat, cat.name).changes);
    }
    return n;
  }

  // Extrato de conta corrente (OFX com BANKACCTFROM): NÃO vira cartão nem lançamento. O saldo final (LEDGERBAL) vira o saldo informado da conta
  // naquela data (mesmo efeito de "Atualizar saldo"). Limpa o que uma versão antiga do importador gravou como cartão a partir deste arquivo.
  // A conta vem da ORIGEM do arquivo (origins.js): sem vínculo inequívoco o arquivo vai para a fila de revisão e NADA muda (saldo, baixas, importações).
  const addDaysISO = (s, k) => new Date(Date.parse(s + 'T00:00:00Z') + k * 864e5).toISOString().slice(0, 10);
  let multiOrigin = false; // syncInbox: mais de uma origem de extrato ainda sem vínculo no mesmo lote => nenhuma vincula sozinha
  function importBank(file, parsed, stat) {
    const O = require('./origins'); const today = require('./clock').todayISO();
    const bb = parsed.bankBalance;
    let date = bb && bb.date ? bb.date : null;
    const idn = O.identity(db, parsed.bankOrigin);
    const toReview = (code) => { const id = O.upsertReview(db, file, stat, code, idn.origin, bb, date, parsed.rows.length); return { file, status: 'revisao', code, reason: O.REASON[code] || code, review_id: id, bank: true, rows: parsed.rows.length, added: 0 }; };
    if (!idn.ok) return toReview(idn.reason);
    if (date && date > addDaysISO(today, 1)) return toReview('data_futura'); // 1 dia de folga: fuso do carimbo (ex.: GMT) não pode barrar arquivo de hoje
    if (date && date > today) date = today;
    const res = O.resolve(db, idn.origin, { autoLink: !multiOrigin });
    if (res.review) return toReview(res.review);
    const acc = res.acc; let conflict = null;
    inTx(db, () => {
      const oldCards = db.prepare('SELECT DISTINCT card_id FROM tx WHERE file=? AND card_id IS NOT NULL').all(file).map((r) => r.card_id);
      const prevImp = q1('SELECT card_id FROM imports WHERE file=?', file); if (prevImp && prevImp.card_id) oldCards.push(prevImp.card_id);
      run('DELETE FROM tx WHERE file=? AND manual=0', file);
      for (const cid of new Set(oldCards)) { // cartão fantasma criado só por este arquivo: sai se nada mais o usa
        const used = q1('SELECT 1 x FROM tx WHERE card_id=?', cid) || q1('SELECT 1 x FROM imports WHERE card_id=? AND file<>?', cid, file) || q1('SELECT 1 x FROM recurrences WHERE card_id=?', cid) || q1('SELECT 1 x FROM forecasts WHERE card_id=?', cid);
        if (!used) run('DELETE FROM cards WHERE id=?', cid);
      }
      // Histórico de saldos com origem (source). Mesma data: o extrato troca saldo legado/de outro extrato (guardando o valor anterior em prev_balance), mas NUNCA um saldo informado na tela ('manual'): o conflito é só relatado.
      if (bb && date) {
        const v = L.round2(bb.amount); const ex = q1('SELECT balance,source FROM account_balances WHERE account_id=? AND date=?', acc.id, date);
        if (!ex) run('INSERT INTO account_balances(account_id,date,balance,source) VALUES(?,?,?,?)', acc.id, date, v, file);
        else if (ex.source === 'manual' && ex.balance !== v) conflict = { date, kept: ex.balance, statement: v };
        else run('UPDATE account_balances SET balance=?, source=?, prev_balance=CASE WHEN balance<>? THEN balance ELSE prev_balance END WHERE account_id=? AND date=?', v, file, v, acc.id, date);
      }
      run(`INSERT INTO imports(file,mtime,size,source,rows,added,balance,balance_date,at,card_id,month,due_date,open,account_id,origin_id,recon_error) VALUES(?,?,?,?,?,0,?,?,datetime('now','localtime'),NULL,NULL,NULL,0,?,?,NULL)
        ON CONFLICT(file) DO UPDATE SET mtime=excluded.mtime,size=excluded.size,source=excluded.source,rows=excluded.rows,added=0,balance=excluded.balance,balance_date=excluded.balance_date,at=excluded.at,card_id=NULL,month=NULL,due_date=NULL,open=0,account_id=excluded.account_id,origin_id=excluded.origin_id,recon_error=NULL`,
      file, stat.mtimeMs | 0, stat.size, `Extrato ${acc.name}`, parsed.rows.length, bb ? bb.amount : null, date, acc.id, res.origin_id);
      run("UPDATE import_reviews SET status='resolvida', resolved_at=datetime('now','localtime') WHERE file=? AND status<>'resolvida'", file);
      require('./bankmovements').record(db, { accountId: acc.id, file, rows: parsed.rows }); // ledger-sombra (G2/T22): mesma transação do saldo, só com a conta resolvida; não depende de saldo/data
    });
    // conciliação: linhas do extrato x compromissos do fluxo (estados em reconcile.js; só o que é forte e único baixa sozinho). Erro NÃO desfaz o saldo: fica visível e reprocessável (imports.recon_error).
    let reconciled = [], reconcileError = null;
    if (bb && date) reconcileError = runReconcile(file, parsed, acc.id, today, (r) => { reconciled = r; });
    classifyMovements(); // ledger-sombra (G2/T23): depois da conciliação, para enxergar os pagamentos de fatura recém-baixados
    return { file, source: `Extrato ${acc.name}`, account_id: acc.id, bank: true, link: res.how, balance: bb ? bb.amount : null, balance_date: date, rows: parsed.rows.length, added: 0, reconciled, ...(conflict ? { balanceConflict: conflict } : {}), ...(reconcileError ? { reconcileError } : {}) };
  }
  // Classificação dos movimentos (só escreve em bank_movements; erro nunca derruba a importação).
  function classifyMovements() { try { if (!q1("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='bank_movements'")) return; inTx(db, () => require('./bankmovements').classify(db)); } catch { /* o ledger-sombra é reprocessável */ } }
  function runReconcile(file, parsed, accountId, today, out) {
    let err = null;
    try { out(require('./reconcile').applyReconcile(db, parsed, { today, file, accountId })); } catch (e) { err = String(e && e.message || e).slice(0, 200); }
    run('UPDATE imports SET recon_error=? WHERE file=?', err, file);
    return err;
  }
  // Relê um arquivo da pasta de entrada (nome vindo do banco, nunca de caminho enviado pelo cliente).
  function readBankFile(file) {
    if (path.basename(file) !== file) throw new Error('arquivo inválido');
    const p = path.join(inboxDir, file); const st = fs.statSync(p);
    return { parsed: L.parseOFX(fs.readFileSync(p).toString('latin1'), file), stat: st };
  }
  // Reprocessa a conciliação dos arquivos de extrato com erro (ou de um arquivo só). Nunca toca em saldo.
  function reprocessReconcile(file = null) {
    const out = [];
    for (const im of db.prepare("SELECT file,account_id FROM imports WHERE recon_error IS NOT NULL AND account_id IS NOT NULL AND (?1 IS NULL OR file=?1)").all(file)) {
      try {
        const { parsed } = readBankFile(im.file); const bb = parsed.bankBalance; if (!(bb && bb.date)) { out.push({ file: im.file, error: 'arquivo sem saldo' }); continue; }
        let rec = []; const err = runReconcile(im.file, parsed, im.account_id, require('./clock').todayISO(), (r) => { rec = r; });
        out.push(err ? { file: im.file, error: err } : { file: im.file, ok: true, reconciled: rec.length });
      } catch { run('UPDATE imports SET recon_error=? WHERE file=?', 'arquivo ausente ou ilegível na pasta de entrada', im.file); out.push({ file: im.file, error: 'arquivo ausente ou ilegível na pasta de entrada' }); }
    }
    return out;
  }
  // Reprocessa extratos JÁ importados para preencher o ledger de movimentos (o sync pula arquivo sem mudança). Relê da pasta de entrada, só grava movimentos:
  // não toca em saldo, importações nem conciliação. Idempotente. Arquivo ausente/ilegível ou que não é mais extrato é só relatado.
  function reprocessMovements(file = null) {
    const BM = require('./bankmovements'); const out = [];
    for (const im of db.prepare("SELECT file,account_id FROM imports WHERE account_id IS NOT NULL AND card_id IS NULL AND (?1 IS NULL OR file=?1) ORDER BY file").all(file)) {
      try {
        const { parsed } = readBankFile(im.file);
        if (!parsed.bank) { out.push({ file: im.file, error: 'não é extrato de conta' }); continue; }
        const r = inTx(db, () => BM.record(db, { accountId: im.account_id, file: im.file, rows: parsed.rows }));
        out.push({ file: im.file, ok: true, inserted: r.inserted, existing: r.existing });
      } catch { out.push({ file: im.file, error: 'arquivo ausente ou ilegível na pasta de entrada' }); }
    }
    classifyMovements();
    return out;
  }
  // Fila de revisão: vincula a origem do arquivo a uma conta existente ({account_id}) ou nova ({name}) e reprocessa TODOS os arquivos pendentes dessa mesma origem.
  function resolveReview(id, b = {}) {
    const O = require('./origins'); const Acc = require('./accounts');
    const rv = q1("SELECT * FROM import_reviews WHERE id=? AND status='pendente'", id); if (!rv) return { error: 'Revisão não encontrada (ou já resolvida).', status: 404 };
    if (O.NOT_LINKABLE.has(rv.reason)) return { error: 'Este arquivo não pode ser vinculado: ' + (O.REASON[rv.reason] || rv.reason), status: 409 };
    let origin = null; try { origin = JSON.parse(rv.origin); } catch { origin = null; } if (!origin || !origin.acct_hash) return { error: 'Revisão sem identidade de origem.', status: 409 };
    let accId = null;
    if (b.account_id !== undefined && b.account_id !== null && b.account_id !== '') {
      if (!/^\d+$/.test(String(b.account_id))) return { error: 'Conta inválida.' };
      const a = Acc.getAccount(db, +b.account_id); if (!a || !a.active) return { error: 'Conta não encontrada ou arquivada.', status: 404 }; accId = a.id;
    } else if (b.name !== undefined) { const r = Acc.createAccount(db, { name: b.name }, require('./clock').todayISO()); if (r.error) return r; accId = r.account.id; }
    else return { error: 'Informe account_id (conta existente) ou name (nova conta).' };
    const ex = O.findOrigin(db, origin); if (ex && ex.account_id !== accId) { const cur = Acc.getAccount(db, ex.account_id); if (cur && cur.active) return { error: 'Esta origem já está vinculada a outra conta.', status: 409 }; db.prepare('UPDATE account_origins SET account_id=? WHERE id=?').run(accId, ex.id); } // conta antiga arquivada: reaponta a origem
    O.link(db, accId, origin);
    const results = [];
    for (const p of db.prepare("SELECT id,file,origin FROM import_reviews WHERE status='pendente'").all()) {
      let po = null; try { po = JSON.parse(p.origin); } catch { po = null; }
      if (!po || po.bank_id !== origin.bank_id || po.branch_id !== origin.branch_id || po.acct_hash !== origin.acct_hash) continue;
      try { const { parsed, stat } = readBankFile(p.file); results.push(importBank(p.file, parsed, stat)); } catch { results.push({ file: p.file, error: 'arquivo ausente ou ilegível na pasta de entrada' }); }
    }
    rebuildOnMonthChange();
    return { ok: true, account_id: accId, results };
  }
  function dismissReview(id) {
    const r = run("UPDATE import_reviews SET status='descartada', resolved_at=datetime('now','localtime') WHERE id=? AND status='pendente'", id);
    return Number(r.changes) ? { ok: true } : { error: 'Revisão não encontrada (ou já resolvida).', status: 404 };
  }

  function importText(file, text, stat, pre) {
    const parsed = pre || (/\.ofx$/i.test(file) ? L.parseOFX(text, file) : L.parseNubankCSV(text, file));
    if (!pre && parsed.bank) return importBank(file, parsed, stat);
    if (pre && pre.format === 'pdf' && pre.holder && String(pre.holder).trim().length >= 5) run("INSERT OR IGNORE INTO settings(key,value) VALUES('holder_name',?)", String(pre.holder).trim().slice(0, 80)); // titular (só local) para a conciliação reconhecer transferência entre contas próprias
    if (pre && pre.format === 'pdf' && learnPixRules(pre)) reclassify();
    // OFX/CSV sem lançamentos e sem saldo de cartão ainda desconhecido: não cria cartão fantasma nem registra importação
    if (!pre && !parsed.rows.length && !(parsed.balance && parsed.balance.amount) && !C.matchCard(db.prepare('SELECT * FROM cards').all(), { file, acct: parsed.acct })) return { file, status: 'ignorado', reason: 'Arquivo sem lançamentos e sem saldo: nenhum cartão foi criado.', rows: 0, added: 0 };
    const card = pre && pre.format === 'pdf' ? (C.matchCardByFile(db, file) || C.cardForImport(db, parsed, 'Mercado Pago.pdf')) : C.cardForImport(db, parsed, file);
    const ref = parsed.rows.reduce((a, r) => (r.date > a ? r.date : a), '') || parsed.dtserver || require('./clock').todayISO();
    const real = !!parsed.dtasof;
    // Fatura aberta: vence na fatura seguinte à última fechada do mesmo cartão; sem fechada conhecida, pelo fechamento/vencimento. Nunca pelo DTASOF.
    const calc = real ? null : ((parsed.open && openPlace(card, ref, parsed.rows)) || C.invoiceDue(card, ref));
    const due = parsed.dtasof || (calc && calc.due) || null;
    const month = due ? due.slice(0, 7) : ref.slice(0, 7);
    let added = 0, updated = 0, replacedPending = 0; const fresh = [];
    inTx(db, () => {
      if (real && !card.due_day) run('UPDATE cards SET due_day=? WHERE id=?', +parsed.dtasof.slice(8, 10), card.id);
      const o = { source: card.name, card_id: card.id, due, month, real, file };
      for (const r of parsed.rows) {
        const ex = q1('SELECT id,due_real,file,category,cat_manual FROM tx WHERE uid=?', r.uid);
        if (!ex) { const ir = insertTx(r, o); added += Number(ir.changes); fresh.push({ id: Number(ir.lastInsertRowid), uid: r.uid, date: r.date, amount: r.amount, kind: r.kind, base: r.base }); continue; }
        if (!(real || ex.due_real === 0 || ex.file === file)) continue; // fatura real de outro arquivo prevalece sobre estimativa
        run(`UPDATE tx SET source=?,card_id=?,date=?,charge_date=?,month=?,due_date=?,descr=?,base=?,merchant=?,amount=?,kind=?,modality=?,inst_n=?,inst_total=?,file=?,due_real=?,
          category=CASE cat_manual WHEN 1 THEN category ELSE ? END WHERE id=?`, card.name, card.id, r.date, due || r.date, month, due, r.desc, r.base, r.merchant || r.base, r.amount, r.kind,
        L.modalityOf(r, ex.cat_manual ? ex.category : categorize(r.desc)), r.inst_n ?? null, r.inst_total ?? null, file, real ? 1 : 0, categorize(r.desc), ex.id);
        updated++;
      }
      const uids = new Set(parsed.rows.map((r) => r.uid));
      const gone = (rows) => { for (const x of rows) if (!uids.has(x.uid)) run('DELETE FROM tx WHERE id=?', x.id); };
      const where = "manual=0 AND projected=0 AND cat_manual=0 AND ignored=0";
      gone(db.prepare(`SELECT id,uid FROM tx WHERE file=? AND ${where}`).all(file)); // linhas que saíram do arquivo
      if (real) placeOpenFiles(card.id); // a aberta que chegou antes da fechada vai para a fatura seguinte (não é apagada)
      if (real) carryMarks(card, month, file, uids, fresh);
      if (real) gone(db.prepare(`SELECT id,uid FROM tx WHERE card_id=? AND month=? AND due_real=0 AND file<>? AND kind<>'pagamento' AND ${where}`).all(card.id, month, file)); // pagamento da parcial fica (prova de pagamento; cópia igual na fechada vira duplicata ignorada) // fatura fechada substitui a PARCIAL do mesmo mês
      replacedPending = reconcilePending(card.id);
      run(`INSERT INTO imports(file,mtime,size,source,rows,added,balance,balance_date,at,card_id,month,due_date,open) VALUES(?,?,?,?,?,?,?,?,datetime('now','localtime'),?,?,?,?)
        ON CONFLICT(file) DO UPDATE SET mtime=excluded.mtime,size=excluded.size,source=excluded.source,rows=excluded.rows,added=excluded.added,balance=excluded.balance,balance_date=excluded.balance_date,at=excluded.at,card_id=excluded.card_id,month=excluded.month,due_date=excluded.due_date,open=excluded.open`,
      file, stat.mtimeMs | 0, stat.size, card.name, parsed.rows.length, added, parsed.balance ? parsed.balance.amount : null, parsed.balance ? parsed.balance.date : null, card.id, month, due, parsed.open ? 1 : 0);
      placeOpenFiles(card.id);
      rebuildInstallments(db, categorize); // depois do registro do arquivo: a fatura recém-importada já conta como fechada
      Rec.applyCategories(db);
    });
    return { file, source: card.name, card_id: card.id, month, due_date: due, open: !!parsed.open, rows: parsed.rows.length, added, updated, replacedPending };
  }

  // PDF: lido uma vez por versão do arquivo. Ignorado/recusado fica anotado em file_notes (com o motivo) e não é lido de novo nem repete erro a cada sincronização;
  // só "sem leitor" (pdftotext ausente) tenta de novo, porque basta instalar o programa. Nunca lança exceção.
  // Decide se o PDF precisa ser lido (versão nova, "sem leitor" ou recusa de outro leitor). `reader` = identidade do leitor atual.
  function pdfNeedsRead(f, st, reader) {
    const prev = q1('SELECT mtime,size,status,info FROM file_notes WHERE file=?', f);
    let prevReader = null; try { prevReader = prev && prev.info ? JSON.parse(prev.info).reader : null; } catch { prevReader = null; }
    return !(prev && prev.mtime === (st.mtimeMs | 0) && prev.size === st.size && prev.status !== 'sem-leitor' && !(prev.status === 'recusado' && prevReader !== reader) && !pdfParserStale(f)); // recusa anterior é relida se o leitor de PDF mudou; versão do parser diferente/ausente também relê
  }
  // Versão do parser gravada em file_notes.info (T12): ausente ou diferente da atual = relê o PDF mesmo sem o arquivo mudar (reprocesso idempotente: uids estáveis, cat_manual/ignorados/pagamentos preservados).
  function pdfParserStale(f) {
    const prev = q1('SELECT info FROM file_notes WHERE file=?', f); let v = null; try { v = prev && prev.info ? JSON.parse(prev.info).parser : null; } catch { v = null; }
    return v !== MP.PARSER_VERSION;
  }
  // Grava o resultado da leitura (texto já lido, de forma síncrona ou assíncrona). Nunca lança exceção.
  function importPdfText(f, st, t, reader) {
    const note = (status, reason, info0) => run(`INSERT INTO file_notes(file,mtime,size,status,reason,info,at) VALUES(?,?,?,?,?,?,datetime('now','localtime'))
      ON CONFLICT(file) DO UPDATE SET mtime=excluded.mtime,size=excluded.size,status=excluded.status,reason=excluded.reason,info=excluded.info,at=excluded.at`, f, st.mtimeMs | 0, st.size, status, reason, JSON.stringify({ ...(info0 || {}), reader, parser: MP.PARSER_VERSION }));
    try {
      if (t.error) { note(t.error === 'sem-leitor' ? 'sem-leitor' : 'recusado', t.message); return { file: f, status: t.error === 'sem-leitor' ? 'sem-leitor' : 'recusado', reason: t.message }; }
      const r = MP.parseMercadoPago(t.text, f);
      if (r.status !== 'ok') { note(r.status, r.reason); return { file: f, status: r.status, reason: r.reason }; }
      const res = importText(f, null, st, r.parsed);
      note('importado', 'Fatura lida e conferida: a soma fecha com o total do PDF.', { ...r.check, ...r.suggest, due: r.parsed.dtasof, card_id: res.card_id });
      // pagamentos da fatura: com prova do emissor (anterior zerada etc.) já entram 'aplicados' nesta fatura; sem prova, o sync deixa 'sugerido' para a anterior. Nunca derruba a importação já gravada.
      try {
        const alloc = new Map(MP.paymentAllocations(r.check, r.parsed.rows).map((a) => [a.uid, { month: res.month, evidence: a.evidence }]));
        require('./invoicepay').syncCardPayments(db, { alloc });
      } catch (e) { res.pay_error = String(e.message).slice(0, 120); }
      return res;
    } catch (e) { note('recusado', `Erro ao importar o PDF: ${String(e.message).slice(0, 120)}`); return { file: f, status: 'recusado', reason: 'Erro ao importar o PDF.' }; }
  }
  // Versão síncrona (testes, CLI): lê com execFileSync.
  function importPdf(f, p, st) {
    const reader = MP.readerId();
    if (!pdfNeedsRead(f, st, reader)) return null;
    let t; try { t = MP.readPdfTextSync(p); } catch (e) { t = { error: 'falha', message: `Erro ao importar o PDF: ${String(e.message).slice(0, 120)}` }; }
    return importPdfText(f, st, t, reader);
  }
  // Versão ASSÍNCRONA (servidor): a leitura de cada PDF e a detecção do leitor não prendem o event loop; só a gravação (transação curta) é síncrona.
  async function syncPdfs() {
    if (!fs.existsSync(inboxDir)) return [];
    const reader = await MP.warmReader().then(() => MP.readerId());
    const out = [];
    for (const f of fs.readdirSync(inboxDir).sort()) {
      if (!/\.pdf$/i.test(f)) continue;
      const p = path.join(inboxDir, f); let st; try { st = fs.statSync(p); } catch { continue; }
      if (!st.isFile()) continue;
      const prev = q1('SELECT mtime,size FROM imports WHERE file=?', f);
      if (prev && prev.mtime === (st.mtimeMs | 0) && prev.size === st.size && !pdfParserStale(f)) continue;
      if (!pdfNeedsRead(f, st, reader)) continue;
      const t = await MP.readPdfText(p); // assíncrono; o arquivo pode ter mudado durante a leitura: confere de novo antes de gravar
      let st2; try { st2 = fs.statSync(p); } catch { continue; }
      if ((st2.mtimeMs | 0) !== (st.mtimeMs | 0) || st2.size !== st.size) continue; // pega na próxima sincronização
      out.push(importPdfText(f, st, t, reader));
    }
    if (out.length) { require('./dedupe').dedupeCrossFile(db); require('./invoicepay').syncCardPayments(db); }
    return out;
  }

  function syncInbox({ pdf = 'sync' } = {}) {
    if (!fs.existsSync(inboxDir)) fs.mkdirSync(inboxDir, { recursive: true });
    const out = [];
    multiOrigin = false;
    if (q1('SELECT COUNT(*) n FROM account_origins').n === 0) { // pré-leitura (só enquanto nada está vinculado): 2+ origens distintas no lote não podem ser decididas pela ordem dos arquivos
      const O = require('./origins'); const seenO = new Set();
      for (const f of fs.readdirSync(inboxDir)) { if (!/.ofx$/i.test(f)) continue; try { const pp = L.parseOFX(fs.readFileSync(path.join(inboxDir, f)).toString('latin1'), f); const id = pp.bank ? O.identity(db, pp.bankOrigin) : null; if (id && id.origin) seenO.add(`${id.origin.bank_id}|${id.origin.branch_id}|${id.origin.acct_hash}`); } catch { /* arquivo ilegível: o laço principal reporta */ } }
      multiOrigin = seenO.size > 1;
    }
    // faturas abertas ('Próxima Fatura') por último: precisam saber qual foi a última fatura fechada do cartão
    const isOpenName = (f) => /PROXIMA/.test(L.norm(f));
    for (const f of fs.readdirSync(inboxDir).sort((a, b) => isOpenName(a) - isOpenName(b))) {
      if (!/\.(ofx|csv|pdf)$/i.test(f)) continue;
      const p = path.join(inboxDir, f); const st = fs.statSync(p);
      if (!st.isFile()) continue;
      const prev = q1('SELECT mtime,size,card_id,origin_id,source FROM imports WHERE file=?', f);
      const same = (x) => !!x && x.mtime === (st.mtimeMs | 0) && x.size === st.size;
      // arquivo na fila de revisão (pendente ou descartado) e sem mudança: não relê a cada sincronização
      const rv = q1('SELECT mtime,size,status FROM import_reviews WHERE file=?', f); if (rv && rv.status !== 'resolvida' && same(rv)) continue;
      // extrato de conta importado ANTES do vínculo por origem (imports.origin_id vazio): relê uma vez para vincular (se inequívoco) ou enviar à revisão
      const needsOrigin = () => !!prev && prev.card_id == null && prev.origin_id == null && /^Extrato/.test(prev.source || '') && /\.ofx$/i.test(f);
      // extrato de conta corrente gravado como cartão por versão antiga: refaz mesmo sem mudança no arquivo
      const wrongBank = () => prev.card_id != null && /\.ofx$/i.test(f) && (() => { const s = fs.readFileSync(p, 'latin1'); return /<BANKACCTFROM>/i.test(s) && !/<CCACCTFROM>/i.test(s); })();
      if (same(prev) && !needsOrigin() && !wrongBank() && !(/\.pdf$/i.test(f) && pdfParserStale(f))) continue;
      if (/\.pdf$/i.test(f)) { if (pdf === 'sync') { const r = importPdf(f, p, st); if (r) out.push(r); } continue; } // pdf:'skip' = o servidor lê os PDFs depois, de forma assíncrona (syncPdfs)
      try {
        const buf = fs.readFileSync(p);
        out.push(importText(f, /\.ofx$/i.test(f) ? buf.toString('latin1') : buf.toString('utf8'), st));
      } catch (e) { out.push({ file: f, error: e.message }); }
    }
    rebuildOnMonthChange();
    if (require('./dedupe').dedupeCrossFile(db).marked) rebuildInstallments(db, categorize); // mesma fatura em CSV e OFX: a cópia do 2º arquivo fica ignorada (reversível); parcelas são reprojetadas sem a cópia
    require('./invoicepay').syncCardPayments(db); // pagamentos vistos na fatura do cartão: 2ª referência do pagamento do banco ou sugestão (nunca conta sozinho)
    classifyMovements(); // vínculos de pagamento de fatura (extrato + fatura do cartão) e pareamento de transferências dependem do estado final do lote
    return out;
  }

  // Projeções de um mês que virou passado saem sem precisar de novo arquivo (roda uma vez por mês de calendário).
  function rebuildOnMonthChange() {
    const nm = require('./clock').nowMonth();
    const cur = q1("SELECT value FROM settings WHERE key='inst_rebuilt_month'");
    if (cur && cur.value === nm) return;
    inTx(db, () => {
      rebuildInstallments(db, categorize);
      run("INSERT INTO settings(key,value) VALUES('inst_rebuilt_month',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", nm);
    });
  }

  // Parcelamento digitado à mão. `month` = mês de vencimento da fatura da parcela n.
  function addInstallment(o) {
    const card = o.card_id ? C.getCard(db, o.card_id) : null;
    let month = o.month, due = o.due_date || null;
    if (!month) {
      const calc = card ? C.invoiceDue(card, o.date) : null;
      due = (calc && calc.due) || null; month = due ? due.slice(0, 7) : o.date.slice(0, 7);
    } else if (!due && card && card.due_day) due = `${month}-${L.pad(Math.min(card.due_day, L.daysIn(+month.slice(0, 4), +month.slice(5, 7))))}`;
    const base = o.descr;
    const r = { uid: o.uid, date: o.date, desc: `${base} - Parcela ${o.n}/${o.total}`, base, merchant: base, amount: o.amount, kind: 'despesa', inst_n: o.n, inst_total: o.total };
    inTx(db, () => {
      insertTx(r, { source: card ? card.name : o.source, card_id: card ? card.id : null, due, month, real: true, manual: true, note: o.note });
      rebuildInstallments(db, categorize);
    });
  }

  // Lançamentos de print de app de cartão (imagem não é lida), de seed.local.js; sem eles é no-op. v3: datas de compra informadas pelo usuário.
  function seedPrint() {
    const P = localSeed().print; if (!P) return;
    const k = db.prepare("SELECT value FROM settings WHERE key IN ('seed_print_v2','seed_print_v3')").get();
    if (k) return;
    const mp = db.prepare('SELECT id FROM cards WHERE name=?').get(P.card); if (!mp) return;
    for (const { amount, n, date } of P.items) {
      addInstallment({ uid: `${P.uidPrefix}${n}`, descr: P.descr, amount, n, total: P.total, date, month: P.month, due_date: P.due_date, card_id: mp.id, note: P.note });
    }
    run("INSERT INTO settings(key,value) VALUES('seed_print_v2','1'),('seed_print_v3','1')");
  }

  // Reaplica categoria manual/ignorado de um banco v1 depois da reimportação.
  function applyCarry() {
    if (!q1("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='v1_carry'")) return 0;
    let n = 0;
    inTx(db, () => {
      for (const c of db.prepare('SELECT * FROM v1_carry').all()) {
        let t = q1('SELECT id FROM tx WHERE uid=?', c.uid);
        if (!t) t = q1('SELECT id FROM tx WHERE source=? AND date=? AND descr=? AND cat_manual=0 AND ignored=0 AND manual=0', c.source, c.date, c.descr);
        if (!t) continue;
        run('UPDATE tx SET category=CASE WHEN ?=1 THEN ? ELSE category END, cat_manual=CASE WHEN ?=1 THEN 1 ELSE cat_manual END, ignored=? WHERE id=?', c.cat_manual, c.category, c.cat_manual, c.ignored, t.id);
        n++;
      }
      db.exec('DROP TABLE v1_carry');
    });
    return n;
  }

  seedRules();
  return { importText, syncInbox, syncPdfs, addInstallment, addManualTx, seedPending, seedRecurrences: () => Rec.seed(db), reconcilePending, seedPrint, applyCarry, reclassify, loadRules, categorize, rebuild: () => rebuildInstallments(db, categorize), resolveReview, dismissReview, reprocessReconcile, reprocessMovements };
}

module.exports = { createImporter };
