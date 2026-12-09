// The Item maker (items.html): name, kind, stats and a look (one of your models, drawn the game's way), shown as the game's
// item card, then posted to the gallery (gallery.html) for everyone to see and vote on.
import { TIERS } from './style.js';
import { loadModel, loadFamilies, loadBodies } from './loader.js';
import { KINDS, STATS, STARTING_STATS, SHAPES, statName, cardHtml, bakeModel, modelIcon, styleReport, canTryOn } from './itemkit.js';
import { tryOnPanel, wearOf, stateFromWear } from './tryon.js';
import { api, gate, login, esc } from './account.js';

const $ = id => document.getElementById(id);
const DRAFT = 'idlemodels_item_draft';
let draft = (() => { try { return JSON.parse(localStorage.getItem(DRAFT) || 'null'); } catch { return null; } })()
  || { name: '', kind: 'weapon', desc: '', model: '', tier: 'bronze', stats: { attack: 0, strength: 0 } };
let ctx = { families: {}, bodies: {} }, model = null, icon = '', report = null;
const keep = () => { try { localStorage.setItem(DRAFT, JSON.stringify(draft)); } catch {} };

$('kind').innerHTML = KINDS.map(([id, name]) => `<option value="${id}">${name}</option>`).join('');
$('tier').innerHTML = Object.entries(TIERS).map(([id, t]) => `<option value="${id}">${t.name}</option>`).join('');

function drawStats() {
  $('stats').innerHTML = Object.entries(draft.stats).map(([k, v]) => `<div class="row stat"><span class="grow">${esc(statName(k))}</span>
    <input type="number" min="-999" max="999" step="1" value="${v}" data-stat="${k}"><button data-drop="${k}" title="Remove">×</button></div>`).join('')
    || '<p class="muted">No stats.</p>';
  $('statPick').innerHTML = STATS.filter(([k]) => !(k in draft.stats)).map(([k, n]) => `<option value="${k}">${n}</option>`).join('');
  $('statAdd').disabled = !$('statPick').options.length;
}
function drawCard() {
  $('card').innerHTML = cardHtml({ ...draft, stats: draft.stats }, { icon });
}
function drawShapes() {
  $('shapes').innerHTML = (SHAPES[draft.kind] || []).map(([id, n]) => `<a class="btn" href="/?start=${id}" title="Open the modeller with a ready ${esc(n.toLowerCase())} to change">Start from a ${esc(n.toLowerCase())}</a>`).join('');
}
// The check under the card: what a gallery post must be (styleReport()), and how to fix each miss.
function drawStyle() {
  report = null;
  if (model) { try { report = styleReport(model, ctx); } catch {} }
  $('styleBox').innerHTML = !report ? '' : report.problems.length
    ? `<div class="styleCheck warn"><b>Before posting</b><ul>${report.fixes.map(([p, f]) => `<li>${esc(p)}${f ? `<br><span>${esc(f)}</span>` : ''}</li>`).join('')}</ul></div>`
    : `<div class="styleCheck good"><b class="ok">Ready to post</b> <span class="muted">${report.tris} triangles, ${report.colours} colours</span></div>`;
}
// Try on: the model on the 3D character, for kinds that are worn or held; placed by hand, with body parts switched off.
let tryView = null, tryState = {}, tryFor = '';
async function drawTry() {
  tryView?.stop(); tryView = null;
  const on = !!model && canTryOn(draft.kind);
  $('tryBox').hidden = $('tryHead').hidden = !on;
  if (!on) return;
  const key = `${draft.model}|${draft.kind}`;
  if (key !== tryFor) {
    tryState = { ...(tryFor || key !== draft.wearFor ? {} : stateFromWear(draft.wear)), body: tryState.body, partsOpen: tryState.partsOpen };
    tryFor = key;
  }
  const saveWear = () => { draft.wear = wearOf(tryState); draft.wearFor = key; keep(); };
  try { tryView = await tryOnPanel($('tryBox'), { model, kind: draft.kind, tier: draft.tier, ctx, state: tryState, onChange: saveWear }); }
  catch (e) { $('note').textContent = `Could not try it on: ${e.message}`; }
}
async function drawIcon() {
  icon = '';
  if (model) {
    try { icon = modelIcon(model, ctx, draft.tier); } catch (e) { $('note').textContent = `That model could not be drawn: ${e.message}`; }
  }
  drawCard(); drawStyle(); drawTry();
}
async function pickModel(id) {
  draft.model = id; model = null;
  if (id) { try { model = await loadModel(id); } catch { model = null; } }
  keep();
  await drawIcon();
}

function fill() {
  $('name').value = draft.name; $('kind').value = draft.kind; $('desc').value = draft.desc; $('tier').value = draft.tier;
  drawStats(); drawShapes();
}
$('name').addEventListener('input', e => { draft.name = e.target.value; keep(); drawCard(); });
$('desc').addEventListener('input', e => { draft.desc = e.target.value; keep(); drawCard(); });
$('kind').addEventListener('change', e => {
  const untouched = Object.values(draft.stats).every(v => !v);
  draft.kind = e.target.value;
  if (untouched) draft.stats = Object.fromEntries((STARTING_STATS[draft.kind] || []).map(k => [k, 0]));
  keep(); drawStats(); drawShapes(); drawCard(); drawStyle(); drawTry();
});
$('tier').addEventListener('change', e => { draft.tier = e.target.value; keep(); drawIcon(); });
$('model').addEventListener('change', e => pickModel(e.target.value));
$('stats').addEventListener('input', e => {
  const k = e.target.dataset.stat;
  if (!k) return;
  draft.stats[k] = Math.max(-999, Math.min(999, Math.round(Number(e.target.value) || 0)));
  keep(); drawCard();
});
$('stats').addEventListener('click', e => {
  const k = e.target.dataset.drop;
  if (!k) return;
  delete draft.stats[k]; keep(); drawStats(); drawCard();
});
$('statAdd').addEventListener('click', () => { draft.stats[$('statPick').value] = 0; keep(); drawStats(); drawCard(); });
$('clear').addEventListener('click', () => {
  draft = { name: '', kind: 'weapon', desc: '', model: '', tier: 'bronze', stats: { attack: 0, strength: 0 } };
  model = null; $('model').value = ''; keep(); fill(); drawIcon(); $('note').textContent = '';
});

$('post').addEventListener('click', async () => {
  const note = $('note');
  if (!login()) { gate(true); return; }
  if (draft.name.trim().length < 2) { note.textContent = 'Give it a name.'; return; }
  if (!model || !icon) { note.textContent = 'Pick a model for its look.'; return; }
  if (!report || report.problems.length) { note.textContent = 'Fix what the check under the preview lists first.'; return; }
  const stats = Object.fromEntries(Object.entries(draft.stats).filter(([, v]) => v));
  const body = { name: draft.name.trim(), kind: draft.kind, desc: draft.desc.trim(), stats, icon, model: { ...bakeModel(model, ctx), tierList: [draft.tier] }, wear: canTryOn(draft.kind) ? wearOf(tryState) : null };
  $('post').disabled = true; note.textContent = 'Posting…';
  try {
    const { id } = await api('/models/items', body);
    note.innerHTML = `Posted. <a href="/gallery.html#${encodeURIComponent(id)}">See it in the gallery</a>`;
  } catch (e) { note.textContent = e.message; }
  $('post').disabled = false;
});

(async () => {
  fill();
  const [list, families, bodies] = await Promise.all([fetch('/api/models').then(r => r.json()).catch(() => []), loadFamilies(), loadBodies()]);
  ctx = { families, bodies };
  $('model').innerHTML = '<option value="">None</option>' + list.map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  if (draft.model && list.some(m => m.id === draft.model)) { $('model').value = draft.model; await pickModel(draft.model); }
  else await drawIcon();
})();
