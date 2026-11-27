import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

/** Append-only error log in %APPDATA%/GrocerEase POS/logs/app-YYYY-MM-DD.log (kept 30 days). */
export function logError(message: string, stack?: string) {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    fs.appendFileSync(path.join(dir, `app-${day}.log`), `[${new Date().toISOString()}] ${message}\n${stack ? `${stack}\n` : ''}`);
    for (const f of fs.readdirSync(dir)) {
      const m = /^app-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
      if (m && Date.now() - new Date(m[1]).getTime() > 30 * 86_400_000) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch {
    /* logging must never crash the app */
  }
}
