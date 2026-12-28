// Runs SAM 2.1 off the UI thread. The encoder reads a photo once; the decoder answers each hover from those features.
import * as ort from '../node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs';
import { cleanLogits, iou, resample, snapToEdges, toAlpha } from './mask.mjs';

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

const model = (name, options) => ort.InferenceSession.create(new URL(`../models/${name}`, import.meta.url).href, {
  externalData: [{ path: `${name}_data`, data: new URL(`../models/${name}_data`, import.meta.url).href }],
  ...options,
});

async function load(device) {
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
