// Straighten, perspective, turns and flips. Matrices are 3 x 3, row by row, and map photo pixels to framed pixels.
export const times = (a, b) => [0, 3, 6].flatMap(r => [0, 1, 2].map(c => a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6]));
export const apply = (m, { x, y }) => { const d = m[6] * x + m[7] * y + m[8]; return { x: (m[0] * x + m[1] * y + m[2]) / d, y: (m[3] * x + m[4] * y + m[5]) / d }; };
export function invert([a, b, c, d, e, f, g, h, i]) {
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, k = 1 / (a * A + b * B + c * C);
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v * k);
}
const shift = (x, y) => [1, 0, x, 0, 1, y, 0, 0, 1], scale = (x, y) => [x, 0, 0, 0, y, 0, 0, 0, 1];

export const LEVEL = { angle: 0, vertical: 0, horizontal: 0, turn: 0, flip: false };
export const isLevel = g => !g || (!g.angle && !g.vertical && !g.horizontal && !(g.turn % 4) && !g.flip);
export const frameSize = (g, w, h) => (g && g.turn % 2 ? { w: h, h: w } : { w, h });

// Photo to frame, enlarged just enough that no empty corner shows.
export function matrixOf(g, w, h) {
  if (isLevel(g)) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const frame = frameSize(g, w, h), a = (g.angle + 90 * g.turn) * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), long = Math.max(w, h);
  const lean = [1, 0, 0, 0, 1, 0, g.horizontal / 100 * 0.8 / long, g.vertical / 100 * 0.8 / long, 1];
  const turned = times([cos, -sin, 0, sin, cos, 0, 0, 0, 1], times(scale(g.flip ? -1 : 1, 1), times(lean, shift(-w / 2, -h / 2))));
  const zoomed = k => times(shift(frame.w / 2, frame.h / 2), times(scale(k, k), turned));
  const covers = k => {
    const back = invert(zoomed(k));
    return [[0, 0], [frame.w, 0], [0, frame.h], [frame.w, frame.h]].every(([x, y]) => {
      const p = apply(back, { x, y });
      return back[6] * x + back[7] * y + back[8] > 0 && p.x > -0.01 && p.y > -0.01 && p.x < w + 0.01 && p.y < h + 0.01;
    });
  };
  if (covers(1)) return zoomed(1);
  let low = 1, high = 8;
  for (let i = 0; i < 30; i++) { const mid = (low + high) / 2; if (covers(mid)) high = mid; else low = mid; }
  return zoomed(high);
}

const TILE = 4096;
let gpu;
function start() {
  const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl2', { antialias: false, depth: false });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0, 1); }`], [gl.FRAGMENT_SHADER, `#version 300 es
precision highp float; uniform sampler2D photo; uniform mat3 back; uniform vec3 place; out vec4 result;
void main() {
  vec3 q = vec3(gl_FragCoord.x + place.x, place.z - gl_FragCoord.y + place.y, 1.) * back;
  vec2 size = vec2(textureSize(photo, 0)), at = q.xy / q.z / size, off = abs(at - .5) - .5;
  result = max(off.x, off.y) * max(size.x, size.y) > 1. ? vec4(0) : texture(photo, at);
}`]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source); gl.compileShader(s); gl.attachShader(program, s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(program)); return null; }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const p = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(p);
  gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
  for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
  return { canvas, gl, back: gl.getUniformLocation(program, 'back'), place: gl.getUniformLocation(program, 'place'), most: gl.getParameter(gl.MAX_TEXTURE_SIZE) };
}

// Draws `source` into `out`. `back` maps an output pixel to a source pixel.
export function warp(out, w, h, source, back) {
  if (gpu === undefined || gpu?.gl.isContextLost()) gpu = start();
  if (!gpu || Math.max(source.width, source.height) > gpu.most) return onCpu(out, w, h, source, back);
  const { canvas, gl } = gpu;
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.uniformMatrix3fv(gpu.back, false, back); // rows read as columns, which is why the shader multiplies from the left
  for (let y = 0; y < h; y += TILE) for (let x = 0; x < w; x += TILE) {
    const tw = Math.min(TILE, w - x), th = Math.min(TILE, h - y);
    if (canvas.width !== tw || canvas.height !== th) { canvas.width = tw; canvas.height = th; }
    gl.viewport(0, 0, tw, th);
    gl.uniform3f(gpu.place, x, y, th);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    out.drawImage(canvas, x, y);
  }
}
function onCpu(out, w, h, source, back) {
  const c = document.createElement('canvas');
  c.width = source.width; c.height = source.height;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(source, 0, 0);
  const from = x.getImageData(0, 0, c.width, c.height), to = new ImageData(w, h);
  resampleTo(to.data, w, h, from.data, c.width, c.height, back);
  c.width = w; c.height = h;
  x.putImageData(to, 0, 0);
  out.drawImage(c, 0, 0);
}
export function resampleTo(to, w, h, from, fw, fh, back) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = apply(back, { x: x + 0.5, y: y + 0.5 }), at = (y * w + x) * 4;
    if (p.x < -1 || p.y < -1 || p.x > fw + 1 || p.y > fh + 1) continue;
    const fx = Math.max(0, Math.min(fw - 1, p.x - 0.5)), fy = Math.max(0, Math.min(fh - 1, p.y - 0.5)), x0 = fx | 0, y0 = fy | 0, x1 = Math.min(fw - 1, x0 + 1), y1 = Math.min(fh - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
    for (let c = 0; c < 4; c++) to[at + c] = (from[(y0 * fw + x0) * 4 + c] * (1 - tx) + from[(y0 * fw + x1) * 4 + c] * tx) * (1 - ty) + (from[(y1 * fw + x0) * 4 + c] * (1 - tx) + from[(y1 * fw + x1) * 4 + c] * tx) * ty;
  }
}
