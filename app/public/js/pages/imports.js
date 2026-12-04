// Importar: sincronizar pasta, upload de .ofx/.csv/.pdf, avisos de arquivo ausente e histórico (com fatura aberta/parcial).
import { $, $$, esc, money, mlabel, fdate, api } from '../util.js';
import { icon, toast, fail, formModal } from '../ui.js';

const refresh = (keep) => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: !!keep } }));

// Extratos de conta sem vínculo inequívoco com uma conta (fila de revisão): nada foi alterado até o usuário vincular a origem (conta existente ou nova) ou descartar o arquivo.
function reviewsCard(r) {
  const list = r.reviews || []; if (!list.length) return '';
  const accs = r.accounts || [];
  return `<section class="card" aria-labelledby="h-rv"><h3 id="h-rv">Extratos aguardando vínculo <span class="pill proj">${list.length}</span></h3>
    <p class="sub">Nenhum saldo nem baixa foi alterado por estes arquivos. Diga a qual conta cada origem pertence: o vínculo fica salvo e os próximos extratos dela entram sozinhos.</p>
    <ul class="rc-rows">${list.map((x) => `<li class="rv-row"><div class="t"><b>${esc(x.file)}</b><small>${esc(x.reason)}${x.origin ? ` · ${esc(x.origin.org || 'banco')}${x.origin.bank_id ? ` · banco ${esc(x.origin.bank_id)}` : ''}${x.origin.branch_id ? ` · ag. ${esc(x.origin.branch_id)}` : ''} · conta ${esc(x.origin.acct_mask)}` : ''}${x.balance_date ? ` · saldo em ${esc(fdate(x.balance_date))}: ${esc(money(x.balance))}` : ''}</small></div>
      <div class="acts">${x.linkable ? `${accs.length ? `<select data-rvacc="${x.id}" aria-label="Conta do extrato"><option value="">Escolha a conta…</option>${accs.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select><button class="btn sm primary" type="button" data-rvlink="${x.id}">Vincular</button>` : ''}<button class="btn sm" type="button" data-rvnew="${x.id}" data-org="${esc((x.origin && x.origin.org) || '')}">${icon('plus', 'sm')} Criar conta</button>` : ''}<button class="btn sm" type="button" data-rvdrop="${x.id}">Descartar</button></div></li>`).join('')}</ul></section>`;
}

export async function render() {
  const r = await api('/api/imports'); const v = $('#view'); const gaps = new Map((r.warnings || []).filter((w) => w.type === 'fatura_incompleta').map((w) => [w.file, w]));
  v.innerHTML = `<div class="stack">
  <section class="card"><h3>Pasta de entrada</h3><p class="sub">Coloque aqui os extratos (<b>.ofx</b> dos cartões Ourocard e <b>.csv</b> do Nubank, <b>.pdf</b> da fatura do cartão Mercado Pago). A pasta é verificada a cada 5 minutos, ao abrir o sistema e quando você clica em sincronizar. Linhas repetidas nunca duplicam. Arquivo "Próxima Fatura" é fatura <b>aberta</b>: vale como parcial até a fechada chegar.</p>
  <p><code>${esc(r.inbox)}</code></p><div class="toolbar" style="margin-top:12px"><button class="btn primary" type="button" id="sync">${icon('refresh', 'sm')} Sincronizar pasta agora</button></div>
  <div class="drop" id="drop" role="button" tabindex="0" aria-label="Enviar arquivos .ofx, .csv ou .pdf">${icon('upload')}<span>Arraste arquivos .ofx / .csv / .pdf aqui ou clique para escolher</span><input type="file" id="file" multiple accept=".ofx,.csv,.pdf" class="sr-only" tabindex="-1" aria-hidden="true"></div>
  <div id="upRes" role="status" class="muted" style="margin-top:10px"></div></section>
  ${reviewsCard(r)}
  ${r.warnings.length ? `<div class="notice warn">${icon('alert')}<div>${r.warnings.map((w) => esc(w.message)).join('<br>')}</div></div>` : ''}
  <section class="card"><h3>Arquivos importados</h3><p class="sub">Só a fatura em PDF do cartão Mercado Pago é lida (precisa do programa pdftotext/poppler no computador) e só entra se a soma fechar com o total do PDF. Imagens e outros PDFs não são lidos: lance como parcelamento ou lançamento avulso.</p><div class="tablewrap"><table class="stack-m"><thead><tr><th>Arquivo</th><th>Cartão</th><th>Fatura</th><th class="r">Linhas</th><th class="r">Novas</th><th>Importado em</th></tr></thead><tbody>${r.items.map((i) => `<tr><td class="first" style="overflow-wrap:anywhere">${esc(i.file)}</td><td data-l="Cartão">${esc(i.source)}</td><td data-l="Fatura">${i.month ? `${esc(mlabel(i.month))} · vence ${esc(fdate(i.due_date))}` : '—'} ${i.open ? '<span class="badge warn" title="Próxima Fatura: ainda aberta, parcial">aberta / parcial</span>' : ''}${gaps.has(i.file) ? `<span class="badge warn" title="O total oficial da fatura é maior que a soma das linhas importadas">incompleta: faltam ${esc(money(gaps.get(i.file).diff))}</span>` : ''}</td><td class="r num" data-l="Linhas">${i.rows}</td><td class="r num" data-l="Novas">${i.added}</td><td data-l="Importado em">${esc(i.at)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Nenhum arquivo importado ainda.</td></tr>'}</tbody></table></div></section>${(r.notes || []).filter((n) => n.status !== 'importado' || (n.suggestions || []).length).length ? `<section class="card" aria-labelledby="h-pdf"><h3 id="h-pdf">PDFs: o que foi lido, ignorado ou recusado</h3><ul class="stack" style="list-style:none;margin:0;padding:0">${(r.notes || []).filter((n) => n.status !== 'importado' || (n.suggestions || []).length).map((n) => `<li><b style="overflow-wrap:anywhere">${esc(n.file)}</b> <span class="pill ${n.status === 'importado' ? 'good' : n.status === 'ignorado' ? '' : 'bad'}">${esc({ importado: 'lido', ignorado: 'ignorado', recusado: 'recusado', 'sem-leitor': 'sem leitor de PDF' }[n.status] || n.status)}</span><div class="muted">${esc(n.reason)}</div>${(n.suggestions || []).map((x) => `<div class="notice">${icon('info')}<div><b>Sugestão (não gravada):</b> ${esc(x.label)} de ${esc(x.card)}: <b>${esc(x.field === 'limit_value' ? money(x.value) : x.value)}</b>. Confira no app do cartão e informe em <a href="#/cartoes">Cartões</a> se estiver certo.</div></div>`).join('')}</li>`).join('')}</ul></section>` : ''}</div>`;
  const msg = (t) => { $('#upRes').textContent = t; };
  const send = async (files) => {
    const out = [];
    for (const f of files) {
      try { const x = await api('/api/upload?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
        out.push(`${x.file}: ${x.duplicate ? 'já existia (idêntico)' : x.renamed ? 'salvo com outro nome para não sobrescrever' : 'importado'}${(x.results || []).some((y) => y.error) ? ' (com erro)' : ''}`); }
      catch (e) { out.push(`${f.name}: ${e.message}`); if (!e.silent) fail(e); }
    }
    msg(out.join(' · ')); toast('Envio concluído'); refresh(true);
  };
  $('#sync').addEventListener('click', async () => { try { const x = await api('/api/sync', { method: 'POST', body: '{}' }); const n = x.results.reduce((a, i) => a + (i.added || 0), 0); toast(x.results.length ? `${x.results.length} arquivo(s), ${n} novos lançamentos` : 'Nada novo na pasta'); refresh(true); } catch (e) { fail(e); } });
  const rvPost = async (id, act, body, ok) => { const x = await api(`/api/imports/reviews/${id}/${act}`, { method: 'POST', body }); toast(ok(x)); refresh(true); };
  $$('[data-rvlink]').forEach((b) => b.addEventListener('click', async () => { const sel = $(`[data-rvacc="${b.dataset.rvlink}"]`); if (!sel || !sel.value) { toast('Escolha a conta', 'bad'); return; } b.disabled = true; try { await rvPost(b.dataset.rvlink, 'link', { account_id: +sel.value }, (x) => `Origem vinculada; ${x.results.length} arquivo(s) processado(s)`); } catch (e) { fail(e); b.disabled = false; } }));
  $$('[data-rvnew]').forEach((b) => b.addEventListener('click', () => formModal({ title: 'Criar conta a partir do extrato', intro: 'A conta nova recebe este extrato e os próximos da mesma origem.', submitLabel: 'Criar e vincular', body: `<label>Nome da conta<input name="name" required maxlength="60" value="${esc(b.dataset.org)}" placeholder="Ex.: Banco do Brasil"></label>`, onSubmit: async (f) => rvPost(b.dataset.rvnew, 'link', { name: f.get('name') }, (x) => `Conta criada e extrato processado (${x.results.length} arquivo(s))`) })));
  $$('[data-rvdrop]').forEach((b) => b.addEventListener('click', async () => { b.disabled = true; try { await rvPost(b.dataset.rvdrop, 'dismiss', '{}', () => 'Arquivo descartado'); } catch (e) { fail(e); b.disabled = false; } }));
  const dz = $('#drop'); const open = () => $('#file').click();
  dz.addEventListener('click', open); dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  $('#file').addEventListener('change', (e) => send([...e.target.files]));
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); }); dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('over'); send([...e.dataTransfer.files]); });
}
