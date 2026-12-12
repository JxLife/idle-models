// Picture to 3D in the browser: loading pictures (a game icon, a saved picture, a file or the clipboard), keeping
// them beside the models, and making a model from them with image3d.js and sketch.js. Also 3D files (glTF, GLB,
// OBJ, STL) brought in as a mesh.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PolyMesh } from './mesh.js';
import { traceImage } from './sketch.js';
import { lowPoly, fillHoles, pictureColours, nearestColour } from './lowpoly.js';
import { removeBackground, fitSquare, fitSide, spinImage, turnPicture, turnBack } from './image3d.js';
import { artUrl } from './loader.js';

export const METHODS = {
  round: 'Rounded: thick where it is wide',
  flat: 'Flat: a cut-out board',
  facet: 'Faceted: sloped up to a ridge',
  spin: 'Spin: turned round its middle',
  hull: 'Front + side, sharp',
  oval: 'Front + side, round',
  ai: '3D model: built by Meshy or Scenario, using credits once per picture',
};
export const TWO_VIEW = new Set(['hull', 'oval']);
export const PICTURE_DEFAULTS = { method: 'round', puff: .55, depth: .2, slope: .45, thick: .35, straight: .8, lightWeight: .5, aiModel: 'meshy', glb: '', match: true, thickness: 1, sides: 8, detail: .015, budget: 300, colours: 12, palette: true, tier: '', tolerance: 40, holes: false, crop: true, skipDark: true, light: true, sideFlip: false, axis: 'up' };

// A picture's address: a game icon by item id, a saved picture ('images/<name>.png'), or any URL or data URL.
export async function pictureUrl(src) {
  if (!src) return null;
  if (/^(data:|blob:|\/|https?:)/.test(src)) return src;
  if (src.startsWith('images/')) return `/models/${src}`;
  return artUrl(src);
}
// A picture's pixels at its own size, no bigger than max on a side.
export async function loadPicture(src, max = 768) {
  const url = src instanceof Blob ? URL.createObjectURL(src) : await pictureUrl(src);
  const img = new Image();
  await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('That picture could not be opened.')); img.src = url; });
  if (src instanceof Blob) URL.revokeObjectURL(url);
  const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return { data: ctx.getImageData(0, 0, c.width, c.height).data, width: c.width, height: c.height };
}
export function pictureCanvas(img) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}
// Keeps a picture beside the models (tools/art/models/images/), so a step made from it can be made again later.
export async function keepPicture(img) {
  const png = pictureCanvas(img).toDataURL('image/png');
  const res = await fetch('/api/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ png }) }).then(r => r.json());
  if (!res.ok) throw new Error(res.error || 'Could not keep the picture');
  return res.path;
}

// The front (and side) pictures ready to trace: background off, framed in a 128 square.
export async function preparePictures(p, cache = new Map()) {
  const load = async src => { if (!cache.has(src)) cache.set(src, await loadPicture(src)); return cache.get(src); };
  const clean = img => removeBackground(img, { tolerance: p.tolerance ?? 40, holes: !!p.holes });
  // A game icon keeps its framing so the new icon lines up with it; any other picture is fitted to the frame.
  const icon = p.icon && !p.image;
  const front = fitSquare(clean(await load(p.image || p.icon)), 128, { crop: icon ? false : p.crop !== false });
  const side = TWO_VIEW.has(p.method) && p.side ? fitSide(clean(await load(p.side)), front) : null;
  return { front, side };
}

// A model's mesh from a picture step's settings. shading: build.js shadingFor(), to take the painted light out.
export async function meshFromPictures(p, { shading = null, cache } = {}) {
  const q = { ...PICTURE_DEFAULTS, ...p };
  const { front, side } = await preparePictures(q, cache);
  const common = { budget: q.budget, tier: q.tier || null, shading: q.light ? shading : null, palette: q.palette, maxColours: q.colours, skipDark: q.skipDark, lightWeight: q.lightWeight, lowpoly: q.lowpoly || {}, smooth: q.smooth ?? null };
  if (TWO_VIEW.has(q.method) && !side) throw new Error('Add a side picture for Front + side.');
  if (q.method === 'ai') {
    if (!q.glb) throw new Error('Press "Make the 3D shape" to have it built.');
    return meshFromObject(await loadGlb(q.glb, cache), { budget: q.budget, colours: q.colours, palette: q.palette, tier: q.tier || null, picture: q.match ? front : null, thickness: q.thickness });
  }
  if (q.method === 'spin' && q.axis === 'across') {
    // Lying down: spun on the picture turned upright, then turned back; the light is looked up where it ends up.
    const lit = shading && q.light ? m => { const f = shading(turnBack(m)); return (x, y) => f(y, -x); } : null;
    return turnBack(spinImage(turnPicture(front), { ...common, shading: lit, sides: q.sides, detail: q.detail }).mesh);
  }
  if (q.method === 'spin' || q.method === 'oval') return spinImage(front, { ...common, side: q.method === 'oval' ? side : null, sideFlip: q.sideFlip, sides: q.sides, detail: q.detail }).mesh;
  const profile = ['flat', 'facet', 'hull'].includes(q.method) ? q.method : 'round';
  return traceImage(front, { ...common, profile, puff: q.method === 'facet' ? q.slope : q.puff, depth: q.method === 'facet' ? q.thick : q.depth, side, sideFlip: q.sideFlip, straight: q.straight }).mesh;
}

// A kept GLB (an image-to-3D result) as a three.js scene, loaded once.
async function loadGlb(src, cache = new Map()) {
  const key = 'glb:' + src;
  if (!cache.has(key)) {
    const res = await fetch(`/models/${src}`);
    if (!res.ok) throw new Error('Its 3D model is not on this computer: press "Make the 3D shape" again.');
    cache.set(key, (await new GLTFLoader().parseAsync(await res.arrayBuffer(), '')).scene);
  }
  return cache.get(key);
}
// The picture to send to image-to-3D: the background off, on its own in a 768 square with room round it.
export async function aiPicture(p, cache = new Map()) {
  const src = p.image || p.icon;
  if (!cache.has(src)) cache.set(src, await loadPicture(src));
  const img = fitSquare(removeBackground(cache.get(src), { tolerance: p.tolerance ?? 40, holes: !!p.holes }), 768, { crop: true, margin: .1 });
  return pictureCanvas(img).toDataURL('image/png');
}
// Asks the modeller's server to have Meshy or Scenario make it (or finds it made already); calls onStep with progress text.
export async function makeAi3d(p, { cache, onStep = () => {} } = {}) {
  const png = await aiPicture(p, cache);
  const start = await fetch('/api/ai3d', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ png, model: p.aiModel || 'meshy' }) }).then(r => r.json());
  if (!start.ok) throw new Error(start.error || 'Could not start it.');
  for (;;) {
    const j = await fetch(`/api/ai3d/${start.job}`).then(r => r.json());
    if (j.status === 'done') return j.glb;
    if (j.status === 'failed') throw new Error(j.error);
    onStep(`${j.step}…${j.progress ? ` ${Math.round(j.progress * 100)}%` : ''}`);
    await new Promise(r => setTimeout(r, 1500));
  }
}

// ── 3D files ───────────────────────────────────────────────────────────
export const MODEL_FILE = /\.(glb|gltf|obj|stl)$/i;
export async function readModelFile(file) {
  const ext = file.name.toLowerCase().split('.').pop();
  if (ext === 'glb' || ext === 'gltf') return (await new GLTFLoader().parseAsync(await file.arrayBuffer(), '')).scene;
  if (ext === 'obj') return new OBJLoader().parse(await file.text());
  if (ext === 'stl') return new THREE.Mesh(new STLLoader().parse(await file.arrayBuffer()), new THREE.MeshStandardMaterial());
  throw new Error('Open a .glb, .gltf, .obj or .stl file.');
}
// A loaded 3D file as one crisp low-poly mesh: every part in place, each triangle the average colour over it (its
// vertex colours, texture and material), centred and `size` tall at most, then lowPoly(): a few clean colour regions,
// reduced to `budget` triangles keeping region borders and sharp edges, flat facets. palette false keeps the colours.
// fill closes small gaps; picture (the picture it was made from, prepared) gives each region its nearest colour.
// thickness (0 to 1) squashes it front to back.
export function meshFromObject(root, { size = 1.8, budget = 400, colours = 12, palette = true, tier = null, featureAngle = 35, lightWeight = .5, fill = true, picture = null, thickness = 1 } = {}) {
  root.updateMatrixWorld(true);
  const verts = [], faces = [], textures = new Map(), lin = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  const texel = (tex, u, v) => {
    const img = tex?.image;
    if (!img?.width) return null;
    if (!textures.has(tex)) {
      const cv = document.createElement('canvas');
      cv.width = img.width; cv.height = img.height;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      textures.set(tex, { px: ctx.getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height });
    }
    const t = textures.get(tex), wrap = n => n - Math.floor(n);
    const x = Math.min(t.w - 1, Math.floor(wrap(u) * t.w)), y = Math.min(t.h - 1, Math.floor((tex.flipY ? 1 - wrap(v) : wrap(v)) * t.h)), i = (y * t.w + x) * 4;
    return [lin(t.px[i] / 255), lin(t.px[i + 1] / 255), lin(t.px[i + 2] / 255)];
  };
  // Seven points over each triangle (its middle and six between the middle and the corners and edges).
  const SAMPLES = [[1 / 3, 1 / 3], [2 / 3, 1 / 6], [1 / 6, 2 / 3], [1 / 6, 1 / 6], [.5, .25], [.25, .5], [.25, .25]];
  root.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes.position) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    const pos = g.attributes.position, col = g.attributes.color, uv = g.attributes.uv, mats = Array.isArray(o.material) ? o.material : [o.material];
    const matAt = i => { for (const gr of g.groups) if (i >= gr.start && i < gr.start + gr.count) return mats[gr.materialIndex] || mats[0]; return mats[0]; };
    const flip = o.matrixWorld.determinant() < 0;
    for (let i = 0; i + 2 < pos.count; i += 3) {
      const m = matAt(i), base = verts.length;
      for (let k = 0; k < 3; k++) verts.push([pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k)]);
      const vc = col ? [0, 1, 2].map(k => (col.getComponent(i, k) + col.getComponent(i + 1, k) + col.getComponent(i + 2, k)) / 3) : [1, 1, 1];
      let rgb = [0, 0, 0], n = 0;
      if (m?.map && uv) for (const [b1, b2] of SAMPLES) {
        const b0 = 1 - b1 - b2, t = texel(m.map, uv.getX(i) * b0 + uv.getX(i + 1) * b1 + uv.getX(i + 2) * b2, uv.getY(i) * b0 + uv.getY(i + 1) * b1 + uv.getY(i + 2) * b2);
        if (t) { rgb = rgb.map((v, k) => v + t[k]); n++; }
      }
      rgb = n ? rgb.map(v => v / n) : [1, 1, 1];
      const mc = m?.color ? [m.color.r, m.color.g, m.color.b] : [1, 1, 1];
      faces.push({ v: flip ? [base + 2, base + 1, base] : [base, base + 1, base + 2], c: 'stone', s: 0, rgb: rgb.map((v, k) => v * vc[k] * mc[k]) });
    }
  });
  if (!faces.length) throw new Error('There is no mesh in that file.');
  const mesh = new PolyMesh(verts, faces).weld(1e-5);
  const box = new THREE.Box3().setFromPoints(mesh.verts.map(v => new THREE.Vector3(...v))), mid = box.getCenter(new THREE.Vector3()), dim = box.getSize(new THREE.Vector3());
  const s = size / Math.max(dim.x, dim.y, dim.z, 1e-6);
  mesh.verts = mesh.verts.map(v => [(v[0] - mid.x) * s, (v[1] - mid.y) * s, (v[2] - mid.z) * s]);
  // Triangles that weld into a line or point are dropped.
  mesh.faces = mesh.faces.filter(f => new Set(f.v).size === 3);
  // thickness: how deep it stays front to back, a share of how it was made (a cape made as thick as a pillar).
  if (thickness < 1) {
    for (const v of mesh.verts) v[2] *= thickness;
    const big = Math.max(...[0, 1, 2].map(k => Math.max(...mesh.verts.map(v => v[k])) - Math.min(...mesh.verts.map(v => v[k])))), t = size / Math.max(big, 1e-6);
    mesh.verts = mesh.verts.map(v => v.map(x => x * t));
  }
  const tidy = mesh.orient();
  mesh.faces = tidy.faces;
  // With the picture it was made from, each region takes that picture's nearest colour.
  const own = picture ? pictureColours(picture, Math.max(4, colours)) : null;
  return lowPoly(fill ? fillHoles(mesh) : mesh, { budget, colours, palette, tier, featureAngle, lightWeight, recolour: own?.length ? c => nearestColour(c, own) : null });
}
