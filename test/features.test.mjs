import test from 'node:test';
import assert from 'node:assert/strict';
import { fillHole } from '../src/fill.mjs';
import { fromLab, matchTable, toLab } from '../src/match.mjs';
import { isGround, standouts } from '../src/mask.mjs';
import { lampLight } from '../src/pixels.mjs';
import { sample } from '../src/looks.mjs';
import { FRESH, describe } from '../src/project.mjs';
import { sheetLayout } from '../src/sizes.mjs';

const paint = (w, h, colour) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : colour((i >> 2) % w, Math.floor((i >> 2) / w))[i % 4]));

test('an erased object leaves the pattern behind it', () => {
  const w = 160, h = 120, stripes = (x, y) => ((x >> 2) % 2 ? [200, 180, 90] : [60, 90, 40 + y / 4]), hole = Uint8Array.from({ length: w * h }, (_, i) => +(Math.hypot(i % w - 80, Math.floor(i / w) - 60) < 20));
  const clean = paint(w, h, stripes), px = clean.slice();
  hole.forEach((v, i) => { if (v) px.set([255, 0, 0], i * 4); });
  assert.equal(fillHole(px, hole, w, h), true);
  let off = 0, n = 0;
  hole.forEach((v, i) => { if (v) { n++; off += Math.abs(px[i * 4] - clean[i * 4]); } else assert.equal(px[i * 4], clean[i * 4]); });
  assert.ok(off / n < 12, `off by ${off / n}`);
  assert.equal(fillHole(px, new Uint8Array(w * h).fill(1), w, h), false, 'nothing left to borrow from');
});

test('matching gives the light and colour of the other photo', () => {
  assert.ok(fromLab(...toLab(0.2, 0.5, 0.8)).every((v, i) => Math.abs(v - [0.2, 0.5, 0.8][i]) < 1e-4));
  const blue = paint(64, 64, (x, y) => [40 + x, 70 + x, 130 + x + y / 4]), warm = paint(64, 64, (x, y) => [120 + x * 2, 80 + x, 30 + y / 2]);
  const mean = px => [0, 1, 2].map(c => px.reduce((s, v, i) => s + (i % 4 === c ? v : 0), 0) / (px.length / 4));
  const { size, table } = matchTable(blue, warm), out = blue.slice();
  for (let i = 0; i < out.length; i += 4) out.set(sample(table, size, [...blue.subarray(i, i + 3)].map(v => v / 255)).map(v => v * 255), i);
  mean(out).forEach((v, c) => assert.ok(Math.abs(v - mean(warm)[c]) < 22, `${mean(out)} vs ${mean(warm)}`));
  const same = matchTable(blue, blue);
  assert.ok(sample(same.table, same.size, [0.3, 0.42, 0.68]).every((v, i) => Math.abs(v - [0.3, 0.42, 0.68][i]) < 0.03), 'a photo already matches itself');
});

test('a lamp lights near things more than far ones, and fades with distance', () => {
  const size = 32, map = Float32Array.from({ length: size * size }, (_, i) => (i % size < 16 ? 0.9 : 0.1)), values = Uint8Array.from(map, v => v * 255);
  const lit = lampLight({ map, size }, { values, w: size, h: size }, { x: 0.5, y: 0.5, z: 0.9, r: 0.4 }, 64, 64), at = (x, y) => lit[y * 64 + x];
  assert.ok(at(22, 32) > at(41, 32) * 1.5, `${at(22, 32)} ${at(41, 32)}`);
  assert.ok(at(22, 32) > at(2, 2));
  assert.ok(lit.every(v => v >= 0 && v <= 1));
});

test('a print sheet holds the most photos and keeps them on the paper', () => {
  for (const [photo, paper, count] of [[[35, 45], [101.6, 152.4], 8], [[51, 51], [101.6, 152.4], 2], [[35, 45], [210, 297], 30]]) {
    const { w, h, spots } = sheetLayout(photo, paper);
    assert.equal(spots.length, count);
    for (const { x, y } of spots) assert.ok(x >= 2.9 && y >= 2.9 && x + photo[0] <= w - 2.9 && y + photo[1] <= h - 2.9);
  }
});

test('history says what each step did', () => {
  const mask = patch => ({ ...FRESH, masks: [FRESH.masks[0], { ...FRESH.masks[1], ...patch }] }), shape = { kind: 'radial', mode: 'add' };
  assert.equal(describe(FRESH, { ...FRESH, masks: [{ ...FRESH.masks[0], brightness: 20 }, FRESH.masks[1]] }), 'Brightness 20');
  assert.equal(describe(FRESH, mask({ ops: [shape] })), 'Radial mask');
  assert.equal(describe(mask({ ops: [shape] }), mask({ ops: [] })), 'Cleared mask 1');
  assert.equal(describe(FRESH, mask({ ops: [{ kind: 'lamp' }], brightness: 50 })), 'Light');
  assert.equal(describe(mask({ ops: [{ kind: 'lamp' }] }), mask({ ops: [{ kind: 'lamp' }] })), 'Moved the light');
  assert.equal(describe(FRESH, { ...FRESH, crop: { x: 0 } }), 'Crop');
  assert.equal(describe(FRESH, { ...FRESH, heals: [{ object: true }] }), 'Erased an object');
  assert.equal(describe(FRESH, { ...FRESH, masks: [...FRESH.masks, FRESH.masks[1]] }), 'New mask 2');
});

test('ground is no subject, and small near things are noticed', () => {
  const size = 64, mask = on => Float32Array.from({ length: size * size }, (_, i) => (on(i % size, Math.floor(i / size)) ? 4 : -4)), flat = () => 0.8;
  assert.equal(isGround(mask((x, y) => y > 45), size, flat), true, 'grass along the bottom');
  assert.equal(isGround(mask((x, y) => x > 40 && y > 30), size, i => (Math.floor(i / size) - 30) / 34), true, 'a bush from near to far');
  assert.equal(isGround(mask((x, y) => x < 40 && y > 40), size, flat), false, 'an animal cut off by the border');
  assert.equal(isGround(mask((x, y) => Math.hypot(x - 30, y - 30) < 12), size, flat), false);
  const near = Float32Array.from({ length: size * size }, (_, i) => (Math.hypot(i % size - 40, Math.floor(i / size) - 12) < 4 ? 0.5 : 0.05)), spots = standouts(near, size);
  assert.ok(spots.length); assert.ok(spots.every(s => Math.hypot(s.x * size - 40, s.y * size - 12) < 5));
});
