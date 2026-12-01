import { app, BrowserWindow, dialog, ipcMain, screen, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG, IPC, type FileFilter, type LocalConfig } from '@shared/types/ipc';
import { isValidConfig, loadConfig, saveConfig } from '../services/configStore';
import { serverInfo, startServer } from '../services/server';
import { logError } from '../services/logger';

const validFilters = (f: unknown): FileFilter[] =>
  Array.isArray(f)
    ? f
        .filter((x) => x && typeof x.name === 'string' && Array.isArray(x.extensions))
        .map((x) => ({ name: String(x.name).slice(0, 50), extensions: x.extensions.map((e: unknown) => String(e).replace(/[^a-z0-9*]/gi, '').slice(0, 10)) }))
    : [];

export function registerAppIpc(getMain: () => BrowserWindow | null) {
  ipcMain.handle(IPC.configGet, (_e, key: unknown) => (typeof key === 'string' ? loadConfig()[key as keyof LocalConfig] : undefined));
  ipcMain.handle(IPC.configAll, () => loadConfig());
  ipcMain.handle(IPC.configSet, (_e, key: unknown, value: unknown) => {
    if (!isValidConfig(key, value)) throw new Error(`Invalid setting ${String(key)}`);
    // Typing a server address turns the installer's automatic address off; "Reset to default" turns it back on.
    if (key === 'backendUrl') saveConfig('backendUrlAuto', value === DEFAULT_CONFIG.backendUrl);
    saveConfig(key, value as never);
    if (key === 'startOnLogin') app.setLoginItemSettings({ openAtLogin: value === true });
    if (key === 'kiosk') getMain()?.setKiosk(value === true);
  });

  ipcMain.handle(IPC.appVersion, () => app.getVersion());
  ipcMain.handle(IPC.serverInfo, () => serverInfo());
  ipcMain.handle(IPC.serverStart, () => startServer());
  ipcMain.on(IPC.appFullscreen, () => {
    const w = getMain();
    if (w) w.setFullScreen(!w.isFullScreen());
  });
  ipcMain.on(IPC.appSetFullscreen, (_e, on: unknown) => {
    const w = getMain();
    // kiosk mode already covers the screen; leave it alone
    if (w && !w.isKiosk() && w.isFullScreen() !== (on === true)) w.setFullScreen(on === true);
  });
  ipcMain.on(IPC.appQuit, () => app.quit());
  ipcMain.on(IPC.appOpenExternal, (_e, url: unknown) => {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  ipcMain.on(IPC.appLogError, (_e, message: unknown, stack: unknown) => {
    if (typeof message === 'string') logError(message.slice(0, 5000), typeof stack === 'string' ? stack.slice(0, 20000) : undefined);
  });
  ipcMain.handle(IPC.appDisplays, () =>
    screen.getAllDisplays().map((d, i) => ({ id: i, label: `${d.label || `Display ${i + 1}`} (${d.bounds.width}×${d.bounds.height})`, primary: d.id === screen.getPrimaryDisplay().id })),
  );

  ipcMain.handle(IPC.filesSaveAs, async (_e, data: unknown, defaultName: unknown, filters: unknown) => {
    if (!(data instanceof Uint8Array) || typeof defaultName !== 'string') throw new Error('Invalid file');
    const r = await dialog.showSaveDialog(getMain()!, { defaultPath: defaultName.replace(/[\\/:*?"<>|]/g, '_'), filters: validFilters(filters) });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, Buffer.from(data));
    return r.filePath;
  });
  ipcMain.handle(IPC.filesOpen, async (_e, filters: unknown) => {
    const r = await dialog.showOpenDialog(getMain()!, { properties: ['openFile'], filters: validFilters(filters) });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    if (fs.statSync(p).size > 50 * 1024 * 1024) throw new Error('File is larger than 50 MB');
    return { name: path.basename(p), data: new Uint8Array(fs.readFileSync(p)) };
  });
}
