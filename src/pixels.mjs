// Pixel work for refining edges and healing spots. No DOM, so it runs in a worker and in Node tests.
import { boxBlur, snapToEdges } from './mask.mjs';

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

// Average colour of the pixels in `on`, near every pixel. Close neighbours win; wider circles fill what they miss.
function nearby(rgb, on, w, h) {
  const out = rgb.map(() => new Float32Array(w * h)), done = new Uint8Array(w * h);
  for (const r of [3, 9, 27, 81, 243]) {
    const weight = boxBlur(on, w, h, r), sums = rgb.map(c => boxBlur(c.map((v, i) => v * on[i]), w, h, r));
    for (let i = 0; i < done.length; i++) if (!done[i] && weight[i] > 0.015) { done[i] = r; for (let c = 0; c < 3; c++) out[c][i] = sums[c][i] / weight[i]; }
  }
  return { colour: out, done };
}

// Works out how solid each brushed pixel is, by comparing it with the subject and the background beside it.
// This finds single hairs and fuzzy fabric, which a mask made of outlines cannot.
export function matte(rgba, alpha, brushed, w, h) {
  const n = w * h, rgb = [0, 1, 2].map(c => Float32Array.from({ length: n }, (_, i) => rgba[i * 4 + c] / 255));
  const front = nearby(rgb, alpha.map((v, i) => (v > 0.95 && brushed[i] < 0.05 ? 1 : 0)), w, h);
  const back = nearby(rgb, alpha.map((v, i) => (v < 0.05 && brushed[i] < 0.05 ? 1 : 0)), w, h);
  const grey = rgb[0].map((v, i) => v * 0.3 + rgb[1][i] * 0.59 + rgb[2][i] * 0.11);
  const guess = snapToEdges(alpha, grey, w, h, Math.max(2, Math.round(Math.max(w, h) / 256)));
  return alpha.map((old, i) => {
    if (brushed[i] < 0.02) return old;
    if (!front.done[i] || !back.done[i]) return guess[i];
    // Deep inside the subject, a marking that happens to match the background is not a hole. The same goes for far outside.
    if ((old > 0.95 && back.done[i] > front.done[i]) || (old < 0.05 && front.done[i] > back.done[i] * 9)) return old;
    let along = 0, apart = 0;
    for (let c = 0; c < 3; c++) { const d = front.colour[c][i] - back.colour[c][i]; along += (rgb[c][i] - back.colour[c][i]) * d; apart += d * d; }
    // When both sides have the same colour the comparison means nothing, so the edge guess takes over.
    const trust = apart / (apart + 0.012), found = clamp01((along / (apart || 1) - 0.08) / 0.84);
    return clamp01(found * trust + guess[i] * (1 - trust));
  });
}

// Fills `hole` with the best matching piece from nearby, then shifts its colours to meet the edges. Changes rgba.
export function heal(rgba, hole, w, h, seed = 7) {
  const inside = [], ring = [];
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < hole.length; i++) if (hole[i]) { const x = i % w, y = (i / w) | 0; inside.push(i); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (!inside.length) return false;
  const size = Math.max(x1 - x0, y1 - y0) + 1, wide = Math.max(3, Math.round(size * 0.2)), near = boxBlur(Float32Array.from(hole), w, h, wide);
  for (let i = 0; i < hole.length; i++) if (!hole[i] && near[i] > 0) ring.push(i);
  if (!ring.length) return false;
  const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const some = ring.length > 500 ? Array.from({ length: 500 }, () => ring[(random() * ring.length) | 0]) : ring;
  const left = Math.max(0, x0 - wide), top = Math.max(0, y0 - wide), right = Math.min(w - 1, x1 + wide), bottom = Math.min(h - 1, y1 + wide);
  const cost = (dx, dy, best) => {
    if (left + dx < 0 || top + dy < 0 || right + dx >= w || bottom + dy >= h) return Infinity;
    if (Math.abs(dx) <= x1 - x0 && Math.abs(dy) <= y1 - y0) return Infinity;
    const shift = dy * w + dx;
    let sum = 0;
    for (const i of some) {
      if (hole[i + shift]) return Infinity;
      const a = i * 4, b = (i + shift) * 4, r = rgba[a] - rgba[b], g = rgba[a + 1] - rgba[b + 1], u = rgba[a + 2] - rgba[b + 2];
      sum += r * r + g * g + u * u;
      if (sum > best) return Infinity;
    }
    return sum * (1 + 0.15 * Math.hypot(dx, dy) / Math.max(w, h));
  };
  let best = Infinity, at = null;
  const attempt = (dx, dy) => { const c = cost(dx, dy, best); if (c < best) { best = c; at = [dx, dy]; } };
  for (let k = 0; k < 900; k++) attempt(Math.round((random() * 2 - 1) * w), Math.round((random() * 2 - 1) * h));
  if (!at) return false;
  for (let step = Math.max(1, size >> 2); step >= 1; step >>= 1) for (let k = 0; k < 24; k++) attempt(at[0] + Math.round((random() * 2 - 1) * step), at[1] + Math.round((random() * 2 - 1) * step));
  const shift = at[1] * w + at[0], known = new Float32Array(w * h);
  // The gap in colour around the edge, spread smoothly across the hole.
  const gap = [0, 1, 2].map(() => new Float32Array(w * h));
  for (const i of ring) { known[i] = 1; for (let c = 0; c < 3; c++) gap[c][i] = rgba[i * 4 + c] - rgba[(i + shift) * 4 + c]; }
  const spread = Math.max(2, Math.round(size * 0.6)), weight = boxBlur(boxBlur(known, w, h, spread), w, h, spread);
  for (let c = 0; c < 3; c++) {
    const smooth = boxBlur(boxBlur(gap[c], w, h, spread), w, h, spread);
    for (const i of inside) gap[c][i] = smooth[i] / (weight[i] || 1);
    for (let k = 0; k < 40; k++) for (const i of inside) if (i >= w && i < w * (h - 1) && i % w && i % w < w - 1) gap[c][i] = (gap[c][i - 1] + gap[c][i + 1] + gap[c][i - w] + gap[c][i + w]) / 4;
  }
  const copy = inside.map(i => [0, 1, 2].map(c => rgba[(i + shift) * 4 + c] + gap[c][i]));
  inside.forEach((i, k) => { for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.max(0, Math.min(255, copy[k][c])); });
  return true;
}

// Heals a whole stroke in short pieces, so a wire borrows from beside itself all the way along.
export function healStroke(rgba, w, h, pts, r) {
  const walk = [pts[0]];
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k], n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, r / 2));
    for (let i = 1; i <= n; i++) walk.push({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n });
  }
  const disc = (into, p, value) => {
    for (let y = Math.max(0, Math.ceil(p.y - r)); y <= Math.min(h - 1, p.y + r); y++) for (let x = Math.max(0, Math.ceil(p.x - r)); x <= Math.min(w - 1, p.x + r); x++) if ((x - p.x) ** 2 + (y - p.y) ** 2 <= r * r) into[y * w + x] = value;
  };
  const waiting = new Uint8Array(w * h);
  for (const p of walk) disc(waiting, p, 1);
  const all = waiting.slice();
  let healed = false;
  for (let k = 0; k < walk.length; k += 8) {
    const piece = new Uint8Array(w * h);
    for (const p of walk.slice(k, k + 9)) disc(piece, p, 1);
    for (let i = 0; i < piece.length; i++) piece[i] &= waiting[i];
    // A wide window keeps the search local and quick, whatever the size of the photo.
    const reach = Math.round(r * 9), xs = walk.slice(k, k + 9).map(p => p.x), ys = walk.slice(k, k + 9).map(p => p.y);
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - reach)), y0 = Math.max(0, Math.floor(Math.min(...ys) - reach)), x1 = Math.min(w, Math.ceil(Math.max(...xs) + reach)), y1 = Math.min(h, Math.ceil(Math.max(...ys) + reach)), pw = x1 - x0, ph = y1 - y0;
    const part = new Uint8ClampedArray(pw * ph * 4), gone = new Uint8Array(pw * ph);
    for (let y = 0; y < ph; y++) { part.set(rgba.subarray(((y + y0) * w + x0) * 4, ((y + y0) * w + x1) * 4), y * pw * 4); gone.set(piece.subarray((y + y0) * w + x0, (y + y0) * w + x1), y * pw); }
    if (!heal(part, gone, pw, ph, k + 7)) continue;
    healed = true;
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) if (gone[y * pw + x]) { const to = (y + y0) * w + x + x0; waiting[to] = 0; for (let c = 0; c < 3; c++) rgba[to * 4 + c] = part[(y * pw + x) * 4 + c]; }
  }
  return healed ? all : null;
}

// How strongly a lamp lights every part of a scene. `map` holds nearness (0 far, 1 near) with sides of `size`, and `values`
// is the same at the size of the photo with exact edges. The lamp has a place, a reach and its own nearness `z`.
export function lampLight({ map, size }, { values, w: vw, h: vh }, lamp, w, h) {
  const long = Math.max(w, h), deep = 0.6, reach = Math.max(0.02, lamp.r), soft = boxBlur(boxBlur(map, size, size, 7), size, size, 7), out = new Float32Array(w * h), lz = lamp.z * deep + reach * 0.35;
  const at = (x, y) => soft[Math.min(size - 1, Math.max(0, y)) * size + Math.min(size - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const near = values[Math.floor((y + 0.5) / h * vh) * vw + Math.floor((x + 0.5) / w * vw)] / 255, mx = Math.floor((x + 0.5) / w * size), my = Math.floor((y + 0.5) / h * size);
    // Which way the surface faces, from how fast nearness changes around it.
    const nx = -(at(mx + 3, my) - at(mx - 3, my)) * deep * size / 6 * (long / w), ny = -(at(mx, my + 3) - at(mx, my - 3)) * deep * size / 6 * (long / h), nl = Math.hypot(nx, ny, 1);
    const dx = (lamp.x * w - x) / long, dy = (lamp.y * h - y) / long, dz = lz - near * deep, d = Math.hypot(dx, dy, dz) || 1e-6, t = clamp01(1 - d / (reach * 2.2));
    out[y * w + x] = clamp01(t * t * (3 - 2 * t) * 1.35 * (0.3 + 0.7 * Math.max(0, (dx * nx + dy * ny + dz) / nl / d)));
  }
  return out;
}

// How much haze lies over each part of a photo, from 0 to 1, and the colour of that haze. A clear outdoor spot always has
// something dark or colourful nearby, so the darkest channel around a spot shows the haze (He et al.).
export function hazeOf(rgba, w, h) {
  const n = w * h, long = Math.max(w, h), low = new Float32Array(n), grey = new Float32Array(n);
  for (let i = 0; i < n; i++) { const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2]; low[i] = Math.min(r, g, b) / 255; grey[i] = (r * 0.3 + g * 0.59 + b * 0.11) / 255; }
  const r = Math.max(1, Math.round(long / 80));
  const least = (from, count, lines, step, jump) => {
    const to = new Float32Array(n);
    for (let l = 0; l < lines; l++) for (let i = 0; i < count; i++) {
      let v = 1;
      for (let j = Math.max(0, i - r); j <= Math.min(count - 1, i + r); j++) v = Math.min(v, from[l * jump + j * step]);
      to[l * jump + i * step] = v;
    }
    return to;
  };
  const dark = least(least(low, w, h, 1, w), h, w, w, 1);
  // The haze has the colour of the most hazy thousandth of the photo.
  const limit = Float32Array.from(dark).sort()[Math.floor(n * 0.999)], air = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < n; i++) if (dark[i] >= limit) { count++; for (let k = 0; k < 3; k++) air[k] += rgba[i * 4 + k] / 255; }
  for (let k = 0; k < 3; k++) air[k] = Math.max(0.5, air[k] / count);
  const most = Math.max(...air);
  return { map: snapToEdges(dark.map(v => Math.min(1, v / most)), grey, w, h, Math.max(2, Math.round(long / 20)), 1e-3, 1), w, h, air };
}

// Counts how often each level of red, green, blue and light occurs, in 64 steps, and the share of pixels that lost all detail.
export function countLevels(rgba) {
  const bins = [0, 1, 2, 3].map(() => new Array(64).fill(0));
  let all = 0, dark = 0, bright = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    all++; bins[0][r >> 2]++; bins[1][g >> 2]++; bins[2][b >> 2]++; bins[3][Math.floor(0.2126 * r + 0.7152 * g + 0.0722 * b) >> 2]++;
    if (Math.max(r, g, b) <= 2) dark++;
    if (Math.min(r, g, b) >= 253) bright++;
  }
  return { bins, dark: all ? dark / all : 0, bright: all ? bright / all : 0 };
}
