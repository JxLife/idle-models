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
export function modelIcon(model, ctx, tier = model.tierList?.[0] || 'bronze') {
  const { mesh } = evaluate(migrate(model), ctx);
  return renderIcon(mesh, tier, model.camera).toDataURL('image/png');
}
// A picture fitted into the 128 square the game's icons use.
export async function pictureIcon(file) {
  const url = URL.createObjectURL(file), img = new Image();
  await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('That picture could not be opened.')); img.src = url; });
  URL.revokeObjectURL(url);
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const s = Math.min(128 / img.naturalWidth, 128 / img.naturalHeight);
  const w = img.naturalWidth * s, h = img.naturalHeight * s;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, (128 - w) / 2, (128 - h) / 2, w, h);
  return c.toDataURL('image/png');
}
