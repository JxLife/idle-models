import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { PolyMesh } from './mesh.js';
import { SHAPES, meshObject, addLights, renderIcon, renderScene, shadingFor } from './build.js';
import { TIERS, PALETTE, BUDGETS, paintHex, checkStyle, defaultCamera } from './style.js';
import { blankModel, migrate, evaluate, describe, iconList, itemFor, meshPrint, wornMatrix, placementOf, socketMatrix, boneMatrices, posedBody, posedItem, poseFromEuler, POSES, undressed, bareOf } from './model.js';
import { simplifyOutline } from './sketch.js';
import { METHODS, TWO_VIEW, PICTURE_DEFAULTS, pictureUrl, loadPicture, pictureCanvas, keepPicture, preparePictures, meshFromPictures, MODEL_FILE, readModelFile, meshFromObject, makeAi3d } from './imagetool.js';
import { loadFamilies, loadBodies, imagePixels, canvasPixels, artUrl } from './loader.js';
import { scoreIcons, TARGETS } from './compare.js';
import { saveToGame } from './doll-save.js';

const $ = id => document.getElementById(id);
const r5 = n => Math.round(n * 1e5) / 1e5;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48);
const num = (v, d = 0) => (Number.isFinite(Number(v)) && v !== '' ? Number(v) : d);

let model = blankModel(), modelId = '', families = {}, bodies = {}, tier = 'bronze', icons = [], wearBody = '', bodyObj = null;
// The pose the body is shown in: saved with the item (fit.pose) once it has a fit. gizmoFor: what the gizmo moves
// ('mesh' the selection, 'place' the item on the body, 'joint' a bone). posingJoints: joint handles shown.
let loosePose = {}, gizmoFor = 'mesh', posingJoints = false, jointPicked = null;
const getPose = () => model.fit?.pose || loosePose;
function setPose(p) { if (model.fit) model.fit.pose = p; else loosePose = p; }
let mesh = new PolyMesh(), errors = [], dirty = false, saved = false;
let mode = 'object', selMode = 'face', selectedStep = -1, paintKey = 'metal', tab = 'add';
const sel = { verts: new Set(), faces: new Set(), edges: [] };
const history = [], future = [];

// ── Scene ──────────────────────────────────────────────────────────────
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
view.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1d1f25);
addLights(scene);
// The view's camera: perspective, or flat (orthographic) for modelling over a picture. `camera` is whichever is on.
const perspCam = new THREE.PerspectiveCamera(40, 1, 0.01, 100), orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -50, 100);
let camera = perspCam;
camera.position.set(1.6, 1.2, 2.6);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
const grid = new THREE.GridHelper(2, 20, 0x4a4d58, 0x30333b);
grid.position.y = -1;
scene.add(grid);
const holder = new THREE.Group();
scene.add(holder);
let meshObj = null;
// The item's own space: on its own it sits at the origin; tried on a body, the body's socket and the item's fit
// place it there, and every edit still works in the item's own coordinates.
const itemSpace = new THREE.Group();
itemSpace.matrixAutoUpdate = false;
holder.add(itemSpace);
const overlay = new THREE.Group();
itemSpace.add(overlay);
const pivot = new THREE.Object3D();
itemSpace.add(pivot);
const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setSize(.8);
scene.add(gizmo.getHelper());
function fitOrtho(half = null) {
  const r = view.getBoundingClientRect(), aspect = r.width / Math.max(1, r.height);
  half ??= (orthoCam.top - orthoCam.bottom) / 2 || 1;
  Object.assign(orthoCam, { left: -half * aspect, right: half * aspect, top: half, bottom: -half });
  orthoCam.updateProjectionMatrix();
}
new ResizeObserver(() => {
  const r = view.getBoundingClientRect();
  renderer.setSize(r.width, r.height);
  perspCam.aspect = r.width / r.height;
  perspCam.updateProjectionMatrix();
  fitOrtho();
}).observe(view);
renderer.setAnimationLoop(() => { orbit.update(); renderer.render(scene, camera); });

// ── History ────────────────────────────────────────────────────────────
const snap = () => JSON.stringify(model);
function remember() { history.push(snap()); if (history.length > 300) history.shift(); future.length = 0; dirty = true; saved = false; }
function undo() { if (!history.length) return; future.push(snap()); model = JSON.parse(history.pop()); clearSel(); rebuild(); drawModelPanel(); }
function redo() { if (!future.length) return; history.push(snap()); model = JSON.parse(future.pop()); clearSel(); rebuild(); drawModelPanel(); }

// ── Building the view ──────────────────────────────────────────────────
let iconTimer = null, lastRefs = null;
function rebuild({ keepSel = true } = {}) {
  const t0 = performance.now();
  ({ mesh, errors } = evaluate(model, { families, bodies, wearOn: wearBody || null }));
  if (keepSel) {
    for (const f of [...sel.faces]) if (!mesh.faces[f]) sel.faces.delete(f);
    for (const v of [...sel.verts]) if (!mesh.verts[v]) sel.verts.delete(v);
    sel.edges = sel.edges.filter(([a, b]) => mesh.verts[a] && mesh.verts[b]);
  } else clearSel(false);
  showMesh(mesh);
  drawSteps();
  drawStepPanel();
  drawCheck();
  drawMorph();
  status(`${mesh.triCount()} triangles · ${mesh.verts.length} vertices · built in ${Math.round(performance.now() - t0)} ms`);
  $('start').hidden = !!(model.steps.length || model.body || model.family);
  $('bodyBtn').classList.toggle('on', !!wearBody);
  $('bodyBtn').disabled = !!model.body;
  const refSig = JSON.stringify(model.refs || []);
  if (refSig !== lastRefs) { lastRefs = refSig; drawRefList(); drawRefs(); }
  clearTimeout(iconTimer);
  iconTimer = setTimeout(drawIcon, 150);
}
function showMesh(m) {
  if (meshObj) { itemSpace.remove(meshObj); meshObj.geometry.dispose(); }
  // Armour worn in body space follows the pose in Object mode; Edit mode shows it at rest, where its steps work.
  const body = bodies[wearBody];
  if (body && mode !== 'edit') m = posedItem(m, model, body, evaluate(body).mesh, getPose());
  meshObj = meshObject(m, tier, model.camera?.tones ?? .07);
  itemSpace.add(meshObj);
  drawOverlay(m);
  placeOnBody();
}
function drawOverlay(m = mesh) {
  for (const c of [...overlay.children]) { overlay.remove(c); c.geometry?.dispose(); }
  if (mode !== 'edit' && !wire) return;
  const edges = m.edges(), pos = [];
  for (const [a, b] of edges) pos.push(...m.verts[a], ...m.verts[b]);
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  overlay.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x14161c, transparent: true, opacity: .55 })));
  if (mode !== 'edit') return;
  if (sel.faces.size) {
    const sub = new PolyMesh(m.verts, [...sel.faces].map(f => m.faces[f]).filter(Boolean));
    const g = sub.toGeometry(tier, { tones: 0 });
    overlay.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xffc83a, transparent: true, opacity: .45, polygonOffset: true, polygonOffsetFactor: -2, depthWrite: false })));
  }
  const selEdges = [...sel.edges];
  if (selMode === 'face') for (const f of sel.faces) m.faces[f]?.v.forEach((a, i, v) => selEdges.push([a, v[(i + 1) % v.length]]));
  if (selEdges.length) {
    const p = [];
    for (const [a, b] of selEdges) p.push(...m.verts[a], ...m.verts[b]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    overlay.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffd25a, depthTest: false })));
  }
  if (selMode === 'vert') {
    const p = [], c = [];
    m.verts.forEach((v, i) => { p.push(...v); const on = sel.verts.has(i); c.push(on ? 1 : .1, on ? .82 : .1, on ? .35 : .12); });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    overlay.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, vertexColors: true, depthTest: false })));
  }
}
const status = t => { $('status').textContent = t + (errors.length ? ` · ${errors.length} step${errors.length > 1 ? 's' : ''} failed` : ''); };

// ── Modes and selection ────────────────────────────────────────────────
function setMode(m) {
  if (m === 'edit' && gizmoFor !== 'mesh') stopPlace();
  mode = m;
  document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  document.body.classList.toggle('edit-mode', m === 'edit');
  if (m === 'object') clearSel(false);
  gizmo.detach();
  if (meshObj) showMesh(mesh); else drawOverlay();
}
function setSelMode(s) {
  selMode = s;
  document.querySelectorAll('[data-sel]').forEach(b => b.classList.toggle('on', b.dataset.sel === s));
  clearSel();
}
function clearSel(redraw = true) { sel.verts.clear(); sel.faces.clear(); sel.edges = []; gizmo.detach(); if (redraw) drawOverlay(); }
// The vertices a move, rotate or scale acts on: the selection in Edit mode, everything in Object mode.
function selectedVerts() {
  if (mode === 'object') return mesh.verts.map((_, i) => i);
  if (selMode === 'vert') return [...sel.verts];
  if (selMode === 'edge') return [...new Set(sel.edges.flat())];
  return mesh.vertsOf([...sel.faces]);
}

const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
let down = null;
renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || gizmo.dragging || gizmo.axis || e.button !== 0) return;
  const r = renderer.domElement.getBoundingClientRect();
  mouse.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
  ray.setFromCamera(mouse, camera);
  // Posing: a click on a joint picks it; elsewhere it keeps the joint picked rather than editing the item.
  if (posingJoints) { const j = ray.intersectObjects(joints.children)[0]; if (j) pickJoint(j.object.userData.joint); return; }
  if (gizmoFor === 'place') return;
  if (mode !== 'edit') { setMode('edit'); }
  const hit = meshObj && ray.intersectObject(meshObj)[0];
  if (!e.shiftKey) { sel.verts.clear(); sel.faces.clear(); sel.edges = []; }
  if (hit) {
    const fi = meshObj.userData.triFace[hit.faceIndex], f = mesh.faces[fi], p = itemSpace.worldToLocal(hit.point.clone()).toArray();
    const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    if (selMode === 'face') sel.faces.has(fi) && e.shiftKey ? sel.faces.delete(fi) : sel.faces.add(fi);
    else if (selMode === 'vert') { const v = f.v.reduce((b, v) => d(mesh.verts[v], p) < d(mesh.verts[b], p) ? v : b, f.v[0]); sel.verts.has(v) && e.shiftKey ? sel.verts.delete(v) : sel.verts.add(v); }
    else {
      let best = null, bd = Infinity;
      f.v.forEach((a, i) => { const b = f.v[(i + 1) % f.v.length], m = mesh.verts[a].map((x, k) => (x + mesh.verts[b][k]) / 2); if (d(m, p) < bd) { bd = d(m, p); best = [a, b]; } });
      sel.edges.push(best);
    }
  }
  gizmo.detach();
  drawOverlay();
  status(`${sel.faces.size || sel.edges.length || sel.verts.size} selected`);
});

// G/R/S: the gizmo on the selection's centre; each drag becomes a move step.
let dragStart = null, dragVerts = null;
function startTransform(kind) {
  if (gizmoFor === 'place') return startPlace(kind);
  gizmoFor = 'mesh';
  const verts = selectedVerts();
  if (!verts.length) return status('Select something first (click it in Edit mode)');
  const c = verts.reduce((s, v) => s.add(new THREE.Vector3(...mesh.verts[v])), new THREE.Vector3()).divideScalar(verts.length);
  pivot.position.copy(c); pivot.rotation.set(0, 0, 0); pivot.scale.set(1, 1, 1);
  gizmo.setMode(kind);
  gizmo.attach(pivot);
  document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === { translate: 'move', rotate: 'rotate', scale: 'scale' }[kind]));
}
gizmo.addEventListener('dragging-changed', e => {
  orbit.enabled = !e.value;
  if (gizmoFor !== 'mesh') return;
  if (e.value) { pivot.updateMatrix(); dragStart = pivot.matrix.clone().invert(); dragVerts = selectedVerts(); return; }
  pivot.updateMatrix();
  const delta = pivot.matrix.clone().multiply(dragStart);
  const id = new THREE.Matrix4();
  if (delta.elements.every((v, i) => Math.abs(v - id.elements[i]) < 1e-6)) return;
  const last = model.steps.at(-1);
  remember();
  if (last?.op === 'move' && JSON.stringify(last.verts) === JSON.stringify(dragVerts) && selectedStep === model.steps.length - 1)
    last.matrix = delta.multiply(new THREE.Matrix4().fromArray(last.matrix)).toArray().map(r5);
  else model.steps.push({ op: 'move', verts: dragVerts, matrix: delta.toArray().map(r5) });
  selectedStep = model.steps.length - 1;
  rebuild();
  startTransform(gizmo.getMode());
});
gizmo.addEventListener('objectChange', () => {
  if (gizmoFor !== 'mesh' || !gizmo.dragging || !dragStart) return;
  pivot.updateMatrix();
  showMesh(mesh.transform(pivot.matrix.clone().multiply(dragStart).toArray(), dragVerts));
});

// ── Steps ──────────────────────────────────────────────────────────────
// keep: what stays selected after the step (the same faces for extrude/inset/bevel, which keep their ids).
function addStep(step, { keep = false } = {}) {
  remember();
  model.steps.push(step);
  selectedStep = model.steps.length - 1;
  if (!keep) clearSel(false);
  rebuild();
}
function runOp(op) {
  if (mode !== 'edit' && op !== 'mirror') return status('Edit mode first (Tab)');
  const faces = [...sel.faces];
  const needFaces = () => { if (!faces.length || selMode !== 'face') { status('Select faces first (3, then click)'); return false; } return true; };
  switch (op) {
    case 'extrude': if (needFaces()) { addStep({ op: 'extrude', faces, dist: .08 }, { keep: true }); startTransform('translate'); } break;
    case 'inset': if (needFaces()) addStep({ op: 'inset', faces, amount: .25 }, { keep: true }); break;
    case 'bevel': if (needFaces()) addStep({ op: 'bevel', faces, amount: .2, depth: .03 }, { keep: true }); break;
    case 'loopcut': {
      const e = sel.edges.at(-1);
      if (!e) return status('Select an edge first (2, then click one)');
      addStep({ op: 'loopcut', edge: e, t: .5 }); break;
    }
    case 'merge': { const v = selectedVerts(); if (v.length < 2) return status('Select two or more vertices'); addStep({ op: 'merge', verts: v }); break; }
    case 'mirror': addStep({ op: 'mirror', axis: 0 }); break;
    case 'delete': if (needFaces()) addStep({ op: 'delete', faces }); break;
  }
}
function paintSelected() {
  const faces = [...sel.faces];
  if (!faces.length) return status('Select faces to paint (Edit mode, 3, click)');
  const last = model.steps.at(-1);
  if (last?.op === 'paint' && last.paint === paintKey && selectedStep === model.steps.length - 1) { remember(); last.faces = [...new Set([...last.faces, ...faces])]; rebuild(); return; }
  addStep({ op: 'paint', faces, paint: paintKey }, { keep: true });
}

function drawSteps() {
  const errAt = new Map(errors.map(e => [e.step, e.message]));
  $('steps').innerHTML = model.steps.map((s, i) => `
    <li data-i="${i}" class="${i === selectedStep ? 'sel' : ''} ${s.off ? 'off' : ''} ${errAt.has(i) ? 'err' : ''}" title="${esc(errAt.get(i) || '')}">
      <span class="name">${esc(describe(s))}</span>
      <button data-act="up" title="Earlier">↑</button><button data-act="down" title="Later">↓</button>
      <button data-act="off" title="${s.off ? 'Turn this step back on' : 'Turn this step off (keep it, skip it)'}">${s.off ? 'On' : 'Off'}</button><button data-act="del" title="Delete this step">×</button>
    </li>`).join('') || '<li class="muted">No steps yet: start from a picture, draw, add a shape or start from a family.</li>';
  if ($('stepCount')) $('stepCount').textContent = model.steps.length ? model.steps.length : '';
}
$('steps').addEventListener('click', e => {
  const li = e.target.closest('li[data-i]');
  if (!li) return;
  const i = Number(li.dataset.i), act = e.target.dataset.act;
  if (act === 'del') { remember(); model.steps.splice(i, 1); selectedStep = Math.min(selectedStep, model.steps.length - 1); return rebuild(); }
  if (act === 'off') { remember(); model.steps[i].off = !model.steps[i].off; return rebuild(); }
  if (act === 'up' || act === 'down') {
    const j = i + (act === 'up' ? -1 : 1);
    if (j < 0 || j >= model.steps.length) return;
    remember();
    [model.steps[i], model.steps[j]] = [model.steps[j], model.steps[i]];
    selectedStep = j;
    return rebuild();
  }
  selectedStep = i;
  drawSteps();
  drawStepPanel();
});

// The selected step's settings, editable; the model replays from that step when one changes.
const FIELDS = {
  shape: ['name', 'mode', 'paint', 'pos', 'rot', 'scale', 'detail', 'bevel', 'tip', 'flat', 'taper', 'thickness', 'radius'],
  draw: ['mode', 'paint', 'puff', 'budget', 'depth', 'bevel', 'sides', 'pos', 'rot', 'scale'],
  trace: ['budget'],
  extrude: ['dist'], inset: ['amount'], bevel: ['amount', 'depth'], loopcut: ['t'], mirror: ['axis'], paint: ['paint'],
  shade: ['smooth'], reduce: ['target'], snap: ['tier'], bodypart: ['offset', 'paint'], wrap: ['offset', 'reach'],
};
const fieldFor = { shape: { block: ['bevel'], cylinder: ['bevel'], blade: ['tip', 'flat', 'taper'], ring: ['thickness'], tube: ['radius'] }, draw: { inflate: ['puff', 'budget'], extrude: ['depth', 'bevel'], lathe: ['sides'] } };
const paletteOptions = cur => Object.entries(PALETTE).map(([k, p]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(p.label)}</option>`).join('');
function drawStepPanel() {
  const s = model.steps[selectedStep], el = $('stepPanel');
  if (!s) { el.innerHTML = ''; return; }
  const optional = { ...Object.fromEntries(Object.values(fieldFor.shape).flat().map(k => [k, 'shape'])), ...Object.fromEntries(Object.values(fieldFor.draw).flat().map(k => [k, 'draw'])) };
  const keys = (FIELDS[s.op] || []).filter(k => {
    if (s.op === 'shape' && optional[k] === 'shape') return (fieldFor.shape[s.shape] || []).includes(k);
    if (s.op === 'draw' && ['puff', 'budget', 'depth', 'bevel', 'sides'].includes(k)) return (fieldFor.draw[s.kind] || []).includes(k);
    return true;
  });
  const input = k => {
    const v = s[k];
    if (k === 'paint') return `<label>Paint <select data-k="paint">${paletteOptions(v)}</select></label>`;
    if (k === 'mode') return `<label>Adds or cuts <select data-k="mode"><option value="add" ${v !== 'cut' ? 'selected' : ''}>Add</option><option value="cut" ${v === 'cut' ? 'selected' : ''}>Cut</option></select></label>`;
    if (k === 'tier') return `<label>Tier <select data-k="tier"><option value="">None</option>${Object.entries(TIERS).map(([id, t]) => `<option value="${id}" ${id === v ? 'selected' : ''}>${t.name}</option>`).join('')}</select></label>`;
    if (k === 'axis') return `<label>Axis <select data-k="axis">${['X', 'Y', 'Z'].map((a, i) => `<option value="${i}" ${num(v) === i ? 'selected' : ''}>${a}</option>`).join('')}</select></label>`;
    if (k === 'smooth') return `<label class="check"><input type="checkbox" data-k="smooth" ${v ? 'checked' : ''}> Smooth</label>`;
    if (k === 'detail') return `<label>Facets <select data-k="detail">${[1, 2, 3, 4].map(d => `<option ${(v || 1) === d ? 'selected' : ''}>${d}</option>`).join('')}</select></label>`;
    if (Array.isArray(v) || ['pos', 'rot', 'scale', 'radius'].includes(k)) {
      const arr = v || (k === 'scale' ? [1, 1, 1] : k === 'radius' ? [.08, .08] : [0, 0, 0]);
      return `<label>${{ pos: 'Position', rot: 'Rotation (degrees)', scale: 'Size', radius: 'Radius at start, end' }[k] || k}</label><div class="vec${arr.length === 2 ? ' two' : ''}">${arr.map((n, j) => `<input data-k="${k}" data-j="${j}" value="${n}">`).join('')}</div>`;
    }
    const label = { offset: 'Out from the skin', reach: 'Reach', dist: 'Distance', amount: 'Amount (0 to 1)', depth: 'Depth', t: 'Where along the edge (0 to 1)', target: 'Triangles', puff: 'Puff', budget: 'Triangles', bevel: 'Bevel', tip: 'Point length', flat: 'Flat face', taper: 'Width at the point', thickness: 'Thickness', sides: 'Sides', name: 'Name' }[k] || k;
    return `<label>${label} <input data-k="${k}" value="${esc(v ?? '')}"></label>`;
  };
  el.innerHTML = `<h2>Step ${selectedStep + 1}: ${esc(describe(s))}</h2>${keys.map(input).join('')}
    ${s.op === 'trace' ? `<p class="muted">${esc(METHODS[s.method || 'round'].split(':')[0])}, from ${esc(s.image ? 'a picture' : s.icon)}${s.side ? ' and a side picture' : ''}.</p><div class="row"><button id="retrace">Change in Picture to 3D…</button></div>` : ''}
    ${errors.find(e => e.step === selectedStep) ? `<p class="bad">${esc(errors.find(e => e.step === selectedStep).message)}</p>` : ''}`;
  $('retrace')?.addEventListener('click', () => openPicture({ step: selectedStep }));
}
$('stepPanel').addEventListener('change', e => {
  const s = model.steps[selectedStep], t = e.target, k = t.dataset.k;
  if (!s || !k) return;
  remember();
  if (t.dataset.j !== undefined) { s[k] = [...(s[k] || (k === 'scale' ? [1, 1, 1] : [0, 0, 0]))]; s[k][t.dataset.j] = num(t.value); }
  else if (['paint', 'mode', 'tier', 'name'].includes(k)) s[k] = t.value;
  else if (k === 'smooth') s[k] = t.checked;
  else s[k] = num(t.value, s[k]);
  if (s.op === 'trace' && k === 'budget') return retrace(selectedStep);
  rebuild();
});

// ── Add: shapes, draw, trace, family base ──────────────────────────────
const SHAPE_DEFAULTS = {
  block: { scale: [.3, .3, .3] }, wedge: { scale: [.3, .3, .2] }, pyramid: { scale: [.3, .3, .3] }, cylinder: { scale: [.2, .4, .2] },
  cone: { scale: [.2, .4, .2] }, egg: { scale: [.3, .4, .3] }, ring: { scale: [.4, .4, .4] }, blade: { scale: [.16, .9, .05], tip: .2, flat: .5 },
  tube: { points: [[0, -.4, 0], [0, 0, 0], [0, .4, 0]], radius: [.06, .06] },
};
$('shapes').innerHTML = SHAPES.map(s => `<button data-shape="${s}">${s[0].toUpperCase() + s.slice(1)}</button>`).join('');
$('shapes').addEventListener('click', e => {
  const shape = e.target.dataset.shape;
  if (shape) addStep({ op: 'shape', mode: 'add', shape, paint: paintKey, pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1], detail: 1, ...structuredClone(SHAPE_DEFAULTS[shape]) });
});

// A traced step made again from its pictures and settings (Trace again, or a setting changed on the step).
async function retrace(i) {
  const s = model.steps[i];
  status('Making it again…');
  try {
    const m = await meshFromPictures(s, { shading: shadingFor(), cache: P.cache });
    model.steps[i] = { ...s, mesh: { verts: m.verts, faces: m.faces } };
  } catch (e) { status(e.message); return; }
  rebuild();
}
$('familyAdd').addEventListener('click', () => {
  const id = $('familyPick').value;
  if (!id) return;
  const fam = families[id];
  const first = !model.steps.length;
  addStep({ op: 'base', family: id });
  if (first) { model.type = fam.type; model.camera = structuredClone(fam.camera); drawModelPanel(); rebuild(); }
  tab = 'morph'; showTab();
});

// ── Draw ───────────────────────────────────────────────────────────────
const dc = $('drawCanvas'), dctx = dc.getContext('2d'), D = { pts: [], kind: 'inflate', ref: null, down: false, drag: false };
const toModel = (x, y) => [r5((x - 260) / 236), r5((260 - y) / 236)];
const toCanvas = ([x, y]) => [x * 236 + 260, 260 - y * 236];
const KIND_PARAMS = { inflate: [['puff', 'Puff', .8], ['budget', 'Triangles', 200]], extrude: [['depth', 'Depth', .12], ['bevel', 'Bevel', .02]], lathe: [['sides', 'Sides', 8]] };
function drawKindParams() {
  $('kindParams').innerHTML = KIND_PARAMS[D.kind].map(([k, l, v]) => `<label>${l} <input data-dk="${k}" value="${v}"></label>`).join('')
    + `<p class="muted">${{ inflate: 'An outline, blown up round.', extrude: 'An outline, pushed out flat.', lathe: 'A profile right of the dashed line, spun round it.' }[D.kind]}</p>`;
  document.querySelectorAll('.kinds [data-kind]').forEach(b => b.classList.toggle('on', b.dataset.kind === D.kind));
  paintDraw();
}
function paintDraw() {
  dctx.clearRect(0, 0, 520, 520);
  if (D.ref) { dctx.globalAlpha = .45; dctx.imageSmoothingEnabled = false; dctx.drawImage(D.ref, 260 - 236, 260 - 236, 472, 472); dctx.globalAlpha = 1; }
  dctx.strokeStyle = '#3a3d47';
  for (let i = -1; i <= 1.001; i += .25) { const [x] = toCanvas([i, 0]), [, y] = toCanvas([0, i]); dctx.beginPath(); dctx.moveTo(x, 0); dctx.lineTo(x, 520); dctx.moveTo(0, y); dctx.lineTo(520, y); dctx.stroke(); }
  dctx.setLineDash([6, 5]); dctx.strokeStyle = D.kind === 'lathe' ? '#d6a92e' : '#555'; dctx.beginPath(); dctx.moveTo(260, 0); dctx.lineTo(260, 520); dctx.stroke(); dctx.setLineDash([]);
  if (!D.pts.length) return;
  dctx.strokeStyle = '#ffd25a'; dctx.lineWidth = 2; dctx.beginPath();
  D.pts.forEach((p, i) => { const [x, y] = toCanvas(p); i ? dctx.lineTo(x, y) : dctx.moveTo(x, y); });
  if (D.kind !== 'lathe' && D.pts.length > 2) dctx.closePath();
  dctx.stroke(); dctx.lineWidth = 1;
  dctx.fillStyle = '#ffd25a';
  for (const p of D.pts) { const [x, y] = toCanvas(p); dctx.fillRect(x - 3, y - 3, 6, 6); }
  $('drawNote').textContent = `${D.pts.length} points`;
}
const canvasXY = e => { const r = dc.getBoundingClientRect(); return [(e.clientX - r.left) * 520 / r.width, (e.clientY - r.top) * 520 / r.height]; };
dc.addEventListener('pointerdown', e => { D.down = canvasXY(e); D.drag = false; dc.setPointerCapture(e.pointerId); });
dc.addEventListener('pointermove', e => {
  if (!D.down) return;
  const p = canvasXY(e), last = D.pts.length ? toCanvas(D.pts.at(-1)) : D.down;
  if (!D.drag && Math.hypot(p[0] - D.down[0], p[1] - D.down[1]) > 6) { D.drag = true; D.pts.push(toModel(...D.down)); }
  if (D.drag && Math.hypot(p[0] - last[0], p[1] - last[1]) > 7) { D.pts.push(toModel(...p)); paintDraw(); }
});
dc.addEventListener('pointerup', e => {
  if (D.down && !D.drag) D.pts.push(toModel(...canvasXY(e)));
  D.down = null;
  paintDraw();
});
function openDraw() {
  $('drawModal').hidden = false; D.pts = []; drawKindParams();
  // The model's reference pictures can be traced over too.
  const refs = [...new Set((model.refs || []).map(r => r.image))];
  $('drawRef').innerHTML = `<option value="">Nothing</option>${refs.length ? `<optgroup label="Reference pictures">${refs.map((r, i) => `<option value="${esc(r)}">Reference ${i + 1}${r.startsWith('images/') ? '' : `: ${esc(r)}`}</option>`).join('')}</optgroup>` : ''}<optgroup label="Game icons">${icons.map(i => `<option>${i}</option>`).join('')}</optgroup>`;
  D.ref = null;
}
$('drawOpen').addEventListener('click', openDraw);
$('drawCancel').addEventListener('click', () => { $('drawModal').hidden = true; });
$('drawUndo').addEventListener('click', () => { D.pts.pop(); paintDraw(); });
$('drawClear').addEventListener('click', () => { D.pts = []; paintDraw(); });
document.querySelectorAll('.kinds [data-kind]').forEach(b => b.addEventListener('click', () => { D.kind = b.dataset.kind; drawKindParams(); }));
$('drawRef').addEventListener('change', async e => {
  D.ref = null;
  if (e.target.value) { const img = new Image(); img.src = await pictureUrl(e.target.value); await img.decode().catch(() => {}); D.ref = img; }
  paintDraw();
});
$('drawMake').addEventListener('click', () => {
  const need = D.kind === 'lathe' ? 2 : 3;
  if (D.pts.length < need) { $('drawNote').textContent = `Place at least ${need} points first.`; return; }
  const params = Object.fromEntries([...document.querySelectorAll('[data-dk]')].map(i => [i.dataset.dk, num(i.value)]));
  let points = D.pts.length > 12 ? simplifyOutline(D.pts, .008) : D.pts;
  if (D.kind === 'lathe') points = D.pts.map(([x, y]) => [Math.abs(x), y]);
  $('drawModal').hidden = true;
  addStep({ op: 'draw', kind: D.kind, mode: 'add', points, paint: $('drawPaint').value || paintKey, ...params, pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] });
});

// ── Picture to 3D ──────────────────────────────────────────────────────
// One window for making a model from pictures (or bringing in a 3D file), with a live 3D preview. Its settings stay
// for the next picture; a step made here can be opened in it again (Change in Picture to 3D…).
const P = { mode: 'picture', step: null, slot: 'front', front: null, side: null, file: null, fileName: '', params: { ...PICTURE_DEFAULTS, size: 1.8 }, two: 'oval', cache: new Map(), gen: 0, mesh: null, timer: null, pickFor: 'front' };
const pv = { renderer: null, scene: null, cam: null, orbit: null, obj: null, running: false };
const PARAM_KEYS = { round: ['puff', 'straight'], flat: ['depth', 'straight'], facet: ['slope', 'thick', 'straight'], spin: ['axis', 'sides', 'detail'], hull: ['sideFlip', 'straight'], oval: ['sides', 'detail', 'sideFlip'], ai: ['aiModel', 'glb', 'match'] };
let aiInfo = { models: [] };
// Image-to-3D spends the owner's Meshy or Scenario credits, so it is only offered where their key is (never on the
// website, whose web.js has no image-to-3D).
const aiReady = () => aiInfo.models.some(m => m.ready);
const showMeshyStart = () => { if ($('startMeshy')) $('startMeshy').hidden = !aiReady(); };
showMeshyStart();
fetch('/api/ai3d').then(r => r.json()).then(i => { aiInfo = i; showMeshyStart(); if (!$('picModal')?.hidden) drawPictureWindow(); }).catch(() => {});
const aiChoice = () => aiInfo.models.find(m => m.key === P.params.aiModel);
const RINGS = [[.04, 'Few'], [.015, 'Some'], [.006, 'Many'], [.002, 'Every row']];
const CORNERS = [4, 5, 6, 8, 10, 12, 16];
function previewSetup() {
  if (pv.renderer) return;
  const c = $('picPreview');
  pv.renderer = new THREE.WebGLRenderer({ canvas: c, antialias: true });
  pv.renderer.setPixelRatio(devicePixelRatio);
  pv.scene = new THREE.Scene();
  pv.scene.background = new THREE.Color(0x2a2b33);
  addLights(pv.scene);
  pv.cam = new THREE.PerspectiveCamera(32, 1, .01, 100);
  pv.cam.position.set(0, 0, 4.4);
  pv.orbit = new OrbitControls(pv.cam, c);
  pv.orbit.enableDamping = true;
  pv.orbit.autoRotate = true;
  pv.orbit.autoRotateSpeed = 2;
  c.addEventListener('pointerdown', () => { pv.orbit.autoRotate = false; });
}
function previewLoop() {
  if (!pv.running) return;
  const c = $('picPreview'), w = c.clientWidth;
  if (w && (c.width !== Math.round(w * devicePixelRatio))) { pv.renderer.setSize(w, w, false); pv.cam.aspect = 1; pv.cam.updateProjectionMatrix(); }
  pv.orbit.update();
  pv.renderer.render(pv.scene, pv.cam);
  requestAnimationFrame(previewLoop);
}
function previewShow(m) {
  if (pv.obj) { pv.scene.remove(pv.obj); pv.obj.geometry.dispose(); pv.obj = null; }
  if (!m) return;
  pv.obj = meshObject(m, P.params.tier || 'bronze', 0);
  const box = new THREE.Box3().setFromObject(pv.obj), c = box.getCenter(new THREE.Vector3());
  pv.obj.position.sub(c);
  pv.scene.add(pv.obj);
}
const sourceOf = src => !src ? {} : src.startsWith('images/') ? { image: src } : { icon: src };
// The step a picture makes: only the settings its shape uses, so the saved model stays readable.
function pictureStep() {
  const p = P.params, two = TWO_VIEW.has(p.method);
  const step = { op: 'trace', method: p.method, ...sourceOf(P.front), ...(two && P.side ? { side: P.side } : {}) };
  for (const k of PARAM_KEYS[p.method]) step[k] = p[k];
  for (const k of ['budget', 'colours', 'palette', 'tier', 'tolerance', 'holes', 'crop', 'skipDark', 'light']) step[k] = p[k];
  return step;
}
function drawThumb(id, img) {
  const box = $(id), c = box.querySelector('canvas'), ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  box.classList.toggle('has', !!img);
  if (!img) return;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(pictureCanvas(img), 0, 0, c.width, c.height);
}
function drawPictureWindow() {
  const p = P.params, file = P.mode === 'file', two = TWO_VIEW.has(p.method);
  $('picTitle').textContent = file ? 'Bring in a 3D file' : P.step !== null ? `Picture to 3D: step ${P.step + 1}` : 'Picture to 3D';
  $('picHint').textContent = file ? '' : 'Paste a picture (Ctrl+V), drop one in, or pick one. The background comes off by itself.';
  $('picSources').hidden = $('picShape').hidden = file;
  $('lightRow').hidden = file || p.method === 'ai';
  $('fileSource').hidden = $('fileParams').hidden = !file;
  $('fileName').textContent = P.fileName;
  $('sideBox').hidden = !two;
  $('picMake').textContent = P.step !== null ? 'Update the step' : 'Make model';
  $('picRef').hidden = file;
  document.querySelectorAll('#picMethods [data-method]').forEach(b => b.classList.toggle('on', b.dataset.method === (two ? 'two' : p.method)));
  const aiBtn = document.querySelector('#picMethods [data-method="ai"]');
  if (aiBtn) aiBtn.hidden = !aiReady() && p.method !== 'ai';
  $('picAbout').textContent = METHODS[p.method];
  const sel = (k, label, opts) => `<label>${label} <select data-p="${k}">${opts.map(([v, l]) => `<option value="${v}" ${String(v) === String(p[k]) ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  const slider = (k, label, min, max, step) => `<div class="slider"><span>${label}</span><input type="range" data-p="${k}" min="${min}" max="${max}" step="${step}" value="${p[k]}"><span>${p[k]}</span></div>`;
  $('picParams').innerHTML = [
    two ? sel('two', 'Edges', [['oval', 'Round'], ['hull', 'Sharp']]).replace(`value="${P.two}"`, `value="${P.two}" selected`) : '',
    p.method === 'round' ? slider('puff', 'Puff', .1, 1.4, .05) : '',
    p.method === 'flat' ? slider('depth', 'Thickness', .02, .8, .02) : '',
    p.method === 'facet' ? slider('slope', 'Slope', .1, 1.2, .05) + slider('thick', 'Thickest', .05, 1, .05) : '',
    ['round', 'flat', 'facet', 'hull'].includes(p.method) ? slider('straight', 'Straight edges', .3, 4, .1) : '',
    p.method === 'ai' ? `<div id="aiBox">${aiChoice()?.ready === false ? `<p class="bad">${esc(aiChoice().noKey)}</p>` : ''}
      ${sel('aiModel', 'Made by', aiInfo.models.map(m => [m.key, `${m.name} (about ${m.cost} credits)`]))}
      <label class="check"><input type="checkbox" data-p="match"> Colours from the picture</label>
      <div class="row"><button id="aiGo" class="primary" ${aiChoice()?.ready && P.front ? '' : 'disabled'}>${p.glb ? 'Made: make it again' : 'Make the 3D shape'}</button></div>
      <p class="muted" id="aiNote">${p.glb ? 'Triangles and colours below change it for free.' : `${esc(aiChoice()?.name.split(' (')[0] || 'It')} builds it once; it is kept, so asking again is free.`}</p></div>` : '',
    p.method === 'spin' ? sel('axis', 'Turns round', [['up', 'Upright (a pot, a pillar)'], ['across', 'Lying down (a fish, a log)']]) : '',
    p.method === 'spin' || p.method === 'oval' ? sel('sides', 'Corners round', CORNERS.map(n => [n, n])) + sel('detail', 'Rings', RINGS.map(([v, l]) => [v, l])) : '',
  ].join('');
  for (const el of document.querySelectorAll('#picModal [data-p]')) {
    const k = el.dataset.p;
    if (k === 'two' || !(k in p)) continue;
    if (el.type === 'checkbox') el.checked = !!p[k];
    else if (k === 'palette') el.value = p[k] ? '1' : '0';
    else el.value = p[k];
    if (el.type === 'range') el.nextElementSibling.textContent = p[k];
  }
  document.querySelectorAll('#picModal .drop').forEach(d => d.classList.toggle('on', d.dataset.slot === P.slot));
}
function schedulePicture() { clearTimeout(P.timer); P.timer = setTimeout(updatePicture, 220); }
async function updatePicture() {
  const gen = ++P.gen, p = P.params;
  $('picNote').textContent = '';
  if (P.mode === 'picture' && !P.front) { drawThumb('picFront', null); drawThumb('picSide', null); previewShow(null); P.mesh = null; $('picInfo').textContent = 'Add a picture to start.'; return; }
  $('picInfo').textContent = 'Making…';
  try {
    let m;
    if (P.mode === 'file') m = meshFromObject(P.file, { size: p.size, budget: p.budget, colours: p.colours, palette: p.palette, tier: p.tier || null });
    else {
      const q = { ...pictureStep(), method: p.method };
      const { front, side } = await preparePictures({ ...PICTURE_DEFAULTS, ...q }, P.cache);
      if (gen !== P.gen) return;
      drawThumb('picFront', front);
      drawThumb('picSide', TWO_VIEW.has(p.method) ? side : null);
      m = await meshFromPictures(q, { shading: shadingFor(), cache: P.cache });
    }
    if (gen !== P.gen) return;
    P.mesh = m;
    previewShow(m);
    const st = checkStyle(m, { ...model, colours: p.palette ? model.colours : 'free' });
    $('picInfo').innerHTML = `${m.triCount()} triangles · ${st.colours} colours · ${m.isClosed() ? 'closed' : '<span class="bad">has holes</span>'}`;
  } catch (e) {
    if (gen !== P.gen) return;
    P.mesh = null; previewShow(null);
    $('picInfo').innerHTML = `<span class="bad">${esc(e.message)}</span>`;
  }
}
function openPicture({ step = null, file = false } = {}) {
  previewSetup();
  P.step = step;
  P.mode = file ? 'file' : 'picture';
  P.mesh = null;
  if (step !== null) {
    const s = model.steps[step];
    P.params = { ...PICTURE_DEFAULTS, size: P.params.size, ...Object.fromEntries(Object.entries(s).filter(([k]) => k in PICTURE_DEFAULTS)), method: s.method || 'round' };
    // Steps traced from a game icon before Picture to 3D took the light out the same way.
    if (s.palette === undefined) P.params.palette = true;
    if (TWO_VIEW.has(P.params.method)) P.two = P.params.method;
    P.front = s.image || s.icon || null;
    P.side = s.side || null;
  } else if (!file) { P.front = P.side = null; }
  P.slot = 'front';
  $('picIcon').value = P.front && !P.front.startsWith('images/') ? P.front : '';
  $('picSideIcon').value = P.side && !P.side.startsWith('images/') ? P.side : '';
  $('picModal').hidden = false;
  drawPictureWindow();
  if (!pv.running) { pv.running = true; requestAnimationFrame(previewLoop); }
  pv.orbit.autoRotate = true;
  updatePicture();
}
function closePicture() { $('picModal').hidden = true; pv.running = false; P.gen++; }
// A picture for one slot: a game icon id, a kept picture's path, or a file or pasted picture (kept first).
async function setPicture(slot, src) {
  try {
    if (src instanceof Blob) {
      $('picInfo').textContent = 'Opening the picture…';
      const img = await loadPicture(src);
      src = await keepPicture(img);
      P.cache.set(src, img);
    }
    P[slot] = src || null;
    if (slot === 'front') P.params.glb = '';
    if (slot === 'side' && src && !TWO_VIEW.has(P.params.method)) P.params.method = P.two;
    if (slot === 'side') $('picSideIcon').value = src && !src.startsWith('images/') ? src : '';
    else $('picIcon').value = src && !src.startsWith('images/') ? src : '';
    drawPictureWindow();
    updatePicture();
  } catch (e) { $('picInfo').innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
// Image-to-3D for the picture in the window, through the modeller's server (ai3d.cjs: Meshy or Scenario).
async function aiGo() {
  const btn = $('aiGo');
  if (btn) btn.disabled = true;
  try {
    P.params.glb = await makeAi3d({ ...pictureStep(), method: 'ai' }, { cache: P.cache, onStep: t => { if ($('aiNote')) $('aiNote').textContent = t; $('picInfo').textContent = t; } });
    drawPictureWindow();
    updatePicture();
  } catch (e) {
    if ($('aiNote')) $('aiNote').innerHTML = `<span class="bad">${esc(e.message)}</span>`;
    if (btn) btn.disabled = false;
  }
}
async function makeFromPicture() {
  if (!P.mesh) { $('picNote').textContent = P.mode === 'file' ? 'Nothing came from that file.' : 'Add a picture first.'; return; }
  const m = P.mesh, p = P.params;
  const step = P.mode === 'file' ? { op: 'import', name: P.fileName.replace(/\.[^.]+$/, ''), mesh: { verts: m.verts, faces: m.faces } } : { ...pictureStep(), mesh: { verts: m.verts, faces: m.faces } };
  const first = !model.steps.length;
  remember();
  if (!p.palette) model.colours = 'free';
  if (P.step !== null && model.steps[P.step]) { model.steps[P.step] = { ...step, ...(model.steps[P.step].off ? { off: true } : {}) }; selectedStep = P.step; }
  else {
    model.steps.push(step);
    selectedStep = model.steps.length - 1;
    if (first && P.mode === 'picture') {
      // Seen from the front as the picture was, its painted shading already in the colours; a game icon keeps the
      // icon's exact framing, so the new icon lines up with the old one.
      const icon = step.icon && !step.image;
      model.camera = { rot: [0, 0, 0], zoom: 1, offset: [0, 0], fit: !icon || step.method === 'ai', half: 1, tones: 0, outline: false };
      if (icon) {
        model.name = model.name === 'New model' ? step.icon.replace(/_/g, ' ') : model.name;
        if (p.tier && step.icon.startsWith(p.tier + '_')) { model.itemPattern = `{tier}_${step.icon.slice(p.tier.length + 1)}`; model.tierList = [p.tier]; }
        else { model.tiers = { [p.tier || 'bronze']: step.icon }; model.tierList = [p.tier || 'bronze']; }
        tier = p.tier || 'bronze';
      }
    }
  }
  closePicture();
  drawModelPanel();
  rebuild();
  if (first) frame();
}
$('pictureOpen').addEventListener('click', () => openPicture());
$('importOpen').addEventListener('click', () => pickFile('file'));
$('picCancel').addEventListener('click', closePicture);
$('picMake').addEventListener('click', makeFromPicture);
$('picRef').addEventListener('click', () => {
  if (!P.front) { $('picNote').textContent = 'Add a picture first.'; return; }
  addRef(P.front, 'front');
  if (TWO_VIEW.has(P.params.method) && P.side) addRef(P.side, 'side');
  closePicture();
});
$('fileAgain').addEventListener('click', () => pickFile('file'));
$('picParams').addEventListener('click', e => { if (e.target.id === 'aiGo') aiGo(); });
$('picMethods').addEventListener('click', e => {
  const m = e.target.dataset.method;
  if (!m) return;
  P.params.method = m === 'two' ? P.two : m;
  if (m === 'two') P.slot = P.side ? 'front' : 'side';
  drawPictureWindow();
  schedulePicture();
});
function pictureParam(e) {
  const el = e.target, k = el.dataset.p;
  if (!k) return;
  if (k === 'two') { P.two = P.params.method = el.value; drawPictureWindow(); return schedulePicture(); }
  const v = el.type === 'checkbox' ? el.checked : k === 'palette' ? el.value === '1' : ['tier', 'axis', 'aiModel'].includes(k) ? el.value : Number(el.value);
  P.params[k] = v;
  if (k === 'aiModel') { P.params.glb = ''; drawPictureWindow(); }
  if (el.type === 'range') el.nextElementSibling.textContent = v;
  schedulePicture();
}
$('picModal').addEventListener('input', pictureParam);
$('picModal').addEventListener('change', e => { if (e.target.dataset.p && e.target.type !== 'range') pictureParam(e); });
for (const [input, slot] of [['picIcon', 'front'], ['picSideIcon', 'side']]) $(input).addEventListener('change', e => { if (icons.includes(e.target.value)) setPicture(slot, e.target.value); });
document.querySelectorAll('#picModal .drop').forEach(d => d.addEventListener('click', () => { P.slot = d.dataset.slot; drawPictureWindow(); pickFile(d.dataset.slot); }));
document.querySelectorAll('#picModal [data-pick]').forEach(b => b.addEventListener('click', () => { P.slot = b.dataset.pick; pickFile(b.dataset.pick); }));
document.querySelectorAll('#picModal [data-paste]').forEach(b => b.addEventListener('click', async () => {
  P.slot = b.dataset.paste;
  drawPictureWindow();
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(t => t.startsWith('image/'));
      if (type) return setPicture(P.slot, await item.getType(type));
    }
    $('picInfo').textContent = 'There is no picture on the clipboard: copy one first.';
  } catch { $('picInfo').textContent = 'The browser would not share the clipboard here: press Ctrl+V instead.'; }
}));

// Files: pictures go to Picture to 3D (or a reference), 3D files are brought in.
function pickFile(what) { P.pickFor = what; $('fileInput').accept = what === 'file' ? '.glb,.gltf,.obj,.stl' : what === 'any' ? 'image/*,.glb,.gltf,.obj,.stl' : 'image/*'; $('fileInput').value = ''; $('fileInput').click(); }
$('fileInput').addEventListener('change', e => { const f = e.target.files[0]; if (f) takeFile(f, P.pickFor); });
async function takeFile(file, slot = null) {
  if (MODEL_FILE.test(file.name)) {
    try {
      status(`Opening ${file.name}…`);
      P.file = await readModelFile(file);
      P.fileName = file.name;
      openPicture({ file: true });
    } catch (e) { status(`Could not open ${file.name}: ${e.message}`); }
    return;
  }
  if (!file.type.startsWith('image/')) return status(`${file.name} is not a picture or a 3D file`);
  if (slot === 'ref') {
    try { const img = await loadPicture(file); const path = await keepPicture(img); addRef(path, 'front'); } catch (e) { status(e.message); }
    return;
  }
  if ($('picModal').hidden || P.mode === 'file') openPicture();
  setPicture(slot === 'side' ? 'side' : slot === 'front' ? 'front' : P.slot, file);
}
window.addEventListener('paste', e => {
  const item = [...(e.clipboardData?.items || [])].find(i => i.kind === 'file' && i.type.startsWith('image/'));
  if (!item) return;
  e.preventDefault();
  takeFile(item.getAsFile(), $('picModal').hidden ? 'front' : P.slot);
});
let dragDepth = 0;
const dragsFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', e => { if (!dragsFiles(e)) return; dragDepth++; $('dropCover').hidden = !$('picModal').hidden ? true : false; });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dropCover').hidden = true; } });
window.addEventListener('dragover', e => { if (!dragsFiles(e)) return; e.preventDefault(); document.querySelectorAll('#picModal .drop').forEach(d => d.classList.toggle('over', d.contains(e.target))); });
window.addEventListener('drop', e => {
  if (!dragsFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('dropCover').hidden = true;
  document.querySelectorAll('#picModal .drop').forEach(d => d.classList.remove('over'));
  const file = e.dataTransfer.files[0];
  if (!file) return;
  const slot = e.target.closest?.('.drop')?.dataset.slot || (e.target.closest?.('#refList, #refAdd') ? 'ref' : null);
  takeFile(file, slot);
});

// ── Reference pictures ─────────────────────────────────────────────────
// Pictures behind the model to build over: front (behind it), side (seen from the left, its right towards the front)
// or top (under it). Only the view shows them; icons and the game never do.
const refGroup = new THREE.Group();
itemSpace.add(refGroup);
const refTextures = new Map();
async function refTexture(src) {
  if (!refTextures.has(src)) refTextures.set(src, pictureUrl(src).then(url => new THREE.TextureLoader().loadAsync(url)).then(t => { t.colorSpace = THREE.SRGBColorSpace; return t; }));
  return refTextures.get(src);
}
let refDraw = 0;
async function drawRefs() {
  const n = ++refDraw, refs = (model.refs || []).filter(r => !r.off);
  const textures = await Promise.all(refs.map(r => refTexture(r.image).catch(() => null)));
  if (n !== refDraw) return;
  for (const c of [...refGroup.children]) { refGroup.remove(c); c.geometry.dispose(); c.material.dispose(); }
  refs.forEach((r, i) => {
    const tex = textures[i];
    if (!tex) return;
    const a = tex.image.width / tex.image.height, size = r.size || 2, w = a >= 1 ? size : size * a, h = a >= 1 ? size / a : size;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: r.opacity ?? .5, depthWrite: false, side: THREE.DoubleSide }));
    const x = r.x || 0, y = r.y || 0, back = 1.2;
    if (r.view === 'side') { plane.rotation.y = -Math.PI / 2; plane.position.set(back, y, x); }
    else if (r.view === 'top') { plane.rotation.x = -Math.PI / 2; plane.position.set(x, -back, -y); }
    else plane.position.set(x, y, -back);
    plane.renderOrder = -2;
    refGroup.add(plane);
  });
}
function drawRefList() {
  const refs = model.refs || [];
  $('refList').innerHTML = refs.map((r, i) => `<div class="ref ${r.off ? 'off' : ''}" data-r="${i}">
    <div class="top"><img data-src="${esc(r.image)}" alt=""><select data-rk="view">${[['front', 'Front'], ['side', 'Side'], ['top', 'Top']].map(([v, l]) => `<option value="${v}" ${(r.view || 'front') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button data-ra="off" title="Hide or show it">${r.off ? 'Show' : 'Hide'}</button><button data-ra="del" title="Take it away">×</button></div>
    <div class="slider"><span>See-through</span><input type="range" data-rk="opacity" min=".05" max="1" step=".05" value="${r.opacity ?? .5}"><span>${r.opacity ?? .5}</span></div>
    <div class="grid2"><label>Size <input data-rk="size" value="${r.size ?? 2}"></label><label>Across, up <span class="vec two"><input data-rk="x" value="${r.x || 0}"><input data-rk="y" value="${r.y || 0}"></span></label></div>
  </div>`).join('') || '<p class="muted">None yet.</p>';
  $('refList').querySelectorAll('img[data-src]').forEach(async img => { img.src = await pictureUrl(img.dataset.src); });
}
function addRef(src, view = 'front') {
  remember();
  model.refs = [...(model.refs || []), { image: src, view, size: 2, x: 0, y: 0, opacity: .5 }];
  drawRefList();
  drawRefs();
  if (tab !== 'add') { tab = 'add'; showTab(); }
}
$('refAdd').addEventListener('click', () => pickFile('ref'));
$('refList').addEventListener('click', e => {
  const i = Number(e.target.closest('[data-r]')?.dataset.r), act = e.target.dataset.ra;
  if (!act || !model.refs?.[i]) return;
  remember();
  if (act === 'del') model.refs.splice(i, 1);
  else model.refs[i].off = !model.refs[i].off;
  if (!model.refs.length) delete model.refs;
  drawRefList();
  drawRefs();
});
$('refList').addEventListener('input', e => {
  const i = Number(e.target.closest('[data-r]')?.dataset.r), k = e.target.dataset.rk, r = model.refs?.[i];
  if (!k || !r || e.target.type !== 'range') return;
  r[k] = Number(e.target.value);
  e.target.nextElementSibling.textContent = r[k];
  refGroup.children.forEach(c => { c.material.opacity = 1; });
  drawRefs();
});
$('refList').addEventListener('change', e => {
  const i = Number(e.target.closest('[data-r]')?.dataset.r), k = e.target.dataset.rk, r = model.refs?.[i];
  if (!k || !r) return;
  remember();
  r[k] = k === 'view' ? e.target.value : num(e.target.value, r[k]);
  drawRefs();
});

// ── The view: front, side and top, flat or in perspective, edges, the body ─
function setView(dir) {
  const t = orbit.target.clone(), d = camera.position.distanceTo(t) || 3;
  // The side view looks from the left, so a side picture's right (the front of what it shows) is towards +z.
  const off = { front: [0, 0, 1], side: [-1, 0, 0], top: [0, 1, 1e-4] }[dir];
  camera.position.copy(t).add(new THREE.Vector3(...off).normalize().multiplyScalar(d));
  camera.up.set(0, 1, 0);
  camera.lookAt(t);
  orbit.update();
}
function setOrtho(on) {
  if (on === !!camera.isOrthographicCamera) return;
  const t = orbit.target.clone(), tan = Math.tan(THREE.MathUtils.degToRad(perspCam.fov / 2));
  if (on) {
    orthoCam.position.copy(perspCam.position);
    orthoCam.quaternion.copy(perspCam.quaternion);
    orthoCam.zoom = 1;
    fitOrtho(perspCam.position.distanceTo(t) * tan);
    camera = orthoCam;
  } else {
    const half = (orthoCam.top - orthoCam.bottom) / 2 / orthoCam.zoom, dir = orthoCam.position.clone().sub(t).normalize();
    perspCam.position.copy(t).add(dir.multiplyScalar(half / tan));
    camera = perspCam;
  }
  orbit.object = camera;
  gizmo.camera = camera;
  orbit.update();
  $('orthoBtn').classList.toggle('on', on);
}
let wire = false;
document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
$('orthoBtn').addEventListener('click', () => setOrtho(!camera.isOrthographicCamera));
$('wireBtn').addEventListener('click', () => { wire = !wire; $('wireBtn').classList.toggle('on', wire); drawOverlay(); });
// Held items are modelled on their own, big in the view; On body (or the Wear tab) shows them where they are worn.
const WORN_ON_BODY = new Set(['body', 'legs', 'cape', 'outfit']);
function setBody(on) {
  if (model.body) return;
  if (on && !model.fit) model.fit = { body: 'male', socket: SOCKET_FOR[model.type] || 'body', pos: [0, 0, 0], rot: [0, 0, 0], scale: model.type === 'weapon' || model.type === 'tool' ? .5 : 1 };
  wearBody = on ? model.fit.body || 'male' : '';
  rebuild();
  if (tab === 'wear') drawWear();
  frame();
}
$('bodyBtn').addEventListener('click', () => setBody(!wearBody));
$('start').addEventListener('click', e => {
  const what = e.target.closest('[data-start]')?.dataset.start;
  if (what === 'meshy') { openPicture(); P.params.method = 'ai'; drawPictureWindow(); }
  else if (what === 'character') location.href = '/dress.html';
  else if (what === 'picture') openPicture();
  else if (what === 'draw') openDraw();
  else if (what === 'file') pickFile('file');
  else if (what === 'open') { $('modelList').focus(); $('modelList').showPicker?.(); }
  else if (what === 'shapes' || what === 'family') {
    tab = 'add'; showTab();
    const el = what === 'shapes' ? $('shapes') : $('familyPick');
    el.scrollIntoView({ block: 'center' });
    el.classList.add('tut-target');
    setTimeout(() => el.classList.remove('tut-target'), 1600);
  }
});

// ── Paint ──────────────────────────────────────────────────────────────
function drawPalette() {
  const rows = { Materials: [], Ramp: [], Greys: [] };
  for (const [k, p] of Object.entries(PALETTE)) (p.grey ? rows.Greys : p.ramp ? rows.Ramp : rows.Materials).push(k);
  $('palette').innerHTML = Object.entries(rows).map(([name, keys]) => `<p class="muted">${name}</p><div class="swrow">${keys.map(k => `<button class="sw ${k === paintKey ? 'on' : ''}" data-paint="${k}" title="${esc(PALETTE[k].label)}" style="background:${paintHex(k, tier)}"></button>`).join('')}</div>`).join('');
  $('currentPaint').textContent = PALETTE[paintKey]?.label || paintKey;
}
$('palette').addEventListener('click', e => { if (e.target.dataset.paint) { paintKey = e.target.dataset.paint; drawPalette(); } });
$('anyColour').addEventListener('input', e => { paintKey = e.target.value; drawPalette(); });
$('paintSel').addEventListener('click', paintSelected);
$('smoothSel').addEventListener('click', () => sel.faces.size ? addStep({ op: 'shade', faces: [...sel.faces], smooth: true }, { keep: true }) : status('Select faces first'));
$('flatSel').addEventListener('click', () => sel.faces.size ? addStep({ op: 'shade', faces: [...sel.faces], smooth: false }, { keep: true }) : status('Select faces first'));
$('flipSel').addEventListener('click', () => sel.faces.size ? addStep({ op: 'flip', faces: [...sel.faces] }, { keep: true }) : status('Select faces first'));
$('snapAll').addEventListener('click', () => addStep({ op: 'snap', tier: model.tierList?.[0] || '' }));

// ── Morph ──────────────────────────────────────────────────────────────
function drawMorph() {
  const el = $('morphPanel');
  if (model.family) {
    const parts = model.family.parts || {}, variants = Object.keys(model.family.variants || {});
    el.innerHTML = `<h2>This is the ${esc(model.name)} family</h2>
      <h2>Parts</h2><div class="row">${Object.keys(parts).map(p => `<button data-part="${esc(p)}">${esc(p)}</button>`).join('') || '<span class="muted">None</span>'}</div>
      <div class="row"><input id="partName" placeholder="part name" style="flex:1"><button id="partSave">Name the selected vertices</button></div>
      <h2>Variants</h2><p class="muted">${variants.map(esc).join(', ') || 'None yet'}</p>
      <div class="row"><input id="variantName" placeholder="variant name" style="flex:1"><button id="variantSave">Save this shape as a variant</button></div>`;
    $('partSave').onclick = () => {
      const n = slug($('partName').value), v = selectedVerts();
      if (!n || !v.length) return status('Name it and select vertices first');
      remember(); model.family.parts[n] = v.sort((a, b) => a - b); drawMorph();
    };
    $('variantSave').onclick = () => {
      const n = slug($('variantName').value), base = model.family.baseSteps ?? model.steps.length;
      if (!n) return status('Name the variant first');
      const baseMesh = evaluate(model, { families, upTo: base }).mesh;
      if (baseMesh.verts.length !== mesh.verts.length) return status('Only moves can make a variant: the steps after the base changed the mesh itself');
      remember();
      model.family.variants[n] = mesh.verts.flatMap(p => p.map(x => Math.round(x * 1e4) / 1e4));
      model.family.basePrint = meshPrint(baseMesh);
      model.steps = model.steps.slice(0, base);
      rebuild();
    };
    el.querySelectorAll('[data-part]').forEach(b => b.onclick = () => selectPart(model.family.parts[b.dataset.part]));
    return;
  }
  const bi = model.steps.findIndex(s => s.op === 'base'), fam = bi >= 0 && families[model.steps[bi].family];
  if (!fam?.family) { el.innerHTML = '<p class="muted">Start from a family base (Add tab).</p>'; return; }
  const ms = model.steps[bi + 1]?.op === 'morph' ? model.steps[bi + 1] : null, w = ms?.weights || {};
  el.innerHTML = `<h2>${esc(fam.name)}</h2>
    ${Object.keys(fam.family.variants).map(v => `<div class="slider"><span>${esc(v)}</span><input type="range" min="0" max="1" step="0.05" data-variant="${esc(v)}" value="${w[v] || 0}"><span>${Math.round((w[v] || 0) * 100)}%</span></div>`).join('')}
    <h2>Parts</h2><div class="row">${Object.keys(fam.family.parts).map(p => `<button data-part="${esc(p)}">${esc(p)}</button>`).join('')}</div>
`;
  el.querySelectorAll('[data-variant]').forEach(inp => {
    inp.addEventListener('input', () => {
      const weights = { ...(model.steps[bi + 1]?.op === 'morph' ? model.steps[bi + 1].weights : {}), [inp.dataset.variant]: Number(inp.value) };
      inp.nextElementSibling.textContent = `${Math.round(inp.value * 100)}%`;
      if (model.steps[bi + 1]?.op === 'morph') model.steps[bi + 1].weights = weights;
      else model.steps.splice(bi + 1, 0, { op: 'morph', family: model.steps[bi].family, weights });
      ({ mesh, errors } = evaluate(model, { families, bodies, wearOn: wearBody || null }));
      showMesh(mesh);
    });
    inp.addEventListener('change', () => { history.push(snap()); dirty = true; rebuild(); });
  });
  el.querySelectorAll('[data-part]').forEach(b => b.onclick = () => selectPart(fam.family.parts[b.dataset.part]));
}
function selectPart(verts) {
  setMode('edit');
  setSelMode('vert');
  for (const v of verts || []) if (mesh.verts[v]) sel.verts.add(v);
  drawOverlay();
  status(`${sel.verts.size} vertices selected: G, R or S to move them`);
}

// ── Wear: try the item on a body and fit it ─────────────────────────────
const SOCKET_FOR = { helm: 'head', body: 'body', legs: 'body', cape: 'body', jewelry: 'neck', shield: 'hand_l', weapon: 'hand_r', tool: 'hand_r' };
// The body as it shows on the Wear tab: the in-game doll, or with the clothes off the skin it is fitted to.
const shownBody = (body, pose) => { if ($('wearClothes').checked) return posedBody(body, evaluate(body).mesh, pose); const b = bareOf(body); return undressed(b, posedBody(b, evaluate(b).mesh, pose)); };
function placeOnBody() {
  if (bodyObj) { holder.remove(bodyObj); bodyObj.geometry.dispose(); bodyObj = null; }
  const body = bodies[wearBody];
  itemSpace.matrix.copy(body ? wornMatrix(model, body, getPose(), wearBody) : new THREE.Matrix4());
  itemSpace.matrixWorldNeedsUpdate = true;
  drawJoints();
  if (!body) return;
  bodyObj = meshObject(shownBody(body, getPose()), 'bronze', .05);
  bodyObj.material = bodyObj.material.map(m => Object.assign(m.clone(), { transparent: true, opacity: .55, depthWrite: false }));
  bodyObj.renderOrder = -1;
  holder.add(bodyObj);
}
function drawWear() {
  const fit = model.fit || {}, body = bodies[wearBody] || bodies[fit.body] || Object.values(bodies)[0];
  $('wearBody').innerHTML = `<option value="">No body</option>` + Object.entries(bodies).map(([id, b]) => `<option value="${id}" ${id === wearBody ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
  const socks = body?.body?.sockets || {};
  $('wearSocket').innerHTML = Object.keys(socks).map(k => `<option value="${k}" ${k === (fit.socket || 'body') ? 'selected' : ''}>${k.replace('_', ' ')}</option>`).join('');
  const place = placementOf(model, wearBody);
  $('wearPos').innerHTML = (place.pos || [0, 0, 0]).map((n, k) => `<input data-k="${k}" value="${n}">`).join('');
  $('wearRot').innerHTML = (place.rot || [0, 0, 0]).map((n, k) => `<input data-k="${k}" value="${n}">`).join('');
  $('wearScale').value = place.scale ?? 1;
  $('wearOwn').checked = !!(wearBody && fit.byBody?.[wearBody]);
  $('wearOwn').disabled = !wearBody;
  $('wearOwnLabel').textContent = `Own placement for the ${bodies[wearBody]?.name?.toLowerCase() || 'body'}`;
  drawPoseSliders();
  const parts = Object.keys(bareOf(body)?.body?.parts || {}).filter(p => !/^(eye|brow|nose|mouth)/.test(p));
  if ($('partChecks').dataset.body !== (body?.name || '')) {
    $('partChecks').innerHTML = parts.map(p => `<label><input type="checkbox" value="${p}">${p.replace(/_/g, ' ')}</label>`).join('');
    $('partChecks').dataset.body = body?.name || '';
  }
  drawWearPreview();
}
// ── Placing the item and posing the body with the gizmo ─────────────────
const placeProxy = new THREE.Object3D(), jointProxy = new THREE.Object3D(), joints = new THREE.Group();
holder.add(placeProxy, jointProxy, joints);
let placeStart = null;
function startPlace(kind = 'translate') {
  if (!bodies[wearBody]) return status('Pick a body to place it on first (Wear tab)');
  gizmoFor = 'place';
  itemSpace.matrix.decompose(placeProxy.position, placeProxy.quaternion, placeProxy.scale);
  gizmo.setMode(kind);
  gizmo.attach(placeProxy);
  $('placeBtn').classList.add('on');
  $('placeNote').textContent = 'Drag the gizmo; G, R, S change what it does. Esc stops.';
}
function stopPlace() { if (gizmoFor !== 'mesh') { gizmoFor = 'mesh'; gizmo.detach(); } $('placeBtn').classList.remove('on'); $('placeNote').textContent = ''; jointPicked = null; drawJoints(); }
gizmo.addEventListener('dragging-changed', e => {
  if (gizmoFor === 'mesh') return;
  if (e.value) { placeStart = snap(); return; }
  if (placeStart) { history.push(placeStart); future.length = 0; dirty = true; saved = false; placeStart = null; }
  drawWear();
});
gizmo.addEventListener('objectChange', () => {
  const body = bodies[wearBody];
  if (!body) return;
  if (gizmoFor === 'place') {
    const s = (placeProxy.scale.x + placeProxy.scale.y + placeProxy.scale.z) / 3;
    placeProxy.scale.set(s, s, s);
    placeProxy.updateMatrix();
    const fitM = socketMatrix(model, body, getPose()).invert().multiply(placeProxy.matrix), p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    fitM.decompose(p, q, sc);
    const e = new THREE.Euler().setFromQuaternion(q);
    setPlacement({ pos: p.toArray().map(r5), rot: [e.x, e.y, e.z].map(a => Math.round(a * 180 / Math.PI * 100) / 100), scale: r5(sc.x) });
    itemSpace.matrix.copy(placeProxy.matrix);
    itemSpace.matrixWorldNeedsUpdate = true;
  } else if (gizmoFor === 'joint' && jointPicked) {
    const bone = body.body.bones[jointPicked], parentRot = new THREE.Quaternion();
    if (bone.parent) boneMatrices(body, getPose())[bone.parent].decompose(new THREE.Vector3(), parentRot, new THREE.Vector3());
    const local = parentRot.invert().multiply(jointProxy.quaternion), e = new THREE.Euler().setFromQuaternion(local);
    const friendly = poseFromEuler(jointPicked, [e.x, e.y, e.z].map(a => Math.round(a * 180 / Math.PI)));
    const pose = { ...getPose(), [jointPicked]: friendly };
    if ($('poseMirror').checked) pose[mirrorBone(jointPicked)] = [...friendly];
    setPose(pose);
    placeOnBody();
    showMesh(mesh);
    drawPoseSliders();
  }
});
const mirrorBone = id => id.endsWith('_l') ? id.replace(/_l$/, '_r') : id.replace(/_r$/, '_l');
// The joint handles: a sphere at each arm joint, gold when picked.
function drawJoints() {
  for (const c of [...joints.children]) { joints.remove(c); c.geometry.dispose(); }
  const body = bodies[wearBody];
  if (!posingJoints || !body) return;
  const mats = boneMatrices(body, getPose());
  for (const [id, b] of Object.entries(body.body.bones)) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(.022, 10, 8), new THREE.MeshBasicMaterial({ color: id === jointPicked ? 0xffd25a : 0x6fc4ff, depthTest: false }));
    s.position.set(...b.pivot).applyMatrix4(mats[id]);
    s.renderOrder = 20;
    s.userData.joint = id;
    joints.add(s);
  }
}
function pickJoint(id) {
  const body = bodies[wearBody];
  jointPicked = id;
  gizmoFor = 'joint';
  const m = boneMatrices(body, getPose())[id], q = new THREE.Quaternion();
  m.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  jointProxy.position.set(...body.body.bones[id].pivot).applyMatrix4(m);
  jointProxy.quaternion.copy(q);
  gizmo.setMode('rotate');
  gizmo.attach(jointProxy);
  drawJoints();
  status(`${id.replace('_', ' ')}: turn it with the gizmo`);
}
const SLIDERS = { shoulder: [['Swing forward', 0], ['Raise out', 2], ['Twist', 1]], elbow: [['Bend', 0], ['Twist', 1]], wrist: [['Bend', 0], ['Twist', 1], ['Tilt', 2]] };
function drawPoseSliders() {
  const body = bodies[wearBody], el = $('poseSliders');
  if (!body?.body?.bones) { el.innerHTML = '<p class="muted">Pick a body to pose it.</p>'; return; }
  if (el.contains(document.activeElement)) return;
  const pose = getPose();
  el.innerHTML = [['l', 'Left arm'], ['r', 'Right arm']].map(([side, name]) => `<div class="side"><p class="muted">${name}</p>${Object.entries(SLIDERS).map(([joint, axes]) => axes.map(([label, k]) => {
    const id = `${joint}_${side}`, v = pose[id]?.[k] || 0;
    return `<div class="slider"><span>${joint[0].toUpperCase() + joint.slice(1)}: ${label.toLowerCase()}</span><input type="range" min="-180" max="180" step="5" data-bone="${id}" data-k="${k}" value="${v}"><span>${v}°</span></div>`;
  }).join('')).join('')}</div>`).join('');
}
$('poseSliders').addEventListener('input', e => {
  const { bone, k } = e.target.dataset;
  if (!bone) return;
  const pose = { ...getPose() }, v = Number(e.target.value);
  for (const id of $('poseMirror').checked ? [bone, mirrorBone(bone)] : [bone]) { pose[id] = [...(pose[id] || [0, 0, 0])]; pose[id][k] = v; }
  setPose(pose);
  e.target.nextElementSibling.textContent = `${v}°`;
  placeOnBody();
  showMesh(mesh);
});
$('poseSliders').addEventListener('change', () => { history.push(snap()); dirty = true; drawPoseSliders(); drawWearPreview(); });
$('posePreset').innerHTML = '<option value="">Quick poses…</option>' + Object.keys(POSES).map(k => `<option>${k}</option>`).join('');
$('posePreset').addEventListener('change', e => {
  if (!e.target.value) return;
  remember();
  const p = structuredClone(POSES[e.target.value]);
  setPose(p);
  e.target.value = '';
  placeOnBody(); showMesh(mesh); drawPoseSliders(); drawWearPreview();
});
$('poseReset').addEventListener('click', () => { remember(); setPose({}); stopPlace(); placeOnBody(); showMesh(mesh); drawPoseSliders(); drawWearPreview(); });
$('poseJoints').addEventListener('click', () => {
  if (!bodies[wearBody]) return status('Pick a body to pose first');
  posingJoints = !posingJoints;
  $('poseJoints').classList.toggle('on', posingJoints);
  if (!posingJoints) stopPlace();
  drawJoints();
});
$('placeBtn').addEventListener('click', () => gizmoFor === 'place' ? stopPlace() : startPlace('translate'));

function drawWearPreview() {
  const c = $('wearPreview'), ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  Object.values(bodies).slice(0, 2).forEach((body, i) => {
    const item = evaluate(model, { families, bodies, wearOn: Object.keys(bodies).find(k => bodies[k] === body) }).mesh;
    const rest = evaluate(body).mesh, pose = getPose();
    const pic = renderScene([{ mesh: shownBody(body, pose), tones: .05 }, { mesh: posedItem(item, model, body, rest, pose), tier, matrix: wornMatrix(model, body, pose, Object.keys(bodies).find(k => bodies[k] === body)) }], { rot: [5, 25, 0], zoom: 1, offset: [0, 0] }, { size: 256 });
    ctx.drawImage(pic, i * 150 - 10, 0, 170, 240);
  });
}
// A placement goes to the body being shown when it has its own (Own placement for this body), else to both.
function setPlacement(place) {
  model.fit ||= { body: wearBody };
  if (wearBody && model.fit.byBody?.[wearBody]) model.fit.byBody[wearBody] = { ...model.fit.byBody[wearBody], ...place };
  else Object.assign(model.fit, place);
}
function fitChanged() {
  remember();
  model.fit = { ...(model.fit || {}), body: model.fit?.body || wearBody || 'male', socket: $('wearSocket').value || 'body' };
  setPlacement({ pos: [...$('wearPos').querySelectorAll('input')].map(i => num(i.value)), rot: [...$('wearRot').querySelectorAll('input')].map(i => num(i.value)), scale: num($('wearScale').value, 1) });
  drawWear();
  placeOnBody();
}
$('wearOwn').addEventListener('change', e => {
  if (!wearBody || !model.fit) return;
  remember();
  const shared = { pos: [...(model.fit.pos || [0, 0, 0])], rot: [...(model.fit.rot || [0, 0, 0])], scale: model.fit.scale ?? 1 };
  if (e.target.checked) model.fit.byBody = { ...(model.fit.byBody || {}), [wearBody]: shared };
  else { delete model.fit.byBody?.[wearBody]; if (model.fit.byBody && !Object.keys(model.fit.byBody).length) delete model.fit.byBody; }
  drawWear(); placeOnBody(); drawWearPreview();
});
['wearSocket', 'wearPos', 'wearRot', 'wearScale'].forEach(id => $(id).addEventListener('change', fitChanged));
$('wearClothes').addEventListener('change', () => { placeOnBody(); drawWearPreview(); });
$('wearBody').addEventListener('change', e => {
  wearBody = e.target.value;
  if (wearBody) { model.fit = { socket: SOCKET_FOR[model.type] || 'body', ...(model.fit || {}), body: wearBody }; }
  rebuild();
  drawWear();
  frame();
});
$('bpAdd').addEventListener('click', () => {
  const parts = [...$('partChecks').querySelectorAll('input:checked')].map(i => i.value);
  if (!parts.length) return status('Tick the body parts to start from');
  if (!wearBody) { wearBody = model.fit?.body || Object.keys(bodies)[0]; }
  model.fit = { socket: 'body', pos: [0, 0, 0], rot: [0, 0, 0], scale: 1, ...(model.fit || {}), body: model.fit?.body || wearBody };
  if (model.fit.socket !== 'body') model.fit.socket = 'body';
  addStep({ op: 'bodypart', body: '@', parts, offset: num($('bpOffset').value, .025), paint: $('bpPaint').value });
  drawWear();
});
$('wrapGo').addEventListener('click', () => {
  if (!wearBody && !model.fit?.body) return status('Pick a body to wrap to first');
  const verts = mode === 'edit' ? selectedVerts() : [];
  addStep({ op: 'wrap', body: '@', verts, offset: num($('wrapOffset').value, .015), reach: num($('wrapReach').value, .15) }, { keep: true });
});

// ── Icon ───────────────────────────────────────────────────────────────
async function drawIcon() {
  const cam = model.camera || defaultCamera();
  const c = renderIcon(mesh, tier, cam);
  const ctx = $('icon').getContext('2d');
  ctx.clearRect(0, 0, 128, 128);
  ctx.drawImage(c, 0, 0);
  const item = itemFor(model, tier), img = $('current');
  $('iconScore').textContent = '';
  if (!item || !icons.includes(item)) { img.style.visibility = 'hidden'; return; }
  img.style.visibility = 'visible';
  img.src = await artUrl(item);
  const ref = await imagePixels(img.src).catch(() => null);
  if (!ref) return;
  const s = scoreIcons(canvasPixels(c), ref.data);
  $('iconScore').innerHTML = `Shape match (IoU) <b class="${s.iou >= TARGETS.iou ? 'ok' : 'bad'}">${s.iou.toFixed(2)}</b> · looks alike (SSIM) <b class="${s.ssim >= TARGETS.ssim ? 'ok' : 'bad'}">${s.ssim.toFixed(2)}</b> <span class="muted">(targets ${TARGETS.iou} and ${TARGETS.ssim})</span>`;
}
function drawCamera() {
  const cam = model.camera ||= defaultCamera();
  $('camRot').innerHTML = (cam.rot || [0, 0, 0]).map((n, k) => `<input data-k="${k}" value="${n}">`).join('');
  $('camOffset').innerHTML = (cam.offset || [0, 0]).map((n, k) => `<input data-k="${k}" value="${n}">`).join('');
  $('camZoom').value = cam.zoom ?? 1;
  $('camFit').checked = cam.fit !== false;
}
function cameraChanged() {
  remember();
  const cam = model.camera ||= defaultCamera();
  cam.rot = [...$('camRot').querySelectorAll('input')].map(i => num(i.value));
  cam.offset = [...$('camOffset').querySelectorAll('input')].map(i => num(i.value));
  cam.zoom = num($('camZoom').value, 1);
  cam.fit = $('camFit').checked;
  if (!cam.fit) cam.half ??= 1;
  applyIconView();
  drawIcon();
}
['camRot', 'camOffset', 'camZoom', 'camFit'].forEach(id => $(id).addEventListener('change', cameraChanged));
function applyIconView() {
  const on = $('showIconView').checked;
  holder.rotation.set(...(on ? model.camera?.rot || [0, 0, 0] : [0, 0, 0]).map(v => v * Math.PI / 180));
  if (on) { camera.position.set(0, 0, 3.2); orbit.target.set(0, 0, 0); }
}
$('showIconView').addEventListener('change', applyIconView);
$('tier').addEventListener('change', e => { tier = e.target.value; drawPalette(); showMesh(mesh); drawIcon(); });
$('itemPattern').addEventListener('change', e => { remember(); model.itemPattern = e.target.value.trim(); drawIcon(); });
$('tierChecks').addEventListener('change', () => { remember(); model.tierList = [...$('tierChecks').querySelectorAll('input:checked')].map(i => i.value); });
async function renderAll(to) {
  const list = iconList(model);
  if (to === 'assets' && !confirm(`Overwrite ${(await Promise.all(list.map(([, id]) => artUrl(id)))).map(u => u.slice(1)).join(', ')}?`)) return;
  $('strip').innerHTML = '';
  const out = {};
  for (const [t, id] of list) {
    const c = renderIcon(mesh, t, model.camera);
    out[id] = c.toDataURL('image/png');
    const fig = document.createElement('figure'), show = document.createElement('canvas');
    show.width = show.height = 128;
    show.getContext('2d').drawImage(c, 0, 0);
    fig.append(show, Object.assign(document.createElement('figcaption'), { textContent: id }));
    $('strip').append(fig);
  }
  const res = await fetch('/api/icons', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ icons: out, to }) }).then(r => r.json());
  $('renderNote').textContent = res.ok ? `Wrote ${res.written.join(', ')}` : res.error;
}
$('renderOut').addEventListener('click', () => renderAll('out'));
$('renderAssets').addEventListener('click', () => renderAll('assets'));

// ── Check ──────────────────────────────────────────────────────────────
function drawCheck() {
  const c = checkStyle(mesh, model), [lo, hi] = c.budget;
  $('checkPanel').innerHTML = `
    <h2>Triangles</h2><div class="bar ${c.tris > hi ? 'over' : ''}"><i style="width:${Math.min(100, c.tris / hi * 100)}%"></i></div>
    <p class="muted">${c.tris} of ${lo}–${hi} for a ${esc(model.type || 'other')}</p>
    <h2>Style</h2>
    <p class="${c.closed ? 'ok' : 'bad'}">${c.closed ? '✓ Closed: no holes' : '✗ Not closed: has holes or loose edges'}</p>
    <p class="${c.colours <= 12 ? 'ok' : 'bad'}">${c.colours <= 12 ? '✓' : '✗'} ${c.colours} colours (12 or fewer)</p>
    ${c.problems.filter(p => !/closed|colours:/.test(p)).map(p => `<p class="bad">✗ ${esc(p)}</p>`).join('')}
    ${!c.problems.length && mesh.faces.length ? '<p class="ok">Passes the style rules in STYLE.md.</p>' : ''}
    ${errors.map(e => `<p class="bad">Step ${e.step + 1}: ${esc(e.message)}</p>`).join('')}`;
  if ($('reduceTo').dataset.type !== model.type) { $('reduceTo').value = Math.round(hi * .75); $('reduceTo').dataset.type = model.type; }
}
$('reduceGo').addEventListener('click', () => addStep({ op: 'reduce', target: num($('reduceTo').value, 300) }));
$('exportGlb').addEventListener('click', () => {
  const blob = new Blob([mesh.toGLB(tier, model.name || modelId)], { type: 'model/gltf-binary' });
  Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${modelId || 'model'}_${tier}.glb` }).click();
});
$('exportGltf').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(mesh.toGLTF(tier, model.name))], { type: 'model/gltf+json' });
  Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${modelId || 'model'}_${tier}.gltf` }).click();
});

// ── Model panel, loading and saving ────────────────────────────────────
function drawModelPanel() {
  $('modelName').value = model.name || '';
  $('modelId').value = modelId;
  $('modelType').innerHTML = Object.keys(BUDGETS).map(t => `<option ${t === model.type ? 'selected' : ''}>${t}</option>`).join('');
  $('modelColours').value = model.colours || '';
  $('itemPattern').value = model.itemPattern || '';
  $('tierChecks').innerHTML = Object.entries(TIERS).map(([id, t]) => `<label><input type="checkbox" value="${id}" ${(model.tierList || []).includes(id) ? 'checked' : ''}>${t.name}</label>`).join('');
  const opts = log => Object.entries(TIERS).filter(([, t]) => !!t.log === log).map(([id, t]) => `<option value="${id}" ${id === tier ? 'selected' : ''}>Preview: ${t.name}</option>`).join('');
  $('tier').innerHTML = `<optgroup label="Metals">${opts(false)}</optgroup><optgroup label="Logs (bows and staves)">${opts(true)}</optgroup>`;
  drawCamera();
}
// The name suggests an id (shown faintly) without typing into the box, so an id typed afterwards isn't added to it.
$('modelName').addEventListener('change', e => { remember(); model.name = e.target.value; $('modelId').placeholder = slug(e.target.value) || 'pickaxe'; });
$('modelId').addEventListener('change', e => { modelId = slug(e.target.value); e.target.value = modelId; dirty = true; });
$('modelType').addEventListener('change', e => { remember(); model.type = e.target.value; drawCheck(); });
$('modelColours').addEventListener('change', e => { remember(); if (e.target.value) model.colours = e.target.value; else delete model.colours; drawCheck(); });
async function listModels(pick) {
  const [models, fams, bods] = await Promise.all(['/api/models', '/api/families', '/api/bodies'].map(u => fetch(u).then(r => r.json())));
  $('modelList').innerHTML = '<option value="">Open…</option>'
    + `<optgroup label="Models">${models.map(m => `<option value="${m.id}" ${m.id === pick ? 'selected' : ''}>${esc(m.name)} (${m.id})</option>`).join('')}</optgroup>`
    + `<optgroup label="Families">${fams.map(m => `<option value="families/${m.id}" ${'families/' + m.id === pick ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</optgroup>`
    + `<optgroup label="Bodies">${bods.map(m => `<option value="bodies/${m.id}" ${'bodies/' + m.id === pick ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</optgroup>`;
}
async function openModel(id) {
  if (dirty && !confirm('Leave this model without saving?')) return;
  const r = await fetch(`/models/${id}.json`, { cache: 'no-store' });
  if (!r.ok) return;
  model = migrate(await r.json());
  modelId = id.replace(/^(families|bodies)\//, '');
  // A held or worn item opens on a body even before it has a fit, at its kind's socket.
  const socket = { weapon: 'hand_r', tool: 'hand_r', shield: 'hand_l', helm: 'head' }[model.type];
  if (!model.fit && socket && !model.body && !model.family && !id.startsWith('families/')) model.fit = { body: 'male', socket, pos: [0, 0, 0], rot: [0, 0, 0], scale: .5 };
  // Armour opens on the body it is fitted to; anything held opens on its own, big in the view (On body shows it worn).
  wearBody = model.fit?.body && !model.body && (WORN_ON_BODY.has(model.type) || tab === 'wear') ? model.fit.body : '';
  tier = model.tierList?.[0] || 'bronze';
  history.length = future.length = 0;
  selectedStep = -1;
  clearSel(false);
  drawModelPanel();
  drawPalette();
  rebuild();
  restoreView();
  dirty = false;
}
// The view comes back as it was saved: the camera's angle and distance, and whether it shows the icon's angle.
function restoreView() {
  const v = model.viewport;
  $('showIconView').checked = !!v?.iconAngle;
  applyIconView();
  setOrtho(false);
  if (!v?.camera) return frame();
  if (camera.fov !== 40) { camera.fov = 40; camera.updateProjectionMatrix(); }
  camera.position.fromArray(v.camera);
  orbit.target.fromArray(v.target);
  orbit.update();
}
async function save() {
  modelId = slug($('modelId').value || model.name);
  if (!modelId) { $('saveNote').textContent = 'Give it an id first.'; return; }
  $('modelId').value = modelId;
  model.viewport = { camera: camera.position.toArray().map(r5), target: orbit.target.toArray().map(r5), iconAngle: $('showIconView').checked };
  const where = model.family ? 'families' : model.body ? 'bodies' : 'models';
  const res = await fetch(`/api/${where}/${modelId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(model) }).then(r => r.json());
  $('saveNote').textContent = res.ok ? res.note || `Saved tools/art/models/${where === 'models' ? '' : where + '/'}${modelId}.json` : res.error;
  if (res.ok) { dirty = false; saved = true; if (model.family) families[modelId] = structuredClone(model); if (model.body) bodies[modelId] = structuredClone(model); listModels(where === 'models' ? modelId : `${where}/${modelId}`); }
}
$('modelList').addEventListener('change', e => e.target.value && openModel(e.target.value));
$('newModel').addEventListener('click', () => {
  if (dirty && !confirm('Leave this model without saving?')) return;
  model = blankModel(); modelId = ''; wearBody = ''; history.length = future.length = 0; selectedStep = -1;
  drawModelPanel(); rebuild(); dirty = false; T.newClicked = true;
});
$('save').addEventListener('click', save);
window.addEventListener('beforeunload', e => { if (dirty) e.preventDefault(); });

function frame() {
  if (!meshObj) return;
  if (camera.isPerspectiveCamera && camera.fov !== 40) { camera.fov = 40; camera.updateProjectionMatrix(); }
  const box = new THREE.Box3().setFromObject(meshObj);
  if (bodyObj) box.union(new THREE.Box3().setFromObject(bodyObj));
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2;
  orbit.target.copy(c);
  // In the flat view the camera keeps looking the way it was (a front view stays a front view).
  const dir = camera.isOrthographicCamera ? camera.getWorldDirection(new THREE.Vector3()).negate() : new THREE.Vector3(.55, .4, 1).normalize();
  camera.position.copy(c).add(dir.multiplyScalar(r * 3.2));
  if (camera.isOrthographicCamera) { orthoCam.zoom = 1; fitOrtho(r * 1.15); }
  orbit.update();
}

// ── Tabs, toolbar and keys ─────────────────────────────────────────────
setInterval(() => { $('save').classList.toggle('unsaved', dirty); $('save').title = dirty ? 'Unsaved changes (Ctrl+S)' : 'Ctrl+S'; }, 400);
function showTab() {
  document.querySelectorAll('#tabs [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  document.querySelectorAll('[data-pane]').forEach(p => p.classList.toggle('shown', p.dataset.pane === tab));
  if (tab === 'icon') drawIcon();
  if (tab === 'wear') {
    if (!wearBody && model.fit?.body && !model.body) { wearBody = model.fit.body; rebuild(); frame(); }
    drawWear();
  }
}
document.querySelectorAll('#tabs [data-tab]').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; showTab(); }));
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
document.querySelectorAll('[data-sel]').forEach(b => b.addEventListener('click', () => { setMode('edit'); setSelMode(b.dataset.sel); }));
document.querySelectorAll('[data-tool]').forEach(b => b.addEventListener('click', () => startTransform({ move: 'translate', rotate: 'rotate', scale: 'scale' }[b.dataset.tool])));
document.querySelectorAll('#editTools [data-op]').forEach(b => b.addEventListener('click', () => runOp(b.dataset.op)));
$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);
$('frame').addEventListener('click', frame);

// Blender's keys where Blender has one.
const KEYS = [
  ['Tab', 'Object / Edit mode'], ['1 · 2 · 3', 'Select vertices · edges · faces'], ['Click · Shift+click', 'Select · add to the selection'], ['A', 'Select all / none'],
  ['G · R · S', 'Move · rotate · scale the selection (hold Ctrl to snap)'], ['E', 'Extrude faces'], ['I', 'Inset faces'], ['Ctrl+B', 'Bevel faces'],
  ['Ctrl+R', 'Loop cut across the selected edge'], ['M', 'Merge vertices'], ['X · Delete', 'Delete faces'], ['P', 'Paint the selected faces'],
  ['Ctrl+Z · Ctrl+Shift+Z', 'Undo · redo'], ['Home · .', 'Frame the model'], ['Numpad 1 · 3 · 7', 'Look from the front · side · top'], ['Numpad 5', 'Flat view (no perspective) on or off'],
  ['Ctrl+V', 'Paste a picture: Picture to 3D'], ['Drop a file', 'A picture: Picture to 3D · a .glb, .gltf, .obj or .stl: bring it in'], ['Ctrl+S', 'Save'], ['D', 'Draw…'], ['Esc', 'Clear the selection, close a window'],
];
$('keysBody').innerHTML = `<h2>Keys</h2><table class="keys">${KEYS.map(([k, d]) => `<tr><td>${k}</td><td>${d}</td></tr>`).join('')}</table><div class="row"><button id="keysClose">Close</button></div>`;
$('keysBtn').addEventListener('click', () => { $('keysModal').hidden = false; });
// Save to game: the placement on the 3D bodies becomes the picture the game's 2D character holds (doll-save.js).
async function gameSave(remove) {
  const note = $('wearGameNote');
  if (!model.fit) { note.textContent = 'Pick a body and place the item on it first.'; return; }
  note.textContent = remove ? 'Removing…' : 'Saving…';
  try {
    const items = await fetch('/api/item-art', { cache: 'no-store' }).then(r => r.json());
    const { done, skipped } = await saveToGame(model, bodies, families, items, remove);
    note.textContent = (done.length ? `${remove ? 'Removed' : 'Saved'} ${done.join(', ')}. The game shows it on its next reload.` : 'Nothing saved.')
      + (skipped.length ? ` Not game items: ${skipped.join(', ')} (set the item id or tiers on the Icon tab).` : '');
  } catch (e) { note.textContent = `Could not save: ${e.message}`; }
}
$('wearSaveGame').addEventListener('click', () => gameSave(false));
// Straight at the body from the front, far off so it is nearly flat: how the game's 2D character sees the item.
$('wearFront').addEventListener('click', () => {
  if ($('showIconView').checked) { $('showIconView').checked = false; applyIconView(); }
  setOrtho(false);
  orbit.target.set(0, 0, 0); camera.position.set(0, 0, 9); camera.fov = 12; camera.updateProjectionMatrix(); orbit.update();
});
$('wearRemoveGame').addEventListener('click', () => gameSave(true));
$('keysClose').addEventListener('click', () => { $('keysModal').hidden = true; });
window.addEventListener('keydown', e => {
  const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (e.key === 'Control' && gizmo.object) { gizmo.setTranslationSnap(.025); gizmo.setRotationSnap(THREE.MathUtils.degToRad(15)); gizmo.setScaleSnap(.05); }
  if (ctrl && k === 's') { e.preventDefault(); save(); return; }
  if (e.key === 'Escape') { $('drawModal').hidden = true; $('keysModal').hidden = true; if (!$('picModal').hidden) closePicture(); if (gizmoFor !== 'mesh') stopPlace(); clearSel(); return; }
  if (typing || !$('drawModal').hidden || !$('picModal').hidden) return;
  const numpad = { Numpad1: 'front', Numpad3: 'side', Numpad7: 'top' }[e.code];
  if (numpad && !ctrl) { e.preventDefault(); setView(numpad); return; }
  if (e.code === 'Numpad5' && !ctrl) { e.preventDefault(); setOrtho(!camera.isOrthographicCamera); return; }
  if (ctrl && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (ctrl && k === 'y') { e.preventDefault(); redo(); return; }
  if (ctrl && k === 'b') { e.preventDefault(); runOp('bevel'); return; }
  if (ctrl && k === 'r') { e.preventDefault(); runOp('loopcut'); return; }
  if (ctrl) return;
  if (e.key === 'Tab') { e.preventDefault(); setMode(mode === 'edit' ? 'object' : 'edit'); }
  else if (k === '1' || k === '2' || k === '3') { setMode('edit'); setSelMode({ 1: 'vert', 2: 'edge', 3: 'face' }[k]); }
  else if (k === 'a') { if (mode !== 'edit') setMode('edit'); const any = sel.faces.size || sel.verts.size || sel.edges.length; clearSel(false); if (!any) { if (selMode === 'face') mesh.faces.forEach((_, i) => sel.faces.add(i)); else if (selMode === 'vert') mesh.verts.forEach((_, i) => sel.verts.add(i)); else sel.edges = mesh.edges(); } drawOverlay(); }
  else if (k === 'g') startTransform('translate');
  else if (k === 'r') startTransform('rotate');
  else if (k === 's') startTransform('scale');
  else if (k === 'e') runOp('extrude');
  else if (k === 'i') runOp('inset');
  else if (k === 'm') runOp('merge');
  else if (k === 'x' || e.key === 'Delete') runOp('delete');
  else if (k === 'p') paintSelected();
  else if (k === 'd') openDraw();
  else if (e.key === 'Home' || e.key === '.') frame();
});
window.addEventListener('keyup', e => { if (e.key === 'Control') { gizmo.setTranslationSnap(null); gizmo.setRotationSnap(null); gizmo.setScaleSnap(null); } });

// ── Tutorial: make a dagger ────────────────────────────────────────────
const T = { on: false, i: 0, newClicked: false, timer: null };
const TUTORIAL = [
  { text: 'This walk-through makes a dagger from two drawings, then paints it, checks it and saves it. It takes about ten minutes. Press Next to start.' },
  { target: '#newModel', text: 'Start a new, empty model: press New.', until: () => T.newClicked },
  { target: '#drawOpen', text: 'Open the drawing window: Draw… (or press D).', until: () => !$('drawModal').hidden, tab: 'add' },
  { target: '#drawCanvas', place: 'left', text: 'Choose Extrude on the right. Then click points round a blade shape, tip at the top, base about a third of the way up from the bottom. Six to ten points is plenty. Press Make.', until: () => model.steps.some(s => s.op === 'draw') },
  { target: '#drawOpen', text: 'Now the grip. Open Draw… again, choose Lathe, and click a profile up the right of the dashed line, from the pommel at the bottom to where the blade starts. Press Make.', until: () => model.steps.filter(s => s.op === 'draw').length >= 2 },
  { target: '#selModes', text: 'Press Tab for Edit mode, then 3 for faces. Click the blade, then press A to select every face.', until: () => mode === 'edit' && sel.faces.size > 0 },
  { target: '#tabs', text: 'Paint tab: pick Metal (the first swatch, it becomes each tier\'s colour) and press P. Then select just the grip faces, pick Leather and press P again.', until: () => model.steps.some(s => s.op === 'paint'), tab: 'paint' },
  { target: '#tabs', text: 'Check tab: it says whether the dagger passes the style rules. If it has too many triangles, press Reduce.', until: () => tab === 'check' },
  { target: '#tabs', text: 'Icon tab: set the rotation so the dagger points up and to the right (try 10, 25, -45), and tick the tiers it comes in.', until: () => tab === 'icon' && (model.camera?.rot || []).some(Boolean) },
  { target: '#save', text: 'Give it a name and save it (Ctrl+S). That\'s the whole loop: draw, edit, paint, check, save.', until: () => saved },
  { text: 'Done. Keys lists every shortcut; From a picture (Add tab, or paste one) makes a model from any picture or icon; a family base (Add tab, then Morph) makes a set of variants.' },
];
function tutShow() {
  document.querySelectorAll('.tut-target').forEach(el => el.classList.remove('tut-target'));
  const s = TUTORIAL[T.i];
  if (!T.on || !s) { $('tut').hidden = true; clearInterval(T.timer); T.on = false; return; }
  $('tut').hidden = false;
  if (s.tab) { tab = s.tab; showTab(); }
  $('tutText').textContent = s.text;
  $('tutStep').textContent = `${T.i + 1} of ${TUTORIAL.length}`;
  $('tutNext').style.display = s.until ? 'none' : '';
  const target = s.target && document.querySelector(s.target);
  target?.classList.add('tut-target');
  tutPlace();
}
// Next to the step's target; beside the drawing window while it is open, so the box never covers its buttons.
function tutPlace() {
  const s = TUTORIAL[T.i], box = $('tutBox'), target = s?.target && document.querySelector(s.target);
  const modal = !$('drawModal').hidden && document.querySelector('#drawModal .modal');
  const r = (modal || target)?.getBoundingClientRect();
  if (!r) { box.style.left = `${innerWidth / 2 - 150}px`; box.style.top = '80px'; return; }
  const right = !modal && s.place !== 'left' && r.right + 320 < innerWidth;
  box.style.left = `${right ? r.right + 12 : Math.max(8, r.left - 312)}px`;
  box.style.top = `${Math.min(innerHeight - 160, Math.max(8, r.top))}px`;
}
function tutStart() { T.on = true; T.i = 0; T.newClicked = false; tutShow(); clearInterval(T.timer); T.timer = setInterval(() => { const s = TUTORIAL[T.i]; if (s?.until?.()) { T.i++; tutShow(); } else tutPlace(); }, 300); }
$('tutorialBtn').addEventListener('click', tutStart);
$('tutNext').addEventListener('click', () => { T.i++; tutShow(); });
$('tutSkip').addEventListener('click', () => { T.on = false; tutShow(); });

// ── Start ──────────────────────────────────────────────────────────────
(async () => {
  [families, bodies, icons] = await Promise.all([loadFamilies(), loadBodies(), fetch('/api/item-icons').then(r => r.json())]);
  $('bpPaint').innerHTML = paletteOptions('metal');
  $('familyPick').innerHTML = Object.entries(families).map(([id, f]) => `<option value="${id}">${esc(f.name)}</option>`).join('');
  $('iconList').innerHTML = icons.map(i => `<option value="${i}">`).join('');
  $('picTier').innerHTML = '<option value="">None</option>' + Object.entries(TIERS).filter(([, t]) => !t.log).map(([id, t]) => `<option value="${id}">${t.name}</option>`).join('');
  $('drawPaint').innerHTML = paletteOptions('metal');
  setMode('object');
  setSelMode('face');
  showTab();
  drawPalette();
  drawModelPanel();
  const start = new URLSearchParams(location.search).get('model');
  await listModels(start);
  if (start) await openModel(start); else rebuild();
  // For the browser tests: where a face shows on screen (the front-most facing the camera), and a gizmo drag by an
  // offset through the same events a mouse drag fires.
  const screenOf = p => { const v = itemSpace.localToWorld(new THREE.Vector3(...p)).project(camera), r = renderer.domElement.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; };
  const facingFace = () => {
    let best = -1, area = 0;
    mesh.faces.forEach((f, i) => {
      const c = itemSpace.localToWorld(new THREE.Vector3(...mesh.faceCenter(i))), n = new THREE.Vector3(...mesh.faceNormal(i)).applyQuaternion(itemSpace.getWorldQuaternion(new THREE.Quaternion()));
      const facing = n.dot(camera.position.clone().sub(c).normalize()), a = mesh.triangulate(f).length;
      if (facing > .5 && a * facing > area) { area = a * facing; best = i; }
    });
    return best;
  };
  // Setting dragging fires 'dragging-changed', as a real drag does.
  const dragGizmo = offset => {
    gizmo.dragging = true;
    pivot.position.add(new THREE.Vector3(...offset));
    gizmo.dispatchEvent({ type: 'objectChange' });
    gizmo.dragging = false;
  };
  window.__modeller = { P, openPicture, setPicture, makeFromPicture, takeFile, setView, setOrtho, setBody, addRef, get camera() { return camera; }, get refCount() { return refGroup.children.length; }, get view() { return { camera: camera.position.toArray().map(r5), target: orbit.target.toArray().map(r5), iconAngle: $('showIconView').checked }; }, get wearBody() { return wearBody; }, get pose() { return getPose(); }, pickJoint, startPlace, stopPlace,
    turnJoint: (deg) => { gizmo.dragging = true; jointProxy.rotateZ(deg * Math.PI / 180); gizmo.dispatchEvent({ type: 'objectChange' }); gizmo.dragging = false; },
    movePlaced: (offset) => { gizmo.dragging = true; placeProxy.position.add(new THREE.Vector3(...offset)); gizmo.dispatchEvent({ type: 'objectChange' }); gizmo.dragging = false; }, bodies: () => bodies, get model() { return model; }, get mesh() { return mesh; }, get sel() { return sel; }, get errors() { return errors; }, get mode() { return mode; }, addStep, openModel, families: () => families, setMode, setSelMode, runOp, tutStart, T, screenOf, facingFace, dragGizmo, frame };
  document.body.dataset.ready = '1';
})();
