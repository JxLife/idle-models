// Crisp low poly from a dense mesh whose triangles carry their own colours (a textured 3D file, or a traced picture).
// Done as a low-poly artist would: the colours are first sorted into a few clean regions (k-means in Lab, then a
// majority filter over neighbouring faces and small islands folded into their neighbour), so the mesh is reduced
// keeping region borders and sharp edges rather than colour noise; each region is then one colour, and flat
// neighbours of one colour become one facet. No DOM.
import { PolyMesh } from './mesh.js';
import { snapColor } from './style.js';

const toLin = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
const toByte = v => { v = Math.max(0, Math.min(1, v)); return Math.round(255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055)); };
export const linHex = rgb => '#' + rgb.map(v => toByte(v).toString(16).padStart(2, '0')).join('');
export const hexLin = hex => [1, 3, 5].map(i => toLin(parseInt(hex.slice(i, i + 2), 16)));
// A kept colour (a free-colour model) is rounded to steps of 8, so near-identical regions share one.
const exactHex = rgb => '#' + rgb.map(v => Math.min(255, Math.round(toByte(v) / 8) * 8).toString(16).padStart(2, '0')).join('');

// Linear sRGB → CIE Lab (D65).
export function lab([r, g, b]) {
  const x = (.4124 * r + .3576 * g + .1805 * b) / .95047, y = .2126 * r + .7152 * g + .0722 * b, z = (.0193 * r + .1192 * g + .9505 * b) / 1.08883;
  const f = t => t > .008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);

// Sorts face colours into at most k regions. rgb: each face's linear colour; area: each face's area. lightWeight
// below 1 counts lightness less than hue, so painted light and shade stay in one region. Returns each face's label.
export function colourRegions(rgb, area, k, { lightWeight = .5, merge = 12 } = {}) {
  const n = rgb.length, P = rgb.map(c => { const l = lab(c); return [l[0] * lightWeight, l[1], l[2]]; });
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  // Farthest-point start (deterministic): the biggest face's colour, then whichever colour adds the most area away,
  // only while it is at least `merge` from every centre so far (so one colour's noise never becomes two regions).
  let first = 0;
  for (let i = 1; i < n; i++) if (area[i] > area[first]) first = i;
  const C = [P[first]], near = P.map(p => d2(p, C[0]));
  while (C.length < k) {
    let best = -1, score = 0;
    for (let i = 0; i < n; i++) { const s = near[i] * area[i]; if (s > score) { score = s; best = i; } }
    if (best < 0 || near[best] < merge * merge) break;
    C.push(P[best]);
    for (let i = 0; i < n; i++) near[i] = Math.min(near[i], d2(P[i], P[best]));
  }
  const label = new Int32Array(n);
  for (let it = 0; it < 12; it++) {
    for (let i = 0; i < n; i++) { let b = 0, bd = Infinity; for (let c = 0; c < C.length; c++) { const d = d2(P[i], C[c]); if (d < bd) { bd = d; b = c; } } label[i] = b; }
    const sum = C.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) { const s = sum[label[i]], a = area[i]; s[0] += P[i][0] * a; s[1] += P[i][1] * a; s[2] += P[i][2] * a; s[3] += a; }
    sum.forEach((s, c) => { if (s[3]) C[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
  }
  // Centres closer than `merge` (Lab units) are one region.
  const into = C.map((_, c) => c);
  for (let a = 0; a < C.length; a++) for (let b = 0; b < a; b++) if (into[b] === b && Math.sqrt(d2(C[a], C[b])) < merge) { into[a] = b; break; }
  for (let i = 0; i < n; i++) label[i] = into[label[i]];
  return label;
}

// Each face's neighbours across its edges, with the length of the edge they share.
function faceNeighbours(mesh) {
  const he = new Map(), nb = mesh.faces.map(() => []);
  mesh.faces.forEach((f, fi) => f.v.forEach((a, i) => he.set(`${a},${f.v[(i + 1) % f.v.length]}`, fi)));
  mesh.faces.forEach((f, fi) => f.v.forEach((a, i) => {
    const b = f.v[(i + 1) % f.v.length], o = he.get(`${b},${a}`);
    if (o !== undefined && o !== fi) nb[fi].push([o, len(sub(mesh.verts[a], mesh.verts[b]))]);
  }));
  return nb;
}

// Labels cleaned on the mesh: `passes` of a majority filter (a face takes the label most of its border touches, when
// that is more than half of it), then every island smaller than minArea joins the neighbour it shares most border with.
export function cleanRegions(mesh, label, area, { passes = 2, minArea = 0 } = {}) {
  const nb = faceNeighbours(mesh), L = Int32Array.from(label);
  for (let p = 0; p < passes; p++) {
    const next = Int32Array.from(L);
    for (let i = 0; i < L.length; i++) {
      const w = new Map();
      let total = 0;
      for (const [o, l] of nb[i]) { w.set(L[o], (w.get(L[o]) || 0) + l); total += l; }
      let best = L[i], bw = 0;
      for (const [k, v] of w) if (v > bw) { bw = v; best = k; }
      if (best !== L[i] && bw > total * .5) next[i] = best;
    }
    L.set(next);
  }
  for (let round = 0; round < 6 && minArea > 0; round++) {
    const comp = new Int32Array(L.length).fill(-1), comps = [];
    for (let s = 0; s < L.length; s++) {
      if (comp[s] >= 0) continue;
      const members = [s], c = comps.length;
      comp[s] = c;
      for (let q = 0; q < members.length; q++) for (const [o] of nb[members[q]]) if (comp[o] < 0 && L[o] === L[s]) { comp[o] = c; members.push(o); }
      comps.push(members);
    }
    let changed = false;
    // Smallest first, so a speck inside a speck folds into the bigger one.
    for (const members of comps.sort((a, b) => a.length - b.length)) {
      const a = members.reduce((s, i) => s + area[i], 0);
      if (a >= minArea) continue;
      const lab0 = L[members[0]], border = new Map();
      for (const i of members) for (const [o, l] of nb[i]) if (L[o] !== lab0) border.set(L[o], (border.get(L[o]) || 0) + l);
      let best = -1, bw = 0;
      for (const [k, v] of border) if (v > bw) { bw = v; best = k; }
      if (best >= 0) { for (const i of members) L[i] = best; changed = true; }
    }
    if (!changed) break;
  }
  return L;
}

// The whole pass. mesh: triangles, each face with rgb (linear [r, g, b]). albedo(face index) may return the colour to
// average instead (a picture's colour with its painted light taken out). Options: budget (triangles), colours (most
// regions), palette (snap to STYLE.md's palette, else keep each colour), tier (whose metal counts as Metal),
// lightWeight, passes, minRegion (share of the area below which an island is folded in), featureAngle (degrees: edges
// sharper than this are kept like colour borders), pin (vertices that must stay), planar (degrees: neighbours of one
// colour within this angle become one facet), subset (merged vertices stay where one was), recolour (rgb → rgb, each
// region's colour, e.g. the nearest colour of the picture the model was made from).
export function lowPoly(mesh, { budget = 300, colours = 12, palette = true, tier = null, lightWeight = .5, passes = 2, minRegion = .002, featureAngle = 35, pin = null, planar = 2, albedo = null, subset = true, colourWeight = 60, recolour = null } = {}) {
  const area = mesh.faces.map(f => { const [a, b, c] = f.v.map(i => mesh.verts[i]); return len(cross(sub(b, a), sub(c, a))) / 2 + 1e-12; });
  const total = area.reduce((s, a) => s + a, 0);
  const rgb = mesh.faces.map((f, i) => albedo ? albedo(i) : f.rgb);
  let label = colourRegions(rgb, area, colours, { lightWeight });
  label = cleanRegions(mesh, label, area, { passes, minArea: total * minRegion });
  const sum = new Map();
  label.forEach((l, i) => { const s = sum.get(l) || [0, 0, 0, 0]; for (let k = 0; k < 3; k++) s[k] += rgb[i][k] * area[i]; s[3] += area[i]; sum.set(l, s); });
  const hexOfLabel = new Map();
  for (const [l, s] of sum) { let c = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; if (recolour) c = recolour(c); hexOfLabel.set(l, palette ? snapColor(linHex(c), tier) : exactHex(c)); }
  let out = new PolyMesh(mesh.verts.map(v => [...v]), mesh.faces.map((f, i) => ({ v: [...f.v], c: hexOfLabel.get(label[i]), s: 0 })));
  if (out.triCount() > budget) out = out.simplify(budget, { colorWeight: colourWeight, borderWeight: 80, pin, featureAngle, featureWeight: 30, subset });
  return out.orient().mergeCoplanar(1 - Math.cos(planar * Math.PI / 180));
}

// Fills every hole in a mesh (a loop of open edges) with a fan of triangles round its middle, each taking the colour
// (rgb) of the face beside it. Image-to-3D meshes often have a few small gaps.
export function fillHoles(mesh) {
  const m = new PolyMesh(mesh.verts.map(v => [...v]), mesh.faces.map(f => ({ ...f, v: [...f.v] })));
  const owner = new Map();
  m.faces.forEach((f, fi) => f.v.forEach((a, i) => owner.set(`${a},${f.v[(i + 1) % f.v.length]}`, fi)));
  const next = new Map();
  for (const [k, fi] of owner) { const [a, b] = k.split(',').map(Number); if (!owner.has(`${b},${a}`)) (next.get(a) || next.set(a, []).get(a)).push(b); }
  const used = new Set();
  for (const [start, outs] of next) for (const first of outs) {
    if (used.has(`${start},${first}`)) continue;
    const loop = [start];
    let a = start, b = first, ok = true;
    while (b !== start) {
      used.add(`${a},${b}`);
      if (loop.length > 4000 || loop.includes(b)) { ok = false; break; }
      loop.push(b);
      const nb = (next.get(b) || []).find(c => !used.has(`${b},${c}`));
      if (nb === undefined) { ok = false; break; }
      a = b; b = nb;
    }
    used.add(`${a},${b}`);
    if (!ok || loop.length < 3) continue;
    const centre = m.verts.length, near = m.faces[owner.get(`${loop[0]},${loop[1]}`)];
    m.verts.push([0, 1, 2].map(k => loop.reduce((s, i) => s + m.verts[i][k], 0) / loop.length));
    loop.forEach((p, i) => { const q = loop[(i + 1) % loop.length]; m.faces.push({ v: [q, p, centre], c: near?.c || 'stone', s: 0, rgb: near?.rgb }); });
  }
  return m;
}

// A picture's own colours: its opaque pixels sorted into k (linear [r, g, b], biggest first).
export function pictureColours(img, k = 8) {
  const px = [];
  for (let i = 0; i < img.width * img.height; i++) if (img.data[i * 4 + 3] > 200) px.push([0, 1, 2].map(c => toLin(img.data[i * 4 + c])));
  if (!px.length) return [];
  const label = colourRegions(px, px.map(() => 1), k, { lightWeight: .7, merge: 5 }), sum = new Map();
  label.forEach((l, i) => { const s = sum.get(l) || [0, 0, 0, 0]; for (let c = 0; c < 3; c++) s[c] += px[i][c]; s[3]++; sum.set(l, s); });
  return [...sum.values()].sort((a, b) => b[3] - a[3]).map(s => [s[0] / s[3], s[1] / s[3], s[2] / s[3]]);
}
// The colour in `colours` nearest to rgb, hue counting more than lightness.
export function nearestColour(rgb, colours, lightWeight = .35) {
  const p = lab(rgb);
  let best = rgb, bd = Infinity;
  for (const c of colours) { const q = lab(c), d = ((p[0] - q[0]) * lightWeight) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (d < bd) { bd = d; best = c; } }
  return best;
}
