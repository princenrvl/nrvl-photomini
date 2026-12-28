// Runs SAM 2.1 off the UI thread. The encoder reads a photo once; the decoder answers each hover from those features.
import * as ort from '../node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs';
import { bounds, cleanLogits, iou, resample, snapToEdges, toAlpha } from './mask.mjs';

ort.env.wasm.wasmPaths = new URL('../node_modules/onnxruntime-web/dist/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, Math.ceil(navigator.hardwareConcurrency / 2)) : 1;
ort.env.logLevel = 'error';

const SIZE = 1024;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
const PROVIDERS = {
  gpu: ['webgpu'],
  npu: [{ name: 'webnn', deviceType: 'npu' }],
  cpu: ['wasm'],
};
let encoder, decoder, features;

const at = name => new URL(`../models/${name}`, import.meta.url).href;
const model = (name, options) => ort.InferenceSession.create(at(name), { externalData: [{ path: `${name}_data`, data: at(`${name}_data`) }], ...options });

let current = 'cpu';
async function load(device) {
  current = device;
  decoder ??= await model('prompt_encoder_mask_decoder.onnx', { executionProviders: ['wasm'] });
  await encoder?.release();
  encoder = null;
  encoder = await model('vision_encoder_fp16.onnx', { executionProviders: PROVIDERS[device], freeDimensionOverrides: { batch_size: 1 } });
  // A real run proves the device works and compiles its shaders before the first photo.
  const blank = { pixel_values: new ort.Tensor('float32', new Float32Array(3 * SIZE * SIZE), [1, 3, SIZE, SIZE]) };
  free(await run(encoder, blank));
  const start = performance.now();
  free(await run(encoder, blank));
  return Math.round(performance.now() - start);
}

async function run(session, input) {
  const out = await session.run(input);
  await Promise.all(Object.values(out).map(t => t.getData()));
  return out;
}
const free = out => Object.values(out).forEach(t => t.dispose());

function pixels(bitmap) {
  const ctx = new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, SIZE, SIZE);
  bitmap.close();
  const { data } = ctx.getImageData(0, 0, SIZE, SIZE);
  const n = SIZE * SIZE, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[c * n + i] = (data[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  return new ort.Tensor('float32', out, [1, 3, SIZE, SIZE]);
}

// The depth and person models start on first use, so opening a photo costs nothing extra.
const extra = {};
async function start(name) {
  if (extra[name]) return extra[name];
  for (const device of [...new Set([current, 'cpu'])]) {
    try { return (extra[name] = await ort.InferenceSession.create(at(name), { executionProviders: PROVIDERS[device] })); } catch (e) { console.warn(`${name} on ${device}: ${e.message}`); }
  }
  throw new Error('This part of masking could not start');
}
function read(bitmap, size, box = [0, 0, bitmap.width, bitmap.height]) {
  const ctx = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, ...box, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size).data;
}

// How near each part of the photo is, from 0 (far) to 1 (near).
const DEPTH = 518;
async function depth({ bitmap }) {
  const data = read(bitmap, DEPTH), n = DEPTH * DEPTH, x = new Float32Array(3 * n);
  bitmap.close();
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = (data[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  const out = Object.values(await run(await start('depth.onnx'), { pixel_values: new ort.Tensor('float32', x, [1, 3, DEPTH, DEPTH]) }))[0];
  const map = Float32Array.from(out.data);
  out.dispose();
  let low = Infinity, high = -Infinity;
  for (const v of map) { if (v < low) low = v; if (v > high) high = v; }
  return { map: map.map(v => (v - low) / (high - low || 1)), size: DEPTH };
}

// Background, hair, body skin, face skin, clothes and accessories, as six maps of 0 to 1.
const PARTS = 256;
async function partsIn(bitmap, box) {
  const data = read(bitmap, PARTS, box), n = PARTS * PARTS, x = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[i * 3 + c] = data[i * 4 + c] / 255;
  const out = Object.values(await run(await start('parts.onnx'), { input_29: new ort.Tensor('float32', x, [1, PARTS, PARTS, 3]) }))[0], logits = out.data;
  const maps = Array.from({ length: 6 }, () => new Float32Array(n));
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < 6; k++) sum += maps[k][i] = Math.exp(logits[i * 6 + k]);
    for (let k = 0; k < 6; k++) maps[k][i] /= sum;
  }
  out.dispose();
  return maps;
}
async function parts({ bitmap }) {
  const { width: w, height: h } = bitmap, whole = await partsIn(bitmap, [0, 0, w, h]);
  const b = bounds(whole[0].map(v => 0.5 - v), PARTS);
  let region = { x: 0, y: 0, w: 1, h: 1 }, maps = whole;
  if (b && b.w * b.h < 0.6) {
    // The model sees 256 px, so a person who fills little of the photo gets a second, closer look.
    const pad = 0.15 * Math.max(b.w, b.h), x0 = Math.max(0, b.x - pad), y0 = Math.max(0, b.y - pad);
    region = { x: x0, y: y0, w: Math.min(1, b.x + b.w + pad) - x0, h: Math.min(1, b.y + b.h + pad) - y0 };
    maps = await partsIn(bitmap, [region.x * w, region.y * h, region.w * w, region.h * h]);
  }
  bitmap.close();
  return { maps, size: PARTS, region, found: Boolean(b) && b.area > 0.002 };
}

const encode = async bitmap => {
  const out = await run(encoder, { pixel_values: pixels(bitmap) });
  // Copy to plain CPU tensors so the features outlive a change of device.
  return Object.fromEntries(Object.entries(out).map(([k, t]) => [k, new ort.Tensor(t.type, t.data, t.dims)]));
};

// Points and boxes arrive as fractions of the encoded picture.
async function decode(from, { points = [], box }) {
  const scale = v => Float32Array.from(v, x => x * SIZE);
  const out = await run(decoder, {
    ...from,
    input_points: new ort.Tensor('float32', scale(points.flatMap(p => [p.x, p.y])), [1, 1, points.length, 2]),
    input_labels: new ort.Tensor('int64', BigInt64Array.from(points, p => (p.add === false ? 0n : 1n)), [1, 1, points.length]),
    input_boxes: new ort.Tensor('float32', scale(box ?? []), [1, box ? 1 : 0, 4]),
  });
  return { masks: out.pred_masks.data.slice(), scores: [...out.iou_scores.data], size: out.pred_masks.dims.at(-1) };
}

// Second look at one object, close up. `coarse` is the hover mask cropped to the same region; the close-up only
// replaces it when both agree on what the object is.
async function refine({ closeUp, photo, prompt, coarse }) {
  const { masks, size } = await decode(await encode(closeUp), prompt);
  const seed = prompt.points?.length ? Math.floor(prompt.points[0].y * size) * size + Math.floor(prompt.points[0].x * size) : -1;
  let best = coarse, agreement = 0.75;
  for (let k = 0; k < 3; k++) {
    const mask = cleanLogits(masks.subarray(k * size * size, (k + 1) * size * size), size, seed);
    const score = iou(mask, coarse);
    if (score > agreement) { best = mask; agreement = score; }
  }
  const { width: w, height: h } = photo, ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  ctx.drawImage(photo, 0, 0);
  photo.close();
  const image = ctx.getImageData(0, 0, w, h), px = image.data, grey = new Float32Array(w * h);
  for (let i = 0; i < grey.length; i++) grey[i] = (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11) / 255;
  const alpha = snapToEdges(toAlpha(resample(best, size, w, h)), grey, w, h, Math.max(2, Math.round(Math.max(w, h) / size)));
  px.fill(255);
  for (let i = 0; i < grey.length; i++) px[i * 4 + 3] = alpha[i] * 255;
  ctx.putImageData(image, 0, 0);
  return ctx.canvas.transferToImageBitmap();
}

const handlers = {
  load: ({ device }) => load(device),
  encode: async ({ bitmap }) => { features = null; features = await encode(bitmap); },
  predict: ({ prompt }) => decode(features, prompt),
  refine,
  depth,
  parts,
};

// ONNX sessions cannot overlap, so jobs run strictly one after another.
let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const result = await handlers[data.type](data);
      postMessage({ id: data.id, result }, result?.masks ? [result.masks.buffer] : result instanceof ImageBitmap ? [result] : []);
    } catch (error) {
      postMessage({ id: data.id, error: error.message });
    }
  });
};
