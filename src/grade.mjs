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

let gpu, software = false;
export const useSoftware = value => { software = value; };
const context = (w, h, options) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c.getContext('2d', options); };

function start() {
  const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl2', { antialias: false, depth: false });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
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
