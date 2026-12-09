// A model is a list of steps replayed from the start: shapes added or cut, drawings, a traced icon, a family's base
// mesh, and every edit made to the mesh (extrude, inset, bevel, loop cut, merge, mirror, paint, move…). Changing an
// earlier step replays everything after it. Saved as tools/art/models/<id>.json (format 2).
import * as THREE from 'three';
import { PolyMesh } from './mesh.js';
import { shapeMesh, csg, transformMatrix } from './build.js';
import { inflate, extrudeOutline, lathe } from './sketch.js';
import { defaultCamera, snapColor, paintHex } from './style.js';

export const FORMAT = 2;

// A fingerprint of a mesh's vertices in order. A family keeps its base's, so a variant saved against one base is never
// blended onto a base whose vertices have since changed order (that would scramble the shape).
export function meshPrint(mesh) {
  let h = 2166136261;
  for (const v of mesh.verts) for (const n of v) { h ^= Math.round(n * 1000) & 0xffff; h = Math.imul(h, 16777619) >>> 0; }
  return `${mesh.verts.length}:${h.toString(16)}`;
}

// Models from before steps (a list of `parts`, a `view` angle) become shape steps and a camera.
export function migrate(m) {
  if (m.format >= FORMAT) return { camera: defaultCamera(), type: 'other', steps: [], ...m };
  const steps = (m.parts || []).map(({ op, hidden, ...p }) => ({ op: 'shape', mode: op === 'cut' ? 'cut' : 'add', ...(hidden ? { off: true } : {}), ...p }));
  const { parts, view, ...rest } = m;
  return { ...rest, format: FORMAT, type: m.type || 'other', camera: { ...defaultCamera(), rot: view || [0, 0, 0] }, steps };
}
export const blankModel = () => ({ format: FORMAT, name: 'New model', type: 'weapon', camera: defaultCamera(), itemPattern: '', tierList: ['bronze'], steps: [] });

const cache = new Map();
function cached(step, make) {
  const key = JSON.stringify(step);
  if (!cache.has(key)) { if (cache.size > 400) cache.clear(); cache.set(key, make()); }
  return cache.get(key).clone();
}

export function drawMesh(step) {
  return cached(step, () => {
    const color = step.paint || 'stone';
    let m;
    if (step.kind === 'lathe') m = lathe(step.points, { sides: step.sides || 8, color });
    else if (step.kind === 'extrude') m = extrudeOutline(step.points, { depth: step.depth ?? .1, bevel: step.bevel ?? .02, color });
    else { m = inflate(step.points, { puff: step.puff ?? .8, res: step.res || 48, color }); if (step.budget) m = m.simplify(step.budget); }
    return m.canonical().transform(transformMatrix(step));
  });
}

// What each step does, as a line for the step list.
export function describe(s) {
  const n = a => a?.length ?? 0;
  switch (s.op) {
    case 'shape': return `${s.mode === 'cut' ? 'Cut' : 'Add'} ${s.shape}${s.name ? `: ${s.name}` : ''}`;
    case 'draw': return `${s.mode === 'cut' ? 'Cut' : 'Draw'} (${s.kind}, ${n(s.points)} points)`;
    case 'trace': return `${{ round: 'Rounded', flat: 'Flat', facet: 'Faceted', spin: 'Spun', hull: 'Front + side', oval: 'Front + side', ai: '3D model' }[s.method || 'round']} from ${s.side ? 'two pictures' : s.image ? 'a picture' : s.icon}`;
    case 'import': return `Import${s.name ? `: ${s.name}` : ''} (${s.mesh?.faces?.length || 0} faces)${s.onBody ? ` · ${s.onBody} only` : ''}`;
    case 'base': return `Base: ${s.family}`;
    case 'morph': return `Morph ${Object.entries(s.weights || {}).map(([k, w]) => `${k} ${Math.round(w * 100)}%`).join(', ') || '(none)'}`;
    case 'extrude': return `Extrude ${n(s.faces)} faces by ${s.dist}`;
    case 'inset': return `Inset ${n(s.faces)} faces by ${s.amount}`;
    case 'bevel': return `Bevel ${n(s.faces)} faces`;
    case 'loopcut': return `Loop cut at ${s.t}`;
    case 'merge': return `Merge ${n(s.verts)} vertices`;
    case 'mirror': return `Mirror ${'XYZ'[s.axis || 0]}`;
    case 'paint': return `Paint ${n(s.faces)} faces ${s.paint}`;
    case 'shade': return `${s.smooth ? 'Smooth' : 'Flat'} ${n(s.faces)} faces`;
    case 'move': return `Move ${n(s.verts)} vertices`;
    case 'delete': return `Delete ${n(s.faces)} faces`;
    case 'flip': return `Flip ${n(s.faces)} faces`;
    case 'reduce': return `Reduce to ${s.target} triangles`;
    case 'snap': return 'Snap colours to the palette';
    case 'bodypart': return `Body part: ${(s.parts || []).join(', ')}`;
    case 'wrap': return `Wrap ${s.verts?.length ? `${s.verts.length} vertices` : 'everything'} to the body`;
    default: return s.op;
  }
}

// The mesh after the first `upTo` steps. families: { id: family model } for base and morph steps; bodies: { id: body
// model } for bodypart and wrap steps, whose body '@' is the one the item is worn on (wearOn, or the model's fit.body),
// so the same armour refits to either body. Errors (a step whose faces no longer exist, a morph on a changed mesh)
// are reported per step and that step is skipped.
export function evaluate(model, { families = {}, bodies = {}, upTo = Infinity, wearOn = null } = {}) {
  let mesh = new PolyMesh();
  const errors = [];
  const steps = (model.steps || []).slice(0, upTo);
  const ctx = { families, bodies, wearOn: wearOn || model.fit?.body || 'male' };
  steps.forEach((s, i) => {
    // A step made for one body (an armour piece shaped on it) only builds on that body.
    if (s.off || s.onBody && s.onBody !== ctx.wearOn) return;
    try { mesh = apply(mesh, s, ctx); }
    catch (e) { errors.push({ step: i, message: String(e.message || e) }); }
  });
  return { mesh, errors };
}

// A body model's mesh, kept: fitting steps ask for it often.
const bodyCache = new Map();
function bodyMesh(ctx, id) {
  const body = bareOf(ctx.bodies[id === '@' ? ctx.wearOn : id]);
  if (!body?.body) throw new Error(`no body "${id === '@' ? ctx.wearOn : id}"`);
  const key = JSON.stringify(body.steps).length + ':' + body.body.basePrint;
  if (!bodyCache.has(key)) bodyCache.set(key, evaluate(body).mesh);
  return { body, mesh: bodyCache.get(key) };
}

// A body made from the in-game doll (make-bodies.mjs) carries the measured body it was rigged from as `bare`: armour is
// fitted and wrapped to that skin, and the Wear tab shows it with the clothes off. Other bodies are their own bare body.
export function bareOf(body) {
  const b = body?.body?.bare;
  return b ? { name: body.name, type: body.type, format: body.format, steps: b.steps, body: { ...body.body, parts: b.parts, clothes: b.clothes, basePrint: b.basePrint, bare: undefined } } : body;
}

// The named parts' faces, copied and pushed out along their normals by `offset`: armour that fits that body exactly.
function bodyPartShell(ctx, s) {
  const { body, mesh } = bodyMesh(ctx, s.body || '@');
  const want = new Set((s.parts || []).flatMap(p => body.body.parts[p] || []));
  const shell = new PolyMesh(mesh.verts, mesh.faces.filter(f => f.v.every(v => want.has(v)))).compact();
  if (!shell.faces.length) throw new Error(`no body parts called ${(s.parts || []).join(', ') || '(none)'}`);
  const normals = shell.verts.map(() => [0, 0, 0]);
  shell.faces.forEach((f, i) => { const n = shell.faceNormal(i); for (const v of f.v) normals[v] = normals[v].map((x, k) => x + n[k]); });
  shell.verts = shell.verts.map((p, i) => { const n = normals[i], l = Math.hypot(...n) || 1; return p.map((x, k) => x + n[k] / l * (s.offset ?? .02)); });
  if (s.paint) for (const f of shell.faces) f.c = s.paint;
  return shell;
}

// Each chosen vertex (all, when none are chosen) within `reach` of the body moves onto its surface plus `offset`: a
// shape pulled down onto the body, as a cloth or plate is.
function wrapToBody(ctx, mesh, s) {
  const { body, mesh: bm } = bodyMesh(ctx, s.body || '@');
  const only = s.parts?.length ? new Set(s.parts.flatMap(p => body.body.parts[p] || [])) : null, worn = clothesVerts(body);
  const tris = [];
  bm.faces.forEach((f, fi) => { if (only ? !f.v.every(v => only.has(v)) : f.v.every(v => worn.has(v))) return; for (const t of bm.triangulate(f)) tris.push({ t: new THREE.Triangle(...t.map(k => new THREE.Vector3(...bm.verts[f.v[k]]))), n: bm.faceNormal(fi) }); });
  const out = mesh.clone(), p = new THREE.Vector3(), q = new THREE.Vector3(), reach = s.reach ?? .15;
  for (const v of s.verts?.length ? s.verts : out.verts.keys()) {
    if (!out.verts[v]) continue;
    p.set(...out.verts[v]);
    let best = null, d = Infinity;
    for (const tri of tris) { tri.t.closestPointToPoint(p, q); const e = q.distanceToSquared(p); if (e < d) { d = e; best = [q.clone(), tri.n]; } }
    if (!best || Math.sqrt(d) > reach) continue;
    out.verts[v] = best[0].toArray().map((x, k) => Math.round((x + best[1][k] * (s.offset ?? .015)) * 1e5) / 1e5);
  }
  return out;
}

// The body's starter clothes (hair, tunic, trousers, boots): Wrap fits to the skin under them, and the Wear tab can take
// them off to fit armour.
export const clothesVerts = body => new Set((body.body.clothes || []).flatMap(p => body.body.parts[p] || []));
export function undressed(body, mesh) {
  const worn = clothesVerts(body);
  return new PolyMesh(mesh.verts, mesh.faces.filter(f => !f.v.every(v => worn.has(v))));
}

const bareCache = new Map();
const bareMesh = body => { const k = body.body.basePrint; if (!bareCache.has(k)) bareCache.set(k, evaluate(body).mesh); return bareCache.get(k); };

// ── Posing ──────────────────────────────────────────────────────────────
// A pose turns the arm bones about their joints: { bone: [swing, twist, raise] } in degrees, the same way round on
// both sides: swing is forward, raise is out to the side, twist is about the limb. Each bone carries its children.
const M4 = () => new THREE.Matrix4();
const compose = (pos, rot, scl = 1) => M4().compose(new THREE.Vector3(...pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot.map(d => d * Math.PI / 180))), new THREE.Vector3(scl, scl, scl));
export const boneEuler = (id, [swing, twist, raise] = [0, 0, 0]) => { const side = id.endsWith('_r') ? -1 : 1; return [-swing, side * twist, side * raise]; };
export const poseFromEuler = (id, [x, y, z]) => { const side = id.endsWith('_r') ? -1 : 1; return [-x, side * y, side * z]; };
export function boneMatrices(body, pose = {}) {
  const bones = body?.body?.bones || {}, out = {};
  const get = id => {
    if (out[id]) return out[id];
    const b = bones[id], p = new THREE.Vector3(...b.pivot);
    const local = M4().makeTranslation(p.x, p.y, p.z).multiply(compose([0, 0, 0], boneEuler(id, pose[id]))).multiply(M4().makeTranslation(-p.x, -p.y, -p.z));
    return (out[id] = b.parent ? get(b.parent).clone().multiply(local) : local);
  };
  for (const id of Object.keys(bones)) get(id);
  return out;
}
// The bone each of a body's vertices follows (null: it stays with the body).
const boneCache = new Map();
export function vertexBones(body) {
  const key = body.body.basePrint;
  if (!boneCache.has(key)) {
    const v = [];
    for (const [part, ids] of Object.entries(body.body.parts)) for (const i of ids) v[i] = body.body.follow?.[part] || null;
    boneCache.set(key, v);
  }
  return boneCache.get(key);
}
const isRest = pose => !pose || Object.values(pose).every(r => !r || r.every(x => !x));
function poseVerts(mesh, bonesOf, mats) {
  const out = mesh.clone(), p = new THREE.Vector3();
  out.verts.forEach((v, i) => { const b = bonesOf(i); if (b && mats[b]) out.verts[i] = p.set(...v).applyMatrix4(mats[b]).toArray(); });
  return out;
}
// A body can carry smooth skin weights (`body.weights`: vertex → [[bone or null, weight], …], null being the body
// itself): those vertices blend their bones' moves, so a joint bends instead of tearing. The rest follow one bone.
export function posedBody(body, mesh, pose) {
  if (isRest(pose)) return mesh;
  const bones = vertexBones(body), mats = boneMatrices(body, pose), weights = body.body.weights;
  const out = poseVerts(mesh, i => weights?.[i] ? null : bones[i], mats);
  if (weights) {
    const p = new THREE.Vector3(), q = new THREE.Vector3();
    for (const [i, list] of Object.entries(weights)) {
      const v = mesh.verts[i];
      if (!v) continue;
      const sum = [0, 0, 0];
      for (const [b, w] of list) { q.set(...v); if (b && mats[b]) q.applyMatrix4(mats[b]); sum[0] += q.x * w; sum[1] += q.y * w; sum[2] += q.z * w; }
      out.verts[i] = p.set(...sum).toArray();
    }
  }
  if (body.body.contact?.length) { const hide = new Set(body.body.contact); out.faces = out.faces.filter((f, i) => !hide.has(i)); }
  return out;
}
// An item worn in body space (armour) follows the bones of the body vertices nearest each of its own.
const itemBoneCache = new Map();
export function posedItem(mesh, model, worn, bodyMeshRest, pose) {
  if (isRest(pose) || (model.fit?.socket || 'body') !== 'body') return mesh;
  // Armour follows the bones of the skin it was fitted to.
  const body = bareOf(worn);
  if (body !== worn) bodyMeshRest = bareMesh(body);
  const key = `${meshPrint(mesh)}|${body.body.basePrint}`, bones = vertexBones(body);
  if (!itemBoneCache.has(key)) {
    if (itemBoneCache.size > 50) itemBoneCache.clear();
    // Armour started from body parts follows only those parts; anything else follows the nearest skin. A vertex follows an
    // arm bone only when it is clearly nearer the arm than the body: armour at the armpit and a cape behind the arms
    // stay with the body.
    const from = (model.steps || []).filter(st => st.op === 'bodypart' && !st.off).flatMap(st => st.parts || []);
    const only = from.length ? new Set(from.flatMap(p => body.body.parts[p] || [])) : null, worn = clothesVerts(body);
    itemBoneCache.set(key, mesh.verts.map(v => {
      let bone = null, dBone = Infinity, dBody = Infinity;
      bodyMeshRest.verts.forEach((b, i) => {
        if (only ? !only.has(i) : worn.has(i)) return;
        const e = (b[0] - v[0]) ** 2 + (b[1] - v[1]) ** 2 + (b[2] - v[2]) ** 2;
        if (bones[i]) { if (e < dBone) { dBone = e; bone = bones[i]; } } else if (e < dBody) dBody = e;
      });
      return dBone < dBody * .36 ? bone : null;
    }));
  }
  const map = itemBoneCache.get(key);
  return poseVerts(mesh, i => map[i], boneMatrices(body, pose));
}

// Where an item sits when worn on a body: the body's socket (carried by its bone, if it has one, in the pose), then
// the item's own fit (offset, turn, scale).
export function socketMatrix(model, body, pose = null) {
  const sock = body?.body?.sockets?.[model.fit?.socket || 'body'] || { pos: [0, 0, 0], rot: [0, 0, 0] };
  const m = compose(sock.pos, sock.rot);
  return sock.bone && !isRest(pose) ? boneMatrices(body, pose)[sock.bone].clone().multiply(m) : m;
}
// Where the item sits on one body: its own placement for that body (fit.byBody[id], when the two bodies' hands need
// different ones), or the one the bodies share.
export function placementOf(model, bodyId) {
  const fit = model.fit || {};
  return (bodyId && fit.byBody?.[bodyId]) || fit;
}
export function wornMatrix(model, body, pose = null, bodyId = null) {
  const fit = placementOf(model, bodyId);
  return socketMatrix(model, body, pose).multiply(compose(fit.pos || [0, 0, 0], fit.rot || [0, 0, 0], fit.scale ?? 1));
}
// Quick poses for checking a fit, as { bone: [swing, twist, raise] } (the other side mirrors).
export const POSES = {
  stand: {},
  'arms out': { shoulder_l: [0, 0, 80], shoulder_r: [0, 0, 80] },
  'weapon up': { shoulder_r: [55, 0, 10], elbow_r: [70, 0, 0], wrist_r: [-20, 0, 0] },
  'shield up': { shoulder_l: [50, -20, 25], elbow_l: [85, 0, 0] },
  'on guard': { shoulder_r: [35, 0, 12], elbow_r: [60, 0, 0], shoulder_l: [40, -20, 20], elbow_l: [80, 0, 0] },
};

const known = (mesh, faces) => { for (const f of faces || []) if (!mesh.faces[f]) throw new Error(`face ${f} no longer exists (an earlier step changed the mesh)`); return faces || []; };
const knownV = (mesh, verts) => { for (const v of verts || []) if (!mesh.verts[v]) throw new Error(`vertex ${v} no longer exists (an earlier step changed the mesh)`); return verts || []; };

function apply(mesh, s, ctx) {
  const families = ctx.families;
  switch (s.op) {
    case 'shape': { const m = cached(s, () => shapeMesh(s)); return s.mode === 'cut' ? csg(mesh, m, 'cut') : mesh.append(m); }
    case 'draw': { const m = drawMesh(s); return s.mode === 'cut' ? csg(mesh, m, 'cut') : mesh.append(m); }
    case 'import':
    case 'trace': return mesh.append(new PolyMesh(s.mesh.verts.map(v => [...v]), s.mesh.faces.map(f => ({ ...f, v: [...f.v] }))));
    case 'base': {
      const fam = families[s.family];
      if (!fam) throw new Error(`no family "${s.family}"`);
      return mesh.append(evaluate(fam, { families, bodies: ctx.bodies, upTo: fam.family?.baseSteps ?? Infinity }).mesh);
    }
    case 'morph': {
      const fam = families[s.family];
      if (!fam?.family) throw new Error(`no family "${s.family}"`);
      const baseMesh = evaluate(fam, { families, upTo: fam.family.baseSteps ?? Infinity }).mesh, base = baseMesh.verts, out = mesh.clone();
      if (fam.family.basePrint && fam.family.basePrint !== meshPrint(baseMesh)) throw new Error(`the ${fam.name} family's base has changed since its variants were saved: run make-families.mjs again`);
      if (base.length !== out.verts.length) throw new Error('the mesh no longer matches the family base (morph needs the same vertices)');
      for (const [name, w] of Object.entries(s.weights || {})) {
        const target = fam.family.variants?.[name];
        if (!target || !w) continue;
        for (let i = 0; i < out.verts.length; i++) for (let k = 0; k < 3; k++) out.verts[i][k] += (target[i * 3 + k] - base[i][k]) * w;
      }
      return out;
    }
    case 'extrude': return mesh.extrude(known(mesh, s.faces), s.dist ?? .1);
    case 'inset': return mesh.inset(known(mesh, s.faces), s.amount ?? .2);
    case 'bevel': return mesh.bevel(known(mesh, s.faces), s.amount ?? .2, s.depth ?? .03);
    case 'loopcut': knownV(mesh, s.edge); return mesh.loopCut(s.edge[0], s.edge[1], s.t ?? .5);
    case 'merge': return mesh.merge(knownV(mesh, s.verts));
    case 'mirror': return mesh.mirror(s.axis || 0);
    case 'paint': return mesh.paint(known(mesh, s.faces), s.paint);
    case 'shade': return mesh.shade(known(mesh, s.faces), s.smooth);
    case 'flip': return mesh.flip(known(mesh, s.faces));
    case 'move': return mesh.transform(s.matrix, knownV(mesh, s.verts));
    case 'delete': return mesh.deleteFaces(known(mesh, s.faces));
    case 'reduce': return mesh.simplify(s.target || 300);
    case 'snap': { const m = mesh.clone(); for (const f of m.faces) f.c = snapColor(paintHex(f.c, s.tier || 'bronze'), s.tier || null); return m; }
    case 'weld': return mesh.weld(s.eps || 1e-4);
    case 'bodypart': return mesh.append(bodyPartShell(ctx, s));
    case 'wrap': return wrapToBody(ctx, mesh, s);
  }
  throw new Error(`unknown step "${s.op}"`);
}

// The item each tier's icon becomes.
export function itemFor(model, tier) {
  if (model.tiers?.[tier]) return model.tiers[tier];
  return model.itemPattern ? model.itemPattern.replace('{tier}', tier) : '';
}
export function iconList(model) {
  const tiers = model.tierList?.length ? model.tierList : ['bronze'];
  return tiers.map(t => [t, itemFor(model, t) || `${(model.name || 'model').toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${t}`]);
}
