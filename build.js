// Primitive shapes, adding and cutting meshes, and rendering a model's icon. Shared by the editor (index.html), the
// headless renderer (render.cjs) and the scorer (score.cjs).
import * as THREE from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { Brush, Evaluator, ADDITION, SUBTRACTION } from 'three-bvh-csg';
import { PolyMesh } from './mesh.js';
import { paintHex, defaultCamera } from './style.js';

export const SHAPES = ['block', 'wedge', 'pyramid', 'cylinder', 'cone', 'egg', 'ring', 'tube', 'blade', 'loft'];
const rad = d => d * Math.PI / 180;

// Every shape fills about a 1×1×1 box before its scale; detail (1-4) is how many facets curved shapes get.
function shapeGeometry(p) {
  // Points rounded before a convex hull, so last-digit differences between JavaScript engines can't change the hull.
  const r6 = n => Math.round(n * 1e6) / 1e6;
  const d = Math.max(1, Math.min(4, p.detail || 1)), v = (x, y, z) => new THREE.Vector3(r6(x), r6(y), r6(z));
  switch (p.shape) {
    case 'block': {
      const b = Math.min(.45, Math.max(0, p.bevel || 0));
      if (!b) return new THREE.BoxGeometry(1, 1, 1);
      const pts = [];
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) pts.push(v(x * (.5 - b), y * .5, z * (.5 - b)), v(x * .5, y * (.5 - b), z * (.5 - b)), v(x * (.5 - b), y * (.5 - b), z * .5));
      return new ConvexGeometry(pts);
    }
    case 'wedge': {
      const s = new THREE.Shape([new THREE.Vector2(-.5, -.5), new THREE.Vector2(.5, -.5), new THREE.Vector2(-.5, .5)]);
      return new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }).translate(0, 0, -.5);
    }
    case 'pyramid': return new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4);
    case 'cylinder': {
      const b = Math.min(.45, Math.max(0, p.bevel || 0)), sides = 4 + 2 * d;
      if (!b) return new THREE.CylinderGeometry(.5, .5, 1, sides);
      const pts = [];
      for (const [y, r] of [[-.5, .5 - b], [-.5 + b, .5], [.5 - b, .5], [.5, .5 - b]]) for (let i = 0; i < sides; i++) { const a = i / sides * Math.PI * 2; pts.push(v(Math.cos(a) * r, y, Math.sin(a) * r)); }
      return new ConvexGeometry(pts);
    }
    case 'cone': return new THREE.ConeGeometry(.5, 1, 4 + 2 * d);
    case 'egg': return new THREE.IcosahedronGeometry(.5, d - 1);
    case 'ring': return new THREE.TorusGeometry(.38, p.thickness ?? .12, 3 + d, 6 + 3 * d);
    case 'blade': {
      const tip = Math.min(.95, Math.max(.02, p.tip ?? .2)), top = .5 - tip;
      const flat = Math.min(.9, Math.max(0, p.flat || 0)) * .5, taper = Math.min(1.5, Math.max(.2, p.taper ?? 1));
      const section = (y, w) => flat ? [v(w * .5, y, 0), v(-w * .5, y, 0), v(w * flat, y, .5), v(-w * flat, y, .5), v(w * flat, y, -.5), v(-w * flat, y, -.5)]
        : [v(w * .5, y, 0), v(-w * .5, y, 0), v(0, y, .5), v(0, y, -.5)];
      return new ConvexGeometry([...section(-.5, 1), ...section(top, taper), v(0, .5, 0)]);
    }
    case 'tube': return tubeGeometry(p.points || [[0, -.5, 0], [0, .5, 0]], p.radius || [.08, .08], 3 + d, 1 + d);
    case 'loft': return loftGeometry(p.rings || [[0, -.5, 0, .2, .2], [0, .5, 0, .2, .2]], p.sides || 4 + 2 * d);
  }
  return new THREE.BoxGeometry(1, 1, 1);
}

// A capped tube through the points, its radius going from radius[0] at the start to radius[1] at the end.
function tubeGeometry(points, [r0, r1], sides, perSpan) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)), false, 'centripetal');
  const steps = Math.max(1, (points.length - 1) * perSpan), frames = curve.computeFrenetFrames(steps, false);
  const pos = [], index = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, c = curve.getPointAt(t), r = r0 + (r1 - r0) * t;
    for (let j = 0; j < sides; j++) {
      const a = j / sides * Math.PI * 2;
      const q = frames.normals[i].clone().multiplyScalar(Math.cos(a) * r).add(frames.binormals[i].clone().multiplyScalar(Math.sin(a) * r)).add(c);
      pos.push(q.x, q.y, q.z);
    }
  }
  for (let i = 0; i < steps; i++) for (let j = 0; j < sides; j++) {
    const a = i * sides + j, b = i * sides + (j + 1) % sides;
    index.push(a, a + sides, b, b, a + sides, b + sides);
  }
  for (const [ring, flip] of [[0, true], [steps, false]]) {
    const center = pos.length / 3, p = curve.getPointAt(ring / steps);
    pos.push(p.x, p.y, p.z);
    for (let j = 0; j < sides; j++) { const a = ring * sides + j, b = ring * sides + (j + 1) % sides; index.push(...(flip ? [center, a, b] : [center, b, a])); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  return g;
}

// A solid through a chain of oval cross-sections, each [x, y, z, width radius, depth radius] (optionally a 6th: how
// far the oval turns about the chain, degrees): limbs, a torso, a head. Each oval lies across the chain, its width
// sideways (x) and depth forward (z); the ends are closed.
function loftGeometry(rings, sides) {
  const pos = [], index = [], V = (a, b, c) => new THREE.Vector3(a, b, c);
  const centres = rings.map(r => V(r[0], r[1], r[2]));
  rings.forEach((r, i) => {
    const t = centres[Math.min(i + 1, rings.length - 1)].clone().sub(centres[Math.max(i - 1, 0)]).normalize();
    const ref = Math.abs(t.z) < .9 ? V(0, 0, 1) : V(1, 0, 0);
    const n = t.clone().cross(ref).normalize(), b = n.clone().cross(t).normalize(), turn = (r[5] || 0) * Math.PI / 180;
    for (let j = 0; j < sides; j++) {
      const a = j / sides * Math.PI * 2 + turn, rx = Math.max(1e-4, r[3]), rz = Math.max(1e-4, r[4] ?? r[3]);
      const q = centres[i].clone().add(n.clone().multiplyScalar(-Math.cos(a) * rx)).add(b.clone().multiplyScalar(Math.sin(a) * rz));
      pos.push(q.x, q.y, q.z);
    }
  });
  for (let i = 0; i + 1 < rings.length; i++) for (let j = 0; j < sides; j++) {
    const a = i * sides + j, b = i * sides + (j + 1) % sides;
    index.push(a, b, a + sides, b, b + sides, a + sides);
  }
  for (const [ring, flip] of [[0, false], [rings.length - 1, true]]) {
    const c = pos.length / 3, p = centres[ring];
    pos.push(p.x, p.y, p.z);
    for (let j = 0; j < sides; j++) { const a = ring * sides + j, b = ring * sides + (j + 1) % sides; index.push(...(flip ? [c, a, b] : [c, b, a])); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  return g;
}

export function transformMatrix({ pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot.map(rad)));
  return new THREE.Matrix4().compose(new THREE.Vector3(...pos), q, new THREE.Vector3(...scale)).toArray();
}

export function rightWayOut(mesh) {
  let v = 0;
  for (const f of mesh.faces) for (const t of mesh.triangulate(f)) {
    const [a, b, c] = t.map(i => mesh.verts[f.v[i]]);
    v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  if (v < 0) for (const f of mesh.faces) f.v.reverse();
  return mesh;
}
// A primitive as a mesh, placed by its pos/rot/scale and painted one colour.
export function shapeMesh(step) {
  return rightWayOut(PolyMesh.fromGeometry(shapeGeometry(step), () => step.paint || 'stone').weld().canonical()).transform(transformMatrix(step));
}

// Adding (union) or cutting (subtract) one mesh with another; each face keeps the colour it had.
const evaluator = new Evaluator();
evaluator.attributes = ['position', 'normal'];
evaluator.useGroups = true;
function brushOf(mesh) {
  const keys = [...new Set(mesh.faces.map(f => f.c))], pos = [], groups = [];
  for (const key of keys) {
    const start = pos.length / 3;
    for (const f of mesh.faces) if (f.c === key) for (const t of mesh.triangulate(f)) for (const k of t) pos.push(...mesh.verts[f.v[k]]);
    groups.push([start, pos.length / 3 - start]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  groups.forEach(([s, n], i) => g.addGroup(s, n, i));
  const brush = new Brush(g, keys.map(k => Object.assign(new THREE.MeshBasicMaterial(), { userData: { key: k } })));
  brush.updateMatrixWorld();
  return brush;
}
export function csg(a, b, mode = 'cut') {
  if (!a.faces.length) return mode === 'cut' ? a.clone() : b.clone();
  const r = evaluator.evaluate(brushOf(a), brushOf(b), mode === 'cut' ? SUBTRACTION : ADDITION);
  const mats = Array.isArray(r.material) ? r.material : [r.material];
  return PolyMesh.fromGeometry(r.geometry, i => mats[i]?.userData.key || 'stone', false).weld(1e-4).stitch().mergeCoplanar();
}

// ── Rendering ──────────────────────────────────────────────────────────
const MATS = {};
function materials() {
  MATS.matte ||= new THREE.MeshPhongMaterial({ vertexColors: true, shininess: 6, specular: 0x0c0c0c });
  MATS.shiny ||= new THREE.MeshPhongMaterial({ vertexColors: true, shininess: 45, specular: 0x5a5a5a });
  return [MATS.matte, MATS.shiny];
}
export function meshObject(mesh, tier = 'bronze', tones = .07) {
  const g = mesh.toGeometry(tier, { tones });
  const o = new THREE.Mesh(g, materials());
  o.userData.triFace = g.userData.triFace;
  return o;
}

export function addLights(scene) {
  scene.add(new THREE.HemisphereLight(0xfff4e0, 0x4a4436, 1.35));
  const key = new THREE.DirectionalLight(0xffffff, 3.1);
  key.position.set(-2, 3, 4);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xc8d8ff, .6);
  rim.position.set(3, -1, -2);
  scene.add(rim);
  return key;
}

// What the icon camera shows: the turned model framed to fit with a little room, or with camera.fit false exactly
// camera.half either side of the middle (how a traced icon was framed); then zoom and offset.
export function iconFrame(mesh, camera) {
  const holder = new THREE.Group(), obj = meshObject(mesh);
  holder.add(obj);
  holder.rotation.set(...(camera.rot || [0, 0, 0]).map(rad));
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder, true);
  obj.geometry.dispose();
  const fit = camera.fit !== false && !box.isEmpty();
  const center = fit ? box.getCenter(new THREE.Vector3()) : new THREE.Vector3();
  const dim = fit ? box.getSize(new THREE.Vector3()) : new THREE.Vector3(2, 2, 2);
  const half = (fit ? Math.max(dim.x, dim.y, 1e-3) / 2 / .88 : camera.half || 1) / (camera.zoom || 1);
  return { center, half, offset: camera.offset || [0, 0] };
}

// How much light the icon renderer puts on each point of a mesh seen from the front, framed -1..1 (a traced icon's
// frame): (x, y) → { d, s }, the diffuse light a colour is multiplied by and the highlight a shiny face adds, each
// [r, g, b] in linear light. Tracing works an icon's colours back through them.
export function shadingFor(size = 256) {
  return mesh => {
    const diffuse = lightMap(mesh, size, 1, materials()[0]), highlight = lightMap(mesh, size, 0, materials()[1]);
    return (x, y) => ({ d: diffuse(x, y, [1, 1, 1]), s: highlight(x, y, [0, 0, 0]) });
  };
}
// One renderer for every light map: a browser only allows a few WebGL contexts, and a live preview asks for many maps.
let lightRenderer = null;
function lightMap(mesh, size, albedo, material) {
  {
    const r = lightRenderer ||= new THREE.WebGLRenderer({ antialias: false, alpha: true, preserveDrawingBuffer: true });
    r.setPixelRatio(1);
    r.setSize(size, size, false);
    r.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    addLights(scene);
    const g = mesh.toGeometry('bronze', { tones: 0 }), col = g.attributes.color;
    for (let i = 0; i < col.count; i++) col.setXYZ(i, albedo, albedo, albedo);
    g.clearGroups();
    scene.add(new THREE.Mesh(g, material));
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, .01, 100);
    cam.position.set(0, 0, 20);
    cam.lookAt(0, 0, 0);
    r.render(scene, cam);
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(r.domElement, 0, 0);
    const px = ctx.getImageData(0, 0, size, size).data;
    g.dispose();
    const lin = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
    return (x, y, empty) => {
      const i = Math.min(size - 1, Math.max(0, Math.round((x + 1) / 2 * size - .5))), j = Math.min(size - 1, Math.max(0, Math.round((1 - y) / 2 * size - .5)));
      const k = (j * size + i) * 4;
      return px[k + 3] ? [lin(px[k]), lin(px[k + 1]), lin(px[k + 2])] : empty;
    };
  }
}

let iconRenderer = null;
export function renderIcon(mesh, tier, camera = defaultCamera(), opts = {}) {
  return renderScene([{ mesh, tier, tones: camera.tones ?? .07 }], camera, opts);
}
// Several meshes in one picture, each placed by its matrix (an item worn on a body), framed together.
export function renderScene(items, camera = defaultCamera(), { size = 128, outline = camera.outline === true } = {}) {
  const big = size * 4;
  if (!iconRenderer) iconRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  iconRenderer.setPixelRatio(1);
  iconRenderer.setSize(big, big, false);
  iconRenderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  addLights(scene);
  const holder = new THREE.Group(), objs = [];
  for (const it of items) {
    const obj = meshObject(it.mesh, it.tier || 'bronze', it.tones ?? .07);
    if (it.matrix) { obj.matrixAutoUpdate = false; obj.matrix.copy(it.matrix); }
    holder.add(obj);
    objs.push(obj);
  }
  holder.rotation.set(...(camera.rot || [0, 0, 0]).map(rad));
  scene.add(holder);
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder, true);
  const fit = camera.fit !== false && !box.isEmpty();
  const center = fit ? box.getCenter(new THREE.Vector3()) : new THREE.Vector3(), dim = fit ? box.getSize(new THREE.Vector3()) : null;
  const half = (fit ? Math.max(dim.x, dim.y, 1e-3) / 2 / .88 : camera.half || 1) / (camera.zoom || 1), offset = camera.offset || [0, 0];
  const cx = center.x - offset[0] * half * 2, cy = center.y - offset[1] * half * 2;
  const cam = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, 100);
  cam.position.set(cx, cy, 20);
  cam.lookAt(cx, cy, 0);
  iconRenderer.render(scene, cam);
  for (const o of objs) o.geometry.dispose();
  const src = iconRenderer.domElement;
  const lined = document.createElement('canvas');
  lined.width = lined.height = big;
  const ctx = lined.getContext('2d');
  if (outline) {
    // A dark silhouette grown a few pixels behind the model: the bold outline of the game's art.
    const sil = document.createElement('canvas');
    sil.width = sil.height = big;
    const s = sil.getContext('2d');
    s.drawImage(src, 0, 0);
    s.globalCompositeOperation = 'source-in';
    s.fillStyle = '#16110b';
    s.fillRect(0, 0, big, big);
    const r = big / 96;
    for (let a = 0; a < 16; a++) ctx.drawImage(sil, Math.cos(a / 16 * Math.PI * 2) * r, Math.sin(a / 16 * Math.PI * 2) * r);
  }
  ctx.drawImage(src, 0, 0);
  let cur = lined;
  for (let w = big / 2; w >= size; w /= 2) {
    const next = document.createElement('canvas');
    next.width = next.height = w;
    const n = next.getContext('2d');
    n.imageSmoothingQuality = 'high';
    n.drawImage(cur, 0, 0, w, w);
    cur = next;
  }
  return cur;
}
