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

/**
 * Ports that web clients (browsers, Node's fetch) refuse to connect to — the Fetch standard's "bad ports"
 * (e.g. 5060/5061 are SIP). A cloud server must not use them.
 */
export const BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117,
  119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697,
  10080,
]);

/**
 * https only — except this PC (a local test server). "localhost" becomes 127.0.0.1: on some Windows PCs
 * "localhost" resolves only to IPv6 (::1) while the server listens on IPv4.
 */
export function normalizeCloudUrl(input: string): string {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Enter the cloud address, e.g. https://sync.example.com');
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new AppError('VALIDATION_ERROR', 'The cloud address must start with https:// (http:// only for this PC: 127.0.0.1)');
  }
  if (u.port && BLOCKED_PORTS.has(Number(u.port))) {
    throw new AppError('VALIDATION_ERROR', `Port ${u.port} is blocked for web connections — the cloud server must use another port (e.g. 5070)`);
  }
  if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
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
    const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
    if (e.cause?.message === 'bad port') {
      throw new AppError('CLOUD_ERROR', 'The cloud address uses a port that web connections may not use — change the cloud server port (e.g. 5070)', { cloudUrl });
    }
    const why = e.name === 'TimeoutError' ? 'timed out' : (e.cause?.code ?? e.cause?.message ?? e.message ?? 'network error');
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
