// The Old School style as rules a script can check (see STYLE.md): a palette every face is painted from, a triangle
// budget per kind of item, and the icon camera each model carries. No DOM, so the tests run it in Node.
import * as THREE from 'three';

// Tiers: what a face painted 'metal' (or a darker/lighter shade of it) takes on each tier. The log tiers (bows and
// staves) also give 'woodtier' its wood and 'gemtier' the staff's gem; on a metal tier those stay plain wood and gem.
export const TIERS = {
  wooden:   { metal: '#a88b5a', name: 'Wooden' },
  bronze:   { metal: '#b8701f', name: 'Bronze' },
  iron:     { metal: '#76767a', name: 'Greyiron' },
  steel:    { metal: '#8d9aaa', name: 'Crownsteel' },
  amethyst: { metal: '#7a5ea6', name: 'Amethyst' },
  viridian: { metal: '#24704a', name: 'Viridian' },
  crystal:  { metal: '#6fc4c6', name: 'Crystal' },
  ember:    { metal: '#c0360a', name: 'Ember' },
  rune:     { metal: '#3f9fc4', name: 'Glyphsteel' },
  normal:   { metal: '#6e6e72', wood: '#9a7c4a', gem: '#3aa8e0', name: 'Normal log', log: true },
  oak:      { metal: '#6e6e72', wood: '#8a5a26', gem: '#5cb030', name: 'Broadwood log', log: true },
  willow:   { metal: '#6e6e72', wood: '#a08e4c', gem: '#e8c41c', name: 'Duskwillow log', log: true },
  maple:    { metal: '#6e6e72', wood: '#b0640c', gem: '#d8301c', name: 'Amberwood log', log: true },
  yew:      { metal: '#6e6e72', wood: '#6c3420', gem: '#ececec', name: 'Gravewood log', log: true },
  mystic:   { metal: '#6e6e72', wood: '#8aa6b4', gem: '#2848d8', name: 'Spellwood log', log: true },
  elder:    { metal: '#6e6e72', wood: '#cc9a14', gem: '#e86c1c', name: 'Ancient Heartwood log', log: true },
  void:     { metal: '#3a3a3e', wood: '#545458', gem: '#8a34d0', name: 'Void', log: true },
};

// Named materials, then a ramp of hues at four lightnesses and a grey ramp. Keys are what faces store.
const MATERIALS = {
  metal:      { label: 'Metal (tier)', shine: true, tier: 1 },
  metaldark:  { label: 'Metal, darker', shine: true, tier: .68 },
  metallight: { label: 'Metal, lighter', shine: true, tier: -.28 },
  woodtier:     { label: 'Wood (log tier)', tier: 1, of: 'wood' },
  woodtierdark: { label: 'Wood (log tier), darker', tier: .7, of: 'wood' },
  gemtier:      { label: 'Gem (log tier)', shine: true, tier: 1, of: 'gem' },
  skin:     { label: 'Skin', hex: '#d39a5c' },
  wood:     { label: 'Wood', hex: '#87652a' },
  darkwood: { label: 'Dark wood', hex: '#5a3f1c' },
  leather:  { label: 'Leather', hex: '#6b4528' },
  string:   { label: 'String', hex: '#d9cfa6' },
  gold:     { label: 'Gold', hex: '#d6a92e', shine: true },
  silver:   { label: 'Silver', hex: '#b9bec4', shine: true },
  bone:     { label: 'Bone', hex: '#e2d8bb' },
  stone:    { label: 'Stone', hex: '#8a8780' },
  gem:      { label: 'Gem', hex: '#3aa8d8', shine: true },
  cloth:    { label: 'Cloth', hex: '#9b2f2f' },
  glass:    { label: 'Glass', hex: '#bfe3ea', shine: true },
};
// Beyond the named materials, a face can take any colour of OSRS's 16-bit HSL space: 64 hues, 8 saturations and 128
// lightnesses, stored as 'q:<hue>:<sat>:<light>'. The swatches are a handful of them; snapColor() reaches all.
export const qKey = (h, s, l) => `q:${h}:${s}:${l}`;
export const isQ = k => typeof k === 'string' && /^q:\d+:\d+:\d+$/.test(k);
const qHex = k => { const [h, s, l] = k.slice(2).split(':').map(Number); return '#' + new THREE.Color().setHSL(h / 64, s / 7, l / 127).getHexString(); };
const HUES = [[0, 'Red'], [4, 'Orange'], [7, 'Amber'], [10, 'Yellow'], [17, 'Lime'], [24, 'Green'], [30, 'Teal'], [36, 'Sky'], [40, 'Blue'], [47, 'Violet'], [53, 'Magenta'], [60, 'Rose']];
export const PALETTE = { ...MATERIALS };
for (const [h, name] of HUES) [26, 45, 66, 90].forEach((l, i) => { PALETTE[qKey(h, i === 3 ? 4 : 5, l)] = { label: `${name} ${i + 1}`, ramp: true }; });
[13, 32, 53, 76, 99, 117].forEach((l, i) => { PALETTE[qKey(0, 0, l)] = { label: `Grey ${i + 1}`, ramp: true, grey: true }; });
for (const k of Object.keys(PALETTE)) if (isQ(k)) PALETTE[k].hex = qHex(k);

export function paintHex(key, tier = 'bronze') {
  if (typeof key === 'string' && key.startsWith('#')) return key;
  if (isQ(key)) return qHex(key);
  const p = PALETTE[key];
  if (!p) return '#888888';
  if (p.tier) {
    const of = p.of || 'metal', t = TIERS[tier] || TIERS.bronze;
    const c = new THREE.Color(t[of] || (of === 'metal' ? TIERS.bronze.metal : MATERIALS[of].hex));
    return '#' + (p.tier > 0 ? c.multiplyScalar(p.tier) : c.lerp(new THREE.Color(0xffffff), -p.tier)).getHexString();
  }
  return p.hex;
}
export const isShiny = key => !!PALETTE[key]?.shine;

// Colour distance in Lab, so "nearest" means what an eye would pick.
function lab(hex) {
  const c = new THREE.Color(hex);
  const lin = v => v; // THREE.Color is already linear
  let [r, g, b] = [lin(c.r), lin(c.g), lin(c.b)];
  let x = (r * .4124 + g * .3576 + b * .1805) / .95047, y = r * .2126 + g * .7152 + b * .0722, z = (r * .0193 + g * .1192 + b * .9505) / 1.08883;
  const f = t => t > .008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  [x, y, z] = [f(x), f(y), f(z)];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export function colorDistance(a, b) {
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
// The palette colour for any colour: with a tier, that tier's metal shades when close (so a traced icon's metal stays
// metal and the model recolours by tier); a named material when nearly the same; otherwise the nearest 16-bit HSL.
export function snapColor(hex, tier = null) {
  let best = null, d = Infinity;
  for (const key of Object.keys(MATERIALS)) {
    if (MATERIALS[key].tier && (!tier || (MATERIALS[key].of && !TIERS[tier]?.[MATERIALS[key].of]))) continue;
    const e = colorDistance(hex, paintHex(key, tier || 'bronze')) * (MATERIALS[key].tier ? .55 : 1);
    if (e < d) { d = e; best = key; }
  }
  if (d < (PALETTE[best].tier ? 9 : 3)) return best;
  const hsl = new THREE.Color(hex).getHSL({});
  return qKey(Math.round(hsl.h * 64) % 64, Math.round(hsl.s * 7), Math.round(hsl.l * 127));
}

// Triangles an item of each kind may use (OSRS items sit around 100-400).
export const BUDGETS = {
  figure: [600, 3000], outfit: [200, 4500], weapon: [60, 400], tool: [60, 350], shield: [60, 450], helm: [80, 500], body: [120, 600], legs: [80, 500], cape: [20, 300],
  jewelry: [40, 250], potion: [40, 250], ammo: [30, 150], resource: [20, 250], other: [20, 400],
};
export const HD_TRIS = 3;
export const budgetOf = type => BUDGETS[type] || BUDGETS.other;

// The icon camera: the model is turned by rot (degrees), framed to fit, then zoomed and moved by offset (share of the
// frame). It is OSRS's per-item inventory sprite settings (rotation, zoom, offset), saved with each model.
export const defaultCamera = () => ({ rot: [0, 0, 0], zoom: 1, offset: [0, 0], outline: false });

// Everything STYLE.md asks of a finished model, as a list of problems (empty when it passes).
export function checkStyle(mesh, model) {
  // A model set to any colour (model.colours 'free', the HD style) may use colours off the palette, up to 32, and
  // three times its kind's triangles.
  const free = model.colours === 'free', most = free ? 32 : 12, [lo, base] = budgetOf(model.type), hi = base * (free ? HD_TRIS : 1);
  const problems = [], tris = mesh.triCount();
  if (tris > hi) problems.push(`${tris} triangles, over the ${model.type || 'other'} budget of ${hi}`);
  if (tris && tris < lo) problems.push(`${tris} triangles, under ${lo}: too plain for a ${model.type || 'other'}`);
  if (!mesh.isClosed()) problems.push('the mesh has holes or loose edges (not closed)');
  const off = free ? 0 : mesh.faces.filter(f => !PALETTE[f.c] && !isQ(f.c)).length;
  if (off) problems.push(`${off} faces painted off the palette`);
  const used = new Set(mesh.faces.map(f => f.c)).size;
  if (used > most) problems.push(`${used} colours: keep a model to ${most} or fewer`);
  return { tris, budget: [lo, hi], closed: mesh.isClosed(), colours: used, problems };
}
