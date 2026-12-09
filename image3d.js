// Turning any picture into a model: taking its background off, framing it in a square, lining a side view up with a
// front view, and spinning a picture round (or between a front and side view) into a solid. No DOM: images are
// { data, width, height } (RGBA bytes), so the tests run it in Node. Tracing an outline is traceImage() in sketch.js.
import { PolyMesh } from './mesh.js';
import { simplifyOutline, imageRows, faceAlbedo } from './sketch.js';
import { lowPoly } from './lowpoly.js';

const blank = (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height });

// How many of the pixels are see-through: a picture that already has a cut-out keeps it.
export function seeThrough(img) {
  let n = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] < 128) n++;
  return n / (img.width * img.height);
}

// The background made see-through: the colour round the edge of the picture and everything joined to the edge that
// is within `tolerance` of it (0-255, as a distance between colours). holes: also every other pixel of that colour
// (the inside of a ring). A picture that already has a cut-out is left as it is.
export function removeBackground(img, { tolerance = 40, holes = false } = {}) {
  const { width: w, height: h, data } = img, out = { data: new Uint8ClampedArray(data), width: w, height: h };
  if (seeThrough(img) > .01) return out;
  const edge = [];
  for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) edge.push(y * w, y * w + w - 1);
  // The background colour: the middle of the edge's colours, channel by channel.
  const bg = [0, 1, 2].map(k => edge.map(i => data[i * 4 + k]).sort((a, b) => a - b)[edge.length >> 1]);
  const near = i => Math.hypot(data[i * 4] - bg[0], data[i * 4 + 1] - bg[1], data[i * 4 + 2] - bg[2]) <= tolerance;
  const gone = new Uint8Array(w * h), stack = edge.filter(near);
  for (const i of stack) gone[i] = 1;
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i - x) / w;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy, j = yy * w + xx;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h || gone[j] || !near(j)) continue;
      gone[j] = 1;
      stack.push(j);
    }
  }
  if (holes) for (let i = 0; i < w * h; i++) if (near(i)) gone[i] = 1;
  for (let i = 0; i < w * h; i++) if (gone[i]) out.data[i * 4 + 3] = 0;
  // A pixel left alone beside the background (an anti-aliased edge) fades by how close to it its colour is.
  for (let i = 0; i < w * h; i++) {
    if (gone[i]) continue;
    const x = i % w, y = (i - x) / w;
    if (!(x > 0 && gone[i - 1] || x < w - 1 && gone[i + 1] || y > 0 && gone[i - w] || y < h - 1 && gone[i + w])) continue;
    const d = Math.hypot(data[i * 4] - bg[0], data[i * 4 + 1] - bg[1], data[i * 4 + 2] - bg[2]);
    if (d < tolerance * 2) out.data[i * 4 + 3] = Math.round(data[i * 4 + 3] * Math.min(1, (d - tolerance) / tolerance + .35));
  }
  return out;
}

// The box round what isn't see-through, in pixels [x0, y0, x1, y1) (null for an empty picture).
export function contentBox(img, level = 128) {
  const { width: w, height: h, data } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] >= level) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}

// Bilinear, with colours weighted by how solid they are so see-through pixels don't darken the edge.
function sampleAt(img, x, y) {
  const { width: w, height: h, data } = img;
  const x0 = Math.floor(x - .5), y0 = Math.floor(y - .5), fx = x - .5 - x0, fy = y - .5 - y0, out = [0, 0, 0, 0];
  for (const [dx, dy, wt] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
    const xx = Math.min(w - 1, Math.max(0, x0 + dx)), yy = Math.min(h - 1, Math.max(0, y0 + dy)), i = (yy * w + xx) * 4, a = data[i + 3] / 255 * wt;
    out[0] += data[i] * a; out[1] += data[i + 1] * a; out[2] += data[i + 2] * a; out[3] += a;
  }
  return out[3] > 1e-6 ? [out[0] / out[3], out[1] / out[3], out[2] / out[3], out[3] * 255] : [0, 0, 0, 0];
}
// The picture in a size×size square: with crop, what isn't see-through is centred and fills it but for a margin (a
// share of the square); without, the whole picture is fitted in as it is (a game icon keeps its framing).
// box: the source box to fit (defaults to the content, or the whole picture).
export function fitSquare(img, size = 128, { crop = true, margin = .06, box = null, place = null } = {}) {
  const b = box || (crop && contentBox(img)) || [0, 0, img.width, img.height];
  const bw = b[2] - b[0], bh = b[3] - b[1];
  // place: where it goes in the square, [x0, y0, x1, y1] in pixels (a side view put at the front view's height).
  const p = place || (() => { const s = size * (1 - 2 * (crop ? margin : 0)) / Math.max(bw, bh); return [size / 2 - bw * s / 2, size / 2 - bh * s / 2, size / 2 + bw * s / 2, size / 2 + bh * s / 2]; })();
  const sx = bw / (p[2] - p[0]), sy = bh / (p[3] - p[1]), out = blank(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = b[0] + (x + .5 - p[0]) * sx, v = b[1] + (y + .5 - p[1]) * sy;
    if (u < b[0] || v < b[1] || u > b[2] || v > b[3]) continue;
    const c = sampleAt(img, u, v), i = (y * size + x) * 4;
    out.data[i] = c[0]; out.data[i + 1] = c[1]; out.data[i + 2] = c[2]; out.data[i + 3] = c[3];
  }
  return out;
}

// A side view lined up with a front view already in its square: the side's content as tall as the front's and at the
// same height, centred across (its width becomes the model's depth, front to back).
export function fitSide(side, front, size = front.width) {
  const fb = contentBox(front), sb = contentBox(side);
  if (!fb || !sb) throw new Error(fb ? 'The side picture is empty.' : 'The front picture is empty.');
  const h = fb[3] - fb[1], w = (sb[2] - sb[0]) * h / (sb[3] - sb[1]);
  return fitSquare(side, size, { box: sb, place: [size / 2 - w / 2, fb[1], size / 2 + w / 2, fb[3]] });
}

// Douglas-Peucker on an open line of points with any number of coordinates.
function simplifyLine(pts, eps) {
  if (pts.length < 3) return pts;
  const dist = (p, a, b) => {
    const ab = b.map((x, k) => x - a[k]), l = ab.reduce((s, x) => s + x * x, 0);
    const t = l ? Math.max(0, Math.min(1, p.reduce((s, x, k) => s + (x - a[k]) * ab[k], 0) / l)) : 0;
    return Math.hypot(...p.map((x, k) => x - a[k] - t * ab[k]));
  };
  let max = 0, at = 0;
  for (let i = 1; i < pts.length - 1; i++) { const d = dist(pts[i], pts[0], pts.at(-1)); if (d > max) { max = d; at = i; } }
  if (max <= eps) return [pts[0], pts.at(-1)];
  return [...simplifyLine(pts.slice(0, at + 1), eps).slice(0, -1), ...simplifyLine(pts.slice(at), eps)];
}

// A picture spun round into a solid (a potion, a pillar, a helm): each row of it is a ring as wide as the picture is
// there, centred where it is. With a side picture each ring is an oval, as wide as the front and as deep as the side
// at that height: a front and side view made into one rounded solid. Rings are kept where the outline bends (detail:
// how far a ring may stray before one is added), with `sides` corners each. Coloured like a traced picture.
export function spinImage(front, { side = null, sideFlip = false, sides = 8, detail = .015, budget = 300, tier = null, shading = null, palette = true, maxColours = 12, skipDark = true, lightWeight = .5, lowpoly = {} } = {}) {
  const fr = imageRows(front);
  if (fr.length < 2) throw new Error('Nothing to spin: the picture is empty.');
  const sr = side ? imageRows(side) : null;
  if (sr && !sr.length) throw new Error('The side picture is empty.');
  const nearestSide = y => sr.reduce((b, r) => Math.abs(r.y - y) < Math.abs(b.y - y) ? r : b, sr[0]);
  const px = 2 / front.height;
  // [y, centre x, radius x, centre z, radius z] for every row; the ends move out half a pixel to the picture's edge.
  let line = fr.map(r => {
    const cx = (r.l + r.r) / 2, rx = (r.r - r.l) / 2;
    if (!sr) return [r.y, cx, rx, 0, rx];
    const s = nearestSide(r.y), a = sideFlip ? -s.r : s.l, b = sideFlip ? -s.l : s.r;
    return [r.y, cx, rx, (a + b) / 2, (b - a) / 2];
  });
  line[0][0] += px / 2; line.at(-1)[0] -= px / 2;
  line = simplifyLine(line, Math.max(.002, detail));
  const pinch = px * 1.2, verts = [], rings = [];
  // Start half a corner round, so a flat side faces the front.
  const turn = Math.PI / sides;
  for (const [y, cx, rx, cz, rz] of line) {
    if (rx < pinch && rz < pinch) { rings.push({ apex: verts.length }); verts.push([cx, y, cz]); continue; }
    const ring = [];
    for (let j = 0; j < sides; j++) { const a = j / sides * Math.PI * 2 + turn; ring.push(verts.length); verts.push([cx + rx * Math.sin(a), y, cz + rz * Math.cos(a)]); }
    rings.push({ ring });
  }
  const faces = [];
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i], b = rings[i + 1];
    if (a.ring && b.ring) for (let j = 0; j < sides; j++) { const k = (j + 1) % sides; faces.push({ v: [a.ring[j], a.ring[k], b.ring[k], b.ring[j]], c: 'stone', s: 0 }); }
    else if (a.ring) for (let j = 0; j < sides; j++) faces.push({ v: [a.ring[j], a.ring[(j + 1) % sides], b.apex], c: 'stone', s: 0 });
    else if (b.ring) for (let j = 0; j < sides; j++) faces.push({ v: [a.apex, b.ring[(j + 1) % sides], b.ring[j]], c: 'stone', s: 0 });
  }
  // Flat caps on ends that are still open.
  if (rings[0].ring) faces.push({ v: [...rings[0].ring].reverse(), c: 'stone', s: 0 });
  if (rings.at(-1).ring) faces.push({ v: [...rings.at(-1).ring], c: 'stone', s: 0 });
  // Rings run top to bottom, so the faces point in: turn them out.
  let mesh = new PolyMesh(verts, faces.map(f => ({ ...f, v: [...f.v].reverse() }))).compact();
  if (volume(mesh) < 0) for (const f of mesh.faces) f.v.reverse();
  // Triangles only, so each takes the colour under it; then made low poly like a traced picture.
  mesh = new PolyMesh(mesh.verts, mesh.faces.flatMap(f => mesh.triangulate(f).map(t => ({ v: t.map(i => f.v[i]), c: 'stone', s: 0 }))));
  const rgb = faceAlbedo(mesh, { front, side, sideFlip, shadeAt: shading ? shading(mesh) : null, skipDark });
  return { mesh: lowPoly(mesh, { budget, colours: maxColours, palette, tier, lightWeight, albedo: i => rgb[i], featureAngle: 30, ...lowpoly }), rings: rings.length };
}

// A square picture turned a quarter round, anticlockwise: what lies across it then stands up, so spinImage can turn it
// round its long middle (a fish, a log, a sword lying down). Its mesh is turned back with turnBack().
export function turnPicture(img) {
  const n = img.width, out = blank(n, n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const from = (i * n + (n - 1 - j)) * 4, to = (j * n + i) * 4;
    for (let k = 0; k < 4; k++) out.data[to + k] = img.data[from + k];
  }
  return out;
}
export const turnBack = mesh => new PolyMesh(mesh.verts.map(([x, y, z]) => [y, -x, z]), mesh.faces.map(f => ({ ...f, v: [...f.v] })));

function volume(mesh) {
  let v = 0;
  for (const f of mesh.faces) for (const t of mesh.triangulate(f)) {
    const [a, b, c] = t.map(i => mesh.verts[f.v[i]]);
    v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return v;
}

export { simplifyOutline };
