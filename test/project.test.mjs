import test from 'node:test';
import assert from 'node:assert/strict';
import { FRESH, flatten, fromStyle, pack, readDoc, toStyle, unpack } from '../src/project.mjs';

const none = () => null, shape = { kind: 'shape', mode: 'add', a: { x: 100, y: 50 }, b: { x: 300, y: 150 }, shape: 'ellipse' };

test('a project comes back the same', async () => {
  const doc = { ...FRESH, active: 1, crop: { x: 1, y: 2, w: 30, h: 40 }, masks: [FRESH.masks[0], { ...FRESH.masks[1], hue: 170, curves: { all: [[0, 0], [0.5, 0.7], [1, 1]] }, ops: [shape, { kind: 'group', mode: 'and', ops: [shape], soften: 3, grow: -4 }] }] };
  const { head, blobs } = await unpack(pack({ doc: flatten(doc, () => 0) }, [new Blob(['one'], { type: 'image/png' }), new Blob(['three'])]));
  assert.deepEqual(readDoc(head.doc, none), doc);
  assert.deepEqual([await blobs[0].text(), blobs[0].type, await blobs[1].text()], ['one', 'image/png', 'three']);
});

test('damaged and hostile files are refused or made safe', async () => {
  const good = new Uint8Array(await pack({ doc: {} }, [new Blob(['picture'])]).arrayBuffer());
  for (const bad of [good.slice(0, 5), good.slice(0, -1), new Uint8Array([...good, 1]), good.map((v, i) => (i === 11 ? 255 : v))]) await assert.rejects(unpack(new Blob([bad])), /not a complete/);
  await assert.rejects(unpack(pack({}, [{ size: -5, type: '' }])), /not a complete/);
  let deep = shape; for (let i = 0; i < 50; i++) deep = { kind: 'group', ops: [deep] };
  for (const raw of [null, 7, { masks: 'x', heals: {} }, { masks: [{}, { brightness: 1e9, blend: 'url(x)', washColour: 'red;}', ops: [deep, null, { kind: '__proto__' }, { kind: 'stroke', pts: [{ x: NaN }] }] }], active: 99, crop: { w: -1 }, longest: 1e9 }]) {
    const doc = readDoc(raw, none); assert.ok(doc.masks.length && doc.active < doc.masks.length && doc.crop === null && (doc.longest ?? 0) <= 8192);
    for (const m of doc.masks) { assert.ok(Math.abs(m.brightness) <= 100); assert.match(m.washColour, /^#/); assert.notEqual(m.blend, 'url(x)'); }
  }
});

test('a style fits a photo of another size, and drops areas picked by hand', () => {
  const hand = { kind: 'bitmap', mode: 'add', image: {} }, doc = { ...FRESH, masks: [FRESH.masks[0], { ...FRESH.masks[1], ops: [shape, { ...hand, named: 'sky', outside: false }] }, { ...FRESH.masks[1], ops: [hand] }] };
  const { style, left } = toStyle(doc, { result: 'photo' }, 400, 200);
  assert.equal(left, 1); assert.equal(style.masks.length, 2); assert.equal(style.masks[1].ops[1].kind, 'find');
  assert.deepEqual(fromStyle(style.masks[1].ops[0], 800, 1000).b, { x: 600, y: 750 });
});
