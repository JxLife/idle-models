// A polygon mesh for low-poly modelling: vertices, and faces that are loops of vertex ids with a palette colour (c) and
// flat or smooth shading (s). Adjacency is a half-edge map built on demand (halfEdges()). Every operation returns a new
// mesh and is deterministic, so a model is a list of steps replayed from the start (model.js). No DOM.
import * as THREE from 'three';
import { paintHex, isShiny } from './style.js';

const EPS = 1e-6;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a); return l > EPS ? mul(a, 1 / l) : [0, 0, 0]; };
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const round = v => v.map(n => Math.round(n * 1e5) / 1e5);
const ekey = (a, b) => `${a},${b}`;

export class PolyMesh {
  constructor(verts = [], faces = []) {
    this.verts = verts;
    this.faces = faces;
  }
  clone() { return new PolyMesh(this.verts.map(v => [...v]), this.faces.map(f => ({ ...f, v: [...f.v] }))); }
  triCount() { return this.faces.reduce((n, f) => n + Math.max(0, f.v.length - 2), 0); }

  // ── Building ─────────────────────────────────────────────────────────
  // From a three.js geometry: welds matching positions, one triangle face per triangle, colour from its group's
  // material (colorOf(materialIndex)), then joins flat neighbours of one colour into polygons.
  static fromGeometry(geometry, colorOf = () => 'stone', merge = true) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    const pos = g.attributes.position, verts = [], map = new Map(), id = [];
    for (let i = 0; i < pos.count; i++) {
      const p = round([pos.getX(i), pos.getY(i), pos.getZ(i)]), k = p.join(',');
      if (!map.has(k)) { map.set(k, verts.length); verts.push(p); }
      id.push(map.get(k));
    }
    const groupOf = i => { for (const gr of g.groups) if (i >= gr.start && i < gr.start + gr.count) return gr.materialIndex; return 0; };
    const faces = [];
    for (let i = 0; i + 2 < pos.count; i += 3) {
      const v = [id[i], id[i + 1], id[i + 2]];
      if (new Set(v).size === 3) faces.push({ v, c: colorOf(groupOf(i)), s: 0 });
    }
    const m = new PolyMesh(verts, faces).compact();
    return merge ? m.mergeCoplanar() : m;
  }

  append(other) {
    const o = this.verts.length, m = this.clone();
    m.verts.push(...other.verts.map(v => [...v]));
    m.faces.push(...other.faces.map(f => ({ ...f, v: f.v.map(i => i + o) })));
    return m;
  }

  transform(matrix, verts = null) {
    const m = this.clone(), e = new THREE.Matrix4().fromArray(matrix), v = new THREE.Vector3();
    for (const i of verts || m.verts.keys()) m.verts[i] = round(v.set(...m.verts[i]).applyMatrix4(e).toArray());
    if (e.determinant() < 0 && !verts) for (const f of m.faces) f.v.reverse();
    return m;
  }

  // Drops vertices no face uses and faces that collapsed to fewer than 3 distinct corners.
  compact() {
    const faces = [];
    for (const f of this.faces) {
      const v = f.v.filter((x, i) => x !== f.v[(i + 1) % f.v.length]);
      if (new Set(v).size >= 3) faces.push({ ...f, v });
    }
    const used = new Map(), verts = [];
    for (const f of faces) for (const i of f.v) if (!used.has(i)) { used.set(i, verts.length); verts.push([...this.verts[i]]); }
    return new PolyMesh(verts, faces.map(f => ({ ...f, v: f.v.map(i => used.get(i)) })));
  }

  // The same mesh whatever order it was built in: vertices sorted by position, faces by their corners. Shapes go
  // through it so a family's base has the same vertex order in every browser and in Node (morph variants rely on it).
  canonical() {
    const order = this.verts.map((v, i) => i).sort((a, b) => { const p = this.verts[a], q = this.verts[b]; return p[0] - q[0] || p[1] - q[1] || p[2] - q[2]; });
    const remap = new Array(order.length);
    order.forEach((old, i) => { remap[old] = i; });
    const faces = this.faces.map(f => {
      const v = f.v.map(i => remap[i]), k = v.indexOf(Math.min(...v));
      return { ...f, v: [...v.slice(k), ...v.slice(0, k)] };
    }).sort((a, b) => { for (let i = 0; i < Math.min(a.v.length, b.v.length); i++) if (a.v[i] !== b.v[i]) return a.v[i] - b.v[i]; return a.v.length - b.v.length; });
    return new PolyMesh(order.map(i => [...this.verts[i]]), faces);
  }

  weld(eps = 1e-4) {
    const m = this.clone(), map = new Map();
    const remap = m.verts.map((p, i) => {
      const k = p.map(n => Math.round(n / eps)).join(',');
      if (!map.has(k)) map.set(k, i);
      return map.get(k);
    });
    for (const f of m.faces) f.v = f.v.map(i => remap[i]);
    return m.compact();
  }

  // Every face turned to wind the same way as its neighbours, then each connected piece turned outward (by its volume
  // round its middle), and faces that repeat another's corners dropped (a double-sided sheet keeps one side). Edges
  // shared by more than two faces aren't crossed. Image-to-3D meshes often come with faces turned inside out.
  orient() {
    const seen = new Set(), F = [];
    for (const f of this.faces) {
      const k = [...f.v].sort((a, b) => a - b).join(',');
      if (!seen.has(k)) { seen.add(k); F.push({ ...f, v: [...f.v] }); }
    }
    const m = new PolyMesh(this.verts.map(v => [...v]), F), edges = new Map(), key = (a, b) => a < b ? ekey(a, b) : ekey(b, a);
    F.forEach((f, fi) => f.v.forEach((a, i) => { const k = key(a, f.v[(i + 1) % f.v.length]); (edges.get(k) || edges.set(k, []).get(k)).push(fi); }));
    const done = new Uint8Array(F.length);
    for (let s = 0; s < F.length; s++) {
      if (done[s]) continue;
      const piece = [s];
      done[s] = 1;
      for (let q = 0; q < piece.length; q++) {
        const f = F[piece[q]];
        f.v.forEach((a, i) => {
          const b = f.v[(i + 1) % f.v.length], list = edges.get(key(a, b));
          if (list.length !== 2) return;
          const o = list[0] === piece[q] ? list[1] : list[0];
          if (done[o]) return;
          const g = F[o], j = g.v.indexOf(a);
          if (g.v[(j + 1) % g.v.length] === b) g.v.reverse();
          done[o] = 1;
          piece.push(o);
        });
      }
      const ids = [...new Set(piece.flatMap(fi => F[fi].v))], c = mul(ids.reduce((t, i) => add(t, m.verts[i]), [0, 0, 0]), 1 / ids.length);
      let vol = 0;
      for (const fi of piece) for (const t of m.triangulate(F[fi])) {
        const [a, b, d] = t.map(k => sub(m.verts[F[fi].v[k]], c));
        vol += dot(a, cross(b, d));
      }
      if (vol < 0) for (const fi of piece) F[fi].v.reverse();
    }
    return m;
  }

  // Stitches T-junctions: where a vertex lies part-way along another face's open edge, that face gets it as a corner,
  // so cuts and welds leave no cracks.
  stitch(eps = 1e-4) {
    let m = this.clone();
    for (let pass = 0; pass < 4; pass++) {
      const open = m.openEdges();
      if (!open.length) break;
      const onOpen = [...new Set(open.flat())];
      let changed = false;
      for (const [a, b] of open) {
        const A = m.verts[a], B = m.verts[b], d = sub(B, A), l2 = dot(d, d);
        if (l2 < eps * eps) continue;
        const inner = onOpen.filter(v => v !== a && v !== b).map(v => {
          const t = dot(sub(m.verts[v], A), d) / l2;
          return t > 1e-4 && t < 1 - 1e-4 && len(sub(m.verts[v], add(A, mul(d, t)))) < eps * 10 ? [t, v] : null;
        }).filter(Boolean).sort((x, y) => x[0] - y[0]).map(x => x[1]);
        if (!inner.length) continue;
        const f = m.faces.find(f => f.v.some((v, i) => v === a && f.v[(i + 1) % f.v.length] === b));
        if (!f) continue;
        const i = f.v.findIndex((v, k) => v === a && f.v[(k + 1) % f.v.length] === b);
        f.v.splice(i + 1, 0, ...inner);
        changed = true;
      }
      if (!changed) break;
    }
    return m;
  }

  // ── Adjacency ────────────────────────────────────────────────────────
  // Every directed edge a→b of every face: he.get('a,b') = { f, i } (face, corner). Its twin is he.get('b,a').
  halfEdges() {
    const he = new Map();
    this.faces.forEach((f, fi) => f.v.forEach((a, i) => {
      const k = ekey(a, f.v[(i + 1) % f.v.length]);
      he.set(k, he.has(k) ? { dup: true } : { f: fi, i });
    }));
    return he;
  }
  edges() {
    const seen = new Set(), out = [];
    for (const f of this.faces) f.v.forEach((a, i) => {
      const b = f.v[(i + 1) % f.v.length], k = a < b ? ekey(a, b) : ekey(b, a);
      if (!seen.has(k)) { seen.add(k); out.push(a < b ? [a, b] : [b, a]); }
    });
    return out;
  }
  // Closed: every directed edge appears once and its reverse appears once (two-manifold, consistently wound).
  isClosed() {
    if (!this.faces.length) return false;
    const he = this.halfEdges();
    for (const [k, h] of he) {
      if (h.dup) return false;
      const [a, b] = k.split(',');
      if (!he.has(ekey(b, a))) return false;
    }
    return true;
  }
  openEdges() {
    const he = this.halfEdges(), out = [];
    for (const k of he.keys()) { const [a, b] = k.split(',').map(Number); if (!he.has(ekey(b, a))) out.push([a, b]); }
    return out;
  }

  faceNormal(f) {
    const v = (typeof f === 'number' ? this.faces[f] : f).v.map(i => this.verts[i]);
    let n = [0, 0, 0];
    for (let i = 0; i < v.length; i++) { const a = v[i], b = v[(i + 1) % v.length]; n = add(n, [(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])]); }
    return norm(n);
  }
  faceCenter(f) {
    const v = (typeof f === 'number' ? this.faces[f] : f).v;
    return mul(v.reduce((s, i) => add(s, this.verts[i]), [0, 0, 0]), 1 / v.length);
  }

  // A face's triangles, as corner indices into f.v (earcut on the face's own plane, so non-convex polygons work).
  // Every triangle keeps the face's winding, judged in that plane: a sliver from corners nearly in a line can't be
  // turned over the way a 3D normal test would.
  triangulate(f) {
    if (f.v.length === 3) return [[0, 1, 2]];
    const n = this.faceNormal(f), u = norm(cross(Math.abs(n[0]) < .9 ? [1, 0, 0] : [0, 1, 0], n)), w = cross(n, u);
    const pts = f.v.map(i => new THREE.Vector2(dot(this.verts[i], u), dot(this.verts[i], w)));
    let tris = THREE.ShapeUtils.triangulateShape(pts, []);
    if (!tris.length) tris = f.v.slice(2).map((_, i) => [0, i + 1, i + 2]);
    // u, w, n is right-handed, so the face's own winding is counter-clockwise here.
    return tris.map(t => {
      const [a, b, c] = t.map(i => pts[i]);
      return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0 ? [t[0], t[2], t[1]] : t;
    });
  }

  // Every face as triangles for the whole mesh: { verts, tris: [{ v, f }] }. A polygon's inside lines never lie on
  // another face's edge or inside line (two flat faces sharing two corners, front and back of a thin part, would
  // otherwise put four triangles on one line): it is tried from each corner, and failing that fanned round a new
  // middle vertex (added to verts).
  triangles() {
    const verts = this.verts, tris = [], key = (a, b) => a < b ? ekey(a, b) : ekey(b, a), taken = new Set();
    this.faces.forEach(f => f.v.forEach((a, i) => taken.add(key(a, f.v[(i + 1) % f.v.length]))));
    let extra = null;
    this.faces.forEach((f, fi) => {
      if (f.v.length === 3) { tris.push({ v: [...f.v], f: fi }); return; }
      let best = null;
      for (let r = 0; r < f.v.length && !best; r++) {
        const rot = [...f.v.slice(r), ...f.v.slice(0, r)], ts = this.triangulate({ ...f, v: rot }).map(t => t.map(k => rot[k]));
        const own = new Set(rot.map((a, i) => key(a, rot[(i + 1) % rot.length])));
        const chords = [...new Set(ts.flatMap(t => t.map((a, i) => key(a, t[(i + 1) % 3]))))].filter(k => !own.has(k));
        if (chords.every(k => !taken.has(k))) { best = ts; chords.forEach(k => taken.add(k)); }
      }
      if (!best) {
        extra ||= verts.map(v => [...v]);
        const c = extra.length;
        extra.push(mul(f.v.reduce((t, i) => add(t, verts[i]), [0, 0, 0]), 1 / f.v.length));
        best = f.v.map((a, i) => [a, f.v[(i + 1) % f.v.length], c]);
      }
      for (const v of best) tris.push({ v, f: fi });
    });
    return { verts: extra || verts, tris };
  }

  // Neighbouring triangle faces of one colour and plane become one polygon when they make a single loop.
  mergeCoplanar(angle = 1e-3) {
    const he = this.halfEdges(), group = new Array(this.faces.length).fill(-1), normals = this.faces.map(f => this.faceNormal(f));
    let groups = 0;
    for (let s = 0; s < this.faces.length; s++) {
      if (group[s] >= 0) continue;
      const stack = [s];
      group[s] = groups;
      while (stack.length) {
        const fi = stack.pop(), f = this.faces[fi];
        f.v.forEach((a, i) => {
          const t = he.get(ekey(f.v[(i + 1) % f.v.length], a));
          if (!t || t.dup || group[t.f] >= 0) return;
          const o = this.faces[t.f];
          if (o.c === f.c && o.s === f.s && 1 - dot(normals[t.f], normals[s]) < angle) { group[t.f] = groups; stack.push(t.f); }
        });
      }
      groups++;
    }
    const out = [];
    for (let g = 0; g < groups; g++) {
      const members = this.faces.filter((_, i) => group[i] === g);
      if (members.length === 1) { out.push({ ...members[0], v: [...members[0].v] }); continue; }
      const loop = boundaryLoop(members);
      if (loop && loop.length >= 3) out.push({ v: loop, c: members[0].c, s: members[0].s });
      else out.push(...members.map(f => ({ ...f, v: [...f.v] })));
    }
    return new PolyMesh(this.verts.map(v => [...v]), out);
  }

  // ── Editing operations ───────────────────────────────────────────────
  // Moves the selected faces out along their normals and joins them back with side walls (a region extrude).
  extrude(faceIds, dist) {
    const sel = new Set(faceIds), m = this.clone(), he = this.halfEdges();
    if (!sel.size) return m;
    const normals = new Map(), dup = new Map();
    for (const fi of sel) for (const v of m.faces[fi].v) normals.set(v, add(normals.get(v) || [0, 0, 0], this.faceNormal(fi)));
    for (const [v, n] of normals) { dup.set(v, m.verts.length); m.verts.push(add(m.verts[v], mul(norm(n), dist))); }
    const sides = [];
    for (const fi of sel) {
      const f = this.faces[fi];
      f.v.forEach((a, i) => {
        const b = f.v[(i + 1) % f.v.length], t = he.get(ekey(b, a));
        if (!t || t.dup || !sel.has(t.f)) sides.push({ v: [a, b, dup.get(b), dup.get(a)], c: f.c, s: f.s });
      });
      m.faces[fi].v = f.v.map(v => dup.get(v));
    }
    m.faces.push(...sides);
    return m;
  }

  // Each selected face shrinks toward its centre by amount (0-1), with a ring of faces around it.
  inset(faceIds, amount) {
    const m = this.clone();
    for (const fi of faceIds) {
      const f = m.faces[fi], c = this.faceCenter(fi), inner = f.v.map(v => { m.verts.push(lerp(m.verts[v], c, amount)); return m.verts.length - 1; });
      f.v.forEach((a, i) => { const j = (i + 1) % f.v.length; m.faces.push({ v: [a, f.v[j], inner[j], inner[i]], c: f.c, s: f.s }); });
      f.v = inner;
    }
    return m;
  }

  // Inset, then push the inner faces out (depth > 0) or in: a bevelled panel, stud or groove.
  bevel(faceIds, amount, depth) {
    const m = this.inset(faceIds, amount);
    return depth ? m.extrude(faceIds, depth) : m;
  }

  // Splits the ring of quads that edge a-b crosses, at t (0-1) along each edge of the ring.
  loopCut(a, b, t = .5) {
    const m = this.clone(), cut = new Map(), done = new Set();
    const he = () => m.halfEdges();
    const point = (x, y, tt = t) => {
      const k = ekey(x, y);
      if (cut.has(k)) return cut.get(k);
      m.verts.push(lerp(m.verts[x], m.verts[y], tt));
      const id = m.verts.length - 1;
      cut.set(k, id);
      cut.set(ekey(y, x), id);
      return id;
    };
    // Splits face fi entered across directed edge x→y (point at t from x), returns the edge to continue across.
    const split = (fi, x, y, tt) => {
      const f = m.faces[fi], i = f.v.findIndex((v, k) => v === x && f.v[(k + 1) % 4] === y);
      if (f.v.length !== 4 || i < 0 || done.has(fi)) return null;
      done.add(fi);
      const [p0, p1, p2, p3] = [0, 1, 2, 3].map(k => f.v[(i + k) % 4]), P = point(p0, p1, tt), Q = point(p3, p2, tt);
      f.v = [p0, P, Q, p3];
      m.faces.push({ v: [P, p1, p2, Q], c: f.c, s: f.s });
      return [p2, p3];
    };
    // Where the ring meets a face that isn't a quad, the new vertex goes into that face's edge (it becomes an n-gon),
    // as Blender does, so no crack is left.
    const insertInto = (fi, x, y, v) => {
      const f = m.faces[fi], i = f.v.findIndex((p, k) => p === x && f.v[(k + 1) % f.v.length] === y);
      if (i >= 0 && !f.v.includes(v)) f.v.splice(i + 1, 0, v);
    };
    const walk = (fi, x, y, tt = t) => {
      let next = split(fi, x, y, tt);
      while (next) {
        const t2 = he().get(ekey(next[1], next[0]));
        if (!t2 || t2.dup) return;
        const n = split(t2.f, next[1], next[0], tt);
        if (!n && !done.has(t2.f)) insertInto(t2.f, next[1], next[0], cut.get(ekey(next[1], next[0])));
        next = n;
      }
    };
    const start = he().get(ekey(a, b)) ? [a, b] : [b, a], h0 = he().get(ekey(...start));
    if (!h0 || h0.dup) return m;
    const P = point(start[0], start[1]);
    // Forward from the face that owns the starting edge…
    if (m.faces[h0.f].v.length === 4) walk(h0.f, start[0], start[1]);
    else insertInto(h0.f, start[0], start[1], P);
    // …and back the other way, from the face across it, entered so its far edge is the starting edge.
    const back = he().get(ekey(start[1], start[0]));
    if (back && !back.dup && !done.has(back.f)) {
      const f = m.faces[back.f];
      // Entered through the starting edge from its other end, so the cut sits at 1 - t from there: the same place.
      if (f.v.length !== 4) insertInto(back.f, start[1], start[0], P);
      else walk(back.f, start[1], start[0], 1 - t);
    }
    return m;
  }

  // Joins the selected vertices into one at their centre.
  merge(vertIds) {
    if (vertIds.length < 2) return this.clone();
    const m = this.clone(), keep = vertIds[0], set = new Set(vertIds);
    m.verts[keep] = mul(vertIds.reduce((s, i) => add(s, this.verts[i]), [0, 0, 0]), 1 / vertIds.length);
    for (const f of m.faces) f.v = f.v.map(v => set.has(v) ? keep : v);
    return m.compact();
  }

  // Mirrors the mesh across axis (0 x, 1 y, 2 z) at 0 and welds the seam; faces lying on the mirror plane are dropped
  // from both halves, so modelling one closed half gives a closed whole.
  mirror(axis = 0) {
    const onPlane = f => f.v.every(i => Math.abs(this.verts[i][axis]) < 1e-4);
    const half = new PolyMesh(this.verts.map(v => [...v]), this.faces.filter(f => !onPlane(f)).map(f => ({ ...f, v: [...f.v] })));
    const other = half.clone();
    for (const v of other.verts) v[axis] = -v[axis];
    for (const f of other.faces) f.v.reverse();
    for (const v of half.verts) if (Math.abs(v[axis]) < 1e-4) v[axis] = 0;
    return half.append(other).weld();
  }

  paint(faceIds, color) { const m = this.clone(); for (const fi of faceIds) if (m.faces[fi]) m.faces[fi].c = color; return m; }
  shade(faceIds, smooth) { const m = this.clone(); for (const fi of faceIds) if (m.faces[fi]) m.faces[fi].s = smooth ? 1 : 0; return m; }
  flip(faceIds) { const m = this.clone(); for (const fi of faceIds) m.faces[fi]?.v.reverse(); return m; }
  deleteFaces(faceIds) { const s = new Set(faceIds); return new PolyMesh(this.verts, this.faces.filter((_, i) => !s.has(i))).compact(); }
  // Faces whose every corner is in the set (what a vertex selection covers).
  facesOf(vertIds) { const s = new Set(vertIds); return this.faces.map((f, i) => f.v.every(v => s.has(v)) ? i : -1).filter(i => i >= 0); }
  vertsOf(faceIds) { return [...new Set(faceIds.flatMap(fi => this.faces[fi]?.v || []))]; }

  // ── Simplify (quadric error metrics, Garland & Heckbert 1997) ────────
  // Collapses the cheapest edges until the mesh has at most `target` triangles. Edges between faces of different
  // colours and open edges are weighted so colour borders and silhouettes are the last to go. pin(position) marks
  // vertices that may only merge with each other and never leave their place (a traced outline's rim). Edges sharper
  // than featureAngle degrees (a crest, a rim) are weighted by featureWeight the same way, so they stay crisp. subset:
  // a merged vertex stays at one of the two it came from (no new positions, so nothing pokes out of a curved surface).
  simplify(target, { colorWeight = 8, borderWeight = 20, pin = null, featureAngle = 0, featureWeight = 0, subset = false } = {}) {
    const src = this.weld(), all = src.triangles();
    const tris = all.tris.map(t => ({ v: t.v, c: src.faces[t.f].c, s: src.faces[t.f].s, alive: true }));
    if (tris.length <= target) return src;
    const P = all.verts.map(v => [...v]), Q = P.map(() => new Float64Array(10)), vt = P.map(() => new Set()), ver = P.map(() => 0), dead = P.map(() => false);
    const pinned = P.map(p => !!pin?.(p));
    const addQ = (q, n, d, w) => { const [a, b, c] = n; const k = [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d]; for (let i = 0; i < 10; i++) q[i] += k[i] * w; };
    const triNormal = t => { const [a, b, c] = t.v.map(i => P[i]); const n = cross(sub(b, a), sub(c, a)); return [norm(n), len(n) / 2]; };
    tris.forEach((t, ti) => {
      const [n, area] = triNormal(t), d = -dot(n, P[t.v[0]]);
      for (const v of t.v) { addQ(Q[v], n, d, Math.max(area, 1e-6)); vt[v].add(ti); }
    });
    // Border and colour-border planes: perpendicular to the face through the edge.
    const edgeFaces = new Map();
    tris.forEach((t, ti) => t.v.forEach((a, i) => { const b = t.v[(i + 1) % 3], k = a < b ? ekey(a, b) : ekey(b, a); (edgeFaces.get(k) || edgeFaces.set(k, []).get(k)).push(ti); }));
    for (const [k, fs] of edgeFaces) {
      const [a, b] = k.split(',').map(Number);
      let w = fs.length === 1 || (pinned[a] && pinned[b]) ? borderWeight : (tris[fs[0]].c !== tris[fs[1]]?.c ? colorWeight : 0);
      if (!w && featureWeight && fs.length === 2 && dot(triNormal(tris[fs[0]])[0], triNormal(tris[fs[1]])[0]) < Math.cos(featureAngle * Math.PI / 180)) w = featureWeight;
      if (!w) continue;
      for (const ti of fs) {
        const [n] = triNormal(tris[ti]), e = norm(sub(P[b], P[a])), pn = norm(cross(e, n)), d = -dot(pn, P[a]), l = len(sub(P[b], P[a]));
        addQ(Q[a], pn, d, w * l * l); addQ(Q[b], pn, d, w * l * l);
      }
    }
    const err = (q, p) => { const [x, y, z] = p; return q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9]; };
    const best = (a, b) => {
      const q = Q[a].map((n, i) => n + Q[b][i]);
      // The optimal point solves the 3x3 system; fall back to the ends and middle when it is singular.
      const A = new THREE.Matrix3().set(q[0], q[1], q[2], q[1], q[4], q[5], q[2], q[5], q[7]);
      if (pinned[a] !== pinned[b]) return { cost: Infinity, pos: P[a] };
      const cands = pinned[a] || subset ? [P[a], P[b]] : [P[a], P[b], lerp(P[a], P[b], .5)];
      if (!pinned[a] && !subset && Math.abs(A.determinant()) > 1e-10) {
        const o = new THREE.Vector3(-q[3], -q[6], -q[8]).applyMatrix3(A.clone().invert()).toArray();
        if (len(sub(o, lerp(P[a], P[b], .5))) < len(sub(P[a], P[b])) * 2) cands.push(o);
      }
      let pos = cands[0], cost = Infinity;
      for (const c of cands) { const e = err(q, c); if (e < cost) { cost = e; pos = c; } }
      return { cost, pos };
    };
    const heap = new Heap((x, y) => x.cost - y.cost);
    const pushEdge = (a, b) => { const { cost, pos } = best(a, b); heap.push({ cost, pos, a, b, va: ver[a], vb: ver[b] }); };
    for (const k of edgeFaces.keys()) { const [a, b] = k.split(',').map(Number); pushEdge(a, b); }
    let alive = tris.length;
    const neighbours = v => { const s = new Set(); for (const ti of vt[v]) for (const u of tris[ti].v) if (u !== v) s.add(u); return s; };
    while (alive > target && heap.size) {
      const e = heap.pop();
      const { a, b } = e;
      if (dead[a] || dead[b] || e.va !== ver[a] || e.vb !== ver[b] || e.cost === Infinity) continue;
      // Link condition: a and b may share only the vertices of the faces on their edge, or the mesh pinches.
      const shared = [...vt[a]].filter(ti => tris[ti].v.includes(b));
      const na = neighbours(a), nb = neighbours(b), common = [...na].filter(v => nb.has(v));
      if (common.length !== shared.length || !shared.length) continue;
      // Nor may it fold two faces onto the same corners.
      const sharedSet = new Set(shared), cornersKey = t => t.map(v => v === b ? a : v).sort((x, y) => x - y).join(',');
      const atA = new Set([...vt[a]].filter(ti => !sharedSet.has(ti)).map(ti => cornersKey(tris[ti].v)));
      if ([...vt[b]].some(ti => !sharedSet.has(ti) && atA.has(cornersKey(tris[ti].v)))) continue;
      // No face may flip over.
      let flips = false;
      for (const ti of new Set([...vt[a], ...vt[b]])) {
        const t = tris[ti];
        if (t.v.includes(a) && t.v.includes(b)) continue;
        const before = triNormal(t)[0], now = t.v.map(i => (i === a || i === b) ? e.pos : P[i]);
        const n2 = norm(cross(sub(now[1], now[0]), sub(now[2], now[0])));
        if (dot(before, n2) < .2) { flips = true; break; }
      }
      if (flips) continue;
      for (const ti of shared) { tris[ti].alive = false; alive--; for (const v of tris[ti].v) vt[v].delete(ti); }
      for (const ti of vt[b]) { const t = tris[ti]; t.v = t.v.map(v => v === b ? a : v); vt[a].add(ti); }
      vt[b].clear();
      dead[b] = true;
      P[a] = e.pos;
      for (let i = 0; i < 10; i++) Q[a][i] += Q[b][i];
      ver[a]++;
      for (const n of neighbours(a)) pushEdge(a, n);
    }
    const out = new PolyMesh(P, tris.filter(t => t.alive).map(t => ({ v: t.v, c: t.c, s: t.s })));
    return out.compact().orient().mergeCoplanar();
  }

  // ── Output ───────────────────────────────────────────────────────────
  // Non-indexed triangles with a colour each (and ±7% per face), normals flat or smoothed per face, and for every
  // triangle the face it came from (triFace) so the editor can pick faces.
  toGeometry(tier = 'bronze', { tones = .07 } = {}) {
    const pos = [], nrm = [], col = [], triFace = [], groups = [];
    const smoothN = new Map();
    this.faces.forEach((f, fi) => { if (f.s) { const n = this.faceNormal(fi); for (const v of f.v) smoothN.set(v, add(smoothN.get(v) || [0, 0, 0], n)); } });
    const c = new THREE.Color();
    // Faces drawn in two groups: matte (0) and shiny (1) materials.
    const order = this.faces.map((f, i) => i).sort((x, y) => isShiny(this.faces[x].c) - isShiny(this.faces[y].c));
    let start = 0, current = null;
    for (const fi of order) {
      const f = this.faces[fi], n = this.faceNormal(fi), shiny = isShiny(f.c) ? 1 : 0;
      if (current !== shiny) { if (current !== null) groups.push([start, pos.length / 3 - start, current]); start = pos.length / 3; current = shiny; }
      c.set(paintHex(f.c, tier));
      const h = Math.sin(fi * 12.9898 + f.v.length * 78.233) * 43758.5453, t = 1 + (h - Math.floor(h) - .5) * 2 * tones;
      for (const tri of this.triangulate(f)) {
        triFace.push(fi);
        for (const k of tri) {
          const v = f.v[k];
          pos.push(...this.verts[v]);
          nrm.push(...(f.s ? norm(smoothN.get(v)) : n));
          col.push(c.r * t, c.g * t, c.b * t);
        }
      }
    }
    if (current !== null) groups.push([start, pos.length / 3 - start, current]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    for (const [s, n, m] of groups) g.addGroup(s, n, m);
    g.userData.triFace = triFace;
    return g;
  }

  // A glTF 2.0 file (JSON with its buffer embedded): one mesh of triangles with POSITION, NORMAL and COLOR_0.
  toGLTF(tier = 'bronze', name = 'model') {
    const g = this.toGeometry(tier, { tones: 0 });
    const P = g.attributes.position.array, N = g.attributes.normal.array, C = g.attributes.color.array, count = P.length / 3;
    const bytes = new Uint8Array((P.length + N.length + C.length) * 4);
    const f32 = new Float32Array(bytes.buffer);
    f32.set(P, 0); f32.set(N, P.length); f32.set(C, P.length + N.length);
    const min = [0, 1, 2].map(k => Math.min(...Array.from({ length: count }, (_, i) => P[i * 3 + k])));
    const max = [0, 1, 2].map(k => Math.max(...Array.from({ length: count }, (_, i) => P[i * 3 + k])));
    for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; f32[P.length + i] /= l; f32[P.length + i + 1] /= l; f32[P.length + i + 2] /= l; }
    const b64 = typeof Buffer !== 'undefined' ? Buffer.from(bytes).toString('base64') : btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
    const view = (k, n) => ({ buffer: 0, byteOffset: k * 4, byteLength: n * 4, target: 34962 });
    return {
      asset: { version: '2.0', generator: 'IdleModels' },
      scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name }],
      meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, material: 0, mode: 4 }] }],
      materials: [{ name: 'flat', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: .9 } }],
      buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${b64}` }],
      bufferViews: [view(0, P.length), view(P.length, N.length), view(P.length + N.length, C.length)],
      accessors: [
        { bufferView: 0, componentType: 5126, count, type: 'VEC3', min, max },
        { bufferView: 1, componentType: 5126, count, type: 'VEC3' },
        { bufferView: 2, componentType: 5126, count, type: 'VEC3' },
      ],
    };
  }

  // A binary glTF (.glb) for Blender: one material per colour (named by its hex, metal ones shiny) instead of vertex
  // colours, so each colour is a material Blender shows and can change. A model with only flat faces shares each
  // corner within a colour and leaves normals out (glTF then shades every face flat), so it comes in joined up and
  // only colour borders need merging; one with smooth faces keeps its own normals, each triangle apart.
  toGLB(tier = 'bronze', name = 'model') {
    const byColour = new Map(), shared = !this.faces.some(f => f.s);
    const smoothN = new Map();
    this.faces.forEach((f, fi) => { if (f.s) { const n = this.faceNormal(fi); for (const v of f.v) smoothN.set(v, add(smoothN.get(v) || [0, 0, 0], n)); } });
    const { verts, tris } = this.triangles(), normals = this.faces.map((f, fi) => this.faceNormal(fi));
    for (const { v: tri, f: fi } of tris) {
      const f = this.faces[fi], hex = paintHex(f.c, tier), key = `${hex}|${isShiny(f.c) ? 1 : 0}`;
      if (!byColour.has(key)) byColour.set(key, { hex, shiny: isShiny(f.c), pos: [], nrm: [], idx: [], at: new Map() });
      const g = byColour.get(key);
      for (const v of tri) {
        if (shared) {
          if (!g.at.has(v)) { g.at.set(v, g.pos.length / 3); g.pos.push(...verts[v]); }
          g.idx.push(g.at.get(v));
        } else { g.pos.push(...verts[v]); g.nrm.push(...(f.s && smoothN.has(v) ? norm(smoothN.get(v)) : normals[fi])); }
      }
    }
    const groups = [...byColour.values()].filter(g => g.pos.length);
    const chunks = [], bufferViews = [], accessors = [], primitives = [], materials = [];
    let offset = 0;
    const put = (arr, extra, index = false) => {
      const f = index ? new Uint32Array(arr) : new Float32Array(arr);
      chunks.push(new Uint8Array(f.buffer));
      bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: f.byteLength, target: index ? 34963 : 34962 });
      offset += f.byteLength;
      accessors.push({ bufferView: bufferViews.length - 1, componentType: index ? 5125 : 5126, count: index ? arr.length : arr.length / 3, type: index ? 'SCALAR' : 'VEC3', ...extra });
      return accessors.length - 1;
    };
    const c = new THREE.Color();
    groups.forEach((g, i) => {
      const min = [0, 1, 2].map(k => Math.min(...g.pos.filter((_, j) => j % 3 === k)));
      const max = [0, 1, 2].map(k => Math.max(...g.pos.filter((_, j) => j % 3 === k)));
      const nrm = g.nrm.slice();
      for (let j = 0; j < nrm.length; j += 3) { const l = Math.hypot(nrm[j], nrm[j + 1], nrm[j + 2]) || 1; nrm[j] /= l; nrm[j + 1] /= l; nrm[j + 2] /= l; }
      const POSITION = put(g.pos, { min, max });
      c.set(g.hex);
      materials.push({ name: g.hex.replace('#', 'c_'), pbrMetallicRoughness: { baseColorFactor: [c.r, c.g, c.b, 1], metallicFactor: g.shiny ? .6 : 0, roughnessFactor: g.shiny ? .45 : .9 } });
      primitives.push(shared ? { attributes: { POSITION }, indices: put(g.idx, {}, true), material: i, mode: 4 } : { attributes: { POSITION, NORMAL: put(nrm) }, material: i, mode: 4 });
    });
    const json = { asset: { version: '2.0', generator: 'IdleModels' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name }],
      meshes: [{ name, primitives }], materials, buffers: [{ byteLength: offset }], bufferViews, accessors };
    const pad = (n) => (4 - n % 4) % 4;
    const jsonBytes = new TextEncoder().encode(JSON.stringify(json)), jsonLen = jsonBytes.length + pad(jsonBytes.length), binLen = offset + pad(offset);
    const out = new Uint8Array(12 + 8 + jsonLen + 8 + binLen), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
    dv.setUint32(12, jsonLen, true); dv.setUint32(16, 0x4E4F534A, true);
    out.set(jsonBytes, 20); out.fill(0x20, 20 + jsonBytes.length, 20 + jsonLen);
    const bin = 20 + jsonLen;
    dv.setUint32(bin, binLen, true); dv.setUint32(bin + 4, 0x004E4942, true);
    let at = bin + 8;
    for (const ch of chunks) { out.set(ch, at); at += ch.length; }
    return out;
  }
}

// The outline of a set of faces as one loop of vertex ids, or null when it isn't one simple loop.
function boundaryLoop(faces) {
  const directed = new Map(), all = new Set();
  for (const f of faces) f.v.forEach((a, i) => all.add(ekey(a, f.v[(i + 1) % f.v.length])));
  for (const k of all) { const [a, b] = k.split(','); if (!all.has(ekey(b, a))) { if (directed.has(a)) return null; directed.set(a, b); } }
  if (!directed.size) return null;
  const start = directed.keys().next().value, loop = [Number(start)];
  let cur = directed.get(start);
  while (cur !== start) { if (loop.length > directed.size) return null; loop.push(Number(cur)); cur = directed.get(cur); if (cur === undefined) return null; }
  return loop.length === directed.size ? loop : null;
}

class Heap {
  constructor(cmp) { this.a = []; this.cmp = cmp; }
  get size() { return this.a.length; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i) { const p = (i - 1) >> 1; if (this.cmp(a[i], a[p]) >= 0) break; [a[i], a[p]] = [a[p], a[i]]; i = p; } }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < a.length && this.cmp(a[l], a[m]) < 0) m = l; if (r < a.length && this.cmp(a[r], a[m]) < 0) m = r; if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m; }
    }
    return top;
  }
}
