// Slow pixel work, off the UI thread. Each job runs in its own worker, which then closes and frees its memory.
import { fillHole, grown } from './fill.mjs';
import { healStroke, matte } from './pixels.mjs';
import { boxBlur, resample, snapToEdges } from './mask.mjs';

function read(bitmap) {
  const { width: w, height: h } = bitmap, ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return ctx.getImageData(0, 0, w, h);
}
const greyOf = px => Float32Array.from({ length: px.length / 4 }, (_, i) => (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11) / 255);
const alphaOf = px => Float32Array.from({ length: px.length / 4 }, (_, i) => px[i * 4 + 3] / 255);
function picture(alpha, w, h, rgb) {
  const ctx = new OffscreenCanvas(w, h).getContext('2d'), im = ctx.createImageData(w, h);
  for (let i = 0; i < alpha.length; i++) {
    for (let c = 0; c < 3; c++) im.data[i * 4 + c] = rgb ? rgb[i * 4 + c] : 255;
    im.data[i * 4 + 3] = alpha[i] * 255;
  }
  ctx.putImageData(im, 0, 0);
  return ctx.canvas.transferToImageBitmap();
}

const jobs = {
  // Enlarges a small map until its edges sit on the edges in the photo. `firm` turns likelihoods into a mask.
  snap({ photo, map, size, firm }) {
    const { data, width: w, height: h } = read(photo), values = snapToEdges(resample(map, size, w, h), greyOf(data), w, h, Math.max(2, Math.round(Math.max(w, h) / size * 1.5)));
    return picture(firm ? values.map(v => { const t = Math.min(1, Math.max(0, (v - 0.3) / 0.4)); return t * t * (3 - 2 * t); }) : values.map(v => Math.min(1, Math.max(0, v))), w, h);
  },
  refine({ photo, mask, brushed }) {
    const { data, width: w, height: h } = read(photo), hole = alphaOf(read(brushed).data), alpha = matte(data, alphaOf(read(mask).data), hole, w, h);
    return { image: picture(alpha.map((v, i) => v * hole[i]), w, h), hole: picture(hole, w, h) };
  },
  // Takes an object out. The hole is a little larger than its mask, so no rim of the object stays.
  fill({ photo, mask, spread }) {
    const { data, width: w, height: h } = read(photo), hole = grown(Uint8Array.from(alphaOf(read(mask).data), v => (v > 0.08 ? 1 : 0)), w, h, spread);
    if (!fillHole(data, hole, w, h)) return null;
    const soft = boxBlur(Float32Array.from(grown(hole, w, h, 2)), w, h, 2);
    return picture(soft.map((v, i) => (hole[i] ? 1 : v)), w, h, data);
  },
  heal({ photo, pts, r }) {
    const { data, width: w, height: h } = read(photo), hole = healStroke(data, w, h, pts, r);
    if (!hole) return null;
    // The patch fades over a pixel or two, so no outline shows.
    const soft = boxBlur(Float32Array.from(hole), w, h, 1).map((v, i) => (hole[i] ? Math.min(1, v * 1.6 - 0.2) : 0));
    return picture(soft, w, h, data);
  },
};

onmessage = ({ data }) => {
  try {
    const result = jobs[data.job](data);
    postMessage({ result }, result instanceof ImageBitmap ? [result] : result ? Object.values(result) : []);
  } catch (error) { postMessage({ error: error.message }); }
};
