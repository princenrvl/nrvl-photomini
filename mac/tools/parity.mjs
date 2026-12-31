// Compares the native Mac app with the first version. Run from the repository root, then run ParityTests in mac/.
//   FOLDER=... node mac/tools/parity.mjs make      edits FOLDER/p.png with every feature and saves projects and pictures
//   FOLDER=... node mac/tools/parity.mjs subjects  finds the main subject in every FOLDER/subjects/*.jpg
//   FOLDER=... node mac/tools/parity.mjs back      opens the projects the native app wrote to FOLDER/back
// ONLY=name,name limits `make` to some features. HALF=0 or HALF=1 opens every second project, so two can run together.
import { existsSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const what = process.argv.splice(2, 1)[0], S = path.resolve(process.env.FOLDER ?? '.'); // the helper below reads the other arguments
const { AI, at, drag, drop, js, main, mouse, press, refined, run, sleep, until } = await import('../../test/app.mjs');
const set = (selector, v) => js(`(e => { e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })(document.querySelector(${JSON.stringify(selector)}))`);
const adjust = (k, v) => set(`[data-adjust=${k}]`, v), result = v => press(`[data-set=result] [data-value=${v}]`), tool = t => press(`[data-tool=${t}]`);
const click = async (x, y) => { const p = await at(x, y); await mouse('mouseMoved', ...p); await mouse('mousePressed', ...p); await mouse('mouseReleased', ...p); await sleep(400); await refined(); };
const look = (g, n) => js(`(s => { s.value = '${g}'; s.dispatchEvent(new Event('change')); [...document.querySelectorAll('#looks button')].find(b => b.textContent === '${n}').click(); })(document.querySelector('#look-group'))`);
const style = async n => { await press(`[data-style=${n}]`); await until(n, `!document.querySelector('#undo').disabled`, 60000); await sleep(300); await refined(); };
const shape = async () => { await tool('radial'); await drag([0.45, 0.5], [0.7, 0.85]); };
const give = async (button, draw) => { await press(button); await js(`(async () => { const c = new OffscreenCanvas(300, 200), x = c.getContext('2d'); ${draw}; const t = new DataTransfer(); t.items.add(new File([await c.convertToBlob()], 'g.png', { type: 'image/png' })); const i = document.querySelector('#picture'); i.files = t.files; i.dispatchEvent(new Event('change')); })()`); await sleep(500); };
const GLOW = `const g = x.createLinearGradient(0, 0, 300, 200); g.addColorStop(0, '#e8a03c'); g.addColorStop(1, '#30106a'); x.fillStyle = g; x.fillRect(0, 0, 300, 200);`;
const cases = {
  plain: async () => {},
  light: async () => { await adjust('brightness', 30); await adjust('contrast', 25); await adjust('highlights', -40); await adjust('shadows', 45); },
  colour: async () => { await adjust('saturation', 30); await adjust('vibrance', 40); await adjust('hue', 25); await adjust('warmth', 35); await adjust('tint', -30); },
  exposure: async () => { await adjust('exposure', 35); }, dehaze: async () => { await adjust('dehaze', 70); }, haze: async () => { await adjust('dehaze', -50); },
  texture: async () => { await adjust('texture', 80); }, smooth: async () => { await adjust('texture', -80); }, grain: async () => { await shape(); await adjust('grain', 70); },
  sharp: async () => { await adjust('sharpness', 70); }, soft: async () => { await adjust('sharpness', -60); },
  blur: async () => { await shape(); await adjust('blur', 50); }, bokeh: async () => { await shape(); await adjust('bokeh', 55); },
  film: async () => { await shape(); await adjust('wash', 60); }, solid: async () => { await shape(); await adjust('solid', 70); },
  mono: () => look('Black and white', 'Soft mono'),
  shapes: async () => { await result('mask'); await tool('shape'); await drag([0.1, 0.1], [0.3, 0.6]); await press('[data-set=shape] [data-value=ellipse]'); await drag([0.35, 0.2], [0.55, 0.7]); await tool('ray'); await drag([0.95, 0.05], [0.6, 0.9]); await tool('brush'); await drag([0.1, 0.8], [0.5, 0.9]); await set('#soften', 20); },
  linear: async () => { await result('mask'); await tool('linear'); await drag([0.3, 0.1], [0.6, 0.8]); await set('#grow-by', 20); },
  text: async () => { await result('mask'); await tool('text'); await drag([0.2, 0.1], [0.8, 0.9]); },
  smart: async () => { await result('cutout'); await click(0.5, 0.42); }, range: async () => { await result('mask'); await tool('colour'); await click(0.5, 0.2); },
  colourback: async () => { await tool('smart'); await click(0.5, 0.42); await result('colour'); await set('[data-back=shadow]', 60); }, blurback: async () => { await tool('smart'); await click(0.5, 0.42); await result('blur'); },
  gradient: async () => { await tool('smart'); await click(0.5, 0.42); await result('gradient'); },
  tilt: async () => { await press('[data-mode=crop]'); await set('[data-level=angle]', 7); await set('[data-level=vertical]', 25); await set('[data-level=horizontal]', -20); await press('[data-mode=mask]'); await shape(); await adjust('brightness', 40); },
  heal: async () => { await tool('heal'); await drag([0.2, 0.2], [0.24, 0.24]); await sleep(300); await refined(); },
  lamp: async () => { await tool('lamp'); await sleep(4000); await click(0.4, 0.35); },
  fade: () => style('fade'), rays: () => style('light'), pop: () => style('pop'), poster: () => style('poster'), behind: () => style('behind'), depth: () => style('depth'), stylebokeh: () => style('bokeh'), fog: () => style('fog'), vignette: () => style('vignette'),
  match: async () => { await press('#masks button'); await give('#match', GLOW); }, blend: async () => { await shape(); await give('#add-picture', GLOW); },
};
const picture = async () => { return Buffer.from(await js(`(async () => { const b = await (await import('./app.js')).makeFile({ type: 'png' }), a = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode(...a.subarray(i, i + 32768)); return btoa(s); })()`), 'base64'); };
const listed = async (folder, end) => (await readdir(folder)).filter(f => f.endsWith(end));
const ready = async () => { await until('welcome', `!!document.querySelector('#version')?.textContent`); await main(`electron.dialog.showMessageBoxSync = () => 1;`); };
const jobs = {
  async make() {
    await ready();
    await js(`HTMLInputElement.prototype.click = function () {}`);
    let file = ''; const only = process.env.ONLY?.split(',');
    const photo = (await readFile(S + '/p.png')).toString('base64');
    for (const [name, make] of Object.entries(cases)) {
      if (only && !only.includes(name)) continue;
      await main(`electron.dialog.showMessageBoxSync = () => 1; electron.dialog.showSaveDialog = async () => ({ canceled: false, filePath: '${S}/${name}.photomini' });`);
      await js(`document.querySelector('#toast').hidden = true; document.title = ''; import('./app.js')`);
      await drop('p.png', 'image/png', photo); await sleep(500); await until('AI', `${AI} || document.querySelector('[data-tool=smart]').getAttribute('aria-pressed') !== 'true'`, 90000);
      await result('overlay'); await tool('smart'); await until('AI', AI, 90000);
      try {
        await make(); await sleep(150); await refined();
        await writeFile(`${S}/${name}.old.png`, await picture());
        await press('#save-project'); for (let i = 0; i < 200 && !existsSync(`${S}/${name}.photomini`); i++) await sleep(50); await sleep(150); console.log('ok', name);
      } catch (e) { console.log('NO', name, e.message.slice(0, 150)); }
    }
  },
  async back() {
    await ready();
    for (const f of (await listed(S + '/back', '.photomini')).filter((f, i) => !process.env.HALF || i % 2 === +process.env.HALF)) {
      const n = f.slice(0, -10); await js(`document.querySelector('#out-w').value = 0`);
      await drop(f, '', (await readFile(`${S}/back/${f}`)).toString('base64')); await until(n, `document.querySelector('#out-w').value > 0`); await sleep(400);
      await writeFile(`${S}/back/${n}.old.png`, await picture());
    }
  },
  async subjects() {
    await ready();
    for (const f of (await listed(S + '/subjects', '.jpg'))) {
      await js(`document.querySelector('#out-w').value = 0`); await drop(f, 'image/jpeg', (await readFile(`${S}/subjects/${f}`)).toString('base64')); await until(f, `document.querySelector('#out-w').value > 0`); await sleep(200); await until('AI', AI);
      await press('[data-find=subject]'); await until('found', `!document.querySelector('#undo').disabled || !document.querySelector('#toast').hidden`, 30000); await sleep(200); await refined(); await press('[data-set=result] [data-value=mask]');
      await writeFile(`${S}/subjects/${f}.old.png`, await picture()); await press('[data-set=result] [data-value=overlay]');
    }
  },
};
run(jobs[what]);
