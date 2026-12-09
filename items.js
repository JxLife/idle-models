// The Item maker (items.html): name, kind, stats and a look (one of your models, or a picture), shown as the game's
// item card, then posted to the gallery (gallery.html) for everyone to see and vote on.
import { TIERS } from './style.js';
import { loadModel, loadFamilies, loadBodies } from './loader.js';
import { KINDS, STATS, STARTING_STATS, statName, cardHtml, bakeModel, modelIcon, pictureIcon } from './itemkit.js';
import { api, gate, login, esc } from './account.js';

const $ = id => document.getElementById(id);
const DRAFT = 'idlemodels_item_draft';
let draft = (() => { try { return JSON.parse(localStorage.getItem(DRAFT) || 'null'); } catch { return null; } })()
  || { name: '', kind: 'weapon', desc: '', model: '', tier: 'bronze', stats: { attack: 0, strength: 0 }, picture: '' };
let ctx = { families: {}, bodies: {} }, model = null, icon = '';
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
async function drawIcon() {
  icon = '';
  if (draft.picture) icon = draft.picture;
  else if (model) {
    try { icon = modelIcon(model, ctx, draft.tier); } catch (e) { $('note').textContent = `That model could not be drawn: ${e.message}`; }
  }
  drawCard();
}
async function pickModel(id) {
  draft.model = id; model = null;
  if (id) { try { model = await loadModel(id); } catch { model = null; } }
  keep();
  await drawIcon();
}

function fill() {
  $('name').value = draft.name; $('kind').value = draft.kind; $('desc').value = draft.desc; $('tier').value = draft.tier;
  drawStats();
}
$('name').addEventListener('input', e => { draft.name = e.target.value; keep(); drawCard(); });
$('desc').addEventListener('input', e => { draft.desc = e.target.value; keep(); drawCard(); });
$('kind').addEventListener('change', e => {
  const untouched = Object.values(draft.stats).every(v => !v);
  draft.kind = e.target.value;
  if (untouched) draft.stats = Object.fromEntries((STARTING_STATS[draft.kind] || []).map(k => [k, 0]));
  keep(); drawStats(); drawCard();
});
$('tier').addEventListener('change', e => { draft.tier = e.target.value; keep(); drawIcon(); });
$('model').addEventListener('change', e => { draft.picture = ''; pickModel(e.target.value); });
$('picture').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  try { draft.picture = await pictureIcon(file); draft.model = ''; $('model').value = ''; model = null; keep(); drawIcon(); }
  catch (err) { $('note').textContent = err.message; }
  e.target.value = '';
});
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
  draft = { name: '', kind: 'weapon', desc: '', model: '', tier: 'bronze', stats: { attack: 0, strength: 0 }, picture: '' };
  model = null; $('model').value = ''; keep(); fill(); drawIcon(); $('note').textContent = '';
});

$('post').addEventListener('click', async () => {
  const note = $('note');
  if (!login()) { gate(true); return; }
  if (draft.name.trim().length < 2) { note.textContent = 'Give it a name.'; return; }
  if (!icon) { note.textContent = 'Pick a model or a picture for its look.'; return; }
  const stats = Object.fromEntries(Object.entries(draft.stats).filter(([, v]) => v));
  const body = { name: draft.name.trim(), kind: draft.kind, desc: draft.desc.trim(), stats, icon, model: model ? { ...bakeModel(model, ctx), tierList: [draft.tier] } : {} };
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
