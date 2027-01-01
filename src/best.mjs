// What a photo needs to look its best, worked out with plain maths. The same as mac/Sources/PhotoCore/Best.swift.
import { autoTone, neutralise } from './looks.mjs';
import { boxBlur } from './mask.mjs';

// Straight edges: neighbouring pixels whose edges point the same way, joined, and kept when they form something long and
// thin. Each has a direction in degrees and a length, where the long side of the photo is 1.
function edges(rgba, w, h) {
  const n = w * h, long = Math.max(w, h), strength = new Float32Array(n), way = new Float32Array(n), out = [];
  if (w < 3 || h < 3) return out;
  const grey = boxBlur(Float32Array.from({ length: n }, (_, i) => rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.59 + rgba[i * 4 + 2] * 0.11), w, h, 1);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, dx = grey[i + 1] - grey[i - 1], dy = grey[i + w] - grey[i - w];
    strength[i] = Math.sqrt(dx * dx + dy * dy); way[i] = Math.atan2(dy, dx);
  }
  const need = Math.max(6, strength.toSorted()[Math.floor(n * 0.8)]), used = new Uint8Array(n), seeds = [];
  for (let i = 0; i < n; i++) if (strength[i] > need) seeds.push(i);
  for (const s of seeds.sort((a, b) => strength[b] - strength[a] || a - b)) {
    if (used[s]) continue;
    const line = [s];
    let sx = Math.cos(way[s]), sy = Math.sin(way[s]);
    used[s] = 1;
    for (let k = 0; k < line.length; k++) {
      const i = line[k], mean = Math.atan2(sy, sx);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const j = i + dy * w + dx; // the outermost pixels have no strength, so this never leaves the photo
        if (used[j] || strength[j] <= need) continue;
        const a = way[j], d = Math.abs(a - mean);
        if (Math.min(d, 2 * Math.PI - d) < 0.3) { used[j] = 1; line.push(j); sx += Math.cos(a); sy += Math.sin(a); }
      }
    }
    if (line.length < long * 0.04) continue;
    let mx = 0, my = 0, all = 0, xx = 0, xy = 0, yy = 0, low = 0, high = 0;
    for (const i of line) { const m = strength[i]; mx += i % w * m; my += Math.floor(i / w) * m; all += m; }
    mx /= all; my /= all;
    for (const i of line) { const m = strength[i], x = i % w - mx, y = Math.floor(i / w) - my; xx += x * x * m; xy += x * y * m; yy += y * y * m; }
    const t = 0.5 * Math.atan2(2 * xy, xx - yy), c = Math.cos(t), v = Math.sin(t);
    for (const i of line) { const u = (i % w - mx) * c + (Math.floor(i / w) - my) * v; low = Math.min(low, u); high = Math.max(high, u); }
    const length = high - low, thick = Math.sqrt(Math.max(0, xx * v * v - 2 * xy * v * c + yy * c * c) / all);
    if (length >= long * 0.045 && thick <= Math.max(1.3, length * 0.02)) out.push({ way: Math.atan2(v, c) * 180 / Math.PI, length: length / long });
  }
  return out;
}

// How far to turn a photo so that it stands straight, in degrees. 0 when its edges do not prove that it is crooked.
export function straighten(rgba, w, h) {
  const lines = edges(rgba, w, h), off = v => Math.abs(v - 180 * Math.floor(v / 180 + 0.5));
  const score = (angle, width) => {
    let up = 0, flat = 0, count = 0;
    for (const l of lines) {
      const e = off(l.way + angle), f = off(l.way + angle - 90);
      up += l.length * Math.exp(-f * f / width / width); flat += l.length * Math.exp(-e * e / width / width);
      if (Math.min(e, f) < 1.2) count++;
    }
    return { best: up + 0.6 * flat, sum: up + flat, count }; // level lines count less, because a road or a roof seen from the side is not level
  };
  const search = (from, to, step, width) => {
    let best = -1, at = 0;
    for (let k = from; k <= to; k++) { const a = k * step, v = score(a, width).best * (1 - 0.008 * Math.abs(a)); if (v > best) { best = v; at = a; } }
    return at;
  };
  const rough = Math.round(search(-30, 30, 0.5, 1.5) * 10), angle = Math.round(search(rough - 8, rough + 8, 0.1, 0.8) * 10) / 10, s = score(angle, 0.8);
  let next = 0;
  for (let k = -30; k <= 30; k++) if (Math.abs(k * 0.5 - angle) > 2.5) next = Math.max(next, score(k * 0.5, 0.8).best);
  // A bigger turn needs more proof.
  return Math.abs(angle) >= 0.7 && s.count >= 4 && s.sum >= 0.5 + 0.03 * Math.abs(angle) && s.best > next ? angle : 0;
}

// Light, haze and colour cast, each as the sliders that mend it. Null when there is nothing to mend.
export function fixLight(rgba) {
  const n = rgba.length / 4, out = { light: null, haze: null, cast: null };
  if (!n) return out;
  const light = new Float32Array(n), least = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2]; light[i] = (r * 0.3 + g * 0.59 + b * 0.11) / 255; least[i] = Math.min(r, g, b); }
  const order = light.toSorted(), at = share => order[Math.min(n - 1, Math.floor(n * share))];
  const low = at(0.02), middle = at(0.5), high = at(0.98), fine = low < 0.08 && high > 0.85 && middle > 0.22 && middle < 0.72;
  // Without bright parts a photo got too little light, so open it up first, by at most one and a half stops. What is still dark then is dark on purpose.
  const gain = Math.min(2 ** (1.5 / 2.2), Math.max(1, 0.88 / Math.max(0.01, high))), t = autoTone(gain === 1 ? rgba : rgba.map((v, i) => (i % 4 === 3 ? v : Math.round(Math.min(255, v * gain)))));
  if (!t) return out;
  const { dehaze, ...set } = t;
  if (set.brightness > 0) set.brightness = Math.round(set.brightness * Math.min(1, Math.max(0, (1 - high * gain) / 0.35)));
  set.exposure = Math.round(50 * 2.2 * Math.log2(gain));
  if (!fine && Object.values(set).some(Boolean)) out.light = set;
  // Thick haze leaves no dark pixel at all, and then the usual limit of 40 is too shy.
  const veil = least.toSorted()[Math.floor(n / 50)] / 255;
  if (dehaze > 0) out.haze = { dehaze: dehaze < 40 ? dehaze : Math.round(Math.min(80, 40 + Math.max(0, veil - 0.4) * 150)) };
  // A colour cast shows in the bright, pale parts. Without enough of those, colours stay.
  const from = at(0.85), sum = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (light[i] < from) continue;
    const c = [rgba[i * 4] / 255, rgba[i * 4 + 1] / 255, rgba[i * 4 + 2] / 255], most = Math.max(...c), few = Math.min(...c);
    if (few <= 0.97 && (most - few) / Math.max(0.01, most) <= 0.45) { c.forEach((v, k) => { sum[k] += v; }); count++; }
  }
  if (count > n * 0.05) {
    const c = sum.map(v => v / count), most = Math.max(...c);
    if ((most - Math.min(...c)) / most > 0.2) { const g = neutralise(c); out.cast = { warmth: Math.round(g.warmth * 0.6), tint: Math.round(g.tint * 0.6) }; }
  }
  return out;
}
