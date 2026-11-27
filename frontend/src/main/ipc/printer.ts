import { BrowserWindow, dialog, ipcMain, type WebContents } from 'electron';
import fs from 'node:fs';
import { IPC } from '@shared/types/ipc';
import { DRAWER_KICK, sendRaw } from '../services/escpos';

const isStr = (v: unknown, max = 2_000_000): v is string => typeof v === 'string' && v.length <= max;

/** Load HTML into a hidden window and wait until it is rendered. */
async function renderHidden(html: string) {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return win;
}

function printWith(wc: WebContents, opts: Electron.WebContentsPrintOptions) {
  return new Promise<void>((resolve, reject) =>
    wc.print(opts, (ok, reason) => (ok ? resolve() : reject(new Error(reason || 'Print failed')))),
  );
}

export function registerPrinterIpc(getMain: () => BrowserWindow | null) {
  ipcMain.handle(IPC.printerList, async () => {
    const win = getMain();
    if (!win) return [];
    const list = await win.webContents.getPrintersAsync();
    return list.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!(p as { isDefault?: boolean }).isDefault, status: Number((p as { status?: number }).status ?? 0) }));
  });

  ipcMain.handle(IPC.printReceipt, async (_e, html: unknown, opts: unknown) => {
    if (!isStr(html)) throw new Error('Invalid receipt');
    const o = (opts ?? {}) as { printerName?: unknown; widthMm?: unknown; copies?: unknown };
    if (!isStr(o.printerName, 300)) throw new Error('Invalid printer');
    const width = o.widthMm === 58 ? 58 : 80;
    const copies = Number.isInteger(o.copies) ? Math.min(Math.max(o.copies as number, 1), 5) : 1;
    const win = await renderHidden(html);
    try {
      await printWith(win.webContents, {
        silent: true,
        printBackground: false,
        deviceName: o.printerName || undefined,
        copies,
        margins: { marginType: 'none' },
        pageSize: { width: width * 1000, height: 297000 },
      });
    } finally {
      win.destroy();
    }
  });

  ipcMain.handle(IPC.printHtml, async (_e, html: unknown, opts: unknown) => {
    if (!isStr(html)) throw new Error('Invalid document');
    const o = (opts ?? {}) as { printerName?: unknown; landscape?: unknown };
    const win = await renderHidden(html);
    try {
      await printWith(win.webContents, { silent: false, printBackground: true, deviceName: isStr(o.printerName, 300) && o.printerName ? o.printerName : undefined, landscape: o.landscape === true });
    } finally {
      win.destroy();
    }
  });

  ipcMain.handle(IPC.printRaw, async (_e, buffer: unknown, printerName: unknown) => {
    if (!(buffer instanceof Uint8Array) || buffer.length > 1_000_000) throw new Error('Invalid data');
    if (!isStr(printerName, 300)) throw new Error('Invalid printer');
    await sendRaw(printerName, buffer);
  });

  ipcMain.handle(IPC.openDrawer, async (_e, printerName: unknown) => {
    if (!isStr(printerName, 300)) throw new Error('Invalid printer');
    await sendRaw(printerName, DRAWER_KICK);
  });

  ipcMain.handle(IPC.printToPdf, async (_e, html: unknown, fileName: unknown) => {
    if (!isStr(html) || !isStr(fileName, 200)) throw new Error('Invalid PDF request');
    const parent = getMain();
    const target = await dialog.showSaveDialog(parent ?? new BrowserWindow({ show: false }), {
      defaultPath: fileName.replace(/[\\/:*?"<>|]/g, '_').replace(/\.pdf$/i, '') + '.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (target.canceled || !target.filePath) return null;
    const win = await renderHidden(html);
    try {
      const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
      fs.writeFileSync(target.filePath, pdf);
      return target.filePath;
    } finally {
      win.destroy();
    }
  });
}
