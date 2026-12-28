// Colour maths. No DOM, so it runs in the page and in Node tests.
// Every adjustment and filter is baked into one 3D table, so any mix of them costs the same to draw.

export const NEUTRAL = {
  brightness: 0, contrast: 0, highlights: 0, shadows: 0, warmth: 0, tint: 0, saturation: 0, vibrance: 0, sharpness: 0,
  wash: 0, washColour: '#c2203a', look: null, lookAmount: 100, picture: null, pictureAmount: 100, blend: 'screen',
};
const TONES = ['brightness', 'contrast', 'highlights', 'shadows', 'warmth', 'tint', 'saturation', 'vibrance', 'wash'];
export const changesColour = m => TONES.some(k => m[k]) || Boolean(m.look && m.lookAmount);
export const hasLook = m => changesColour(m) || Boolean(m.sharpness || (m.picture && m.pictureAmount));

const clamp = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;
const ramp = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const luma = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const curve = v => (v < 0.5 ? 2 * v * v : 1 - 2 * (1 - v) * (1 - v));
export const rgbOf = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);

// Applies the sliders (-100 to 100) to one sRGB colour (0 to 1).
export function adjust(rgb, m) {
  const w = m.warmth / 100, t = m.tint / 100;
  const gains = [1 + 0.6 * w + 0.12 * t, 1 - 0.2 * t, 1 - 0.6 * w + 0.12 * t], even = luma(gains);
  const k = 2 ** (m.brightness / 40);
  // This curve keeps black and white in place, so skies do not clip when they brighten.
  let c = rgb.map((v, i) => { const l = clamp(v ** 2.2 * gains[i] / even); return (l * k / (1 + l * (k - 1))) ** (1 / 2.2); });
  const amount = m.contrast / 100;
  c = c.map(v => (amount > 0 ? mix(v, curve(v), amount) : mix(v, 0.5, -amount * 0.6)));
  const l = luma(c), lift = 1 + m.highlights / 100 * 0.45 * ramp(0.35, 1, l) + m.shadows / 100 * 0.9 * (1 - ramp(0, 0.55, l));
  c = c.map(v => clamp(v * lift));
  const grey = luma(c), colourful = Math.max(...c) - Math.min(...c), s = 1 + m.saturation / 100 + m.vibrance / 100 * (1 - colourful);
  c = c.map(v => clamp(grey + (v - grey) * Math.max(0, s)));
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
export const LOOKS = [
  ['Golden hour', recipe({ warmth: 45, contrast: 18, vibrance: 25, highlights: -10 }, split([0.45, 0.42, 0.55], [0.62, 0.54, 0.38], 0.3))],
  ['Teal and amber', recipe({ contrast: 28, vibrance: 15 }, split([0.3, 0.52, 0.62], [0.66, 0.52, 0.36], 0.42))],
  ['Moody green', recipe({ contrast: 22, saturation: -28, brightness: -14 }, split([0.42, 0.54, 0.5], [0.56, 0.54, 0.44], 0.34))],
  ['Night city', recipe({ contrast: 30, brightness: -18, warmth: -22 }, split([0.38, 0.42, 0.72], [0.56, 0.48, 0.62], 0.36))],
  ['Faded print', recipe({ saturation: -22, warmth: 12 }, chain(split([0.48, 0.5, 0.56], [0.56, 0.52, 0.44], 0.24), fade(0.1, 0.94)))],
  ['Soft pastel', recipe({ contrast: -25, brightness: 22, saturation: -12, shadows: 20 }, split([0.56, 0.5, 0.56], [0.54, 0.52, 0.5], 0.2))],
  ['Rose dusk', recipe({ contrast: 12, tint: 24, warmth: 14 }, split([0.52, 0.42, 0.6], [0.6, 0.5, 0.5], 0.28))],
  ['Arctic', recipe({ warmth: -34, contrast: 16, brightness: 8, saturation: -14 }, split([0.42, 0.5, 0.6], [0.48, 0.52, 0.56], 0.22))],
  ['Vivid', recipe({ contrast: 24, vibrance: 55, saturation: 10 })],
  ['Silver bleach', recipe({ contrast: 48, saturation: -58 })],
  ['Soft mono', chain(mono([0.35, 0.5, 0.15]), fade(0.05, 0.97))],
  ['Hard mono', chain(mono([0.55, 0.4, 0.05]), recipe({ contrast: 70 }))],
  ['Sepia', chain(mono([0.4, 0.45, 0.15]), c => [clamp(c[0] * 1.08 + 0.03), clamp(c[1] * 0.93 + 0.01), clamp(c[2] * 0.74)])],
].map(([name, colour]) => ({ name, colour }));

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
  return { name, table, size };
}
