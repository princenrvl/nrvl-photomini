import test from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../src/mask.mjs';

test('cleanLogits drops far specks, keeps the object, fills pinholes', () => {
  const s = 128, raw = new Float32Array(s * s).fill(-5);
  for (let y = 10; y < 90; y++) for (let x = 10; x < 90; x++) raw[y * s + x] = 5;
  raw[30 * s + 30] = -90;
  for (let y = 110; y < 113; y++) for (let x = 110; x < 113; x++) raw[y * s + x] = 5;
  const out = m.cleanLogits(raw, s, 20 * s + 20);
  assert.ok(out[30 * s + 30] > 0, 'pinhole filled');
  assert.ok(out[111 * s + 111] < 0, 'speck removed');
  const b = m.bounds(out, s);
  assert.ok(Math.abs(b.x * s - 10) <= 1 && Math.abs(b.w * s - 80) <= 2);
  assert.equal(m.bounds(new Float32Array(16).fill(-1), 4), null);
});

test('boxBlur matches a direct mean, including borders and a radius wider than the image', () => {
  const w = 7, h = 5, src = Float32Array.from({ length: w * h }, (_, i) => (i * 37) % 11);
  for (const r of [1, 2, 9]) {
    const got = m.boxBlur(src, w, h, r);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let sum = 0, n = 0;
      for (let v = Math.max(0, y - r); v <= Math.min(h - 1, y + r); v++) for (let u = Math.max(0, x - r); u <= Math.min(w - 1, x + r); u++) { sum += src[v * w + u]; n++; }
      assert.ok(Math.abs(got[y * w + x] - sum / n) < 1e-4, `r${r} ${x},${y}`);
    }
  }
});

test('snapToEdges moves a misplaced mask edge onto the photo edge', () => {
  const w = 60, h = 20, grey = new Float32Array(w * h), alpha = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { grey[i] = i % w < 30 ? 0.9 : 0.1; alpha[i] = i % w < 33 ? 1 : 0; }
  const out = m.snapToEdges(alpha, grey, w, h, 6);
  assert.ok(out[10 * w + 5] > 0.95 && out[10 * w + 55] < 0.05);
  assert.ok(out[10 * w + 28] - out[10 * w + 31] > 0.4);
});

test('pickColour separates touching from everywhere', () => {
  const w = 5, h = 3, px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (const x of [0, 1, 4]) px[(y * w + x) * 4] = 200;
  const count = a => a.reduce((s, v) => s + v, 0);
  assert.equal(count(m.pickColour(px, w, h, 0, 1, 10, false)), 6);
  assert.equal(count(m.pickColour(px, w, h, 0, 1, 10, true)), 9);
  assert.equal(count(m.pickColour(px, w, h, 0, 1, 255, false)), 15);
});

test('crops stay inside the photo and hold their ratio', () => {
  assert.deepEqual(m.centredCrop(4000, 3000, 1), { x: 500, y: 0, w: 3000, h: 3000 });
  const start = { x: 100, y: 100, w: 400, h: 300 };
  for (const grip of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'move']) for (const d of [-5000, -37, 0, 41, 5000]) for (const ratio of [null, 1, 16 / 9]) {
    const c = m.dragCrop(start, grip, d, d, 1000, 800, ratio);
    assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= 1000 && c.y + c.h <= 800 && c.w > 0 && c.h > 0, `${grip} ${d} ${ratio} ${JSON.stringify(c)}`);
    if (ratio && grip !== 'move') assert.ok(Math.abs(c.w / c.h - ratio) < 0.12, `${grip} ${d} ${c.w}/${c.h}`);
  }
});

test('outputSize keeps the ratio', () => {
  assert.deepEqual(m.outputSize({ w: 7680, h: 4320 }, 1920), { w: 1920, h: 1080 });
  assert.deepEqual(m.outputSize({ w: 7680, h: 4320 }, null), { w: 7680, h: 4320 });
  assert.deepEqual(m.outputSize({ w: 5000, h: 1 }, 10), { w: 10, h: 1 });
});

test('a subject is nearer than the rest of the photo and does not run across it', () => {
  const n = 16, map = f => Float32Array.from({ length: n * n }, (_, i) => f(i % n, Math.floor(i / n)));
  const animal = (x, y) => x > 4 && x < 11 && y > 5 && y < 14, near = map((x, y) => (animal(x, y) ? 0.8 : y / n * 0.6));
  const back = (area, depth = near, sky = map(() => 0)) => m.isBackdrop(map((x, y) => (area(x, y) ? 1 : -1)), n, depth, sky, n);
  assert.equal(back(animal), false);
  assert.equal(back((x, y) => animal(x, y) || (y > 12 && x < 11)), false, 'a subject cut off by one side');
  assert.equal(back((x, y) => y > 2 && !animal(x, y)), true, 'the grass around it');
  assert.equal(back((x, y) => y > 6), true, 'the whole foreground');
  assert.equal(back((x, y) => y < 5 && x < 11, map(() => 0.5), map((x, y) => +(y < 5))), true, 'sky');
});
