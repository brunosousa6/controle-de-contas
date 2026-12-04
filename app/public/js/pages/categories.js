// Categorias: árvore com um nível de subcategoria, contagem de lançamentos/regras, criar, renomear, recolorir, mover, arquivar e unir.
// Toda mudança passa por <dialog> próprio (formModal/confirmModal); nada de alert/confirm nativos. Cores só entram no DOM se forem #rrggbb.
import { $, $$, esc, api } from '../util.js';
import { icon, toast, fail, formModal, confirmModal, emptyState } from '../ui.js';
import { enter } from '../motion.js';

const refresh = (keep) => window.dispatchEvent(new CustomEvent('refresh', { detail: { keep: !!keep } }));
const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || '')) ? String(c).toLowerCase() : '#64748b');
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
let showArchived = false;

function useText(c) { return `${plural(c.tx_count, 'lançamento', 'lançamentos')} · ${plural(c.rule_count, 'regra', 'regras')}`; }

let ruleMap = new Map();
const ruleKind = (r) => (r.user ? 'sua regra' : 'regra padrão');
// Regras de categorização (texto do lançamento -> categoria), com botão para apagar cada uma. Apagar uma regra nunca volta sozinha.
function rulesHTML(c) {
  const rs = ruleMap.get(c.name) || []; if (!rs.length) return '';
  return `<details class="cat-rules"><summary>${plural(rs.length, 'regra', 'regras')} de categorização</summary><ul class="rule-list">${rs.map((r) => `<li><span class="rule-pat"><code>${esc(r.pattern)}</code> <small>${ruleKind(r)}</small></span><button class="btn sm danger" type="button" data-act="delrule" data-rid="${r.id}" aria-label="Apagar a regra ${esc(r.pattern)}">${icon('trash', 'sm')} Apagar regra</button></li>`).join('')}</ul></details>`;
}
function rowHTML(c, { sub = false } = {}) {
  const act = c.archived
    ? `<button class="btn sm" type="button" data-act="restore" data-id="${c.id}">Restaurar</button>`
    : `<button class="btn sm" type="button" data-act="edit" data-id="${c.id}" aria-label="Editar ${esc(c.name)}">${icon('edit', 'sm')} Editar</button>
       ${sub ? '' : `<button class="btn sm" type="button" data-act="addsub" data-id="${c.id}" aria-label="Nova subcategoria em ${esc(c.name)}">${icon('plus', 'sm')} Subcategoria</button>`}
       <button class="btn sm" type="button" data-act="merge" data-id="${c.id}" aria-label="Unir ${esc(c.name)} a outra categoria">Unir…</button>
       <button class="btn sm danger" type="button" data-act="archive" data-id="${c.id}" aria-label="Arquivar ${esc(c.name)}">${icon('archive', 'sm')} Arquivar</button>`;
  return `<li class="cat-row${sub ? ' sub' : ''}${c.archived ? ' off' : ''}"><span class="sw" style="background:${safeColor(c.color)}" aria-hidden="true"></span>
    <div class="cat-name"><b>${esc(c.name)}</b>${c.archived ? ' <span class="badge">arquivada</span>' : ''}<small>${esc(useText(c))}${c.children ? ` · ${plural(c.children, 'subcategoria', 'subcategorias')}` : ''}</small>${rulesHTML(c)}</div>
    <div class="cat-act">${act}</div></li>`;
}

function treeHTML(all) {
  const vis = all.filter((c) => showArchived || !c.archived);
  const roots = vis.filter((c) => !c.parent_id);
  const orphans = vis.filter((c) => c.parent_id && !roots.some((r) => r.id === c.parent_id)); // pai arquivado e oculto: a filha continua visível
  const kids = (id) => vis.filter((c) => c.parent_id === id);
  return `<ul class="cat-tree" aria-label="Categorias">${[...roots, ...orphans].map((r) => `<li class="cat-group">${'<ul class="cat-list">'}${rowHTML(r)}${kids(r.id).map((k) => rowHTML(k, { sub: true })).join('')}</ul></li>`).join('')}</ul>`;
}

// Campos do formulário de categoria. self = categoria em edição (não pode ser filha de si mesma nem de uma filha; quem tem filhas fica principal).
function formBody(all, self, parentId) {
  const roots = all.filter((c) => !c.parent_id && !c.archived && (!self || c.id !== self.id));
  const locked = !!(self && self.children > 0);
  return `<div class="form">
    <label class="wide">Nome<input name="name" required maxlength="40" value="${esc(self ? self.name : '')}" autocomplete="off"></label>
    <label>Cor<input name="color" type="color" value="${safeColor(self ? self.color : '#2563eb')}" aria-describedby="catColorHelp"><span class="help" id="catColorHelp">Usada nos gráficos e listas.</span></label>
    <label>Categoria principal<select name="parent_id" ${locked ? 'disabled' : ''}><option value="">Nenhuma (categoria principal)</option>${roots.map((c) => `<option value="${c.id}" ${(self ? self.parent_id : parentId) === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <span class="help">${locked ? 'Esta categoria tem subcategorias e precisa continuar principal.' : 'Só há um nível de subcategoria. Mover não perde lançamentos nem regras.'}</span></label></div>`;
}
const bodyOf = (f, withParent) => { const b = { name: String(f.get('name')).trim(), color: String(f.get('color')) }; if (withParent) b.parent_id = f.get('parent_id') ? Number(f.get('parent_id')) : null; return b; };

async function editCat(all, self, parentId = null) {
  const ok = await formModal({ title: self ? `Editar ${self.name}` : parentId ? 'Nova subcategoria' : 'Nova categoria', body: formBody(all, self, parentId), submitLabel: self ? 'Salvar' : 'Criar',
    intro: self ? 'Renomear não perde lançamentos nem regras: o nome novo vale em tudo.' : '',
    onSubmit: async (f) => { if (self) await api(`/api/categories/${self.id}`, { method: 'PUT', body: bodyOf(f, !(self.children > 0)) }); else await api('/api/categories', { method: 'POST', body: bodyOf(f, true) }); } });
  if (ok) { toast(self ? 'Categoria atualizada' : 'Categoria criada'); refresh(true); }
}

async function mergeCat(all, from) {
  const targets = all.filter((c) => !c.archived && c.id !== from.id);
  if (!targets.length) { toast('Não há outra categoria para unir.', 'bad'); return; }
  let into = null;
  const picked = await formModal({ title: `Unir ${from.name} a…`, intro: 'Todos os lançamentos, regras e empréstimos desta categoria passam para a categoria de destino.',
    body: `<div class="form"><label class="wide">Unir em<select name="into" required><option value="">Escolha a categoria de destino</option>${targets.map((c) => `<option value="${c.id}">${c.parent_id ? '— ' : ''}${esc(c.name)}</option>`).join('')}</select></label></div>`, submitLabel: 'Continuar',
    onSubmit: async (f) => { if (!f.get('into')) throw new Error('Escolha a categoria de destino.'); into = targets.find((c) => c.id === Number(f.get('into'))); } });
  if (!picked || !into) return;
  const ok = await confirmModal({ title: `Unir ${from.name} em ${into.name}?`, danger: true, confirmLabel: 'Unir categorias',
    message: `${plural(from.tx_count, 'lançamento', 'lançamentos')} e ${plural(from.rule_count, 'regra', 'regras')} de <b>${esc(from.name)}</b> passam para <b>${esc(into.name)}</b>. ${from.children ? 'As subcategorias também passam para o destino. ' : ''}A categoria <b>${esc(from.name)}</b> deixa de existir. Isto não tem como desfazer.` });
  if (!ok) return;
  try { const r = await api(`/api/categories/${from.id}/merge`, { method: 'POST', body: { into: into.id } }); toast(`Unidas: ${r.merged ? plural(r.merged.tx, 'lançamento movido', 'lançamentos movidos') : 'pronto'}`); refresh(true); } catch (e) { fail(e); }
}

async function archiveCat(c) {
  const ok = await confirmModal({ title: `Arquivar ${c.name}?`, danger: true, confirmLabel: 'Arquivar',
    message: `A categoria some das listas de escolha, mas ${plural(c.tx_count, 'lançamento continua', 'lançamentos continuam')} com ela e ${c.rule_count ? 'as regras seguem valendo' : 'nenhuma regra muda'}. Dá para restaurar depois.${c.children ? ' As subcategorias continuam ativas.' : ''}` });
  if (!ok) return;
  try { await api(`/api/categories/${c.id}`, { method: 'PUT', body: { archived: true } }); toast('Categoria arquivada'); refresh(true); } catch (e) { fail(e); }
}

async function deleteRule(r) {
  const ok = await confirmModal({ title: 'Apagar esta regra?', danger: true, confirmLabel: 'Apagar regra',
    message: `A regra <b>${esc(r.pattern)}</b> (${ruleKind(r)}) manda lançamentos com esse texto para <b>${esc(r.category)}</b>. Ao apagar, os lançamentos que só ela classificava passam pelas outras regras ou ficam em Outros; o que você mudou à mão não muda. A regra não volta sozinha (nem pela fatura nem pelo padrão do app).` });
  if (!ok) return;
  try { await api(`/api/rules/${r.id}`, { method: 'DELETE' }); toast('Regra apagada'); refresh(true); } catch (e) { fail(e); }
}

export async function render() {
  const v = $('#view'); const [all, rl] = await Promise.all([api('/api/categories'), api('/api/rules').catch(() => ({ items: [] }))]);
  ruleMap = new Map(); for (const r of rl.items || []) { if (!ruleMap.has(r.category)) ruleMap.set(r.category, []); ruleMap.get(r.category).push(r); }
  const allRules = rl.items || [];
  const nArch = all.filter((c) => c.archived).length;
  v.innerHTML = `<div class="stack"><div class="row-between"><p class="muted" style="max-width:66ch">Organize seus gastos em categorias e subcategorias (um nível). Renomear, mover ou unir atualiza lançamentos e regras juntos.</p>
    <span class="toolbar" style="margin:0"><label class="check"><input type="checkbox" id="catArch" ${showArchived ? 'checked' : ''}> Mostrar arquivadas${nArch ? ` (${nArch})` : ''}</label><button class="btn primary" type="button" id="catNew">${icon('plus', 'sm')} Nova categoria</button></span></div>
    <section class="card" aria-labelledby="catH"><h3 id="catH">Categorias</h3>${all.length ? treeHTML(all) : emptyState('Nenhuma categoria cadastrada.')}</section></div>`;
  $('#catNew').addEventListener('click', () => editCat(all, null).catch(fail));
  $('#catArch').addEventListener('change', (e) => { showArchived = e.target.checked; refresh(true); });
  $$('[data-act]', v).forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.act;
    if (a === 'delrule') { const r = allRules.find((x) => x.id === Number(b.dataset.rid)); if (r) deleteRule(r).catch(fail); return; }
    const c = all.find((x) => x.id === Number(b.dataset.id)); if (!c) return;
    if (a === 'edit') editCat(all, c).catch(fail);
    else if (a === 'addsub') editCat(all, null, c.id).catch(fail);
    else if (a === 'merge') mergeCat(all, c).catch(fail);
    else if (a === 'archive') archiveCat(c).catch(fail);
    else if (a === 'restore') api(`/api/categories/${c.id}`, { method: 'PUT', body: { archived: false } }).then(() => { toast('Categoria restaurada'); refresh(true); }).catch(fail);
  }));
  enter(v);
}
