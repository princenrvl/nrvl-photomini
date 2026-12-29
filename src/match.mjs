// Gives one photo the colours and mood of another, as a filter table. No DOM, so it also runs in Node tests.
const linear = v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), curved = v => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const clamp = (v, low = 0, high = 1) => Math.min(high, Math.max(low, v));
// Oklab (Björn Ottosson): lightness on its own, and two colour axes that look evenly spaced.
export function toLab(r, g, b) {
  r = linear(r); g = linear(g); b = linear(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export function fromLab(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(v => clamp(curved(clamp(v))));
}
const BANDS = [0.25, 0.55, 0.85], weightsAt = L => BANDS.map(c => Math.exp(-(((L - c) / 0.17) ** 2)) + 1e-4);

// Lightness as a histogram, and the average colour and spread of the dark, middle and bright parts.
function measure(rgba) {
  const count = new Float64Array(256), sums = BANDS.map(() => [0, 0, 0, 0, 0]);
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    const [L, a, b] = toLab(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255);
    count[Math.round(clamp(L) * 255)]++;
    weightsAt(L).forEach((w, k) => { const s = sums[k]; s[0] += w; s[1] += w * a; s[2] += w * b; s[3] += w * a * a; s[4] += w * b * b; });
  }
  let total = 0;
  const share = count.map(v => (total += v)).map(v => v / (total || 1));
  return { share, bands: sums.map(([n, a, b, aa, bb]) => (n ? { a: a / n, b: b / n, spread: Math.sqrt(Math.max(0, aa / n - (a / n) ** 2 + bb / n - (b / n) ** 2)) } : { a: 0, b: 0, spread: 0 })) };
}
export function matchTable(source, wanted, n = 33) {
  const from = measure(source), to = measure(wanted), blend = (list, L, key) => { const w = weightsAt(L); return list.reduce((s, v, k) => s + v[key] * w[k], 0) / w.reduce((s, v) => s + v); };
  // Where each lightness should go so both photos share the same spread of light, eased so nothing turns into bands.
  const raw = Float64Array.from({ length: 256 }, (_, i) => { const at = to.share.findIndex(v => v >= from.share[i] - 1e-9); return 0.75 * (at < 0 ? 255 : at) / 255 + 0.25 * i / 255; });
  const smooth = raw.map((_, i) => { let sum = 0, k = 0; for (let j = Math.max(0, i - 14); j <= Math.min(255, i + 14); j++) { sum += raw[j]; k++; } return sum / k; });
  const light = [smooth[0]];
  for (let i = 1; i < 256; i++) light.push(light[i - 1] + clamp(smooth[i] - smooth[i - 1], 0.3 / 255, 2.4 / 255));
  const shift = smooth.reduce((s, v, i) => s + (v - light[i]) * (from.share[i] - (from.share[i - 1] ?? 0)), 0); // the photo's own tones decide where the line sits
  const lightAt = L => { const f = clamp(L) * 255, i = Math.min(254, f | 0); return clamp(light[i] + (light[i + 1] - light[i]) * (f - i) + shift); };
  const table = new Float32Array(n ** 3 * 4);
  for (let b = 0, at = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++, at += 4) {
    const [L, x, y] = toLab(r / (n - 1), g / (n - 1), b / (n - 1)), out = lightAt(L), k = clamp((blend(to.bands, out, 'spread') + 0.004) / (blend(from.bands, L, 'spread') + 0.004), 0.1, 1.8);
    table.set(fromLab(out, (x - blend(from.bands, L, 'a')) * k + blend(to.bands, out, 'a'), (y - blend(from.bands, L, 'b')) * k + blend(to.bands, out, 'b')), at);
    table[at + 3] = 1;
  }
  return { size: n, table };
}
