// The Gallery (gallery.html): everyone's items from the Item maker, by votes or newest, with a vote each. Staff mark
// the ones they pick for the game. An item opens to its card, its model turning in 3D, and what you can do with it.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { evaluate, migrate } from './model.js';
import { meshObject, addLights } from './build.js';
import { cardHtml, kindName, galleryModel, canTryOn, downloadGlb, modelIcon } from './itemkit.js';
import { tryOnPanel, stateFromWear } from './tryon.js';
import { api, gate, login, esc } from './account.js';

const $ = id => document.getElementById(id);
const PAGE = 24;
let sort = 'top', shown = [], total = 0;

function tileHtml(it) {
  const me = login(), own = me && String(it.by?.pid) === String(me.pid);
  return `<div class="tile${it.picked ? ' picked' : ''}" data-open="${esc(it.id)}">
    <img src="${esc(it.icon)}" alt="">
    <b>${esc(it.name)}</b>
    <span class="muted">${esc(kindName(it.kind))} · ${esc(it.by?.name || '?')}</span>
    ${it.picked ? '<span class="badge">Picked</span>' : ''}${it.hidden ? '<span class="badge hiddenBadge">Hidden</span>' : ''}
    <button class="vote${it.voted ? ' on' : ''}" data-vote="${esc(it.id)}" ${own ? 'disabled title="Your item"' : ''}>▲ ${it.votes}</button>
  </div>`;
}
async function load(more = false) {
  const me = login();
  const q = new URLSearchParams({ sort: sort === 'new' ? 'new' : 'top', offset: more ? shown.length : 0, limit: PAGE });
  if (sort === 'mine' && me) q.set('by', me.pid);
  if (sort === 'picked') q.set('picked', '1');
  try {
    const res = await api(`/models/items?${q}`);
    shown = more ? [...shown, ...res.items] : res.items;
    total = res.total ?? shown.length;
  } catch (e) { $('grid').innerHTML = `<p class="bad">${esc(e.message)}</p>`; return; }
  $('grid').innerHTML = shown.map(tileHtml).join('') || `<p class="muted">${sort === 'mine' ? 'You have not posted an item yet.' : 'Nothing here yet.'} <a href="/items.html">Make one</a></p>`;
  $('count').textContent = total ? `${total} item${total === 1 ? '' : 's'}` : '';
  $('more').hidden = shown.length >= total;
}

$('sort').addEventListener('click', e => {
  const b = e.target.closest('[data-sort]');
  if (!b) return;
  if (b.dataset.sort === 'mine' && !login()) { gate(true); return; }
  sort = b.dataset.sort;
  document.querySelectorAll('#sort button').forEach(x => x.classList.toggle('on', x === b));
  load();
});
$('more').addEventListener('click', () => load(true));
$('grid').addEventListener('click', async e => {
  const vote = e.target.closest('[data-vote]');
  if (vote) {
    e.stopPropagation();
    if (!login()) { gate(true); return; }
    const it = shown.find(x => String(x.id) === vote.dataset.vote);
    if (!it) return;
    try {
      const res = await api(`/models/items/${encodeURIComponent(it.id)}/vote`, { vote: !it.voted });
      it.voted = !it.voted;
      it.votes = res.votes ?? it.votes + (it.voted ? 1 : -1);
      vote.outerHTML = tileHtml(it).match(/<button class="vote[\s\S]*?<\/button>/)[0];
    } catch (err) { alert(err.message); }
    return;
  }
  const tile = e.target.closest('[data-open]');
  if (tile) location.hash = tile.dataset.open;
});

// ── One item ─────────────────────────────────────────────────
// The card's icon drawn from the model by the game's renderer, not the picture that was posted with it.
const ownIcon = model => { try { return model ? modelIcon(model, {}) : ''; } catch { return ''; } };
let view = null;
function stopView() { if (view) { view.stop(); view = null; } }
function showModel(canvas, model) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const scene = new THREE.Scene();
  addLights(scene);
  const obj = meshObject(evaluate(migrate(model)).mesh, model.tierList?.[0] || 'bronze');
  const box = new THREE.Box3().setFromObject(obj), size = box.getSize(new THREE.Vector3()).length() || 1;
  obj.position.sub(box.getCenter(new THREE.Vector3()));
  scene.add(obj);
  const camera = new THREE.PerspectiveCamera(30, canvas.width / canvas.height, .01, 100);
  camera.position.set(0, size * .25, size * 1.9);
  const orbit = new OrbitControls(camera, canvas);
  orbit.autoRotate = true; orbit.autoRotateSpeed = 2; orbit.enablePan = false;
  let frame = 0, stopped = false;
  const tick = () => { if (stopped) return; orbit.update(); renderer.render(scene, camera); frame = requestAnimationFrame(tick); };
  tick();
  return () => { stopped = true; cancelAnimationFrame(frame); orbit.dispose(); renderer.dispose(); };
}
// The left of an item's window: the model turning on its own, or on a body (Try on). A new canvas each time, since a
// canvas keeps the WebGL context it was first drawn with.
let tryState = {};
async function showView(model, it, how) {
  stopView();
  const host = $('detailView');
  if (!host) return;
  document.querySelectorAll('#viewSeg button').forEach(b => b.classList.toggle('on', b.dataset.view === how));
  try {
    if (how === 'item') { host.className = ''; host.innerHTML = '<canvas width="360" height="360"></canvas>'; view = { stop: showModel(host.firstChild, model) }; }
    else { host.className = 'tryOn'; const v = await tryOnPanel(host, { model, kind: it.kind, tier: model.tierList?.[0], ctx: {}, state: tryState }); view = { stop: () => v.stop() }; }
  } catch (e) { $('detailNote').textContent = `Could not show it: ${e.message}`; }
}
async function openDetail(id) {
  stopView();
  if (!id) { $('detail').hidden = true; return; }
  const box = $('detailBody');
  $('detail').hidden = false;
  box.innerHTML = '<p class="muted">Loading…</p>';
  let it;
  try { it = await api(`/models/items/${encodeURIComponent(id)}`); }
  catch (e) { box.innerHTML = `<p class="bad">${esc(e.message)}</p><div class="row"><button data-close>Close</button></div>`; return; }
  const me = login(), own = me && String(it.by?.pid) === String(me.pid), model = galleryModel(it.model), hasModel = !!model;
  const tryOn = hasModel && canTryOn(it.kind);
  box.innerHTML = `<div class="detailCols">
      ${hasModel ? `<div class="viewCol">${tryOn ? `<span class="seg" id="viewSeg"><button data-view="item" class="on">Item</button><button data-view="try">Try it on</button></span>` : ''}
        <div id="detailView"><canvas width="360" height="360"></canvas></div></div>` : `<img class="bigIcon" src="${esc(it.icon)}" alt="">`}
      <div>${cardHtml(it, { icon: ownIcon(model) || it.icon })}
        <p class="muted">By ${esc(it.by?.name || '?')} · ${new Date(it.created).toLocaleDateString()} · ▲ ${it.votes}${it.picked ? ' · <b class="ok">Picked by staff</b>' : ''}</p>
        ${it.hidden ? '<p class="bad">Hidden: someone reported it. Staff will look at it.</p>' : ''}
        <div class="row">
          ${hasModel ? '<button id="copyModel">Open in the modeller</button><button id="glbBtn" title="A 3D file for other programs">Download .glb</button>' : ''}
          ${me && !own ? '<button id="reportBtn">Report</button>' : ''}
          ${me?.admin ? `<button id="pickBtn">${it.picked ? 'Unpick' : 'Pick for the game'}</button>` : ''}
          ${own || me?.admin ? '<button id="deleteBtn" class="danger">Delete</button>' : ''}
          <button data-close>Close</button>
        </div><p class="muted" id="detailNote"></p></div>
    </div>`;
  tryState = stateFromWear(it.wear);
  if (hasModel) view = { stop: showModel($('detailView').firstChild, model) };
  $('viewSeg')?.addEventListener('click', e => { const b = e.target.closest('[data-view]'); if (b) showView(model, it, b.dataset.view); });
  $('glbBtn')?.addEventListener('click', () => downloadGlb(model, it.name));
  $('reportBtn')?.addEventListener('click', async () => {
    const reason = prompt(`Report ${it.name}? Say what's wrong (optional). It is hidden until staff look at it.`);
    if (reason === null) return;
    try { await api(`/models/items/${encodeURIComponent(it.id)}/report`, { reason }); location.hash = ''; load(); }
    catch (e) { $('detailNote').textContent = e.message; }
  });
  $('copyModel')?.addEventListener('click', async () => {
    const mid = `gallery_${String(it.id).toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 36)}`;
    const res = await fetch(`/api/models/${mid}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...model, name: String(it.name).slice(0, 40) }) }).then(r => r.json());
    if (res.ok) location.href = `/?model=${mid}`; else $('detailNote').textContent = res.error;
  });
  $('pickBtn')?.addEventListener('click', async () => {
    try { await api(`/models/items/${encodeURIComponent(it.id)}/pick`, { picked: !it.picked }); openDetail(id); load(); }
    catch (e) { $('detailNote').textContent = e.message; }
  });
  $('deleteBtn')?.addEventListener('click', async () => {
    if (!confirm(`Delete ${it.name}? This can't be undone.`)) return;
    try { await api(`/models/items/${encodeURIComponent(it.id)}/delete`, {}); location.hash = ''; load(); }
    catch (e) { $('detailNote').textContent = e.message; }
  });
}
$('detail').addEventListener('click', e => { if (e.target.id === 'detail' || e.target.closest('[data-close]')) location.hash = ''; });
window.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('detail').hidden) location.hash = ''; });
window.addEventListener('hashchange', () => openDetail(decodeURIComponent(location.hash.slice(1))));

load();
if (location.hash.length > 1) openDetail(decodeURIComponent(location.hash.slice(1)));
