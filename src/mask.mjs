// Pure mask maths. No DOM, so it runs in the page, in the worker and in Node tests.

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

// Labels 4-connected regions of `on`. Returns the label map and one area per label.
function regions(on, w, h) {
  const label = new Int32Array(w * h), areas = [0], stack = [];
  for (let i = 0; i < on.length; i++) {
    if (!on[i] || label[i]) continue;
    const id = areas.length;
    let area = 0;
    stack.push(i);
    label[i] = id;
    while (stack.length) {
      const p = stack.pop(), x = p % w;
      area++;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q >= 0 && q < on.length && on[q] && !label[q]) { label[q] = id; stack.push(q); }
      }
    }
    areas.push(area);
  }
  return { label, areas };
}

// Removes the model's speckle: smooths, drops stray islands, fills pinholes. `seed` is the hovered pixel index, if any.
export function cleanLogits(raw, size, seed = -1) {
  const out = boxBlur(raw, size, size, 1), n = size * size;
  const fg = regions(out.map(v => (v > 0 ? 1 : 0)), size, size);
  const biggest = Math.max(...fg.areas);
  const keep = fg.areas.map((a, id) => id > 0 && (a >= biggest * 0.05 || id === fg.label[seed]));
  for (let i = 0; i < n; i++) if (out[i] > 0 && !keep[fg.label[i]]) out[i] = -4;
  const bg = regions(out.map(v => (v > 0 ? 0 : 1)), size, size);
  for (let i = 0; i < n; i++) if (out[i] <= 0 && bg.areas[bg.label[i]] < biggest * 0.004) out[i] = 4;
  return out;
}

// Bounding box as fractions, or null when the mask is empty.
export function bounds(logits, size) {
  let x0 = size, y0 = size, x1 = -1, y1 = -1, area = 0;
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] <= 0) continue;
    const x = i % size, y = (i / size) | 0;
    area++;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return area ? { x: x0 / size, y: y0 / size, w: (x1 - x0 + 1) / size, h: (y1 - y0 + 1) / size, area: area / logits.length } : null;
}

// Samples a fractional region of the logits at w x h, interpolating before the threshold so edges stay smooth.
export function resample(logits, size, w, h, region = { x: 0, y: 0, w: 1, h: 1 }) {
  const out = new Float32Array(w * h), max = size - 1;
  for (let y = 0; y < h; y++) {
    const fy = Math.min(max, Math.max(0, (region.y + (y + 0.5) / h * region.h) * size - 0.5)), y0 = fy | 0, y1 = Math.min(max, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(max, Math.max(0, (region.x + (x + 0.5) / w * region.w) * size - 0.5)), x0 = fx | 0, x1 = Math.min(max, x0 + 1), tx = fx - x0;
      const a = logits[y0 * size + x0], b = logits[y0 * size + x1], c = logits[y1 * size + x0], d = logits[y1 * size + x1];
      out[y * w + x] = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }
  }
  return out;
}

export const toAlpha = (logits, gain = 0.5) => logits.map(v => clamp01(0.5 + v * gain));

export function iou(a, b) {
  let both = 0, any = 0;
  for (let i = 0; i < a.length; i++) { const p = a[i] > 0, q = b[i] > 0; both += p && q; any += p || q; }
  return any ? both / any : 0;
}

// Mean over a (2r+1) square, clipped at the borders. Cost does not depend on r.
export function boxBlur(src, w, h, r) {
  const pass = (from, n, lines, step, jump) => {
    const to = new Float32Array(from.length);
    for (let l = 0; l < lines; l++) {
      const at = l * jump;
      let sum = 0, count = 0;
      for (let i = 0; i < Math.min(r, n); i++) { sum += from[at + i * step]; count++; }
      for (let i = 0; i < n; i++) {
        if (i + r < n) { sum += from[at + (i + r) * step]; count++; }
        if (i - r > 0) { sum -= from[at + (i - r - 1) * step]; count--; }
        to[at + i * step] = sum / count;
      }
    }
    return to;
  };
  return pass(pass(src, w, h, 1, w), h, w, w, 1);
}

// Guided filter (He et al.): pulls a soft mask onto the edges of the grey photo.
export function snapToEdges(alpha, grey, w, h, r, eps = 1e-3, stretch = 1.6) {
  const mul = (a, b) => a.map((v, i) => v * b[i]);
  const blur = a => boxBlur(a, w, h, r);
  const mg = blur(grey), ma = blur(alpha), cov = blur(mul(grey, alpha)), vari = blur(mul(grey, grey));
  const a = cov.map((v, i) => (v - mg[i] * ma[i]) / (vari[i] - mg[i] * mg[i] + eps));
  const b = ma.map((v, i) => v - a[i] * mg[i]);
  const A = blur(a), B = blur(b);
  // The stretch restores solid insides and clean outsides that the averaging greyed out.
  return grey.map((g, i) => clamp01((A[i] * g + B[i] - 0.5) * stretch + 0.5));
}

// Selects pixels near the colour at (x, y): the touching patch, or every match in the picture.
export function pickColour(rgba, w, h, x, y, tolerance, everywhere) {
  const at = (y * w + x) * 4, r = rgba[at], g = rgba[at + 1], b = rgba[at + 2], limit = tolerance * tolerance * 3;
  const near = i => { const dr = rgba[i * 4] - r, dg = rgba[i * 4 + 1] - g, db = rgba[i * 4 + 2] - b; return dr * dr + dg * dg + db * db <= limit; };
  const out = new Uint8Array(w * h);
  if (everywhere) { for (let i = 0; i < out.length; i++) out[i] = near(i) ? 1 : 0; return out; }
  const stack = [y * w + x];
  while (stack.length) {
    let i = stack.pop();
    const row = i - (i % w);
    while (i > row && !out[i - 1] && near(i - 1)) i--;
    let up = false, down = false;
    for (; i < row + w && !out[i] && near(i); i++) {
      out[i] = 1;
      const u = i - w, d = i + w;
      const goUp = u >= 0 && !out[u] && near(u), goDown = d < out.length && !out[d] && near(d);
      if (goUp && !up) stack.push(u);
      if (goDown && !down) stack.push(d);
      up = goUp; down = goDown;
    }
  }
  return out;
}

// Largest centred crop with the given width/height ratio.
export function centredCrop(w, h, ratio) {
  const cw = Math.min(w, Math.round(h * ratio)), ch = Math.min(h, Math.round(w / ratio));
  return { x: Math.round((w - cw) / 2), y: Math.round((h - ch) / 2), w: cw, h: ch };
}

// Moves crop edges named in `grip` ("n", "se", "move"...) by dx, dy, inside w x h, holding `ratio` when set.
export function dragCrop(crop, grip, dx, dy, w, h, ratio) {
  if (grip === 'move') return { ...crop, x: Math.round(Math.min(w - crop.w, Math.max(0, crop.x + dx))), y: Math.round(Math.min(h - crop.h, Math.max(0, crop.y + dy))) };
  const min = Math.min(16, w, h), west = grip.includes('w'), north = grip.includes('n');
  const horizontal = /[ew]/.test(grip), vertical = /[ns]/.test(grip);
  const maxW = west ? crop.x + crop.w : w - crop.x, maxH = north ? crop.y + crop.h : h - crop.y;
  let cw = Math.min(maxW, Math.max(min, crop.w + (horizontal ? (west ? -dx : dx) : 0)));
  let ch = Math.min(maxH, Math.max(min, crop.h + (vertical ? (north ? -dy : dy) : 0)));
  if (ratio) {
    if (!horizontal) cw = ch * ratio;
    cw = Math.min(cw, maxW, maxH * ratio);
    ch = cw / ratio;
  }
  cw = Math.max(1, Math.round(cw)); ch = Math.max(1, Math.round(ch));
  return { x: Math.round(west ? crop.x + crop.w - cw : crop.x), y: Math.round(north ? crop.y + crop.h - ch : crop.y), w: cw, h: ch };
}

// Final pixel size: the crop scaled so its longest side equals `longest`, or left alone when that is null.
export function outputSize(crop, longest) {
  const k = longest ? longest / Math.max(crop.w, crop.h) : 1;
  return { w: Math.max(1, Math.round(crop.w * k)), h: Math.max(1, Math.round(crop.h * k)) };
}

// Tells a backdrop from a subject. A backdrop is mostly sky, farther away than the rest of the photo, or runs from side to side.
// `near` (0 far, 1 near) and `sky` are square maps with sides of `size`.
export function isBackdrop(logits, n, near, sky, size) {
  let all = 0, inside = 0, outside = 0, above = 0, left = 0, right = 0;
  for (let y = 0; y < n; y++) {
    left += logits[y * n + 1] > 0;
    right += logits[y * n + n - 2] > 0;
    for (let x = 0; x < n; x++) {
      const i = Math.floor(y / n * size) * size + Math.floor(x / n * size);
      if (logits[y * n + x] > 0) { all++; inside += near[i]; above += sky[i]; } else outside += near[i];
    }
  }
  return above / all > 0.5 || inside / all < outside / (n * n - all) || Math.min(left, right) > n / 2;
}

// True for ground, bushes and other surroundings that are near but are no subject: they run along the borders of the
// picture, or reach from near to far. `depthAt` gives the nearness of a pixel of the mask.
export function isGround(logits, size, depthAt) {
  const side = at => { let k = 0; for (let j = 0; j < size; j++) k += logits[at(j)] > 0; return k / size; }, last = size - 1;
  const bottom = side(j => last * size + j), edge = bottom + side(j => j) + side(j => j * size) + side(j => j * size + last), b = bounds(logits, size);
  let n = 0, sum = 0, squares = 0;
  logits.forEach((v, i) => { if (v > 0) { const d = depthAt(i); n++; sum += d; squares += d * d; } });
  const uneven = n ? Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)) : 0, fill = b ? b.area / b.w / b.h : 0;
  return bottom > 0.9 || edge > 1.2 || (edge > 0.8 && fill < 0.5) || (edge > 0.3 && uneven > 0.18);
}
// Places that are nearer than what is around them, the clearest first, as fractions of the picture. Whatever `known`
// holds is left out, so that a large thing does not hide a small one next to it.
export function standouts(near, size, known = new Uint8Array(size * size), most = 14, cells = 64) {
  const blur = map => boxBlur(map, size, size, Math.round(size / 10)), share = blur(Float32Array.from(known, v => 1 - v)), blurred = blur(near.map((v, i) => v * (1 - known[i]))), spots = [];
  for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) {
    const i = Math.floor((y + 0.5) / cells * size) * size + Math.floor((x + 0.5) / cells * size), by = near[i] - blurred[i] / share[i];
    if (!known[i] && by > 0.05) spots.push({ x: (x + 0.5) / cells, y: (y + 0.5) / cells, by });
  }
  const kept = [];
  for (const s of spots.sort((a, b) => b.by - a.by)) if (kept.length < most && kept.every(k => Math.hypot(k.x - s.x, k.y - s.y) > 0.05)) kept.push(s);
  return kept;
}
