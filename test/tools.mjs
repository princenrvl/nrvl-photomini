// The view tools, history, ideas, light, erasing, matching, bokeh, moving photos, print sheets and lessons.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AI, at, cdp, device, drag, drop, js, main, mouse, press, profile, refined, run, shot, sleep, step, undoAll, until } from './app.mjs';

const open = async (name, w, h, draw) => { await js(`(async () => { const c = new OffscreenCanvas(${w}, ${h}), x = c.getContext('2d'); ${draw}; const t = new DataTransfer(); t.items.add(new File([await c.convertToBlob({ type: 'image/png' })], '${name}', { type: 'image/png' })); dispatchEvent(new DragEvent('drop', { dataTransfer: t })); })()`); await until(name, `document.querySelector('#out-w').value == ${w}`); await until('AI', AI, 180_000); };
const pixels = (name = 'last') => js(`(async () => { const b = await createImageBitmap(await (await import('./app.js')).makeFile()), x = new OffscreenCanvas(b.width, b.height).getContext('2d'); x.drawImage(b, 0, 0); window['${name}'] = x.getImageData(0, 0, b.width, b.height); return [b.width, b.height]; })()`);
const colour = (x, y, name = 'last') => js(`(({ data, width, height }) => { const i = (Math.floor(${y} * height) * width + Math.floor(${x} * width)) * 4; return [...data.slice(i, i + 4)]; })(window['${name}'])`);
const same = (a, b) => js(`${a}.data.every((v, i) => v === ${b}.data[i])`);
const set = (selector, v) => js(`(e => { e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })(document.querySelector(${JSON.stringify(selector)}))`);
const click = async (x, y) => { const p = await at(x, y); await mouse('mouseMoved', ...p); await mouse('mousePressed', ...p); await mouse('mouseReleased', ...p); };
const text = selector => js(`document.querySelector('${selector}').textContent`);
const undone = () => js(`document.querySelector('#undo').disabled`);
// Where a photo pixel is in the view, as fractions, while the photo fits the window.
const place = async (w, h) => { const [vw, vh] = await js(`(r => [r.width, r.height])(document.querySelector('#view').getBoundingClientRect())`), k = Math.min(vw / w, vh / h); return (x, y) => [0.5 + (x - w / 2) * k / vw, 0.5 + (y - h / 2) * k / vh]; };
const give = (name, draw) => js(`(async () => { const c = new OffscreenCanvas(300, 200), x = c.getContext('2d'); ${draw}; const t = new DataTransfer(); t.items.add(new File([await c.convertToBlob()], '${name}', { type: 'image/png' })); const i = document.querySelector('#picture'); i.files = t.files; i.dispatchEvent(new Event('change')); })()`);
const BALL = `const g = x.createLinearGradient(0, 0, 0, 600); g.addColorStop(0, '#7fb2e5'); g.addColorStop(1, '#cfe0ea'); x.fillStyle = g; x.fillRect(0, 0, 900, 600); x.fillStyle = '#5b7d4a'; x.fillRect(0, 420, 900, 180); for (let i = 0; i < 6000; i++) { x.fillStyle = i % 2 ? '#4f7040' : '#678a55'; x.fillRect((i * 97) % 900, 420 + (i * 61) % 180, 3, 3); }`;
const ball = (x, y, r) => `x.fillStyle = '#b22'; x.beginPath(); x.arc(${x}, ${y}, ${r}, 0, 7); x.fill();`;

run(async () => {
  await until('start', `!!document.querySelector('#version')?.textContent`);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1240, height: 800, deviceScaleFactor: 1, mobile: false });
  if (device) await press(`[data-set=device] [data-value=${device}]`);
  await js(`HTMLInputElement.prototype.click = function () {}`); // the test hands files over itself
  const folder = path.join(profile, 'out');
  await mkdir(folder);
  await main(`electron.dialog.showMessageBoxSync = () => 1; electron.dialog.showSaveDialog = async (w, o) => ({ canceled: false, filePath: ${JSON.stringify(folder)} + '/' + o.defaultPath.split(/[\\\\/]/).pop() });`);
  await step('opens two balls', async () => { await open('balls.png', 900, 600, BALL.replaceAll('420', '480') + ball(300, 230, 110) + ball(690, 210, 90)); });
  const to = await place(900, 600), zoomed = async () => parseFloat(await text('#zoom'));

  await step('moves and zooms without masking', async () => {
    await press('[data-tool=move]'); const fitted = await zoomed(); await click(...to(300, 230)); assert.ok(await undone(), 'a click masks nothing');
    await press('#zoom-in'); await press('#zoom-in'); await sleep(60); const near = await zoomed(); assert.ok(near > fitted * 1.4, `${fitted} to ${near}`);
    const middle = () => js(`(() => { const v = document.querySelector('#view'), c = new OffscreenCanvas(1, 1).getContext('2d'); c.drawImage(v, v.width / 2 - 1, v.height / 2 - 1, 2, 2, 0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data]; })()`), was = await middle();
    await drag([0.5, 0.5], [0.72, 0.45]); await sleep(60); const now = await middle(); assert.ok(now[2] < was[2] - 100, `the red ball moved into the middle, ${was} to ${now}`); assert.ok(await undone());
    await press('[data-tool=shape]'); await drag([0.45, 0.45], [0.55, 0.55]); await sleep(60); assert.equal(await zoomed(), near, 'masking keeps the zoom'); await undoAll();
    await press('#zoom'); await sleep(60); assert.equal(await text('#zoom'), '100%'); await press('#fit'); await sleep(60); assert.equal(await zoomed(), fitted);
    await press('[data-mode=resize]'); await press('#zoom-in'); await drag([0.5, 0.5], [0.4, 0.5]); await press('#fit'); await press('[data-mode=mask]');
  });

  await step('compares with a line that can be dragged', async () => {
    await js(`document.querySelectorAll('#masks button')[0].click()`); await set('[data-adjust=saturation]', -100); await press('#wipe'); await sleep(80);
    const seen = (x, y) => js(`(() => { const v = document.querySelector('#view'), c = new OffscreenCanvas(1, 1).getContext('2d'); c.drawImage(v, v.width * ${x}, v.height * ${y}, 1, 1, 0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data]; })()`), grey = c => Math.max(...c.slice(0, 3)) - Math.min(...c.slice(0, 3)) < 6;
    assert.ok(!grey(await seen(...to(300, 230))) && grey(await seen(...to(690, 210))), 'the original is on the left'); await shot('n-slider');
    await drag([0.5, 0.5], to(150, 300)); await sleep(80); assert.ok(grey(await seen(...to(300, 230)))); await pixels(); assert.ok(grey(await colour(0.05, 0.1)), 'the file is all edited');
    await press('#wipe');
  });

  await step('lists every step and goes back to any', async () => {
    await set('[data-adjust=brightness]', 30); await press('[data-tool=radial]'); await drag([0.4, 0.4], [0.5, 0.6]); await js(`document.querySelector('#history').showPopover()`); await sleep(100);
    const list = () => js(`[...document.querySelectorAll('#steps button')].map(b => b.textContent)`); assert.deepEqual(await list(), ['Opened photo', 'Saturation -100', 'Brightness 30', 'Radial mask']); await shot('n-history');
    await js(`document.querySelectorAll('#steps button')[1].click()`); assert.equal(await js(`document.querySelector('[data-adjust=brightness]').value`), '0'); assert.equal((await list()).length, 4);
    await js(`document.querySelectorAll('#steps button')[3].click()`); assert.equal(await js(`document.querySelectorAll('#masks button').length`), 2 + 0); assert.ok(await js(`document.querySelector('#redo').disabled`));
    await js(`document.querySelectorAll('#steps button')[0].click()`); assert.ok(await undone()); await js(`document.querySelector('#history').hidePopover()`);
  });

  await step('finds every subject, and keeps them in front', async () => {
    await press('[data-tool=smart]'); await press('[data-find=subjects]'); await until('subjects', `/subjects/.test(document.querySelector('#masks').textContent)`, 120_000); await refined(); await press('[data-set=result] [data-value=mask]'); await pixels(); await shot('n-subjects');
    for (const [x, y] of [[300, 230], [690, 210]]) assert.ok((await colour(x / 900, y / 600))[0] > 220, `the ball at ${x}`); for (const [x, y] of [[495, 230], [60, 60], [480, 560]]) assert.ok((await colour(x / 900, y / 600))[0] < 30, `the backdrop at ${x}`);
    await undoAll(); await press('[data-set=result] [data-value=overlay]'); await press('[data-tool=linear]'); await drag(to(450, 5), to(450, 590)); await press('#behind'); await until('behind', `document.querySelectorAll('#undo:not(:disabled)').length`); await sleep(400);
    await set('[data-adjust=brightness]', -80); await pixels(); assert.ok((await colour(300 / 900, 230 / 600))[0] > 165, 'a ball stays bright'); const sky = await colour(0.02, 0.05); assert.ok(sky[0] < 100, `the sky is darker ${sky}`); await undoAll();
  });

  await step('offers masks as pictures', async () => {
    await press('[data-set=result] [data-value=overlay]'); await js(`document.querySelector('#find').showPopover()`); await until('ideas', `!document.querySelector('#ideas .wait')`, 120_000); await shot('n-ideas');
    const shown = await js(`[...document.querySelectorAll('#ideas button')].filter(b => !b.hidden).map(b => b.textContent)`); console.log('    ' + shown.join(', ')); assert.ok(['Main subject', 'All subjects', 'Shadows', 'Highlights', 'Near', 'Far'].every(n => shown.includes(n))); assert.ok(!shown.includes('Face'), 'nothing that is not there');
    const r = await js(`(r => [r.x + 20, r.y + 20])(document.querySelector('[data-idea^="light 0 "]').getBoundingClientRect())`), film = () => js(`document.querySelector('#view').toDataURL().length`), plain = await film(); await mouse('mouseMoved', ...r); await sleep(120); assert.notEqual(await film(), plain, 'pointing shows it'); await press('[data-idea^="light 0 "]'); await until('added', `!document.querySelector('#undo').disabled`); await undoAll();
  });

  await step('moves a light around', async () => {
    await press('[data-tool=lamp]'); await until('distance', `!/Measuring/.test(document.querySelector('#hint').textContent)`, 60_000); await pixels('plain'); const light = async (x, y, n = 'last') => (await colour(x / 900, y / 600, n)).slice(0, 3).reduce((a, b) => a + b);
    await click(...to(240, 200)); await until('light', `!document.querySelector('#undo').disabled`); await pixels(); const [l, r] = [await light(300, 230) - await light(300, 230, 'plain'), await light(690, 210) - await light(690, 210, 'plain')]; assert.ok(l > 20 && l > r * 2, `${l} and ${r}`); await shot('n-light');
    await drag(to(240, 200), to(640, 190)); await sleep(200); await pixels(); const r2 = await light(690, 210) - await light(690, 210, 'plain'), l2 = await light(240, 200) - await light(240, 200, 'plain'); assert.ok(r2 > 20 && r2 > l2, `${r2} and ${l2}`); await shot('n-light-moved');
    assert.equal(await js(`document.querySelectorAll('#masks button').length`), 2, 'one light, one mask');
    // The light survives a project file.
    await pixels('saved'); await press('#save-project'); await until('saved', `/Project saved/.test(document.querySelector('#toast').textContent)`); const file = (await readFile(path.join(folder, 'balls.photomini'))).toString('base64'); await undoAll(); await js(`document.querySelector('#out-w').value = 0`); await drop('balls.photomini', '', file); await until('opened', `document.querySelector('#out-w').value == 900`); await until('AI', AI, 60_000); await pixels('again');
    // Storing the light rounds a few pixels, so count the ones that are visibly off instead of looking at the worst one.
    const { most, share } = await js(`(() => { let most = 0, off = 0; saved.data.forEach((v, i) => { const d = Math.abs(v - again.data[i]); most = Math.max(most, d); off += d > 2; }); return { most, share: off / saved.data.length }; })()`); assert.ok(most <= 8 && share < 0.001, `differs by up to ${most}, ${share} of the picture`);
  });

  await step('erases a thing, by click and by outline', async () => {
    await open('erase.png', 900, 600, BALL + ball(300, 330, 60) + ball(690, 300, 40)); await press('[data-tool=erase]'); await pixels('plain'); assert.ok((await colour(690 / 900, 0.5, 'plain'))[0] > 150);
    const p = await at(...to(690, 300)); await mouse('mouseMoved', ...p); await until('chip', `/Erase/.test(document.querySelector('#chip').textContent) && !document.querySelector('#chip').hidden`); await shot('n-erase-hover'); await mouse('mousePressed', ...p); await mouse('mouseReleased', ...p); await until('erased', `!document.querySelector('#undo').disabled`, 60_000); await refined(); await pixels(); await shot('n-erased');
    const [r, g, b] = await colour(690 / 900, 0.5); assert.ok(b > 150 && r < 215 && b > r, `sky again ${[r, g, b]}`); assert.ok((await colour(300 / 900, 330 / 600))[0] > 150, 'the other ball stays');
    const ring = [[215, 330], [240, 240], [340, 240], [390, 330], [340, 410], [240, 410]]; await mouse('mouseMoved', ...await at(...to(...ring[0]))); await mouse('mousePressed', ...await at(...to(...ring[0]))); for (const q of [...ring.slice(1), ring[0]]) await mouse('mouseMoved', ...await at(...to(...q)), { buttons: 1 }); await mouse('mouseReleased', ...await at(...to(...ring[0]))); await sleep(100); await refined(); await until('erased', `!/Erasing/.test(document.querySelector('#hint').textContent)`); await pixels(); const c = await colour(300 / 900, 330 / 600); assert.ok(c[2] > c[0], `${c}`); await shot('n-erased-2');
    await undoAll(); await pixels(); assert.ok(await same('plain', 'last'), 'undo brings all back');
  });

  await step('matches the colours of another photo', async () => {
    await js(`document.querySelectorAll('#masks button')[0].click()`); await press('#match'); await give('sunset.png', `const g = x.createLinearGradient(0, 0, 0, 200); g.addColorStop(0, '#e8a03c'); g.addColorStop(1, '#5a1f10'); x.fillStyle = g; x.fillRect(0, 0, 300, 200)`); await until('matched', `/Like sunset/.test(document.querySelector('#looks [aria-pressed=true]').textContent)`, 20_000);
    await pixels(); const c = await colour(0.05, 0.1), was = await colour(0.05, 0.1, 'plain'); assert.ok(c[0] > c[2] + 40 && was[2] > was[0], `${was} to ${c}`); await shot('n-match'); await undoAll();
  });

  await step('turns lights into discs, behind the subject only', async () => {
    await open('lights.png', 900, 600, `x.fillStyle = '#10141c'; x.fillRect(0, 0, 900, 600); x.fillStyle = '#ffd9a0'; for (let i = 0; i < 26; i++) { x.beginPath(); x.arc(40 + (i * 137) % 860, 40 + (i * 71) % 300, 5, 0, 7); x.fill(); } ${ball(450, 380, 130)}`); await js(`document.querySelectorAll('#masks button')[0].click()`); await pixels('plain'); await set('[data-adjust=bokeh]', 60); await pixels();
    const lit = n => js(`(() => { let k = 0; for (let i = 0; i < ${n}.data.length; i += 4) k += ${n}.data[i + 1] > 60; return k; })()`); const [a, b] = [await lit('plain'), await lit('last')]; assert.ok(b > a * 4, `${a} to ${b} lit`); await shot('n-bokeh-all'); const fast = await colour(0.5, 0.633);
    await js(`import('./grade.mjs').then(m => m.useSoftware(true))`); await set('[data-adjust=bokeh]', 61); await pixels(); assert.ok(await lit('last') > a * 4, 'without a graphics chip too'); (await colour(0.5, 0.633)).forEach((v, i) => assert.ok(Math.abs(v - fast[i]) < 14)); await js(`import('./grade.mjs').then(m => m.useSoftware(false))`);
    await undoAll(); await press('[data-style=bokeh]'); await until('style', `!document.querySelector('#undo').disabled`, 60_000); await sleep(300); await pixels(); const mid = await colour(0.5, 0.633); assert.ok(mid[0] > 160 && mid[1] < 60, `the subject stays sharp ${mid}`); await shot('n-bokeh'); await undoAll();
  });

  await step('saves a moving photo as a video', async () => {
    await open('move.png', 901, 601, BALL + ball(450, 330, 130)); await js(`document.querySelector('#moving-open').click()`); await until('scene', `document.querySelector('#moving').open`, 60_000); await sleep(400);
    const frame = t => js(`(() => { const c = document.querySelector('#moving-view canvas'), x = new OffscreenCanvas(90, 60).getContext('2d'); x.drawImage(c, 0, 0, 90, 60); return [...x.getImageData(0, 0, 90, 60).data].reduce((a, v, i) => (a * 31 + v) % 1000003, 7); })()`); const a = await frame(); await sleep(500); assert.notEqual(await frame(), a, 'the preview moves'); await shot('n-moving');
    await press('#save-moving'); await until('video', `!document.querySelector('#moving').open`, 40_000); const file = (await readdir(folder)).find(n => /^move-moving\.(mp4|webm)$/.test(n)), bytes = await readFile(path.join(folder, file)); console.log(`    ${file}, ${Math.round(bytes.length / 1000)} KB`); assert.ok(bytes.length > 20_000);
    assert.ok(/mp4/.test(file) ? bytes.subarray(4, 8).toString() === 'ftyp' : bytes.readUInt32BE(0) === 0x1a45dfa3);
  });

  await step('fills a sheet with passport photos', async () => {
    await open('face.png', 1200, 1500, BALL.replaceAll('900', '1200') + ball(600, 600, 200)); await press('[data-mode=crop]'); assert.ok(await js(`document.querySelector('#print-sheet').hidden`)); await set('#ready', 'print-35x45'); await until('size', `document.querySelector('#out-w').value == 413`, 30_000);
    await press('#print-sheet'); await until('sheet', `document.querySelector('#sheet').open`); assert.match(await text('#sheet-note'), /^8 photos of 35 × 45 mm/); await shot('n-sheet'); await press('#save-sheet'); await until('saved', `!document.querySelector('#sheet').open`, 20_000);
    const b = await readFile(path.join(folder, 'face-print-sheet.jpg')); assert.equal(b.readUInt16BE(14), 300, 'dots per inch'); assert.deepEqual(await js(`createImageBitmap(new Blob([Uint8Array.from(atob('${b.toString('base64')}'), c => c.charCodeAt(0))])).then(b => [b.width, b.height])`), [1800, 1200]); await press('[data-mode=mask]'); await undoAll();
  });

  await step('teaches a linear mask step by step', async () => {
    await js(`document.querySelector('[data-lesson=linear]').click()`); const at1 = () => text('#lesson-step'); assert.equal(await at1(), 'Step 1 of 4'); await shot('n-lesson'); await press('[data-tool=linear]'); assert.equal(await at1(), 'Step 2 of 4');
    const q = await place(1200, 1500); await drag(q(600, 20), q(600, 700)); assert.equal(await at1(), 'Step 3 of 4'); await set('[data-adjust=brightness]', -45); assert.equal(await at1(), 'Step 4 of 4'); await drag(q(600, 360), q(600, 500)); assert.equal(await at1(), 'Done'); await shot('n-lesson-done'); await press('#lesson-end'); assert.ok(await js(`document.querySelector('#lesson').hidden && !document.querySelector('.here')`)); await undoAll();
  });

  await step('keeps everything inside the smallest window', async () => {
    for (const [w, h] of [[820, 560], [1240, 800]]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(120);
      for (const id of ['find', 'history', 'lessons', 'more', 'styles']) { await js(`document.querySelector('#${id}').showPopover()`); await sleep(60); const r = await js(`(r => [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom])(document.querySelector('#${id}').getBoundingClientRect())`); assert.ok(r.every(v => v >= 0), `${id} at ${w} px ${r}`); if (w === 820) await shot(`n-small-${id}`); await js(`document.querySelector('#${id}').hidePopover()`); }
      await press('[data-mode=crop]'); await set('#ready', 'print-35x45'); await sleep(200); for (const [button, id] of [['#print-sheet', 'sheet'], ['#moving-open', 'moving']]) { await press(button); await until(id, `document.querySelector('#${id}').open`, 30_000); await sleep(100); const r = await js(`(d => { const r = d.getBoundingClientRect(); return [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom, d.clientHeight - d.scrollHeight + 1]; })(document.querySelector('#${id}'))`); assert.ok(r.every(v => v >= 0), `${id} at ${w} px ${r}`); if (w === 820) await shot(`n-small-${id}`); await js(`document.querySelector('#${id}').close()`); } await press('[data-mode=mask]'); await undoAll();
    }
  });
  // A pale scene that gets hazier towards the top, with fine stripes, dark posts and a warm cast.
  const HAZY = `for (let i = 0; i < 900; i += 3) { x.fillStyle = i % 2 ? '#7a5c30' : '#8a6c40'; x.fillRect(i, 0, 3, 600); } for (let i = 0; i < 9; i++) { x.fillStyle = '#1c1408'; x.fillRect(40 + i * 100, 100, 20, 500); } const g = x.createLinearGradient(0, 0, 0, 600); g.addColorStop(0, 'rgba(226, 214, 186, .85)'); g.addColorStop(1, 'rgba(226, 214, 186, .1)'); x.fillStyle = g; x.fillRect(0, 0, 900, 600); x.fillStyle = '#c8b48c'; x.fillRect(420, 260, 60, 60);`;
  const slider = (k, v) => set(`[data-adjust=${k}]`, v), value = k => js(`+document.querySelector('[data-adjust=${k}]').value`), software = on => js(`import('./grade.mjs').then(m => m.useSoftware(${on}))`);
  // How much neighbouring pixels differ in a box, and how light it is.
  const detail = (x0, y0, x1, y1) => js(`(({ data, width: w, height: h }) => { let d = 0, l = 0, n = 0; for (let y = Math.floor(${y0} * h); y < ${y1} * h; y++) for (let x = Math.floor(${x0} * w); x < ${x1} * w; x++) { const i = (y * w + x) * 4; d += Math.abs(data[i] - data[i + 4]); l += data[i + 1]; n++; } return [d / n, l / n]; })(last)`);
  await step('exposure, dehaze, texture and grain work, with and without a graphics chip', async () => {
    await open('hazy.png', 900, 600, HAZY); await pixels('was'); await pixels(); const [fine, light] = await detail(0.07, 0.2, 0.14, 0.4);
    for (const [k, v, check] of [['exposure', 40, (d, l) => l > light + 15], ['dehaze', 80, (d, l) => d > fine * 1.4 && l < light - 10], ['dehaze', -60, (d, l) => l > light + 5], ['texture', 100, d => d > fine * 1.5], ['texture', -100, d => d < fine * 0.5], ['grain', 100, d => d > fine + 2]]) {
      await slider(k, v); await pixels(); const [d, l] = await detail(0.07, 0.2, 0.14, 0.4); assert.ok(check(d, l), `${k} ${v}: ${fine} ${light} to ${d} ${l}`);
      await shot(`light-${k}${v}`);
      await js(`window.fast = last`); await software(true); await slider(k, v - Math.sign(v)); await slider(k, v); await pixels(); await software(false);
      const off = await js(`(() => { let sum = 0; fast.data.forEach((v, i) => { sum += Math.abs(v - last.data[i]); }); return sum / fast.data.length; })()`); assert.ok(off < 1, `${k} differs by ${off} without a graphics chip`);
      await undoAll();
    }
  });
  await step('chooses the best of many photos and copies only those', async () => {
    const to = path.join(folder, 'kept-photos'); await mkdir(to, { recursive: true }); await writeFile(path.join(to, '2.png'), 'mine');
    await main(`electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(to)}] })`);
    await js(`(async () => { const t = new DataTransfer(), make = async (name, paint) => { const c = new OffscreenCanvas(900, 600), x = c.getContext('2d'); paint(x); t.items.add(new File([await c.convertToBlob({ type: 'image/png' })], name, { type: 'image/png' })); };
      const house = x => { x.fillStyle = '#9cc4ea'; x.fillRect(0, 0, 900, 600); x.fillStyle = '#a33'; x.fillRect(200, 200, 260, 300); x.fillStyle = '#fff'; for (let i = 0; i < 4; i++) x.fillRect(230 + i * 55, 240, 30, 60); x.fillStyle = '#263'; x.fillRect(560, 300, 150, 200); };
      await make('1.png', x => { x.filter = 'blur(7px)'; house(x); }); await make('2.png', house); await make('10.png', x => { x.fillStyle = '#357'; x.fillRect(0, 0, 900, 600); x.fillStyle = '#fea'; for (let i = 0; i < 9; i++) x.fillRect(i * 100, i * 60, 50, 40); });
      t.items.add(new File(['no'], 'bad.jpg', { type: 'image/jpeg' })); const f = document.querySelector('#cull-files'); f.files = t.files; f.dispatchEvent(new Event('change')); })()`);
    await until('culled', `document.querySelectorAll('#cull-list button').length === 3`);
    assert.deepEqual(await js(`[...document.querySelectorAll('#cull-list button')].map(b => [b.title, b.getAttribute('aria-pressed'), b.querySelector('small').textContent])`), [['1.png', 'false', 'Less sharp'], ['2.png', 'true', ''], ['10.png', 'true', '']]);
    assert.match(await js(`document.querySelector('#cull-note').textContent`), /Could not read: bad.jpg/); await shot('cull');
    assert.ok(await js(`document.querySelector('#cull').getBoundingClientRect().bottom <= innerHeight`));
    await js(`document.querySelectorAll('#cull-list button')[2].click()`); assert.equal(await js(`document.querySelector('#cull-count').textContent`), 'Keeping 1 of 3');
    await press('#cull-copy'); await until('copied', `/^1 of 1 photos copied/.test(document.querySelector('#toast').textContent)`);
    assert.deepEqual((await readdir(to)).sort(), ['2 2.png', '2.png']); assert.equal(await readFile(path.join(to, '2.png'), 'utf8'), 'mine');
  });

  await step('make it best straightens and lights a crooked, dark photo, and every fix has a switch', async () => {
    await open('crooked.png', 900, 600, `x.fillStyle = '#4a4a4c'; x.fillRect(0, 0, 900, 600); x.translate(450, 300); x.rotate(6 * Math.PI / 180); x.fillStyle = '#101012'; for (let i = -4; i < 5; i++) for (let j = -3; j < 4; j++) x.fillRect(i * 130 - 30, j * 150 - 45, 60, 90);`);
    const angle = () => js(`+document.querySelector('[data-level=angle]').value`), names = () => js(`[...document.querySelectorAll('#fixes label')].map(l => l.textContent.trim())`), flick = i => js(`document.querySelectorAll('#fixes input')[${i}].dispatchEvent(new MouseEvent('click'))`);
    await js(`document.querySelector('#masks button').click()`); await press('#best'); const found = await names(); assert.equal(found.length, 2, `${found}`); assert.match(found[0], /^Straightened [56]/); assert.ok(Math.abs(await angle() + 6) < 0.5 && await value('exposure') > 10);
    await sleep(200); await shot('best');
    await flick(0); assert.equal(await angle(), 0, 'switched off'); await flick(1); assert.equal(await value('exposure'), 0); await flick(0); assert.ok(await angle() < -5);
    await press('#undo'); assert.equal(await angle(), 0, 'undone'); assert.equal((await names()).length, 0); assert.ok(await js(`document.querySelector('#undo').disabled`), 'one undo takes everything back');
    await open('hazy.png', 900, 600, HAZY);
  });
  await step('auto, picking white, copying a look and reset', async () => {
    assert.ok(await js(`document.querySelector('#reset-light').disabled`)); await press('#auto-light'); assert.ok(await value('contrast') > 0 && await value('dehaze') > 0); await press('#reset-light');
    assert.equal(await value('contrast'), 0); await pixels(); assert.ok(await same('was', 'last'), 'reset gives the photo back'); await press('#undo'); assert.ok(await value('contrast') > 0, 'reset can be undone'); await undoAll();
    const q = await place(900, 600); await press('[data-tool=smart]'); await press('#pick-white'); await click(...q(450, 290)); await pixels(); const c = await colour(0.5, 290 / 600); assert.ok(Math.max(...c.slice(0, 3)) - Math.min(...c.slice(0, 3)) <= 6, `grey now: ${c}`);
    assert.equal(await js(`document.querySelector('#masks').children.length`), 2, 'picking masks nothing'); assert.equal(await js(`document.querySelector('#pick-white').getAttribute('aria-pressed')`), 'false');
    await slider('texture', 30); const warmth = await value('warmth'); await press('#copy-look'); await press('[data-tool=shape]'); await press('#new-mask'); await drag(q(100, 100), q(400, 400)); await press('#paste-look'); assert.deepEqual([await value('texture'), await value('warmth')], [30, warmth]);
    await undoAll(); await press('#pick-white'); await press('[data-tool=brush]'); assert.equal(await js(`document.querySelector('#pick-white').getAttribute('aria-pressed')`), 'false', 'another tool stops the picking');
  });
  await step('the graph follows the light and warns about lost detail', async () => {
    const drawn = () => js(`(c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.join())(document.querySelector('#levels'))`); await sleep(400); const was = await drawn(); assert.ok(await js(`document.querySelector('#lost').hidden`));
    await js(`document.querySelector('.here')?.classList.remove('here')`); await slider('exposure', 100); await sleep(400); assert.notEqual(await drawn(), was); assert.match(await text('#lost'), /bright/); await shot('light-graph'); await undoAll();
  });
});
