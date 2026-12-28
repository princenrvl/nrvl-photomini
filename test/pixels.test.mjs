import test from 'node:test';
import assert from 'node:assert/strict';
import { heal, healStroke, matte } from '../src/pixels.mjs';
import { LEVEL, apply, frameSize, invert, matrixOf, resampleTo } from '../src/warp.mjs';
import { SIZES, cropAround, frameHead, sizeById } from '../src/sizes.mjs';
import { NEUTRAL, adjust, bake, curveTable } from '../src/looks.mjs';

const near = (a, b, d, what) => assert.ok(Math.abs(a - b) <= d, `${what ?? ''} ${a} vs ${b}`);

test('matte finds single hairs that the mask missed', () => {
  // Dark subject on the left, light background, and one-pixel hairs reaching out of the subject.
  const w = 120, h = 80, rgba = new Uint8ClampedArray(w * h * 4), truth = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const hair = x >= 50 && x < 80 && y % 8 === 3 ? 0.7 : 0, a = x < 50 ? 1 : hair, i = y * w + x;
    truth[i] = a;
    [40, 25, 20].forEach((v, c) => { rgba[i * 4 + c] = v * a + [200, 215, 230][c] * (1 - a) + (x * 7 + y * 13) % 5; });
  }
  const mask = truth.map((_, i) => (i % w < 50 ? 1 : 0)), brushed = truth.map((_, i) => (i % w > 42 && i % w < 90 ? 1 : 0));
  const out = matte(rgba, mask, brushed, w, h);
  near(out[3 * w + 65], 0.7, 0.12, 'hair'); near(out[7 * w + 65], 0, 0.06, 'gap'); near(out[10 * w + 45], 1, 0.06, 'inside');
  // Brushing a marking inside the subject, in the background's own colour, leaves no hole.
  const spot = rgba.slice(), stray = mask.map((_, i) => (i % w > 8 && i % w < 22 && i / w > 20 && i / w < 60 ? 1 : 0)); for (let y = 30; y < 50; y++) for (let x = 12; x < 18; x++) spot.set([200, 215, 230], (y * w + x) * 4);
  assert.equal(matte(spot, mask, stray, w, h)[40 * w + 15], 1);
  assert.equal(out[5 * w + 10], 1); assert.equal(out[5 * w + 110], 0);
});

test('heal removes a spot and follows the shading around it', () => {
  const w = 160, h = 120, clean = new Uint8ClampedArray(w * h * 4), hole = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 4; c++) clean[i * 4 + c] = c === 3 ? 255 : 90 + (i % w) * 0.5 + ((i % 3) * 4) + c * 10;
  const spoiled = clean.slice();
  for (let i = 0; i < w * h; i++) if (Math.hypot(i % w - 80, ((i / w) | 0) - 60) < 9) { hole[i] = 1; spoiled.fill(0, i * 4, i * 4 + 3); }
  assert.ok(heal(spoiled, hole, w, h));
  let worst = 0; for (let i = 0; i < clean.length; i++) worst = Math.max(worst, Math.abs(clean[i] - spoiled[i]));
  assert.ok(worst < 22, `worst ${worst}`);
  const wire = clean.slice(); for (let x = 0; x < w; x++) for (let y = 58; y < 62; y++) wire.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
  assert.ok(healStroke(wire, w, h, [{ x: 0, y: 60 }, { x: 159, y: 60 }], 5));
  assert.ok(wire[(60 * w + 80) * 4] > 100, `wire ${wire[(60 * w + 80) * 4]}`);
});

test('straightening round-trips and never shows empty corners', () => {
  for (const g of [{ angle: 7 }, { vertical: 60 }, { horizontal: -80, angle: -12 }, { turn: 1 }, { turn: 3, angle: 4, flip: true }, { angle: 45, vertical: 100, horizontal: 100 }]) {
    const geo = { ...LEVEL, ...g }, m = matrixOf(geo, 600, 400), back = invert(m), f = frameSize(geo, 600, 400), p = apply(back, apply(m, { x: 123, y: 321 }));
    near(p.x, 123, 1e-6); near(p.y, 321, 1e-6);
    for (const q of [[0, 0], [f.w, 0], [0, f.h], [f.w, f.h]]) { const c = apply(back, { x: q[0], y: q[1] }); assert.ok(c.x > -0.1 && c.y > -0.1 && c.x < 600.1 && c.y < 400.1, JSON.stringify([g, c])); }
  }
  assert.deepEqual(frameSize({ turn: 1 }, 600, 400), { w: 400, h: 600 });
  // A quarter turn to the right takes the top left corner to the top right, without resampling losses.
  const from = Uint8ClampedArray.from({ length: 3 * 2 * 4 }, (_, i) => i * 5), to = new Uint8ClampedArray(24);
  resampleTo(to, 2, 3, from, 3, 2, invert(matrixOf({ ...LEVEL, turn: 1 }, 3, 2)));
  assert.deepEqual([...to.slice(4, 8)], [...from.slice(0, 4)]);
});

test('document presets keep the head at the size the rules ask for', () => {
  const p = sizeById('in-passport'), { crop, fits } = frameHead({ x: 400, y: 300, w: 300, h: 400 }, p.head, p.w / p.h, 1200, 1600);
  assert.ok(fits); near(400 / crop.h, 0.82, 0.01); near(crop.w / crop.h, 630 / 810, 0.005); near(crop.x + crop.w / 2, 550, 1);
  assert.ok(crop.y < 300 && crop.y + crop.h > 700);
  assert.equal(frameHead({ x: 0, y: 0, w: 900, h: 1500 }, 0.6, 1, 1000, 1500).fits, false);
  assert.deepEqual(cropAround({ x: 0, y: 0 }, 1, 300, 200), { x: 0, y: 0, w: 200, h: 200 });
  const ids = SIZES.flatMap(g => g.sizes.map(s => s.id)); assert.equal(new Set(ids).size, ids.length);
});

test('curves pass through their points without overshooting', () => {
  near(curveTable([[0, 0], [1, 1]])[128], 128 / 255, 1e-3);
  const t = curveTable([[0, 0], [0.25, 0.1], [0.75, 0.9], [1, 1]]);
  near(t[64], 0.1, 0.01); near(t[191], 0.9, 0.01);
  for (let i = 1; i < 256; i++) assert.ok(t[i] >= t[i - 1] - 1e-6);
  const m = { ...NEUTRAL, curves: { all: [[0, 0], [0.5, 0.7], [1, 1]] } };
  near(adjust([0.5, 0.5, 0.5], m)[0], 0.7, 0.01);
});

test('the colour mixer changes one colour and leaves the others and greys alone', () => {
  const m = { ...NEUTRAL, mixer: { blue: [0, -100, 0] } }, blue = adjust([0.1, 0.2, 0.75], m), red = adjust([0.8, 0.1, 0.1], m), grey = adjust([0.5, 0.5, 0.5], m);
  assert.ok(Math.max(...blue) - Math.min(...blue) < 0.12, `${blue}`); near(red[0], 0.8, 0.01); near(grey[2], 0.5, 1e-6);
  const turned = adjust([0.8, 0.1, 0.1], { ...NEUTRAL, hue: 120 }); assert.ok(turned[1] > 0.7 && turned[0] < 0.2, `${turned}`);
  const start = performance.now(); bake({ ...m, hue: 5, curves: { all: [[0, 0.1], [1, 1]] } }); assert.ok(performance.now() - start < 250);
});
