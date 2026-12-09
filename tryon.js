// Try it on: an item model shown on the game's 3D character (Assets/Characters/Male.glb, Female.glb), to look at only.
// The game's own gear is made in place on the body; an item from the modeller isn't, so it starts where its kind goes
// (hands, head, chest, legs, feet), scaled to fit, and the player moves, turns and sizes it from there, with any of the
// body's parts (its clothes, hair…) switched off so the item can take their place.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { evaluate, migrate } from './model.js';
import { meshObject, addLights } from './build.js';

export const TRY_BODIES = { m: 'Male', f: 'Female' };
// The parts each body's anchors are measured from (three.js names: spaces become _, dots go).
const PARTS = {
  m: { head: ['hair_(hide_armor)', 'Headskin_neck'], chest: ['chest_(hide_armor('], legs: ['pants_(hide_armor)'], feet: ['boots_(hide_armor)'], right: ['weaponhand'], left: ['shieldhand'] },
  f: { head: ['headhar'], chest: ['bbody'], legs: ['llegs'], feet: ['bboots'], right: ['weaponhand001'], left: ['shieldhand001'] },
};
// Plain names for the body's parts, and the parts an item of each kind starts with switched off.
const PART_NAMES = {
  'hair_(hide_armor)': 'Hair', 'chest_(hide_armor(': 'Chest clothes', 'pants_(hide_armor)': 'Pants', 'boots_(hide_armor)': 'Boots', Headskin_neck: 'Head',
  eyes: 'Eyes', shield_arm: 'Left arm', weapon_arm: 'Right arm', shieldhand: 'Left hand', weaponhand: 'Right hand',
  headhar: 'Hair', ponytail: 'Ponytail', bbody: 'Chest clothes', llegs: 'Pants', bboots: 'Boots', arrms: 'Arms', arrms001: 'Arms (lower)',
  Female_body001: 'Body', shieldhand001: 'Left hand', weaponhand001: 'Right hand',
};
const START_HIDDEN = { body: ['Chest clothes'], legs: ['Pants'], boots: ['Boots'], helm: ['Hair'] };
const partName = n => PART_NAMES[n] || n.replace(/_/g, ' ').replace(/\s*\(hide armor.?/i, '');
const loader = new GLTFLoader();
const bodies = {};
const loadBody = id => bodies[id] ||= loader.loadAsync(`/Assets/Characters/${TRY_BODIES[id]}.glb`).then(g => g.scene);

function boxOf(root, names) {
  const box = new THREE.Box3();
  root.updateMatrixWorld(true);
  root.traverse(o => { if (o.isMesh && (names.includes(o.name) || names.includes(o.parent?.name))) box.expandByObject(o); });
  return box;
}
const sizeOf = box => box.getSize(new THREE.Vector3());
const centreOf = box => box.getCenter(new THREE.Vector3());

// A held item's long axis (the main direction of its points, pointing up the way it was built), and where along it the
// hand goes: the middle for something balanced like a bow, else near the bottom (a sword's grip, an axe's handle).
function heldAxis(item) {
  const pos = item.geometry.attributes.position, n = pos.count, mean = new THREE.Vector3(), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) mean.add(v.fromBufferAttribute(pos, i));
  mean.divideScalar(Math.max(1, n));
  const c = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(pos, i).sub(mean); c[0] += v.x * v.x; c[1] += v.x * v.y; c[2] += v.x * v.z; c[3] += v.y * v.y; c[4] += v.y * v.z; c[5] += v.z * v.z; }
  let a = new THREE.Vector3(.1, 1, .05);
  for (let k = 0; k < 40; k++) a = new THREE.Vector3(c[0] * a.x + c[1] * a.y + c[2] * a.z, c[1] * a.x + c[3] * a.y + c[4] * a.z, c[2] * a.x + c[4] * a.y + c[5] * a.z).normalize();
  if (a.y < 0) a.negate();
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { const t = v.fromBufferAttribute(pos, i).sub(mean).dot(a); lo = Math.min(lo, t); hi = Math.max(hi, t); }
  const len = Math.max(1e-6, hi - lo), balanced = Math.abs(-lo / len - .5) < .06;
  return { axis: a, len, grip: mean.clone().addScaledVector(a, balanced ? 0 : lo + len * .12) };
}

// Boots or gloves made as a pair: their points split into a left and a right group with an empty gap between. Gives
// each group's middle, or null for a single piece.
function pairOf(item) {
  const pos = item.geometry.attributes.position, v = new THREE.Vector3(), xs = [];
  for (let i = 0; i < pos.count; i++) xs.push(v.fromBufferAttribute(pos, i).x);
  xs.sort((a, b) => a - b);
  const width = xs[xs.length - 1] - xs[0];
  let gap = 0, at = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > gap) { gap = xs[i] - xs[i - 1]; at = (xs[i] + xs[i - 1]) / 2; }
  if (!width || gap < width * .1) return null;
  const sides = [new THREE.Vector3(), new THREE.Vector3()], n = [0, 0];
  for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i); const k = v.x < at ? 0 : 1; sides[k].add(v); n[k]++; }
  return n[0] && n[1] ? sides.map((c, k) => c.divideScalar(n[k])) : null;
}

// The item placed on the body: [{ centre, scale, quat?, anchor? }], the item's anchor point (its middle unless given)
// put at centre; two copies for gloves and boots.
function placements(kind, body, item) {
  const parts = PARTS[body.userData.id], whole = new THREE.Box3().setFromObject(body), tall = sizeOf(whole).y;
  const box = name => boxOf(body, parts[name]);
  const is = sizeOf(new THREE.Box3().setFromObject(item));
  const fit = (want, along = 'y') => want / Math.max(1e-6, is[along]);
  const widest = Math.max(is.x, is.z, 1e-6);
  const put = (centre, scale, dx = 0, dy = 0, dz = 0) => ({ centre: new THREE.Vector3(centre.x + dx, centre.y + dy, centre.z + dz), scale });
  const hand = side => { const b = box(side); return b.isEmpty() ? centreOf(whole) : centreOf(b); };
  switch (kind) {
    case 'helm': { const b = box('head'), s = sizeOf(b); return [put(centreOf(b), Math.max(s.x, s.z) * 1.2 / widest, 0, s.y * .15)]; }
    case 'body': { const b = box('chest'), s = sizeOf(b); return [put(centreOf(b), s.x * 1.08 / Math.max(is.x, 1e-6))]; }
    case 'legs': { const b = box('legs'), s = sizeOf(b); return [put(centreOf(b), fit(s.y * 1.02))]; }
    case 'cape': { const b = box('chest'), s = sizeOf(b), k = fit(s.y * 1.9); return [put(centreOf(b), k, 0, -s.y * .4, -(s.z / 2 + is.z * k / 2))]; }
    case 'amulet': { const b = box('chest'), s = sizeOf(b); return [put(centreOf(b), fit(tall * .1), 0, s.y * .35, s.z / 2 + .01)]; }
    case 'boots': case 'gloves': {
      const b = kind === 'boots' ? box('feet') : null;
      const spots = kind === 'boots'
        ? [new THREE.Vector3(b.min.x + sizeOf(b).x * .25, centreOf(b).y, centreOf(b).z), new THREE.Vector3(b.max.x - sizeOf(b).x * .25, centreOf(b).y, centreOf(b).z)]
        : [hand('right'), hand('left')];
      const pair = pairOf(item);
      if (pair) {
        const [a, z] = spots[0].x < spots[1].x ? spots : [spots[1], spots[0]], k = (z.x - a.x) / Math.max(1e-6, pair[1].x - pair[0].x);
        return [{ ...put(a.clone().add(z).multiplyScalar(.5), k), anchor: pair[0].clone().add(pair[1]).multiplyScalar(.5) }];
      }
      const target = kind === 'boots' ? sizeOf(b).y * 1.15 : sizeOf(box('right')).y * 1.3;
      return spots.map(c => put(c, target / Math.max(is.y, 1e-6)));
    }
    case 'shield': { const c = hand('left'), out = Math.sign(c.x - centreOf(whole).x) || 1; return [put(c, fit(tall * .34), out * .06, 0, .04)]; }
    case 'weapon': case 'tool': {
      const { axis, len, grip } = heldAxis(item), lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), .35);
      return [{ ...put(hand('right'), (kind === 'tool' ? tall * .32 : tall * .5) / len), quat: lean.multiply(new THREE.Quaternion().setFromUnitVectors(axis, new THREE.Vector3(0, 1, 0))), anchor: grip }];
    }
    default: return [put(hand('right'), fit(tall * .16))];
  }
}

// Draws `model` (a modeller model) of `kind` on body 'm' or 'f' in `canvas`. opts: hidden (a Set of part names to
// switch off), place ({ p, q, s } from an earlier place()), onPlace(place) after each move. Returns { stop, parts, hide,
// mode, place }: parts is [{ name, label, shown }], hide(name, off), mode('translate' | 'rotate' | 'scale' | ''), place().
export async function showTryOn(canvas, model, kind, bodyId = 'm', tier = model.tierList?.[0] || 'bronze', ctx = {}, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const scene = new THREE.Scene();
  addLights(scene);
  const body = (await loadBody(bodyId)).clone();
  body.userData.id = bodyId;
  scene.add(body);
  const meshes = [];
  body.traverse(o => { if (o.isMesh) meshes.push(o); });
  const labelOf = o => partName(PART_NAMES[o.name] ? o.name : o.parent?.name && PART_NAMES[o.parent.name] ? o.parent.name : o.name);
  const hidden = opts.hidden || new Set();
  const mesh = meshObject(evaluate(migrate(model), ctx).mesh, tier);
  const ib = new THREE.Box3().setFromObject(mesh), ic = ib.getCenter(new THREE.Vector3());
  // The copies (two for gloves and boots) sit in one group turning about their middle, which the handles move.
  const item = new THREE.Group(), copies = [];
  for (const p of placements(kind, body, mesh)) {
    const copy = mesh.clone();
    copy.scale.setScalar(p.scale);
    if (p.quat) copy.quaternion.copy(p.quat);
    copy.position.copy(p.anchor || ic).multiplyScalar(p.scale).applyQuaternion(copy.quaternion).negate().add(p.centre);
    copies.push(copy);
  }
  const mid = new THREE.Box3();
  copies.forEach(c => mid.expandByObject(c));
  const centre = mid.getCenter(new THREE.Vector3());
  copies.forEach(c => { c.position.sub(centre); item.add(c); });
  item.position.copy(centre);
  const start = { p: item.position.toArray(), q: item.quaternion.toArray(), s: 1 };
  const apply = pl => { item.position.fromArray(pl.p); item.quaternion.fromArray(pl.q); item.scale.setScalar(pl.s); };
  if (opts.place) apply(opts.place);
  scene.add(item);
  const parts = () => [...new Map(meshes.map(o => [labelOf(o), { name: labelOf(o), label: labelOf(o), shown: !hidden.has(labelOf(o)) }])).values()];
  const showParts = () => meshes.forEach(o => { o.visible = !hidden.has(labelOf(o)); });
  showParts();
  const whole = new THREE.Box3().setFromObject(body), mid2 = whole.getCenter(new THREE.Vector3()), tall = whole.getSize(new THREE.Vector3()).y;
  const camera = new THREE.PerspectiveCamera(28, canvas.width / canvas.height, .01, 100);
  camera.position.set(mid2.x, mid2.y + tall * .05, mid2.z + tall * 2.3);
  const orbit = new OrbitControls(camera, canvas);
  orbit.target.copy(mid2); orbit.enablePan = false;
  const gizmo = new TransformControls(camera, canvas);
  gizmo.setSize(.8);
  gizmo.addEventListener('dragging-changed', e => { orbit.enabled = !e.value; if (!e.value) opts.onPlace?.(place()); });
  scene.add(gizmo.getHelper());
  const place = () => ({ p: item.position.toArray().map(n => Math.round(n * 1e4) / 1e4), q: item.quaternion.toArray().map(n => Math.round(n * 1e4) / 1e4), s: Math.round(item.scale.x * 1e4) / 1e4 });
  let frame = 0, stopped = false;
  const tick = () => { if (stopped) return; orbit.update(); renderer.render(scene, camera); frame = requestAnimationFrame(tick); };
  tick();
  return {
    stop() { stopped = true; cancelAnimationFrame(frame); gizmo.detach(); gizmo.dispose(); orbit.dispose(); renderer.dispose(); },
    parts,
    hide(name, off) { off ? hidden.add(name) : hidden.delete(name); showParts(); },
    mode(m) { if (!m) { gizmo.detach(); return; } gizmo.setMode(m); gizmo.attach(item); },
    reset() { apply(start); opts.onPlace?.(null); },
    place,
  };
}

// Try on with its controls (body, Move / Turn / Size, Reset, the body's parts) in `host`, for the Item maker and the
// gallery. `state` keeps the choices between redraws: { body, mode, hidden: { m: Set, f: Set }, place: { m, f } };
// onChange() runs after each move, reset or part switched.
export async function tryOnPanel(host, { model, kind, tier, ctx, state, onChange }) {
  state.body ||= 'm'; state.hidden ||= {}; state.place ||= {}; state.mode ??= '';
  const b = state.body;
  state.hidden[b] ||= new Set(START_HIDDEN[kind] || []);
  host.innerHTML = `<div class="tryBar"><span class="seg">${Object.entries(TRY_BODIES).map(([id, n]) => `<button data-tb="${id}" class="${id === b ? 'on' : ''}">${n}</button>`).join('')}</span>
    <span class="seg">${[['translate', 'Move'], ['rotate', 'Turn'], ['scale', 'Size']].map(([m, n]) => `<button data-tm="${m}" class="${state.mode === m ? 'on' : ''}" title="${n} the item with the handles">${n}</button>`).join('')}</span>
    <button data-treset title="Put it back where it started">Reset</button></div>
    <canvas width="360" height="360"></canvas>
    <details class="tryParts"${state.partsOpen ? ' open' : ''}><summary title="Switch parts of the character off, like its shirt under a chest piece">Body parts shown</summary><div class="checks"></div></details>`;
  const view = await showTryOn(host.querySelector('canvas'), model, kind, b, tier, ctx,
    { hidden: state.hidden[b], place: state.place[b], onPlace: pl => { state.place[b] = pl; onChange?.(); } });
  const drawParts = () => { host.querySelector('.checks').innerHTML = view.parts().map(p => `<label><input type="checkbox" data-tp="${p.name.replace(/"/g, '&quot;')}" ${p.shown ? 'checked' : ''}> ${p.label.replace(/[<&]/g, '')}</label>`).join(''); };
  drawParts();
  view.mode(state.mode);
  host.querySelector('.tryParts').addEventListener('toggle', e => { state.partsOpen = e.target.open; });
  host.querySelector('.checks').addEventListener('change', e => { const n = e.target.dataset.tp; if (n !== undefined) { view.hide(n, !e.target.checked); onChange?.(); } });
  host.querySelector('.tryBar').addEventListener('click', e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.tm) {
      state.mode = state.mode === t.dataset.tm ? '' : t.dataset.tm;
      view.mode(state.mode);
      host.querySelectorAll('[data-tm]').forEach(x => x.classList.toggle('on', x.dataset.tm === state.mode));
    } else if (t.hasAttribute('data-treset')) view.reset();
    else if (t.dataset.tb && t.dataset.tb !== b) { view.stop(); state.body = t.dataset.tb; tryOnPanel(host, { model, kind, tier, ctx, state, onChange }); }
  });
  return view;
}

// Where the maker put the item on each body and which parts they switched off, as posted with it:
// { m: { p, q, s, hidden }, f: … }, only for bodies they changed. stateFromWear() turns it back into a panel's state.
export function wearOf(state) {
  const out = {};
  for (const b of Object.keys(TRY_BODIES)) {
    const place = state.place?.[b], hidden = state.hidden?.[b];
    if (place || hidden) out[b] = { ...(place || {}), hidden: [...(hidden || [])] };
  }
  return Object.keys(out).length ? out : null;
}
export function stateFromWear(wear) {
  const state = { hidden: {}, place: {} };
  for (const b of Object.keys(TRY_BODIES)) {
    const w = wear?.[b];
    if (!w) continue;
    state.hidden[b] = new Set(w.hidden || []);
    if (w.p && w.q && w.s) state.place[b] = { p: w.p, q: w.q, s: w.s };
  }
  return state;
}
