import test from 'node:test';
import assert from 'node:assert/strict';
import { GRID, LOOKS, NEUTRAL, adjust, bake, hasLook, parseCube, sample } from '../src/looks.mjs';

const near = (a, b, d = 0.01) => { const i = a.findIndex((v, k) => !(Math.abs(v - b[k]) < d)); assert.equal(i, -1, `${a[i]} vs ${b[i]} at ${i}`); };
const COLOURS = [[0, 0, 0], [1, 1, 1], [0.5, 0.5, 0.5], [0.8, 0.3, 0.1], [0.1, 0.4, 0.9]];

test('neutral settings change nothing', () => {
  assert.equal(hasLook(NEUTRAL), false);
  const table = bake(NEUTRAL);
  for (const c of COLOURS) { near(adjust(c, NEUTRAL), c, 1e-6); near(sample(table, GRID, c), c); }
});

test('sliders move colour the way their names say', () => {
  const grey = [0.5, 0.5, 0.5], set = s => ({ ...NEUTRAL, ...s });
  assert.ok(adjust(grey, set({ brightness: 50 }))[1] > 0.6 && adjust(grey, set({ brightness: -50 }))[1] < 0.4);
  near(adjust([1, 1, 1], set({ brightness: 100 })), [1, 1, 1]);
  const warm = adjust(grey, set({ warmth: 50 }));
  assert.ok(warm[0] > warm[2] + 0.1);
  const flat = adjust([0.8, 0.3, 0.1], set({ saturation: -100 }));
  near(flat, [flat[0], flat[0], flat[0]], 1e-6);
  assert.ok(adjust([0.2, 0.2, 0.2], set({ contrast: 60 }))[0] < 0.2 && adjust([0.8, 0.8, 0.8], set({ contrast: 60 }))[0] > 0.8);
  assert.ok(adjust(grey, set({ wash: 80, washColour: '#ff0000' }))[0] > adjust(grey, set({ wash: 80, washColour: '#ff0000' }))[1] + 0.4);
});

test('every filter is smooth, in range, and scales with its strength', () => {
  for (const look of LOOKS) {
    const table = bake({ ...NEUTRAL, look });
    assert.ok(table.every(v => v >= 0 && v <= 1), look.name);
    near(bake({ ...NEUTRAL, look, lookAmount: 0 }, 9), bake(NEUTRAL, 9), 1e-6);
    for (let i = 1; i < GRID; i++) assert.ok(table[(i * (GRID * GRID + GRID + 1)) * 4 + 1] >= table[((i - 1) * (GRID * GRID + GRID + 1)) * 4 + 1] - 0.01, `${look.name} keeps greys in order`);
  }
});

test('reads .cube files with red changing fastest', () => {
  // Swaps red and blue, so a wrong axis order would show.
  const lines = [];
  for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) lines.push(`${b} ${g} ${r}`);
  const look = parseCube(`# made up\nTITLE "swap"\nLUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1.0 1.0 1.0\n\n${lines.join('\r\n')}\n`, 'swap');
  near(sample(bake({ ...NEUTRAL, look }), GRID, [0.8, 0.3, 0.1]), [0.1, 0.3, 0.8]);
});

test('refuses broken .cube files', () => {
  for (const text of ['', 'hello', 'LUT_1D_SIZE 2\n0 0 0\n1 1 1', 'LUT_3D_SIZE 2\n0 0 0', 'LUT_3D_SIZE 999', 'LUT_3D_SIZE 2\n0 0 NaN', 'LUT_3D_SIZE 2\nDOMAIN_MAX 4 4 4\n' + '0 0 0\n'.repeat(8), 'LUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(9)]) assert.throws(() => parseCube(text, 'x'));
});
