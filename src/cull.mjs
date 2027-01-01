// Choosing the best of many photos: what belongs together, which shot is the sharpest and best lit, and what is wrong with the rest.
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const at = (list, k) => { const s = Float64Array.from(list).sort(), i = k * (s.length - 1), f = Math.floor(i); return s[f] + (s[Math.min(s.length - 1, f + 1)] - s[f]) * (i - f); };

function soften(v, w, h, sigma) {
  const r = Math.ceil(3 * sigma), k = []; let sum = 0;
  for (let i = -r; i <= r; i++) { k.push(Math.exp(-(i * i) / (2 * sigma * sigma))); sum += k.at(-1); }
  const pass = (from, n, m, step, next) => {
    const out = new Float64Array(from.length);
    for (let y = 0; y < m; y++) for (let x = 0; x < n; x++) { let t = 0; for (let i = -r; i <= r; i++) t += k[i + r] * from[y * next + clamp(x + i, 0, n - 1) * step]; out[y * next + x * step] = t / sum; }
    return out;
  };
  return pass(pass(v, w, h, 1, w), h, w, w, 1);
}

const TILES = 10, SIDE = 40, SHIFT = 4, INNER = SIDE - 2 * SHIFT, AREAS = 4;
/// The colour of each area without its brightness, so a darker shot of the same scene still matches.
function tintOf(ink, n) {
  const k = (AREAS * AREAS) / (255 * n);
  return Array.from(ink, (v, i) => { const a = i - (i % 3); return (v * k + 0.05) / ((ink[a] + ink[a + 1] + ink[a + 2]) * k + 0.15); });
}
/// Measures one photo, best about 640 pixels long: how sharp it is, its light, and its rough shapes.
export function look(rgba, w, h) {
  const n = w * h, v = new Float64Array(n), cell = new Float64Array(SIDE * SIDE), count = new Float64Array(SIDE * SIDE), ink = new Float64Array(AREAS * AREAS * 3);
  let full = 0;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    v[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    full += (r > 251) + (g > 251) + (b > 251);
    const c = Math.floor((Math.floor(i / w) * SIDE) / h) * SIDE + Math.floor(((i % w) * SIDE) / w);
    cell[c] += v[i]; count[c]++;
    const a = (Math.floor((Math.floor(i / w) * AREAS) / h) * AREAS + Math.floor(((i % w) * AREAS) / w)) * 3;
    ink[a] += r; ink[a + 1] += g; ink[a + 2] += b;
  }
  // Blur takes fine detail away and leaves coarse detail, whatever the photo shows. Shake does so in one direction, so the weaker one counts.
  const fine = soften(v, w, h, 0.7), coarse = soften(v, w, h, 2.2), sums = new Float64Array(TILES * TILES * 5);
  for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) {
    const i = y * w + x, t = (Math.floor((y * TILES) / h) * TILES + Math.floor((x * TILES) / w)) * 5;
    sums[t] += (fine[i] - fine[i - 1]) ** 2; sums[t + 1] += (fine[i] - fine[i - w]) ** 2;
    sums[t + 2] += (coarse[i] - coarse[i - 1]) ** 2; sums[t + 3] += (coarse[i] - coarse[i - w]) ** 2; sums[t + 4]++;
  }
  const ratio = [], detail = [];
  for (let t = 0; t < sums.length; t += 5) {
    const k = Math.max(1, sums[t + 4]), [a, b, c, d] = [0, 1, 2, 3].map(j => sums[t + j] / k);
    ratio.push(Math.min((a + 1e-6) / (c + 2e-5), (b + 1e-6) / (d + 2e-5))); detail.push(c + d);
  }
  // The sharpest busy parts, so a soft background or an empty sky is fine, together with the middle, where the subject usually is.
  const busy = Math.max(at(detail, 0.5), Math.max(...detail) * 0.05), sharpest = at(ratio.filter((_, i) => detail[i] >= busy), 0.8);
  let middle = 0, weight = 1e-9;
  ratio.forEach((q, i) => { const g = Math.exp(-(((Math.floor(i / TILES) - 4.5) / 2.6) ** 2 + ((i % TILES - 4.5) / 2.6) ** 2) / 2) * Math.sqrt(detail[i]) + 1e-12; middle += q * g; weight += g; });
  for (let i = 0; i < cell.length; i++) cell[i] = Math.sqrt((count[i] ? cell[i] / count[i] : 0) + 0.01);
  const wide = soften(cell, SIDE, SIDE, 5);
  return { sharp: (Math.log(sharpest) + Math.log(middle / weight)) / 2, high: at(v, 0.98), full: full / (3 * n), shape: cell.map((c, i) => c - wide[i]), tint: tintOf(ink, n) };
}

function part(shape, dx, dy) {
  const out = new Float64Array(INNER * INNER); let mean = 0, square = 0;
  for (let y = 0; y < INNER; y++) for (let x = 0; x < INNER; x++) { const q = shape[(y + dy) * SIDE + x + dx]; out[y * INNER + x] = q; mean += q; square += q * q; }
  mean /= out.length;
  const spread = Math.sqrt(Math.max(0, square / out.length - mean * mean)) + 0.008;
  return out.map(q => (q - mean) / spread);
}
const middleOf = s => part(s.shape, SHIFT, SHIFT), shifts = s => Array.from({ length: (2 * SHIFT + 1) ** 2 }, (_, i) => part(s.shape, i % (2 * SHIFT + 1), Math.floor(i / (2 * SHIFT + 1))));
const fit = (one, all) => Math.max(...all.map(two => { let s = 0; for (let i = 0; i < one.length; i++) s += one[i] * two[i]; return s / one.length; }));
/// How alike the shapes in two photos are, at the best small shift: 1 is the same picture.
export const alike = (a, b) => fit(middleOf(a), shifts(b));

const SAME = 0.38, TINT = 0.05, NEAR = 20, LATER = 600;
const tintGap = (a, b) => a.tint.reduce((t, v, i) => t + Math.abs(v - b.tint[i]), 0) / a.tint.length;
/// Puts photos of one scene together. `shots` are in the order they were taken, with `time` in seconds when it is known.
export function group(shots) {
  const groups = [], middles = shots.map(middleOf);
  shots.forEach((s, i) => {
    const all = shifts(s);
    let best = null, most = SAME;
    for (const g of groups) {
      const last = g.at(-1);
      if (i - last > NEAR || (s.time != null && shots[last].time != null && Math.abs(s.time - shots[last].time) > LATER) || tintGap(s, shots[last]) > TINT) continue;
      const near = g.slice(-4), score = near.reduce((t, j) => t + fit(middles[j], all), 0) / near.length;
      if (score >= most) { most = score; best = g; }
    }
    if (best) best.push(i); else groups.push([i]);
  });
  return groups;
}

const BLURRY = 0.57, DARK = 0.43, BRIGHT = 0.08;
/// Which shot of a group to keep, and a note for each. `shut` is true when somebody has their eyes closed.
export function choose(shots) {
  const least = Math.min(...shots.map(s => s.full)), high = Math.max(...shots.map(s => s.high));
  // Each fault as a loss of sharpness of the same weight, so the largest one names the shot.
  const over = s => 8 * Math.max(0, s.full - least - 0.005), under = s => 6 * Math.max(0, 0.55 * high - s.high), score = s => s.sharp - over(s) - under(s) - (s.shut ? 3 : 0);
  const keep = shots.reduce((b, s, i) => (score(s) > score(shots[b]) ? i : b), 0), top = shots[keep];
  const alone = s => (s.shut ? 'Eyes closed' : s.sharp < BLURRY ? 'Blurry' : s.high < DARK ? 'Dark' : s.full > BRIGHT ? 'Very bright' : '');
  return { keep, notes: shots.map((s, i) => {
    if (i === keep) return alone(s);
    if (s.shut && !top.shut) return 'Eyes closed';
    const faults = [[top.sharp - s.sharp, 'Less sharp'], [over(s) - over(top), 'Too bright'], [under(s) - under(top), 'Too dark']].sort((a, b) => b[0] - a[0]);
    return faults[0][0] > 0.3 ? faults[0][1] : 'Similar';
  }) };
}
