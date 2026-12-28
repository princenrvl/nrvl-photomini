const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { writeFile, mkdtemp, access, constants } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const path = require('node:path');
const { autoUpdater } = require('electron-updater');

const run = promisify(execFile);
const ROOT = path.join(__dirname, '..');
const RELEASES = 'https://github.com/princenrvl/nrvl-photomini/releases/latest';
const mac = process.platform === 'darwin';
let win, dirty = false;

app.commandLine.appendSwitch('enable-features', 'WebMachineLearningNeuralNetwork'); // WebNN is the way to the NPU
app.commandLine.appendSwitch('force_high_performance_gpu');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const HEADERS = {
  // Cross-origin isolation turns on WASM threads for CPU masking.
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; worker-src 'self' blob:",
};
async function serve(request) {
  const file = path.join(ROOT, path.normalize(decodeURIComponent(new URL(request.url).pathname)));
  if (!file.startsWith(ROOT + path.sep)) return new Response(null, { status: 403 });
  try {
    const { body } = await net.fetch(pathToFileURL(file).href);
    return new Response(body, { headers: { ...HEADERS, 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' } });
  } catch {
    return new Response(null, { status: 404 });
  }
}

const discard = () => !dirty || dialog.showMessageBoxSync(win, {
  type: 'warning', message: 'Leave this photo without exporting?', detail: 'Your mask, crop and size changes will be lost.',
  buttons: ['Keep editing', 'Leave photo'], defaultId: 0, cancelId: 0,
}) === 1;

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
  win.on('close', e => { if (!discard()) e.preventDefault(); });
  win.on('closed', () => { win = null; dirty = false; });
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
  { label: 'File', submenu: [{ label: 'Open photo…', accelerator: 'Cmd+O', click: openFromMenu }, menuItem('Export…', 'Cmd+E', 'export'), { type: 'separator' }, { role: 'close' }] },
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
ipcMain.on('dirty', (_, value) => { dirty = Boolean(value); });
ipcMain.handle('discard', () => discard());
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

async function checkForUpdate(asked) {
  try {
    if (!app.isPackaged) throw new Error('Updates only work in the installed app');
    const result = await autoUpdater.checkForUpdates();
    if (result?.isUpdateAvailable) {
      const { version, releaseNotes } = result.updateInfo;
      const notes = Array.isArray(releaseNotes) ? releaseNotes : [{ version, note: releaseNotes ?? '' }];
      send('update', { version, notes });
    } else if (asked) dialog.showMessageBox(win, { message: 'PhotoMini is up to date', detail: `Version ${app.getVersion()}` });
  } catch (error) {
    if (asked) dialog.showMessageBox(win, { type: 'warning', message: 'Could not check for updates', detail: error.message.slice(0, 200) });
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
    const [file] = await autoUpdater.downloadUpdate();
    if (!discard()) return 'cancelled'; // asked after the download, because editing goes on during it
    if (mac) await installOnMac(file);
    else { dirty = false; autoUpdater.quitAndInstall(true, true); }
  } catch {
    shell.openExternal(RELEASES);
    return 'failed';
  }
});

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => { win?.restore(); win?.focus(); });
  app.whenReady().then(() => {
    protocol.handle('app', serve);
    createWindow();
    app.on('activate', () => { if (!win) createWindow(); });
    ipcMain.on('ready', () => checkForUpdate(false));
    setInterval(checkForUpdate, 6 * 60 * 60 * 1000, false);
  });
  app.on('window-all-closed', () => { if (!mac) app.quit(); });
} else app.quit();
