// What the Item maker and the Gallery share: the kinds and stats an item can have, its card (drawn like the game's
// tooltip), a model baked into one step for posting, and a model's icon.
import { evaluate, migrate, FORMAT } from './model.js';
import { defaultCamera } from './style.js';
import { renderIcon } from './build.js';
import { esc } from './account.js';

export const KINDS = [['weapon', 'Weapon'], ['helm', 'Helm'], ['body', 'Body'], ['legs', 'Legs'], ['boots', 'Boots'], ['gloves', 'Gloves'],
  ['shield', 'Shield'], ['cape', 'Cape'], ['ring', 'Ring'], ['amulet', 'Amulet'], ['ammo', 'Ammo'], ['tool', 'Tool'], ['food', 'Food'],
  ['potion', 'Potion'], ['other', 'Other']];
export const kindName = k => KINDS.find(([id]) => id === k)?.[1] || 'Other';
// The game's own bonus names (bonuses in renderer/data/items.js), so a picked item can go in as it is.
export const STATS = [['attack', 'Attack'], ['strength', 'Strength'], ['defence', 'Defence'], ['rangedAttack', 'Ranged attack'],
  ['rangedStrength', 'Ranged strength'], ['magicAttack', 'Magic attack'], ['magicDamage', 'Magic damage %'], ['heals', 'Heals'],
  ['speed', 'Speed %'], ['level', 'Level needed']];
export const statName = k => STATS.find(([id]) => id === k)?.[1] || k;
export const STARTING_STATS = {
  weapon: ['attack', 'strength'], ammo: ['rangedStrength'], tool: ['speed'], food: ['heals'],
  helm: ['defence'], body: ['defence'], legs: ['defence'], boots: ['defence'], gloves: ['defence'], shield: ['defence'],
};

export function cardHtml(it, { icon = it.icon } = {}) {
  const stats = Object.entries(it.stats || {}).filter(([, v]) => v);
  return `<div class="card">
    <div class="cardTop">${icon ? `<img src="${esc(icon)}" alt="">` : '<div class="noIcon"></div>'}<div><b>${esc(it.name || 'Unnamed item')}</b><div class="muted">${esc(kindName(it.kind))}</div></div></div>
    ${stats.length ? `<div class="cardStats">${stats.map(([k, v]) => `<div><span>${esc(statName(k))}</span><b class="${v < 0 ? 'bad' : ''}">${v > 0 && k !== 'level' ? '+' : ''}${v}</b></div>`).join('')}</div>` : ''}
    ${it.desc ? `<p class="cardDesc">${esc(it.desc)}</p>` : ''}
  </div>`;
}

// A model as it is now, in one step: the gallery keeps the shape, not the pictures and steps it was made from.
export function bakeModel(model, ctx) {
  const { mesh } = evaluate(model, ctx);
  const r = n => Math.round(n * 1e4) / 1e4;
  return {
    format: FORMAT, type: model.type, ...(model.colours === 'free' ? { colours: 'free' } : {}), camera: model.camera,
    tierList: model.tierList, steps: [{ op: 'import', mesh: { verts: mesh.verts.map(v => v.map(r)), faces: mesh.faces.map(f => ({ v: f.v, c: f.c, s: f.s || 0 })) } }],
  };
}
// A gallery model as the server keeps it (cleanGalleryModel() in server/src/models-gallery.js): one baked import step of
// plain numbers and colour names, or null. Only this is ever built or copied from the gallery.
export function galleryModel(model) {
  const step = model?.steps?.length === 1 ? model.steps[0] : null, mesh = step?.op === 'import' ? step.mesh : null;
  if (!mesh || !Array.isArray(mesh.verts) || !Array.isArray(mesh.faces) || mesh.verts.length > 8000 || mesh.faces.length > 8000) return null;
  const n = mesh.verts.length, num = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 100;
  if (!mesh.verts.every(v => Array.isArray(v) && v.length === 3 && v.every(num))) return null;
  if (!mesh.faces.every(f => Array.isArray(f?.v) && f.v.length >= 3 && f.v.length <= 32 && f.v.every(i => Number.isInteger(i) && i >= 0 && i < n)
    && typeof f.c === 'string' && /^[#a-z0-9:_]{1,24}$/i.test(f.c))) return null;
  const tiers = Array.isArray(model.tierList) ? model.tierList.filter(t => typeof t === 'string' && /^[a-z]{1,16}$/.test(t)).slice(0, 8) : [];
  return { format: FORMAT, type: typeof model.type === 'string' ? model.type : 'other', ...(model.colours === 'free' ? { colours: 'free' } : {}),
    ...(model.camera && typeof model.camera === 'object' ? { camera: { ...defaultCamera(), ...model.camera } } : {}), tierList: tiers.length ? tiers : ['bronze'],
    steps: [{ op: 'import', mesh: { verts: mesh.verts, faces: mesh.faces.map(f => ({ v: f.v, c: f.c, s: Number.isInteger(f.s) ? f.s : 0 })) } }] };
}
// Ready shapes (the modeller's family bases) to start a model of each kind from.
export const SHAPES = { weapon: [['blade', 'Sword'], ['bow', 'Bow']], tool: [['hafted', 'Tool']], helm: [['helm', 'Helm']], shield: [['shield', 'Shield']], potion: [['potion', 'Potion']] };
// The style check (STYLE.md) on a model, each problem with how to fix it in the modeller.
const FIXES = [
  [/triangles: \d+ at most/, 'Reduce tab → Reduce, or fewer cuts and bevels.'],
  [/too plain/, 'Add a bevel or a few cuts so it has some shape.'],
  [/not closed/, 'Open it in the modeller: Check tab shows the holes; join or cap them.'],
  [/colours: \d+ at most/, 'Repaint a few faces in colours it already uses.'],
];
// What a gallery post must be (the owner, 2026-12-09): any colours, up to 32 of them, 20 to 800 triangles, and a closed
// mesh. The server holds posts to the same rules (galleryStyleProblems() in server/src/models-gallery.js).
export const POST_TRIS = [20, 800], POST_COLOURS = 32;
export function styleReport(model, ctx) {
  const { mesh } = evaluate(migrate(model), ctx);
  const tris = mesh.triCount(), colours = new Set(mesh.faces.map(f => f.c)).size, closed = mesh.isClosed(), problems = [];
  if (tris > POST_TRIS[1]) problems.push(`${tris} triangles: ${POST_TRIS[1]} at most`);
  if (tris < POST_TRIS[0]) problems.push(`${tris} triangles: too plain, ${POST_TRIS[0]} at least`);
  if (colours > POST_COLOURS) problems.push(`${colours} colours: ${POST_COLOURS} at most`);
  if (!closed) problems.push('the mesh has holes or loose edges (not closed)');
  return { tris, colours, closed, problems, fixes: problems.map(p => [p, FIXES.find(([re]) => re.test(p))?.[1] || '']) };
}
// Kinds that are worn or held, so Try on can put them on the 3D character.
export const canTryOn = kind => ['weapon', 'tool', 'helm', 'body', 'legs', 'boots', 'gloves', 'shield', 'cape', 'amulet'].includes(kind);
// The model as a .glb file to save (for other 3D programs).
export function downloadGlb(model, name, ctx, tier = model.tierList?.[0] || 'bronze') {
  const { mesh } = evaluate(migrate(model), ctx);
  const file = String(name || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'item';
  const url = URL.createObjectURL(new Blob([mesh.toGLB(tier, name || file)], { type: 'model/gltf-binary' }));
  Object.assign(document.createElement('a'), { href: url, download: `${file}.glb` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
export function modelIcon(model, ctx, tier = model.tierList?.[0] || 'bronze') {
  const { mesh } = evaluate(migrate(model), ctx);
  return renderIcon(mesh, tier, model.camera).toDataURL('image/png');
}
