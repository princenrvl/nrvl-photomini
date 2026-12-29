// Fills a hole with matching texture from the rest of the picture (PatchMatch, Barnes et al. 2009, from coarse to fine).
// No DOM, so it runs in a worker and in Node tests.
const R = 3; // patches are 7 x 7

function half({ rgb, hole, w, h }) {
  const hw = Math.ceil(w / 2), hh = Math.ceil(h / 2), out = new Float32Array(hw * hh * 3), gone = new Uint8Array(hw * hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) {
    const to = y * hw + x, sum = [0, 0, 0];
    let n = 0;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const i = Math.min(h - 1, y * 2 + dy) * w + Math.min(w - 1, x * 2 + dx);
      if (hole[i]) { gone[to] = 1; continue; }
      n++;
      for (let c = 0; c < 3; c++) sum[c] += rgb[i * 3 + c];
    }
    if (n) for (let c = 0; c < 3; c++) out[to * 3 + c] = sum[c] / n;
  }
  return { rgb: out, hole: gone, w: hw, h: hh };
}
function grown(hole, w, h, r) {
  const pass = (from, n, lines, step, jump) => { const to = new Uint8Array(from.length); for (let l = 0; l < lines; l++) for (let i = 0, last = -1e9, at = l * jump; i < n; i++) { if (from[at + i * step]) last = i; if (i - last <= r) to[at + i * step] = 1; } for (let l = 0; l < lines; l++) for (let i = n - 1, last = 1e9, at = l * jump; i >= 0; i--) { if (from[at + i * step]) last = i; if (last - i <= r) to[at + i * step] = 1; } return to; };
  return pass(pass(hole, w, h, 1, w), h, w, w, 1);
}
// A first guess: colours creep in from the edge, one ring at a time.
function creep({ rgb, hole, w, h }) {
  const left = hole.slice();
  let ring = [];
  for (let i = 0; i < left.length; i++) if (left[i]) ring.push(i);
  while (ring.length) {
    const done = [], rest = [];
    for (const i of ring) {
      const x = i % w, y = (i / w) | 0, sum = [0, 0, 0];
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy, j = v * w + u; if (u >= 0 && v >= 0 && u < w && v < h && !left[j]) { n++; for (let c = 0; c < 3; c++) sum[c] += rgb[j * 3 + c]; } }
      if (n) { done.push(i); for (let c = 0; c < 3; c++) rgb[i * 3 + c] = sum[c] / n; } else rest.push(i);
    }
    if (!done.length) return;
    for (const i of done) left[i] = 0;
    ring = rest;
  }
}

function solve(level, from, random, rounds) {
  const { rgb, hole, w, h } = level, n = w * h, touched = grown(hole, w, h, R), good = new Uint8Array(n), sources = [], todo = [];
  for (let y = R; y < h - R; y++) for (let x = R; x < w - R; x++) { const i = y * w + x; if (touched[i]) todo.push(i); else { good[i] = 1; sources.push(i); } }
  if (sources.length < 20 || !todo.length) return null;
  const near = new Int32Array(n).fill(-1), costs = new Float32Array(n);
  const trust = Float32Array.from(hole, v => (v ? 0.35 : 1)); // real pixels count for more than guessed ones
  const cost = (a, b, most) => {
    let sum = 0;
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R, p = a + dy * w - R, q = (b + dy * w - R) * 3; dx <= R; dx++, p++, q += 3) {
        const r = rgb[p * 3] - rgb[q], g = rgb[p * 3 + 1] - rgb[q + 1], u = rgb[p * 3 + 2] - rgb[q + 2];
        sum += (r * r + g * g + u * u) * trust[p];
      }
      if (sum >= most) return Infinity;
    }
    return sum;
  };
  for (const i of todo) {
    let start = -1;
    if (from) {
      // The coarser answer, twice as large, gives the starting point.
      const x = i % w, y = (i / w) | 0, k = from.near[Math.min(from.h - 1, y >> 1) * from.w + Math.min(from.w - 1, x >> 1)];
      if (k >= 0) { start = Math.min(h - R - 1, ((k / from.w) | 0) * 2 + (y & 1)) * w + Math.min(w - R - 1, k % from.w * 2 + (x & 1)); if (!good[start]) start = -1; }
    }
    near[i] = start >= 0 ? start : sources[(random() * sources.length) | 0];
  }
  const vote = () => {
    const sum = new Float32Array(n * 3), weight = new Float32Array(n);
    for (const i of todo) {
      const k = near[i], strong = 1 / (1 + costs[i] * 0.02);
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const p = i + dy * w + dx;
        if (!hole[p]) continue;
        const q = (k + dy * w + dx) * 3, s = strong / (1 + dx * dx + dy * dy);
        weight[p] += s;
        for (let c = 0; c < 3; c++) sum[p * 3 + c] += rgb[q + c] * s;
      }
    }
    for (let p = 0; p < n; p++) if (weight[p]) for (let c = 0; c < 3; c++) rgb[p * 3 + c] = sum[p * 3 + c] / weight[p];
  };
  if (from) vote();
  for (let round = 0; round < rounds; round++) {
    for (const i of todo) costs[i] = cost(i, near[i], Infinity);
    for (let pass = 0; pass < 2; pass++) {
      const step = pass ? -1 : 1;
      for (let k = 0; k < todo.length; k++) {
        const i = todo[pass ? todo.length - 1 - k : k];
        const attempt = j => { if (j < 0 || j >= n || !good[j] || j === near[i]) return; const c = cost(i, j, costs[i]); if (c < costs[i]) { costs[i] = c; near[i] = j; } };
        if (near[i - step] >= 0) attempt(near[i - step] + step);
        if (near[i - step * w] >= 0) attempt(near[i - step * w] + step * w);
        for (let r = Math.max(w, h) / 2; r >= 1; r /= 2.5) {
          const x = near[i] % w + Math.round((random() * 2 - 1) * r), y = ((near[i] / w) | 0) + Math.round((random() * 2 - 1) * r);
          if (x >= R && y >= R && x < w - R && y < h - R) attempt(y * w + x);
        }
      }
    }
    vote();
  }
  return { near, w, h };
}

// Changes rgba where `hole` is set. Returns false when too little of the picture is left to borrow from.
export function fillHole(rgba, hole, w, h, seed = 7) {
  const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const rgb = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = rgba[i * 4 + c];
  const levels = [{ rgb, hole, w, h }];
  while (Math.min(levels.at(-1).w, levels.at(-1).h) > 44) levels.push(half(levels.at(-1)));
  // Work is done at up to this size. Larger levels only copy the detail that the answer points to.
  const fine = levels.findIndex(l => Math.max(l.w, l.h) <= 760);
  let answer = null;
  for (let k = levels.length - 1; k >= 0; k--) {
    if (!answer) creep(levels[k]);
    const next = solve(levels[k], answer, random, k < fine ? 0 : k === levels.length - 1 ? 14 : k === fine ? 3 : 6);
    if (!next && answer) return false;
    answer = next;
  }
  if (!answer) return false;
  for (let i = 0; i < w * h; i++) if (hole[i]) for (let c = 0; c < 3; c++) rgba[i * 4 + c] = rgb[i * 3 + c];
  return true;
}
export { grown };
