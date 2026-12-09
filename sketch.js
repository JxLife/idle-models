// Making a mesh from a drawing: inflate an outline into a rounded solid (Teddy, Igarashi 1999), extrude it with a
// bevel, or spin a profile (lathe). And tracing an icon: its see-through edge becomes the outline and its pixels the
// face colours. No DOM: images come in as { data, width, height } (RGBA bytes).
import * as THREE from 'three';
import { PolyMesh } from './mesh.js';
import { snapColor, colorDistance, paintHex } from './style.js';
import { lowPoly } from './lowpoly.js';

const area = pts => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
const ccw = pts => area(pts) < 0 ? [...pts].reverse() : pts;

// Drops points that are within eps of the line through their neighbours (Douglas & Peucker 1973), for a closed loop.
export function simplifyOutline(pts, eps) {
  if (pts.length < 4) return pts;
  const dist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };
  const dp = (list) => {
    let max = 0, at = 0;
    for (let i = 1; i < list.length - 1; i++) { const d = dist(list[i], list[0], list[list.length - 1]); if (d > max) { max = d; at = i; } }
    if (max <= eps) return [list[0], list[list.length - 1]];
    return [...dp(list.slice(0, at + 1)).slice(0, -1), ...dp(list.slice(at))];
  };
  // Split the loop at its two furthest-apart points so both halves are open lines.
  let far = 0, fd = 0;
  for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]); if (d > fd) { fd = d; far = i; } }
  const a = dp(pts.slice(0, far + 1)), b = dp([...pts.slice(far), pts[0]]);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

// Signed volume: negative means the faces point inward, so the whole mesh is turned the right way out.
function outward(mesh) {
  let v = 0;
  for (const f of mesh.faces) for (const t of mesh.triangulate(f)) {
    const [a, b, c] = t.map(i => mesh.verts[f.v[i]]);
    v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  if (v < 0) for (const f of mesh.faces) f.v.reverse();
  return mesh;
}

// A flat outline pushed out to `depth`, its edges chamfered by `bevel` (0 for square edges).
export function extrudeOutline(points, { depth = .1, bevel = .02, color = 'stone' } = {}) {
  const pts = ccw(points);
  const shape = new THREE.Shape(pts.map(p => new THREE.Vector2(p[0], p[1])));
  const b = Math.min(bevel, depth / 2 - 1e-3);
  const g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(1e-3, depth - 2 * Math.max(0, b)), bevelEnabled: b > 0, bevelThickness: b, bevelSize: b, bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, -(depth - 2 * Math.max(0, b)) / 2);
  return outward(PolyMesh.fromGeometry(g, () => color));
}

// A profile of [radius, height] points spun round the vertical axis in `sides` steps. Its ends close on the axis.
export function lathe(points, { sides = 8, color = 'stone' } = {}) {
  let pts = points.map(p => [Math.max(0, p[0]), p[1]]);
  if (pts[0][0] > 1e-4) pts = [[0, pts[0][1]], ...pts];
  if (pts.at(-1)[0] > 1e-4) pts = [...pts, [0, pts.at(-1)[1]]];
  const g = new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(p[0], p[1])), Math.max(3, sides));
  return outward(PolyMesh.fromGeometry(g, () => color).weld());
}

const insidePoly = (x, y, pts) => {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const nearestOnPoly = (x, y, pts) => {
  let best = [x, y], bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0;
    const p = [a[0] + t * dx, a[1] + t * dy], d = Math.hypot(p[0] - x, p[1] - y);
    if (d < bd) { bd = d; best = p; }
  }
  return [best, bd];
};

const nearestOnLoops = (x, y, loops) => {
  let best = null, bd = Infinity;
  for (const l of loops) { const [p, d] = nearestOnPoly(x, y, l); if (d < bd) { bd = d; best = p; } }
  return [best, bd];
};
const rimKey = p => p.map(n => n.toFixed(5)).join(',');

// An outline blown up into a rounded solid, thick where it is wide and thin where it is narrow (each point's height
// follows a circle of the local half-width), on a grid of `res` cells across. Dense: Reduce it to the budget after.
// holes: loops cut out of it (a ring's middle). profile({ x, y, rim, r, d, rimH }) → [front z, back z] shapes it some
// other way (flat, or carved by a side view); the result's rimKeys mark the vertices on the outline.
export function inflate(points, { puff = .8, res = 56, color = 'stone', colorAt = null, holes = [], profile = null } = {}) {
  const pts = ccw(points), loops = [pts, ...holes];
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const cell = Math.max(x1 - x0, y1 - y0) / res, nx = Math.ceil((x1 - x0) / cell) + 2, ny = Math.ceil((y1 - y0) / cell) + 2;
  const gx = i => x0 - cell + i * cell, gy = j => y0 - cell + j * cell, at = (i, j) => j * (nx + 1) + i;
  const inside = [], dist = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const x = gx(i), y = gy(j), inn = insidePoly(x, y, pts) && !holes.some(h => insidePoly(x, y, h));
    inside.push(inn);
    dist.push(inn ? nearestOnLoops(x, y, loops)[1] : 0);
  }
  // The local half-width: the deepest point within reach (a stand-in for the distance to the outline's spine).
  const reach = dist.map((d, k) => {
    if (!inside[k]) return 0;
    const i = k % (nx + 1), j = Math.floor(k / (nx + 1)), w = Math.min(10, Math.ceil(2 * d / cell) + 1);
    let r = d;
    for (let b = Math.max(0, j - w); b <= Math.min(ny, j + w); b++) for (let a = Math.max(0, i - w); a <= Math.min(nx, i + w); a++) r = Math.max(r, dist[at(a, b)]);
    return r;
  });
  const tris = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)], inn = c.map(k => inside[k]), n = inn.filter(Boolean).length;
    if (n === 4) { tris.push([c[0], c[1], c[2]], [c[0], c[2], c[3]]); }
    else if (n === 3) { const out = inn.indexOf(false); const t = [0, 1, 2, 3].filter(k => k !== out).map(k => c[k]); tris.push(t); }
  }
  const he = new Set(tris.flatMap(t => t.map((a, i) => `${a},${t[(i + 1) % 3]}`)));
  const rim = new Set();
  for (const t of tris) t.forEach((a, i) => { const b = t[(i + 1) % 3]; if (!he.has(`${b},${a}`)) { rim.add(a); rim.add(b); } });
  // The rim sits on the outline with a narrow edge band (rimH) between the top and bottom surfaces, so every edge is
  // shared by exactly two faces even where the outline is only a cell or two wide.
  const rimH = puff * cell * .35, verts = [], top = new Map(), bottom = new Map(), rimKeys = new Set();
  for (const t of tris) for (const k of t) {
    if (top.has(k)) continue;
    let x = gx(k % (nx + 1)), y = gy(Math.floor(k / (nx + 1))), zt, zb;
    const onRim = rim.has(k);
    if (onRim) [[x, y]] = nearestOnLoops(x, y, loops);
    if (profile) {
      [zt, zb] = profile({ x, y, rim: onRim, r: reach[k], d: dist[k], rimH });
      if (zt - zb < 1e-4) { const m = (zt + zb) / 2; zt = m + 5e-5; zb = m - 5e-5; }
    } else if (onRim) { zt = rimH; zb = -rimH; }
    else { const r = Math.max(reach[k], 1e-6), s = Math.min(1, dist[k] / r), h = Math.max(rimH * 1.5, puff * r * Math.sqrt(s * (2 - s))); zt = h; zb = -h; }
    top.set(k, verts.length); verts.push([x, y, zt]);
    bottom.set(k, verts.length); verts.push([x, y, zb]);
    if (onRim) { rimKeys.add(rimKey([x, y, zt])); rimKeys.add(rimKey([x, y, zb])); }
  }
  const faces = [], centre = t => [t.reduce((s, k) => s + gx(k % (nx + 1)), 0) / 3, t.reduce((s, k) => s + gy(Math.floor(k / (nx + 1))), 0) / 3];
  for (const t of tris) {
    const [a, b, c] = t, col = colorAt ? colorAt(...centre(t)) : color;
    faces.push({ v: t.map(k => top.get(k)), c: col, s: 0 });
    faces.push({ v: [c, b, a].map(k => bottom.get(k)), c: col, s: 0 });
    t.forEach((p, i) => {
      const q = t[(i + 1) % 3];
      if (!he.has(`${q},${p}`)) faces.push({ v: [top.get(q), top.get(p), bottom.get(p), bottom.get(q)], c: col, s: 0 });
    });
  }
  const out = outward(new PolyMesh(verts, faces).compact());
  out.rimH = rimH;
  out.rimKeys = rimKeys;
  return out;
}

// Every outline in an alpha field (marching squares at `level`), as loops of [x, y] in pixels, biggest first.
export function contours(alpha, w, h, level = 127.5) {
  const A = (x, y) => (x < 0 || y < 0 || x >= w || y >= h) ? 0 : alpha[y * w + x];
  const segs = new Map(), key = p => `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
  const edge = (x0, y0, x1, y1) => { const a = A(x0, y0), b = A(x1, y1), t = (level - a) / ((b - a) || 1); return [x0 + (x1 - x0) * t + .5, y0 + (y1 - y0) * t + .5]; };
  for (let y = -1; y < h; y++) for (let x = -1; x < w; x++) {
    const tl = A(x, y) >= level, tr = A(x + 1, y) >= level, br = A(x + 1, y + 1) >= level, bl = A(x, y + 1) >= level;
    const code = (tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0);
    if (!code || code === 15) continue;
    const T = () => edge(x, y, x + 1, y), R = () => edge(x + 1, y, x + 1, y + 1), B = () => edge(x, y + 1, x + 1, y + 1), L = () => edge(x, y, x, y + 1);
    // Segments run with the inside on their left, so the chained loops come out counter-clockwise in pixel space.
    const table = { 1: [[L, B]], 2: [[B, R]], 3: [[L, R]], 4: [[R, T]], 5: [[L, T], [R, B]], 6: [[B, T]], 7: [[L, T]], 8: [[T, L]], 9: [[T, B]], 10: [[T, R], [B, L]], 11: [[T, R]], 12: [[R, L]], 13: [[R, B]], 14: [[B, L]] };
    for (const [p, q] of table[code]) { const a = p(), b = q(); segs.set(key(a), { a, b }); }
  }
  const loops = [], used = new Set();
  for (const [k, s] of segs) {
    if (used.has(k)) continue;
    const loop = [];
    let cur = k;
    while (cur && !used.has(cur)) { used.add(cur); const sg = segs.get(cur); loop.push(sg.a); cur = key(sg.b); if (!segs.has(cur)) break; }
    if (loop.length > 2) loops.push(loop);
  }
  return loops.sort((p, q) => Math.abs(area(q)) - Math.abs(area(p)));
}

const toLin = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
const toByte = v => { v = Math.max(0, Math.min(1, v)); return Math.round(255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055)); };
export const hexOf = col => '#' + col.map(v => toByte(v).toString(16).padStart(2, '0')).join('');
// A colour kept as it is (a free-colour model), rounded to steps of 8 so near-identical pixels are one colour.
const exactHex = hex => '#' + [1, 3, 5].map(i => Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) / 8) * 8).toString(16).padStart(2, '0')).join('');

// Fewest colours: while there are more than `max`, the colour covering the least area becomes its nearest neighbour.
export function limitColours(mesh, max = 10, tier = 'bronze') {
  const m = mesh.clone(), area = new Map();
  m.faces.forEach((f, i) => { const n = m.triangulate(f).length; area.set(f.c, (area.get(f.c) || 0) + n); });
  // Hundreds of colours (a textured 3D file): near ones are grouped first, each into the biggest of its group, so the
  // one-at-a-time merging below has few left to do.
  if (area.size > 200) {
    const group = k => { const h = paintHex(k, tier); return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) >> 5).join(); }, biggest = new Map();
    for (const [k, a] of area) { const g = group(k); if (!biggest.has(g) || area.get(biggest.get(g)) < a) biggest.set(g, k); }
    for (const f of m.faces) f.c = biggest.get(group(f.c));
    area.clear();
    m.faces.forEach(f => area.set(f.c, (area.get(f.c) || 0) + m.triangulate(f).length));
  }
  while (area.size > max) {
    const [least] = [...area.entries()].sort((x, y) => x[1] - y[1])[0];
    let into = null, d = Infinity;
    for (const k of area.keys()) if (k !== least) { const e = colorDistance(paintHex(least, tier), paintHex(k, tier)); if (e < d) { d = e; into = k; } }
    for (const f of m.faces) if (f.c === least) f.c = into;
    area.set(into, area.get(into) + area.get(least));
    area.delete(least);
  }
  return m;
}

// The colour of a square image round a point, in linear light, framed -1..1 across it. skipDark leaves out a painted
// dark outline (the game's icons have one); see-through pixels never count.
export function imageSampler(img, { skipDark = true } = {}) {
  const { data, width: w, height: h } = img, lum = (r, g, b) => .299 * r + .587 * g + .114 * b;
  return (mx, my) => {
    const cx = Math.round(mx * w / 2 + w / 2 - .5), cy = Math.round(h / 2 - my * h / 2 - .5);
    let rr = 0, g = 0, b = 0, n = 0;
    for (let rad = 1; rad <= 4 && !n; rad++) for (let y = cy - rad; y <= cy + rad; y++) for (let x = cx - rad; x <= cx + rad; x++) {
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const i = (y * w + x) * 4;
      if (data[i + 3] < 200 || (skipDark && lum(data[i], data[i + 1], data[i + 2]) < 34)) continue;
      rr += toLin(data[i]); g += toLin(data[i + 1]); b += toLin(data[i + 2]); n++;
    }
    // Nothing usable near (a dark-only picture): take the pixel itself.
    if (!n && skipDark) return imageSampler(img, { skipDark: false })(mx, my);
    return n ? [rr / n, g / n, b / n] : [.02, .02, .02];
  };
}

// Each face of a mesh seen from the front takes the picture's colour under it. The picture has its lighting painted
// in, so with shadeAt (how much light the renderer puts on each point, from build.js shadingFor) the colour is divided
// by that light: rendered again, it looks as it did. With a side picture, faces turned more to the side than to the
// front take its colour at (z, y) instead. palette: snap to the palette (tier metals preferred); false keeps colours.
export function colourFaces(mesh, { front, side = null, sideFlip = false, shadeAt = null, palette = true, tier = null, skipDark = true, maxColours = 12 } = {}) {
  const key = hex => palette ? snapColor(hex, tier) : exactHex(hex), out = mesh.clone();
  faceAlbedo(out, { front, side, sideFlip, shadeAt, skipDark }).forEach((col, i) => { out.faces[i].c = key(hexOf(col)); });
  return limitColours(out, maxColours, tier || 'bronze');
}
// Each face's colour from the picture under it (linear [r, g, b]), with the painted light divided out (shadeAt), or
// from the side picture for faces turned to the side (see colourFaces).
export function faceAlbedo(mesh, { front, side = null, sideFlip = false, shadeAt = null, skipDark = true } = {}) {
  const sf = imageSampler(front, { skipDark }), ss = side ? imageSampler(side, { skipDark }) : null;
  const light = (x, y) => shadeAt ? shadeAt(x, y).d : [1, 1, 1];
  // Side colours are lit as a typical front face is.
  let sideLight = [1, 1, 1];
  if (ss && shadeAt) {
    const ls = mesh.faces.map((f, i) => mesh.faceNormal(i)[2] > .5 ? light(...mesh.faceCenter(i)) : null).filter(Boolean);
    if (ls.length) sideLight = [0, 1, 2].map(k => ls.map(l => l[k]).sort((a, b) => a - b)[ls.length >> 1]);
  }
  return mesh.faces.map((f, i) => {
    const c = mesh.faceCenter(i), n = mesh.faceNormal(i), pts = [c, ...f.v.map(v => mesh.verts[v].map((x, k) => (x + c[k] * 2) / 3))];
    const useSide = ss && Math.abs(n[0]) > Math.abs(n[2]) + .1;
    let col = [0, 0, 0];
    for (const p of pts) {
      const px = useSide ? ss(sideFlip ? -p[2] : p[2], p[1]) : sf(p[0], p[1]), l = useSide ? sideLight : light(p[0], p[1]);
      col = col.map((v, k) => v + px[k] / Math.max(.06, l[k]) / pts.length);
    }
    return col;
  });
}

// Evens out a puffed solid's height (z only, the rim held) so its reduction gives even facets, not the steps of the
// height map; keeps the tallest point as tall as it was.
function smoothHeights(mesh, passes, held) {
  if (!passes) return;
  const n = mesh.verts.length, nb = Array.from({ length: n }, () => new Set());
  for (const f of mesh.faces) f.v.forEach((a, i) => { const b = f.v[(i + 1) % f.v.length]; nb[a].add(b); nb[b].add(a); });
  const fixed = mesh.verts.map(p => held(p)), top = Math.max(...mesh.verts.map(p => Math.abs(p[2])));
  for (let k = 0; k < passes; k++) {
    const z = mesh.verts.map((p, i) => {
      if (fixed[i] || !nb[i].size) return p[2];
      let s = 0;
      for (const j of nb[i]) s += mesh.verts[j][2];
      return p[2] * .3 + s / nb[i].size * .7;
    });
    z.forEach((v, i) => { mesh.verts[i][2] = v; });
  }
  const now = Math.max(...mesh.verts.map(p => Math.abs(p[2])));
  if (now > 1e-6) for (let i = 0; i < n; i++) if (!fixed[i]) mesh.verts[i][2] *= top / now;
}

// The see-through edge of a square image as outline pieces (each { outer, holes }), framed -1..1, biggest first.
// outline: how far in to trace (px), for art with a painted outline the render will add back (camera.outline).
export function imagePieces(img, { outline = 0, straight = .4 } = {}) {
  const { data, width: w, height: h } = img;
  const alpha = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) alpha[i] = data[i * 4 + 3];
  const field = new Float32Array(w * h), r = Math.ceil(outline);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = alpha[y * w + x];
    for (let b = -r; b <= r && m; b++) for (let a = -r; a <= r; a++) {
      if (a * a + b * b > outline * outline) continue;
      const xx = x + a, yy = y + b;
      m = Math.min(m, xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : alpha[yy * w + xx]);
    }
    field[y * w + x] = m;
  }
  const loops = contours(field, w, h);
  if (!loops.length) throw new Error('Nothing to trace: the image is empty.');
  const toFrame = l => simplifyOutline(l, straight).map(p => [(p[0] - w / 2) / (w / 2), (h / 2 - p[1]) / (h / 2)]);
  // Pieces are wound one way, holes the other; specks are left out.
  const sign = Math.sign(area(loops[0]));
  const pieces = loops.filter(l => Math.sign(area(l)) === sign && Math.abs(area(l)) >= 12).map(l => ({ outer: toFrame(l), holes: [] }));
  for (const l of loops.filter(l => Math.sign(area(l)) !== sign && Math.abs(area(l)) >= 12)) {
    const hole = toFrame(l), [x, y] = hole[0];
    const owner = [...pieces].reverse().find(p => insidePoly(x, y, p.outer));
    if (owner && hole.length > 2) owner.holes.push(hole);
  }
  return pieces;
}

// Each pixel row's extent in a square image, framed -1..1: [{ y, l, r }] top to bottom, rows with nothing left out.
export function imageRows(img, level = 128) {
  const { data, width: w, height: h } = img, rows = [];
  for (let j = 0; j < h; j++) {
    let l = -1, r = -1;
    for (let i = 0; i < w; i++) if (data[(j * w + i) * 4 + 3] >= level) { if (l < 0) l = i; r = i; }
    if (l >= 0) rows.push({ j, y: (h / 2 - j - .5) / (h / 2), l: (l - w / 2) / (w / 2), r: (r + 1 - w / 2) / (w / 2) });
  }
  return rows;
}
// A side picture's depth at a height: [front z, back z], from its nearest row. flip: the picture faces left.
function sideDepth(side, flip) {
  const rows = imageRows(side);
  if (!rows.length) throw new Error('The side picture is empty.');
  return y => {
    let best = rows[0];
    for (const r of rows) if (Math.abs(r.y - y) < Math.abs(best.y - y)) best = r;
    return flip ? [-best.l, -best.r] : [best.r, best.l];
  };
}

// An image traced into a model, framed as it is in the image (x and y run -1 to 1 across it). The see-through edge,
// less its painted outline, is the shape: blown up round ('round'), cut out flat with a chamfer ('flat', `depth`
// thick), sloped up from the edge into crisp facets that meet in a ridge ('facet': `puff` is the slope, `depth` the
// most thickness, like a blade or a cut gem), or carved by a side picture ('hull': front and side outlines both hold).
// straight: how far (px) the outline may stray to stay straight. The dense solid is made low poly by lowPoly(): the
// picture's colours, light taken out, sorted into `maxColours` clean regions, reduced to `budget` triangles.
export function traceImage(img, { puff = .28, res = 64, budget = 300, tier = null, outline = 0, shading = null, maxColours = 12, profile = 'round', depth = .2, side = null, sideFlip = false, skipDark = true, palette = true, straight = .8, lightWeight = .5, smooth = null, lowpoly = {} } = {}) {
  const pieces = imagePieces(img, { outline, straight });
  const outlinePts = pieces[0].outer;
  const depthAt = profile === 'hull' && side ? sideDepth(side, sideFlip) : null;
  const shape = profile === 'flat' ? ({ rim }) => { const h = depth / 2 * (rim ? .6 : 1); return [h, -h]; }
    : profile === 'facet' ? ({ rim, d, rimH }) => { const h = rim ? rimH : Math.max(rimH, Math.min(depth / 2, puff * d)); return [h, -h]; }
    : depthAt ? ({ y }) => depthAt(y) : null;
  const size = pts => { const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]); return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)); };
  const rimKeys = new Set();
  let dense = new PolyMesh();
  for (const piece of pieces) {
    const part = inflate(piece.outer, { puff, holes: piece.holes, profile: shape, res: Math.max(10, Math.round(res * size(piece.outer) / size(outlinePts))), color: 'stone' });
    for (const k of part.rimKeys) rimKeys.add(k);
    dense = dense.append(part);
  }
  // Rim quads are split so every face is a triangle.
  dense = new PolyMesh(dense.verts, dense.faces.flatMap(f => dense.triangulate(f).map(t => ({ v: t.map(i => f.v[i]), c: f.c, s: 0 }))));
  smoothHeights(dense, smooth ?? (profile === 'round' ? 10 : 0), p => rimKeys.has(rimKey(p)));
  const rgb = faceAlbedo(dense, { front: img, side: depthAt ? side : null, sideFlip, shadeAt: shading ? shading(dense) : null, skipDark });
  let mesh = lowPoly(dense, { budget, colours: maxColours, palette, tier, lightWeight, albedo: i => rgb[i], pin: p => rimKeys.has(rimKey(p)), featureAngle: profile === 'round' ? 0 : 30, ...lowpoly });
  // The reduction can place a vertex a little past a flat face where the face meets the chamfer.
  if (profile === 'flat' || profile === 'facet') for (const v of mesh.verts) v[2] = Math.max(-depth / 2, Math.min(depth / 2, v[2]));
  return { mesh, outline: outlinePts, pieces: pieces.length };
}
