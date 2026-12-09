'use strict';
// Mesmo lançamento de cartão vindo em DOIS arquivos diferentes (ex.: a mesma fatura exportada em CSV e em OFX): cada formato gera um uid próprio, então sem isto a fatura dobra.
// Regra conservadora e reversível:
//  - chave = cartão + data + valor em centavos + descrição normalizada + tipo (despesa/estorno/pagamento);
//  - dentro de UM arquivo nada é mexido (duas compras iguais legítimas no mesmo arquivo continuam duas: T09);
//  - entre arquivos, vale a contagem MAIOR de um único arquivo (o primeiro importado em caso de empate); as cópias excedentes dos outros arquivos ficam ignored=1 com nota
//    "duplicata: ..." (nada é apagado). Se o usuário desfizer o ignorar, a nota fica e a linha nunca mais é marcada (decisão do usuário prevalece).
const L = require('./lib');
const M = require('./money');

const NOTE = 'duplicata: mesmo lançamento importado de outro arquivo';
function dedupeCrossFile(db) {
  const rows = db.prepare("SELECT id,card_id,file,date,amount,descr,kind,note,ignored FROM tx WHERE card_id IS NOT NULL AND file IS NOT NULL AND projected=0 AND manual=0 AND kind IN ('despesa','estorno','pagamento') ORDER BY id").all();
  const groups = new Map();
  for (const r of rows) {
    if (r.ignored && !String(r.note || '').startsWith('duplicata')) continue; // ignorada pelo usuário por outro motivo: fora da conta
    const k = [r.card_id, r.date, M.toCents(r.amount), L.norm(r.descr), r.kind].join('|');
    if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r);
  }
  let marked = 0;
  for (const rs of groups.values()) {
    const byFile = new Map(); for (const r of rs) { if (!byFile.has(r.file)) byFile.set(r.file, []); byFile.get(r.file).push(r); }
    if (byFile.size < 2) continue;
    const files = [...byFile.entries()].sort((a, b) => b[1].length - a[1].length || a[1][0].id - b[1][0].id);
    const keepFile = files[0][0];
    for (const [f, list] of files) {
      if (f === keepFile) continue;
      for (const r of list) {
        if (r.ignored || String(r.note || '').startsWith('duplicata')) continue; // já marcada, ou o usuário desfez a marca: não mexe
        db.prepare('UPDATE tx SET ignored=1, note=? WHERE id=?').run(`${NOTE} (${keepFile})${r.note ? ' · ' + r.note : ''}`.slice(0, 300), r.id); marked++;
      }
    }
  }
  return { marked };
}

module.exports = { dedupeCrossFile, NOTE };
