import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type CustomerDisplayPayload, type PosBridge } from '@shared/types/ipc';

const pos: PosBridge = {
  printer: {
    list: () => ipcRenderer.invoke(IPC.printerList),
    printReceipt: (html, opts) => ipcRenderer.invoke(IPC.printReceipt, html, opts),
    printRawEscPos: (buffer, printerName) => ipcRenderer.invoke(IPC.printRaw, buffer, printerName),
    openCashDrawer: (printerName) => ipcRenderer.invoke(IPC.openDrawer, printerName),
    printToPDF: (html, fileName) => ipcRenderer.invoke(IPC.printToPdf, html, fileName),
    printHtml: (html, opts) => ipcRenderer.invoke(IPC.printHtml, html, opts),
  },
  display: {
    open: () => ipcRenderer.send(IPC.displayOpen),
    close: () => ipcRenderer.send(IPC.displayClose),
    update: (payload) => ipcRenderer.send(IPC.displayUpdate, payload),
    onUpdate: (cb) => {
      const listener = (_e: unknown, p: CustomerDisplayPayload) => cb(p);
      ipcRenderer.on(IPC.displayPush, listener);
      return () => ipcRenderer.removeListener(IPC.displayPush, listener);
    },
  },
  config: {
    get: (k) => ipcRenderer.invoke(IPC.configGet, k),
    set: (k, v) => ipcRenderer.invoke(IPC.configSet, k, v),
    all: () => ipcRenderer.invoke(IPC.configAll),
  },
  app: {
    version: () => ipcRenderer.invoke(IPC.appVersion),
    toggleFullscreen: () => ipcRenderer.send(IPC.appFullscreen),
    setFullscreen: (on) => ipcRenderer.send(IPC.appSetFullscreen, on === true),
    quit: () => ipcRenderer.send(IPC.appQuit),
    openExternal: (url) => ipcRenderer.send(IPC.appOpenExternal, url),
    logError: (message, stack) => ipcRenderer.send(IPC.appLogError, message, stack),
    displays: () => ipcRenderer.invoke(IPC.appDisplays),
  },
  files: {
    saveAs: (data, defaultName, filters) => ipcRenderer.invoke(IPC.filesSaveAs, data, defaultName, filters),
    openFile: (filters) => ipcRenderer.invoke(IPC.filesOpen, filters),
  },
  server: {
    info: () => ipcRenderer.invoke(IPC.serverInfo),
    start: () => ipcRenderer.invoke(IPC.serverStart),
  },
};

contextBridge.exposeInMainWorld('pos', pos);
