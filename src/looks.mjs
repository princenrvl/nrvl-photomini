// Colour maths. No DOM, so it runs in the page and in Node tests.
// Every adjustment and filter is baked into one 3D table, so any mix of them costs the same to draw.

export const NEUTRAL = {
  exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, warmth: 0, tint: 0, saturation: 0, vibrance: 0, hue: 0, dehaze: 0, texture: 0, sharpness: 0, grain: 0, blur: 0, bokeh: 0,
  curves: null, mixer: null,
  wash: 0, washColour: '#c2203a', look: null, lookAmount: 100, picture: null, pictureAmount: 100, blend: 'screen', place: 'cover',
  solid: 0, solidColour: '#f4f4f2',
};
const TONES = ['exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'warmth', 'tint', 'saturation', 'vibrance', 'hue', 'curves', 'mixer', 'wash'];
export const changesColour = m => TONES.some(k => m[k]) || Boolean(m.look && m.lookAmount);
// Changes that need the pixels around a spot, or its place in the photo, so a table of colours cannot hold them.
export const changesDetail = m => Boolean(m.sharpness || m.texture || m.dehaze || m.grain);
export const hasLook = m => changesColour(m) || changesDetail(m) || Boolean( m.blur || m.bokeh || m.solid || (m.picture && m.pictureAmount));

const clamp = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;
const ramp = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const luma = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const curve = v => (v < 0.5 ? 2 * v * v : 1 - 2 * (1 - v) * (1 - v));
export const rgbOf = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);

// A smooth line through the points of a curve that never overshoots them, as 256 steps.
export function curveTable(points) {
  const p = points.toSorted((a, b) => a[0] - b[0]), n = p.length, slope = [], bend = [];
  for (let i = 0; i < n - 1; i++) slope.push((p[i + 1][1] - p[i][1]) / Math.max(1e-6, p[i + 1][0] - p[i][0]));
  for (let i = 0; i < n; i++) { const a = slope[i - 1] ?? slope[i], b = slope[i] ?? a; bend.push(a * b <= 0 ? 0 : 2 * a * b / (a + b)); }
  return Float32Array.from({ length: 256 }, (_, k) => {
    const x = k / 255;
    if (x <= p[0][0]) return clamp(p[0][1]);
    if (x >= p[n - 1][0]) return clamp(p[n - 1][1]);
    const i = p.findIndex(q => q[0] > x) - 1, d = p[i + 1][0] - p[i][0], t = (x - p[i][0]) / d, u = 1 - t;
    return clamp(p[i][1] * (1 + 2 * t) * u * u + d * bend[i] * t * u * u + p[i + 1][1] * t * t * (3 - 2 * t) - d * bend[i + 1] * t * t * u);
  });
}
const tables = new WeakMap(); // the same curves are read once for each of the 15,625 colours in a table
const readCurves = curves => { if (!tables.has(curves)) tables.set(curves, Object.fromEntries(Object.entries(curves).map(([k, points]) => [k, curveTable(points)]))); return tables.get(curves); };
const along = (table, v) => { if (!table) return v; const f = clamp(v) * 255, i = Math.min(254, f | 0); return mix(table[i], table[i + 1], f - i); };

function toHsl([r, g, b]) {
  const top = Math.max(r, g, b), low = Math.min(r, g, b), d = top - low, l = (top + low) / 2;
  if (d < 1e-6) return [0, 0, l];
  const h = top === r ? ((g - b) / d + 6) % 6 : top === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1) || 1), l];
}
function fromHsl(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, f = n => { const k = (n + h / 60 + 12) % 6; return l - c / 2 + c * clamp(Math.min(k, 4 - k)); };
  return [f(2), f(0), f(4)].map(clamp);
}
// Eight colours that can be changed on their own. Neighbours share the hues between them, so nothing bands.
export const HUES = { red: 0, orange: 30, yellow: 60, green: 120, aqua: 180, blue: 225, purple: 275, pink: 325 };
const HUE_LIST = Object.entries(HUES);
function mixHues(c, mixer, turn) {
  let [h, s, l] = toHsl(c);
  if (s < 0.004) return c;
  let dh = 0, ds = 0, dl = 0;
  if (mixer) {
    const i = HUE_LIST.findLastIndex(([, at]) => h >= at), [a, from] = HUE_LIST[i], [b, to] = HUE_LIST[(i + 1) % 8], t = (h - from) / ((to - from + 360) % 360);
    for (const [name, part] of [[a, 1 - t], [b, t]]) { const m = mixer[name]; if (m) { dh += m[0] * part; ds += m[1] * part; dl += m[2] * part; } }
  }
  const strong = Math.min(1, (Math.max(...c) - Math.min(...c)) * 4); // near-greys barely move, which keeps noise quiet
  h = (h + turn + dh * 0.45 + 720) % 360;
  s = clamp(s * (1 + ds / 100));
  l = clamp(l * (1 + dl / 100 * 0.6 * strong));
  return fromHsl(h, s, l);
}

// Applies the sliders (-100 to 100) to one sRGB colour (0 to 1).
export function adjust(rgb, m) {
  const w = m.warmth / 100, t = m.tint / 100;
  const gains = [1 + 0.6 * w + 0.12 * t, 1 - 0.2 * t, 1 - 0.6 * w + 0.12 * t], even = luma(gains);
  const k = 2 ** (m.brightness / 40), open = 2 ** (m.exposure / 50); // exposure is two stops each way
  // This curve keeps black and white in place, so skies do not clip when they brighten.
  let c = rgb.map((v, i) => { const l = clamp(v ** 2.2 * gains[i] / even * open); return (l * k / (1 + l * (k - 1))) ** (1 / 2.2); });
  const amount = m.contrast / 100;
  c = c.map(v => (amount > 0 ? mix(v, curve(v), amount) : mix(v, 0.5, -amount * 0.6)));
  const l = luma(c), lift = 1 + m.highlights / 100 * 0.45 * ramp(0.35, 1, l) + m.shadows / 100 * 0.9 * (1 - ramp(0, 0.55, l));
  c = c.map(v => clamp(v * lift));
  if (m.curves) { const t = readCurves(m.curves); c = c.map((v, i) => along(t.all, along(t[['red', 'green', 'blue'][i]], v))); }
  const grey = luma(c), colourful = Math.max(...c) - Math.min(...c), s = 1 + m.saturation / 100 + m.vibrance / 100 * (1 - colourful);
  c = c.map(v => clamp(grey + (v - grey) * Math.max(0, s)));
  if (m.mixer || m.hue) c = mixHues(c, m.mixer, m.hue);
  if (!m.wash) return c;
  const film = rgbOf(m.washColour), light = luma(c);
  return c.map((v, i) => clamp(mix(v, film[i] * (0.3 + 0.9 * light), m.wash / 100)));
}

// Built-in filters, written for PhotoMini as formulas: nothing here is copied from a LUT pack.
const recipe = (settings, tone = c => c) => rgb => tone(adjust(rgb, { ...NEUTRAL, ...settings }));
const split = (dark, light, amount) => c => { const l = luma(c); return c.map((v, i) => clamp(v + (mix(dark[i], light[i], l) - 0.5) * amount)); };
const fade = (floor, ceiling) => c => c.map(v => mix(floor, ceiling, v));
const mono = weights => c => { const l = clamp(c[0] * weights[0] + c[1] * weights[1] + c[2] * weights[2]); return [l, l, l]; };
const chain = (...steps) => c => steps.reduce((v, step) => step(v), c);
export const GROUPS = ['Portrait', 'Landscape', 'City and night', 'Film', 'Black and white', 'Mine'];
const idOf = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
// The filters packed in luts.bin: three bytes per colour. A table is unpacked the first time its filter is used.
export function unpackLooks({ size, looks }, bytes) {
  const length = size ** 3 * 3;
  return looks.map(({ name, group }, i) => {
    let table;
    return { id: idOf(name), group, name, size, get table() { return (table ??= widen(bytes.subarray(i * length, (i + 1) * length))); } };
  });
}
// Bytes to the four floats per colour that `sample` reads, and back.
export const widen = bytes => Float32Array.from({ length: bytes.length / 3 * 4 }, (_, i) => (i % 4 === 3 ? 1 : bytes[(i >> 2) * 3 + i % 4] / 255));
export const narrow = table => Uint8Array.from({ length: table.length / 4 * 3 }, (_, i) => Math.round(clamp(table[((i / 3) | 0) * 4 + i % 3]) * 255));

export const LOOKS = [
  ['Landscape', 'Golden hour', recipe({ warmth: 45, contrast: 18, vibrance: 25, highlights: -10 }, split([0.45, 0.42, 0.55], [0.62, 0.54, 0.38], 0.3))],
  ['City and night', 'Teal and amber', recipe({ contrast: 28, vibrance: 15 }, split([0.3, 0.52, 0.62], [0.66, 0.52, 0.36], 0.42))],
  ['Landscape', 'Moody green', recipe({ contrast: 22, saturation: -28, brightness: -14 }, split([0.42, 0.54, 0.5], [0.56, 0.54, 0.44], 0.34))],
  ['City and night', 'Night city', recipe({ contrast: 30, brightness: -18, warmth: -22 }, split([0.38, 0.42, 0.72], [0.56, 0.48, 0.62], 0.36))],
  ['Film', 'Faded print', recipe({ saturation: -22, warmth: 12 }, chain(split([0.48, 0.5, 0.56], [0.56, 0.52, 0.44], 0.24), fade(0.1, 0.94)))],
  ['Portrait', 'Soft pastel', recipe({ contrast: -25, brightness: 22, saturation: -12, shadows: 20 }, split([0.56, 0.5, 0.56], [0.54, 0.52, 0.5], 0.2))],
  ['Portrait', 'Rose dusk', recipe({ contrast: 12, tint: 24, warmth: 14 }, split([0.52, 0.42, 0.6], [0.6, 0.5, 0.5], 0.28))],
  ['Landscape', 'Arctic', recipe({ warmth: -34, contrast: 16, brightness: 8, saturation: -14 }, split([0.42, 0.5, 0.6], [0.48, 0.52, 0.56], 0.22))],
  ['Landscape', 'Vivid', recipe({ contrast: 24, vibrance: 55, saturation: 10 })],
  ['City and night', 'Silver bleach', recipe({ contrast: 48, saturation: -58 })],
  ['Black and white', 'Soft mono', chain(mono([0.35, 0.5, 0.15]), fade(0.05, 0.97))],
  ['Black and white', 'Hard mono', chain(mono([0.55, 0.4, 0.05]), recipe({ contrast: 70 }))],
  ['Black and white', 'Sepia', chain(mono([0.4, 0.45, 0.15]), c => [clamp(c[0] * 1.08 + 0.03), clamp(c[1] * 0.93 + 0.01), clamp(c[2] * 0.74)])],
].map(([group, name, colour]) => ({ id: idOf(name), group, name, colour }));

export const GRID = 25;
// Four floats per colour, red changing fastest: the order that .cube files and WebGL both use.
export function bake(m, n = GRID) {
  const out = new Float32Array(n ** 3 * 4), strength = m.lookAmount / 100;
  for (let b = 0, at = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++, at += 4) {
    const c = adjust([r / (n - 1), g / (n - 1), b / (n - 1)], m);
    const l = !m.look ? c : m.look.colour ? m.look.colour(c) : sample(m.look.table, m.look.size, c);
    for (let i = 0; i < 3; i++) out[at + i] = mix(c[i], l[i], strength);
    out[at + 3] = 1;
  }
  return out;
}

// Reads a colour from a table, blending its eight neighbours.
export function sample(table, n, [r, g, b]) {
  const x = clamp(r) * (n - 1), y = clamp(g) * (n - 1), z = clamp(b) * (n - 1);
  const x0 = Math.min(n - 2, x | 0), y0 = Math.min(n - 2, y | 0), z0 = Math.min(n - 2, z | 0), fx = x - x0, fy = y - y0, fz = z - z0;
  const at = (z0 * n * n + y0 * n + x0) * 4, up = n * 4, back = n * n * 4, out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const p = at + i;
    const near = mix(mix(table[p], table[p + 4], fx), mix(table[p + up], table[p + up + 4], fx), fy);
    const far = mix(mix(table[p + back], table[p + back + 4], fx), mix(table[p + back + up], table[p + back + up + 4], fx), fy);
    out[i] = mix(near, far, fz);
  }
  return out;
}

// Reads a 3D .cube LUT. Throws a message a person can act on.
export function parseCube(text, name) {
  let size = 0, low = [0, 0, 0], high = [1, 1, 1];
  const values = [];
  for (const line of text.split(/\r?\n/)) {
    const words = line.trim().split(/\s+/);
    if (!words[0] || words[0][0] === '#' || words[0] === 'TITLE') continue;
    if (words[0] === 'LUT_1D_SIZE') throw new Error('this is a 1D LUT, and PhotoMini reads 3D ones');
    if (words[0] === 'LUT_3D_SIZE') { size = Number(words[1]); if (!Number.isInteger(size) || size < 2 || size > 65) throw new Error('its grid must be 2 to 65'); continue; }
    if (words[0] === 'DOMAIN_MIN') { low = words.slice(1, 4).map(Number); continue; }
    if (words[0] === 'DOMAIN_MAX') { high = words.slice(1, 4).map(Number); continue; }
    if (/^[A-Z_]/i.test(words[0])) continue;
    const rgb = words.slice(0, 3).map(Number);
    if (rgb.length !== 3 || !rgb.every(Number.isFinite)) throw new Error('it holds a line that is not a colour');
    values.push(rgb);
    if (!size || values.length > size ** 3) throw new Error('its size does not match its colours');
  }
  if (!size || values.length !== size ** 3) throw new Error('its size does not match its colours');
  if (low.some(v => v !== 0) || high.some(v => v !== 1)) throw new Error('it uses a colour range other than 0 to 1');
  const table = new Float32Array(size ** 3 * 4);
  values.forEach((rgb, i) => { table.set(rgb.map(clamp), i * 4); table[i * 4 + 3] = 1; });
  return { name, group: 'Mine', table, size };
}

// The sliders of Light and colour, without curves, mixer and filters.
export const LIGHT = ['exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'dehaze', 'saturation', 'vibrance', 'hue', 'warmth', 'tint', 'texture', 'sharpness', 'grain', 'blur', 'bokeh', 'wash', 'washColour', 'solid', 'solidColour'];

// Warmth and tint that turn this colour into a grey: both sides of the gains in `adjust`, solved for equal red, green and blue.
export function neutralise(rgb) {
  const [r, g, b] = rgb.map(v => Math.max(v, 0.004) ** 2.2), p = 0.12 * r + 0.2 * g, q = 0.12 * b + 0.2 * g, d = 0.6 * r * q + 0.6 * b * p;
  const limit = v => Math.round(Math.min(100, Math.max(-100, v * 100)));
  return { warmth: limit(((g - r) * q - (g - b) * p) / d), tint: limit((0.6 * r * (g - b) + 0.6 * b * (g - r)) / d) };
}

// A starting point for light and colour. `weight` says how much each pixel counts, from 0 to 1. Null when nothing counts.
export function autoTone(rgba, weight) {
  const bins = new Float64Array(256), n = rgba.length / 4;
  let all = 0, colourful = 0;
  for (let i = 0; i < n; i++) {
    const w = weight ? weight(i) : 1;
    if (!w || !rgba[i * 4 + 3]) continue;
    const c = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]];
    bins[Math.min(255, Math.floor(luma(c)))] += w; all += w; colourful += (Math.max(...c) - Math.min(...c)) / 255 * w;
  }
  if (all < 1) return null;
  const at = share => { let sum = 0; for (let i = 0; i < 256; i++) { sum += bins[i]; if (sum >= all * share) return i / 255; } return 1; };
  const [low, dark, middle, bright, high] = [0.01, 0.1, 0.5, 0.9, 0.99].map(at), within = (v, a, b) => Math.round(Math.min(b, Math.max(a, v)));
  const odds = v => { const l = Math.min(0.98, Math.max(0.02, v)) ** 2.2; return l / (1 - l); };
  colourful /= all;
  return {
    // Only part of the way to the middle, so a night photo stays a night photo.
    brightness: within(40 * Math.log2(odds(0.46) / odds(middle)) * 0.45, -35, 45),
    contrast: within((0.72 - (bright - dark)) * 60, 0, 30),
    highlights: within((high - 0.93) * -500, -35, 0),
    shadows: within((0.12 - dark) * 250, 0, 30),
    dehaze: within((low - 0.12) * 160, 0, 40),
    vibrance: colourful < 0.02 ? 0 : within((0.3 - colourful) * 100, 0, 25),
  };
}
