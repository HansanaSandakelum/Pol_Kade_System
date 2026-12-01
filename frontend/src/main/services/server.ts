import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerInfo } from '@shared/types/ipc';

/**
 * The shop server installed by the one-.exe installer (installer/setup/setup.mjs):
 * %ProgramData%\GrocerEase\runtime.json says where the API listens; two Windows services run it.
 */
const SVC_DB = 'GrocerEaseDatabase';
const SVC_API = 'GrocerEaseAPI';

interface Runtime {
  apiUrl: string;
  version: string;
  services: boolean;
  dataDir: string;
}

export const runtimeFile = () => path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'GrocerEase', 'runtime.json');

export function readRuntime(): Runtime | null {
  try {
    const r = JSON.parse(fs.readFileSync(runtimeFile(), 'utf8')) as Partial<Runtime>;
    return typeof r.apiUrl === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(r.apiUrl)
      ? { apiUrl: r.apiUrl, version: String(r.version ?? ''), services: r.services === true, dataDir: String(r.dataDir ?? '') }
      : null;
  } catch {
    return null;
  }
}

function sc(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('sc.exe', args, { windowsHide: true, timeout: 30_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, out: `${stdout}${stderr}` });
    });
  });
}

async function state(name: string): Promise<string | null> {
  const r = await sc(['query', name]);
  if (r.code !== 0) return null; // 1060: not registered
  return (r.out.match(/STATE\s*:\s*\d+\s+(\w+)/) ?? [])[1] ?? 'UNKNOWN';
}

export async function serverInfo(): Promise<ServerInfo | null> {
  const rt = readRuntime();
  if (!rt) return null;
  const [database, api] = rt.services ? await Promise.all([state(SVC_DB), state(SVC_API)]) : [null, null];
  return { ...rt, database, api };
}

async function startOne(name: string, label: string): Promise<string | null> {
  if ((await state(name)) === 'RUNNING') return null;
  const r = await sc(['start', name]);
  // 1056 = already running
  if (r.code !== 0 && !/1056/.test(r.out)) {
    if (/\b5\b|access is denied/i.test(r.out)) return `Windows did not allow starting the ${label}. Restart the PC, or ask the administrator.`;
    if (r.code === 1060 || /1060/.test(r.out)) return `The ${label} is not installed — reinstall GrocerEase POS.`;
  }
  for (let i = 0; i < 90; i++) {
    const s = await state(name);
    if (s === 'RUNNING') return null;
    if (s === 'STOPPED' && i > 6) break; // it started and stopped again
    await new Promise((res) => setTimeout(res, 1000));
  }
  return `The ${label} did not start. Details: %ProgramData%\\GrocerEase\\logs`;
}

/** Start the database, then the API. Signed-in users may do this (the setup grants "start" on both services). */
export async function startServer(): Promise<{ ok: boolean; message: string }> {
  const rt = readRuntime();
  if (!rt?.services) return { ok: false, message: 'The shop server is not installed as a Windows service on this PC.' };
  const db = await startOne(SVC_DB, 'database service');
  if (db) return { ok: false, message: db };
  const api = await startOne(SVC_API, 'API service');
  if (api) return { ok: false, message: api };
  return { ok: true, message: 'The shop server is running.' };
}
