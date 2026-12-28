import { grade } from './grade.mjs';
import { LOOKS, NEUTRAL, hasLook, parseCube } from './looks.mjs';
import { bounds, centredCrop, cleanLogits, dragCrop, outputSize, pickColour, resample, toAlpha } from './mask.mjs';

const { desktop } = window;
const $ = selector => document.querySelector(selector);
const MAX = 8192, PROXY = 2048, LOGITS = 256;
const view = $('#view'), ctx = view.getContext('2d'), chip = $('#chip');

// ---------- Settings and state ----------
const saved = JSON.parse(localStorage.getItem('settings') ?? '{}');
const opt = {
  theme: matchMedia('(prefers-color-scheme: light)').matches ? 'lightbox' : 'darkroom',
  device: 'auto', ...saved,
  mode: 'mask', tool: 'smart', reach: 'auto', shape: 'rect', action: 'add', result: 'overlay', ratio: 'free', format: null,
};
let photo = null; // { img, w, h, name, type, bytes, proxy, small }
// Every edit is a small description, so undo is instant and nothing degrades the original pixels.
// masks[0] is the whole photo. The others apply their own light, colour and picture where their ops say.
const EMPTY = { ...NEUTRAL, ops: [], soften: 0, grow: 0 };
const FRESH = { masks: [EMPTY, EMPTY], active: 1, crop: null, longest: null };
let doc = FRESH, before = null, past = [], future = []; // `before` holds the document while a slider or handle moves
let cam = { s: 1, x: 0, y: 0 };
let hover = null, live = null, drag = null, pointer = null, cropDraft = null, encoded = null;
let coverage = null, comparing = false;

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const cropRect = () => doc.crop ?? { x: 0, y: 0, w: photo.w, h: photo.h };
const outSize = () => outputSize(cropRect(), doc.longest);
const active = () => doc.masks[doc.active];
// New masking goes to the selected mask, or to a fresh one when the whole photo is selected.
const target = () => doc.active || (doc.masks.length > 1 && !doc.masks.at(-1).ops.length ? doc.masks.length - 1 : doc.masks.length);
const targetMask = () => doc.masks[target()] ?? EMPTY;
// Cutouts and backgrounds use the selected mask, or the newest one that holds something.
const subject = () => (live ? targetMask() : [active(), ...doc.masks.toReversed()].find(m => m.ops.length));
const hasMask = () => doc.masks.some(m => m.ops.length);

const edit = (patch, i = doc.active) => ({ masks: doc.masks.map((m, k) => (k === i ? { ...m, ...patch } : m)) });
function addOps(...ops) {
  const i = target();
  if (i === doc.masks.length) return commit({ masks: [...doc.masks, { ...EMPTY, ops }], active: i });
  commit({ ...edit({ ops: [...doc.masks[i].ops, ...ops] }, i), active: i });
}
function preview(patch) { before ??= doc; doc = { ...doc, ...patch }; draw(); }
function commit(patch) {
  past.push(before ?? doc);
  before = null;
  doc = { ...doc, ...patch };
  future = [];
  refresh();
}
function select(i) {
  const same = photo.exported === doc;
  doc = { ...doc, active: i };
  if (same) photo.exported = doc; // looking at another mask is not a change to save
  hover = null;
  refresh();
}
function step(from, to) {
  if (!from.length || drag) return;
  to.push(before ?? doc);
  before = null;
  doc = from.pop();
  hover = null;
  refresh();
}
const undo = () => step(past, future), redo = () => step(future, past);

// ---------- Mask drawing ----------
// Draws one edit into a mask layer whose context already maps photo pixels to layer pixels at `scale`.
// Eases from solid to clear, because a straight ramp leaves visible lines at both ends.
function easing(gradient) {
  for (let t = 0; t <= 1; t += 0.125) gradient.addColorStop(t, `rgb(255 255 255 / ${1 - t * t * (3 - 2 * t)})`);
  return gradient;
}
function drawText(c, op) {
  const area = box(op.a, op.b), letters = op.stacked ? [...op.text.replace(/\s/g, '')] : [op.text], h = area.h / letters.length;
  c.font = '900 200px Archivo';
  c.fontStretch = op.stacked ? 'normal' : 'expanded';
  letters.forEach((text, i) => {
    const m = c.measureText(text), tw = m.actualBoundingBoxLeft + m.actualBoundingBoxRight, th = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    if (!(tw > 0 && th > 0)) return;
    // Stacked letters stretch to one width, like a poster. A line of text keeps its shape.
    let sx = area.w / tw, sy = h * (op.stacked ? 0.95 : 1) / th;
    if (!op.stacked) sx = sy = Math.min(sx, sy);
    c.save();
    c.translate(area.x + (area.w - tw * sx) / 2, area.y + h * i + (h - th * sy) / 2);
    c.scale(sx, sy);
    c.fillText(text, m.actualBoundingBoxLeft, m.actualBoundingBoxAscent);
    c.restore();
  });
}
function drawOp(c, op, scale) {
  const invert = () => { c.globalCompositeOperation = 'source-out'; c.fillRect(-9, -9, photo.w + 18, photo.h + 18); };
  const adding = op.mode !== 'sub';
  c.save();
  c.fillStyle = c.strokeStyle = '#fff';
  c.imageSmoothingQuality = 'high';
  c.globalCompositeOperation = adding ? 'source-over' : 'destination-out';
  if (op.kind === 'invert') invert();
  else if (op.kind === 'bitmap' && op.outside) {
    if (adding) invert();
    c.globalCompositeOperation = 'destination-in';
    c.drawImage(op.image, op.x, op.y, op.w, op.h);
    if (adding) invert();
  } else if (op.kind === 'bitmap') c.drawImage(op.image, op.x, op.y, op.w, op.h);
  else if (op.kind === 'stroke') {
    const soft = op.r * op.soft * 0.5;
    if (soft * scale > 0.3) c.filter = `blur(${soft * scale}px)`;
    c.lineCap = c.lineJoin = 'round';
    c.lineWidth = Math.max(0.5, 2 * (op.r - soft));
    c.beginPath();
    c.moveTo(op.pts[0].x, op.pts[0].y);
    for (const p of op.pts) c.lineTo(p.x, p.y);
    c.stroke();
  } else if (op.kind === 'path') {
    c.beginPath();
    for (const p of op.pts) c.lineTo(p.x, p.y);
    c.fill();
  } else if (op.kind === 'shape') {
    const { x, y, w, h } = box(op.a, op.b);
    c.beginPath();
    if (op.shape === 'rect') c.rect(x, y, w, h);
    else c.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 7);
    c.fill();
  } else if (op.kind === 'text') drawText(c, op);
  else if (op.kind === 'linear') {
    c.fillStyle = easing(c.createLinearGradient(op.a.x, op.a.y, op.b.x, op.b.y));
    c.fillRect(-9, -9, photo.w + 18, photo.h + 18);
  } else if (op.kind === 'radial') {
    c.translate(op.a.x, op.a.y);
    c.scale(Math.max(1, Math.abs(op.b.x - op.a.x)), Math.max(1, Math.abs(op.b.y - op.a.y)));
    c.fillStyle = easing(c.createRadialGradient(0, 0, Math.min(0.98, 1 - op.soft), 0, 0, 1));
    c.beginPath();
    c.arc(0, 0, 1, 0, 7);
    c.fill();
  } else if (op.kind === 'ray') {
    const length = Math.hypot(op.b.x - op.a.x, op.b.y - op.a.y);
    c.filter = `blur(${length * 0.03 * scale}px)`;
    c.translate(op.a.x, op.a.y);
    c.rotate(Math.atan2(op.b.y - op.a.y, op.b.x - op.a.x));
    c.fillStyle = easing(c.createLinearGradient(0, 0, length, 0));
    c.beginPath();
    for (const [x, y] of [[0, -0.015], [1, -0.075], [1, 0.075], [0, 0.015]]) c.lineTo(x * length, y * length);
    c.fill();
  }
  c.restore();
}

// Measures how much of the target mask covers each part of the photo, for the add or remove guess.
function measure() {
  const c = layer('coverage', LOGITS, LOGITS, { willReadFrequently: true });
  c.setTransform(LOGITS / photo.w, 0, 0, LOGITS / photo.h, 0, 0);
  for (const op of targetMask().ops) drawOp(c, op, LOGITS / Math.max(photo.w, photo.h));
  coverage = c.getImageData(0, 0, LOGITS, LOGITS).data;
}

const layers = {}, keys = {};
function layer(name, w, h, options) {
  const c = (layers[name] ??= canvas(w, h));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const x = c.getContext('2d', options);
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.globalAlpha = 1;
  x.globalCompositeOperation = 'source-over';
  x.filter = 'none';
  x.clearRect(0, 0, w, h);
  return x;
}

// A layer that is only painted again when something in `key` changed.
function cached(name, w, h, key, paintIt) {
  key = [w, h, ...key];
  if (layers[name] && keys[name]?.length === key.length && key.every((v, i) => v === keys[name][i])) return layers[name];
  const c = layer(name, w, h);
  paintIt(c);
  keys[name] = key;
  return c.canvas;
}
const identity = op => op.image ?? op; // the close-up pass swaps the image inside an op
const unitAt = at => Math.max(photo.w, photo.h) / 4000 * at.s;

// One mask as seen through camera `at`, with its edge settings applied. `extra` is a stroke still being drawn.
// shortcut: replays every op when the camera moves; add checkpoints if masks reach several hundred strokes.
function maskLayer(w, h, at, m, extra) {
  // Exports share one canvas between masks, because each full-size one takes up to 260 MB.
  const name = w * h > 12e6 ? 'mask' : `mask${doc.masks.indexOf(m)}`;
  let c = cached(name, w, h, [photo, at.s, at.x, at.y, ...m.ops.map(identity)], a => {
    a.setTransform(at.s, 0, 0, at.s, at.x, at.y);
    for (const op of m.ops) drawOp(a, op, at.s);
  });
  if (extra) {
    const a = layer('live', w, h);
    a.drawImage(c, 0, 0);
    a.setTransform(at.s, 0, 0, at.s, at.x, at.y);
    drawOp(a, extra, at.s);
    c = a.canvas;
  }
  const grow = m.grow * unitAt(at), soften = m.soften * unitAt(at);
  if (!grow && !soften) return c;
  const b = layer('edge', w, h);
  b.filter = `${grow ? `blur(${Math.abs(grow)}px) url(#${grow > 0 ? 'grow' : 'shrink'})` : ''} ${soften ? `blur(${soften}px)` : ''}`;
  b.drawImage(c, 0, 0);
  return b.canvas;
}

function drawPhoto(c, at) {
  c.setTransform(at.s, 0, 0, at.s, at.x, at.y);
  c.imageSmoothingQuality = 'high';
  c.imageSmoothingEnabled = at.s < 4;
  c.drawImage(at.s * photo.w <= photo.proxy.width ? photo.proxy : photo.img, 0, 0, photo.w, photo.h);
  c.setTransform(1, 0, 0, 1, 0, 0);
}

// The photo with the light, colour and pictures of every mask, in order.
function graded(w, h, at, extra) {
  const key = [photo, at.s, at.x, at.y, comparing, ...doc.masks.flatMap(m => [m, ...m.ops.map(identity)])];
  if (extra) key.push({}); // a new object never matches, so a moving stroke always repaints
  return cached('graded', w, h, key, c => {
    drawPhoto(c, at);
    if (comparing) return;
    doc.masks.forEach((m, i) => {
      const mine = extra && i === target() ? extra : null;
      if (!hasLook(m) || (i && !m.ops.length && !mine)) return;
      const mask = i ? maskLayer(w, h, at, m, mine) : null;
      const from = layer('from', w, h);
      from.drawImage(c.canvas, 0, 0);
      grade(c, from.canvas, mask, m, unitAt(at));
      if (!m.picture) return;
      const p = layer('from', w, h), k = Math.max(photo.w / m.picture.width, photo.h / m.picture.height), pw = m.picture.width * k, ph = m.picture.height * k;
      p.setTransform(at.s, 0, 0, at.s, at.x, at.y);
      p.imageSmoothingQuality = 'high';
      p.drawImage(m.picture, (photo.w - pw) / 2, (photo.h - ph) / 2, pw, ph);
      p.setTransform(1, 0, 0, 1, 0, 0);
      if (mask) { p.globalCompositeOperation = 'destination-in'; p.drawImage(mask, 0, 0); }
      c.globalAlpha = m.pictureAmount / 100;
      c.globalCompositeOperation = m.blend;
      c.drawImage(p.canvas, 0, 0);
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
    });
  });
}

// Paints one kind of result. The screen and the exported file both come through here, so they match.
function paint(c, w, h, at, result, extra) {
  const base = result === 'mask' ? null : graded(w, h, at, extra);
  if (result === 'photo') return c.drawImage(base, 0, 0);
  const m = subject(), mask = maskLayer(w, h, at, m, extra);
  if (result === 'mask') {
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, h);
    c.drawImage(mask, 0, 0);
    return;
  }
  if (result === 'colour') { c.fillStyle = $('#fill').value; c.fillRect(0, 0, w, h); }
  if (result === 'blur') {
    c.drawImage(base, 0, 0); // underneath, because blurring fades out towards the photo's borders
    c.filter = `blur(${$('#amount').value * unitAt(at)}px)`;
    c.drawImage(base, 0, 0);
    c.filter = 'none';
  }
  const cut = layer('cut', w, h);
  cut.drawImage(base, 0, 0);
  cut.globalCompositeOperation = 'destination-in';
  cut.drawImage(mask, 0, 0);
  c.drawImage(cut.canvas, 0, 0);
}

// Film colour plus a light contour, so a mask shows even on a photo of the same colour.
function tint(c, source, alpha) {
  const d = 1.5 * devicePixelRatio, line = layer('line', source.width, source.height);
  for (const [x, y] of [[d, 0], [-d, 0], [0, d], [0, -d], [d, d], [-d, -d], [d, -d], [-d, d]]) line.drawImage(source, x, y);
  line.globalCompositeOperation = 'source-in';
  line.fillStyle = '#fff';
  line.fillRect(0, 0, source.width, source.height);
  line.globalCompositeOperation = 'destination-out';
  line.drawImage(source, 0, 0);
  const t = source.getContext('2d');
  t.setTransform(1, 0, 0, 1, 0, 0);
  t.filter = 'none';
  t.globalCompositeOperation = 'source-in';
  t.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--film');
  t.fillRect(0, 0, source.width, source.height);
  c.globalAlpha = alpha;
  c.drawImage(source, 0, 0);
  c.globalAlpha = 1;
  c.drawImage(line.canvas, 0, 0);
}

// ---------- Screen ----------
const checks = (() => {
  const c = canvas(20, 20), x = c.getContext('2d');
  x.fillStyle = '#e2e2e2'; x.fillRect(0, 0, 20, 20);
  x.fillStyle = '#bcbcbc'; x.fillRect(0, 0, 10, 10); x.fillRect(10, 10, 10, 10);
  return ctx.createPattern(c, 'repeat');
})();
let queued = false;
function draw() {
  if (!queued && photo) { queued = true; requestAnimationFrame(() => { queued = false; if (photo) render(); }); }
}
function render() {
  const { width: w, height: h } = view, cropping = opt.mode === 'crop';
  const r = cropping ? { x: 0, y: 0, w: photo.w, h: photo.h } : cropRect();
  const box = [cam.x + r.x * cam.s, cam.y + r.y * cam.s, r.w * cam.s, r.h * cam.s];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(...box);
  ctx.clip();
  const masking = opt.mode === 'mask', result = opt.result === 'overlay' || cropping || comparing || !subject() ? 'photo' : opt.result;
  if (result === 'cutout') { ctx.fillStyle = checks; ctx.fillRect(...box); }
  if (opt.mode === 'compress' && encoded) ctx.drawImage(encoded.bitmap, ...box);
  else paint(ctx, w, h, cam, result, live);
  // Film shows where a mask is, until its own colours do.
  const m = targetMask();
  if (masking && !comparing && !before && (m.ops.length || live) && (opt.result === 'overlay' || (result === 'photo' && !hasLook(m)))) {
    const film = layer('film', w, h);
    film.drawImage(maskLayer(w, h, cam, m, live), 0, 0);
    tint(ctx, film.canvas, 0.55);
  }
  if (masking && hover && !drag) {
    const c = layer('hover', w, h);
    c.setTransform(cam.s, 0, 0, cam.s, cam.x, cam.y);
    drawOp(c, { ...hover.op, mode: 'add' }, cam.s);
    tint(ctx, c.canvas, 0.45);
  }
  ctx.restore();
  if (cropping) drawCropFrame(cropDraft ?? cropRect());
  if (masking && !comparing) drawGuides();
  if (masking && drag?.box) {
    const b = drag.box;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * devicePixelRatio;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(cam.x + b.x * cam.s, cam.y + b.y * cam.s, b.w * cam.s, b.h * cam.s);
    ctx.setLineDash([]);
  }
  if (masking && opt.tool === 'brush' && pointer) {
    ctx.beginPath();
    ctx.arc(cam.x + pointer.x * cam.s, cam.y + pointer.y * cam.s, brushRadius() * cam.s, 0, 7);
    ctx.lineWidth = 3 * devicePixelRatio; ctx.strokeStyle = '#0008'; ctx.stroke();
    ctx.lineWidth = devicePixelRatio; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
}
// Lines and handles of the gradients, rays, shapes and text that the current tool can move.
function drawGuides() {
  const d = devicePixelRatio, at = p => [cam.x + p.x * cam.s, cam.y + p.y * cam.s];
  const outline = op => {
    const [ax, ay] = at(op.a), [bx, by] = at(op.b);
    ctx.beginPath();
    if (op.kind === 'linear') {
      const far = view.width + view.height, l = Math.hypot(bx - ax, by - ay) || 1, nx = -(by - ay) / l * far, ny = (bx - ax) / l * far;
      for (const [x, y] of [[ax, ay], [bx, by]]) { ctx.moveTo(x - nx, y - ny); ctx.lineTo(x + nx, y + ny); }
    } else if (op.kind === 'radial') ctx.ellipse(ax, ay, Math.abs(bx - ax), Math.abs(by - ay), 0, 0, 7);
    else if (op.kind === 'ray') { ctx.moveTo(ax, ay); ctx.lineTo(bx, by); }
    else ctx.rect(ax, ay, bx - ax, by - ay);
    ctx.lineWidth = 3 * d; ctx.strokeStyle = '#0006'; ctx.stroke();
    ctx.lineWidth = 1.25 * d; ctx.strokeStyle = '#fff'; ctx.stroke();
  };
  if (live?.a) outline(live);
  if (drag && !drag.grab) return;
  for (const { op, p, part } of handles()) {
    if (part === 'move') outline(op);
    const [x, y] = at(p), size = (part === 'move' ? 6 : 5) * d;
    ctx.beginPath();
    if (part === 'move') ctx.arc(x, y, size, 0, 7); else ctx.rect(x - size, y - size, size * 2, size * 2);
    ctx.fillStyle = '#fff'; ctx.fill();
    ctx.lineWidth = 1.5 * d; ctx.strokeStyle = '#000a'; ctx.stroke();
  }
}
function drawCropFrame(c) {
  const [x, y, w, h] = [cam.x + c.x * cam.s, cam.y + c.y * cam.s, c.w * cam.s, c.h * cam.s], d = devicePixelRatio;
  ctx.fillStyle = '#000a';
  ctx.beginPath();
  ctx.rect(cam.x, cam.y, photo.w * cam.s, photo.h * cam.s);
  ctx.rect(x, y, w, h);
  ctx.fill('evenodd');
  ctx.strokeStyle = '#fff'; ctx.lineWidth = d;
  ctx.strokeRect(x, y, w, h);
  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  for (const t of [1 / 3, 2 / 3]) { ctx.moveTo(x + w * t, y); ctx.lineTo(x + w * t, y + h); ctx.moveTo(x, y + h * t); ctx.lineTo(x + w, y + h * t); }
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#fff';
  for (const tx of [0, 0.5, 1]) for (const ty of [0, 0.5, 1]) if (tx !== 0.5 || ty !== 0.5) ctx.fillRect(x + w * tx - 5 * d, y + h * ty - 5 * d, 10 * d, 10 * d);
}
function fit() {
  if (!photo) return;
  const r = opt.mode === 'crop' ? { x: 0, y: 0, w: photo.w, h: photo.h } : cropRect(), pad = opt.mode === 'crop' ? 16 * devicePixelRatio : 0;
  const s = Math.min((view.width - pad) / r.w, (view.height - pad) / r.h, 8 * devicePixelRatio);
  cam = { s, x: (view.width - r.w * s) / 2 - r.x * s, y: (view.height - r.h * s) / 2 - r.y * s, fitted: true };
  draw();
}
function zoom(factor, at) {
  const s = Math.min(40, Math.max(0.01, cam.s * factor)), k = s / cam.s;
  cam = { s, x: at.x - (at.x - cam.x) * k, y: at.y - (at.y - cam.y) * k };
  draw();
}
new ResizeObserver(() => {
  const r = view.getBoundingClientRect(), refit = cam.fitted !== false;
  view.width = Math.max(1, Math.round(r.width * devicePixelRatio));
  view.height = Math.max(1, Math.round(r.height * devicePixelRatio));
  if (refit) fit(); else draw();
}).observe($('#stage'));

// ---------- AI ----------
const worker = new Worker('ai-worker.js', { type: 'module' });
const waiting = new Map();
let calls = 0, aiState = 'loading', device = null, info = {}, reading = 0, encoding = Promise.resolve();
worker.onmessage = ({ data }) => {
  const { resolve, reject } = waiting.get(data.id);
  waiting.delete(data.id);
  if (data.error) reject(new Error(data.error)); else resolve(data.result);
};
const ask = (type, data, transfer = []) => new Promise((resolve, reject) => {
  waiting.set(++calls, { resolve, reject });
  worker.postMessage({ id: calls, type, ...data }, transfer);
});

let starting = 0;
async function startAI() {
  const ticket = ++starting; // choosing another chip meanwhile makes this run stop
  setAI('loading');
  const tryDevice = async d => { if (ticket !== starting) return null; try { return { d, ms: await ask('load', { device: d }) }; } catch (e) { console.warn(`${d} unavailable: ${e.message}`); return null; } };
  let best = null;
  if (opt.device !== 'auto') best = await tryDevice(opt.device);
  else {
    best = await tryDevice(saved.fastest ?? 'gpu');
    // A slow or missing GPU is worth comparing with the NPU once; the answer is remembered.
    if (!saved.fastest && info.npu && (!best || best.ms > 1200)) {
      const npu = await tryDevice('npu');
      if (npu && (!best || npu.ms < best.ms)) best = npu;
      else if (best) best = await tryDevice(best.d);
    }
  }
  best ??= await tryDevice('cpu');
  if (ticket !== starting) return;
  if (!best) return setAI('failed');
  if (opt.device === 'auto' && best.d !== 'cpu') { saved.fastest = best.d; persist(); }
  if (opt.device !== 'auto' && best.d !== opt.device) toast(`This computer could not run masking on the ${opt.device.toUpperCase()}, so it uses the CPU.`);
  device = best.d;
  setAI('ready');
  readPhoto();
}
function setAI(state) {
  aiState = state;
  const chipName = { gpu: `GPU, ${info.gpu || 'graphics chip'}`, npu: `NPU, ${info.npu}`, cpu: 'CPU' }[device];
  $('#chip-info').textContent = { loading: 'Starting masking…', failed: 'Smart masking unavailable', ready: `Masking on ${chipName}`, reading: `Masking on ${chipName}` }[state];
  showHint();
}
async function readPhoto() {
  if (!photo || aiState === 'loading' || aiState === 'failed') return;
  const ticket = ++reading, mine = photo;
  setAI('reading');
  await encoding; // on a CPU each read takes seconds, so photos that were replaced meanwhile are skipped
  if (ticket !== reading) return;
  const bitmap = await createImageBitmap(mine.proxy, { resizeWidth: 1024, resizeHeight: 1024, resizeQuality: 'medium' });
  const read = ask('encode', { bitmap }, [bitmap]);
  encoding = read.catch(() => {});
  try { await read; } catch (e) { if (ticket === reading) { setAI('failed'); toast(`Smart masking stopped: ${e.message}`); } return; }
  if (ticket !== reading) return;
  setAI('ready');
  if (pointer) lookAt(pointer);
}

function bitmapOf(alpha, w, h) {
  const c = canvas(w, h), x = c.getContext('2d'), im = x.createImageData(w, h);
  for (let i = 0; i < alpha.length; i++) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = 255; im.data[i * 4 + 3] = alpha[i] * 255; }
  x.putImageData(im, 0, 0);
  return c;
}
const whole = image => ({ kind: 'bitmap', image, x: 0, y: 0, w: photo.w, h: photo.h });

// Turns the model's three guesses into the one the user most likely means.
function choose({ masks, scores }, prompt) {
  const p = prompt.points?.[0], seed = p ? Math.min(LOGITS - 1, Math.floor(p.y * LOGITS)) * LOGITS + Math.min(LOGITS - 1, Math.floor(p.x * LOGITS)) : -1;
  const found = scores.map((score, k) => {
    const logits = cleanLogits(masks.subarray(k * LOGITS * LOGITS, (k + 1) * LOGITS * LOGITS), LOGITS, seed);
    return { score, logits, box: bounds(logits, LOGITS) };
  }).filter(m => m.box && (seed < 0 || m.logits[seed] > 0));
  if (!found.length) return null;
  if (prompt.box) {
    // A box says how big the thing is, so trust the guess that fills it best.
    const [x0, y0, x1, y1] = prompt.box;
    const fill = ({ box: b, score }) => {
      const w = Math.max(0, Math.min(x1, b.x + b.w) - Math.max(x0, b.x)), h = Math.max(0, Math.min(y1, b.y + b.h) - Math.max(y0, b.y));
      return score * w * h / ((x1 - x0) * (y1 - y0) + b.w * b.h - w * h);
    };
    return found.reduce((a, b) => (fill(b) > fill(a) ? b : a));
  }
  const top = Math.max(...found.map(m => m.score)), solid = found.filter(m => m.score > top - 0.25).sort((a, b) => a.box.area - b.box.area);
  if (opt.reach === 'part') return solid[0];
  return found.find(m => m.score === top);
}
const wantsWhole = () => opt.reach === 'object' || opt.reach === 'background';
// One point often scores a detail (a face) above the thing it belongs to (the person). For whole objects, take the
// biggest guess and ask again with its outline as a box, which the model answers far more reliably.
async function findAt(point, entire = wantsWhole()) {
  const prompt = { points: [point] }, answer = await ask('predict', { prompt });
  if (!entire) return choose(answer, prompt);
  const seed = Math.min(LOGITS - 1, Math.floor(point.y * LOGITS)) * LOGITS + Math.min(LOGITS - 1, Math.floor(point.x * LOGITS));
  const guesses = [0, 1, 2].map(k => cleanLogits(answer.masks.subarray(k * LOGITS * LOGITS, (k + 1) * LOGITS * LOGITS), LOGITS, seed))
    .map(logits => ({ logits, box: bounds(logits, LOGITS) })).filter(m => m.box && m.logits[seed] > 0 && m.box.area < 0.9);
  if (!guesses.length) return choose(answer, prompt);
  const { box: b } = guesses.reduce((a, m) => (m.box.area > a.box.area ? m : a));
  const boxed = { points: [point], box: [b.x, b.y, b.x + b.w, b.y + b.h] };
  const m = choose(await ask('predict', { prompt: boxed }), boxed);
  return m ? { ...m, boxed: true } : choose(answer, prompt);
}
// Share of a hovered area that is already masked decides between adding and removing.
function covered(logits) {
  let inside = 0, masked = 0;
  const outside = opt.reach === 'background';
  for (let i = 0; i < logits.length; i++) if (logits[i] > 0 !== outside) { inside++; masked += coverage[i * 4 + 3]; }
  return inside ? masked / inside / 255 : 0;
}

let looking = false, next = null;
async function lookAt(p) {
  if (opt.mode !== 'mask' || drag) return;
  if (opt.tool === 'colour') return lookAtColour(p);
  if (opt.tool !== 'smart' || aiState !== 'ready') return;
  if (looking) { next = p; return; }
  looking = true;
  const ticket = reading, reach = opt.reach, prompt = { points: [{ x: p.x / photo.w, y: p.y / photo.h }] };
  try {
    const m = await findAt(prompt.points[0]);
    if (ticket === reading && reach === opt.reach && pointer && opt.tool === 'smart' && !drag) {
      hover = m && { ...m, prompt, op: quickOp(m), removing: covered(m.logits) > 0.6 };
      showChip();
      draw();
    }
  } catch (e) { console.warn(e); } finally { looking = false; }
  if (next) { const n = next; next = null; lookAt(n); }
}
function colourOp(p, sample) {
  const { width: w, height: h } = sample.canvas;
  const x = Math.min(w - 1, Math.floor(p.x / photo.w * w)), y = Math.min(h - 1, Math.floor(p.y / photo.h * h));
  sample.pixels ??= sample.getImageData(0, 0, w, h).data;
  return whole(bitmapOf(pickColour(sample.pixels, w, h, x, y, +$('#tolerance').value, $('#everywhere').checked), w, h));
}
function lookAtColour(p) {
  hover = { op: colourOp(p, photo.small), removing: false };
  showChip();
  draw();
}

let closeUps = Promise.resolve();
export const settled = async () => { await settle(); await closeUps; };
const quickOp = m => ({ ...whole(bitmapOf(toAlpha(resample(m.logits, LOGITS, 512, 512), 0.8), 512, 512)), outside: opt.reach === 'background' });
function takeSmart(found, mode) {
  const op = { ...found.op, mode };
  hover = null;
  addOps(op);
  if (pointer) lookAt(pointer);
  closeUps = sharpen(op, found);
}
async function sharpen(op, found) {
  const mine = photo;
  // The hover mask shows at once; a close-up pass then replaces it with a sharper one.
  const b = found.box, pad = 0.12;
  const x = Math.max(0, Math.floor((b.x - b.w * pad) * mine.w) - 8), y = Math.max(0, Math.floor((b.y - b.h * pad) * mine.h) - 8);
  const w = Math.min(mine.w, Math.ceil((b.x + b.w * (1 + pad)) * mine.w) + 8) - x, h = Math.min(mine.h, Math.ceil((b.y + b.h * (1 + pad)) * mine.h) + 8) - y;
  const k = Math.min(1, PROXY / Math.max(w, h)), region = { x: x / mine.w, y: y / mine.h, w: w / mine.w, h: h / mine.h };
  const into = q => ({ x: (q.x - region.x) / region.w, y: (q.y - region.y) / region.h });
  const prompt = {
    points: found.prompt.points?.map(into),
    box: found.prompt.points && !found.boxed ? undefined : [into(b), into({ x: b.x + b.w, y: b.y + b.h })].flatMap(q => [q.x, q.y]),
  };
  try {
    const [closeUp, detail] = await Promise.all([
      createImageBitmap(mine.img, x, y, w, h, { resizeWidth: 1024, resizeHeight: 1024, resizeQuality: 'medium' }),
      createImageBitmap(mine.img, x, y, w, h, { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'medium' }),
    ]);
    const image = await ask('refine', { closeUp, photo: detail, prompt, coarse: resample(found.logits, LOGITS, LOGITS, LOGITS, region) }, [closeUp, detail]);
    Object.assign(op, { image, x, y, w, h });
    if (photo === mine) refresh();
  } catch (e) { console.warn(`Kept the quick mask: ${e.message}`); }
}

// ---------- Pointer ----------
const screenPoint = e => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) * devicePixelRatio, y: (e.clientY - r.top) * devicePixelRatio }; };
const photoPoint = e => { const p = screenPoint(e); return { x: (p.x - cam.x) / cam.s, y: (p.y - cam.y) / cam.s }; };
const evenly = (a, b) => { const m = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)); return { x: a.x + m * Math.sign(b.x - a.x), y: a.y + m * Math.sign(b.y - a.y) }; };
const inside = (p, r = cropRect()) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h;
const brushRadius = () => ($('#size').value / 100) ** 2 * Math.max(photo.w, photo.h) * 0.25 + 1;
const SHAPED = ['shape', 'text', 'linear', 'radial', 'ray']; // drawn from point a to point b, and movable afterwards
const styleOf = kind => ({ kind, shape: opt.shape, soft: $('#feather').value / 100, text: $('#text').value || 'TEXT', stacked: $('#stacked').checked });
function handles() {
  if (opt.mode !== 'mask' || !SHAPED.includes(opt.tool)) return [];
  return active().ops.flatMap((op, i) => (op.kind !== opt.tool ? [] : [
    { op, i, part: 'move', p: op.kind === 'radial' ? op.a : { x: (op.a.x + op.b.x) / 2, y: (op.a.y + op.b.y) / 2 } },
    ...(op.kind === 'radial' ? [] : [{ op, i, part: 'a', p: op.a }]),
    { op, i, part: 'b', p: op.b },
  ]));
}
const handleAt = p => handles().map(h => ({ ...h, far: Math.hypot(h.p.x - p.x, h.p.y - p.y) * cam.s })).filter(h => h.far < 14 * devicePixelRatio).sort((a, b) => a.far - b.far)[0];
function moveHandle({ op, i, part }, dx, dy) {
  const shift = q => ({ x: q.x + dx, y: q.y + dy }), moved = { ...op };
  if (part !== 'b') moved.a = shift(op.a);
  if (part !== 'a') moved.b = shift(op.b);
  preview(edit({ ops: active().ops.with(i, moved) }));
}
const box = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });
function gripAt(p) {
  const c = cropRect(), near = 14 * devicePixelRatio / cam.s;
  let g = '';
  if (p.x > c.x - near && p.x < c.x + c.w + near && p.y > c.y - near && p.y < c.y + c.h + near) {
    if (Math.abs(p.y - c.y) < near) g += 'n'; else if (Math.abs(p.y - c.y - c.h) < near) g += 's';
    if (Math.abs(p.x - c.x) < near) g += 'w'; else if (Math.abs(p.x - c.x - c.w) < near) g += 'e';
    return g || 'move';
  }
  return '';
}
const ratioValue = () => opt.ratio === 'free' ? null : opt.ratio === 'original' ? photo.w / photo.h : opt.ratio.split(':').reduce((a, b) => a / b);
const removing = e => e.altKey || (opt.action === 'sub' && opt.tool !== 'smart');
let spaceDown = false;

view.onpointerdown = e => {
  if (!photo || (e.button !== 0 && e.button !== 1)) return;
  view.setPointerCapture(e.pointerId);
  const p = photoPoint(e), mode = removing(e) ? 'sub' : 'add';
  if (e.button === 1 || spaceDown) { drag = { pan: screenPoint(e), cam }; return; }
  if (opt.mode === 'crop') { const grip = gripAt(p); if (grip) drag = { grip, from: p }; return; }
  if (opt.mode !== 'mask') return;
  const ops = {
    brush: { kind: 'stroke', pts: [p], r: brushRadius(), soft: $('#softness').value / 100, mode },
    lasso: { kind: 'path', pts: [p], mode },
  };
  const grab = handleAt(p);
  if (grab) { drag = { grab, from: p }; return; }
  drag = { from: p, at: screenPoint(e), mode };
  live = opt.tool === 'brush' ? ops.brush : null;
  drag.op = SHAPED.includes(opt.tool) ? { ...styleOf(opt.tool), a: p, b: p, mode } : ops[opt.tool];
  if (opt.tool === 'brush') draw();
};
view.onpointermove = e => {
  if (!photo) return;
  const p = photoPoint(e), s = screenPoint(e);
  pointer = inside(p) ? p : null;
  if (drag?.pan) { cam = { s: cam.s, x: drag.cam.x + s.x - drag.pan.x, y: drag.cam.y + s.y - drag.pan.y, fitted: false }; return draw(); }
  if (opt.mode === 'crop') {
    if (drag?.grip) { cropDraft = dragCrop(cropRect(), drag.grip, p.x - drag.from.x, p.y - drag.from.y, photo.w, photo.h, ratioValue()); showNumbers(); return draw(); }
    const g = gripAt(p);
    view.style.cursor = g ? (g === 'move' ? 'move' : `${g}-resize`) : 'default';
    return;
  }
  if (opt.mode !== 'mask') return;
  if (drag?.grab) return moveHandle(drag.grab, p.x - drag.from.x, p.y - drag.from.y);
  if (drag) {
    if (!drag.moved && Math.hypot(s.x - drag.at.x, s.y - drag.at.y) < 5 * devicePixelRatio && opt.tool !== 'brush') return;
    drag.moved = true;
    hover = null;
    const op = drag.op;
    if (opt.tool === 'smart') drag.box = box(drag.from, p);
    else if (opt.tool === 'brush' || opt.tool === 'lasso') { for (const q of e.getCoalescedEvents?.() ?? [e]) op.pts.push(photoPoint(q)); live = op; }
    else if (SHAPED.includes(opt.tool)) live = Object.assign(op, { b: e.shiftKey && ['shape', 'radial'].includes(opt.tool) ? evenly(drag.from, p) : p });
    showChip(e);
    return draw();
  }
  if (!pointer) hover = null;
  view.style.cursor = handleAt(p) ? 'move' : 'crosshair';
  showChip(e);
  if (pointer) lookAt(p);
  if (!pointer || opt.tool === 'brush') draw();
};
view.onpointerup = async e => {
  const d = drag;
  drag = null;
  if (!d || d.pan) return;
  if (d.grab) { if (before) commit({}); return; }
  if (d.grip) { const c = cropDraft; cropDraft = null; if (c) commit({ crop: c }); return; }
  live = null;
  if (opt.tool === 'smart') {
    if (d.moved && d.box) return takeBox(d);
    if (aiState !== 'ready') return showHint();
    const p = d.from;
    if (!inside(p)) return;
    // A fast click can beat the hover preview, so ask again unless the preview is for this very spot.
    const h = hover?.prompt?.points[0];
    if (!h || Math.hypot(h.x * photo.w - p.x, h.y * photo.h - p.y) * cam.s > 6 * devicePixelRatio) { pointer = p; next = null; await settle(); await lookAt(p); }
    if (hover) takeSmart(hover, d.mode === 'sub' ? 'sub' : e.shiftKey ? 'add' : hover.removing ? 'sub' : 'add');
  } else if (opt.tool === 'colour') { if (inside(d.from)) addOps({ ...colourOp(d.from, photo.proxyContext), mode: d.mode }); hover = null; }
  else if (d.moved || opt.tool === 'brush') addOps(d.op);
  draw();
};
const settle = async () => { while (looking) await new Promise(r => setTimeout(r, 5)); };
async function takeBox(d) {
  draw();
  if (aiState !== 'ready' || d.box.w < 2 || d.box.h < 2) return;
  const clampX = v => Math.min(1, Math.max(0, v / photo.w)), clampY = v => Math.min(1, Math.max(0, v / photo.h));
  const prompt = { box: [clampX(d.box.x), clampY(d.box.y), clampX(d.box.x + d.box.w), clampY(d.box.y + d.box.h)] };
  const ticket = reading;
  try {
    const answer = await ask('predict', { prompt });
    const m = ticket === reading && choose(answer, prompt);
    if (m) takeSmart({ ...m, prompt, op: quickOp(m) }, d.mode);
    else toast('Nothing stood out in that box. Try a tighter one.');
  } catch (e) { toast(`Smart masking failed: ${e.message}`); }
}
view.onpointercancel = () => { doc = before ?? doc; before = null; drag = live = cropDraft = null; draw(); };
view.onpointerleave = () => { if (!drag) { pointer = hover = null; showChip(); draw(); } };
// Right-click steps through the sizes of thing under the pointer.
view.oncontextmenu = e => {
  e.preventDefault();
  if (opt.mode === 'mask' && opt.tool === 'smart') cycleReach();
};
const cycleReach = () => { const all = ['auto', 'part', 'object', 'background']; choice('reach', all[(all.indexOf(opt.reach) + 1) % 4]); };
$('#stage').addEventListener('wheel', e => {
  if (!photo) return;
  e.preventDefault();
  // Trackpads pan with two fingers and pinch to zoom; a mouse wheel zooms.
  if (e.ctrlKey || (e.deltaX === 0 && Math.abs(e.deltaY) >= 100)) zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.012 : 0.004)), screenPoint(e));
  else { cam = { s: cam.s, x: cam.x - e.deltaX * devicePixelRatio, y: cam.y - e.deltaY * devicePixelRatio, fitted: false }; draw(); }
}, { passive: false });

// ---------- Words on screen ----------
const HINTS = {
  smart: 'Hover to preview, click to mask, drag a box around tricky things. Right-click changes what gets picked.',
  brush: 'Paint to mask. Hold Alt to remove. [ and ] change the size.',
  lasso: 'Draw around an area to mask it. Hold Alt to remove.',
  shape: 'Drag a shape, then move its handles. Shift keeps it even, Alt removes.',
  colour: 'Hover to preview matching colour, click to mask it. Hold Alt to remove.',
  linear: 'Drag from full effect to none. Move the handles afterwards.',
  radial: 'Drag outwards from the centre. Move the handles afterwards.',
  ray: 'Drag from the light source along the beam. Add as many as you like.',
  text: 'Drag a box for the text, then type it below.',
};
function showHint() {
  const smart = opt.mode === 'mask' && opt.tool === 'smart';
  $('#hint').textContent = !photo ? '' : smart && aiState === 'loading' ? 'Getting smart masking ready. The other tools work now.'
    : smart && aiState === 'reading' ? 'Reading the photo…' : smart && aiState === 'failed' ? 'Smart masking could not start. The other tools still work.'
    : { mask: HINTS[opt.tool], crop: 'Drag the frame or its handles. You can change it later.', resize: 'Sets the size of the exported file.', compress: 'The photo above shows the real compressed result.' }[opt.mode];
}
function showChip(e) {
  if (e) { const r = $('#stage').getBoundingClientRect(); chip.style.translate = `${Math.min(e.clientX - r.left + 16, r.width - 150)}px ${Math.min(e.clientY - r.top + 18, r.height - 26)}px`; }
  const word = { auto: '', part: ' part', object: ' object', background: ' background' }[opt.reach];
  const alt = e?.altKey;
  chip.hidden = opt.mode !== 'mask' || !pointer || !!drag || !['smart', 'colour'].includes(opt.tool) || (opt.tool === 'smart' && !hover && aiState === 'ready');
  chip.textContent = opt.tool === 'smart' && aiState !== 'ready' ? (aiState === 'failed' ? 'Use another tool' : 'One moment…')
    : (alt || hover?.removing || (opt.tool === 'colour' && opt.action === 'sub') ? 'Remove' : 'Add') + (opt.tool === 'colour' ? ' colour' : word);
}
let toastTimer;
function toast(text, label, action) {
  const t = $('#toast');
  t.textContent = text;
  if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = action; t.append(b); }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 7000);
}
const weigh = n => n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`;

function showNumbers() {
  const c = cropDraft ?? cropRect(), o = outSize();
  $('#crop-size').textContent = `${c.w} × ${c.h} px`;
  if (document.activeElement !== $('#out-w')) $('#out-w').value = o.w;
  if (document.activeElement !== $('#out-h')) $('#out-h').value = o.h;
}
function press() {
  for (const set of document.querySelectorAll('[data-set]')) {
    const value = set.dataset.set === 'format' ? format() : opt[set.dataset.set];
    for (const b of set.children) b.setAttribute('aria-pressed', b.dataset.value === value);
  }
  for (const b of $('#modes').children) b.setAttribute('aria-pressed', b.dataset.mode === opt.mode);
  for (const b of $('#tools').children) b.setAttribute('aria-pressed', b.dataset.tool === opt.tool);
  for (const g of document.querySelectorAll('[data-opt]')) g.hidden = !g.dataset.opt.split(' ').includes(opt.tool);
  for (const g of document.querySelectorAll('[data-result]')) g.hidden = g.dataset.result !== opt.result;
  for (const b of $('#presets').children) b.setAttribute('aria-pressed', +b.dataset.long === doc.longest);
}
// ---------- Masks, filters and pictures ----------
const looks = [...LOOKS];
function showMasks() {
  $('#masks').replaceChildren(...doc.masks.map((m, i) => {
    const b = document.createElement('button');
    b.textContent = i ? `Mask ${i}` : 'Whole photo';
    b.setAttribute('aria-pressed', i === doc.active);
    b.onclick = () => select(i);
    return b;
  }));
  const m = active();
  for (const el of document.querySelectorAll('[data-adjust]')) el.value = m[el.dataset.adjust];
  $('#soften').disabled = $('#grow-by').disabled = !doc.active;
  $('#remove-mask').disabled = !doc.active;
  $('#look-amount').hidden = !m.look;
  $('#picture-options').hidden = !m.picture;
  for (const b of $('#looks').children) b.setAttribute('aria-pressed', b.look === m.look);
}
const swatchSettings = new Map(); // kept, so each filter's table is worked out only once
const swatchOf = look => {
  const small = photo.small.canvas, c = canvas(66, 44), k = Math.max(66 / small.width, 44 / small.height), x = c.getContext('2d');
  x.drawImage(small, (66 - small.width * k) / 2, (44 - small.height * k) / 2, small.width * k, small.height * k);
  if (!look) return c;
  if (!swatchSettings.has(look)) swatchSettings.set(look, { ...NEUTRAL, look });
  grade(x, c, null, swatchSettings.get(look), 0);
  return c;
};
function showLooks() {
  $('#looks').replaceChildren(...[null, ...looks].map(look => {
    const b = document.createElement('button');
    b.look = look;
    b.append(swatchOf(look), look?.name ?? 'Original');
    b.onclick = () => { if (opt.result === 'overlay') opt.result = 'photo'; commit(edit({ look })); };
    b.setAttribute('aria-pressed', look === active().look);
    return b;
  }));
}
async function addCube(file) {
  try {
    if (file.size > 20e6) throw new Error('the file is too large');
    const look = parseCube(await file.text(), file.name.replace(/\.cube$/i, ''));
    looks.push(look);
    if (!photo) return toast(`Added the filter ${look.name}. Open a photo to use it.`);
    showLooks();
    if (opt.result === 'overlay') opt.result = 'photo';
    commit(edit({ look }));
  } catch (e) { toast(`Could not add ${file.name}: ${e.message}.`); }
}
async function openPicture(file) {
  try {
    const img = await decode(file), picture = scaled(img, 4096).canvas;
    img.close();
    return picture;
  } catch (e) { console.warn(e); toast(`Could not open ${file.name} as a second photo.`); return null; }
}
const compare = on => { if (photo && comparing !== on) { comparing = on; draw(); } };

// ---------- Quick styles ----------
// Each one builds ordinary masks, so everything stays editable and one undo takes it back.
const at = (x, y) => { const r = cropRect(); return { x: r.x + x * r.w, y: r.y + y * r.h }; };
const op = (kind, a, b, more) => ({ ...styleOf(kind), a: at(...a), b: at(...b), mode: 'add', ...more });
async function findSubject(outside) {
  if (aiState !== 'ready') { toast('Smart masking is still getting ready. Try again in a moment.'); return null; }
  const ticket = reading, seen = [];
  // Photos keep their subject near the middle, so look there and take the largest thing that is not the backdrop.
  for (const p of [[0.5, 0.5], [0.5, 0.35], [0.5, 0.68], [0.36, 0.5], [0.64, 0.5]]) {
    const point = { x: p[0], y: p[1] }, m = await findAt(point, true);
    const last = LOGITS - 2, corners = [[1, 1], [last, 1], [1, last], [last, last]].filter(([x, y]) => m?.logits[y * LOGITS + x] > 0).length;
    if (m && m.box.area < 0.85 && corners < 3) seen.push({ ...m, prompt: { points: [point] } });
  }
  if (ticket !== reading) return null;
  const found = seen.sort((a, b) => b.box.area - a.box.area)[0];
  if (!found) { toast('No clear subject in this photo. Mask it yourself first, then use the sliders.'); return null; }
  const smart = { ...quickOp(found), outside, mode: 'add' };
  return { smart, refine: () => { closeUps = sharpen(smart, found); } };
}
const STYLES = {
  fade: () => ({ result: 'photo', masks: [
    { brightness: -22, contrast: 20, saturation: -25 },
    { wash: 78, washColour: '#c2203a', ops: [op('linear', [0.42, 0.02], [0.52, 0.4]), op('linear', [0.6, 0.98], [0.5, 0.62])] },
  ] }),
  light: () => ({ result: 'photo', masks: [
    { brightness: -50, contrast: 20, warmth: 10, vibrance: 15 },
    { brightness: 60, warmth: 30, wash: 62, washColour: '#ffc676', ops: [op('ray', [1.02, -0.08], [0.1, 0.62]), op('ray', [1.02, -0.08], [0.34, 0.95]), op('ray', [1.02, -0.08], [0.7, 1.05])] },
  ] }),
  pop: async () => {
    const found = await findSubject(true);
    return found && { ...found, result: 'photo', masks: [{ contrast: 14, vibrance: 22 }, { brightness: -42, saturation: -70, sharpness: -30, ops: [found.smart] }] };
  },
  double: async picture => {
    const found = await findSubject(false);
    return found && { ...found, result: 'colour', masks: [{}, { saturation: -80, contrast: 30, brightness: -40, picture, blend: 'screen', ops: [found.smart] }] };
  },
  poster: () => {
    const letters = $('#text').value.replace(/\s/g, '').length || 4, half = Math.min(0.46, 0.92 / letters * 1.35 * cropRect().h / cropRect().w / 2);
    $('#stacked').checked = true;
    return { result: 'colour', masks: [{ contrast: 15, vibrance: 20 }, { ops: [op('text', [0.5 - half, 0.04], [0.5 + half, 0.96])] }] };
  },
};
async function applyStyle(name, picture) {
  try {
    const mine = photo, style = await STYLES[name](picture);
    if (!style || photo !== mine) return;
    opt.result = style.result;
    if (name === 'poster') opt.tool = 'text';
    commit({ masks: style.masks.map(m => ({ ...EMPTY, ...m })), active: 1 });
    style.refine?.();
  } catch (e) { toast(`That style did not work here: ${e.message}`); }
}

// Call after any change to the document.
function refresh() {
  document.body.classList.toggle('empty', !photo);
  document.body.dataset.mode = opt.mode;
  document.documentElement.dataset.theme = opt.theme;
  desktop.setDirty(past.length > 0 && doc !== photo?.exported);
  press();
  showHint();
  if (!photo) return;
  measure();
  showMasks();
  $('#undo').disabled = !past.length;
  $('#redo').disabled = !future.length;

  $('#clear').disabled = !targetMask().ops.length;
  showChip();
  $('#quality-group').hidden = format() === 'png';
  $('#export').textContent = { photo: 'Export photo', cutout: 'Export cutout', mask: 'Export mask' }[exportKind()] ?? 'Export photo';
  encoded?.bitmap.close();
  encoded = null;
  if (opt.mode === 'compress') weighSoon();
  showNumbers();
  if (cam.fitted !== false) fit(); else draw();
}

// Runs one job in a throwaway worker, which also gives back all the memory it used.
async function inHelper(script, job, transfer) {
  const helper = new Worker(script);
  try {
    return await new Promise((resolve, reject) => {
      helper.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data.result));
      helper.onerror = () => reject(new Error('A background task stopped'));
      helper.postMessage(job, transfer);
    });
  } finally { helper.terminate(); }
}

// ---------- Export ----------
const exportKind = () => (!hasMask() || comparing ? 'photo' : opt.result === 'overlay' ? 'cutout' : opt.result);
const format = () => opt.format ?? (['cutout', 'mask'].includes(exportKind()) ? 'png' : { 'image/jpeg': 'jpeg', 'image/heic': 'jpeg', 'image/webp': 'webp' }[photo?.type] ?? 'png');
export async function makeFile() {
  const { w, h } = outSize(), r = cropRect(), c = canvas(w, h), x = c.getContext('2d'), s = w / r.w;
  if (format() === 'jpeg') { x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); } // JPEG has no transparency
  paint(x, w, h, { s, x: -r.x * s, y: -r.y * s }, exportKind());
  const options = { type: `image/${format()}`, quality: $('#quality').value / 100 };
  for (const k in layers) delete layers[k]; // full-size layers are too big to keep around
  const bitmap = await createImageBitmap(c);
  return inHelper('encode-worker.js', { bitmap, options }, [bitmap]);
}
let weighTimer, weighing = 0;
function weighSoon() {
  const ticket = ++weighing;
  $('#weight').textContent = 'Measuring…';
  clearTimeout(weighTimer);
  weighTimer = setTimeout(async () => {
    try {
      const blob = await makeFile(), bitmap = await createImageBitmap(blob);
      if (ticket !== weighing || opt.mode !== 'compress') return bitmap.close();
      encoded = { bitmap };
      const o = outSize();
      $('#weight').textContent = `${weigh(blob.size)}, ${o.w} × ${o.h} px (original ${weigh(photo.bytes)})`;
      draw();
    } catch (e) { if (ticket === weighing) $('#weight').textContent = e.message; }
  }, 200);
}
async function exportFile() {
  if (!photo || $('#export').disabled) return;
  const button = $('#export'), mine = photo;
  button.disabled = true;
  try {
    await closeUps; // a quick click on Export would otherwise save the rough first mask
    if (photo !== mine) return;
    const kind = exportKind(), ext = format() === 'jpeg' ? 'jpg' : format(), state = doc, blob = await makeFile();
    const file = await desktop.save(await blob.arrayBuffer(), `${mine.name}-${kind === 'photo' ? 'edited' : kind}.${ext}`, ext);
    if (file) {
      mine.exported = state;
      desktop.setDirty(doc !== state);
      toast(`Saved, ${weigh(blob.size)}.`, 'Show file', () => desktop.reveal(file));
    }
  } catch (e) { toast(`Export failed: ${e.message}`); } finally { button.disabled = false; }
}

// ---------- Opening ----------
async function decode(file) {
  if (/svg/.test(file.type)) {
    const img = new Image(), url = URL.createObjectURL(file);
    try {
      img.src = url;
      await img.decode();
      const w = img.naturalWidth || 1024, h = img.naturalHeight || 1024, k = Math.max(1, PROXY / Math.max(w, h)), c = canvas(Math.round(w * k), Math.round(h * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await createImageBitmap(c);
    } finally { URL.revokeObjectURL(url); }
  }
  try { return await createImageBitmap(file); } catch { /* not a format Chromium knows */ }
  const buffer = await file.arrayBuffer();
  return inHelper('decode-worker.js', buffer, [buffer]);
}
function scaled(img, longest) {
  const k = Math.min(1, longest / Math.max(img.width, img.height)), c = canvas(Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k)));
  const x = c.getContext('2d', { willReadFrequently: longest < PROXY });
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, c.width, c.height);
  return x;
}
let opening = false;
export async function openFile(file) {
  if (/\.cube$/i.test(file?.name)) return addCube(file);
  if (!file || opening || drag || !(await desktop.confirmDiscard())) return;
  opening = true;
  $('#hint').textContent = 'Opening…';
  try {
    let img = await decode(file);
    const from = `${img.width} × ${img.height}`, big = Math.max(img.width, img.height) > MAX;
    if (big) {
      const k = MAX / Math.max(img.width, img.height), full = img;
      img = await createImageBitmap(full, { resizeWidth: Math.max(1, Math.round(full.width * k)), resizeHeight: Math.max(1, Math.round(full.height * k)), resizeQuality: 'high' });
      full.close();
    }
    photo?.img.close();
    const proxyContext = scaled(img, PROXY);
    photo = { img, w: img.width, h: img.height, name: file.name.replace(/\.[^.]+$/, '') || 'photo', type: /\.hei[cf]$/i.test(file.name) ? 'image/heic' : file.type, bytes: file.size, proxyContext, proxy: proxyContext.canvas, small: scaled(img, 1024) };
    doc = FRESH; before = null; past = []; future = [];
    hover = live = pointer = null;
    Object.assign(opt, { mode: 'mask', tool: 'smart', result: 'overlay', format: null, ratio: 'free' });
    cam = { s: 1, x: 0, y: 0 };
    refresh();
    if (big) toast(`This photo is ${from} px. PhotoMini works up to 8K, so it was scaled to ${photo.w} × ${photo.h}.`);
    readPhoto();
    showLooks();
  } catch (e) {
    console.warn(e);
    toast(`Could not open ${file.name}. The file may be damaged or in a format PhotoMini does not read.`);
  } finally { opening = false; showHint(); }
}

// ---------- Controls ----------
const persist = () => localStorage.setItem('settings', JSON.stringify({ ...saved, theme: opt.theme, device: opt.device }));
function choice(name, value) {
  opt[name] = value;
  hover = null;
  if (name === 'theme' || name === 'device') persist();
  if (name === 'theme') { refresh(); const css = getComputedStyle(document.documentElement); return desktop.setTitlebar(css.getPropertyValue('--panel'), css.getPropertyValue('--text')); }
  if (name === 'device') { press(); return startAI(); }
  if (name === 'ratio' && value !== 'free') return commit({ crop: centredCrop(photo.w, photo.h, ratioValue()) });
  refresh();
  if (name === 'reach' && pointer) lookAt(pointer);
}
function setMode(mode) { opt.mode = mode; hover = null; cam = { ...cam, fitted: true }; view.style.cursor = mode === 'mask' ? 'crosshair' : 'default'; refresh(); }
function setTool(tool) { if (opt.mode === 'mask') { opt.tool = tool; hover = null; refresh(); } }
view.style.cursor = 'crosshair';

document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mode) setMode(b.dataset.mode);
  if (b.dataset.tool) setTool(b.dataset.tool);
  if (b.dataset.long) commit({ longest: +b.dataset.long });
  const set = b.parentElement?.dataset.set; // a list may have redrawn itself during its own click
  if (set) { choice(set, b.dataset.value); b.closest('[popover]')?.hidePopover(); }
});
const on = (id, event, action) => $(id).addEventListener(event, action);
const pickFile = () => $('#file').click();
on('#open', 'click', pickFile);
on('#open2', 'click', pickFile);
on('#file', 'change', e => { openFile(e.target.files[0]); e.target.value = ''; });
on('#export', 'click', exportFile);
on('#new-mask', 'click', () => { const i = doc.masks.findIndex((m, k) => k && !m.ops.length && !hasLook(m)); if (i > 0) select(i); else commit({ masks: [...doc.masks, EMPTY], active: doc.masks.length }); });
on('#remove-mask', 'click', () => commit({ masks: doc.masks.filter((_, i) => i !== doc.active), active: doc.active - 1 }));
on('#add-lut', 'click', () => $('#lut').click());
on('#lut', 'change', e => { addCube(e.target.files[0]); e.target.value = ''; });
let forStyle = false;
on('#add-picture', 'click', () => { forStyle = false; $('#picture').click(); });
on('#remove-picture', 'click', () => commit(edit({ picture: null })));
on('#picture', 'change', async e => {
  const mine = photo, picture = await openPicture(e.target.files[0]);
  e.target.value = '';
  if (!picture || photo !== mine) return;
  if (forStyle) return applyStyle('double', picture);
  if (opt.result === 'overlay') opt.result = 'photo';
  commit(edit({ picture }));
});
for (const b of document.querySelectorAll('[data-style]')) b.onclick = () => {
  $('#styles').hidePopover();
  if (b.dataset.style === 'double') { forStyle = true; $('#picture').click(); } else applyStyle(b.dataset.style);
};
on('#compare', 'pointerdown', () => compare(true));
for (const type of ['pointerup', 'pointerleave', 'pointercancel']) on('#compare', type, () => compare(false));
on('#undo', 'click', undo);
on('#redo', 'click', redo);
on('#invert', 'click', () => addOps({ kind: 'invert' }));
on('#clear', 'click', () => commit(edit({ ops: [] }, target())));
on('#uncrop', 'click', () => { opt.ratio = 'free'; commit({ crop: null }); });
on('#unsize', 'click', () => commit({ longest: null }));
for (const el of document.querySelectorAll('[data-adjust]')) {
  const key = el.dataset.adjust, change = () => {
    // The first change of light or colour shows the photo itself instead of the film.
    if (opt.result === 'overlay' && key !== 'soften' && key !== 'grow') { opt.result = 'photo'; press(); }
    preview(edit({ [key]: el.type === 'range' ? +el.value : el.value }));
  };
  el.addEventListener('input', change);
  el.addEventListener('change', () => { change(); commit({}); });
  if (el.type === 'range') el.addEventListener('dblclick', () => { el.value = EMPTY[key]; change(); commit({}); });
}
// Typing or changing the feather restyles the last text or gradient drawn, so nothing has to be drawn again.
for (const id of ['#feather', '#text', '#stacked']) {
  const restyle = () => {
    const ops = active().ops, i = ops.findLastIndex(op => op.kind === opt.tool);
    if (i >= 0) preview(edit({ ops: ops.with(i, { ...ops[i], ...styleOf(opt.tool), shape: ops[i].shape }) }));
  };
  on(id, 'input', restyle);
  on(id, 'change', () => { restyle(); if (before) commit({}); });
}
for (const [id, side] of [['#out-w', 'w'], ['#out-h', 'h']]) on(id, 'change', e => {
  const c = cropRect(), v = Math.round(+e.target.value);
  e.target.blur();
  if (v >= 1) commit({ longest: Math.min(MAX, Math.max(1, Math.round(v * Math.max(c.w, c.h) / c[side]))) }); else showNumbers();
});
for (const id of ['#fill', '#amount', '#size', '#softness']) on(id, 'input', draw);
on('#quality', 'input', e => { $('#quality-out').textContent = e.target.value; weighSoon(); });

const KEYS = { v: 'smart', b: 'brush', l: 'lasso', r: 'shape', c: 'colour', g: 'linear', o: 'radial', y: 'ray', t: 'text' };
const COMMANDS = { open: pickFile, export: exportFile, undo, redo };
addEventListener('keydown', e => {
  if (e.target.matches('input[type=number], input[type=text]')) return;
  const k = e.key.toLowerCase();
  if (e.metaKey || e.ctrlKey) {
    const command = { o: 'open', e: 'export', s: 'export', z: e.shiftKey ? 'redo' : 'undo', y: 'redo' }[k];
    if (command) { e.preventDefault(); if (!e.repeat || /do$/.test(command)) COMMANDS[command](); }
    if (k === '0') { e.preventDefault(); fit(); }
    return;
  }
  if (!photo) return;
  if (KEYS[k]) setTool(KEYS[k]);
  if (k === '\\') compare(true);
  if (k === '[' || k === ']') { $('#size').value = +$('#size').value + (k === ']' ? 4 : -4); draw(); }
  if (k === ' ' && !e.target.closest('button, input')) { e.preventDefault(); spaceDown = true; view.style.cursor = 'grab'; }
});
addEventListener('keyup', e => { if (e.key === '\\') compare(false); if (e.key === ' ') { spaceDown = false; view.style.cursor = opt.mode === 'mask' ? 'crosshair' : 'default'; } });
addEventListener('blur', () => compare(false)); // the key release goes to another window
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drop'); openFile(e.dataTransfer.files[0]); });
addEventListener('paste', e => openFile([...e.clipboardData.files].find(f => f.type.startsWith('image/'))));

// ---------- Updates ----------
desktop.onMenu(name => COMMANDS[name]?.());
desktop.onUpdate(({ version, notes }) => {
  $('#update').textContent = `Update to ${version}`;
  $('#update').hidden = false;
  $('#news-title').textContent = `What’s new in ${version}`;
  // Notes come from the internet: read their text, never insert their HTML.
  $('#notes').replaceChildren(...notes.flatMap(({ version: v, note }) => {
    const lines = [...new DOMParser().parseFromString(note ?? '', 'text/html').querySelectorAll('li, p')].map(n => n.textContent.trim()).filter(Boolean);
    const h = document.createElement('h3'), ul = document.createElement('ul');
    h.textContent = v;
    ul.append(...(lines.length ? lines : ['Fixes and improvements.']).map(t => Object.assign(document.createElement('li'), { textContent: t })));
    return [h, ul];
  }));
  toast(`PhotoMini ${version} is available.`, 'See what’s new', () => { $('#toast').hidden = true; $('#news').showPopover(); });
});
desktop.onUpdateProgress(percent => { $('#install').textContent = `Downloading ${percent}%`; });
on('#install', 'click', async e => {
  e.target.disabled = true;
  const outcome = await desktop.installUpdate();
  if (outcome) { e.target.disabled = false; e.target.textContent = 'Update and restart'; }
  if (outcome === 'failed') toast('The update could not install itself, so the download page is open in your browser.');
});

document.fonts.load('900 200px Archivo'); // canvas text falls back silently when a font is not loaded yet
refresh();
info = await desktop.info();
document.body.classList.add(info.mac ? 'mac' : 'windows');
$('#version').textContent = info.version;
document.title = `PhotoMini ${info.version}`;
$('#gpu-name').textContent = info.gpu || 'None found';
$('#npu-name').textContent = info.npu || 'None found';
choice('theme', opt.theme);
desktop.ready();
startAI();
