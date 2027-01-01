// Writes the answers of the first PhotoMini's own code, so the Swift tests can check that both agree.
// Run from the repository folder: node mac/tools/golden.mjs
import { writeFileSync, readFileSync } from 'node:fs';
import * as K from '../../src/mask.mjs';
import * as X from '../../src/pixels.mjs';
import * as F from '../../src/fill.mjs';
import * as C from '../../src/cull.mjs';
import * as L from '../../src/looks.mjs';
import { matchTable } from '../../src/match.mjs';
import * as B from '../../src/best.mjs';
import * as W from '../../src/warp.mjs';
import * as Z from '../../src/sizes.mjs';
const W0 = 96, H0 = 72, n = 64;
const r4 = a => Array.from(a, v => Math.round(v * 1e5) / 1e5);
const noise = (i, k = 1) => { const v = Math.sin(i * 12.9898 * k) * 43758.5453; return v - Math.floor(v); };
// The same pictures are drawn in the Swift test.
const photo = () => Uint8ClampedArray.from({ length: W0 * H0 * 4 }, (_, i) => { const p = i >> 2, x = p % W0, y = (p / W0) | 0, c = i & 3; return c === 3 ? 255 : Math.floor(40 + x * 1.5 + (c * 30) + ((x >> 3) + (y >> 3)) % 2 * 40 + noise(p, c + 1) * 12); });
// A wall with windows, turned by `a` degrees.
const wall = a => Uint8ClampedArray.from({ length: 480 * 360 * 4 }, (_, i) => { const p = i >> 2, x = p % 480 - 240, y = Math.floor(p / 480) - 180, t = a * Math.PI / 180, u = (x * Math.cos(t) + y * Math.sin(t) + 800) % 100, v = (y * Math.cos(t) - x * Math.sin(t) + 720) % 120, soft = d => Math.min(1, Math.max(0, d + 0.5)); return (i & 3) === 3 ? 255 : Math.round(190 - 140 * soft(Math.min(u, 48 - u)) * soft(Math.min(v, 72 - v))); });
const logits = Float32Array.from({ length: n * n }, (_, i) => { const x = i % n, y = (i / n) | 0; return (14 - Math.hypot(x - 30, y - 34)) * 0.4 + (noise(i) > 0.985 ? 9 : 0) - (noise(i, 3) > 0.985 ? 9 : 0); });
const near = Float32Array.from({ length: n * n }, (_, i) => { const x = i % n, y = (i / n) | 0; return Math.min(1, y / n * 0.6 + (Math.hypot(x - 30, y - 34) < 12 ? 0.35 : 0) + (Math.hypot(x - 52, y - 12) < 5 ? 0.4 : 0)); });
const sky = Float32Array.from({ length: n * n }, (_, i) => (i < n * 14 ? 1 : 0));
const px = photo(), grey = Float32Array.from({ length: W0 * H0 }, (_, i) => (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11) / 255);
const clean = K.cleanLogits(logits, n, 34 * n + 30), big = K.resample(clean, n, W0, H0, { x: 0.1, y: 0.05, w: 0.8, h: 0.9 }), alpha = K.toAlpha(big);
const brushed = Float32Array.from({ length: W0 * H0 }, (_, i) => (Math.abs(alpha[i] - 0.5) < 0.49 ? 1 : 0));
const hole = Uint8Array.from({ length: W0 * H0 }, (_, i) => { const x = i % W0, y = (i / W0) | 0; return x > 40 && x < 52 && y > 30 && y < 40 ? 1 : 0; });
const healed = photo(), stroke = photo(), filled = photo();
X.heal(healed, hole, W0, H0); X.healStroke(stroke, W0, H0, [{ x: 20, y: 20 }, { x: 50, y: 30 }], 3); F.fillHole(filled, hole, W0, H0);
const other = photo().map((v, i) => (i % 4 === 3 ? 255 : v * [1.1, 0.8, 0.5][i % 4]));
const sets = { exposed: { exposure: 45, warmth: 10 }, light: { brightness: 40, contrast: 20, highlights: -30, shadows: 50 }, colour: { warmth: 45, tint: -20, saturation: 30, vibrance: -40, hue: 60 }, film: { wash: 70, washColour: '#2244aa', contrast: -30 },
  curves: { curves: { all: [[0, 0.1], [0.4, 0.3], [1, 1]], red: [[0, 0], [0.5, 0.7], [1, 0.9]] } }, mixer: { mixer: { red: [40, 20, -30], blue: [-60, 50, 40] } } };
const spots = Array.from({ length: 40 }, (_, i) => [noise(i, 5), noise(i, 7), noise(i, 11)]);
const lutLooks = L.unpackLooks(JSON.parse(readFileSync(new URL('../../src/luts.json', import.meta.url))), new Uint8Array(readFileSync(new URL('../../src/luts.bin', import.meta.url))));
const baked = m => { const t = L.bake({ ...L.NEUTRAL, ...m }); return r4(t.filter((_, i) => i % 997 < 3)); };
const levels = [{ angle: 7.5, vertical: 20, horizontal: -30, turn: 1, flip: true }, { angle: -12, vertical: 0, horizontal: 0, turn: 0, flip: false }, { angle: 0, vertical: 60, horizontal: 10, turn: 3, flip: false }];
const scene = (a, k = 1, plus = 0) => wall(a).map((v, i) => (i % 4 === 3 ? 255 : v * k + plus)), shots = [scene(0), scene(0, 0.4), scene(0, 1.6), scene(2), scene(37)].map(p => C.look(p, 480, 360));
const tinted = shots.slice(0, 2).map((s, i) => ({ ...s, tint: s.tint.map((v, k) => v + i * [0.2, -0.1, -0.1][k % 3]) }));
const made = [[3, 0.9, 0], [3.2, 0.9, 0.2], [3.1, 0.4, 0], [2, 0.9, 0], [3.5, 0.9, 0], [2.9, 0.9, 0]].map(([sharp, high, full], i) => ({ sharp, high, full, shut: i === 4 })), picks = [made, made.slice(1, 3), [made[4]], [{ ...made[0], sharp: 0.1 }], [made[2]]].map(C.choose);
const golden = {
  looks5: shots.map(s => [s.sharp, s.high, s.full, ...[...s.shape].filter((_, i) => i % 97 === 0), ...s.tint]), alike: shots.map(s => C.alike(shots[0], s)), groups: C.group([0, 1, 4, 3, 2, 0].map((k, i) => ({ ...shots[k], time: i === 5 ? 5000 : i }))), tinted: C.group(tinted), picks,
  clean: r4(clean), bounds: K.bounds(clean, n), big: r4(big), blur: r4(K.boxBlur(near, n, n, 5)), snap: r4(K.snapToEdges(alpha, grey, W0, H0, 3)), iou: K.iou(clean, logits),
  patch: [...K.pickColour(px, W0, H0, 20, 20, 24, false)], every: [...K.pickColour(px, W0, H0, 20, 20, 24, true)],
  backdrop: [K.isBackdrop(clean, n, near, sky, n), K.isBackdrop(clean.map(v => -v), n, near, sky, n)], ground: [K.isGround(clean, n, i => near[i]), K.isGround(clean.map((v, i) => (i > n * 40 ? 1 : -1)), n, i => near[i])],
  standouts: K.standouts(near, n).map(({ x, y }) => [x, y]),
  crops: [K.centredCrop(4000, 3000, 0.8), K.dragCrop({ x: 100, y: 100, w: 400, h: 300 }, 'se', 50, 20, 800, 600, 1.5), K.dragCrop({ x: 100, y: 100, w: 400, h: 300 }, 'nw', -350, 40, 800, 600, null), K.dragCrop({ x: 100, y: 100, w: 400, h: 300 }, 'n', 0, -60, 800, 600, 4 / 3), K.dragCrop({ x: 100, y: 100, w: 400, h: 300 }, 'move', 900, -500, 800, 600, null)].map(c => [c.x, c.y, c.w, c.h]),
  matte: r4(X.matte(px, alpha, brushed, W0, H0)), healed: [...healed], stroke: [...stroke], filled: [...filled],
  lamp: r4(X.lampLight({ map: near, size: n }, { values: Uint8Array.from(near, v => v * 255), w: n, h: n }, { x: 0.4, y: 0.3, z: 0.5, r: 0.4 }, W0, H0)),
  adjust: Object.fromEntries(Object.entries(sets).map(([k, m]) => [k, spots.map(c => r4(L.adjust(c, { ...L.NEUTRAL, ...m })))])),
  looks: Object.fromEntries([...L.LOOKS, lutLooks[0], lutLooks.at(-1)].map(l => [l.id, baked({ look: l, lookAmount: 80, brightness: 10 })])),
  white: [[0.8, 0.7, 0.5], [0.4, 0.5, 0.6], [0.9, 0.2, 0.2]].map(c => { const g = L.neutralise(c); return [g.warmth, g.tint]; }),
  auto: [L.autoTone(px), L.autoTone(px.map((v, i) => (i % 4 === 3 ? 255 : v * 0.3)), i => (i % W0) / W0)],
  straight: [-8, -3, 0, 5, 11].map(a => B.straighten(wall(a), 480, 360)), best: [px, px.map((v, i) => (i % 4 === 3 ? 255 : v * 0.3)), px.map((v, i) => (i % 4 === 3 ? 255 : 170 + v * 0.3)), px.map((v, i) => (i % 4 === 3 ? 255 : v * [1, 0.7, 0.45][i % 4]))].map(B.fixLight),
  haze: (h => ({ map: r4(h.map), air: r4(h.air) }))(X.hazeOf(px, W0, H0)), levels: X.countLevels(px.map((v, i) => (i % 4 === 3 ? 255 : v * 2 - 100))),
  curve: r4(L.curveTable([[0, 0.1], [0.3, 0.5], [0.6, 0.4], [1, 0.95]])), match: r4(matchTable(px, other, 9).table),
  matrix: levels.map(g => W.matrixOf(g, 1200, 800)),
  head: Z.frameHead({ x: 400, y: 200, w: 200, h: 300 }, 0.82, 35 / 45, 1000, 1500), sheet: Z.PAPERS.map(p => Z.sheetLayout([35, 45], p.mm).spots.map(s => [s.x, s.y])),
};
writeFileSync(new URL('../Tests/PhotoCoreTests/golden.json', import.meta.url), JSON.stringify(golden));
