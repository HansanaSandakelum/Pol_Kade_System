/**
 * Shop → cloud HTTP calls. Every failure becomes one of:
 *   CLOUD_UNREACHABLE — no internet / server down / timeout (try again later)
 *   SCHEMA_MISMATCH   — the cloud server must be updated first
 *   CLOUD_ERROR       — the cloud answered with an error (wrong pairing code, device replaced, bad batch…)
 * A cloud "401" is never passed through as UNAUTHORIZED, so the POS app does not log the cashier out.
 */
import { AppError } from '../../lib/errors';

export interface CloudCall {
  method?: 'GET' | 'POST';
  body?: unknown;
  deviceId?: string;
  deviceKey?: string;
  timeoutMs?: number;
}

/** https only — except this PC or a local test server. */
export function normalizeCloudUrl(input: string): string {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Enter the cloud address, e.g. https://sync.example.com');
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new AppError('VALIDATION_ERROR', 'The cloud address must start with https:// (http:// only for localhost)');
  }
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

export async function callCloud<T>(cloudUrl: string, path: string, opts: CloudCall = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.deviceKey) {
    headers.authorization = `Bearer ${opts.deviceKey}`;
    headers['x-device-id'] = opts.deviceId ?? '';
  }
  let res: Response;
  try {
    res = await fetch(`${cloudUrl}/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
  } catch (err) {
    const e = err as { name?: string; message?: string; cause?: { code?: string } };
    const why = e.name === 'TimeoutError' ? 'timed out' : (e.cause?.code ?? e.message ?? 'network error');
    throw new AppError('CLOUD_UNREACHABLE', `Cannot reach the cloud (${why}) — no internet, or the cloud server is down`, { cloudUrl });
  }
  const text = await res.text();
  let json: { data?: T; error?: { code?: string; message?: string; details?: unknown } } | null = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const e = json?.error;
    if (e?.code === 'SCHEMA_MISMATCH') throw new AppError('SCHEMA_MISMATCH', e.message ?? 'Update the cloud server first', e.details);
    if (res.status >= 500 && !e) throw new AppError('CLOUD_UNREACHABLE', `The cloud server is not available (HTTP ${res.status})`, { cloudUrl });
    throw new AppError('CLOUD_ERROR', `Cloud: ${e?.message ?? `HTTP ${res.status}`}`, { cloudCode: e?.code ?? null, status: res.status, details: e?.details });
  }
  return (json?.data ?? null) as T;
}
