// Drives the real app with real mouse input over the DevTools protocol.
// Usage: node test/smoke.mjs [path to packaged binary] [--shots folder] [--device cpu]
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const args = process.argv.slice(2), flag = name => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const shots = flag('--shots'), device = flag('--device'), root = path.join(import.meta.dirname, '..');
const profile = await mkdtemp(path.join(tmpdir(), 'photomini-smoke-'));
const packaged = args[0], port = 9333;
const app = spawn(packaged ?? createRequire(import.meta.url)('electron'), [...(packaged ? [] : [root]), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const deadline = setTimeout(() => { console.error('Smoke test ran out of time'); app.kill('SIGKILL'); process.exit(1); }, 400_000);

let target;
for (let i = 0; !target && i < 100; i++) { await sleep(200); target = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).then(l => l.find(t => t.url.startsWith('app://')), () => null); }
const ws = new WebSocket(target.webSocketDebuggerUrl), pending = new Map(), problems = [];
await new Promise(r => { ws.onopen = r; });
let id = 0;
const cdp = (method, params = {}) => new Promise((ok, no) => { pending.set(++id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data), p = pending.get(m.id);
  if (p) { pending.delete(m.id); if (m.error) p.no(new Error(m.error.message)); else p.ok(m.result); }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
await cdp('Runtime.enable');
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

let failed = false;
try {
  await step('starts', async () => { await until('welcome', `!!document.querySelector('#version')?.textContent`); await sleep(300); await shot('1-welcome'); });
  if (device) await press(`[data-set=device] [data-value=${device}]`);
  await step('opens a photo and gets smart masking ready', async () => { await fixture('coffee.png', 'image/png'); await until('AI', AI, 180_000); });
  console.log('    ' + await js(`document.querySelector('#chip-info').textContent`));
  await step('previews on hover', async () => { await mouse('mouseMoved', ...await at(0.45, 0.45)); await until('chip', `!document.querySelector('#chip').hidden`); await sleep(150); await shot('2-hover'); });
  await step('masks on click, cuts out, and undoes', async () => {
    const [x, y] = await at(0.45, 0.45);
    await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y);
    await until('mask', `!document.querySelector('#undo').disabled`);
    await refined();
    const o = await output();
    assert.equal(o.type, 'image/png'); assert.deepEqual([o.w, o.h], [600, 400]);
    assert.ok(o.corner === 0 && o.solid > 0.005 && o.solid < 0.6, JSON.stringify(o));
    await shot('3-masked');
    await mouse('mouseMoved', x + 2, y);
    await until('remove label', `/Remove/.test(document.querySelector('#chip').textContent)`);
    await undoAll();
    assert.ok((await output()).solid > 0.999);
  });
  await step('masks by dragging a box', async () => { await drag([0.27, 0.03], [0.72, 0.98]); await until('mask', `!document.querySelector('#undo').disabled`); await refined(); await press('[data-set=result] [data-value=cutout]'); await sleep(200); await shot('4-box-cutout'); await press('[data-set=result] [data-value=mask]'); assert.equal((await output()).tinted, 0, 'a mask is black and white'); await press('[data-set=result] [data-value=cutout]'); const o = await output(); assert.ok(o.solid > 0.05 && o.solid < 0.7, JSON.stringify(o)); await undoAll(); });
  for (const [tool, a, b, low, high] of [['shape', [0.4, 0.3], [0.6, 0.7], 0.02, 0.4], ['brush', [0.4, 0.5], [0.6, 0.5], 0.005, 0.4], ['linear', [0.3, 0.5], [0.7, 0.5], 0.2, 0.8], ['radial', [0.5, 0.5], [0.7, 0.8], 0.02, 0.5], ['ray', [0.3, 0.2], [0.7, 0.8], 0.01, 0.3], ['text', [0.3, 0.2], [0.6, 0.8], 0.03, 0.4]]) await step(`masks with ${tool}`, async () => { await press(`[data-tool=${tool}]`); await drag(a, b); const o = await output(); assert.ok(o.solid > low && o.solid < high, JSON.stringify(o)); await undoAll(); });
  await step('masks with lasso, colour, invert and edge settings', async () => {
    await press('[data-tool=lasso]');
    const pts = [[0.4, 0.3], [0.6, 0.3], [0.6, 0.7], [0.4, 0.7]];
    await mouse('mouseMoved', ...await at(...pts[0])); await mouse('mousePressed', ...await at(...pts[0]));
    for (const p of pts.slice(1)) await mouse('mouseMoved', ...await at(...p), { buttons: 1 });
    await mouse('mouseReleased', ...await at(...pts[3]));
    const lasso = (await output()).solid;
    const set = (sel, v) => js(`(e => { e.value = ${v}; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); })(document.querySelector('${sel}'))`);
    await set('#grow-by', 50); const grown = (await output()).solid;
    await set('#grow-by', -50); const shrunk = (await output()).solid;
    assert.ok(shrunk < lasso && lasso < grown, `${shrunk} ${lasso} ${grown}`);
    await set('#grow-by', 0); await press('#invert');
    assert.ok(Math.abs((await output()).solid + lasso - 1) < 0.02);
    await undoAll(); await press('[data-tool=colour]');
    const [x, y] = await at(0.45, 0.5); await mouse('mouseMoved', x, y); await until('colour preview', `!document.querySelector('#chip').hidden`); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y);
    const o = await output(); assert.ok(o.solid > 0.001 && o.solid < 0.9, JSON.stringify(o)); await undoAll();
  });
  // Average colour of the exported file inside a box given as fractions.
  const colourAt = (x, y, size = 0.06) => js(`(async () => {
    const b = await createImageBitmap(await (await import('./app.js')).makeFile()), c = new OffscreenCanvas(1, 1).getContext('2d');
    c.imageSmoothingQuality = 'high'; const t = new OffscreenCanvas(8, 8), k = t.getContext('2d', { willReadFrequently: true });
    k.drawImage(b, b.width * ${x}, b.height * ${y}, b.width * ${size}, b.height * ${size}, 0, 0, 8, 8);
    const d = k.getImageData(0, 0, 8, 8).data, sum = [0, 0, 0, 0]; d.forEach((v, i) => { sum[i % 4] += v / 64; }); return sum.map(Math.round); })()`);
  const set = (key, v) => js(`(e => { e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); })(document.querySelector('[data-adjust=${key}]'))`);
  const light = c => c[0] + c[1] + c[2], alike = (a, b, d = 3) => a.every((v, i) => Math.abs(v - b[i]) <= d);
  const software = on => js(`import('./grade.mjs').then(m => m.useSoftware(${on}))`);
  await step('changes light inside a mask only, exports the whole photo, and undoes', async () => {
    await press('[data-set=result] [data-value=overlay]');
    const middle = await colourAt(0.47, 0.3), edge = await colourAt(0.02, 0.9);
    await press('[data-tool=radial]'); await drag([0.5, 0.35], [0.62, 0.55]);
    await set('brightness', 80);
    const o = await output(); assert.ok(o.solid > 0.999, 'an adjusted photo is exported whole');
    const lit = await colourAt(0.47, 0.3);
    assert.ok(light(lit) > light(middle) + 60, `${middle} to ${lit}`); assert.ok(alike(edge, await colourAt(0.02, 0.9)), 'outside is untouched');
    await software(true); await set('warmth', 40); const slow = await colourAt(0.47, 0.3); await undoAll(); await js(`document.querySelector('#redo').click()`); await js(`document.querySelector('#redo').click()`); await js(`document.querySelector('#redo').click()`);
    await software(false); await set('shadows', 0); assert.ok(alike(slow, await colourAt(0.47, 0.3)), 'GPU and JavaScript agree');
    await undoAll(); assert.ok(alike(middle, await colourAt(0.47, 0.3)));
  });
  await step('stacks masks and moves handles', async () => {
    const left = await colourAt(0.02, 0.5), right = await colourAt(0.9, 0.5);
    await press('[data-tool=shape]'); await drag([0.05, 0.02], [0.25, 0.98]); await set('brightness', -80);
    await press('#new-mask'); await drag([0.8, 0.02], [0.97, 0.98]); await set('wash', 100); await set('washColour', '#ff0000');
    const a = await colourAt(0.02, 0.5), b = await colourAt(0.9, 0.5);
    assert.ok(light(a) < light(left) - 20, `${left} to ${a}`); assert.ok(b[0] > b[1] + 40 && b[1] < 10, `${right} to ${b}`);
    await drag([0.885, 0.5], [0.5, 0.5]); // the middle handle moves the whole shape
    assert.ok(alike(right, await colourAt(0.9, 0.5)), 'the old place is back to normal');
    const c = await colourAt(0.48, 0.5); assert.ok(c[1] < 10 && c[0] > 40, `${c}`);
    assert.equal(await js(`document.querySelectorAll('#masks button').length`), 3);
    await press('#remove-mask'); assert.equal(await js(`document.querySelectorAll('#masks button').length`), 2);
    await undoAll();
  });
  await step('applies filters, a .cube LUT and a second photo', async () => {
    const plain = await colourAt(0.5, 0.5);
    await js(`document.querySelectorAll('#masks button')[0].click()`);
    await js(`[...document.querySelectorAll('#looks button')].find(b => b.textContent === 'Soft mono').click()`);
    const grey = await colourAt(0.5, 0.5); assert.ok(Math.max(...grey.slice(0, 3)) - Math.min(...grey.slice(0, 3)) <= 2, `${grey}`);
    const rows = []; for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) rows.push(`${b} ${g} ${r}`);
    await drop('swap.cube', '', Buffer.from(`LUT_3D_SIZE 2\n${rows.join('\n')}\n`).toString('base64'));
    await until('LUT', `/swap/.test(document.querySelector('#looks [aria-pressed=true]').textContent)`);
    assert.ok(alike(await colourAt(0.5, 0.5), [plain[2], plain[1], plain[0], 255]), 'red and blue swap');
    await undoAll();
    await press('[data-tool=shape]'); await drag([0.4, 0.3], [0.6, 0.7]);
    await js(`(async () => { const c = new OffscreenCanvas(40, 40), x = c.getContext('2d'); x.fillStyle = '#00f'; x.fillRect(0, 0, 40, 40); const t = new DataTransfer(); t.items.add(new File([await c.convertToBlob()], 'blue.png', { type: 'image/png' })); const i = document.querySelector('#picture'); i.files = t.files; i.dispatchEvent(new Event('change')); })()`);
    await until('picture', `!document.querySelector('#picture-options').hidden`); await set('blend', 'source-over');
    assert.ok(alike(await colourAt(0.48, 0.48), [0, 0, 255, 255])); assert.ok((await colourAt(0.02, 0.02))[2] < 200);
    await undoAll();
  });
  await step('builds quick styles that undo in one step', async () => {
    for (const name of ['fade', 'light', 'pop', 'poster']) {
      const before = await colourAt(0.45, 0.05);
      await press(`[data-style=${name}]`); await until(name, `!document.querySelector('#undo').disabled`); await refined(); await sleep(100); await shot(`style-${name}`);
      assert.ok(!alike(before, await colourAt(0.45, 0.05), 1), name);
      await press('#undo'); assert.ok(await js(`document.querySelector('#undo').disabled`), `${name} is one undo`);
    }
    await press('[data-set=result] [data-value=overlay]');
  });
  await step('crops, resizes and compresses', async () => {
    await press('[data-mode=crop]'); await press('[data-value="1:1"]'); await sleep(150); await shot('5-crop');
    await press('[data-mode=resize]'); await js(`(e => { e.value = 200; e.dispatchEvent(new Event('change')); })(document.querySelector('#out-w'))`);
    await press('[data-mode=compress]'); await press('[data-value=jpeg]');
    const o = await output(); assert.deepEqual([o.w, o.h, o.type], [200, 200, 'image/jpeg']);
    await until('weight', `/KB/.test(document.querySelector('#weight').textContent)`); await sleep(100); await shot('6-compress');
    await undoAll(); await js(`import('./app.js')`);
  });
  await step('fits every theme and the smallest window', async () => {
    await press('[data-mode=mask]');
    for (const [w, h] of [[820, 560], [1240, 800], [2200, 1300]]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(150);
      for (const mode of ['mask', 'crop', 'resize', 'compress']) {
        await press(`[data-mode=${mode}]`);
        const out = await js(`[...document.querySelectorAll('header *, #panel *, #tools *, footer *, #edit')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1); }).map(e => e.outerHTML.slice(0, 80))`);
        assert.deepEqual(out, [], `${w}x${h} ${mode}`);
        assert.ok(await js(`document.querySelector('#stage').clientHeight > 250 && document.querySelector('#stage').clientWidth > 400`));
      }
      await press('[data-mode=mask]'); if (w === 820) await shot('7-small');
    }
    await cdp('Emulation.clearDeviceMetricsOverride');
    for (const t of ['lightbox', 'cyanotype', 'amberlith', 'silver', 'darkroom']) { await press(`#themes [data-value=${t}]`); await sleep(120); await shot(`theme-${t}`); }
  });
  const discardable = () => js(`document.querySelector('#undo').disabled`);
  assert.ok(await discardable());
  for (const [name, type, w] of [['cup.heic', '', 451], ['cup.tiff', 'image/tiff', 302]]) await step(`opens ${name}`, async () => { await fixture(name, type); await until(name, `document.querySelector('#out-w').value == ${w}`); });
  await step('turns sideways camera photos upright and keeps transparency', async () => {
    // A 40 x 20 JPEG tagged "rotate 90°" and a half-transparent PNG.
    const make = (type, exif) => js(`(async () => {
      const c = new OffscreenCanvas(40, 20), x = c.getContext('2d'); x.fillStyle = '#39c'; x.fillRect(0, 0, 20, 20);
      const b = new Uint8Array(await (await c.convertToBlob({ type: '${type}' })).arrayBuffer());
      const tag = [255,225,0,34,69,120,105,102,0,0,77,77,0,42,0,0,0,8,0,1,1,18,0,3,0,0,0,1,0,6,0,0,0,0,0,0];
      const t = new DataTransfer(); t.items.add(new File(${exif} ? [b.slice(0, 2), new Uint8Array(tag), b.slice(2)] : [b], 'x', { type: '${type}' }));
      dispatchEvent(new DragEvent('drop', { dataTransfer: t })); })()`);
    await make('image/jpeg', true); await until('upright', `document.querySelector('#out-w').value == 20 && document.querySelector('#out-h').value == 40`);
    await make('image/png', false); await until('png', `document.querySelector('#out-w').value == 40`);
    assert.ok(Math.abs((await output()).solid - 0.5) < 0.02);
    await fixture('cup.tiff', 'image/tiff'); await until('tiff', `document.querySelector('#out-w').value == 302`);
  });
  await step('shows the new photo when two have the same size', async () => {
    const seen = [];
    for (const colour of ['#f00', '#00f']) {
      await js(`(async () => { document.querySelector('#out-w').value = 0; const c = new OffscreenCanvas(300, 200), x = c.getContext('2d'); x.fillStyle = '${colour}'; x.fillRect(0, 0, 300, 200); const t = new DataTransfer(); t.items.add(new File([await c.convertToBlob()], 'x.png', { type: 'image/png' })); dispatchEvent(new DragEvent('drop', { dataTransfer: t })); })()`);
      await until('open', `document.querySelector('#out-w').value == 300`); await sleep(300);
      seen.push(await js(`(() => { const v = document.querySelector('#view'), c = new OffscreenCanvas(1, 1).getContext('2d'); c.drawImage(v, v.width / 2, v.height / 2, 1, 1, 0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); })()`));
    }
    assert.deepEqual(seen, [[255, 0, 0], [0, 0, 255]]);
    await fixture('cup.tiff', 'image/tiff'); await until('tiff', `document.querySelector('#out-w').value == 302`);
  });
  await step('explains a broken file and keeps the current photo', async () => { await fixture('broken.jpg', 'image/jpeg'); await until('message', `/Could not open/.test(document.querySelector('#toast').textContent) && !document.querySelector('#toast').hidden`); assert.equal((await output()).w, 302); });
  await step('handles 1 px and larger-than-8K photos', async () => {
    const make = (w, h) => js(`(async () => { const c = new OffscreenCanvas(${w}, ${h}), x = c.getContext('2d'); x.fillStyle = '#39c'; x.fillRect(0, 0, ${w}, ${h}); x.fillStyle = '#fa0'; x.beginPath(); x.arc(${w / 2}, ${h / 2}, ${Math.min(w, h) / 4}, 0, 7); x.fill(); const t = new DataTransfer(); t.items.add(new File([await c.convertToBlob({ type: 'image/jpeg' })], 'made.jpg', { type: 'image/jpeg' })); dispatchEvent(new DragEvent('drop', { dataTransfer: t })); })()`);
    await make(1, 1); await until('1 px', `document.querySelector('#out-w').value == 1`); assert.equal((await output()).w, 1);
    await make(9000, 3000); await until('9000 px', `document.querySelector('#out-w').value == 8192`);
  });
  await step('masks and exports a full 8K photo', async () => {
    await js(`(async () => { const c = new OffscreenCanvas(7680, 4320), x = c.getContext('2d'); x.fillStyle = '#39c'; x.fillRect(0, 0, 7680, 4320); x.fillStyle = '#fa0'; x.beginPath(); x.arc(3840, 2160, 1100, 0, 7); x.fill(); const t = new DataTransfer(); t.items.add(new File([await c.convertToBlob({ type: 'image/jpeg' })], '8k.jpg', { type: 'image/jpeg' })); window.t0 = performance.now(); dispatchEvent(new DragEvent('drop', { dataTransfer: t })); })()`);
    await until('8K', `document.querySelector('#out-w').value == 7680`); console.log(`    8K open: ${await js('Math.round(performance.now() - t0)')} ms`);
    await until('AI', AI); console.log(`    8K ready to mask: ${await js('Math.round(performance.now() - t0)')} ms`);
    const [x, y] = await at(0.5, 0.5); await mouse('mouseMoved', x, y); await until('chip', `/Add/.test(document.querySelector('#chip').textContent) && !document.querySelector('#chip').hidden`);
    await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await until('mask', `!document.querySelector('#undo').disabled`); await refined();
    console.log('    frames while hovering: ' + await js(`new Promise(r => { let n = 0; const t = performance.now(), v = document.querySelector('#view'), b = v.getBoundingClientRect(); (function f() { v.dispatchEvent(new PointerEvent('pointermove', { clientX: b.x + b.width * (0.3 + n % 60 / 150), clientY: b.y + b.height / 2 })); n++; performance.now() - t < 1000 ? requestAnimationFrame(f) : r(n + ' per second'); })(); })`));
    const t = Date.now(), o = await output(); console.log(`    8K export: ${Date.now() - t} ms`);
    assert.deepEqual([o.w, o.h], [7680, 4320]);
    const truth = Math.PI * 1100 ** 2 / (7680 * 4320); assert.ok(Math.abs(o.solid - truth) < 0.01, `${o.solid} vs ${truth}`);
    await undoAll();
  });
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
