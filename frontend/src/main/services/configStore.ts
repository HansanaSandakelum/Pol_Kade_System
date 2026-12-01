import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG, type LocalConfig } from '@shared/types/ipc';
import { readRuntime } from './server';

/** Tiny JSON config store in %APPDATA%/GrocerEase POS/config.json (atomic writes). */
let cache: LocalConfig | null = null; // what is saved in the file
const file = () => path.join(app.getPath('userData'), 'config.json');

function saved(): LocalConfig {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8')) as Partial<LocalConfig>;
    cache = { ...DEFAULT_CONFIG, ...raw };
  } catch {
    cache = { ...DEFAULT_CONFIG };
  }
  return cache;
}

/**
 * The settings in use. Installed by the one-.exe installer, the server address comes from
 * %ProgramData%\GrocerEase\runtime.json (the port can differ per PC) — unless someone typed another
 * address in Settings → Connection (backendUrlAuto = false).
 */
export function loadConfig(): LocalConfig {
  const cfg = saved();
  const rt = cfg.backendUrlAuto !== false ? readRuntime() : null;
  return rt ? { ...cfg, backendUrl: rt.apiUrl } : cfg;
}

export function saveConfig<K extends keyof LocalConfig>(key: K, value: LocalConfig[K]) {
  const cfg = { ...saved(), [key]: value };
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, file());
  cache = cfg;
}

const VALIDATORS: { [K in keyof LocalConfig]: (v: unknown) => boolean } = {
  backendUrl: (v) => typeof v === 'string' && /^https?:\/\/[^\s]+$/.test(v),
  backendUrlAuto: (v) => typeof v === 'boolean',
  registerCode: (v) => typeof v === 'string' && /^[A-Z0-9-]{1,20}$/.test(v),
  receiptPrinter: (v) => typeof v === 'string' && v.length < 300,
  receiptWidthMm: (v) => v === 58 || v === 80,
  labelPrinter: (v) => typeof v === 'string' && v.length < 300,
  openDrawerOnCash: (v) => typeof v === 'boolean',
  customerDisplay: (v) => typeof v === 'boolean',
  customerDisplayMonitor: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 10,
  kiosk: (v) => typeof v === 'boolean',
  startOnLogin: (v) => typeof v === 'boolean',
  language: (v) => v === 'en' || v === 'si' || v === 'ta',
};

export function isValidConfig(key: unknown, value: unknown): key is keyof LocalConfig {
  return typeof key === 'string' && key in VALIDATORS && VALIDATORS[key as keyof LocalConfig](value);
}
