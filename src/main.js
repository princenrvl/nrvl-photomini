const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { access, constants, mkdir, mkdtemp, readFile, rename, rm, writeFile } = require('node:fs/promises');
const { rmSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const path = require('node:path');
const { autoUpdater } = require('electron-updater');
const { retry } = require('./retry.js');

const run = promisify(execFile);
const ROOT = path.join(__dirname, '..');
const RELEASES = 'https://github.com/princenrvl/nrvl-photomini/releases/latest';
const mac = process.platform === 'darwin';
let win, dirty = false, project = null, folder = null;

app.commandLine.appendSwitch('enable-features', 'WebMachineLearningNeuralNetwork'); // WebNN is the way to the NPU
app.commandLine.appendSwitch('force_high_performance_gpu');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json' };
const HEADERS = {
  // Cross-origin isolation turns on WASM threads for CPU masking.
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; worker-src 'self' blob:",
};
// The RAW decoder builds its bindings with eval. Only its own worker may do that, and it can reach nothing but app files.
const RAW_WORKER = path.join(ROOT, 'node_modules/libraw-wasm/dist/worker.js');
const RAW_POLICY = { 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'" };
async function serve(request) {
  const file = path.join(ROOT, path.normalize(decodeURIComponent(new URL(request.url).pathname)));
  if (!file.startsWith(ROOT + path.sep)) return new Response(null, { status: 403 });
  try {
    const { body } = await net.fetch(pathToFileURL(file).href);
    return new Response(body, { headers: { ...HEADERS, ...(file === RAW_WORKER && RAW_POLICY), 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' } });
  } catch {
    return new Response(null, { status: 404 });
  }
}

const discard = () => !dirty || dialog.showMessageBoxSync(win, {
  type: 'warning', message: 'Leave this photo without saving?', detail: 'Changes since your last save or export will be lost.',
  buttons: ['Keep editing', 'Leave photo'], defaultId: 0, cancelId: 0,
}) === 1;

// Writes beside the old file first, so a crash or a full disk never leaves half a file.
async function replaceFile(file, bytes) {
  const fresh = `${file}.part`;
  try { await writeFile(fresh, Buffer.from(bytes)); await rename(fresh, file); } catch (error) { await rm(fresh, { force: true }); throw error; }
}

// The crash copy: the photo once, and the edits after each change. It goes away once the work is saved or left on purpose.
const safe = () => path.join(app.getPath('userData'), 'unsaved');
let keeping = Promise.resolve(), ours = false; // `ours` is true when the copy belongs to this session
const inTurn = action => { const done = keeping.then(action); keeping = done.catch(() => {}); return done; };
const forget = () => inTurn(async () => { ours = false; await rm(safe(), { recursive: true, force: true }); });
ipcMain.handle('keep', (_, photo, edits) => inTurn(async () => {
  if (!dirty) return;
  await mkdir(safe(), { recursive: true });
  if (photo) { await rm(path.join(safe(), 'edits'), { force: true }); await replaceFile(path.join(safe(), 'photo'), photo); }
  await replaceFile(path.join(safe(), 'edits'), edits);
  ours = true;
}));
ipcMain.handle('kept', () => inTurn(async () => {
  try { return { photo: await readFile(path.join(safe(), 'photo')), edits: await readFile(path.join(safe(), 'edits')) }; } catch { return null; }
}));
ipcMain.handle('forget', forget);

// A project opened from Finder or Explorer waits here until the page is ready.
const PROJECT = /\.photomini$/i;
let waiting = process.argv.find(a => PROJECT.test(a)), ready = false;
async function openWaiting() {
  if (!waiting || !ready || !win) return;
  const file = waiting;
  waiting = null;
  try { send('open', { name: path.basename(file), bytes: await readFile(file) }); project = file; } catch (error) { dialog.showErrorBox('Could not open the project', error.message); }
}
const openLater = file => { waiting = file; if (!win && app.isReady()) createWindow(); openWaiting(); };
app.on('open-file', (e, file) => { e.preventDefault(); if (PROJECT.test(file)) openLater(file); });

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 800, minWidth: 820, minHeight: 560, show: false, backgroundColor: '#1d1716',
    title: `PhotoMini ${app.getVersion()}`,
    titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 15 },
    ...(!mac && { titleBarOverlay: { height: 44, color: '#2a2120', symbolColor: '#f3e6df' } }),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.on('page-title-updated', e => e.preventDefault());
  win.on('close', e => { if (!discard()) e.preventDefault(); else if (ours) { ours = false; rmSync(safe(), { recursive: true, force: true }); } });
  win.on('closed', () => { win = null; dirty = ready = false; project = null; });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadURL('app://photomini/src/index.html');
}

const send = (...args) => win?.webContents.send(...args);
const menuItem = (label, accelerator, action) => ({ label, accelerator, click: () => send('menu', action) });
// Chromium only opens a file picker for a user gesture, and a menu click does not count unless we say so.
const openFromMenu = () => win?.webContents.executeJavaScript("document.querySelector('#file').click()", true);
Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([
  { role: 'appMenu', submenu: [{ role: 'about' }, { label: 'Check for updates', click: () => checkForUpdate(true) }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
  { label: 'File', submenu: [{ label: 'Open photo…', accelerator: 'Cmd+O', click: openFromMenu }, { type: 'separator' }, menuItem('Save project', 'Cmd+S', 'save'), menuItem('Save project as…', 'Shift+Cmd+S', 'saveAs'), menuItem('Export…', 'Cmd+E', 'export'), menuItem('Edit many photos…', undefined, 'many'), { type: 'separator' }, { role: 'close' }] },
  { label: 'Edit', submenu: [menuItem('Undo', 'Cmd+Z', 'undo'), menuItem('Redo', 'Shift+Cmd+Z', 'redo'), { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  { role: 'windowMenu' },
]) : null);
app.setAboutPanelOptions({ applicationName: 'PhotoMini', applicationVersion: app.getVersion(), version: '', copyright: 'An NRVL Product. Created by NRVL at NRVL Labs.' });

ipcMain.handle('info', async () => {
  const gpu = await app.getGPUInfo('complete').catch(() => null);
  // Looks like: ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x2504) Direct3D11 ..., D3D11)
  const renderer = gpu?.auxAttributes?.glRenderer ?? '';
  const name = /^ANGLE \([^,]+, (?:ANGLE Metal Renderer: )?(.+?)(?: \(0x| Direct3D|,|\)$)/.exec(renderer)?.[1] ?? renderer;
  let npu = '';
  if (mac && process.arch === 'arm64') npu = 'Apple Neural Engine';
  if (process.platform === 'win32') {
    npu = await run('powershell.exe', ['-NoProfile', '-Command', '(Get-PnpDevice -Class ComputeAccelerator -Status OK -ErrorAction SilentlyContinue | Select-Object -First 1).FriendlyName'], { windowsHide: true, timeout: 8000 })
      .then(r => r.stdout.trim(), () => '');
  }
  return { version: app.getVersion(), mac, gpu: /swiftshader|basic render/i.test(name) ? '' : name, npu };
});
ipcMain.on('dirty', (_, value) => {
  if (dirty && !value && ours) forget();
  dirty = Boolean(value);
});
ipcMain.handle('discard', () => discard());
ipcMain.on('opened', (_, file) => { project = PROJECT.test(file) && path.isAbsolute(file) ? file : null; });
ipcMain.handle('save-project', async (_, bytes, name, fresh) => {
  if (!project || fresh) {
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), path.basename(name)), filters: [{ name: 'PhotoMini project', extensions: ['photomini'] }] });
    if (canceled) return null;
    project = PROJECT.test(filePath) ? filePath : `${filePath}.photomini`;
  }
  await replaceFile(project, bytes);
  return project;
});
ipcMain.handle('choose-folder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { message: 'Choose where the edited photos go', buttonLabel: 'Save here', properties: ['openDirectory', 'createDirectory'] });
  folder = canceled ? null : filePaths[0];
  return folder;
});
// Never replaces a photo: a taken name gets a number.
ipcMain.handle('save-in-folder', async (_, bytes, name) => {
  if (!folder) throw new Error('No folder was chosen');
  const { name: stem, ext } = path.parse(path.basename(name));
  for (let i = 1; ; i++) {
    const file = path.join(folder, i === 1 ? stem + ext : `${stem} ${i}${ext}`);
    try { await writeFile(file, Buffer.from(bytes), { flag: 'wx' }); return file; } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
});
ipcMain.on('titlebar', (_, color, symbolColor) => { if (!mac) win?.setTitleBarOverlay({ color, symbolColor }); });
ipcMain.handle('save', async (_, bytes, name, extension) => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('pictures'), path.basename(name)), filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  });
  if (canceled) return null;
  await writeFile(filePath, Buffer.from(bytes));
  return filePath;
});
ipcMain.handle('reveal', (_, file) => shell.showItemInFolder(file));

// Updates. Nothing downloads until the user has seen the notes and asked for it.
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = false;
autoUpdater.fullChangelog = true;
autoUpdater.on('download-progress', p => send('update-progress', Math.round(p.percent)));
autoUpdater.on('error', () => {}); // callers handle the rejected promise; without a listener this would crash

const online = job => retry(job, () => autoUpdater.netSession.clearHostResolverCache());

async function checkForUpdate(asked) {
  try {
    if (!app.isPackaged) throw new Error('Updates only work in the installed app');
    const result = await online(() => autoUpdater.checkForUpdates());
    if (result?.isUpdateAvailable) {
      const { version, releaseNotes } = result.updateInfo;
      const notes = Array.isArray(releaseNotes) ? releaseNotes : [{ version, note: releaseNotes ?? '' }];
      send('update', { version, notes });
    } else if (asked) dialog.showMessageBox(win, { message: 'PhotoMini is up to date', detail: `Version ${app.getVersion()}` });
  } catch (error) {
    if (asked) dialog.showMessageBox(win, { type: 'warning', message: 'Could not check for updates', detail: error.message.includes('net::ERR_') ? 'PhotoMini could not reach GitHub. Check your internet connection, then try again.' : error.message.slice(0, 200) });
  }
}

// Apple's updater refuses apps without a paid Developer ID, so on Mac the app swaps its own bundle.
// electron-updater has already checked the zip against the SHA-512 in the release.
async function installOnMac(zip) {
  const bundle = path.resolve(process.execPath, '../../..');
  await access(path.dirname(bundle), constants.W_OK);
  if (bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/')) throw new Error('Move PhotoMini to Applications first');
  const dir = await mkdtemp(path.join(app.getPath('temp'), 'photomini-'));
  await run('/usr/bin/ditto', ['-x', '-k', zip, dir]);
  const fresh = path.join(dir, 'PhotoMini.app');
  await run('/usr/bin/codesign', ['--verify', '--deep', fresh]);
  const script = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; mv "$2" "$4/old.app" && { mv "$3" "$2" || mv "$4/old.app" "$2"; }; open "$2"';
  spawn('/bin/sh', ['-c', script, 'sh', String(process.pid), bundle, fresh, dir], { detached: true, stdio: 'ignore' }).unref();
  dirty = false;
  app.quit();
}
ipcMain.handle('install-update', async () => {
  try {
    const [file] = await online(() => autoUpdater.downloadUpdate());
    if (!discard()) return 'cancelled'; // asked after the download, because editing goes on during it
    if (mac) await installOnMac(file);
    else { dirty = false; autoUpdater.quitAndInstall(true, true); }
  } catch {
    shell.openExternal(RELEASES);
    return 'failed';
  }
});

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', (_, argv) => { win?.restore(); win?.focus(); const file = argv.find(a => PROJECT.test(a)); if (file) openLater(file); });
  app.whenReady().then(() => {
    protocol.handle('app', serve);
    createWindow();
    app.on('activate', () => { if (!win) createWindow(); });
    ipcMain.on('ready', () => { ready = true; openWaiting(); checkForUpdate(false); });
    setInterval(checkForUpdate, 6 * 60 * 60 * 1000, false);
  });
  app.on('window-all-closed', () => { if (!mac) app.quit(); });
} else app.quit();
