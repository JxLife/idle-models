// Save to game: a held item, placed on a 3D body on the Wear tab, drawn the way the game's 2D doll is seen (straight
// from the front, in the doll's 360 x 648 frame) so the game can show it exactly where it was placed. The body is
// drawn invisibly first, so whatever its hand or body covers is cut out of the picture.
import * as THREE from 'three';
import { meshObject, addLights } from './build.js';
import { evaluate, wornMatrix, socketMatrix, itemFor } from './model.js';

const DOLL_W = 360, DOLL_H = 648, RES = 2;
// Where the game puts a weapon's grip (DOLL_HANDS in renderer/ui/pages/doll.js): a hand socket's picture is moved so
// its grip lands on the doll's hand, as the 3D body and the painted doll differ by a few pixels.
const DOLL_HANDS = { male: { right: [98, 382], left: [262, 382] }, female: { right: [99, 387], left: [261, 387] } };
const SIDE = { hand_r: 'right', grip_l: 'left' };

let view = null, renderer = null;
async function dollView() {
  view ||= await fetch('/doll-view.json', { cache: 'no-store' }).then(r => r.json());
  return view;
}
const toDoll = (v, p) => [v.cx + p.x / v.s, v.fy - (p.y + 0.9) / v.s];

// The picture of one item on one body, as { png, box } in doll units, or null when nothing of it shows.
// occlude: false draws the whole item (a hat whose crown the 3D head and hair would otherwise cut into).
export async function dollLayer(model, bodyId, bodyModel, tier, families, { occlude = true } = {}) {
  const v = (await dollView())[bodyId];
  if (!v) throw new Error(`no doll view for the ${bodyId} body`);
  const item = evaluate(model, { families, bodies: { [bodyId]: bodyModel }, wearOn: bodyId }).mesh;
  const worn = wornMatrix(model, bodyModel, null, bodyId);
  // The grip correction, in doll units.
  let shift = [0, 0];
  const side = SIDE[model.fit?.socket];
  if (side) {
    const grip = new THREE.Vector3().applyMatrix4(socketMatrix(model, bodyModel, null)), at = toDoll(v, grip), want = DOLL_HANDS[bodyId][side];
    shift = [want[0] - at[0], want[1] - at[1]];
  }
  const W = DOLL_W * RES, H = DOLL_H * RES;
  renderer ||= new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  addLights(scene);
  const occluder = meshObject(evaluate(bodyModel).mesh, 'bronze', 0);
  occluder.material = new THREE.MeshBasicMaterial({ colorWrite: false });
  occluder.renderOrder = -1;
  if (occlude) scene.add(occluder);
  const obj = meshObject(item, tier);
  obj.matrixAutoUpdate = false;
  obj.matrix.copy(worn);
  scene.add(obj);
  // The doll's frame in body units, moved by the grip correction.
  const left = (0 - v.cx - shift[0]) * v.s, right = (DOLL_W - v.cx - shift[0]) * v.s;
  const top = (v.fy + shift[1]) * v.s - 0.9, bottom = (v.fy + shift[1] - DOLL_H) * v.s - 0.9;
  const cam = new THREE.OrthographicCamera(left, right, top, bottom, 0.01, 50);
  cam.position.set(0, 0, 20);
  cam.lookAt(0, 0, 0);
  renderer.render(scene, cam);
  obj.geometry.dispose(); occluder.geometry.dispose();
  // Crop to what shows.
  const full = document.createElement('canvas');
  full.width = W; full.height = H;
  const fx = full.getContext('2d', { willReadFrequently: true });
  fx.drawImage(renderer.domElement, 0, 0);
  const px = fx.getImageData(0, 0, W, H).data;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - 1); y0 = Math.max(0, y0 - 1); x1 = Math.min(W - 1, x1 + 1); y1 = Math.min(H - 1, y1 + 1);
  const crop = document.createElement('canvas');
  crop.width = x1 - x0 + 1; crop.height = y1 - y0 + 1;
  crop.getContext('2d').drawImage(full, x0, y0, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return { png: crop.toDataURL('image/png'), box: [x0 / RES, y0 / RES, crop.width / RES, crop.height / RES] };
}

// Every tier's item on both bodies, sent to the game. Returns what was saved and what was left out.
export async function saveToGame(model, bodies, families, items, remove = false) {
  const done = [], skipped = [];
  for (const tier of model.tierList?.length ? model.tierList : ['bronze']) {
    const id = itemFor(model, tier);
    if (!id || !items[id]) { skipped.push(id || `(${tier})`); continue; }
    for (const bodyId of ['male', 'female']) {
      if (!bodies[bodyId]) continue;
      const key = `${bodyId[0]}_${id}`;
      const layer = remove ? null : await dollLayer(model, bodyId, bodies[bodyId], tier, families);
      if (!remove && !layer) { skipped.push(`${key} (nothing shows)`); continue; }
      const res = await fetch('/api/doll-held', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(remove ? { key, remove: true } : { key, ...layer }) }).then(r => r.json());
      if (res.error) throw new Error(res.error);
      done.push(key);
    }
  }
  return { done, skipped };
}
