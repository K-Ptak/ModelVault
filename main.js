// ModelVault – menedżer biblioteki modeli 3D
// Biblioteka = zwykły folder na dysku. Podfoldery = kategorie.
// Tagi / notatki / status trzymane w <biblioteka>/.modelvault.json (wędruje razem z folderem).

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, clipboard, Tray, nativeImage, net } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const { createBackend } = require('./core/backend');
let autoUpdater = null; try { ({ autoUpdater } = require('electron-updater')); } catch {}


let win = null;
const toWin = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

// rdzeń aplikacji z „hostem” Electrona
const B = createBackend({
  app, dialog, shell, clipboard,
  win: () => win,
  emit: toWin,
});
const mt = (k) => B.mt(k);
function handle(name, fn) {
  ipcMain.handle(name, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (err) { return { ok: false, error: err.message || String(err) }; }
  });
}
for (const [name, fn] of Object.entries(B.handlers)) if (name !== 'settings:set') handle(name, fn);
// ustawienia zmienione w interfejsie mogą przełączyć pracę w tle / autostart
handle('settings:set', async (next) => { const r = await B.handlers['settings:set'](next); applyBackgroundMode(); return r; });

// ---------- PDF oferty ----------
handle('pdf:save', async (html, defaultName) => {
  const r = process.env.MV_PDF_OUT ? { filePath: process.env.MV_PDF_OUT } : await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return null;
  const tmp = path.join(os.tmpdir(), `modelvault-oferta-${Date.now()}.html`);
  await fsp.writeFile(tmp, html, 'utf8');
  const pw = new BrowserWindow({ show: false, webPreferences: { offscreen: false, javascript: false } });
  try {
    await pw.loadFile(tmp);
    const pdf = await pw.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'none' } });
    await fsp.writeFile(r.filePath, pdf);
  } finally { pw.destroy(); fsp.rm(tmp, { force: true }).catch(() => {}); }
  if (!process.env.MV_PDF_OUT) shell.openPath(r.filePath);
  return r.filePath;
});

// ---------- aktualizacje ----------
const isPortable = !!process.env.PORTABLE_EXECUTABLE_DIR || !!process.env.MV_PORTABLE || (app.isPackaged && !fs.existsSync(path.join(process.resourcesPath || '', 'app-update.yml')));
function sendUpdate(state, extra = {}) { toWin('update:status', { state, ...extra }); }
// Tryby aktualizacji: 'auto' – electron-updater pobiera i instaluje (Windows NSIS, Linux AppImage);
// 'manual' – sprawdzamy GitHub Releases i otwieramy stronę pobierania (macOS bez podpisu Apple, .deb, wersje przenośne).
const RELEASES_API = 'https://api.github.com/repos/K-Ptak/ModelVault/releases/latest';
let updateMode = null, manualUrl = null;
function setupUpdater() {
  if (!app.isPackaged) return false;
  const canAuto = autoUpdater && !isPortable && (process.platform === 'win32' || (process.platform === 'linux' && !!process.env.APPIMAGE));
  updateMode = canAuto ? 'auto' : 'manual';
  if (updateMode === 'auto') {
    autoUpdater.autoDownload = false;
    autoUpdater.on('update-available', (i) => sendUpdate('available', { version: i.version }));
    autoUpdater.on('update-not-available', () => sendUpdate('none'));
    autoUpdater.on('download-progress', (p) => sendUpdate('progress', { percent: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', (i) => sendUpdate('downloaded', { version: i.version }));
    autoUpdater.on('error', (e) => sendUpdate('error', { message: String(e && e.message || e) }));
  }
  return true;
}
const semverGt = (a, b) => { const p = (v) => String(v).replace(/^v/, '').split(/[.-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0); const x = p(a), y = p(b); for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i]; } return false; };
async function manualCheck(manualRequest) {
  try {
    const r = await net.fetch(RELEASES_API, { headers: { 'User-Agent': 'ModelVault', Accept: 'application/vnd.github+json' } });
    if (r.status === 404) return sendUpdate('none');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (j && j.tag_name && semverGt(j.tag_name, app.getVersion())) { manualUrl = j.html_url; sendUpdate('available', { version: j.tag_name.replace(/^v/, ''), manual: true }); }
    else sendUpdate('none');
  } catch (e) { sendUpdate('error', { message: String(e.message || e), manual: manualRequest }); }
}
async function checkForUpdates(manualRequest = false) {
  if (updateMode === 'auto') return autoUpdater.checkForUpdates();
  if (updateMode === 'manual') return manualCheck(manualRequest);
}
let updaterReady = false;
handle('update:check', async () => { if (!updaterReady) return { supported: false, version: app.getVersion() }; await checkForUpdates(true); return { supported: true, version: app.getVersion() }; });
handle('update:download', async () => { if (updateMode === 'auto') await autoUpdater.downloadUpdate(); else if (manualUrl) await shell.openExternal(manualUrl); return true; });
handle('update:install', async () => { if (updateMode === 'auto') autoUpdater.quitAndInstall(); return true; });
handle('app:version', async () => ({ version: app.getVersion(), updater: updaterReady, mode: updateMode, portable: isPortable, platform: process.platform }));

// ---------- praca w tle, zasobnik, autostart ----------
let tray = null, quitting = false;
const startHidden = process.argv.includes('--hidden');
function showWindow() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
function applyBackgroundMode() {
  const n = B.settings.notify || {};
  if (n.background && !tray && !process.env.MV_SCREENSHOT) {
    try {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'renderer', 'icon.png')).resize({ width: 16, height: 16 }));
      tray.setToolTip('ModelVault');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: mt('Otwórz ModelVault'), click: showWindow },
        { type: 'separator' },
        { label: mt('Zakończ'), click: () => { quitting = true; app.quit(); } },
      ]));
      tray.on('click', showWindow);
    } catch (e) { console.warn('tray', e.message); tray = null; }
  } else if (!n.background && tray) { tray.destroy(); tray = null; }
  if (app.isPackaged) {
    try {
      if (process.platform === 'linux') linuxAutostart(!!n.autostart);
      else app.setLoginItemSettings({ openAtLogin: !!n.autostart, args: ['--hidden'] });
    } catch (e) { console.warn('autostart', e.message); }
  }
}
/** Linux: autostart przez plik .desktop w ~/.config/autostart (standard XDG). */
function linuxAutostart(on) {
  const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart');
  const file = path.join(dir, 'modelvault.desktop');
  if (!on) { fs.rmSync(file, { force: true }); return; }
  const exe = process.env.APPIMAGE || process.execPath;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=ModelVault\nExec="${exe}" --hidden\nX-GNOME-Autostart-enabled=true\n`);
}
handle('app:focus', async () => { showWindow(); return true; });
app.on('before-quit', () => { quitting = true; });

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 600,
    backgroundColor: '#14161a',
    title: 'ModelVault',
    show: !(startHidden && B.settings.notify && B.settings.notify.background),
    icon: path.join(__dirname, 'renderer', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  // macOS potrzebuje menu aplikacji, inaczej nie działają Cmd+C / Cmd+V / Cmd+Q
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => {
    // praca w tle: zamknięcie okna chowa je do zasobnika, żeby powiadomienia o terminach dalej działały
    if (!quitting && B.settings.notify && B.settings.notify.background && tray) { e.preventDefault(); win.hide(); }
  });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) win.webContents.toggleDevTools();
  });

  // tryb testowy: zrzut ekranu i wyjście
  if (process.env.MV_SCREENSHOT) {
    win.webContents.on('console-message', (e) => console.log('[renderer]', e.level, e.message));
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        if (process.env.MV_EVAL) { try { await win.webContents.executeJavaScript(process.env.MV_EVAL); } catch (e) { console.error(e); } await new Promise((r) => setTimeout(r, 4000)); }
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.MV_SCREENSHOT, img.toPNG());
        app.quit();
      }, Number(process.env.MV_DELAY || 6000));
    });
  }
}

// osobny profil (do zrzutów ekranu / testów)
if (process.env.MV_USERDATA) app.setPath('userData', process.env.MV_USERDATA);

// programowy WebGL, gdy GPU jest niedostępne (VM, stare sterowniki)
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
try {
  const pre = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'B.settings.json'), 'utf8'));
  const map = { pl: 'pl', en: 'en-GB', de: 'de' };
  if (pre && map[pre.language]) app.commandLine.appendSwitch('lang', map[pre.language]);
} catch { /* pierwszy start – język systemu */ }

// Windows: identyfikator aplikacji – potrzebny, żeby powiadomienia systemowe miały nazwę i ikonę ModelVault
if (process.platform === 'win32') app.setAppUserModelId('pl.kptak.modelvault');
// jedna instancja: drugie uruchomienie pokazuje okno już działającej (np. schowanej w zasobniku)
if (!process.env.MV_SCREENSHOT && !app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', () => showWindow());

app.whenReady().then(async () => {
  B.loadConfig();
  B.loadSettings();
  const r = process.env.MV_ROOT || B.config.root;
  if (r && fs.existsSync(r)) await B.setRoot(r);
  createWindow();
  applyBackgroundMode();
  B.mergeDetected().catch(() => {});
  B.maybeAutoBackup();
  setInterval(() => B.maybeAutoBackup(), 3600 * 1000);
  B.startInbox();
  updaterReady = setupUpdater();
  if (updaterReady && B.settings.updates.auto) setTimeout(() => Promise.resolve(checkForUpdates()).catch(() => {}), 8000);
});
app.on('window-all-closed', async () => {
  await B.flushMeta();
  if (process.platform !== 'darwin' || quitting) app.quit(); // na Macu aplikacja zostaje w Docku
});
app.on('activate', () => { if (!win || win.isDestroyed()) createWindow(); else showWindow(); });
