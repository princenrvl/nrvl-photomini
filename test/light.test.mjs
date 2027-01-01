import assert from 'node:assert/strict';
import test from 'node:test';
import { LIGHT, NEUTRAL, adjust, autoTone, changesColour, changesDetail, neutralise } from '../src/looks.mjs';
import { countLevels, hazeOf } from '../src/pixels.mjs';
import { EMPTY, FRESH, describe, readDoc } from '../src/project.mjs';

const picture = (n, colour) => Uint8ClampedArray.from({ length: n * 4 }, (_, i) => (i % 4 === 3 ? 255 : colour(i >> 2)[i % 4]));

test('exposure brightens like a camera, two stops each way', () => {
  const light = (v, exposure) => adjust([v, v, v], { ...NEUTRAL, exposure })[0] ** 2.2;
  assert.ok(Math.abs(light(0.4, 50) / light(0.4, 0) - 2) < 0.01 && Math.abs(light(0.4, -100) / light(0.4, 0) - 0.25) < 0.01);
  assert.equal(light(0.9, 100), 1);
  assert.ok(changesColour({ ...NEUTRAL, exposure: 5 }) && !changesDetail({ ...NEUTRAL, exposure: 5 }) && changesDetail({ ...NEUTRAL, texture: 5 }));
});
test('picking white takes a colour cast away', () => {
  for (const cast of [[0.8, 0.7, 0.5], [0.5, 0.6, 0.7], [0.6, 0.7, 0.6]]) {
    const c = adjust(cast, { ...NEUTRAL, ...neutralise(cast) });
    assert.ok(Math.max(...c) - Math.min(...c) < 0.02, `${cast} became ${c}`);
  }
  assert.deepEqual(neutralise([0.5, 0.5, 0.5]), { warmth: 0, tint: 0 });
});
test('auto lifts a dark photo, calms a bright one and leaves grey photos grey', () => {
  const ramp = (from, to) => picture(1000, i => { const v = from + (to - from) * i / 1000; return [v, v, v]; });
  const dark = autoTone(ramp(5, 90)), bright = autoTone(ramp(150, 255)), fine = autoTone(ramp(0, 235));
  assert.ok(dark.brightness > 15 && dark.contrast > 10, JSON.stringify(dark)); assert.ok(bright.brightness < 0 && bright.highlights < 0 && bright.dehaze > 0, JSON.stringify(bright));
  assert.ok(Math.abs(fine.brightness) < 5 && fine.vibrance === 0 && fine.dehaze === 0, JSON.stringify(fine));
  assert.equal(autoTone(ramp(0, 200), () => 0), null);
});
test('haze is found where the photo is pale, not where it is clear', () => {
  const w = 64, h = 48, { map, air } = hazeOf(picture(w * h, i => (i < w * h / 2 ? [200, 205, 215] : (i % 3 ? [30, 90, 20] : [120, 60, 10]))), w, h);
  assert.ok(map[w * 5 + 30] > 0.8 && map[w * 42 + 30] < 0.25, `${map[w * 5 + 30]} ${map[w * 42 + 30]}`);
  assert.ok(air[2] > air[0]);
});
test('the graph counts every pixel and notices lost detail', () => {
  const { bins, dark, bright } = countLevels(picture(100, i => (i < 20 ? [255, 255, 255] : i < 30 ? [0, 0, 0] : [255, 40, 40])));
  assert.deepEqual([bins[0][63], bins[1][10], dark, bright], [90, 70, 0.1, 0.2]);
});
test('new sliders are saved, limited and named in the history', () => {
  const m = readDoc({ masks: [{ exposure: 30, dehaze: 999, texture: -40, grain: -5 }] }, () => null).masks[0];
  assert.deepEqual([m.exposure, m.dehaze, m.texture, m.grain], [30, 100, -40, 0]);
  const now = patch => ({ ...FRESH, masks: [{ ...EMPTY, ...patch }, FRESH.masks[1]] });
  assert.equal(describe(FRESH, now({ dehaze: 20 })), 'Dehaze 20');
  assert.equal(describe(FRESH, now({ brightness: 20, contrast: 5 })), 'Light and colour');
  assert.equal(describe(now({ brightness: 20, contrast: 5 }), FRESH), 'Reset light and colour');
  assert.ok(LIGHT.every(k => k in NEUTRAL));
});
