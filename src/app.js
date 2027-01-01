import { grade, lensBlur } from './grade.mjs';
import { fixLight, straighten } from './best.mjs';
import * as C from './cull.mjs';
import { GROUPS, HUES, LIGHT, LOOKS, NEUTRAL, adjust, autoTone, changesColour, changesDetail, curveTable, hasLook, narrow, neutralise, parseCube, sample as readTable, unpackLooks, widen } from './looks.mjs';
import { bounds, centredCrop, cleanLogits, dragCrop, isBackdrop, isGround, outputSize, pickColour, resample, standouts, toAlpha } from './mask.mjs';
import { matchTable } from './match.mjs';
import { motion, record } from './motion.mjs';
import { countLevels, hazeOf, lampLight } from './pixels.mjs';
import { EMPTY, FRESH, describe, flatten, fromStyle, pack, readDoc, readStyle, readView, toStyle, unpack } from './project.mjs';
import { PAPERS, SIZES, cropAround, frameHead, sheetLayout, sizeById } from './sizes.mjs';
import { LEVEL, apply, frameSize, invert as inverse, isLevel, matrixOf, times, warp } from './warp.mjs';

const { desktop } = window;
const $ = selector => document.querySelector(selector);
const MAX = 8192, PROXY = 2048, LOGITS = 256;
const view = $('#view'), ctx = view.getContext('2d'), chip = $('#chip');

// ---------- Settings and state ----------
const saved = JSON.parse(localStorage.getItem('settings') ?? '{}');
const opt = {
  theme: matchMedia('(prefers-color-scheme: light)').matches ? 'lightbox' : 'darkroom',
  device: 'auto', ...saved,
  mode: 'mask', tool: 'smart', reach: 'auto', shape: 'rect', action: 'add', result: 'overlay', ratio: 'free', format: null, limit: null,
  range: 'colour', channel: 'all', mix: 'red',
};
let photo = null; // { img, w, h, name, type, bytes, source, proxy, small }
// Every edit is a small description, so undo is instant and nothing degrades the original pixels.
// masks[0] is the whole photo. The others apply their own light, colour and picture where their ops say.
// Masks and healed spots live in photo pixels. The crop lives in frame pixels: the photo after straightening and turning.
let doc = FRESH, before = null, past = [], future = []; // `before` holds the document while a slider or handle moves
let cam = { s: 1, x: 0, y: 0 };
let hover = null, live = null, drag = null, pointer = null, cropDraft = null, encoded = null;
let coverage = null, comparing = false, wipe = null; // `wipe` is where the before and after line stands, from 0 to 1

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const frame = () => frameSize(doc.level, photo.w, photo.h);
const lenses = new WeakMap();
function lens() {
  let l = lenses.get(doc.level);
  if (l?.photo !== photo) { const m = matrixOf(doc.level, photo.w, photo.h); lenses.set(doc.level, l = { photo, m, back: inverse(m) }); }
  return l;
}
const toFrame = p => (isLevel(doc.level) ? p : apply(lens().m, p)), toPhoto = p => (isLevel(doc.level) ? p : apply(lens().back, p));
const toScreen = p => { const q = toFrame(p); return [cam.x + q.x * cam.s, cam.y + q.y * cam.s]; };
const cropRect = () => doc.crop ?? { x: 0, y: 0, ...frame() };
const outSize = () => (doc.size ? { w: doc.size.w, h: doc.size.h } : outputSize(cropRect(), doc.longest));
const active = () => doc.masks[doc.active];
// New masking goes to the selected mask, or to a fresh one when the whole photo is selected.
const target = () => doc.active || (doc.masks.length > 1 && !doc.masks.at(-1).ops.length ? doc.masks.length - 1 : doc.masks.length);
const targetMask = () => doc.masks[target()] ?? EMPTY;
// Cutouts and backgrounds use the selected mask, or the newest one that holds something. A layer that a style added on
// top, such as a sticker or fog, only counts when there is nothing else.
const subject = () => {
  if (live && !targetMask().layer) return targetMask();
  const some = [active(), ...doc.masks.toReversed()].filter(m => m.ops.length);
  return some.find(m => !m.layer) ?? some[0];
};
// Stickers and text stay visible beside the subject when its background changes. Kept, so the mask cache still matches.
let joined = {};
function withFront(m) {
  const front = m.layer ? [] : doc.masks.filter(f => f.layer === 'front' && f.ops.length);
  if (!front.length) return m;
  if (joined.masks !== doc.masks || joined.of !== m) joined = { masks: doc.masks, of: m, mask: { ...EMPTY, ops: [m, ...front].map(({ ops, soften, grow }) => ({ kind: 'group', mode: 'add', ops, soften, grow })) } };
  return joined.mask;
}
const hasMask = () => doc.masks.some(m => m.ops.length);

const edit = (patch, i = doc.active) => ({ masks: doc.masks.map((m, k) => (k === i ? { ...m, ...patch } : m)) });
function addOps(...ops) {
  const i = target();
  if (i === doc.masks.length) return commit({ masks: [...doc.masks, { ...EMPTY, ops }], active: i });
  commit({ ...edit({ ops: [...doc.masks[i].ops, ...ops] }, i), active: i });
}
function preview(patch) { before ??= doc; doc = { ...doc, ...patch }; draw(); levelsSoon(); }
function commit(patch) {
  past.push(before ?? doc);
  before = null;
  doc = { ...doc, ...patch };
  future = [];
  refresh();
  if (past.at(-1).masks !== doc.masks) explainEmpty();
}
// Light and filters on a mask without an area change nothing on screen, so say why and offer the likely wish.
function explainEmpty() {
  const m = active();
  if (!doc.active || m.ops.length || !hasLook(m)) return;
  toast('This mask is empty, so nothing changes yet. Mark an area first.', 'Use on whole photo', () => {
    if (active() !== m) return;
    const chosen = Object.fromEntries(Object.entries(m).filter(([key, value]) => key in NEUTRAL && value !== EMPTY[key]));
    commit({ masks: doc.masks.map((o, i) => (!i ? { ...o, ...chosen } : o === m ? EMPTY : o)), active: 0 });
  });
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
const steps = () => [...past, before ?? doc, ...future.toReversed()];
function jump(i) {
  if (drag || before) return;
  const all = steps();
  past = all.slice(0, i); doc = all[i]; future = all.slice(i + 1).reverse();
  hover = null;
  refresh();
}
function showHistory() {
  const all = steps();
  $('#steps').replaceChildren(...all.map((d, i) => {
    const b = document.createElement('button');
    b.textContent = i ? describe(all[i - 1], d) : 'Opened photo';
    b.className = i > past.length ? 'later' : '';
    b.setAttribute('aria-pressed', i === past.length);
    b.onclick = () => jump(i);
    return b;
  }));
  $('#steps').children[past.length].scrollIntoView({ block: 'nearest' });
}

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
const JOIN = { add: 'source-over', sub: 'destination-out', and: 'destination-in' };
function drawOp(c, op, scale, deep = 0) {
  if (op.kind === 'patch') {
    // Swaps the brushed part of the mask for its refined version.
    c.save();
    c.imageSmoothingQuality = 'high';
    c.globalCompositeOperation = 'destination-out';
    c.drawImage(op.hole, op.x, op.y, op.w, op.h);
    c.globalCompositeOperation = 'lighter';
    c.drawImage(op.image, op.x, op.y, op.w, op.h);
    return c.restore();
  }
  if (op.kind === 'group' || op.mode === 'and') {
    // Drawn on its own first, because keeping only the overlap needs the whole shape at once.
    const { width: w, height: h } = c.canvas, t = layer(`apart${deep}`, w, h);
    t.setTransform(c.getTransform());
    if (op.kind === 'group') for (const o of op.ops) drawOp(t, o, scale, deep + 1); else drawOp(t, { ...op, mode: 'add' }, scale, deep + 1);
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalCompositeOperation = JOIN[op.mode];
    c.drawImage(edged(t.canvas, op, Math.max(photo.w, photo.h) / 4000 * scale, deep), 0, 0);
    return c.restore();
  }
  const invert = () => { c.globalCompositeOperation = 'source-out'; c.fillRect(-9, -9, photo.w + 18, photo.h + 18); };
  const adding = op.mode !== 'sub';
  c.save();
  c.globalAlpha = op.strength ?? 1;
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
  } else if (op.kind === 'lamp') { if (op.image) c.drawImage(op.image, 0, 0, photo.w, photo.h); }
  else if (op.kind === 'ray') {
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
let shelf = ''; // small side pictures use layers of their own, so the ones on screen stay
function layer(name, w, h, options) {
  name = shelf + name;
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
  const short = name;
  name = shelf + name;
  if (layers[name] && keys[name]?.length === key.length && key.every((v, i) => v === keys[name][i])) return layers[name];
  const c = layer(short, w, h);
  paintIt(c);
  keys[name] = key;
  return c.canvas;
}
const identity = op => (op.kind === 'group' ? [op, ...op.ops.flatMap(identity)] : op.image ?? op); // the close-up pass swaps the image inside an op
const unitAt = at => Math.max(photo.w, photo.h) / 4000 * at.s;

// One mask as seen through camera `at`, with its edge settings applied. `extra` is a stroke still being drawn.
// shortcut: replays every op when the camera moves; add checkpoints if masks reach several hundred strokes.
function maskLayer(w, h, at, m, extra) {
  // Exports share one canvas between masks, because each full-size one takes up to 260 MB.
  const name = w * h > 12e6 ? 'mask' : `mask${doc.masks.indexOf(m)}`;
  let c = cached(name, w, h, [photo, at.s, at.x, at.y, ...m.ops.flatMap(identity)], a => {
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
  return edged(c, m, unitAt(at));
}
function edged(source, m, unit, deep = '') {
  const grow = (m.grow ?? 0) * unit, soften = (m.soften ?? 0) * unit;
  if (!grow && !soften) return source;
  const b = layer(`edge${deep}`, source.width, source.height);
  b.filter = `${grow ? `blur(${Math.abs(grow)}px) url(#${grow > 0 ? 'grow' : 'shrink'})` : ''} ${soften ? `blur(${soften}px)` : ''}`;
  b.drawImage(source, 0, 0);
  return b.canvas;
}

function drawPhoto(c, at) {
  c.setTransform(at.s, 0, 0, at.s, at.x, at.y);
  c.imageSmoothingQuality = 'high';
  c.imageSmoothingEnabled = at.s < 4;
  c.drawImage(at.s * photo.w <= photo.proxy.width ? photo.proxy : photo.img, 0, 0, photo.w, photo.h);
  if (!comparing) for (const p of doc.heals) c.drawImage(p.image, p.x, p.y, p.w, p.h);
  c.setTransform(1, 0, 0, 1, 0, 0);
}

// Worked out from the original photo once, so haze looks the same at every zoom and in the exported file.
const hazes = new WeakMap();
function hazeOfPhoto() {
  if (!hazes.has(photo.img)) { const x = scaled(photo.small?.canvas ?? photo.img, 512), { width: w, height: h } = x.canvas; hazes.set(photo.img, hazeOf(x.getImageData(0, 0, w, h).data, w, h)); }
  return hazes.get(photo.img);
}
// The photo with the light, colour and pictures of every mask, in order.
function graded(w, h, at, extra) {
  const key = [photo, at.s, at.x, at.y, comparing, ...doc.masks.flatMap(m => [m, ...m.ops.flatMap(identity)]), ...doc.heals];
  if (extra) key.push({}); // a new object never matches, so a moving stroke always repaints
  return cached(comparing ? 'original' : 'graded', w, h, key, c => {
    drawPhoto(c, at);
    if (comparing) return;
    doc.masks.forEach((m, i) => {
      const mine = extra && i === target() ? extra : null;
      if (!hasLook(m) || (i && !m.ops.length && !mine)) return;
      const mask = i ? maskLayer(w, h, at, m, mine) : null;
      if (changesColour(m) || changesDetail(m)) {
        const from = layer('from', w, h);
        from.drawImage(c.canvas, 0, 0);
        grade(c, from.canvas, mask, m, unitAt(at), { x: at.x, y: at.y, s: at.s, w: photo.w, h: photo.h, haze: m.dehaze ? hazeOfPhoto() : null });
      }
      const lay = from => { if (mask) { from.globalCompositeOperation = 'destination-in'; from.drawImage(mask, 0, 0); } c.drawImage(from.canvas, 0, 0); c.globalAlpha = 1; };
      if (m.blur) {
        const b = layer('from', w, h);
        b.drawImage(c.canvas, 0, 0); // underneath, because blurring fades out towards the borders
        b.filter = `blur(${m.blur * unitAt(at)}px)`;
        b.drawImage(c.canvas, 0, 0);
        b.filter = 'none';
        lay(b);
      }
      if (m.bokeh) lensBlur(c, c.canvas, mask, m.bokeh * 1.3 * unitAt(at));
      if (m.solid) {
        const b = layer('from', w, h);
        b.fillStyle = m.solidColour;
        b.fillRect(0, 0, w, h);
        c.globalAlpha = m.solid / 100;
        lay(b);
      }
      if (!m.picture) return;
      // A sticker keeps its shape inside the box it was placed in. Any other picture covers the photo.
      const home = m.place === 'box' && m.ops.find(o => o.kind === 'shape'), b = home ? box(home.a, home.b) : { x: 0, y: 0, w: photo.w, h: photo.h };
      const k = Math[home ? 'min' : 'max'](b.w / m.picture.width, b.h / m.picture.height), pw = m.picture.width * k, ph = m.picture.height * k, p = layer('from', w, h);
      p.setTransform(at.s, 0, 0, at.s, at.x, at.y);
      p.imageSmoothingQuality = 'high';
      p.drawImage(m.picture, b.x + (b.w - pw) / 2, b.y + (b.h - ph) / 2, pw, ph);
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

// Paints one kind of result, in photo pixels. `backdrop` has already drawn what lies behind a cutout.
function paint(c, w, h, at, result, extra) {
  const base = result === 'mask' ? null : graded(w, h, at, extra);
  if (result === 'photo') return c.drawImage(base, 0, 0);
  const m = subject(), mask = maskLayer(w, h, at, result === 'mask' ? m : withFront(m), m === targetMask() ? extra : null);
  if (result === 'mask') return c.drawImage(mask, 0, 0);
  if (result === 'blur') {
    c.drawImage(base, 0, 0); // underneath, because blurring fades out towards the photo's borders
    c.filter = `blur(${doc.back.amount * unitAt(at)}px)`;
    c.drawImage(base, 0, 0);
    c.filter = 'none';
  } else if (doc.back.shadow) shade(c, w, h, at, m, mask);
  const cut = layer('cut', w, h);
  cut.drawImage(base, 0, 0);
  if (doc.back.clean && m.ops.some(op => op.image || op.kind === 'group' || op.kind === 'stroke')) cleanEdges(cut, w, h, mask, base, unitAt(at));
  cut.globalCompositeOperation = 'destination-in';
  cut.drawImage(mask, 0, 0);
  c.drawImage(cut.canvas, 0, 0);
}
// Half-clear edges and hairs still hold the old background's colour. This spreads the subject's own colour over them.
function cleanEdges(cut, w, h, mask, base, unit) {
  const core = layer('core', w, h);
  core.filter = `blur(${Math.max(0.6, unit * 2)}px) url(#shrink)`;
  core.drawImage(mask, 0, 0);
  core.filter = 'none';
  core.globalCompositeOperation = 'source-in';
  core.drawImage(base, 0, 0);
  const spread = layer('spread', w, h);
  for (const r of [24, 8]) {
    spread.filter = `blur(${Math.max(1, unit * r)}px)`;
    spread.drawImage(core.canvas, 0, 0);
    spread.filter = 'none';
    for (let i = 0; i < 3; i++) spread.drawImage(spread.canvas, 0, 0); // stacking makes the faint outer part solid
  }
  cut.drawImage(spread.canvas, 0, 0);
  cut.drawImage(core.canvas, 0, 0);
}
// A soft copy of the subject behind it, and a pool of shade where it meets the ground.
const extents = new WeakMap();
function extent(m, mask, at) {
  if (!extents.has(m.ops)) {
    const n = 128, x = layer('extent', n, n, { willReadFrequently: true });
    x.setTransform(n / photo.w, 0, 0, n / photo.h, 0, 0);
    for (const op of m.ops) drawOp(x, op, n / Math.max(photo.w, photo.h));
    const { data } = x.getImageData(0, 0, n, n);
    extents.set(m.ops, bounds(Float32Array.from({ length: n * n }, (_, i) => data[i * 4 + 3] - 127), n));
  }
  return extents.get(m.ops);
}
function shade(c, w, h, at, m, mask) {
  const unit = unitAt(at), dark = doc.back.shadow / 100, dim = layer('shade', w, h), turn = -(doc.level.angle + 90 * doc.level.turn) * Math.PI / 180;
  dim.drawImage(mask, 0, 0);
  dim.globalCompositeOperation = 'source-in';
  dim.fillRect(0, 0, w, h);
  c.globalAlpha = dark * 0.6;
  c.filter = `blur(${unit * 45}px)`;
  c.drawImage(dim.canvas, -Math.sin(turn) * unit * 40, Math.cos(turn) * unit * 40);
  const b = extent(m);
  if (b && b.y + b.h < 0.98 && !doc.level.turn) {
    c.globalAlpha = dark * 0.7;
    c.filter = `blur(${unit * 14}px)`;
    c.fillStyle = '#000';
    c.beginPath();
    c.ellipse(at.x + (b.x + b.w / 2) * photo.w * at.s, at.y + (b.y + b.h) * photo.h * at.s, b.w * photo.w * at.s * 0.46, Math.min(b.w * photo.w * 0.07, b.h * photo.h * 0.12) * at.s, 0, 0, 7);
    c.fill();
  }
  c.filter = 'none';
  c.globalAlpha = 1;
}
// What lies behind a cutout. Drawn upright, whatever the photo was turned to.
function backdrop(c, w, h, at, result) {
  const r = cropRect(), x = at.x + r.x * at.s, y = at.y + r.y * at.s, rw = r.w * at.s, rh = r.h * at.s;
  if (result === 'mask') { c.fillStyle = '#000'; c.fillRect(0, 0, w, h); }
  if (result === 'colour') { c.fillStyle = doc.back.colour; c.fillRect(0, 0, w, h); }
  if (result === 'gradient') {
    c.fillStyle = c.createLinearGradient(0, y, 0, y + rh);
    c.fillStyle.addColorStop(0, doc.back.colour);
    c.fillStyle.addColorStop(1, doc.back.colour2);
    c.fillRect(0, 0, w, h);
  }
  if (result === 'picture' && doc.back.picture) {
    const { picture: p } = doc.back, k = Math.max(rw / p.width, rh / p.height);
    c.imageSmoothingQuality = 'high';
    c.drawImage(p, x + (rw - p.width * k) / 2, y + (rh - p.height * k) / 2, p.width * k, p.height * k);
  }
}
// The screen and the exported file both come through here, so they match. `more` draws on top, in photo pixels.
// A canvas cannot draw perspective, so a straightened photo is painted flat first and then bent into its frame.
function compose(c, w, h, at, result, extra, more) {
  backdrop(c, w, h, at, result);
  if (isLevel(doc.level)) { paint(c, w, h, at, result, extra); return more?.(c, w, h, at); }
  const { m, back } = lens(), F = frame(), left = Math.max(0, -at.x / at.s), top = Math.max(0, -at.y / at.s), right = Math.min(F.w, (w - at.x) / at.s), bottom = Math.min(F.h, (h - at.y) / at.s);
  if (left >= right || top >= bottom) return;
  const seen = [[left, top], [right, top], [left, bottom], [right, bottom]].map(([x, y]) => apply(back, { x, y }));
  const x = Math.max(0, Math.floor(Math.min(...seen.map(p => p.x))) - 2), y = Math.max(0, Math.floor(Math.min(...seen.map(p => p.y))) - 2);
  const rw = Math.min(photo.w, Math.ceil(Math.max(...seen.map(p => p.x))) + 2) - x, rh = Math.min(photo.h, Math.ceil(Math.max(...seen.map(p => p.y))) + 2) - y;
  // Paint at the size of the part that the tilt enlarges the most, so nothing turns soft.
  const near = seen.map(p => { const q = apply(m, p); return Math.max(...[[1, 0], [0, 1]].map(([dx, dy]) => { const o = apply(m, { x: p.x + dx, y: p.y + dy }); return Math.hypot(o.x - q.x, o.y - q.y); })); });
  const k = Math.min(at.s * Math.max(...near), MAX / Math.max(rw, rh)), fw = Math.max(1, Math.ceil(rw * k)), fh = Math.max(1, Math.ceil(rh * k)), flat = { s: k, x: -Math.round(x * k), y: -Math.round(y * k) };
  const inner = layer('flat', fw, fh);
  paint(inner, fw, fh, flat, result, extra);
  more?.(inner, fw, fh, flat);
  warp(c, w, h, inner.canvas, times([k, 0, flat.x, 0, k, flat.y, 0, 0, 1], times(back, [1 / at.s, 0, -at.x / at.s, 0, 1 / at.s, -at.y / at.s, 0, 0, 1])));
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
  $('#zoom').textContent = `${cam.s < 0.0995 ? (cam.s * 100).toFixed(1) : Math.round(cam.s * 100)}%`;
  const r = cropping ? { x: 0, y: 0, ...frame() } : cropRect();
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
  else compose(ctx, w, h, cam, result, live, (c, w, h, at) => {
    // Film shows where a mask is, until its own colours do.
    const m = targetMask();
    if (masking && !comparing && wipe === null && !before && (m.ops.length || live) && (opt.result === 'overlay' || (result === 'photo' && !hasLook(m)))) {
      const film = layer('film', w, h);
      film.drawImage(maskLayer(w, h, at, m, live), 0, 0);
      tint(c, film.canvas, 0.55);
    }
    const shown = drag?.trail ? { ...drag.op, mode: 'add' } : hover && !drag ? { ...hover.op, mode: 'add' } : null;
    if (masking && shown) {
      const t = layer('hover', w, h);
      t.setTransform(at.s, 0, 0, at.s, at.x, at.y);
      drawOp(t, shown, at.s);
      tint(c, t.canvas, 0.45);
    }
  });
  if (wipe !== null && !cropping) {
    const x = box[0] + box[2] * wipe, d = devicePixelRatio;
    ctx.beginPath();
    ctx.rect(box[0], box[1], x - box[0], box[3]);
    ctx.clip();
    comparing = true;
    try { compose(ctx, w, h, cam, 'photo'); } finally { comparing = false; }
    ctx.restore();
    ctx.beginPath(); ctx.moveTo(x, box[1]); ctx.lineTo(x, box[1] + box[3]);
    ctx.lineWidth = 4 * d; ctx.strokeStyle = '#0006'; ctx.stroke();
    ctx.lineWidth = 2 * d; ctx.strokeStyle = '#fff'; ctx.stroke();
    const y = h / 2;
    ctx.beginPath(); ctx.arc(x, y, 15 * d, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = d; ctx.strokeStyle = '#0006'; ctx.stroke();
    ctx.beginPath(); for (const k of [-1, 1]) { ctx.moveTo(x + k * 4 * d, y - 5 * d); ctx.lineTo(x + k * 9 * d, y); ctx.lineTo(x + k * 4 * d, y + 5 * d); } ctx.lineWidth = 2 * d; ctx.strokeStyle = '#222'; ctx.stroke();
    ctx.font = `600 ${12 * d}px Archivo`; ctx.textBaseline = 'middle';
    for (const [text, k] of [['Before', -1], ['After', 1]]) {
      const tw = ctx.measureText(text).width + 14 * d, tx = k < 0 ? x - tw - 10 * d : x + 10 * d, ty = Math.max(0, box[1]) + 10 * d;
      ctx.fillStyle = '#111c'; ctx.fillRect(tx, ty, tw, 22 * d); ctx.fillStyle = '#fff'; ctx.fillText(text, tx + 7 * d, ty + 11.5 * d);
    }
  } else ctx.restore();
  if (cropping) drawCropFrame(cropDraft ?? cropRect());
  if (masking && !comparing) drawGuides();
  if (masking && drag?.box) {
    const { x, y, w: bw, h: bh } = drag.box;
    ctx.setLineDash([8, 6]);
    trace([{ x, y }, { x: x + bw, y }, { x: x + bw, y: y + bh }, { x, y: y + bh }], true);
    ctx.setLineDash([]);
  }
  if (masking && BRUSHES.includes(opt.tool) && pointer) trace(ring(pointer, brushRadius(), brushRadius()), true);
}
const ring = (p, rx, ry) => Array.from({ length: 48 }, (_, i) => ({ x: p.x + rx * Math.cos(i * Math.PI / 24), y: p.y + ry * Math.sin(i * Math.PI / 24) }));
// A light line with a dark rim through points given in photo pixels.
function trace(points, closed) {
  const d = devicePixelRatio;
  ctx.beginPath();
  for (const p of points) ctx.lineTo(...toScreen(p));
  if (closed) ctx.closePath();
  ctx.lineWidth = 3 * d; ctx.strokeStyle = '#0006'; ctx.stroke();
  ctx.lineWidth = 1.25 * d; ctx.strokeStyle = '#fff'; ctx.stroke();
}
// The line through `p` along `d`, from one border of the photo to the other.
function across(p, d) {
  let low = -Infinity, high = Infinity;
  for (const [at, step, end] of [[p.x, d.x, photo.w], [p.y, d.y, photo.h]]) if (Math.abs(step) > 1e-9) { const a = -at / step, b = (end - at) / step; low = Math.max(low, Math.min(a, b)); high = Math.min(high, Math.max(a, b)); }
  return low < high && Number.isFinite(high - low) ? [low, high].map(t => ({ x: p.x + d.x * t, y: p.y + d.y * t })) : [];
}
// Lines and handles of the gradients, rays, shapes and text that the current tool can move.
function drawGuides() {
  const d = devicePixelRatio;
  const outline = ({ kind, a, b }) => {
    if (kind === 'linear') for (const p of [a, b]) trace(across(p, { x: a.y - b.y, y: b.x - a.x }));
    else if (kind === 'radial') trace(ring(a, Math.abs(b.x - a.x), Math.abs(b.y - a.y)), true);
    else if (kind === 'lamp') trace(ring(a, Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(b.x - a.x, b.y - a.y)), true);
    else if (kind === 'ray') trace([a, b]);
    else trace([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }], true);
  };
  if (live?.a) outline(live);
  if (drag && !drag.grab) return;
  for (const { op, p, part } of handles()) {
    if (part === 'move') outline(op);
    const [x, y] = toScreen(p), size = (part === 'move' ? 6 : 5) * d;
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
  const F = frame();
  ctx.rect(cam.x, cam.y, F.w * cam.s, F.h * cam.s);
  ctx.rect(x, y, w, h);
  ctx.fill('evenodd');
  ctx.strokeStyle = '#fff'; ctx.lineWidth = d;
  ctx.strokeRect(x, y, w, h);
  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  for (const t of [1 / 3, 2 / 3]) { ctx.moveTo(x + w * t, y); ctx.lineTo(x + w * t, y + h); ctx.moveTo(x, y + h * t); ctx.lineTo(x + w, y + h * t); }
  ctx.stroke();
  ctx.globalAlpha = 1;
  const { head } = sizeById(doc.size?.id) ?? {};
  if (head) {
    // Where the rules want the head, from the top of the hair to the chin.
    const tall = h * head, first = y + (h - tall) * 0.42;
    ctx.beginPath();
    ctx.ellipse(x + w / 2, first + tall / 2, tall * 0.37, tall / 2, 0, 0, 7);
    ctx.lineWidth = 3 * d; ctx.strokeStyle = '#0008'; ctx.stroke();
    ctx.lineWidth = 1.5 * d; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
  ctx.fillStyle = '#fff';
  for (const tx of [0, 0.5, 1]) for (const ty of [0, 0.5, 1]) if (tx !== 0.5 || ty !== 0.5) ctx.fillRect(x + w * tx - 5 * d, y + h * ty - 5 * d, 10 * d, 10 * d);
}
function fit() {
  if (!photo) return;
  const r = opt.mode === 'crop' ? { x: 0, y: 0, ...frame() } : cropRect(), pad = opt.mode === 'crop' ? 16 * devicePixelRatio : 0;
  const s = Math.min((view.width - pad) / r.w, (view.height - pad) / r.h, 8 * devicePixelRatio);
  cam = { s, x: (view.width - r.w * s) / 2 - r.x * s, y: (view.height - r.h * s) / 2 - r.y * s, fitted: true };
  draw();
}
function zoom(factor, at) {
  const s = Math.min(40, Math.max(0.01, cam.s * factor)), k = s / cam.s;
  cam = { s, x: at.x - (at.x - cam.x) * k, y: at.y - (at.y - cam.y) * k, fitted: false };
  draw();
}
const zoomBy = factor => { if (photo) zoom(factor, { x: view.width / 2, y: view.height / 2 }); };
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
const whole = (image, p = photo) => ({ kind: 'bitmap', image, x: 0, y: 0, w: p.w, h: p.h });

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
  if (!FINDS.includes(opt.tool) || aiState !== 'ready') return;
  if (looking) { next = p; return; }
  looking = true;
  const ticket = reading, tool = opt.tool, reach = opt.reach, prompt = { points: [{ x: p.x / photo.w, y: p.y / photo.h }] };
  try {
    const m = tool === 'erase' ? await findAt(prompt.points[0], true) : reach === 'named' ? await namedAt(prompt.points[0]) : await findAt(prompt.points[0]);
    if (ticket === reading && reach === opt.reach && pointer && opt.tool === tool && !drag) {
      hover = tool === 'erase' ? m && { ...m, prompt, op: { ...quickOp(m), outside: false } } : m && (m.named ? { ...m, prompt } : { ...m, prompt, op: quickOp(m), removing: covered(m.logits) > 0.6 });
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
async function lookAtColour(p) {
  if (opt.range === 'depth' && !photo.depthNow) { await busy('Measuring distance…', depthOf()).catch(e => toast(e.message)); if (!pointer || !photo.depthNow || opt.tool !== 'colour') return; }
  hover = { op: opt.range === 'colour' ? colourOp(p, photo.small) : rangeAt(p, true), removing: false };
  showChip();
  draw();
}

// ---------- Light, distance and named parts ----------
// Shows what is going on in the footer while something slower than a click runs.
let doing = '';
async function busy(text, work) { doing = text; showHint(); try { return await work; } finally { doing = ''; showHint(); } }
// Keeps one answer for each photo. A failure is forgotten, so the next try starts again.
const once = (p, key, make) => (p[key] ??= make().catch(e => { p[key] = null; throw e; }));
const seenBy = async (type, p) => { const bitmap = await createImageBitmap(p.proxy); return ask(type, { bitmap }, [bitmap]); };
const partsOf = (p = photo) => once(p, 'parts', async () => (p.partsNow = await seenBy('parts', p)));
const depthOf = (p = photo) => once(p, 'depth', async () => {
  const { map, size } = await seenBy('depth', p), bitmap = await createImageBitmap(p.proxy);
  const image = await inHelper('pixel-worker.js', { job: 'snap', photo: bitmap, map, size }, [bitmap]);
  const x = canvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
  x.drawImage(image, 0, 0);
  const { data } = x.getImageData(0, 0, image.width, image.height);
  return (p.depthNow = { map, size, w: image.width, h: image.height, values: Uint8Array.from({ length: data.length / 4 }, (_, i) => data[i * 4 + 3]) });
});
function lightOf(p) {
  if (p.light) return p.light;
  const { width: w, height: h } = p.proxy, { data } = p.proxyContext.getImageData(0, 0, w, h);
  return (p.light = { w, h, values: Uint8Array.from({ length: w * h }, (_, i) => data[i * 4] * 0.2126 + data[i * 4 + 1] * 0.7152 + data[i * 4 + 2] * 0.0722) });
}
const levels = (of, p = photo) => (of === 'depth' ? p.depthNow : lightOf(p));
// Everything between two brightnesses, or two distances where 0 is the farthest point.
function rangeOp(of, from, to, soft = 0.07, p = photo, coarse = false) {
  const { values, w, h } = levels(of, p), step = coarse ? Math.max(1, Math.ceil(Math.max(w, h) / 512)) : 1, cw = Math.ceil(w / step), ch = Math.ceil(h / step);
  const ease = t => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const table = Float32Array.from({ length: 256 }, (_, i) => (from <= 0 ? 1 : ease((i / 255 - from + soft) / (2 * soft))) * (to >= 1 ? 1 : ease((to + soft - i / 255) / (2 * soft))));
  return { ...whole(bitmapOf(Float32Array.from({ length: cw * ch }, (_, i) => table[values[Math.min(h - 1, ((i / cw) | 0) * step) * w + Math.min(w - 1, i % cw * step)]]), cw, ch), p), mode: 'add', range: { of, from, to, soft } };
}
function rangeAt(p, coarse) {
  const { values, w, h } = levels(opt.range), v = values[Math.min(h - 1, Math.max(0, Math.floor(p.y / photo.h * h))) * w + Math.min(w - 1, Math.max(0, Math.floor(p.x / photo.w * w)))] / 255, half = $('#tolerance').value / 240;
  return rangeOp(opt.range, Math.max(0, v - half), Math.min(1, v + half), 0.07, photo, coarse);
}
// The distance that best splits near things from far ones.
function split({ values }) {
  const count = new Float64Array(256);
  for (const v of values) count[v]++;
  let total = 0, best = 0, at = 90, low = 0, sum = 0;
  count.forEach((n, i) => { total += n * i; });
  for (let i = 0; i < 255; i++) {
    low += count[i]; sum += count[i] * i;
    const high = values.length - low, gap = low && high ? sum / low - (total - sum) / high : 0, score = low * high * gap * gap;
    if (score > best) { best = score; at = i; }
  }
  return at / 255;
}

// Everything farther than this is out of focus: just behind the person, or where the scene divides.
async function focus() {
  const p = photo, near = await depthOf(p), { maps, size, region, found } = await partsOf(p), far = [];
  if (found) maps[0].forEach((v, i) => {
    if (v > 0.2) return;
    const x = region.x + (i % size + 0.5) / size * region.w, y = region.y + (((i / size) | 0) + 0.5) / size * region.h;
    far.push(near.values[Math.floor(y * near.h) * near.w + Math.floor(x * near.w)] / 255);
  });
  return far.length ? Math.max(0.03, far.sort((a, b) => a - b)[Math.floor(far.length * 0.06)] - 0.06) : split(near);
}

const PARTS = { hair: [1], skin: [2, 3], face: [3], clothes: [4, 5], person: [1, 2, 3, 4, 5] };
// Sky is the farthest area that reaches the top of the photo.
// shortcut: an indoor wall far behind the subject counts too; needs a sky model to tell them apart.
const skyOf = (p = photo) => once(p, 'sky', async () => {
  const { map, size: n } = await depthOf(p), sky = new Float32Array(n * n), todo = [];
  for (let x = 0; x < n; x++) if (map[x] < 0.06) { sky[x] = 1; todo.push(x); }
  while (todo.length) {
    const i = todo.pop(), x = i % n;
    for (const j of [i - n, i + n, x ? i - 1 : -1, x < n - 1 ? i + 1 : -1]) if (j >= 0 && j < n * n && !sky[j] && map[j] < 0.06) { sky[j] = 1; todo.push(j); }
  }
  return (p.skyNow = { map: sky, size: n, share: sky.reduce((a, v) => a + v, 0) / (n * n) });
});
const mean = map => map.reduce((a, v) => a + (v > 0.5), 0) / map.length;
// Finds a part by name and returns it as a mask, or null when the photo has none.
async function findNamed(name, p = photo) {
  if (name === 'background') { const s = await findNamed('subject', p); return s && { ...s, outside: true }; }
  p.found ??= {};
  return once(p.found, name, async () => {
    if (name === 'subject') return findSubject(p);
    if (name === 'subjects') return findSubjects(p);
    const { map, size, region } = name === 'sky' ? { ...await skyOf(p), region: { x: 0, y: 0, w: 1, h: 1 } } : await (async () => {
      const { maps, ...rest } = await partsOf(p);
      return { ...rest, map: maps[0].map((_, i) => PARTS[name].reduce((a, k) => a + maps[k][i], 0)) };
    })();
    if (mean(map) * region.w * region.h < (name === 'sky' ? 0.015 : 0.0004)) return null;
    const x = Math.round(region.x * p.w), y = Math.round(region.y * p.h), w = Math.max(1, Math.round(region.w * p.w)), h = Math.max(1, Math.round(region.h * p.h)), k = Math.min(1, PROXY / Math.max(w, h));
    const bitmap = await createImageBitmap(p.img, x, y, w, h, { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'medium' });
    return { kind: 'bitmap', named: name, image: await inHelper('pixel-worker.js', { job: 'snap', photo: bitmap, map, size, firm: true }, [bitmap]), x, y, w, h };
  });
}
async function namedAt(q) {
  const mine = photo, { maps, size, region, found } = await busy('Looking for people, sky and clothes…', partsOf());
  const x = (q.x - region.x) / region.w, y = (q.y - region.y) / region.h;
  let name = null;
  if (found && x >= 0 && y >= 0 && x < 1 && y < 1) {
    const i = Math.floor(y * size) * size + Math.floor(x * size), k = maps.reduce((best, m, j) => (m[i] > maps[best][i] ? j : best), 0);
    name = [null, 'hair', 'skin', 'face', 'clothes', 'clothes'][k];
  }
  if (!name) { const sky = await busy('Looking for people, sky and clothes…', skyOf(mine)); if (sky.share > 0.015 && sky.map[Math.floor(q.y * sky.size) * sky.size + Math.floor(q.x * sky.size)]) name = 'sky'; }
  const op = name && await findNamed(name, mine);
  return op && { named: name, op, removing: coverage[(Math.floor(q.y * LOGITS) * LOGITS + Math.floor(q.x * LOGITS)) * 4 + 3] > 127 };
}
async function addFound(name, mode = 'add') {
  const mine = photo;
  try {
    const op = await busy(`Looking for ${{ subject: 'the main subject', subjects: 'every subject' }[name] ?? name}…`, findNamed(name));
    if (photo !== mine) return;
    if (!op) return toast(`No ${name} found in this photo.`);
    addOps({ ...op, mode });
    return true;
  } catch (e) { toast(e.message); }
}

let closeUps = Promise.resolve();
export const settled = async () => { await settle(); await closeUps; };
const quickOp = m => ({ ...whole(bitmapOf(toAlpha(resample(m.logits, LOGITS, 512, 512), 0.8), 512, 512)), outside: opt.reach === 'background' });
function takeSmart(found, mode) {
  const op = { ...found.op, mode };
  hover = null;
  addOps(op);
  if (pointer) lookAt(pointer);
  if (!found.named) closeUps = sharpen(op, found);
}
async function sharpen(op, found, mine = photo) {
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

// ---------- Hair and healing ----------
// The part of the photo around a stroke, small enough to work on quickly.
function around({ pts }, pad, most) {
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const x = Math.max(0, Math.floor(Math.min(...xs) - pad)), y = Math.max(0, Math.floor(Math.min(...ys) - pad)), w = Math.min(photo.w, Math.ceil(Math.max(...xs) + pad)) - x, h = Math.min(photo.h, Math.ceil(Math.max(...ys) + pad)) - y;
  const k = Math.min(1, most / Math.max(w, h));
  return w > 1 && h > 1 ? { x, y, w, h, k, at: { s: k, x: -x * k, y: -y * k }, make: () => canvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))).getContext('2d') } : null;
}
async function refineEdges(stroke) {
  const mine = photo, i = target();
  if (!targetMask().ops.length) return toast('Mask the subject first, then brush over its hair or soft edge.');
  await closeUps;
  const m = doc.masks[i], a = around(stroke, stroke.r * 2.5 + 24, PROXY);
  if (!m || !a) return;
  const [brushed, mask, picture] = [a.make(), a.make(), a.make()];
  for (const c of [brushed, mask]) c.setTransform(a.at.s, 0, 0, a.at.s, a.at.x, a.at.y);
  drawOp(brushed, { ...stroke, mode: 'add' }, a.k);
  for (const op of m.ops) drawOp(mask, op, a.k);
  drawPhoto(picture, a.at);
  try {
    const bitmaps = await Promise.all([picture, mask, brushed].map(c => createImageBitmap(c.canvas)));
    const found = await busy('Refining the edge…', inHelper('pixel-worker.js', { job: 'refine', photo: bitmaps[0], mask: bitmaps[1], brushed: bitmaps[2] }, bitmaps));
    if (photo !== mine || doc.masks[i]?.ops !== m.ops) return;
    commit({ ...edit({ ops: [...m.ops, { kind: 'patch', ...found, x: a.x, y: a.y, w: a.w, h: a.h }] }, i), active: i });
  } catch (e) { toast(`Could not refine this edge: ${e.message}`); }
}
async function healSpot(stroke) {
  const mine = photo, a = around(stroke, stroke.r * 9, PROXY);
  if (!a) return;
  const c = a.make();
  drawPhoto(c, a.at);
  try {
    const bitmap = await createImageBitmap(c.canvas), pts = stroke.pts.map(p => ({ x: (p.x - a.x) * a.k, y: (p.y - a.y) * a.k }));
    const image = await busy('Healing…', inHelper('pixel-worker.js', { job: 'heal', photo: bitmap, pts, r: Math.max(1, stroke.r * a.k) }, [bitmap]));
    if (photo !== mine) return;
    if (image) commit({ heals: [...doc.heals, { image, x: a.x, y: a.y, w: a.w, h: a.h }] }); else toast('There is not enough clean photo around this spot. Use a smaller brush.');
  } catch (e) { toast(`Could not heal this spot: ${e.message}`); }
}

// Takes away whatever `ops` cover and fills the place with what is around it.
async function erase(ops) {
  const mine = photo, n = 256, seen = canvas(n, n).getContext('2d', { willReadFrequently: true });
  seen.setTransform(n / photo.w, 0, 0, n / photo.h, 0, 0);
  for (const op of ops) drawOp(seen, op, n / Math.max(photo.w, photo.h));
  const { data } = seen.getImageData(0, 0, n, n), b = bounds(Float32Array.from({ length: n * n }, (_, i) => data[i * 4 + 3] - 20), n);
  if (!b) return toast('There is nothing marked to erase.');
  const long = Math.max(b.w * photo.w, b.h * photo.h), a = around({ pts: [{ x: b.x * photo.w, y: b.y * photo.h }, { x: (b.x + b.w) * photo.w, y: (b.y + b.h) * photo.h }] }, long * 0.9 + 40, PROXY);
  if (!a) return;
  const [picture, mask] = [a.make(), a.make()];
  drawPhoto(picture, a.at);
  mask.setTransform(a.at.s, 0, 0, a.at.s, a.at.x, a.at.y);
  for (const op of ops) drawOp(mask, op, a.k);
  try {
    const bitmaps = await Promise.all([picture, mask].map(c => createImageBitmap(c.canvas)));
    const image = await busy('Erasing…', inHelper('pixel-worker.js', { job: 'fill', photo: bitmaps[0], mask: bitmaps[1], spread: Math.round(Math.min(14, 2 + long * a.k * 0.015)) }, bitmaps));
    if (photo !== mine) return;
    if (!image) return toast('This fills too much of the photo, so there is nothing left to cover it with.');
    if (opt.result === 'mask') opt.result = 'photo';
    commit({ heals: [...doc.heals, { image, x: a.x, y: a.y, w: a.w, h: a.h, object: true }] });
  } catch (e) { toast(`Could not erase this: ${e.message}`); }
}
async function eraseFound(found) {
  const op = { ...found.op, mode: 'add' }, mine = photo;
  hover = null;
  draw();
  await busy('Erasing…', sharpen(op, found));
  if (photo === mine) await erase([op]);
}

// ---------- Movable light ----------
// The light floats just in front of whatever it is over, so near things catch more of it than far ones.
function lampOp(a, b, longest = 420, p = photo) {
  const near = p.depthNow, k = longest / Math.max(p.w, p.h), w = Math.max(1, Math.round(p.w * k)), h = Math.max(1, Math.round(p.h * k));
  const at = (v, size) => Math.min(near.size - 1, Math.max(0, Math.floor(v / size * near.size))), z = near.map[at(a.y, p.h) * near.size + at(a.x, p.w)];
  const light = lampLight(near, near, { x: a.x / p.w, y: a.y / p.h, z, r: Math.hypot(b.x - a.x, b.y - a.y) / Math.max(p.w, p.h) }, w, h);
  return { kind: 'lamp', mode: 'add', a, b, near: z, image: bitmapOf(light, w, h) };
}
const FINE = 1600;
function finishLamp() {
  const ops = active().ops, i = ops.findIndex(o => o.kind === 'lamp');
  if (i >= 0) commit(edit({ ops: ops.with(i, lampOp(ops[i].a, ops[i].b, FINE)) }));
}
async function placeLamp(p, held) {
  const mine = photo;
  try { if (!photo.depthNow) await busy('Measuring distance…', depthOf()); } catch (e) { return toast(e.message); }
  if (photo !== mine || opt.tool !== 'lamp') return;
  const i = active().ops.findIndex(o => o.kind === 'lamp'), long = Math.max(photo.w, photo.h);
  if (opt.result === 'overlay') { opt.result = 'photo'; press(); }
  if (i >= 0) { const { a, b } = active().ops[i]; preview(edit({ ops: active().ops.with(i, lampOp(p, { x: p.x + b.x - a.x, y: p.y + b.y - a.y })) })); }
  else {
    const m = { ...EMPTY, brightness: 65, warmth: 18, ops: [lampOp(p, { x: p.x + long * 0.22, y: p.y })] }, k = target();
    preview({ masks: k === doc.masks.length ? [...doc.masks, m] : doc.masks[k].ops.length ? [...doc.masks, m] : doc.masks.with(k, m), active: k === doc.masks.length || doc.masks[k].ops.length ? doc.masks.length : k });
  }
  if (held()) drag = { grab: handles().find(h => h.part === 'move' && h.op.kind === 'lamp'), from: p }; else finishLamp();
}

// ---------- Pointer ----------
const screenPoint = e => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) * devicePixelRatio, y: (e.clientY - r.top) * devicePixelRatio }; };
const framePoint = e => { const p = screenPoint(e); return { x: (p.x - cam.x) / cam.s, y: (p.y - cam.y) / cam.s }; };
const photoPoint = e => toPhoto(framePoint(e));
const evenly = (a, b) => { const m = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)); return { x: a.x + m * Math.sign(b.x - a.x), y: a.y + m * Math.sign(b.y - a.y) }; };
const inside = (p, r = cropRect()) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h;
const brushRadius = () => ($('#size').value / 100) ** 2 * Math.max(photo.w, photo.h) * 0.25 + 1;
const BRUSHES = ['brush', 'edges', 'heal'];
const FINDS = ['smart', 'erase']; // tools that show what is under the pointer
const SHAPED = ['shape', 'text', 'linear', 'radial', 'ray', 'lamp']; // drawn from point a to point b, and movable afterwards
const ROUND = ['radial', 'lamp']; // point a is the centre
const styleOf = kind => ({ kind, shape: opt.shape, soft: $('#feather').value / 100, text: $('#text').value || 'TEXT', stacked: $('#stacked').checked });
function handles() {
  if (opt.mode !== 'mask' || !SHAPED.includes(opt.tool)) return [];
  return active().ops.flatMap((op, i) => (op.kind !== opt.tool ? [] : [
    { op, i, part: 'move', p: ROUND.includes(op.kind) ? op.a : { x: (op.a.x + op.b.x) / 2, y: (op.a.y + op.b.y) / 2 } },
    ...(ROUND.includes(op.kind) ? [] : [{ op, i, part: 'a', p: op.a }]),
    { op, i, part: 'b', p: op.b },
  ]));
}
const handleAt = p => handles().map(h => { const [a, b] = [toScreen(h.p), toScreen(p)]; return { ...h, far: Math.hypot(a[0] - b[0], a[1] - b[1]) }; }).filter(h => h.far < 14 * devicePixelRatio).sort((a, b) => a.far - b.far)[0];
function moveHandle({ op, i, part }, dx, dy) {
  const shift = q => ({ x: q.x + dx, y: q.y + dy }), moved = { ...op };
  if (part !== 'b') moved.a = shift(op.a);
  if (part !== 'a') moved.b = shift(op.b);
  preview(edit({ ops: active().ops.with(i, op.kind === 'lamp' ? lampOp(moved.a, moved.b) : moved) }));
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
const shapeOf = ratio => (ratio === 'free' ? null : ratio === 'original' ? frame().w / frame().h : ratio.split(':').reduce((a, b) => a / b));
const ratioValue = () => (doc.size ? doc.size.w / doc.size.h : shapeOf(opt.ratio));
const removing = e => e.altKey || (opt.action === 'sub' && opt.tool !== 'smart');
let spaceDown = false;
// Dragging moves the photo with the Move tool, and wherever there is nothing else to drag.
const pans = () => spaceDown || !picking && (opt.mode === 'mask' ? opt.tool === 'move' : opt.mode !== 'crop');
const cursor = () => { view.style.cursor = drag?.pan ? 'grabbing' : pans() ? 'grab' : opt.mode === 'mask' ? 'crosshair' : 'default'; };
const wipeAt = () => { const r = cropRect(); return cam.x + (r.x + r.w * wipe) * cam.s; };
const onWipe = s => wipe !== null && opt.mode !== 'crop' && Math.abs(s.x - wipeAt()) < 16 * devicePixelRatio;

view.onpointerdown = e => {
  if (!photo || (e.button !== 0 && e.button !== 1)) return;
  view.setPointerCapture(e.pointerId);
  const p = opt.mode === 'crop' ? framePoint(e) : photoPoint(e), mode = removing(e) ? 'sub' : opt.action === 'and' && opt.tool !== 'smart' ? 'and' : 'add';
  if (e.button === 0 && !spaceDown && onWipe(screenPoint(e))) { drag = { wipe: true }; return; }
  if (e.button === 1 || pans()) { drag = { pan: screenPoint(e), cam }; return cursor(); }
  if (opt.mode === 'crop') { const grip = gripAt(p); if (grip) drag = { grip, from: p }; return; }
  if (opt.mode !== 'mask') return;
  if (picking) return takeWhite(p);
  const ops = {
    brush: { kind: 'stroke', pts: [p], r: brushRadius(), soft: $('#softness').value / 100, strength: $('#strength').value / 100, mode },
    edges: { kind: 'stroke', pts: [p], r: brushRadius(), soft: 0.4 },
    heal: { kind: 'stroke', pts: [p], r: brushRadius(), soft: 0 },
    lasso: { kind: 'path', pts: [p], mode },
    erase: { kind: 'path', pts: [p], mode: 'add' },
  };
  const grab = handleAt(p);
  if (grab) { drag = { grab, from: p }; return; }
  if (opt.tool === 'lamp') { let down = true; view.addEventListener('pointerup', () => { down = false; }, { once: true }); placeLamp(p, () => down); return; }
  drag = { from: p, at: screenPoint(e), mode };
  live = opt.tool === 'brush' ? ops.brush : null;
  drag.op = SHAPED.includes(opt.tool) ? { ...styleOf(opt.tool), a: p, b: p, mode } : ops[opt.tool];
  drag.trail = opt.tool === 'edges' || opt.tool === 'heal';
  if (BRUSHES.includes(opt.tool)) draw();
};
view.onpointermove = e => {
  if (!photo) return;
  const f = framePoint(e), p = opt.mode === 'crop' ? f : photoPoint(e), s = screenPoint(e);
  pointer = inside(f) ? p : null;
  if (drag?.wipe) { const r = cropRect(); wipe = Math.min(1, Math.max(0, (f.x - r.x) / r.w)); return draw(); }
  if (!drag && onWipe(s)) { hover = null; showChip(); view.style.cursor = 'ew-resize'; return draw(); }
  if (drag?.pan) { cam = { s: cam.s, x: drag.cam.x + s.x - drag.pan.x, y: drag.cam.y + s.y - drag.pan.y, fitted: false }; return draw(); }
  if (opt.mode === 'crop') {
    if (drag?.grip) { cropDraft = dragCrop(cropRect(), drag.grip, p.x - drag.from.x, p.y - drag.from.y, frame().w, frame().h, ratioValue()); showNumbers(); return draw(); }
    const g = gripAt(p);
    view.style.cursor = g ? (g === 'move' ? 'move' : `${g}-resize`) : 'default';
    return;
  }
  if (pans() || picking) return cursor();
  if (drag?.grab) return moveHandle(drag.grab, p.x - drag.from.x, p.y - drag.from.y);
  if (drag) {
    if (!drag.moved && Math.hypot(s.x - drag.at.x, s.y - drag.at.y) < 5 * devicePixelRatio && !BRUSHES.includes(opt.tool)) return;
    drag.moved = true;
    hover = null;
    const op = drag.op;
    if (opt.tool === 'smart') drag.box = box(drag.from, p);
    else if (drag.trail) for (const q of e.getCoalescedEvents?.() ?? [e]) op.pts.push(photoPoint(q));
    else if (['brush', 'lasso', 'erase'].includes(opt.tool)) { for (const q of e.getCoalescedEvents?.() ?? [e]) op.pts.push(photoPoint(q)); live = op; }
    else if (SHAPED.includes(opt.tool)) live = Object.assign(op, { b: e.shiftKey && ['shape', 'radial'].includes(opt.tool) ? evenly(drag.from, p) : p });
    showChip(e);
    return draw();
  }
  if (!pointer) hover = null;
  if (handleAt(p)) view.style.cursor = 'move'; else cursor();
  showChip(e);
  if (pointer) lookAt(p);
  if (!pointer || BRUSHES.includes(opt.tool)) draw();
};
view.onpointerup = async e => {
  const d = drag;
  drag = null;
  if (!d || d.wipe) return;
  if (d.pan) return cursor();
  if (d.grab) { if (before) { if (d.grab.op.kind === 'lamp') finishLamp(); else commit({}); } return; }
  if (d.grip) { const c = cropDraft; cropDraft = null; if (c) commit({ crop: c }); return; }
  live = null;
  if (FINDS.includes(opt.tool)) {
    if (opt.tool === 'erase' && d.moved) { draw(); closeUps = erase([d.op]); return; }
    if (d.moved && d.box) return takeBox(d);
    if (aiState !== 'ready') return showHint();
    const p = d.from;
    if (!inside(toFrame(p))) return;
    // A fast click can beat the hover preview, so ask again unless the preview is for this very spot.
    const h = hover?.prompt?.points[0];
    if (!h || Math.hypot(h.x * photo.w - p.x, h.y * photo.h - p.y) * cam.s > 6 * devicePixelRatio) { pointer = p; next = null; await settle(); await lookAt(p); }
    if (hover && opt.tool === 'erase') { closeUps = eraseFound(hover); return; }
    if (hover) takeSmart(hover, d.mode === 'sub' ? 'sub' : e.shiftKey ? 'add' : hover.removing ? 'sub' : 'add');
  } else if (opt.tool === 'colour') { if (inside(toFrame(d.from)) && (opt.range !== 'depth' || photo.depthNow)) addOps({ ...(opt.range === 'colour' ? colourOp(d.from, photo.proxyContext) : rangeAt(d.from)), mode: d.mode }); hover = null; }
  else if (d.trail) closeUps = (opt.tool === 'heal' ? healSpot : refineEdges)(d.op);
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
const cycleReach = () => { const all = ['auto', 'part', 'object', 'background', 'named']; choice('reach', all[(all.indexOf(opt.reach) + 1) % all.length]); };
$('#stage').addEventListener('wheel', e => {
  if (!photo) return;
  e.preventDefault();
  // Trackpads pan with two fingers and pinch to zoom; a mouse wheel zooms.
  if (e.ctrlKey || (e.deltaX === 0 && Math.abs(e.deltaY) >= 100)) zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.012 : 0.004)), screenPoint(e));
  else { cam = { s: cam.s, x: cam.x - e.deltaX * devicePixelRatio, y: cam.y - e.deltaY * devicePixelRatio, fitted: false }; draw(); }
}, { passive: false });

// ---------- Mask ideas ----------
// Every mask this photo offers, as small pictures. Pointing at one shows it on the photo, a click adds it.
const ideas = [...document.querySelectorAll('#find [data-find], #find [data-idea]')];
for (const b of ideas) {
  b.prepend(canvas(104, 70));
  b.onpointerenter = () => { if (b.op) { hover = { op: b.op }; draw(); } };
  b.onpointerleave = () => { hover = null; draw(); };
  b.onclick = async () => {
    $('#find').hidePopover();
    if (b.dataset.find) return addFound(b.dataset.find);
    const p = photo, op = await busy('Measuring distance…', ideaOf(b, p)).catch(e => { toast(e.message); });
    if (op && photo === p) addOps(op);
  };
}
async function ideaOf(b, p) {
  if (b.dataset.find) return findNamed(b.dataset.find, p);
  const [of, from, to] = b.dataset.idea.split(' ');
  if (of === 'depth') await depthOf(p);
  return rangeOp(of, +from, +to, 0.07, p);
}
async function showIdeas() {
  const p = photo, open = () => photo === p && $('#find').matches(':popover-open'), small = p.small.canvas, k = Math.max(104 / small.width, 70 / small.height);
  const base = x => x.setTransform(small.width * k / p.w, 0, 0, small.height * k / p.h, (104 - small.width * k) / 2, (70 - small.height * k) / 2);
  for (const b of ideas) { const x = b.firstChild.getContext('2d'); b.op = null; b.hidden = false; b.classList.add('wait'); x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, 104, 70); base(x); x.drawImage(small, 0, 0, p.w, p.h); }
  for (const b of ideas.toSorted((a, c) => Boolean(a.dataset.find) - Boolean(c.dataset.find))) {
    while (open() && b.dataset.find && ['loading', 'reading'].includes(aiState)) await new Promise(r => setTimeout(r, 150));
    if (!open()) return;
    const op = await ideaOf(b, p).catch(e => { console.warn(e); return null; });
    if (!open()) return;
    b.classList.remove('wait');
    b.hidden = !op;
    if (!op) continue;
    const m = canvas(104, 70).getContext('2d'), x = b.firstChild.getContext('2d');
    b.op = { ...op, mode: 'add' };
    base(m);
    drawOp(m, b.op, small.width * k / p.w);
    m.setTransform(1, 0, 0, 1, 0, 0);
    m.globalCompositeOperation = 'source-in';
    m.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--film');
    m.fillRect(0, 0, 104, 70);
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 0.7;
    x.drawImage(m.canvas, 0, 0);
    x.globalAlpha = 1;
  }
}

// ---------- Words on screen ----------
const HINTS = {
  move: 'Drag to move around. Scroll or pinch to zoom. Nothing gets masked.',
  smart: 'Hover to preview, click to mask, drag a box around tricky things. Right-click changes what gets picked.',
  brush: 'Paint to mask. Hold Alt to remove. [ and ] change the size.',
  lasso: 'Draw around an area to mask it. Hold Alt to remove.',
  shape: 'Drag a shape, then move its handles. Shift keeps it even, Alt removes.',
  colour: 'Hover to preview what matches in colour, light or distance, then click to mask it.',
  linear: 'Drag from full effect to none. Move the handles afterwards.',
  radial: 'Drag outwards from the centre. Move the handles afterwards.',
  ray: 'Drag from the light source along the beam. Add as many as you like.',
  text: 'Drag a box for the text, then type it below.',
  lamp: 'Press anywhere to switch on a light, then drag it around. Its brightness and warmth are on the right.',
  edges: 'Brush over hair, fur or soft edges of a mask to find every strand.',
  heal: 'Brush over a spot, wire or scratch to remove it.',
  erase: 'Click a thing to make it disappear, or draw around it. Include its shadow. Plain backgrounds work best.',
};
function showHint() {
  const smart = opt.mode === 'mask' && FINDS.includes(opt.tool);
  $('#hint').textContent = !photo ? '' : doing || (smart && aiState === 'loading' ? 'Getting smart masking ready. The other tools work now.'
    : smart && aiState === 'reading' ? 'Reading the photo…' : smart && aiState === 'failed' ? 'Smart masking could not start. The other tools still work.'
    : { mask: HINTS[opt.tool], crop: 'Drag the frame or its handles. You can change it later.', resize: 'Sets the size of the exported file.', compress: 'The photo above shows the real compressed result.' }[opt.mode]);
}
function showChip(e) {
  if (e) { const r = $('#stage').getBoundingClientRect(); chip.style.translate = `${Math.min(e.clientX - r.left + 16, r.width - 150)}px ${Math.min(e.clientY - r.top + 18, r.height - 26)}px`; }
  const word = hover?.named ? ` ${hover.named}` : { auto: '', part: ' part', object: ' object', background: ' background', named: '' }[opt.reach];
  const alt = e?.altKey;
  chip.hidden = opt.mode !== 'mask' || !pointer || !!drag || ![...FINDS, 'colour'].includes(opt.tool) || (FINDS.includes(opt.tool) && !hover && aiState === 'ready');
  chip.textContent = FINDS.includes(opt.tool) && aiState !== 'ready' ? (aiState === 'failed' ? 'Use another tool' : 'One moment…')
    : opt.tool === 'erase' ? 'Erase'
    : (alt || hover?.removing || (opt.tool === 'colour' && opt.action === 'sub') ? 'Remove' : 'Add') + (opt.tool === 'colour' ? { colour: ' colour', light: ' this light', depth: ' this distance' }[opt.range] : word);
}
let toastTimer;
function toast(text, label, action, stay) {
  const t = $('#toast');
  t.textContent = text;
  for (const [words, act] of [[label, action], stay ? ['Dismiss', stay] : []]) if (words) { const b = document.createElement('button'); b.textContent = words; b.onclick = () => { t.hidden = true; act(); }; t.append(b); }
  t.hidden = false;
  clearTimeout(toastTimer);
  if (!stay) toastTimer = setTimeout(() => { t.hidden = true; }, 7000);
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
  for (const g of document.querySelectorAll('[data-result]')) g.hidden = !g.dataset.result.split(' ').includes(opt.result);
  for (const g of document.querySelectorAll('[data-range]')) if (!g.dataset.range.split(' ').includes(opt.range)) g.hidden = true;
  const names = opt.range === 'depth' ? ['Far', 'Middle', 'Near'] : ['Shadows', 'Midtones', 'Highlights'];
  [...$('#bands').children].forEach((b, i) => { b.textContent = names[i]; });
  for (const b of $('#presets').children) b.setAttribute('aria-pressed', +b.dataset.long === doc.longest);
}
// ---------- Masks, filters and pictures ----------
const looks = [...LOOKS];
looks.push(...await Promise.all([fetch('luts.json').then(r => r.json()), fetch('luts.bin').then(r => r.arrayBuffer())]).then(([index, bytes]) => unpackLooks(index, new Uint8Array(bytes)), e => { console.warn(e); return []; }));
for (const g of GROUPS) $('#look-group').append(new Option(g));
const maskName = (m, i) => { const name = m.ops.find(op => op.named)?.named; return !i ? 'Whole photo' : name ? `Mask ${i}, ${name}` : `Mask ${i}`; };
function showMasks() {
  $('#masks').replaceChildren(...doc.masks.map((m, i) => {
    const b = document.createElement('button');
    b.textContent = maskName(m, i);
    b.setAttribute('aria-pressed', i === doc.active);
    b.onclick = () => select(i);
    return b;
  }));
  const m = active();
  for (const el of document.querySelectorAll('[data-adjust]')) el.value = m[el.dataset.adjust];
  $('#soften').disabled = $('#grow-by').disabled = !doc.active;
  $('#remove-mask').disabled = $('#behind').disabled = !doc.active;
  const others = doc.masks.map((o, i) => [o, i]).filter(([o, i]) => i && i !== doc.active && o.ops.length);
  $('#combine-button').disabled = !doc.active || !others.length;
  $('#other').replaceChildren(...others.map(([o, i]) => new Option(maskName(o, i), i)));
  for (const el of document.querySelectorAll('[data-mix]')) el.value = m.mixer?.[opt.mix]?.[el.dataset.mix] ?? 0;
  drawCurve();
  const band = m.ops.findLast(op => op.range?.of === opt.range)?.range;
  if (band) { $('#from').value = band.from * 100; $('#to').value = band.to * 100; }
  $('#look-amount').hidden = !m.look;
  $('#reset-light').disabled = LIGHT.every(k => m[k] === EMPTY[k]);
  $('#copy-look').disabled = !hasLook(m);
  $('#paste-look').disabled = !copied;
  $('#picture-options').hidden = !m.picture;
  for (const b of $('#looks').children) b.setAttribute('aria-pressed', b.look === m.look);
}
// ---------- Light helpers ----------
let copied = null, picking = false, levelsTimer;
const showLight = patch => { if (opt.result === 'overlay') opt.result = 'photo'; commit(edit(patch)); };
const LOOK_KEYS = [...LIGHT, 'curves', 'mixer', 'look', 'lookAmount'];
function pickWhite(yes) { if (picking && !yes) $('#toast').hidden = true; picking = yes; $('#pick-white').setAttribute('aria-pressed', yes); hover = null; showChip(); cursor(); draw(); }
function takeWhite(p) {
  pickWhite(false);
  if (p.x < 0 || p.y < 0 || p.x >= photo.w || p.y >= photo.h) return;
  // An average of a few pixels, because one alone can be noise.
  const small = photo.small, { width: w, height: h } = small.canvas, x = Math.min(w - 1, Math.floor(p.x / photo.w * w)), y = Math.min(h - 1, Math.floor(p.y / photo.h * h)), left = Math.max(0, x - 2), top = Math.max(0, y - 2);
  const d = small.getImageData(left, top, Math.min(5, w - left), Math.min(5, h - top)).data, rgb = [0, 0, 0];
  for (let i = 0; i < d.length; i++) if (i % 4 < 3) rgb[i % 4] += d[i] / 255 / (d.length / 4);
  if (Math.max(...rgb) < 0.06) return toast('That spot is too dark to tell. Pick a lighter grey or white.');
  if (Math.min(...rgb) > 0.985) return toast('That spot is pure white already. Pick something a little darker.');
  showLight(neutralise(doc.active ? adjust(rgb, doc.masks[0]) : rgb)); // a mask starts from what the whole photo looks like
}
// Make it best: finds what the photo needs, mends it in one step, and lets you switch every fix off.
let best = null; // the document before, the one it made, and its fixes
const mended = () => best.fixes.reduce((d, f) => (f.on ? { ...d, ...f.mend(d) } : d), best.from);
function makeBest() {
  const c = scaled(photo.small.canvas, 800), { width: w, height: h } = c.canvas, rgba = c.getImageData(0, 0, w, h).data, again = best?.made === doc, from = again ? best.from : doc;
  // A photo that you turned or straightened yourself keeps what you chose.
  const angle = isLevel(from.level) ? straighten(rgba, w, h) : 0, { light, haze, cast } = fixLight(rgba), sliders = set => d => ({ masks: d.masks.map((m, i) => (i ? m : { ...m, ...set })) });
  const fixes = [
    angle && { name: `Straightened ${Math.abs(angle)}°`, mend: d => ({ level: { ...d.level, angle } }) },
    light && { name: 'Better light', mend: sliders(light) }, haze && { name: 'Less haze', mend: sliders(haze) }, cast && { name: 'Natural colours', mend: sliders(cast) },
  ].filter(Boolean).map(f => ({ ...f, on: true }));
  if (!fixes.length) return toast('This photo already looks good, so nothing changed.');
  if (opt.result === 'overlay') opt.result = 'photo';
  best = { from, fixes };
  const made = mended();
  if (again) doc = made; else commit(made);
  best.made = doc;
  refresh();
}
// The switches show only while the photo is as the button left it.
function showFixes() {
  $('#fixes').replaceChildren(...(best?.made === doc ? best.fixes : []).map(f => {
    const label = document.createElement('label'), box = document.createElement('input');
    box.type = 'checkbox'; box.checked = f.on;
    box.onchange = () => { f.on = box.checked; best.made = doc = mended(); refresh(); [...$('#fixes').querySelectorAll('input')][best.fixes.indexOf(f)].focus(); };
    label.append(box, ` ${f.name}`);
    return label;
  }));
}
// The small graph above the sliders. It waits for a pause, so dragging stays smooth.
function levelsSoon() { clearTimeout(levelsTimer); levelsTimer = setTimeout(showLevels, 150); }
function showLevels() {
  if (!photo || !$('#light').open) return;
  const o = outSize(), k = Math.min(1, 320 / Math.max(o.w, o.h)), size = { w: Math.max(1, Math.round(o.w * k)), h: Math.max(1, Math.round(o.h * k)) };
  let c;
  shelf = 'small ';
  try { c = still(size, 'photo'); } finally { shelf = ''; }
  const { bins, dark, bright } = countLevels(c.getContext('2d').getImageData(0, 0, size.w, size.h).data), g = $('#levels').getContext('2d'), { width: w, height: h } = g.canvas;
  const top = Math.max(1, ...bins.flatMap(b => b.slice(1, -1))); // the outer steps may tower over the rest
  g.clearRect(0, 0, w, h);
  [['#e5484d', 0.55], ['#30a46c', 0.55], ['#3e7bfa', 0.55], [getComputedStyle(document.documentElement).getPropertyValue('--text'), 0.45]].forEach(([colour, alpha], n) => {
    g.globalAlpha = alpha; g.fillStyle = colour;
    g.beginPath(); g.moveTo(0, h);
    bins[n].forEach((v, i) => g.lineTo(i / 63 * w, h - Math.min(1, v / top) * (h - 6)));
    g.lineTo(w, h); g.fill();
  });
  g.globalAlpha = 1;
  const lost = [bright > 0.01 && 'bright', dark > 0.01 && 'dark'].filter(Boolean);
  $('#lost').hidden = !lost.length;
  $('#lost').textContent = lost.length ? `Some ${lost.join(' and ')} areas have lost their detail.` : '';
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
  const chosen = active().look; // stays in the list, whatever group is open
  $('#looks').replaceChildren(...[null, ...looks.filter(l => l.group === $('#look-group').value || l === chosen)].map(look => {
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
    $('#look-group').value = 'Mine';
    if (!photo) return toast(`Added the filter ${look.name}. Open a photo to use it.`);
    showLooks();
    if (opt.result === 'overlay') opt.result = 'photo';
    commit(edit({ look }));
  } catch (e) { toast(`Could not add ${file.name}: ${e.message}.`); }
}
// Makes a filter that gives this photo the light and colours of another one.
async function matchPhoto(file) {
  const p = photo;
  try {
    const img = await busy('Matching colours…', decode(file)), other = scaled(img, 512);
    img.close();
    if (photo !== p) return;
    const mine = scaled(p.small.canvas, 512), pixelsOf = c => c.getImageData(0, 0, c.canvas.width, c.canvas.height).data;
    const look = { name: `Like ${file.name.replace(/\.[^.]+$/, '')}`.slice(0, 40), group: 'Mine', ...matchTable(pixelsOf(mine), pixelsOf(other)) };
    looks.push(look);
    $('#look-group').value = 'Mine';
    if (opt.result === 'overlay') opt.result = 'photo';
    commit(edit({ look, lookAmount: 90 }));
    showLooks();
    toast('Matched. Strength on the right sets how much of it you keep.');
  } catch (e) { toast(`Could not match ${file.name}: ${e.message}`); }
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
// The model must have read the photo first. That is already true for the photo on screen.
// The value of a map `size` wide at pixel i of a mask `n` wide.
const valueAt = (map, i, n, size) => map[Math.floor((((i / n) | 0) + 0.5) / n * size) * size + Math.floor((i % n + 0.5) / n * size)];
// Small and sharp, like a bird on an animal's back: no backdrop, even when it is far away.
const isSmall = m => m.score > 0.9 && m.box.area < 0.1;
async function findSubject(p) {
  if (aiState !== 'ready' && p === photo) throw new Error('Smart masking is still getting ready. Try again in a moment.');
  const ticket = reading, seen = [];
  const look = async (point, entire) => {
    const m = await findAt(point, entire), last = LOGITS - 2, corners = [[1, 1], [last, 1], [1, last], [last, last]].filter(([x, y]) => m?.logits[y * LOGITS + x] > 0).length;
    if (ticket !== reading) throw new Error('The photo changed');
    if (m && m.box.area < 0.85 && corners < 3) seen.push({ ...m, prompt: { points: [point] } });
  };
  // Photos keep their subject near the middle, so look there and take the largest thing that is not the backdrop.
  for (const [x, y] of [[0.5, 0.5], [0.5, 0.35], [0.5, 0.68], [0.36, 0.5], [0.64, 0.5]]) await look({ x, y }, true);
  // Grass, a wall or a clear sky is often the largest thing, so a backdrop only counts when nothing else was found.
  const { map: sky, size } = await skyOf(p), { map: near } = await depthOf(p);
  const ranked = () => seen.map(m => ({ m, back: (!isSmall(m) && isBackdrop(m.logits, LOGITS, near, sky, size)) || (m.box.y > 0.4 && isGround(m.logits, LOGITS, i => valueAt(near, i, LOGITS, size))) })).sort((a, b) => a.back - b.back || b.m.box.area - a.m.box.area);
  // Only backdrop in the middle: the subject is off to a side, so look at what is nearer than its surroundings.
  if (ranked()[0]?.back ?? true) for (const { x, y } of standouts(near, size, undefined, 6)) await look({ x, y }, false);
  if (!seen.length) return null;
  const found = ranked()[0].m;
  const smart = { ...whole(bitmapOf(toAlpha(resample(found.logits, LOGITS, 512, 512), 0.8), 512, 512), p), outside: false, mode: 'add', named: 'subject' };
  await sharpen(smart, found, p);
  return smart;
}
// Everything that stands out, not only the main thing: looks all over the photo and keeps what is no backdrop, is about
// as near as the main subject, and is not already part of something found.
async function findSubjects(p) {
  const main = await findNamed('subject', p);
  if (!main) return null;
  const ticket = reading, n = LOGITS, { map: sky, size } = await skyOf(p), { map: near } = await depthOf(p);
  const at = (map, i) => valueAt(map, i, n, size);
  const c = canvas(n, n).getContext('2d', { willReadFrequently: true });
  c.setTransform(n / p.w, 0, 0, n / p.h, 0, 0);
  c.drawImage(main.image, main.x, main.y, main.w, main.h);
  const { data } = c.getImageData(0, 0, n, n), taken = Uint8Array.from({ length: n * n }, (_, i) => +(data[i * 4 + 3] > 127)), depthIn = on => { let sum = 0, k = 0; for (let i = 0; i < n * n; i++) if (on(i)) { sum += at(near, i); k++; } return k ? sum / k : 0; };
  const level = depthIn(i => taken[i]), all = [{ ...main }], passed = new Uint8Array(n * n); // surroundings already looked at
  const grid = Array.from({ length: 63 }, (_, k) => ({ x: (k % 9 + 0.5) / 9, y: (Math.floor(k / 9) + 0.5) / 7 }));
  const known = Uint8Array.from({ length: size * size }, (_, i) => taken[Math.floor((((i / size) | 0) + 0.5) / size * n) * n + Math.floor((i % size + 0.5) / size * n)]);
  for (const { x, y, by } of [...standouts(near, size, known), ...grid]) {
    const point = { x, y }, i = Math.floor(point.y * n) * n + Math.floor(point.x * n);
    if (taken[i] || at(sky, i) || (!by && passed[i]) || (!by && at(near, i) < level - 0.5)) continue; // a small thing that stands out may be farther away
    const share = m => { let own = 0, shared = 0; m.logits.forEach((v, k) => { if (v > 0) { own++; shared += taken[k]; } }); return shared / own; };
    let m = await findAt(point, true);
    if (m && share(m) > 0.3) m = await findAt(point, false); // two things alike can come back as one, so ask for the one alone
    if (ticket !== reading) throw new Error('The photo changed');
    if (!m || m.score < 0.8 || m.box.area < 0.002 || share(m) > 0.3) continue;
    if (m.box.area > 0.6 || (!(by && isSmall(m)) && isBackdrop(m.logits, n, near, sky, size)) || isGround(m.logits, n, k => at(near, k))) { m.logits.forEach((v, k) => { if (v > 0) passed[k] = 1; }); continue; }
    if (!by && depthIn(k => m.logits[k] > 0) < level - 0.45) continue;
    m.logits.forEach((v, k) => { if (v > 0) taken[k] = 1; });
    const op = { ...whole(bitmapOf(toAlpha(resample(m.logits, n, 512, 512), 0.8), 512, 512), p), outside: false, mode: 'add' };
    await sharpen(op, { ...m, prompt: { points: [point] } }, p);
    all.push(op);
  }
  return all.length > 1 ? { kind: 'group', mode: 'add', named: 'subjects', ops: all } : { ...main, named: 'subjects' };
}
const theSubject = async outside => { const s = await findNamed(outside === true ? 'background' : outside || 'subject'); if (!s) throw new Error('no clear subject was found. Mask it yourself first, then use the sliders'); return s; };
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
    return { result: 'photo', masks: [{ contrast: 14, vibrance: 22 }, { brightness: -42, saturation: -70, sharpness: -30, ops: [await theSubject(true)] }] };
  },
  double: async picture => {
    return { result: 'colour', masks: [{}, { saturation: -80, contrast: 30, brightness: -40, picture, blend: 'screen', ops: [await theSubject(false)] }] };
  },
  poster: () => {
    const letters = $('#text').value.replace(/\s/g, '').length || 4, half = Math.min(0.46, 0.92 / letters * 1.35 * cropRect().h / cropRect().w / 2);
    $('#stacked').checked = true;
    return { result: 'colour', tool: 'text', masks: [{ contrast: 15, vibrance: 20 }, { ops: [op('text', [0.5 - half, 0.04], [0.5 + half, 0.96])] }] };
  },
  // The ones below add a mask and keep what is already there.
  behind: async () => {
    const front = { ...await theSubject('subjects'), mode: 'sub' };
    $('#stacked').checked = false;
    return { append: true, tool: 'text', masks: [{ layer: 'front', solid: 100, solidColour: '#ffffff', ops: [op('text', [0.04, 0.08], [0.96, 0.5]), front] }] };
  },
  sticker: picture => {
    const r = cropRect(), k = 0.4 * Math.min(r.w / picture.width, r.h / picture.height), w = picture.width * k / r.w / 2, h = picture.height * k / r.h / 2;
    return { append: true, tool: 'shape', masks: [{ layer: 'front', picture, place: 'box', blend: 'source-over', ops: [op('shape', [0.5 - w, 0.5 - h], [0.5 + w, 0.5 + h], { shape: 'rect' })] }] };
  },
  depth: async () => ({ append: true, masks: [{ layer: 'effect', blur: 30, ops: [rangeOp('depth', 0, await focus(), 0.05)] }] }),
  bokeh: async () => {
    const far = rangeOp('depth', 0, await focus(), 0.12), front = await findNamed('subjects').catch(() => null);
    return { append: true, masks: [{ layer: 'effect', bokeh: 45, ops: [far, ...(front ? [{ ...front, mode: 'sub' }] : [])] }] };
  },
  fog: async () => { await depthOf(); return { append: true, masks: [{ layer: 'effect', solid: 80, solidColour: '#dfe5ea', ops: [rangeOp('depth', 0, 0.3, 0.3)] }] }; },
  vignette: () => ({ append: true, masks: [{ layer: 'effect', brightness: -60, ops: [op('radial', [0.5, 0.5], [1.12, 1.12], { soft: 0.7 }), { kind: 'invert' }] }] }),
};
const filled = () => doc.masks.filter((m, i) => !i || m.ops.length || hasLook(m)); // drops the empty mask that waits for a first click
async function applyStyle(name, picture) {
  try {
    const mine = photo, style = await busy('Building the style…', (async () => STYLES[name](picture))());
    if (photo !== mine) return;
    opt.result = style.append && opt.result !== 'overlay' ? opt.result : style.result ?? 'photo';
    if (style.tool) opt.tool = style.tool;
    const masks = [...(style.append ? filled() : []), ...style.masks.map(m => ({ ...EMPTY, ...m }))];
    commit({ masks, active: style.append ? masks.length - 1 : 1 });
  } catch (e) { toast(`That style did not work here: ${e.message}.`); }
}

// ---------- My styles ----------
// Filters travel as three bytes for each colour, so a style file stays small and opens anywhere.
const toText = bytes => { let t = ''; for (let i = 0; i < bytes.length; i += 32768) t += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(t); };
function lookOut(look) {
  if (look.id) return { id: look.id };
  const size = Math.min(33, look.size), n = size - 1, table = size === look.size ? look.table : Float32Array.from({ length: size ** 3 }).reduce((out, _, i) => { out.set(readTable(look.table, look.size, [i % size / n, ((i / size) | 0) % size / n, ((i / size / size) | 0) / n]), i * 4); return out; }, new Float32Array(size ** 3 * 4));
  return { name: look.name, size, table: toText(narrow(table)) };
}
function lookIn(raw) {
  if (typeof raw !== 'object') return null;
  if (raw.id) return looks.find(l => l.id === raw.id) ?? null;
  const { size } = raw, name = String(raw.name ?? 'Filter').slice(0, 80);
  if (!Number.isInteger(size) || size < 2 || size > 33 || typeof raw.table !== 'string') return null;
  try {
    const bytes = Uint8Array.from(atob(raw.table), c => c.charCodeAt(0));
    if (bytes.length !== size ** 3 * 3) return null;
    const table = widen(bytes), known = looks.find(l => l.group === 'Mine' && l.name === name && l.size === size && l.table.every((v, i) => Math.abs(v - table[i]) < 0.003));
    if (known) return known;
    looks.push({ name, group: 'Mine', size, table });
    return looks.at(-1);
  } catch { return null; }
}
const find = pictures => (kind, raw) => (kind === 'look' ? lookIn(raw) : pictures[raw] ?? null);
let mine = [];
try { mine = JSON.parse(localStorage.getItem('styles') ?? '[]'); } catch { /* starts again with none */ }
function keepStyles() { try { localStorage.setItem('styles', JSON.stringify(mine)); } catch { toast('There is no room for more styles. Remove one first.'); } showStyles(); }
function showStyles() {
  const button = (text, title, act) => { const b = document.createElement('button'); b.textContent = text; b.title = title; b.onclick = act; return b; };
  $('#mine').replaceChildren(...mine.map(({ name, style }, i) => {
    const row = document.createElement('div');
    row.className = 'group';
    row.append(button(name, 'Use this look', () => { $('#styles').hidePopover(); wear(style); }),
      button('Share', 'Save as a small file', async () => { const file = await desktop.save(new TextEncoder().encode(JSON.stringify({ photomini: 'style', name, style })).buffer, `${name}.photostyle`, 'photostyle'); if (file) toast('Style saved.', 'Show file', () => desktop.reveal(file)); }),
      button('Remove', `Remove ${name}`, () => { mine = mine.toSpliced(i, 1); keepStyles(); }));
    return row;
  }));
}
function saveStyle() {
  const name = $('#style-name').value.trim() || `Look ${mine.length + 1}`, { style, left } = toStyle(doc, opt, photo.w, photo.h);
  let pictures = 0;
  const flat = flatten(style, (v, kind) => { if (kind === 'look') return lookOut(v); pictures++; return null; });
  mine = [...mine, { name, style: flat }];
  $('#style-name').value = '';
  keepStyles();
  const lost = [left && 'areas you picked by hand', pictures && 'second photos'].filter(Boolean).join(' and ');
  toast(lost ? `Saved ${name}. A style cannot carry ${lost}, so those stay with this photo.` : `Saved ${name}.`);
}
async function addStyle(file) {
  try {
    if (file.size > 5e6) throw new Error('the file is too large');
    let raw;
    try { raw = JSON.parse(await file.text()); } catch { throw new Error('it is not a style file'); }
    if (raw?.photomini !== 'style' || !raw.style) throw new Error('it is not a style file');
    const style = readStyle(raw.style, find([]));
    mine = [...mine, { name: String(raw.name ?? 'Style').slice(0, 40), style: flatten(style, (v, kind) => (kind === 'look' ? lookOut(v) : null)) }];
    keepStyles();
    toast(`Added the style ${mine.at(-1).name}.`, photo && 'Use it', () => wear(mine.at(-1).style));
  } catch (e) { toast(`Could not add ${file.name}: ${e.message}.`); }
}
// Fits a style to a photo: places are scaled, and areas with a name are looked up again.
async function dress(style, p) {
  const missing = new Set(), masks = [];
  const place = async o => {
    if (o.kind === 'find') { const f = await findNamed(o.named, p); if (!f) { missing.add(o.outside ? 'background' : o.named); return null; } return { ...f, outside: o.outside, mode: o.mode }; }
    if (o.kind === 'range') { if (o.of === 'depth') await depthOf(p); return { ...rangeOp(o.of, o.from, o.to, o.soft, p), mode: o.mode }; }
    if (o.kind === 'group') return { ...o, ops: await placeAll(o.ops) };
    if (o.kind === 'lamp') { await depthOf(p); const { a, b } = fromStyle(o, p.w, p.h); return lampOp(a, b, FINE, p); }
    return fromStyle(o, p.w, p.h);
  };
  const placeAll = async list => { const out = []; for (const o of list) out.push(await place(o)); return out.filter(Boolean); };
  for (const m of style.masks) {
    const before = missing.size, ops = await placeAll(m.ops);
    if (missing.size === before) masks.push({ ...m, ops }); // half a mask would colour the wrong places
  }
  return { masks, back: style.back, missing: [...missing] };
}
async function wear(raw) {
  try {
    const p = photo, style = readStyle(raw, find([])), { masks, back, missing } = await busy('Fitting the style…', dress(style, p));
    if (photo !== p) return;
    opt.result = style.result;
    commit({ masks: masks.length > 1 ? masks : [...masks, EMPTY], back, active: Math.min(1, masks.length - 1) });
    if (missing.length) toast(`This photo has no ${missing.join(' or ')}, so that part of the style was left out.`);
  } catch (e) { toast(`That style did not work here: ${e.message}`); }
}

// ---------- Curves and colour mixer ----------
const LINE = [[0, 0], [1, 1]];
const points = () => active().curves?.[opt.channel] ?? LINE;
const plain = p => p.length === 2 && p.every(([x, y], i) => x === i && y === i);
function setCurve(p, done) {
  const curves = { ...active().curves, [opt.channel]: p };
  for (const k in curves) if (plain(curves[k])) delete curves[k];
  if (opt.result === 'overlay') { opt.result = 'photo'; press(); }
  const patch = edit({ curves: Object.keys(curves).length ? curves : null });
  if (done) commit(patch); else { preview(patch); drawCurve(); }
}
function drawCurve() {
  const c = $('#curve'), x = c.getContext('2d'), css = getComputedStyle(document.documentElement), { width: w, height: h } = c, p = points();
  x.clearRect(0, 0, w, h);
  x.lineWidth = 2; x.strokeStyle = css.getPropertyValue('--line');
  x.beginPath();
  for (const t of [0.25, 0.5, 0.75]) { x.moveTo(w * t, 0); x.lineTo(w * t, h); x.moveTo(0, h * t); x.lineTo(w, h * t); }
  x.stroke();
  x.strokeStyle = x.fillStyle = { red: '#ff5a4d', green: '#3fbf6a', blue: '#5b9dff' }[opt.channel] ?? css.getPropertyValue('--text');
  x.lineWidth = 4;
  x.beginPath();
  curveTable(p).forEach((v, i) => x.lineTo(i / 255 * w, h - v * h));
  x.stroke();
  for (const [a, b] of p) { x.beginPath(); x.arc(a * w, h - b * h, 9, 0, 7); x.fill(); }
}
{
  const c = $('#curve');
  let held = -1, list = null;
  const where = e => { const r = c.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.x) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.y) / r.height))]; };
  const near = (p, q) => p.findIndex(([x, y]) => Math.hypot((x - q[0]) * 212, (y - q[1]) * 150) < 12);
  c.onpointerdown = e => {
    if (e.button) return;
    const q = where(e), p = points();
    c.setPointerCapture(e.pointerId);
    held = near(p, q);
    list = p;
    if (held < 0 && p.length < 16) { list = [...p, q].sort((a, b) => a[0] - b[0]); held = list.indexOf(q); setCurve(list); }
  };
  c.onpointermove = e => {
    if (held < 0 || !list) return;
    const [x, y] = where(e), low = held ? list[held - 1][0] + 0.01 : 0, high = held < list.length - 1 ? list[held + 1][0] - 0.01 : 1;
    list = list.with(held, [Math.min(high, Math.max(low, x)), y]);
    setCurve(list);
  };
  c.onpointerup = () => { if (list && before) commit({}); held = -1; list = null; };
  c.onpointercancel = () => { doc = before ?? doc; before = null; held = -1; list = null; refresh(); };
  c.ondblclick = e => { const p = points(), i = near(p, where(e)); if (i > 0 && i < p.length - 1) setCurve(p.toSpliced(i, 1), true); };
}

// ---------- Ready sizes ----------
for (const { group, sizes } of SIZES) { const g = document.createElement('optgroup'); g.label = group; g.append(...sizes.map(z => new Option(`${z.name}, ${z.w} × ${z.h}`, z.id))); $('#ready').append(g); }
$('#ready').prepend(new Option('Any size', ''));
const cornersOf = b => [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y }, { x: b.x, y: b.y + b.h }, { x: b.x + b.w, y: b.y + b.h }];
function hull(list) { const x = Math.min(...list.map(p => p.x)), y = Math.min(...list.map(p => p.y)); return { x, y, w: Math.max(...list.map(p => p.x)) - x, h: Math.max(...list.map(p => p.y)) - y }; }
// The head from the top of the hair to the chin, and the whole person, in photo pixels.
async function personIn(p) {
  const { maps, size, region, found } = await partsOf(p);
  if (!found) return {};
  const area = keys => {
    const b = bounds(maps[0].map((_, i) => keys.reduce((a, k) => a + maps[k][i], 0) - 0.5), size);
    return b && { x: (region.x + b.x * region.w) * p.w, y: (region.y + b.y * region.h) * p.h, w: b.w * region.w * p.w, h: b.h * region.h * p.h };
  };
  const face = area([3]), hair = area([1]), body = area([1, 2, 3, 4, 5]);
  if (!face) return { body };
  const top = Math.min(face.y, hair && hair.y < face.y + face.h && hair.x < face.x + face.w && hair.x + hair.w > face.x ? hair.y : face.y);
  return { body, head: { x: face.x, w: face.w, y: top, h: face.y + face.h - top } };
}
// Works out the crop for a ready size. `bend` maps photo pixels to the frame the crop lives in.
async function framed(size, p, F, bend = q => q) {
  const { head, body } = await personIn(p).catch(e => { console.warn(e); return {}; }), ratio = size.w / size.h;
  if (size.head && head) return { ...frameHead(hull(cornersOf(head).map(bend)), size.head, ratio, F.w, F.h), found: true };
  const b = size.head ? null : head ?? body, centre = b ? bend({ x: b.x + b.w / 2, y: b.y + b.h / 2 }) : { x: F.w / 2, y: F.h / 2 };
  return { crop: cropAround(centre, ratio, F.w, F.h), fits: true, found: Boolean(b) };
}
async function pickSize(id) {
  const size = sizeById(id), p = photo;
  if (!size) return commit({ size: null });
  const { crop, fits, found } = await busy('Framing…', framed(size, p, frame(), toFrame));
  if (photo !== p) return;
  opt.ratio = 'free';
  opt.limit = size.max ? size.max : null;
  if (size.head) { opt.format = 'jpeg'; opt.result = 'photo'; }
  cam = { ...cam, fitted: true };
  commit({ crop, size: { id, w: size.w, h: size.h }, longest: null });
  if (size.head && !found) toast('No face was found, so fit the head inside the oval by hand.');
  else if (!fits) toast('There is too little room around the head in this photo. Use one taken from farther away.');
  else if (crop.w < size.w * 0.7) toast(`This part of the photo is only ${crop.w} × ${crop.h} px, so the result may look soft.`);
}
function showSize() {
  const size = sizeById(doc.size?.id), r = $('#rules');
  $('#ready').value = size?.id ?? '';
  r.hidden = !size?.rules;
  $('#print-sheet').hidden = !size?.mm;
  if (size?.rules) r.textContent = `${size.rules} ${size.strict ? 'Official rules do not allow retouched photos, so change only the crop and size. ' : ''}${size.source ? `Source: ${size.source}, read in December 2026. Check it before you apply.` : ''}`;
}

// Call after any change to the document.
function refresh() {
  document.body.classList.toggle('empty', !photo);
  document.body.dataset.mode = opt.mode;
  document.documentElement.dataset.theme = opt.theme;
  const unsaved = dirty();
  desktop.setDirty(unsaved);
  if (unsaved) keepSoon();
  else if (photo) { photo.kept = false; if (photo.recovered) { photo.recovered = false; desktop.forget(); } }
  press();
  showHint();
  if (!photo) return;
  measure();
  showMasks();
  showFixes();
  showSize();
  for (const el of document.querySelectorAll('[data-back]')) if (el.type === 'checkbox') el.checked = doc.back[el.dataset.back]; else el.value = doc.back[el.dataset.back];
  for (const el of document.querySelectorAll('[data-level]')) el.value = doc.level[el.dataset.level];
  if (document.activeElement !== $('#limit')) $('#limit').value = opt.limit ?? '';
  $('#undo').disabled = !past.length;
  $('#redo').disabled = !future.length;

  $('#clear').disabled = !targetMask().ops.length;
  $('#erase-mask').disabled = !active().ops.length;
  if ($('#history').matches(':popover-open')) showHistory();
  if (lesson) teach();
  showChip();
  $('#quality-group').hidden = format() === 'png';
  $('#export').textContent = { photo: 'Export photo', cutout: 'Export cutout', mask: 'Export mask' }[exportKind()] ?? 'Export photo';
  encoded?.bitmap.close();
  encoded = null;
  if (opt.mode === 'compress') weighSoon();
  if (picking && opt.mode !== 'mask') pickWhite(false);
  showNumbers();
  levelsSoon();
  if (cam.fitted !== false) fit(); else draw();
}

// Runs one job in a throwaway worker, which also gives back all the memory it used.
async function inHelper(script, job, transfer) {
  const helper = new Worker(script, { type: script === 'pixel-worker.js' ? 'module' : 'classic' });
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
// Runs `action` as if `p` and `d` were on screen. It must finish before anything else can run, so it cannot wait.
function as(p, d, action) { const keep = [photo, doc]; [photo, doc] = [p, d]; try { return action(); } finally { [photo, doc] = keep; } }
// Draws the finished picture at this size, on white when the file or film cannot be see-through.
function still({ w, h }, result, solid) {
  const r = cropRect(), c = canvas(w, h), x = c.getContext('2d'), s = Math.max(w / r.w, h / r.h);
  if (solid) { x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); }
  compose(x, w, h, { s, x: (w - r.w * s) / 2 - r.x * s, y: (h - r.h * s) / 2 - r.y * s }, result);
  return c;
}
export async function makeFile({ p = photo, d = doc, type } = {}) {
  const { c, job } = as(p, d, () => {
    const kind = type ?? format(), c = still(outSize(), exportKind(), kind === 'jpeg');
    const size = sizeById(d.size?.id), limit = !type && opt.limit ? { min: size?.max === opt.limit ? (size.min ?? 0) * 1000 : 0, max: opt.limit * 1000 } : null;
    return { c, job: { options: { type: `image/${kind}`, quality: $('#quality').value / 100 }, limit, dpi: size?.dpi } };
  });
  for (const k in layers) delete layers[k]; // full-size layers are too big to keep around
  const bitmap = await createImageBitmap(c);
  return inHelper('encode-worker.js', { bitmap, ...job }, [bitmap]);
}
async function copyPicture() {
  if (!photo) return;
  try {
    await closeUps;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await makeFile({ type: 'png' }) })]);
    toast('Copied. Paste it into another app.');
  } catch (e) { toast(`Could not copy the picture: ${e.message}`); }
}
// ---------- Print sheet ----------
for (const { id, name } of PAPERS) $('#paper').append(new Option(name, id));
const DOTS = 300 / 25.4; // dots in a millimetre
let sheet = null;
function drawSheet() {
  const size = sizeById(doc.size.id), { w, h, spots } = sheetLayout(size.mm, PAPERS.find(p => p.id === $('#paper').value).mm), px = v => Math.round(v * DOTS);
  const one = still({ w: px(size.mm[0]), h: px(size.mm[1]) }, exportKind(), true), c = canvas(px(w), px(h)), x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.strokeStyle = '#b5b5b5'; x.lineWidth = 1;
  for (const s of spots) { x.drawImage(one, px(s.x), px(s.y)); x.strokeRect(px(s.x) - 0.5, px(s.y) - 0.5, one.width + 1, one.height + 1); }
  sheet = c;
  const shown = $('#sheet-view'), k = Math.min(1, 640 / Math.max(c.width, c.height)), v = shown.getContext('2d');
  shown.width = c.width * k; shown.height = c.height * k;
  v.imageSmoothingQuality = 'high';
  v.drawImage(c, 0, 0, shown.width, shown.height);
  $('#sheet-note').textContent = `${spots.length} photos of ${size.mm.join(' × ')} mm. Print at 100%, not “fit to page”, then cut along the lines.`;
}
async function openSheet() {
  const p = photo;
  await closeUps;
  if (photo !== p || !sizeById(doc.size?.id)?.mm) return;
  drawSheet();
  $('#sheet').showModal();
}
async function saveSheet() {
  try {
    const bitmap = await createImageBitmap(sheet), blob = await inHelper('encode-worker.js', { bitmap, options: { type: 'image/jpeg', quality: 0.95 }, dpi: 300 }, [bitmap]);
    const file = await desktop.save(await blob.arrayBuffer(), `${photo.name}-print-sheet.jpg`, 'jpg');
    if (!file) return;
    $('#sheet').close();
    toast(`Print sheet saved, ${weigh(blob.size)}.`, 'Show file', () => desktop.reveal(file));
  } catch (e) { toast(`Could not save the print sheet: ${e.message}`); }
}

// ---------- Moving photo ----------
let scene = null, filming = false, stopFilming = false;
const move = { kind: 'sway', seconds: 4 };
async function openMoving() {
  const p = photo, d = doc;
  if (!p) return;
  try {
    await closeUps;
    const near = await busy('Measuring distance…', depthOf(p));
    if (photo !== p || doc !== d) return;
    const o = outSize(), k = Math.min(1, 1920 / Math.max(o.w, o.h)), size = { w: Math.max(2, Math.round(o.w * k / 2) * 2), h: Math.max(2, Math.round(o.h * k / 2) * 2) }, kind = exportKind(), swapped = ['colour', 'gradient', 'picture'].includes(kind);
    const picture = still(size, swapped || kind === 'blur' ? kind : 'photo', true);
    // Nearness goes through the same crop and straightening as the photo. With a new background, the subject is what is near.
    const map = canvas(near.w, near.h), x = map.getContext('2d'), im = x.createImageData(near.w, near.h);
    near.values.forEach((v, i) => { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; });
    x.putImageData(im, 0, 0);
    const flat = swapped ? still(size, 'mask') : as({ ...p, img: map, proxy: map }, { ...FRESH, level: d.level, crop: d.crop }, () => still(size, 'photo'));
    // Near things grow by a hair, so their edges travel with them.
    const wide = canvas(size.w, size.h), y = wide.getContext('2d'), r = Math.max(1, Math.max(size.w, size.h) / 400);
    y.filter = `blur(${r / 2}px)`;
    y.globalCompositeOperation = 'lighten';
    for (const [dx, dy] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]]) y.drawImage(flat, dx, dy);
    for (const name in layers) delete layers[name];
    draw();
    scene = motion(picture, wide);
    if (!scene) return toast('This computer cannot show moving photos, because it has no 3D graphics.');
    $('#moving-view').replaceChildren(scene.canvas);
    showMoving();
    $('#moving').showModal();
    const mine = scene, start = performance.now();
    (function play() { if (scene !== mine) return; if (!filming) mine.draw((performance.now() - start) / 1000 / move.seconds % 1, move.kind, +$('#move-strength').value); requestAnimationFrame(play); })();
  } catch (e) { toast(`Could not make this photo move: ${e.message}`); }
}
function showMoving() {
  for (const b of document.querySelectorAll('#moving [data-move]')) b.setAttribute('aria-pressed', b.dataset.move === move.kind);
  for (const b of document.querySelectorAll('#moving [data-seconds]')) b.setAttribute('aria-pressed', +b.dataset.seconds === move.seconds);
  for (const el of document.querySelectorAll('#moving :is(input, [data-move], [data-seconds], #save-moving)')) el.disabled = filming;
  $('#moving-bar').hidden = !filming;
  $('#close-moving').textContent = filming ? 'Stop' : 'Close';
}
async function saveMoving() {
  filming = true; stopFilming = false;
  showMoving();
  try {
    const { blob, ext } = await record(scene, move.seconds, move.kind, +$('#move-strength').value, t => { $('#moving-bar').value = t; }, () => stopFilming);
    const file = await desktop.save(await blob.arrayBuffer(), `${photo.name}-moving.${ext}`, ext);
    if (file) { filming = false; $('#moving').close(); toast(`Video saved, ${weigh(blob.size)}.`, 'Show file', () => desktop.reveal(file)); }
  } catch (e) { if (!stopFilming) toast(`Could not save the video: ${e.message}`); }
  filming = false;
  showMoving();
}

// ---------- Lessons ----------
// Each step waits until it has been done on the photo that is open, then the next one shows.
const lastOf = (m, kind) => m.ops.findLast(o => o.kind === kind);
const pick = (tool, name) => ({ text: `Press ${name} on the left.`, show: `[data-tool=${tool}]`, done: () => opt.tool === tool });
const slide = (key, name, to, why) => ({ text: `Drag ${name} ${to < 0 ? 'left' : 'right'}, past ${to}. ${why}`, show: `[data-adjust=${key}]`, done: m => (to < 0 ? m[key] <= to : m[key] >= to) });
const LESSONS = {
  linear: { name: 'Linear: darken a sky', end: 'A linear mask fades in one direction. Use it for skies, floors and window light.', steps: [
    pick('linear', 'Linear'),
    { text: 'Drag from the top of the photo down to its middle. The effect is full where you start and gone where you stop.', done: m => lastOf(m, 'linear') },
    slide('brightness', 'Brightness', -30, 'Only the top gets darker.'),
    { text: 'Drag the round handle in the middle to move the fade. The square ones turn and stretch it.', done: (m, was) => lastOf(m, 'linear') !== lastOf(was, 'linear') },
  ] },
  radial: { name: 'Radial: guide the eye', end: 'A radial mask is a soft oval. Use it for faces, spotlights and dark corners.', steps: [
    pick('radial', 'Radial'),
    { text: 'Press on the most important thing in the photo and drag outwards.', done: m => lastOf(m, 'radial') },
    slide('brightness', 'Brightness', -30, 'The oval gets darker. That is the wrong way round, so one more step.'),
    { text: 'Press Invert. Now everything outside the oval is dark, and the eye goes to the middle.', show: '#invert', done: m => m.ops.some(o => o.kind === 'invert') },
  ] },
  smart: { name: 'Smart: colour one thing', end: 'Smart masks follow the shape of a thing. Right-click changes how much it picks.', steps: [
    pick('smart', 'Smart'),
    { text: 'Point at something. Film shows what a click would mask. Click it.', done: m => m.ops.length > 0 },
    slide('saturation', 'Saturation', 40, 'Only that thing gets more colour.'),
    { text: 'Press Whole photo in the list on the right.', show: '#masks button', done: () => !doc.active },
    slide('saturation', 'Saturation', -40, 'Everything else turns grey, and your subject stands out.'),
  ] },
  light: { name: 'Light: calm the bright parts', end: 'Light and distance masks need no drawing. Distance works the same way, for near and far.', steps: [
    pick('colour', 'Colour'),
    { text: 'Press Light at the bottom, so it picks by brightness.', show: '[data-set=range] [data-value=light]', done: () => opt.range === 'light' },
    { text: 'Press Highlights. Every bright part is masked at once.', show: '#bands button:last-child', done: m => m.ops.some(o => o.range?.of === 'light') },
    slide('brightness', 'Brightness', -30, 'Bright parts get darker, the rest stays.'),
  ] },
  behind: { name: 'Behind: keep people in front', end: 'This works for any mask: linear, radial, rays, text or stickers.', steps: [
    pick('linear', 'Linear'),
    { text: 'Drag from the top to the bottom, straight over your subject.', done: m => lastOf(m, 'linear') },
    slide('brightness', 'Brightness', -40, 'It darkens the subject too.'),
    { text: 'Press Behind subject. Everyone in front goes back to normal.', show: '#behind', done: m => m.ops.some(o => o.mode === 'sub') },
  ] },
  lamp: { name: 'Light tool: move the light', end: 'Add a new mask for a second light.', steps: [
    pick('lamp', 'Light'),
    { text: 'Press on the photo. A light goes on there, and near things catch more of it than far ones.', done: m => lastOf(m, 'lamp') },
    { text: 'Drag it to another place. The square handle sets how far it reaches.', done: (m, was) => lastOf(m, 'lamp') !== lastOf(was, 'lamp') },
    slide('warmth', 'Warmth', 40, 'It turns into evening light.'),
  ] },
};
let lesson = null;
for (const [id, { name }] of Object.entries(LESSONS)) { const b = document.createElement('button'); b.textContent = name; b.dataset.lesson = id; b.onclick = () => { $('#lessons').hidePopover(); startLesson(id); }; $('#lessons .stack').append(b); }
// A picture to practise on, for someone who has not opened a photo yet.
async function practice() {
  const c = new OffscreenCanvas(1500, 1000), x = c.getContext('2d'), fade = (y0, y1, ...stops) => { const g = x.createLinearGradient(0, y0, 0, y1); stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s)); return g; };
  x.fillStyle = fade(0, 700, '#5f9bd1', '#bcd9e8', '#f7e3c0'); x.fillRect(0, 0, 1500, 1000);
  x.fillStyle = '#fff6d8'; x.beginPath(); x.arc(1180, 480, 60, 0, 7); x.fill();
  for (const [y, tall, colour] of [[600, 90, '#8fa9b5'], [690, 70, '#6a8d7c'], [800, 50, '#3f6b45']]) { x.fillStyle = fade(y - tall, y + 260, colour, '#2f4f33'); x.beginPath(); x.moveTo(0, 1000); for (let i = 0; i <= 1500; i += 10) x.lineTo(i, y - tall * Math.sin(i / 210 + y) * 0.6 - tall * 0.3 * Math.sin(i / 90)); x.lineTo(1500, 1000); x.fill(); }
  x.save(); x.translate(560, 380);
  x.beginPath(); x.moveTo(-60, 210); x.bezierCurveTo(-260, 60, -210, -230, 0, -230); x.bezierCurveTo(210, -230, 260, 60, 60, 210); x.closePath(); x.clip();
  ['#c8372d', '#f2c14e', '#c8372d', '#f2e8d5', '#c8372d', '#f2c14e', '#c8372d'].forEach((s, i) => { x.fillStyle = s; x.fillRect(-230 + i * 66, -240, 67, 460); });
  const shade = x.createRadialGradient(70, -90, 30, 0, 0, 300); shade.addColorStop(0, '#fff5'); shade.addColorStop(1, '#0007'); x.fillStyle = shade; x.fillRect(-240, -240, 480, 460);
  x.restore();
  x.strokeStyle = '#4b3526'; x.lineWidth = 4; x.beginPath(); for (const s of [-1, 1]) { x.moveTo(560 + s * 56, 588); x.lineTo(560 + s * 34, 650); } x.stroke();
  x.fillStyle = '#7a5233'; x.fillRect(520, 650, 80, 54);
  await openFile(new File([await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 })], 'practice.jpg', { type: 'image/jpeg' }));
}
async function startLesson(id) {
  if (!photo) await practice();
  if (!photo) return;
  if (opt.mode !== 'mask') setMode('mask');
  lesson = null;
  opt.tool = 'move'; opt.result = 'overlay'; opt.action = 'add'; opt.range = 'colour'; // so that every first step is a real one
  cursor();
  if (!doc.active || active().ops.length || hasLook(active())) $('#new-mask').click();
  lesson = { ...LESSONS[id], i: 0, was: active() };
  refresh();
}
function endLesson() { lesson = null; $('#lesson').hidden = true; document.querySelector('.here')?.classList.remove('here'); }
function teach() {
  while (lesson.steps[lesson.i]?.done(active(), lesson.was)) { lesson.i++; lesson.was = active(); }
  const s = lesson.steps[lesson.i];
  document.querySelector('.here')?.classList.remove('here');
  if (s?.show) { const el = $(s.show); (el?.closest('.sliders label') ?? el)?.classList.add('here'); el?.closest('details')?.setAttribute('open', ''); el?.scrollIntoView({ block: 'nearest' }); }
  $('#lesson').hidden = false;
  $('#lesson h2').textContent = lesson.name;
  $('#lesson-step').textContent = s ? `Step ${lesson.i + 1} of ${lesson.steps.length}` : 'Done';
  $('#lesson-text').textContent = s ? s.text : lesson.end;
  $('#lesson-more').hidden = Boolean(s);
  $('#lesson-end').textContent = s ? 'Stop' : 'Close';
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
      refresh();
      toast(`Saved, ${weigh(blob.size)}.`, 'Show file', () => desktop.reveal(file));
    }
  } catch (e) { toast(`Export failed: ${e.message}`); } finally { button.disabled = false; }
}

// ---------- Reading pictures ----------
async function decode(file) {
  if (RAW.test(file.name)) return decodeRaw(file);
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
// ---------- Projects ----------
const dirty = () => Boolean(photo && (past.length || photo.recovered) && doc !== photo.exported);
const pngs = new WeakMap(); // pictures never change once made, so each is compressed only once
const toPng = image => { if (!pngs.has(image)) pngs.set(image, createImageBitmap(image).then(bitmap => inHelper('encode-worker.js', { bitmap, options: { type: 'image/png' } }, [bitmap]))); return pngs.get(image); };
async function freeze(source) {
  const pictures = new Map(), state = doc;
  const flat = flatten(state, (v, kind) => { if (kind === 'look') return lookOut(v); if (!pictures.has(v)) pictures.set(v, pictures.size); return pictures.get(v); });
  const head = { version: 1, photo: { file: photo.file, type: photo.type }, view: { result: opt.result, format: opt.format, quality: +$('#quality').value, limit: opt.limit }, doc: flat };
  const blobs = await Promise.all([...pictures.keys()].map(toPng));
  return { state, file: pack({ ...head, whole: Boolean(source) }, source ? [source, ...blobs] : blobs) };
}
async function saveProject(fresh) {
  if (!photo) return;
  const p = photo;
  try {
    await closeUps;
    const { state, file } = await freeze(await p.source), path = await desktop.saveProject(await file.arrayBuffer(), `${p.name}.photomini`, fresh);
    if (!path) return;
    if (photo === p) { p.exported = state; refresh(); }
    toast(`Project saved, ${weigh(file.size)}.`, 'Show file', () => desktop.reveal(path));
  } catch (e) { toast(`Could not save the project: ${e.message}`); }
}
// A copy of unsaved work, written a moment after each change, so a crash or power cut loses nothing.
let keepTimer;
function keepSoon() {
  clearTimeout(keepTimer);
  keepTimer = setTimeout(async () => {
    const p = photo;
    try {
      await closeUps;
      if (photo !== p || !dirty()) return;
      const { file } = await freeze(), first = !p.kept, source = first ? await (await p.source).arrayBuffer() : null, edits = await file.arrayBuffer();
      if (photo !== p || !dirty()) return;
      p.kept = true;
      await desktop.keep(source, edits);
    } catch (e) { p.kept = false; console.warn(`No crash copy: ${e.message}`); }
  }, 1200);
}
async function readProject({ head, blobs }) {
  const pictures = await Promise.all(blobs.map(b => createImageBitmap(b).catch(() => null)));
  return { doc: readDoc(head.doc, find(pictures)), view: readView(head.view) };
}
const photoOf = (blob, head) => new File([blob], String(head.photo?.file ?? 'photo').slice(0, 200), { type: String(head.photo?.type ?? '') });
async function openProject(file) {
  const { head, blobs } = await unpack(file);
  if (!blobs.length) throw new Error('it holds no photo');
  const { photo: p } = await load(photoOf(blobs[0], head)), { doc: d, view } = await readProject({ head, blobs: blobs.slice(1) });
  show(p, d, view);
}
async function bringBack({ photo: bytes, edits }) {
  await opened(async () => {
    const { head, blobs } = await unpack(new Blob([edits])), { photo: p } = await load(photoOf(new Blob([bytes]), head)), { doc: d, view } = await readProject({ head, blobs });
    p.recovered = true;
    show(p, d, view);
  }, 'your unsaved photo');
}

// ---------- Opening ----------
const RAW = /\.(cr2|cr3|nef|arw|dng|raf|orf|rw2|pef|srw)$/i;
async function decodeRaw(file) {
  const { default: LibRaw } = await import('../node_modules/libraw-wasm/dist/index.js'), raw = new LibRaw();
  try {
    await raw.open(new Uint8Array(await file.arrayBuffer()), { useCameraWb: true, outputBps: 8 });
    const { data, width, height } = await raw.imageData(), out = new ImageData(width, height), px = new Uint32Array(out.data.buffer);
    if (data.length < width * height * 3) throw new Error('This RAW file is incomplete');
    for (let i = 0, j = 0; i < px.length; i++, j += 3) px[i] = 0xff000000 | data[j + 2] << 16 | data[j + 1] << 8 | data[j];
    return await createImageBitmap(out);
  } finally { raw.dispose(); }
}
async function load(file) {
  const source = file.arrayBuffer().then(b => new Blob([b], { type: file.type })); // read now, so the photo stays safe if its file moves
  source.catch(() => {});
  let img = await decode(file);
  const from = `${img.width} × ${img.height}`, big = Math.max(img.width, img.height) > MAX;
  if (big) {
    const k = MAX / Math.max(img.width, img.height), full = img;
    img = await createImageBitmap(full, { resizeWidth: Math.max(1, Math.round(full.width * k)), resizeHeight: Math.max(1, Math.round(full.height * k)), resizeQuality: 'high' });
    full.close();
  }
  const proxyContext = scaled(img, PROXY);
  return { from: big ? from : null, photo: { img, w: img.width, h: img.height, file: file.name, name: file.name.replace(/\.[^.]+$/, '') || 'photo', type: /\.hei[cf]$/i.test(file.name) || RAW.test(file.name) ? 'image/heic' : file.type, bytes: file.size, source, proxyContext, proxy: proxyContext.canvas, small: scaled(img, 1024) } };
}
function show(p, d = FRESH, view = {}) {
  photo?.img.close();
  photo = p;
  doc = d; before = null; past = []; future = [];
  hover = live = pointer = wipe = null;
  $('#wipe').setAttribute('aria-pressed', false);
  Object.assign(opt, { mode: 'mask', tool: 'smart', result: 'overlay', format: null, limit: null, ratio: 'free', action: 'add', ...view });
  if (view.quality) { $('#quality').value = view.quality; $('#quality-out').textContent = view.quality; }
  cam = { s: 1, x: 0, y: 0 };
  refresh();
  readPhoto();
  showLooks();
}
let opening = false;
async function opened(action, name) {
  if (opening || drag || !(await desktop.confirmDiscard())) return;
  opening = true;
  $('#hint').textContent = 'Opening…';
  try { await action(); } catch (e) {
    console.warn(e);
    toast(/\.photomini$/i.test(name) ? `Could not open ${name}: ${e.message}.` : `Could not open ${name}. The file may be damaged or in a format PhotoMini does not read.`);
  } finally { opening = false; showHint(); }
}
export async function openFile(file) {
  if (!file) return;
  if (/\.cube$/i.test(file.name)) return addCube(file);
  if (/\.photostyle$/i.test(file.name)) return addStyle(file);
  await opened(async () => {
    if (/\.photomini$/i.test(file.name)) { await openProject(file); return desktop.opened(file); }
    const { photo: p, from } = await load(file);
    show(p);
    desktop.opened(null);
    if (from) toast(`This photo is ${from} px. PhotoMini works up to 8K, so it was scaled to ${p.w} × ${p.h}.`);
  }, file.name);
}

// ---------- Many photos ----------
let stopBatch = false;
async function editMany(files) {
  if (!photo || !files.length) return;
  await closeUps;
  const { style, left } = toStyle(doc, opt, photo.w, photo.h), { crop, size, longest } = doc, shape = crop && { x: (crop.x + crop.w / 2) / frame().w, y: (crop.y + crop.h / 2) / frame().h, ratio: crop.w / crop.h };
  if (!(await desktop.chooseFolder())) return;
  const box = $('#batch'), note = $('#batch-note'), failed = [], missing = new Set();
  let done = 0;
  stopBatch = false;
  $('#batch-stop').textContent = 'Stop';
  $('#batch-bar').max = files.length;
  box.showModal();
  const needsAI = JSON.stringify(style.masks.map(m => m.ops)).includes('"named":"subject');
  for (const [i, file] of files.entries()) {
    if (stopBatch) break;
    $('#batch-title').textContent = `Photo ${i + 1} of ${files.length}`;
    $('#batch-bar').value = i;
    note.textContent = file.name;
    let p;
    try {
      ({ photo: p } = await load(file));
      if (needsAI) { reading++; const bitmap = await createImageBitmap(p.proxy, { resizeWidth: 1024, resizeHeight: 1024, resizeQuality: 'medium' }); await ask('encode', { bitmap }, [bitmap]); }
      const { masks, back, missing: none } = await dress(style, p), F = { w: p.w, h: p.h };
      none.forEach(n => missing.add(n));
      const ready = size && { ...sizeById(size.id), ...size }, cut = ready ? (await framed(ready, p, F)).crop : shape && cropAround({ x: shape.x * p.w, y: shape.y * p.h }, shape.ratio, p.w, p.h);
      const blob = await makeFile({ p, d: { ...FRESH, masks, back, crop: cut, size, longest, active: Math.min(1, masks.length - 1) } });
      await desktop.saveInFolder(await blob.arrayBuffer(), `${p.name}-edited.${blob.type === 'image/jpeg' ? 'jpg' : blob.type.split('/')[1]}`);
      done++;
    } catch (e) { console.warn(e); failed.push(file.name); } finally { p?.img.close(); }
  }
  if (needsAI) readPhoto(); // the model must look at the photo on screen again
  $('#batch-bar').value = files.length;
  $('#batch-title').textContent = `${done} of ${files.length} photos saved`;
  note.textContent = [failed.length && `Not saved: ${failed.slice(0, 6).join(', ')}${failed.length > 6 ? ` and ${failed.length - 6} more` : ''}.`, missing.size && `Some photos had no ${[...missing].join(' or ')}, so that part was left out.`, left && 'Areas you picked by hand belong to the first photo, so they were left out.'].filter(Boolean).join(' ') || 'The first photo was not changed.';
  $('#batch-stop').textContent = 'Close';
  stopBatch = true;
  refresh();
}

// ---------- Choosing the best photos ----------
// It suggests what to keep and copies that; the photos themselves are never changed.
let culled = [], culling = false, stopCull = false;
// The earliest date near the start of a file is when the photo was taken. Later ones are from editing.
async function takenAt(file) {
  const dates = new TextDecoder('latin1').decode(await file.slice(0, 262_144).arrayBuffer()).match(/(?:19|20)\d\d:[01]\d:[0-3]\d [0-2]\d:[0-5]\d:[0-5]\d/g);
  return dates ? Date.parse(`${dates.sort()[0].replace(/^(....):(..):(..) /, '$1-$2-$3T')}Z`) / 1000 || null : null;
}
function cullCount() { const n = culled.filter(c => c.keep).length; $('#cull-count').textContent = `Keeping ${n} of ${culled.length}`; $('#cull-copy').disabled = !n; }
async function cullPhotos(files) {
  if (!files.length || culling) return;
  const box = $('#cull'), bar = $('#cull-bar'), note = $('#cull-note'), list = $('#cull-list'), unread = [];
  const working = on => { bar.hidden = !on; list.hidden = $('#cull-count').hidden = $('#cull-copy').hidden = on; $('#cull-close').textContent = on ? 'Stop' : 'Close'; culling = on; };
  culled = []; stopCull = false; bar.max = files.length;
  working(true);
  $('#cull-title').textContent = `Looking at ${files.length} photos`;
  box.showModal();
  for (const [i, file] of files.entries()) {
    if (stopCull) break;
    bar.value = i; note.textContent = file.name;
    let img;
    try {
      img = await decode(file);
      const { canvas: c } = scaled(img, 640), rgba = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      culled.push({ file, thumb: await new Promise(done => scaled(img, 480).canvas.toBlob(done, 'image/jpeg', 0.8)), ...C.look(rgba, c.width, c.height), time: await takenAt(file) });
    } catch (e) { console.warn(e); unread.push(file.name); } finally { img?.close(); }
  }
  working(false);
  if (stopCull) return box.close();
  culled.sort((a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true }));
  if (culled.every(c => c.time != null)) culled.sort((a, b) => a.time - b.time);
  const groups = C.group(culled).map(g => { const shots = g.map(i => culled[i]), { keep, notes } = C.choose(shots); shots.forEach((c, i) => { c.keep = i === keep; c.note = notes[i]; }); return shots; });
  const row = (title, shots) => {
    const h = document.createElement('h3'), grid = document.createElement('div');
    h.textContent = title;
    grid.append(...shots.map(c => {
      const b = document.createElement('button'), word = document.createElement('span'), why = document.createElement('small'), picture = new Image();
      picture.src = URL.createObjectURL(c.thumb); picture.alt = '';
      const draw = () => { b.setAttribute('aria-pressed', c.keep); word.textContent = c.keep ? '✓ Keep' : 'Leave out'; };
      b.title = c.file.name; b.setAttribute('aria-label', `${c.file.name} ${c.note}`); why.textContent = c.note;
      b.append(picture, word, why); draw();
      b.onclick = () => { c.keep = !c.keep; draw(); cullCount(); };
      return b;
    }));
    return [h, grid];
  };
  const many = groups.filter(g => g.length > 1), alone = groups.filter(g => g.length === 1).flat();
  list.replaceChildren(...many.flatMap(g => row(`${g.length} shots of one scene`, g)), ...(alone.length ? row(many.length ? 'On their own' : 'No photos of the same scene', alone) : []));
  $('#cull-title').textContent = 'Choose the best photos';
  note.textContent = `Click a photo to keep it or leave it out. Your photos stay where they are; the kept ones are copied.${unread.length ? ` Could not read: ${unread.slice(0, 6).join(', ')}${unread.length > 6 ? ` and ${unread.length - 6} more` : ''}.` : ''}`;
  cullCount();
}
async function copyKept() {
  const kept = culled.filter(c => c.keep), failed = [];
  if (!(await desktop.chooseFolder())) return;
  $('#cull-copy').disabled = true;
  let first;
  for (const { file } of kept) try { const to = await desktop.saveInFolder(await file.arrayBuffer(), file.name); first ??= to; } catch (e) { console.warn(e); failed.push(file.name); }
  $('#cull').close();
  const text = `${kept.length - failed.length} of ${kept.length} photos copied.${failed.length ? ` Not copied: ${failed.slice(0, 6).join(', ')}${failed.length > 6 ? ` and ${failed.length - 6} more` : ''}.` : ''}`;
  if (first) toast(text, 'Show files', () => desktop.reveal(first)); else toast(text);
}

// ---------- Controls ----------
const persist = () => localStorage.setItem('settings', JSON.stringify({ ...saved, theme: opt.theme, device: opt.device }));
function choice(name, value) {
  opt[name] = value;
  hover = null;
  if (name === 'theme' || name === 'device') persist();
  if (name === 'theme') { refresh(); const css = getComputedStyle(document.documentElement); return desktop.setTitlebar(css.getPropertyValue('--panel'), css.getPropertyValue('--text')); }
  if (name === 'device') { press(); return startAI(); }
  if (name === 'ratio') { const { w, h } = frame(), shape = shapeOf(value); return commit({ size: null, ...(shape && { crop: centredCrop(w, h, shape) }) }); }
  if (name === 'result' && value === 'picture' && !doc.back.picture) pickPicture('back');
  refresh();
  if (name === 'reach' && pointer) lookAt(pointer);
}
function setMode(mode) { opt.mode = mode; hover = null; cam = { ...cam, fitted: true }; cursor(); refresh(); }
function setTool(tool) {
  if (opt.mode !== 'mask') return;
  if (picking) pickWhite(false);
  opt.tool = tool;
  hover = null;
  cursor();
  refresh();
  if (tool === 'lamp' && !photo.depthNow) busy('Measuring distance…', depthOf()).catch(e => toast(e.message)); // ready before the first press
}

document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mode) setMode(b.dataset.mode);
  if (b.dataset.tool) setTool(b.dataset.tool);
  if (b.dataset.long) commit({ longest: +b.dataset.long, size: null });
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
on('#match', 'click', () => pickPicture('match'));
on('#add-lut', 'click', () => $('#lut').click());
on('#lut', 'change', e => { addCube(e.target.files[0]); e.target.value = ''; });
let purpose = 'blend'; // what the next chosen picture is for
function pickPicture(why) { purpose = why; $('#picture').click(); }
on('#add-picture', 'click', () => pickPicture('blend'));
on('#choose-back', 'click', () => pickPicture('back'));
on('#remove-picture', 'click', () => commit(edit({ picture: null })));
on('#picture', 'change', async e => {
  const p = photo, why = purpose, file = e.target.files[0];
  if (why === 'match') { e.target.value = ''; return file && matchPhoto(file); }
  const picture = await openPicture(file);
  e.target.value = '';
  if (!picture || photo !== p) return;
  if (why === 'double' || why === 'sticker') return applyStyle(why, picture);
  if (why === 'back') { opt.result = 'picture'; return commit({ back: { ...doc.back, picture } }); }
  if (opt.result === 'overlay') opt.result = 'photo';
  commit(edit({ picture }));
});
for (const b of document.querySelectorAll('[data-style]')) b.onclick = () => {
  $('#styles').hidePopover();
  if (['double', 'sticker', 'match'].includes(b.dataset.style)) pickPicture(b.dataset.style); else applyStyle(b.dataset.style);
};
on('#find', 'toggle', e => { if (e.newState === 'open') showIdeas(); else { hover = null; draw(); } });
on('#behind', 'click', () => addFound('subjects', 'sub'));
for (const b of document.querySelectorAll('[data-combine]')) b.onclick = () => {
  $('#combine').hidePopover();
  const other = doc.masks[$('#other').value];
  if (doc.active && other) addOps({ kind: 'group', mode: b.dataset.combine, ops: other.ops, soften: other.soften, grow: other.grow });
};
for (const b of $('#bands').children) b.onclick = async () => {
  const of = opt.range, p = photo;
  try { if (of === 'depth') await busy('Measuring distance…', depthOf()); } catch (e) { return toast(e.message); }
  if (photo === p) addOps({ ...rangeOp(of, ...b.dataset.band.split(',').map(Number)), mode: opt.action });
};
for (const id of ['#from', '#to']) {
  const between = () => { const [a, b] = [$('#from').value / 100, $('#to').value / 100]; return [Math.min(a, b), Math.max(a, b)]; };
  const last = () => active().ops.findLastIndex(o => o.range?.of === opt.range);
  on(id, 'input', () => { const i = last(); if (i >= 0 && levels(opt.range)) preview(edit({ ops: active().ops.with(i, { ...rangeOp(opt.range, ...between(), active().ops[i].range.soft), mode: active().ops[i].mode }) })); });
  on(id, 'change', async () => {
    if (before) return commit({});
    try { if (opt.range === 'depth') await busy('Measuring distance…', depthOf()); } catch (e) { return toast(e.message); }
    addOps({ ...rangeOp(opt.range, ...between()), mode: opt.action });
  });
}
for (const name of Object.keys(HUES)) { const b = document.createElement('button'); b.dataset.value = name; b.title = b.ariaLabel = name[0].toUpperCase() + name.slice(1); b.style.setProperty('--dot', `hsl(${HUES[name]} 80% 55%)`); $('#hues').append(b); }
for (const el of document.querySelectorAll('[data-mix]')) {
  const change = v => {
    if (opt.result === 'overlay') { opt.result = 'photo'; press(); }
    const mixer = { ...active().mixer, [opt.mix]: (active().mixer?.[opt.mix] ?? [0, 0, 0]).with(+el.dataset.mix, v) };
    if (mixer[opt.mix].every(n => !n)) delete mixer[opt.mix];
    preview(edit({ mixer: Object.keys(mixer).length ? mixer : null }));
  };
  el.oninput = () => change(+el.value);
  el.onchange = () => { change(+el.value); commit({}); };
  el.ondblclick = () => { change(0); commit({}); };
}
on('#reset-curve', 'click', () => setCurve(LINE, true));
on('#look-group', 'change', () => { if (photo) showLooks(); });
on('#save-style', 'click', saveStyle);
on('#open-style', 'click', () => $('#style-file').click());
on('#style-file', 'change', e => { if (e.target.files[0]) addStyle(e.target.files[0]); e.target.value = ''; });
on('#save-project', 'click', () => { $('#more').hidePopover(); saveProject(); });
on('#copy', 'click', () => { $('#more').hidePopover(); copyPicture(); });
on('#moving-open', 'click', () => { $('#more').hidePopover(); openMoving(); });
on('#moving', 'close', () => { stopFilming = true; scene?.close(); scene = null; });
on('#moving', 'cancel', e => { if (filming) { e.preventDefault(); stopFilming = true; } });
on('#close-moving', 'click', () => { if (filming) stopFilming = true; else $('#moving').close(); });
on('#save-moving', 'click', saveMoving);
for (const b of document.querySelectorAll('#moving [data-move]')) b.onclick = () => { move.kind = b.dataset.move; showMoving(); };
for (const b of document.querySelectorAll('#moving [data-seconds]')) b.onclick = () => { move.seconds = +b.dataset.seconds; showMoving(); };
on('#print-sheet', 'click', openSheet);
on('#paper', 'change', drawSheet);
on('#save-sheet', 'click', saveSheet);
on('#close-sheet', 'click', () => $('#sheet').close());
on('#lesson-end', 'click', endLesson);
on('#lesson-more', 'click', () => { endLesson(); $('#lessons').showPopover(); });
on('#teach', 'click', () => { $('#more').hidePopover(); $('#lessons').showPopover(); });
on('#teach2', 'click', () => $('#lessons').showPopover());
on('#many', 'click', () => { $('#more').hidePopover(); $('#files').click(); });
on('#files', 'change', e => { const files = [...e.target.files]; e.target.value = ''; editMany(files); });
on('#cull-open', 'click', () => { $('#more').hidePopover(); $('#cull-files').click(); });
on('#cull-open2', 'click', () => $('#cull-files').click());
on('#cull-files', 'change', e => { const files = [...e.target.files]; e.target.value = ''; cullPhotos(files); });
on('#cull-copy', 'click', copyKept);
on('#cull-close', 'click', () => { if (culling) stopCull = true; else $('#cull').close(); });
on('#cull', 'cancel', e => { if (culling) { e.preventDefault(); stopCull = true; } });
on('#cull', 'close', () => { for (const i of document.querySelectorAll('#cull-list img')) URL.revokeObjectURL(i.src); culled = []; $('#cull-list').replaceChildren(); });
on('#batch-stop', 'click', () => { if (stopBatch) $('#batch').close(); else { stopBatch = true; $('#batch-stop').textContent = 'Stopping…'; } });
on('#batch', 'cancel', e => { if (!stopBatch) { e.preventDefault(); stopBatch = true; } });
for (const el of document.querySelectorAll('[data-back]')) {
  const change = () => preview({ back: { ...doc.back, [el.dataset.back]: el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value } });
  el.addEventListener('input', change);
  el.addEventListener('change', () => { change(); commit({}); });
}
for (const el of document.querySelectorAll('[data-level]')) {
  const change = v => preview({ level: { ...doc.level, [el.dataset.level]: v } });
  el.oninput = () => change(+el.value);
  el.onchange = () => { change(+el.value); commit({}); };
  el.ondblclick = () => { change(0); commit({}); };
}
// Turning and flipping act on what is on screen, so the crop moves along with the picture.
function turn(n) {
  const { w, h } = frame(), c = doc.crop, one = r => ({ x: h - r.y - r.h, y: r.x, w: r.h, h: r.w }), back = r => ({ x: r.y, y: w - r.x - r.w, w: r.h, h: r.w });
  commit({ level: { ...doc.level, turn: (doc.level.turn + n) % 4 }, crop: c && (n === 1 ? one(c) : back(c)), size: null });
}
on('#turn-right', 'click', () => turn(1));
on('#turn-left', 'click', () => turn(3));
on('#flip', 'click', () => { const { w } = frame(), c = doc.crop, l = doc.level; commit({ level: { ...l, flip: !l.flip, angle: -l.angle, turn: (4 - l.turn) % 4 }, crop: c && { ...c, x: w - c.x - c.w } }); });
on('#ready', 'change', e => pickSize(e.target.value));
on('#limit', 'change', e => { const v = Math.round(+e.target.value); opt.limit = v >= 5 ? Math.min(100_000, v) : null; e.target.blur(); if (opt.limit && format() === 'png') opt.format = 'jpeg'; refresh(); });
on('#compare', 'pointerdown', () => compare(true));
for (const type of ['pointerup', 'pointerleave', 'pointercancel']) on('#compare', type, () => compare(false));
on('#copy-look', 'click', () => { copied = Object.fromEntries(LOOK_KEYS.map(k => [k, active()[k]])); $('#paste-look').disabled = false; toast('Copied this look. Select another mask, then paste it.'); });
on('#paste-look', 'click', () => { if (photo && copied) { showLight(copied); showLooks(); } });
on('#reset-light', 'click', () => { if (photo) showLight(Object.fromEntries(LIGHT.map(k => [k, EMPTY[k]]))); });
on('#auto-light', 'click', () => {
  if (!photo) return;
  const c = canvas(LOGITS, LOGITS).getContext('2d', { willReadFrequently: true });
  c.drawImage(photo.small.canvas, 0, 0, LOGITS, LOGITS);
  const auto = autoTone(c.getImageData(0, 0, LOGITS, LOGITS).data, doc.active ? i => coverage[i * 4 + 3] / 255 : null);
  if (!auto) return toast('This mask is empty. Mark an area first.');
  showLight({ ...auto, exposure: 0 });
});
on('#best', 'click', () => { if (photo) makeBest(); });
on('#pick-white', 'click', () => { if (!photo || opt.mode !== 'mask') return; pickWhite(!picking); if (picking) toast('Click something in the photo that should be grey or white.'); });
on('#light', 'toggle', levelsSoon);
on('#wipe', 'click', () => { wipe = wipe === null ? 0.5 : null; hover = null; $('#wipe').setAttribute('aria-pressed', wipe !== null); draw(); });
on('#zoom-in', 'click', () => zoomBy(1.25));
on('#zoom-out', 'click', () => zoomBy(0.8));
on('#zoom', 'click', () => zoomBy(1 / cam.s));
on('#fit', 'click', fit);
on('#history', 'beforetoggle', e => { if (e.newState === 'open') setTimeout(showHistory); });
on('#erase-mask', 'click', () => { const { ops, soften, grow } = active(); closeUps = closeUps.then(() => erase([{ kind: 'group', mode: 'add', ops, soften, grow }])); });
on('#undo', 'click', undo);
on('#redo', 'click', redo);
on('#invert', 'click', () => addOps({ kind: 'invert' }));
on('#clear', 'click', () => commit(edit({ ops: [] }, target())));
on('#uncrop', 'click', () => { opt.ratio = 'free'; commit({ crop: null, size: null, level: LEVEL }); });
on('#unsize', 'click', () => commit({ longest: null, size: null }));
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
  if (v >= 1) commit({ size: null, longest: Math.min(MAX, Math.max(1, Math.round(v * Math.max(c.w, c.h) / c[side]))) }); else showNumbers();
});
for (const id of ['#size', '#softness', '#strength']) on(id, 'input', draw);
on('#quality', 'input', e => { $('#quality-out').textContent = e.target.value; weighSoon(); });

const KEYS = { m: 'move', i: 'lamp', x: 'erase', v: 'smart', b: 'brush', l: 'lasso', r: 'shape', c: 'colour', g: 'linear', o: 'radial', y: 'ray', t: 'text', h: 'edges', j: 'heal' };
const COMMANDS = { open: pickFile, export: exportFile, save: () => saveProject(), saveAs: () => saveProject(true), many: () => { if (photo) $('#files').click(); }, undo, redo };
addEventListener('keydown', e => {
  if (e.target.matches('input[type=number], input[type=text]')) return;
  const k = e.key.toLowerCase();
  if (e.metaKey || e.ctrlKey) {
    const command = { o: 'open', e: 'export', s: e.shiftKey ? 'saveAs' : 'save', z: e.shiftKey ? 'redo' : 'undo', y: 'redo' }[k];
    if (command) { e.preventDefault(); if (!e.repeat || /do$/.test(command)) COMMANDS[command](); }
    if (k === '0') { e.preventDefault(); fit(); }
    if (['+', '=', '-'].includes(k)) { e.preventDefault(); zoomBy(k === '-' ? 0.8 : 1.25); }
    return;
  }
  if (!photo || e.target.matches('select')) return;
  if (KEYS[k]) setTool(KEYS[k]);
  if (k === 'escape' && picking) pickWhite(false);
  if (k === '\\') compare(true);
  if (k === '[' || k === ']') { $('#size').value = +$('#size').value + (k === ']' ? 4 : -4); draw(); }
  if (k === ' ' && !e.target.closest('button, input')) { e.preventDefault(); spaceDown = true; cursor(); }
  if (wipe !== null && /^arrow(left|right)$/.test(k) && !e.target.matches('input')) { wipe = Math.min(1, Math.max(0, wipe + (k === 'arrowleft' ? -0.02 : 0.02))); draw(); }
});
addEventListener('keyup', e => { if (e.key === '\\') compare(false); if (e.key === ' ') { spaceDown = false; cursor(); } });
addEventListener('blur', () => compare(false)); // the key release goes to another window
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drop'); openFile(e.dataTransfer.files[0]); });
addEventListener('copy', e => { if (!photo || String(getSelection()) || e.target.matches?.('input')) return; e.preventDefault(); copyPicture(); });
addEventListener('paste', e => openFile([...e.clipboardData.files].find(f => f.type.startsWith('image/'))));
desktop.onOpen(({ name, bytes }) => openFile(new File([bytes], name)));

// ---------- Updates ----------
desktop.onMenu(name => COMMANDS[name]?.());
desktop.onUpdate(({ version, notes }) => {
  $('#update').innerHTML = 'Update<span></span>';
  $('#update span').textContent = ` to ${version}`;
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
showStyles();
const kept = await desktop.kept();
if (kept) toast('PhotoMini closed before your last photo was saved.', 'Bring it back', () => bringBack(kept), () => desktop.forget());
desktop.ready();
startAI();
