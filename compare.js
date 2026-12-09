// How close a rendered icon is to the art in the game, as numbers: IoU of the two silhouettes (the share of their
// combined area they both cover) and SSIM of their brightness (Wang et al. 2004, 8×8 windows) over the frame both
// cover. Both take RGBA bytes of the same size. No DOM.
export function silhouetteIoU(a, b, w, h, level = 128) {
  let both = 0, either = 0;
  for (let i = 0; i < w * h; i++) { const x = a[i * 4 + 3] >= level, y = b[i * 4 + 3] >= level; if (x && y) both++; if (x || y) either++; }
  return either ? both / either : 1;
}

// Brightness over a mid grey (see-through shows as the grey), so a shape and its colours both count.
function luma(px, w, h) {
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = px[i * 4 + 3] / 255, l = .299 * px[i * 4] + .587 * px[i * 4 + 1] + .114 * px[i * 4 + 2];
    out[i] = l * a + 128 * (1 - a);
  }
  return out;
}
export function ssim(a, b, w, h, win = 8, step = 4) {
  const x = luma(a, w, h), y = luma(b, w, h), C1 = (.01 * 255) ** 2, C2 = (.03 * 255) ** 2;
  let total = 0, n = 0;
  for (let oy = 0; oy + win <= h; oy += step) for (let ox = 0; ox + win <= w; ox += step) {
    let mx = 0, my = 0;
    for (let j = 0; j < win; j++) for (let i = 0; i < win; i++) { const k = (oy + j) * w + ox + i; mx += x[k]; my += y[k]; }
    mx /= win * win; my /= win * win;
    // Windows that are background in both say nothing about the item.
    if (Math.abs(mx - 128) < .5 && Math.abs(my - 128) < .5) continue;
    let vx = 0, vy = 0, cv = 0;
    for (let j = 0; j < win; j++) for (let i = 0; i < win; i++) { const k = (oy + j) * w + ox + i, dx = x[k] - mx, dy = y[k] - my; vx += dx * dx; vy += dy * dy; cv += dx * dy; }
    const N = win * win - 1;
    vx /= N; vy /= N; cv /= N;
    total += ((2 * mx * my + C1) * (2 * cv + C2)) / ((mx * mx + my * my + C1) * (vx + vy + C2));
    n++;
  }
  return n ? total / n : 1;
}

// The targets in the plan: a recreated icon should cover the same shape (IoU ≥ 0.9) and read alike (SSIM ≥ 0.6).
export const TARGETS = { iou: .9, ssim: .6 };
export function scoreIcons(a, b, w = 128, h = 128) {
  const iou = silhouetteIoU(a, b, w, h), s = ssim(a, b, w, h);
  return { iou, ssim: s, pass: iou >= TARGETS.iou && s >= TARGETS.ssim };
}
