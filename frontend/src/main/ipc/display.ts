import { BrowserWindow, ipcMain, screen } from 'electron';
import { IPC, type CustomerDisplayPayload } from '@shared/types/ipc';
import { loadConfig } from '../services/configStore';

let displayWin: BrowserWindow | null = null;
let last: CustomerDisplayPayload | null = null;

export function registerDisplayIpc(createWindow: (opts: { display: boolean; bounds?: Electron.Rectangle }) => BrowserWindow) {
  ipcMain.on(IPC.displayOpen, () => {
    if (displayWin && !displayWin.isDestroyed()) return displayWin.show();
    const displays = screen.getAllDisplays();
    const idx = loadConfig().customerDisplayMonitor;
    const target = displays[idx] ?? displays.find((d) => d.id !== screen.getPrimaryDisplay().id) ?? screen.getPrimaryDisplay();
    displayWin = createWindow({ display: true, bounds: target.bounds });
    displayWin.on('closed', () => (displayWin = null));
    displayWin.webContents.on('did-finish-load', () => last && displayWin?.webContents.send(IPC.displayPush, last));
  });

  ipcMain.on(IPC.displayClose, () => {
    displayWin?.close();
    displayWin = null;
  });

  ipcMain.on(IPC.displayUpdate, (_e, payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const p = payload as CustomerDisplayPayload;
    if (!['idle', 'cart', 'paid'].includes(p.state) || !Array.isArray(p.lines) || p.lines.length > 500) return;
    last = p;
    if (displayWin && !displayWin.isDestroyed()) displayWin.webContents.send(IPC.displayPush, p);
  });
}
