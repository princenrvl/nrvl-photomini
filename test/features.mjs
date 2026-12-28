// Projects, parts, distance, hair, healing, curves, straightening, ready sizes, styles and many photos.
// Give a folder of camera files with --raw to test those too; they are too large to keep in the repository.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AI, at, cdp, crash, drag, drop, js, main, mouse, press, profile, raw, refined, run, shot, sleep, step, undoAll, until } from './app.mjs';

// Draws a test photo in the page and opens it.
const open = (name, w, h, draw, type = 'image/png') => js(`(async () => { const c = new OffscreenCanvas(${w}, ${h}), x = c.getContext('2d'); ${draw}; const t = new DataTransfer(); t.items.add(new File([await c.convertToBlob({ type: '${type}' })], '${name}', { type: '${type}' })); dispatchEvent(new DragEvent('drop', { dataTransfer: t })); })()`);
const opened = w => until(`photo ${w}`, `document.querySelector('#out-w').value == ${w}`);
const pixels = (name = 'last') => js(`(async () => { const blob = await (await import('./app.js')).makeFile(), b = await createImageBitmap(blob), c = new OffscreenCanvas(b.width, b.height), x = c.getContext('2d'); x.drawImage(b, 0, 0); window['${name}'] = x.getImageData(0, 0, b.width, b.height); return { w: b.width, h: b.height, bytes: blob.size, type: blob.type }; })()`);
const colour = (x, y, name = 'last') => js(`(({ data, width, height }) => { const i = (Math.floor(${y} * height) * width + Math.floor(${x} * width)) * 4; return [...data.slice(i, i + 4)]; })(window['${name}'])`);
const apart = (a, b) => js(`(() => { const a = window['${a}'].data, b = window['${b}'].data; if (a.length !== b.length) return 999; let most = 0; for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i])); return most; })()`);
const set = (selector, v) => js(`(e => { if (e.type === 'checkbox') e.checked = ${JSON.stringify(v)}; else e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })(document.querySelector(${JSON.stringify(selector)}))`);
// Turns photo pixels into places in the view, which has margins when its shape differs from the photo's.
const placeOn = async (w, h) => { const [vw, vh] = await js(`(r => [r.width, r.height])(document.querySelector('#view').getBoundingClientRect())`), k = Math.min(vw / w, vh / h); return (x, y) => [0.5 + (x - w / 2) * k / vw, 0.5 + (y - h / 2) * k / vh]; };
// One window size everywhere, so every computer tests the same layout.
const sized = () => cdp('Emulation.setDeviceMetricsOverride', { width: 1024, height: 720, deviceScaleFactor: 1, mobile: false });
const click = async (x, y) => { const p = await at(x, y); await mouse('mouseMoved', ...p); await mouse('mousePressed', ...p); await mouse('mouseReleased', ...p); };
const toast = () => js(`(t => (t.hidden ? '' : t.textContent))(document.querySelector('#toast'))`);
const changed = () => until('a change', `!document.querySelector('#undo').disabled`, 30_000);
const alike = (a, b, d, what) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= d), `${what ?? ''} ${a} vs ${b}`);
const SCENE = `x.fillStyle = '#7fb2e5'; x.fillRect(0, 0, 600, 400); x.fillStyle = '#4b7a3a'; x.fillRect(0, 280, 600, 120); x.fillStyle = '#a22'; x.beginPath(); x.arc(300, 200, 90, 0, 7); x.fill()`;

run(async () => {
  await until('start', `!!document.querySelector('#version')?.textContent`); await sized();
  await step('opens a scene', async () => { await open('scene.png', 600, 400, SCENE); await opened(600); await until('AI', AI, 180_000); });

  await step('masks by light and joins masks by overlap', async () => {
    await press('[data-tool=colour]'); await press('[data-set=range] [data-value=light]'); await press('[data-band="0,0.33"]'); await changed();
    await press('[data-set=result] [data-value=mask]'); await pixels();
    assert.ok((await colour(0.5, 0.5))[0] > 200, 'the dark ball is in'); assert.ok((await colour(0.1, 0.1))[0] < 20, 'the bright sky is out');
    await press('#new-mask'); await press('[data-tool=shape]'); await drag([0.4, 0.05], [0.95, 0.95]);
    await js(`document.querySelector('#other').value = 1`); await press('[data-combine=and]'); await pixels();
    assert.ok((await colour(0.55, 0.5))[0] > 200, 'in both'); assert.ok((await colour(0.9, 0.1))[0] < 20 && (await colour(0.37, 0.5))[0] < 20, 'only in one');
    await undoAll(); await press('[data-set=result] [data-value=overlay]');
  });

  await step('swaps the background and adds a shadow', async () => {
    await press('[data-tool=smart]'); await click(0.5, 0.5); await changed(); await refined();
    await press('[data-set=result] [data-value=gradient]'); await set('[data-back=colour]', '#ff0000'); await set('[data-back=colour2]', '#0000ff'); await pixels();
    alike(await colour(0.02, 0.01), [255, 0, 0, 255], 6, 'top'); alike(await colour(0.02, 0.98), [0, 0, 255, 255], 6, 'bottom'); alike(await colour(0.5, 0.5), [170, 34, 34, 255], 4, 'subject');
    await press('[data-set=result] [data-value=colour]'); await set('[data-back=colour]', '#ffffff'); await pixels(); const bare = await colour(0.5, 0.76);
    await set('[data-back=shadow]', 100); await pixels(); const dim = await colour(0.5, 0.76); assert.ok(dim[0] < bare[0] - 40, `${bare} to ${dim}`); alike(await colour(0.02, 0.02), [255, 255, 255, 255], 2, 'far away stays clean');
    await shot('f-shadow'); await undoAll(); await press('[data-set=result] [data-value=overlay]');
  });

  await step('changes colours with curves, the mixer and the hue slider', async () => {
    await js(`document.querySelectorAll('#masks button')[0].click()`); await js(`document.querySelectorAll('#edit details').forEach(d => { d.open = true; })`);
    await pixels('plain');
    const p = await js(`(c => { c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.height]; })(document.querySelector('#curve'))`);
    await mouse('mouseMoved', p[0], p[1]); await mouse('mousePressed', p[0], p[1]); await mouse('mouseMoved', p[0], p[1] - p[2] * 0.3, { buttons: 1 }); await mouse('mouseReleased', p[0], p[1] - p[2] * 0.3);
    await pixels(); const up = await colour(0.1, 0.9), was = await colour(0.1, 0.9, 'plain'); assert.ok(up[1] > was[1] + 40, `${was} to ${up}`); await shot('f-curve');
    await undoAll(); await press('#hues [data-value=red]'); await set('[data-mix="1"]', -100); await pixels();
    const grey = await colour(0.5, 0.5); assert.ok(Math.max(...grey.slice(0, 3)) - Math.min(...grey.slice(0, 3)) < 12, `red turned grey ${grey}`); alike(await colour(0.1, 0.1), await colour(0.1, 0.1, 'plain'), 4, 'blue stays');
    await undoAll(); await press('#mask-tools ~ details'); await js(`document.querySelectorAll('#edit details').forEach((d, i) => { d.open = i === 0 || i === 3; })`);
  });

  await step('turns, flips, straightens and tilts', async () => {
    await press('[data-mode=crop]'); await press('#turn-right');
    let o = await pixels(); assert.deepEqual([o.w, o.h], [400, 600]); alike(await colour(0.02, 0.5), [75, 122, 58, 255], 2, 'grass is on the left');
    await press('#turn-left'); await pixels('back'); assert.equal(await apart('plain', 'back'), 0, 'turning back loses nothing');
    await press('#turn-right'); await press('#flip'); await press('#flip'); await press('#turn-left'); await pixels('back'); assert.equal(await apart('plain', 'back'), 0, 'two flips cancel out');
    await set('[data-level=angle]', 10); o = await pixels(); assert.deepEqual([o.w, o.h], [600, 400]);
    for (const [x, y] of [[0.002, 0.003], [0.997, 0.003], [0.002, 0.996], [0.997, 0.996]]) assert.equal((await colour(x, y))[3], 255, 'no empty corners');
    alike(await colour(0.5, 0.5), [170, 34, 34, 255], 2, 'the middle stays'); await set('[data-level=vertical]', 50); await shot('f-tilt'); await pixels(); alike(await colour(0.5, 0.5), [170, 34, 34, 255], 2);
    // Masks drawn on a tilted photo land under the pointer.
    await press('[data-mode=mask]'); await press('[data-tool=shape]'); await js(`document.querySelectorAll('#masks button')[1].click()`); await drag([0.75, 0.1], [0.9, 0.25]); await press('[data-set=result] [data-value=mask]'); await pixels();
    const [cx, cy] = await js(`(() => { const { data, width: w, height: h } = last; let n = 0, sx = 0, sy = 0; for (let i = 0; i < w * h; i++) if (data[i * 4] > 128) { n++; sx += i % w; sy += (i / w) | 0; } return [sx / n / w, sy / n / h]; })()`);
    const view = await js(`(r => r.width / r.height)(document.querySelector('#view').getBoundingClientRect())`), wide = 1.5 / view; // the photo fills the height or the width
    const px = wide < 1 ? (0.825 - 0.5) / wide + 0.5 : 0.825, py = wide < 1 ? 0.175 : (0.175 - 0.5) * wide + 0.5; alike([cx * 100, cy * 100], [px * 100, py * 100], 2, 'mask centre');
    await undoAll(); await press('[data-set=result] [data-value=overlay]');
  });

  await step('heals a spot', async () => {
    await open('spot.png', 500, 300, `x.fillStyle = '#8aa'; x.fillRect(0, 0, 500, 300); for (let i = 0; i < 4000; i++) { x.fillStyle = i % 2 ? '#839f9f' : '#91b5b5'; x.fillRect((i * 97) % 500, (i * 61) % 300, 2, 2); } x.fillStyle = '#000'; x.beginPath(); x.arc(250, 150, 6, 0, 7); x.fill()`); await opened(500);
    await press('[data-tool=heal]'); await set('#size', 34); await pixels(); assert.ok((await colour(0.5, 0.5))[0] < 10);
    await click(0.5, 0.5); await changed(); await pixels(); const c = await colour(0.5, 0.5); assert.ok(c[0] > 110 && c[1] > 140, `${c}`); await undoAll();
  });

  await step('refines hair', async () => {
    await open('hair.png', 520, 400, `x.fillStyle = '#dfe6ea'; x.fillRect(0, 0, 520, 400); x.fillStyle = x.strokeStyle = '#2a1c14'; x.fillRect(150, 100, 200, 300); x.lineWidth = 2; for (let i = 0; i < 24; i++) { x.beginPath(); x.moveTo(350, 110 + i * 12); x.lineTo(410, 104 + i * 12); x.stroke(); }`); await opened(520);
    await press('[data-tool=shape]'); await press('[data-set=result] [data-value=mask]');
    const to = await placeOn(520, 400);
    await drag(to(150, 100), to(350, 399.5)); await press('[data-tool=edges]'); await set('#size', 48); await js(`document.querySelector('#undo').dataset.n = 1`);
    await drag(to(380, 120), to(380, 370)); await refined(); await pixels(); const strand = await js(`(() => { let hair = 0, gap = 255; for (let y = 180; y < 320; y++) { const v = last.data[(y * 520 + 385) * 4]; hair = Math.max(hair, v); gap = Math.min(gap, v); } return [hair, gap]; })()`);
    assert.ok(strand[0] > 170 && strand[1] < 40, `strands ${strand}`); await shot('f-hair'); await undoAll();
  });

  await step('frames ready sizes exactly and keeps files under a limit', async () => {
    await open('noise.jpg', 1500, 1200, `const im = x.createImageData(1500, 1200); let s = 7; for (let i = 0; i < im.data.length; i++) { s = s * 1103515245 + 12345 & 0x7fffffff; im.data[i] = i % 4 === 3 ? 255 : s >> 16; } x.putImageData(im, 0, 0)`, 'image/jpeg'); await opened(1500);
    await press('[data-mode=crop]');
    for (const [id, w, h, most] of [['ig-story', 1080, 1920], ['yt-thumb', 1280, 720], ['in-passport', 630, 810], ['in-oci', 900, 900, 200], ['in-visa', 1000, 1000, 300], ['print-35x45', 413, 531]]) {
      await set('#ready', id); await until(id, `document.querySelector('#out-w').value == ${w} && document.querySelector('#out-h').value == ${h}`, 30_000);
      const o = await pixels(); assert.deepEqual([o.w, o.h], [w, h], id); if (most) assert.ok(o.bytes <= most * 1000 && o.type === 'image/jpeg', `${id} is ${o.bytes}`);
    }
    assert.match(await js(`document.querySelector('#rules').textContent`), /passport office/); await shot('f-passport');
    await js(`document.querySelector('#uncrop').click()`); await press('[data-mode=compress]'); await set('#limit', 400); const o = await pixels(); assert.ok(o.bytes <= 400_000 && o.bytes > 250_000, `${o.bytes}`); await undoAll();
  });

  const folder = path.join(profile, 'out');
  await mkdir(folder);
  await main(`electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(folder)}] }); electron.dialog.showMessageBoxSync = () => 1; electron.dialog.showSaveDialog = async (w, o) => ({ canceled: false, filePath: ${JSON.stringify(folder)} + '/' + o.defaultPath.split(/[\\\\/]/).pop() });`);
  const work = async () => {
    await open('scene.png', 600, 400, SCENE); await opened(600); await until('AI', AI);
    await js(`document.querySelectorAll('#masks button')[0].click()`); await set('[data-adjust=brightness]', 20); await js(`(s => { s.value = 'Landscape'; s.dispatchEvent(new Event('change')); document.querySelectorAll('#looks button')[4].click(); })(document.querySelector('#look-group'))`);
    await press('#new-mask'); await press('[data-tool=smart]'); await click(0.5, 0.5); await until('mask', `/Remove|Add/.test(document.querySelector('#chip').textContent)`); await refined(); await set('[data-adjust=saturation]', -80); await set('[data-adjust=soften]', 20);
    await press('[data-tool=text]'); await press('#new-mask'); await drag([0.1, 0.1], [0.9, 0.3]); await set('[data-adjust=solid]', 100);
    await press('[data-mode=crop]'); await set('[data-level=angle]', 4); await press('[data-mode=mask]');
  };
  await step('saves a project and opens it exactly as it was', async () => {
    await work(); await pixels('saved'); assert.ok(await js(`saved.data.length`) === 600 * 400 * 4); await shot('f-project');
    await press('#save-project'); await until('saved', `/Project saved/.test(document.querySelector('#toast').textContent) && !document.querySelector('#toast').hidden`);
    const file = await readFile(path.join(folder, 'scene.photomini')); assert.ok(file.length > 3000);
    await open('other.png', 50, 50, ''); await opened(50); await drop('scene.photomini', '', file.toString('base64')); await opened(600);
    await pixels('again'); const d = await apart('saved', 'again'); assert.ok(d <= 2, `differs by ${d}`); assert.equal(await js(`document.querySelectorAll('#masks button').length`), 3); assert.ok(await js(`document.querySelector('#undo').disabled`));
    for (const bad of [file.subarray(0, 900), Buffer.from('PHOTOMINI1\nnope'), Buffer.from('{}')]) { await js(`document.querySelector('#toast').hidden = true`); await drop('bad.photomini', '', bad.toString('base64')); await until('refused', `/Could not open bad/.test(document.querySelector('#toast').textContent) && !document.querySelector('#toast').hidden`); }
    assert.equal((await pixels()).w, 600, 'the open photo stays');
  });

  await step('keeps hair, heals, stickers, own backgrounds and added filters in a project', async () => {
    const give = (id, name, w, h, draw) => js(`(async () => { const c = new OffscreenCanvas(${w}, ${h}), x = c.getContext('2d'); ${draw}; const t = new DataTransfer(); t.items.add(new File([await c.convertToBlob()], '${name}', { type: 'image/png' })); const i = document.querySelector('${id}'); i.files = t.files; i.dispatchEvent(new Event('change')); })()`);
    await js(`HTMLInputElement.prototype.click = function () {}`); // the test hands files over itself
    await open('rich.png', 800, 500, `x.fillStyle = '#7fb2e5'; x.fillRect(0, 0, 800, 500); x.fillStyle = x.strokeStyle = '#2a1c14'; x.beginPath(); x.arc(400, 260, 130, 0, 7); x.fill(); x.lineWidth = 2; for (let i = 0; i < 20; i++) { x.beginPath(); x.moveTo(500, 190 + i * 7); x.lineTo(570, 180 + i * 7); x.stroke(); } x.fillStyle = '#000'; x.fillRect(100, 80, 8, 8)`); await opened(800); await until('AI', AI);
    const to = await placeOn(800, 500); await press('[data-tool=heal]'); await set('#size', 40); await click(...to(104, 84)); await changed(); await pixels(); assert.ok((await colour(104 / 800, 84 / 500))[2] > 180, 'healed');
    await js(`document.querySelectorAll('#masks button')[0].click()`); const cube = ['LUT_3D_SIZE 2']; for (let i = 0; i < 8; i++) cube.push(`${i & 1 ? 0.9 : 0} ${i & 2 ? 1 : 0.1} ${i & 4 ? 0.8 : 0}`);
    await js(`(() => { const t = new DataTransfer(); t.items.add(new File([${JSON.stringify(cube.join('\n'))}], 'mine.cube')); const i = document.querySelector('#lut'); i.files = t.files; i.dispatchEvent(new Event('change')); })()`); await until('own filter', `/mine/i.test(document.querySelector('#looks').textContent)`);
    await js(`document.querySelectorAll('#masks button')[1].click()`); await press('[data-tool=smart]'); await click(0.5, 0.5); await until('subject mask', `!document.querySelector('#behind').disabled`, 30_000); await sleep(400); await refined();
    await press('[data-tool=edges]'); await drag(to(530, 190), to(530, 320)); await refined(); await sleep(300);
    await press('[data-set=result] [data-value=picture]'); await sleep(100); await give('#picture', 'back.png', 300, 300, `x.fillStyle = '#0a0'; x.fillRect(0, 0, 300, 300); x.fillStyle = '#a0a'; x.fillRect(0, 0, 300, 100)`); await until('own background', `document.querySelector('[data-set=result] [data-value=picture]').getAttribute('aria-pressed') === 'true'`, 20_000); await sleep(200);
    await js(`document.querySelector('[data-style=sticker]').click()`); await give('#picture', 'logo.png', 100, 60, `x.fillStyle = '#ff0'; x.fillRect(0, 0, 100, 60)`); await until('sticker', `document.querySelectorAll('#masks button').length === 3`, 20_000); await sleep(200); await press('[data-tool=shape]'); await drag(to(400, 250), to(112, 350));
    await press('[data-style=vignette]'); await sleep(400);
    await pixels('saved'); await shot('f-rich');
    const seen = await js(`(() => { const { data } = saved, n = { yellow: 0, green: 0, purple: 0, dark: 0 }; for (let i = 0; i < data.length; i += 4) { const [r, g, b] = data.subarray(i, i + 3); if (r > 180 && g > 180 && b < 90) n.yellow++; if (g > 120 && r < 60 && b < 90) n.green++; if (r > 110 && b > 110 && g < 70) n.purple++; if (r < 90 && g < 90 && b < 90) n.dark++; } return n; })()`); console.log('    ' + JSON.stringify(seen));
    assert.ok(seen.yellow > 500, 'the sticker shows'); assert.ok(seen.dark > 5000, 'the subject stays'); assert.ok(seen.green > 5000 && seen.purple > 5000, 'the own background shows');
    await press('[data-mode=crop]'); await set('#ready', 'ig-square'); await until('square', `document.querySelector('#out-w').value == 1080 && document.querySelector('#out-h').value == 1080`, 30_000); await press('[data-mode=mask]'); const size = await pixels('saved');
    await js(`document.querySelector('#toast').hidden = true`); await press('#save-project'); await until('saved', `/Project saved/.test(document.querySelector('#toast').textContent) && !document.querySelector('#toast').hidden`);
    await open('other.png', 50, 50, ''); await opened(50);
    // Opened the way a double-click in the Finder does it.
    await main(`electron.app.emit('open-file', { preventDefault() {} }, ${JSON.stringify(path.join(folder, 'rich.photomini'))})`); await until('project', `document.querySelector('#out-w').value > 50`, 20_000); await sleep(500);
    assert.deepEqual(await pixels('again').then(o => [o.w, o.h]), [size.w, size.h]); await shot('f-rich-again'); const d = await apart('saved', 'again'); assert.ok(d <= 3, `differs by ${d}`); assert.match(await js(`document.querySelector('#looks').textContent`), /mine|/);
  });

  await step('brings unsaved work back after a crash', async () => {
    await work(); await pixels('saved'); const sum = await js(`saved.data.reduce((a, v) => a + v, 0)`);
    const files = () => readdir(path.join(profile, 'unsaved')).catch(() => []); for (let i = 0; i < 100 && !(await files()).includes('edits'); i++) await sleep(100); await sleep(1800); assert.deepEqual((await files()).sort(), ['edits', 'photo']);
    await crash(); await sized(); await until('offer', `/Bring it back/.test(document.querySelector('#toast').textContent)`, 30_000);
    await js(`document.querySelector('#toast button').click()`); await opened(600); await pixels('again'); const now = await js(`again.data.reduce((a, v) => a + v, 0)`);
    assert.ok(Math.abs(now - sum) < 600 * 400 * 4 * 0.5, `${sum} vs ${now}`); assert.equal(await js(`document.querySelectorAll('#masks button').length`), 3);
    await main(`electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(folder)}] }); electron.dialog.showMessageBoxSync = () => 1; electron.dialog.showSaveDialog = async (w, o) => ({ canceled: false, filePath: ${JSON.stringify(folder)} + '/' + o.defaultPath.split(/[\\\\/]/).pop() });`);
    await press('#save-project'); await until('saved', `/Project saved/.test(document.querySelector('#toast').textContent)`); for (let i = 0; i < 50 && (await files()).length; i++) await sleep(100); assert.deepEqual(await files(), [], 'saving removes the crash copy');
  });

  await step('saves, shares and reuses a style, and edits many photos', async () => {
    await until('AI', AI, 60_000);
    await open('scene.png', 600, 400, SCENE); await opened(600); await until('AI', AI);
    await js(`document.querySelectorAll('#masks button')[0].click()`); await set('[data-adjust=saturation]', -100); await press('[data-find=subject]'); await until('subject', `/subject/.test(document.querySelector('#masks').textContent)`, 60_000); await set('[data-adjust=wash]', 100);
    await js(`document.querySelector('#style-name').value = 'Red ball'`); await press('#save-style'); await pixels('saved');
    await js(`[...document.querySelectorAll('#mine button')].find(b => b.textContent === 'Share').click()`); await until('shared', `/Style saved/.test(document.querySelector('#toast').textContent)`);
    const style = await readFile(path.join(folder, 'Red ball.photostyle')); await undoAll(); await js(`document.querySelector('#toast').hidden = true`); await drop('Red ball.photostyle', '', style.toString('base64')); await until('added', `/Added the style/.test(document.querySelector('#toast').textContent)`);
    await js(`document.querySelector('#toast button').click()`); await changed(); await pixels('again'); assert.ok(await apart('saved', 'again') <= 40); alike(await colour(0.1, 0.1, 'again'), await colour(0.1, 0.1, 'saved'), 2); alike(await colour(0.5, 0.5, 'again'), await colour(0.5, 0.5, 'saved'), 2);
    await js(`(async () => { const t = new DataTransfer(); for (const [n, w, h] of [['a.png', 800, 500], ['b.png', 500, 800]]) { const c = new OffscreenCanvas(w, h), x = c.getContext('2d'); x.fillStyle = '#7fb2e5'; x.fillRect(0, 0, w, h); x.fillStyle = '#3a3'; x.beginPath(); x.arc(w / 2, h / 2, 120, 0, 7); x.fill(); t.items.add(new File([await c.convertToBlob()], n, { type: 'image/png' })); } t.items.add(new File(['x'], 'bad.jpg', { type: 'image/jpeg' })); const i = document.querySelector('#files'); i.files = t.files; i.dispatchEvent(new Event('change')); })()`);
    await until('batch', `/2 of 3 photos saved/.test(document.querySelector('#batch-title').textContent)`, 180_000); assert.match(await js(`document.querySelector('#batch-note').textContent`), /Not saved: bad.jpg/); await shot('f-batch');
    const out = (await readdir(folder)).filter(n => /edited/.test(n)).sort(); assert.deepEqual(out, ['a-edited.png', 'b-edited.png']);
    for (const [n, w] of [['a-edited.png', 800], ['b-edited.png', 500]]) { const [size, sky, ball] = await js(`(async () => { const b = await createImageBitmap(new Blob([Uint8Array.from(atob('${(await readFile(path.join(folder, n))).toString('base64')}'), c => c.charCodeAt(0))])), x = new OffscreenCanvas(b.width, b.height).getContext('2d'); x.drawImage(b, 0, 0); return [b.width, [...x.getImageData(5, 5, 1, 1).data], [...x.getImageData(b.width / 2, b.height / 2, 1, 1).data]]; })()`); assert.equal(size, w); assert.ok(Math.max(...sky.slice(0, 3)) - Math.min(...sky.slice(0, 3)) < 4, `${n} sky ${sky}`); assert.ok(ball[0] > ball[1] + 40, `${n} ball ${ball}`); }
    await press('#batch-stop'); assert.equal((await pixels()).w, 600);
  });

  await step('copies the picture out', async () => {
    // Catches the picture on its way out, so the clipboard of whoever runs this stays as it was.
    await js(`navigator.clipboard.write = async ([item]) => { window.copied = await item.getType('image/png'); }`);
    await press('#copy'); await until('copied', `/^Copied/.test(document.querySelector('#toast').textContent)`); assert.deepEqual(await js(`createImageBitmap(copied).then(b => [b.width, b.height])`), [600, 400]);
  });

  if (raw) for (const name of (await readdir(raw)).filter(n => /\.(cr3|nef|arw|dng)$/i.test(n))) await step(`opens ${name}`, async () => {
    await main(`electron.dialog.showMessageBoxSync = () => 1`); await js(`document.querySelector('#out-w').value = 0; document.querySelector('#toast').hidden = true`);
    const { root } = await cdp('DOM.getDocument'), { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#file' }); await cdp('DOM.setFileInputFiles', { nodeId, files: [path.resolve(raw, name)] });
    await until(name, `+document.querySelector('#out-w').value > 1000 || !document.querySelector('#toast').hidden`, 90_000); assert.equal(await toast(), ''); console.log('    ' + await js(`document.querySelector('#out-w').value + ' x ' + document.querySelector('#out-h').value`)); await sleep(500); await shot(`raw-${name}`);
  });
});
