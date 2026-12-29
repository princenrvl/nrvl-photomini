// Turns a still picture and a map of nearness into gentle movement, and records it as a video.
import { screen, texture } from './grade.mjs';

const MOVE = `#version 300 es
precision highp float;
uniform sampler2D photo, near; uniform vec2 shift; uniform float zoom;
in vec2 uv; out vec4 result;
void main() {
  vec2 at = (uv - .5) / zoom + .5;
  // Walks from the nearest layer to the farthest and stops at the first one that covers this spot.
  float layer = 1.;
  vec2 from = at;
  for (int i = 0; i < 48; i++) {
    from = at - shift * (layer - .5);
    if (texture(near, from).r >= layer) break;
    layer -= 1. / 48.;
  }
  result = vec4(texture(photo, clamp(from, 0., 1.)).rgb, 1);
}`;
export const MOVES = {
  sway: t => ({ x: Math.sin(t), y: 0, zoom: 0 }),
  circle: t => ({ x: Math.cos(t), y: Math.sin(t) * 0.6, zoom: 0 }),
  push: t => ({ x: 0, y: 0, zoom: (1 - Math.cos(t)) / 2 }),
};
export function motion(picture, near) {
  const made = screen(MOVE, { preserveDrawingBuffer: true });
  if (!made) return null;
  const { canvas, gl, at } = made;
  canvas.width = picture.width; canvas.height = picture.height;
  gl.viewport(0, 0, canvas.width, canvas.height);
  texture(gl, 0, picture); texture(gl, 1, near);
  gl.uniform1i(at('photo'), 0); gl.uniform1i(at('near'), 1);
  return {
    canvas,
    // `t` runs from 0 to 1 and ends where it began, so the video loops without a jump.
    draw(t, move, strength) {
      const m = MOVES[move](t * Math.PI * 2), k = strength / 100 * 0.05;
      gl.uniform2f(at('shift'), m.x * k, m.y * k);
      gl.uniform1f(at('zoom'), 1 + k * 1.1 + m.zoom * k * 3);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    close: () => gl.getExtension('WEBGL_lose_context')?.loseContext(),
  };
}
const KINDS = [['video/mp4;codecs=avc1.640033', 'mp4'], ['video/mp4;codecs=avc1.42E01E', 'mp4'], ['video/mp4;codecs=vp09.00.40.08', 'mp4'], ['video/webm;codecs=vp9', 'webm'], ['video/webm', 'webm']];
export const videoKinds = () => KINDS.filter(([type]) => MediaRecorder.isTypeSupported(type));
export async function record(scene, seconds, move, strength, told, stopped) {
  for (const [mimeType, ext] of videoKinds()) {
    try { return { blob: await take(scene, seconds, move, strength, told, stopped, mimeType), ext }; } catch (e) { if (stopped()) throw e; console.warn(`${mimeType}: ${e.message}`); }
  }
  throw new Error('this computer cannot make videos');
}
async function take(scene, seconds, move, strength, told, stopped, mimeType) {
  const stream = scene.canvas.captureStream(30), parts = [];
  scene.draw(0, move, strength);
  const { width: w, height: h } = scene.canvas, recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.min(24e6, Math.max(4e6, w * h * 6)) });
  recorder.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
  const done = new Promise((resolve, reject) => { recorder.onstop = resolve; recorder.onerror = e => reject(e.error ?? new Error('the recording stopped')); });
  recorder.start(500);
  const start = performance.now();
  try {
    for (let t = 0; t < 1;) {
      if (stopped()) throw new Error('stopped');
      if (recorder.state !== 'recording') break;
      scene.draw(t, move, strength);
      told(t);
      await new Promise(r => setTimeout(r, 1000 / 32));
      t = (performance.now() - start) / 1000 / seconds;
    }
  } finally { if (recorder.state !== 'inactive') recorder.stop(); stream.getTracks().forEach(t => t.stop()); }
  await done;
  const blob = new Blob(parts, { type: mimeType.split(';')[0] });
  if (blob.size < 2000) throw new Error('the video came out empty');
  return blob;
}
