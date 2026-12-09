// Fetching what the browser pages need from the modeller's server: models, families and icon pixels.
import { migrate } from './model.js';

export async function loadModel(id) {
  const r = await fetch(`/models/${id}.json`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`No model ${id}`);
  return migrate(await r.json());
}
export async function loadFamilies() {
  const list = await fetch('/api/families', { cache: 'no-store' }).then(r => r.json()).catch(() => []);
  const out = {};
  await Promise.all(list.map(async ({ id }) => { out[id] = migrate(await fetch(`/models/families/${id}.json`, { cache: 'no-store' }).then(r => r.json())); }));
  return out;
}
export async function loadBodies() {
  const list = await fetch('/api/bodies', { cache: 'no-store' }).then(r => r.json()).catch(() => []);
  const out = {};
  await Promise.all(list.map(async ({ id }) => { out[id] = migrate(await fetch(`/models/bodies/${id}.json`, { cache: 'no-store' }).then(r => r.json())); }));
  return out;
}
// An image's RGBA pixels at size×size (the game's icons are 128).
export async function imagePixels(url, size = 128) {
  const img = new Image();
  await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error(`Can't load ${url}`)); img.src = url; });
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, size, size);
  return { data: ctx.getImageData(0, 0, size, size).data, width: size, height: size };
}
// The file an item shows in the game (Assets/Items/<file>.png), from its img in the game's data.
let ART = null;
export async function artUrl(item) {
  ART ||= await fetch('/api/item-art', { cache: 'no-store' }).then(r => r.json()).catch(() => ({}));
  return `/Assets/Items/${ART[item] || item}.png`;
}
export const canvasPixels = c => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
