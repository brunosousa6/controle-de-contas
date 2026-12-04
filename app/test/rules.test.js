'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../lib');
const { mk } = require('./helpers');

test('regras padrão genéricas: streaming é assinatura, não transporte', () => {
  for (const d of ['NETFLIX.COM SAO PAULO BR', 'NETFLIX', 'PAG*NETFLIX']) {
    const t = mk(); assert.equal(t.imp.categorize(d), 'Assinaturas', d);
  }
  assert.ok(!L.SEED_RULES.some(([p, c]) => /NETFLIX/.test(p) && c === 'Transporte'));
  assert.equal(mk().imp.categorize('UBER TRIP SAO PAULO'), 'Transporte');
});

test('boot corrige regra padrão antiga (user=0) sem tocar regra do usuário nem categoria manual', () => {
  const t = mk();
  const { db } = t; const { createImporter } = require('../importer');
  // estado "v1": regra padrão antiga e uma regra do usuário parecida
  db.prepare("UPDATE rules SET category='Transporte' WHERE pattern='NETFLIX'").run();
  db.prepare("UPDATE rules SET category='Transporte' WHERE pattern='SPOTIFY'").run();
  db.prepare("INSERT OR REPLACE INTO rules(pattern,category,user) VALUES('GOOGLE','Lazer',1)").run();
  const ins = db.prepare(`INSERT INTO tx(uid,source,date,charge_date,month,descr,base,amount,kind,category,cat_manual,modality) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  ins.run('a1', 'Nubank', '2026-11-20', '2026-12-09', '2026-12', 'Netflix', 'Netflix', 10.9, 'despesa', 'Transporte', 0, 'Crédito à vista');
  ins.run('a2', 'Nubank', '2026-11-21', '2026-12-09', '2026-12', 'Netflix', 'Netflix', 10.9, 'despesa', 'Saúde', 1, 'Crédito à vista');
  db.prepare("DELETE FROM settings WHERE key='seed_rules_v4'").run(); // a correção roda uma vez por versão da semente: simula banco anterior
  createImporter(db, t.inbox); // novo boot
  const cat = (u) => db.prepare('SELECT category FROM tx WHERE uid=?').get(u).category;
  assert.equal(cat('a1'), 'Assinaturas');
  assert.equal(cat('a2'), 'Saúde', 'categoria manual preservada');
  assert.deepEqual({ ...db.prepare("SELECT category,user FROM rules WHERE pattern='GOOGLE'").get() }, { category: 'Lazer', user: 1 }, 'regra do usuário preservada');
  assert.equal(db.prepare("SELECT category FROM rules WHERE pattern='NETFLIX' AND user=0").get().category, 'Assinaturas');
  // idempotente
  createImporter(db, t.inbox);
  assert.equal(cat('a1'), 'Assinaturas');
});
