// Project files, the crash copy and shared styles. Everything read back is checked field by field, because a file
// can come from anyone. No DOM, so it also runs in Node tests.
import { HUES, LIGHT, NEUTRAL } from './looks.mjs';
import { LEVEL } from './warp.mjs';

export const EMPTY = { ...NEUTRAL, ops: [], soften: 0, grow: 0, layer: null };
export const BACK = { colour: '#f4f4f2', colour2: '#8fa9bd', amount: 35, picture: null, shadow: 0, clean: true };
export const FRESH = { masks: [EMPTY, EMPTY], active: 0, crop: null, longest: null, size: null, heals: [], level: LEVEL, back: BACK };
export const RESULTS = ['overlay', 'photo', 'cutout', 'colour', 'gradient', 'picture', 'blur', 'mask'];
export const NAMES = ['subject', 'subjects', 'background', 'person', 'face', 'hair', 'skin', 'clothes', 'sky'];

// ---------- The file: a marker, the length of the JSON, the JSON, then every picture in order ----------
const MARK = 'PHOTOMINI1\n';
export function pack(head, blobs) {
  const json = new TextEncoder().encode(JSON.stringify({ ...head, blobs: blobs.map(b => ({ size: b.size, type: b.type })) }));
  return new Blob([MARK, new Uint8Array(new Uint32Array([json.length]).buffer), json, ...blobs]);
}
export async function unpack(file) {
  const bad = () => new Error('it is not a complete PhotoMini file'), at = MARK.length;
  if (file.size < at + 4 || await file.slice(0, at).text() !== MARK) throw bad();
  const length = new DataView(await file.slice(at, at + 4).arrayBuffer()).getUint32(0, true);
  let head, place = at + 4 + length;
  try { head = JSON.parse(await file.slice(at + 4, place).text()); } catch { throw bad(); }
  if (!Array.isArray(head?.blobs)) throw bad();
  const blobs = head.blobs.map(({ size, type }) => {
    if (!Number.isInteger(size) || size < 0) throw bad();
    return file.slice(place, place += size, String(type));
  });
  if (place !== file.size) throw bad();
  return { head, blobs };
}

// ---------- Out: pictures become numbers that point into the file ----------
const PICTURES = ['image', 'hole', 'picture'];
export function flatten(value, keep) {
  if (Array.isArray(value)) return value.map(v => flatten(v, keep));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v && (PICTURES.includes(k) || k === 'look') ? keep(v, k) : flatten(v, keep)]));
}

// ---------- In ----------
const LIMIT = 1e6;
const num = (v, low, high, other) => (Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : other);
const oneOf = (v, list, other) => (list.includes(v) ? v : other);
const colour = (v, other) => (/^#[0-9a-f]{6}$/i.test(v) ? v : other);
const point = p => ({ x: num(p?.x, -LIMIT, LIMIT, 0), y: num(p?.y, -LIMIT, LIMIT, 0) });
const area = r => ({ x: num(r?.x, -LIMIT, LIMIT, 0), y: num(r?.y, -LIMIT, LIMIT, 0), w: num(r?.w, 0, LIMIT, 1), h: num(r?.h, 0, LIMIT, 1) });
const list = (v, most) => (Array.isArray(v) ? v.slice(0, most) : []);
const RANGE = { brightness: [-100, 100], grain: [0, 100], lookAmount: [0, 100], pictureAmount: [0, 100], wash: [0, 100], solid: [0, 100], blur: [0, 100], bokeh: [0, 100], hue: [-180, 180] };
const BLENDS = ['screen', 'source-over', 'multiply', 'overlay', 'soft-light', 'luminosity', 'color'];

// `find` turns a saved picture or filter back into the real one. It may return nothing.
export function readLook(raw, find) {
  const m = { ...NEUTRAL };
  for (const [key, usual] of Object.entries(NEUTRAL)) if (typeof usual === 'number') m[key] = num(raw?.[key], ...(RANGE[key] ?? RANGE.brightness), usual);
  m.washColour = colour(raw?.washColour, NEUTRAL.washColour);
  m.solidColour = colour(raw?.solidColour, NEUTRAL.solidColour);
  m.blend = oneOf(raw?.blend, BLENDS, NEUTRAL.blend);
  m.place = oneOf(raw?.place, ['cover', 'box'], NEUTRAL.place);
  m.picture = (raw?.picture != null && find('picture', raw.picture)) || null;
  m.look = (raw?.look != null && find('look', raw.look)) || null;
  if (raw?.curves && typeof raw.curves === 'object') {
    const curves = {};
    for (const name of ['all', 'red', 'green', 'blue']) {
      const points = list(raw.curves[name], 16).filter(p => Array.isArray(p)).map(p => [num(p[0], 0, 1, 0), num(p[1], 0, 1, 0)]);
      if (points.length > 1) curves[name] = points;
    }
    if (Object.keys(curves).length) m.curves = curves;
  }
  if (raw?.mixer && typeof raw.mixer === 'object') {
    const mixer = {};
    for (const name of Object.keys(HUES)) if (Array.isArray(raw.mixer[name])) mixer[name] = [0, 1, 2].map(i => num(raw.mixer[name][i], -100, 100, 0));
    if (Object.keys(mixer).length) m.mixer = mixer;
  }
  return m;
}
function readOp(raw, find, deep = 0) {
  const mode = oneOf(raw?.mode, ['add', 'sub', 'and'], 'add'), ends = () => ({ a: point(raw.a), b: point(raw.b) });
  switch (raw?.kind) {
    case 'invert': return { kind: 'invert' };
    case 'bitmap': case 'patch': {
      const image = find('image', raw.image), hole = raw.kind === 'patch' ? find('image', raw.hole) : null;
      if (!image || (raw.kind === 'patch' && !hole)) return null;
      if (raw.kind === 'patch') return { kind: 'patch', image, hole, ...area(raw) };
      return {
        kind: 'bitmap', mode, image, ...area(raw), outside: raw.outside === true,
        ...(NAMES.includes(raw.named) && { named: raw.named }),
        ...(raw.range && { range: { of: oneOf(raw.range.of, ['light', 'depth'], 'light'), from: num(raw.range.from, 0, 1, 0), to: num(raw.range.to, 0, 1, 1), soft: num(raw.range.soft, 0.01, 1, 0.07) } }),
      };
    }
    case 'find': return NAMES.includes(raw.named) ? { kind: 'find', mode, named: raw.named, outside: raw.outside === true } : null;
    case 'range': return { kind: 'range', mode, of: oneOf(raw.of, ['light', 'depth'], 'light'), from: num(raw.from, 0, 1, 0), to: num(raw.to, 0, 1, 1), soft: num(raw.soft, 0.01, 1, 0.07) };
    case 'lamp': {
      const image = raw.image == null ? null : find('image', raw.image);
      return raw.image != null && !image ? null : { kind: 'lamp', mode, ...ends(), near: num(raw.near, 0, 1.5, 0.6), ...(image && { image }) };
    }
    case 'stroke': case 'path': {
      const pts = list(raw.pts, 50_000).map(point);
      if (!pts.length) return null;
      return raw.kind === 'path' ? { kind: 'path', mode, pts } : { kind: 'stroke', mode, pts, r: num(raw.r, 0, LIMIT, 10), soft: num(raw.soft, 0, 1, 0.3), strength: num(raw.strength, 0, 1, 1) };
    }
    case 'shape': return { kind: 'shape', mode, ...ends(), shape: oneOf(raw.shape, ['rect', 'ellipse'], 'rect') };
    case 'text': return { kind: 'text', mode, ...ends(), text: String(raw.text ?? '').slice(0, 60), stacked: raw.stacked === true };
    case 'linear': case 'ray': return { kind: raw.kind, mode, ...ends() };
    case 'radial': return { kind: 'radial', mode, ...ends(), soft: num(raw.soft, 0, 1, 0.7) };
    case 'group': return deep > 8 ? null : { kind: 'group', mode, ...(NAMES.includes(raw.named) && { named: raw.named }), ...(raw.outside === true && { outside: true }), ops: list(raw.ops, 2000).map(o => readOp(o, find, deep + 1)).filter(Boolean), soften: num(raw.soften, 0, 100, 0), grow: num(raw.grow, -50, 50, 0) };
    default: return null;
  }
}
const readMask = (raw, find) => ({ ...readLook(raw, find), ops: list(raw?.ops, 5000).map(o => readOp(o, find)).filter(Boolean), soften: num(raw?.soften, 0, 100, 0), grow: num(raw?.grow, -50, 50, 0), layer: oneOf(raw?.layer, ['front', 'effect'], null) });

export function readDoc(raw, find) {
  const masks = list(raw?.masks, 200).map(m => readMask(m, find)), g = raw?.level, back = raw?.back;
  if (!masks.length) masks.push(EMPTY);
  masks[0].ops = [];
  const crop = raw?.crop ? area(raw.crop) : null;
  return {
    masks, active: Math.round(num(raw?.active, 0, masks.length - 1, 0)),
    crop: crop && crop.w >= 1 && crop.h >= 1 ? crop : null,
    longest: raw?.longest == null ? null : Math.round(num(raw.longest, 1, 8192, 8192)),
    size: raw?.size ? { id: /^[a-z0-9-]{1,30}$/.test(raw.size.id) ? raw.size.id : null, w: Math.round(num(raw.size.w, 1, 8192, 1080)), h: Math.round(num(raw.size.h, 1, 8192, 1080)) } : null,
    heals: list(raw?.heals, 5000).map(h => ({ image: find('image', h?.image), ...area(h), ...(h?.object === true && { object: true }) })).filter(h => h.image),
    level: { angle: num(g?.angle, -45, 45, 0), vertical: num(g?.vertical, -100, 100, 0), horizontal: num(g?.horizontal, -100, 100, 0), turn: Math.round(num(g?.turn, 0, 3, 0)), flip: g?.flip === true },
    back: { colour: colour(back?.colour, BACK.colour), colour2: colour(back?.colour2, BACK.colour2), amount: num(back?.amount, 0, 100, BACK.amount), picture: (back?.picture != null && find('picture', back.picture)) || null, shadow: num(back?.shadow, 0, 100, 0), clean: back?.clean !== false },
  };
}
export const readStyle = (raw, find) => ({ ...readDoc({ masks: raw?.masks, back: raw?.back }, find), result: readView(raw).result });
export const readView = v => ({
  result: oneOf(v?.result, RESULTS, 'overlay'), format: oneOf(v?.format, ['jpeg', 'webp', 'png'], null),
  quality: Math.round(num(v?.quality, 5, 100, 82)), limit: v?.limit == null ? null : Math.round(num(v.limit, 5, 100_000, 200)),
});

// ---------- Styles: the look of a photo without the photo, so it fits any other one ----------
// Places become fractions of the picture. Areas found by name are found again; hand-picked areas cannot travel.
export function toStyle(doc, view, w, h) {
  let left = 0;
  const p = q => ({ x: q.x / w, y: q.y / h }), long = Math.max(w, h);
  const shrink = op => {
    if (op.range) return { kind: 'range', mode: op.mode, ...op.range };
    if (op.named) return { kind: 'find', mode: op.mode, named: op.named, outside: op.outside };
    if (op.kind === 'bitmap' || op.kind === 'patch') { left++; return null; }
    if (op.kind === 'group') return { ...op, ops: op.ops.map(shrink).filter(Boolean) };
    const out = { ...op };
    delete out.image; // a lamp works out its light again for the next photo
    if (op.a) { out.a = p(op.a); out.b = p(op.b); }
    if (op.pts) out.pts = op.pts.map(p);
    if (op.r) out.r = op.r / long;
    return out;
  };
  // A mask that loses every area would colour the whole photo, so it is left out.
  const masks = doc.masks.map(m => ({ ...m, ops: m.ops.map(shrink).filter(Boolean) })).filter((m, i) => !i || (m.ops.length && m.ops.some(o => o.kind !== 'invert')));
  return { style: { masks, back: doc.back, result: view.result }, left };
}
export function fromStyle(op, w, h) {
  const p = q => ({ x: q.x * w, y: q.y * h }), out = { ...op };
  if (op.a) { out.a = p(op.a); out.b = p(op.b); }
  if (op.pts) out.pts = op.pts.map(p);
  if (op.r) out.r = op.r * Math.max(w, h);
  if (op.ops) out.ops = op.ops.map(o => fromStyle(o, w, h));
  return out;
}

// ---------- History: says in a few words what changed between two steps ----------
const WORDS = {
  exposure: 'Exposure', dehaze: 'Dehaze', texture: 'Texture', grain: 'Grain',
  brightness: 'Brightness', contrast: 'Contrast', highlights: 'Highlights', shadows: 'Shadows', saturation: 'Saturation', vibrance: 'Vibrance', hue: 'Hue', warmth: 'Warmth', tint: 'Tint', sharpness: 'Sharpness', blur: 'Blur', bokeh: 'Bokeh',
  wash: 'Colour film', washColour: 'Film colour', solid: 'Solid colour', solidColour: 'Solid colour', curves: 'Curves', mixer: 'Colour mixer', lookAmount: 'Filter strength', pictureAmount: 'Second photo strength', blend: 'Blend', soften: 'Soften edge', grow: 'Grow edge',
};
const DRAWN = { stroke: 'Brush', path: 'Lasso', shape: 'Shape', text: 'Text', linear: 'Linear mask', radial: 'Radial mask', ray: 'Ray', lamp: 'Light', patch: 'Hair and soft edges', invert: 'Invert', group: 'Combined masks' };
export function describe(from, to) {
  if (from.heals !== to.heals) return to.heals.at(-1)?.object ? 'Erased an object' : 'Healed a spot';
  if (from.level !== to.level) return from.masks !== to.masks ? 'Make it best' : 'Straighten and turn';
  if (from.crop !== to.crop) return to.crop ? 'Crop' : 'Reset crop';
  if (from.longest !== to.longest || from.size !== to.size) return 'Size';
  if (from.back !== to.back) return 'Background';
  if (to.masks.length < from.masks.length) return 'Removed a mask';
  const changed = to.masks.map((m, i) => i).filter(i => to.masks[i] !== from.masks[i]), i = changed[0], m = to.masks[i], was = from.masks[i] ?? EMPTY;
  if (!m) return 'No change';
  if (changed.length > 1) return 'Style';
  const where = i ? ` on mask ${i}` : '', key = Object.keys(m).find(k => k !== 'ops' && m[k] !== was[k]);
  if (m.ops !== was.ops && m.ops.length) {
    const last = m.ops.at(-1);
    if (last.kind === 'lamp') return m.ops.length > was.ops.length ? 'Light' : 'Moved the light';
    if (key && !was.ops.length) return 'Style';
    if (m.ops.length === was.ops.length) return `Adjusted mask ${i}`;
    if (m.ops.length < was.ops.length) return `Changed mask ${i}`;
    if (last.named) return `${last.mode === 'sub' ? 'Behind' : 'Found'} ${last.named}`;
    return (last.range ? (last.range.of === 'depth' ? 'Masked by distance' : 'Masked by light') : DRAWN[last.kind] ?? 'Smart mask') + (i > 1 ? where : '');
  }
  if (m.ops !== was.ops && was.ops.length) return `Cleared mask ${i}`;
  // Several sliders at once come from Auto, Reset or a pasted look.
  if (LIGHT.filter(k => m[k] !== was[k]).length > 1) return (LIGHT.every(k => m[k] === EMPTY[k]) ? 'Reset light and colour' : 'Light and colour') + where;
  if (key === 'look') return (m.look ? `Filter ${m.look.name ?? ''}`.trim() : 'No filter') + where;
  if (key === 'picture') return (m.picture ? 'Second photo' : 'Removed second photo') + where;
  if (!key) return `New mask ${i}`;
  return `${WORDS[key] ?? 'Change'}${typeof m[key] === 'number' ? ` ${m[key]}` : ''}${where}`;
}
