// Thin desktop wrapper: opens the CC2 Control server (Docker or local) in a hardened window.
const { app, BrowserWindow, Menu, ipcMain, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const cfgFile = () => path.join(app.getPath('userData'), 'server.json');

function readServerUrl() {
  try {
    const raw = JSON.parse(fs.readFileSync(cfgFile(), 'utf8'));
    if (raw.enc && safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(Buffer.from(raw.enc, 'base64'));
    return raw.url || null;
  } catch {
    return null;
  }
}

function saveServerUrl(url) {
  const body = safeStorage.isEncryptionAvailable()
    ? { enc: safeStorage.encryptString(url).toString('base64') }
    : { url };
  fs.writeFileSync(cfgFile(), JSON.stringify(body), { mode: 0o600 });
}

function normalizeUrl(input) {
  let u = String(input || '').trim();
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
  const parsed = new URL(u); // throws on garbage
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only http(s) URLs are allowed');
  return parsed.origin;
}

let win;
let serverOrigin = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600, backgroundColor: '#181818', title: 'CC2 Control',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // Lock navigation to the configured server (plus the local connect screen); open everything else in the browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file://')) return;
    if (serverOrigin && new URL(url).origin === serverOrigin) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  load();
}

function load() {
  const url = readServerUrl();
  if (url) {
    serverOrigin = new URL(url).origin;
    win.loadURL(url).catch(() => win.loadFile(path.join(__dirname, 'connect.html'), { query: { error: `Could not reach ${url}` } }));
  } else {
    win.loadFile(path.join(__dirname, 'connect.html'));
  }
}

ipcMain.handle('server:get', () => readServerUrl());
ipcMain.handle('server:set', (_e, input) => {
  const origin = normalizeUrl(input);
  saveServerUrl(origin);
  serverOrigin = origin;
  win.loadURL(origin);
  return origin;
});
ipcMain.handle('server:reset', () => { try { fs.unlinkSync(cfgFile()); } catch { /* none */ } serverOrigin = null; win.loadFile(path.join(__dirname, 'connect.html')); });

app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'App', submenu: [
      { label: 'Change server…', click: () => { try { fs.unlinkSync(cfgFile()); } catch { /* none */ } serverOrigin = null; win.loadFile(path.join(__dirname, 'connect.html')); } },
      { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { role: 'editMenu' }, { role: 'viewMenu' },
  ]));
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
