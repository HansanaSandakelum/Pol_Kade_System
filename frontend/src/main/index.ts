import { app, BrowserWindow, Menu, session, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { registerAppIpc } from './ipc/app';
import { registerDisplayIpc } from './ipc/display';
import { registerPrinterIpc } from './ipc/printer';
import { loadConfig } from './services/configStore';
import { logError } from './services/logger';

const isDev = !app.isPackaged;
let mainWindow: BrowserWindow | null = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

function windowStateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function createWindow(opts: { display: boolean; bounds?: Electron.Rectangle }): BrowserWindow {
  let state: { width: number; height: number; x?: number; y?: number; maximized?: boolean } = { width: 1366, height: 768, maximized: true };
  if (!opts.display) {
    try {
      state = { ...state, ...JSON.parse(fs.readFileSync(windowStateFile(), 'utf8')) };
    } catch {
      /* first run */
    }
  }
  const win = new BrowserWindow({
    width: opts.bounds?.width ?? state.width,
    height: opts.bounds?.height ?? state.height,
    x: opts.bounds?.x ?? state.x,
    y: opts.bounds?.y ?? state.y,
    minWidth: opts.display ? 640 : 1280,
    minHeight: opts.display ? 360 : 720,
    show: false,
    backgroundColor: opts.display ? '#1A1A18' : '#E9EAE6',
    title: opts.display ? 'GrocerEase — Customer Display' : 'GrocerEase POS',
    autoHideMenuBar: true,
    fullscreen: opts.display,
    kiosk: !opts.display && loadConfig().kiosk,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: isDev,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => {
    if (!opts.display && state.maximized) win.maximize();
    win.show();
  });

  // Never open new windows or navigate away from the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://') && !url.startsWith(process.env.ELECTRON_RENDERER_URL ?? '__none__')) e.preventDefault();
  });
  win.webContents.on('render-process-gone', (_e, d) => logError(`renderer gone: ${d.reason}`));

  if (!opts.display) {
    const save = () => {
      if (win.isDestroyed()) return;
      const b = win.getNormalBounds();
      fs.writeFileSync(windowStateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
    };
    win.on('close', save);
  }

  const hash = opts.display ? 'display' : '';
  if (isDev && process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}#/${hash}`);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: `/${hash}` });
  return win;
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

process.on('uncaughtException', (err) => logError(`main uncaught: ${err.message}`, err.stack));

app.whenReady().then(() => {
  if (!isDev) Menu.setApplicationMenu(null);
  // Content Security Policy for all app pages (the backend URL is user-configurable, so connect-src allows http(s)).
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    if (details.url.startsWith('http://localhost:5050') || details.url.includes('/api/v1/')) return cb({ responseHeaders: details.responseHeaders });
    cb({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'" +
            (isDev ? " 'unsafe-inline'" : '') +
            "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; font-src 'self' data:; connect-src 'self' http: https: ws:; media-src 'self' blob:",
        ],
      },
    });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));

  registerAppIpc(() => mainWindow);
  registerPrinterIpc(() => mainWindow);
  registerDisplayIpc(createWindow);
  mainWindow = createWindow({ display: false });
  mainWindow.on('closed', () => {
    mainWindow = null;
    app.quit();
  });
});

app.on('window-all-closed', () => app.quit());
