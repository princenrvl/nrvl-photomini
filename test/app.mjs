// Drives the real app with real mouse input over the DevTools protocol.
// Used by smoke.mjs, features.mjs and tools.mjs: node test/<file> [path to packaged binary] [--shots folder] [--device cpu] [--port 9333]
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const args = process.argv.slice(2), flag = name => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const shots = flag('--shots'), device = flag('--device'), raw = flag('--raw'), port = +(flag('--port') ?? 9333), root = path.join(import.meta.dirname, '..');
const profile = await mkdtemp(path.join(tmpdir(), 'photomini-smoke-'));
const packaged = args[0];
const launch = () => spawn(packaged ?? createRequire(import.meta.url)('electron'), [`--inspect=${port + 200}`, ...(packaged ? [] : [root]), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'], { stdio: 'ignore' });
let app = launch();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const deadline = setTimeout(() => { console.error('Smoke test ran out of time'); app.kill('SIGKILL'); process.exit(1); }, 400_000);

const pending = new Map(), problems = [];
let ws, id = 0;
async function connect() {
  let target;
  for (let i = 0; !target && i < 100; i++) { await sleep(200); target = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).then(l => l.find(t => t.url.startsWith('app://')), () => null); }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data), p = pending.get(m.id);
    if (p) { pending.delete(m.id); if (m.error) p.no(new Error(m.error.message)); else p.ok(m.result); }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await cdp('Runtime.enable');
}
const cdp = (method, params = {}) => new Promise((ok, no) => { pending.set(++id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
await connect();
// Kills the app without warning and starts it again with the same user data.
const crash = async () => { app.kill('SIGKILL'); await sleep(800); app = launch(); await connect(); await until('restart', `!!document.querySelector('#version')?.textContent`); };
const js = async expression => {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const until = async (what, expression, ms = 60_000) => { const end = Date.now() + ms; while (!(await js(expression))) { if (Date.now() > end) throw new Error(`Timed out: ${what}`); await sleep(50); } };
const shot = async name => { if (shots) { await mkdir(shots, { recursive: true }); await writeFile(path.join(shots, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64')); } };
const mouse = (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !extra.buttons ? 'none' : 'left', clickCount: 1, ...extra });
// Screen position of a point given as fractions of the stage.
const at = async (fx, fy) => { const r = await js(`(r => [r.x, r.y, r.width, r.height])(document.querySelector('#view').getBoundingClientRect())`); return [r[0] + r[2] * fx, r[1] + r[3] * fy]; };
const drag = async (a, b) => { const [x0, y0] = await at(...a), [x1, y1] = await at(...b); await mouse('mouseMoved', x0, y0); await mouse('mousePressed', x0, y0); for (let i = 1; i <= 8; i++) await mouse('mouseMoved', x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8, { buttons: 1 }); await mouse('mouseReleased', x1, y1); };
const press = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
// Exports through the same code as the Export button and measures the resulting file.
const output = () => js(`(async () => {
  const { makeFile } = await import('./app.js'), blob = await makeFile(), b = await createImageBitmap(blob);
  const x = new OffscreenCanvas(200, 200).getContext('2d'); x.drawImage(b, 0, 0, 200, 200);
  const d = x.getImageData(0, 0, 200, 200).data; let solid = 0, tinted = 0; for (let i = 3; i < d.length; i += 4) { solid += d[i] / 255 / 40000; tinted += Math.abs(d[i - 3] - d[i - 1]) > 3; }
  return { w: b.width, h: b.height, type: blob.type, bytes: blob.size, solid, tinted, corner: d[3], middle: d[(100 * 200 + 100) * 4 + 3] };
})()`);
const drop = (name, type, base64) => js(`(async () => {
  const bytes = Uint8Array.from(atob('${base64}'), c => c.charCodeAt(0)), t = new DataTransfer();
  t.items.add(new File([bytes], '${name}', { type: '${type}' }));
  dispatchEvent(new DragEvent('drop', { dataTransfer: t }));
})()`);
const fixture = async (name, type) => { await js(`document.title = ''; document.querySelector('#toast').hidden = true`); await drop(name, type, (await readFile(path.join(root, 'test/fixtures', name))).toString('base64')); };
const AI = `/^Masking on/.test(document.querySelector('#chip-info').textContent) && /^Hover/.test(document.querySelector('#hint').textContent)`;
const step = async (name, action) => { const t = Date.now(); await action(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const refined = () => js(`import('./app.js').then(m => m.settled())`); // waits for the close-up pass
const undoAll = () => js(`(() => { const u = document.querySelector('#undo'); while (!u.disabled) u.click(); })()`);


// Runs code in the main process, which owns the file dialogs. Tests answer those instead of clicking them.
async function main(expression) {
  const [{ webSocketDebuggerUrl }] = await fetch(`http://127.0.0.1:${port + 200}/json`).then(r => r.json()), socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise(r => { socket.onopen = r; });
  const answer = new Promise(r => { socket.onmessage = ({ data }) => r(JSON.parse(data)); });
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(electron => { ${expression} })(process.mainModule.require('electron'))` } }));
  const { result } = await answer;
  socket.close();
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
}

async function run(steps) {
  let failed = false;
  try {
    await steps();
    assert.deepEqual(problems, []);
    console.log('Smoke test passed');
  } catch (error) {
    failed = true;
    console.error('FAILED', error.message, problems);
    await shot('failure').catch(() => {});
  }
  clearTimeout(deadline);
  app.kill('SIGKILL');
  await sleep(500);
  await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  process.exit(failed ? 1 : 0);
}
export { raw, device, root, sleep, js, cdp, until, shot, mouse, at, drag, press, output, drop, fixture, AI, step, refined, undoAll, crash, main, profile, run };
