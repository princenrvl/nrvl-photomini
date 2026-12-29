// Draws colour adjustments through a mask, on the GPU when there is one and in plain JavaScript otherwise.
import { GRID, bake, changesColour, sample } from './looks.mjs';

const TILE = 4096; // large exports go through in pieces, so graphics memory stays small
const VERTEX = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = vec2(p.x + 1., 1. - p.y) / 2.; gl_Position = vec4(p, 0, 1); }`;
const FRAGMENT = `#version 300 es
precision highp float; precision highp sampler3D;
uniform sampler2D photo, mask, soft; uniform sampler3D table; uniform float sharp, coloured;
in vec2 uv; out vec4 result;
void main() {
  vec4 p = texture(photo, uv), s = texture(soft, uv);
  if (p.a == 0.) { result = vec4(0); return; }
  vec3 from = p.rgb / p.a, blurred = s.a > 0. ? s.rgb / s.a : from;
  vec3 c = clamp(sharp < 0. ? blurred : from + (from - blurred) * sharp, 0., 1.);
  if (coloured > 0.) c = texture(table, c * ${(GRID - 1).toFixed(1)} / ${GRID.toFixed(1)} + ${(0.5 / GRID).toFixed(8)}).rgb;
  result = vec4(mix(from, c, texture(mask, uv).a) * p.a, p.a);
}`;

// Lens blur. Samples lie on a disc, bright spots weigh more so they open into circles, and anything outside the mask is
// left out so the subject does not smear into its background.
const LENS = `#version 300 es
precision highp float;
uniform sampler2D photo, mask; uniform vec2 size; uniform float radius;
in vec2 uv; out vec4 result;
void main() {
  float here = texture(mask, uv).a, r = radius * here;
  vec3 sum = vec3(0); float all = 0.;
  float lod = max(0., log2(r * ${(1.8 / Math.sqrt(160)).toFixed(4)}));
  for (int i = 0; i < 160; i++) {
    float f = (float(i) + .5) / 160., a = float(i) * 2.39996323;
    vec2 at = uv + vec2(cos(a), sin(a)) * sqrt(f) * r / size;
    vec4 c = textureLod(photo, at, lod);
    if (c.a == 0.) continue;
    c.rgb /= c.a;
    float bright = dot(c.rgb, vec3(.2126, .7152, .0722)), w = (1. + 30. * pow(bright, 6.)) * (textureLod(mask, at, 0.).a * .98 + .02) * c.a;
    sum += c.rgb * w; all += w;
  }
  vec4 own = texture(photo, uv);
  float shown = smoothstep(0., .22, here) * own.a;
  result = vec4((all > 0. ? sum / all : own.rgb) * shown, shown);
}`;

let gpu, lensGpu, software = false;
export const useSoftware = value => { software = value; };
const context = (w, h, options) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c.getContext('2d', options); };

// A canvas with one program that covers all of it. Returns null when this computer has no WebGL.
export function screen(fragment, options) {
  const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl2', { antialias: false, depth: false, ...options });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    gl.attachShader(program, s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(program)); return null; }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const place = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(place);
  gl.vertexAttribPointer(place, 2, gl.FLOAT, false, 0, 0);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  return { canvas, gl, program, at: name => gl.getUniformLocation(program, name) };
}
function start() {
  const made = screen(FRAGMENT);
  if (!made) return null;
  const { canvas, gl, program } = made;
  const names = ['photo', 'mask', 'soft', 'table'];
  names.forEach((name, unit) => {
    const type = name === 'table' ? gl.TEXTURE_3D : gl.TEXTURE_2D;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(type, gl.createTexture());
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(type, side, gl.CLAMP_TO_EDGE);
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(type, filter, name === 'table' ? gl.LINEAR : gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
  });
  canvas.addEventListener('webglcontextlost', () => { gpu = undefined; }); // the next draw starts again
  return { canvas, gl, sharp: gl.getUniformLocation(program, 'sharp'), coloured: gl.getUniformLocation(program, 'coloured'), table: null };
}

const tables = new WeakMap();
const tableOf = m => { if (!tables.has(m)) tables.set(m, bake(m)); return tables.get(m); };
const solid = context(1, 1);
solid.fillRect(0, 0, 1, 1);

// Writes `source` to `out` with the adjustments of `m`, only where `mask` is solid. No mask means everywhere.
export function grade(out, source, mask, m, unit) {
  const { width, height } = source, coloured = changesColour(m), amount = m.sharpness / 100;
  // Negative sharpness is a blur that grows with the slider; positive compares against a fixed small blur.
  const radius = amount < 0 ? -amount * unit * 24 : Math.max(0.6, unit * 2.5);
  if (gpu === undefined || gpu?.gl.isContextLost()) gpu = start();
  for (let y = 0; y < height; y += TILE) for (let x = 0; x < width; x += TILE) {
    const w = Math.min(TILE, width - x), h = Math.min(TILE, height - y), full = w === width && h === height;
    const piece = image => { if (full) return image; const c = context(w, h); c.drawImage(image, -x, -y); return c.canvas; };
    const photo = piece(source), area = mask ? piece(mask) : solid.canvas;
    let soft = solid.canvas;
    if (amount) {
      const c = context(w, h);
      c.drawImage(source, -x, -y); // underneath, because blurring fades out towards the borders
      c.filter = `blur(${radius}px)`;
      c.drawImage(source, -x, -y);
      soft = c.canvas;
    }
    const done = gpu && !software ? onGpu(photo, area, soft, m, w, h, amount, coloured) : onCpu(photo, mask && area, amount && soft, m, w, h, amount, coloured);
    out.clearRect(x, y, w, h);
    out.drawImage(done, x, y);
  }
}

function onGpu(photo, mask, soft, m, w, h, amount, coloured) {
  const { canvas, gl } = gpu;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h);
  [photo, mask, soft].forEach((image, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image); });
  gl.activeTexture(gl.TEXTURE3);
  if (coloured && gpu.table !== m) {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, GRID, GRID, GRID, 0, gl.RGBA, gl.FLOAT, tableOf(m));
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gpu.table = m;
  }
  gl.uniform1f(gpu.sharp, amount * (amount > 0 ? 1.8 : 1));
  gl.uniform1f(gpu.coloured, coloured ? 1 : 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  return canvas;
}

function onCpu(photo, mask, soft, m, w, h, amount, coloured) {
  const read = image => { const c = context(w, h, { willReadFrequently: true }); c.drawImage(image, 0, 0); return c.getImageData(0, 0, w, h); };
  const image = read(photo), p = image.data, a = mask && read(mask).data, s = soft && read(soft).data, table = coloured && tableOf(m), c = [0, 0, 0];
  for (let i = 0; i < p.length; i += 4) {
    const k = a ? a[i + 3] / 255 : 1;
    if (!k || !p[i + 3]) continue;
    for (let j = 0; j < 3; j++) { const v = p[i + j]; c[j] = Math.min(1, Math.max(0, (!s ? v : amount < 0 ? s[i + j] : v + (v - s[i + j]) * amount * 1.8) / 255)); }
    const to = table ? sample(table, GRID, c) : c;
    for (let j = 0; j < 3; j++) p[i + j] += (to[j] * 255 - p[i + j]) * k;
  }
  const out = context(w, h);
  out.putImageData(image, 0, 0);
  return out.canvas;
}

// Puts a picture into texture `unit`, with smaller copies when `levels` is set.
export function texture(gl, unit, image, levels) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  const made = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, made);
  for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  if (levels) gl.generateMipmap(gl.TEXTURE_2D);
  return made;
}

// Draws a lens blur of `radius` pixels over `out`, stronger where `mask` is more solid.
export function lensBlur(out, source, mask, radius) {
  const { width, height } = source;
  if (lensGpu === undefined || lensGpu?.gl.isContextLost()) lensGpu = screen(LENS);
  const fast = lensGpu && !software, k = Math.min(1, (fast ? 3072 : 420) / Math.max(width, height)), w = Math.max(1, Math.round(width * k)), h = Math.max(1, Math.round(height * k));
  const small = image => { const c = context(w, h, { willReadFrequently: !fast }); c.imageSmoothingQuality = 'high'; if (image) c.drawImage(image, 0, 0, w, h); else c.fillRect(0, 0, w, h); return c; };
  const photo = small(source), area = small(mask);
  out.save();
  out.imageSmoothingQuality = 'high';
  if (fast) {
    const { canvas, gl, at } = lensGpu;
    canvas.width = w; canvas.height = h;
    gl.viewport(0, 0, w, h);
    const used = [texture(gl, 0, photo.canvas, true), texture(gl, 1, area.canvas)];
    gl.uniform1i(at('photo'), 0); gl.uniform1i(at('mask'), 1);
    gl.uniform2f(at('size'), w, h); gl.uniform1f(at('radius'), radius * k);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    out.drawImage(canvas, 0, 0, width, height);
    used.forEach(t => gl.deleteTexture(t));
  } else {
    const image = photo.getImageData(0, 0, w, h), p = image.data.slice(), a = area.getImageData(0, 0, w, h).data, spots = Array.from({ length: 60 }, (_, i) => [Math.cos(i * 2.39996323) * Math.sqrt((i + 0.5) / 60), Math.sin(i * 2.39996323) * Math.sqrt((i + 0.5) / 60)]);
    const heavy = Float32Array.from({ length: w * h }, (_, i) => (1 + 30 * ((p[i * 4] * 0.2126 + p[i * 4 + 1] * 0.7152 + p[i * 4 + 2] * 0.0722) / 255) ** 6) * (a[i * 4 + 3] / 255 * 0.98 + 0.02) * p[i * 4 + 3]);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      const here = a[i * 4 + 3] / 255, r = radius * k * here, t = Math.min(1, here / 0.22);
      if (here) {
        let all = 0, r0 = 0, g0 = 0, b0 = 0;
        for (const [sx, sy] of spots) { const j = Math.min(h - 1, Math.max(0, Math.round(y + sy * r))) * w + Math.min(w - 1, Math.max(0, Math.round(x + sx * r))), v = heavy[j]; all += v; r0 += p[j * 4] * v; g0 += p[j * 4 + 1] * v; b0 += p[j * 4 + 2] * v; }
        if (all) { image.data[i * 4] = r0 / all; image.data[i * 4 + 1] = g0 / all; image.data[i * 4 + 2] = b0 / all; }
      }
      image.data[i * 4 + 3] = p[i * 4 + 3] * t * t * (3 - 2 * t);
    }
    photo.putImageData(image, 0, 0);
    out.drawImage(photo.canvas, 0, 0, width, height);
  }
  out.restore();
}
