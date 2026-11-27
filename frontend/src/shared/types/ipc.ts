/** Types shared by the Electron main process, the preload bridge and the renderer. */

export interface LocalConfig {
  backendUrl: string;
  registerCode: string;
  receiptPrinter: string;
  receiptWidthMm: 58 | 80;
  labelPrinter: string;
  openDrawerOnCash: boolean;
  customerDisplay: boolean;
  customerDisplayMonitor: number;
  kiosk: boolean;
  startOnLogin: boolean;
  language: 'en' | 'si' | 'ta';
}

export const DEFAULT_CONFIG: LocalConfig = {
  backendUrl: 'http://localhost:5050',
  registerCode: 'TILL-1',
  receiptPrinter: '',
  receiptWidthMm: 80,
  labelPrinter: '',
  openDrawerOnCash: true,
  customerDisplay: false,
  customerDisplayMonitor: 1,
  kiosk: false,
  startOnLogin: false,
  language: 'en',
};

export interface PrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
  status: number;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface CustomerDisplayLine {
  name: string;
  qty: number;
  total: number;
}

export interface CustomerDisplayPayload {
  shopName: string;
  currencySymbol: string;
  state: 'idle' | 'cart' | 'paid';
  lines: CustomerDisplayLine[];
  lastItem?: { name: string; qty: number; total: number } | null;
  total: number;
  paid?: number;
  change?: number;
  message?: string;
}

export interface PosBridge {
  printer: {
    list(): Promise<PrinterInfo[]>;
    printReceipt(html: string, opts: { printerName: string; widthMm: 58 | 80; copies?: number }): Promise<void>;
    printRawEscPos(buffer: Uint8Array, printerName: string): Promise<void>;
    openCashDrawer(printerName: string): Promise<void>;
    printToPDF(html: string, fileName: string): Promise<string | null>;
    printHtml(html: string, opts: { printerName?: string; landscape?: boolean }): Promise<void>;
  };
  display: {
    open(): void;
    close(): void;
    update(payload: CustomerDisplayPayload): void;
    onUpdate(cb: (payload: CustomerDisplayPayload) => void): () => void;
  };
  config: {
    get<K extends keyof LocalConfig>(k: K): Promise<LocalConfig[K]>;
    set<K extends keyof LocalConfig>(k: K, v: LocalConfig[K]): Promise<void>;
    all(): Promise<LocalConfig>;
  };
  app: {
    version(): Promise<string>;
    toggleFullscreen(): void;
    /** turn the main window's full screen on or off (sell page till mode) */
    setFullscreen(on: boolean): void;
    quit(): void;
    openExternal(url: string): void;
    logError(message: string, stack?: string): void;
    displays(): Promise<{ id: number; label: string; primary: boolean }[]>;
  };
  files: {
    saveAs(data: Uint8Array, defaultName: string, filters: FileFilter[]): Promise<string | null>;
    openFile(filters: FileFilter[]): Promise<{ name: string; data: Uint8Array } | null>;
  };
}

export const IPC = {
  printerList: 'printer:list',
  printReceipt: 'printer:printReceipt',
  printRaw: 'printer:printRaw',
  openDrawer: 'printer:openDrawer',
  printToPdf: 'printer:printToPdf',
  printHtml: 'printer:printHtml',
  displayOpen: 'display:open',
  displayClose: 'display:close',
  displayUpdate: 'display:update',
  displayPush: 'display:push',
  configGet: 'config:get',
  configSet: 'config:set',
  configAll: 'config:all',
  appVersion: 'app:version',
  appFullscreen: 'app:fullscreen',
  appSetFullscreen: 'app:setFullscreen',
  appQuit: 'app:quit',
  appOpenExternal: 'app:openExternal',
  appLogError: 'app:logError',
  appDisplays: 'app:displays',
  filesSaveAs: 'files:saveAs',
  filesOpen: 'files:open',
} as const;
