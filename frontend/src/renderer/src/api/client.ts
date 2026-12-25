import axios, { AxiosError, type AxiosRequestConfig } from 'axios';
import type { ApiErrorBody, ListMeta, Paged } from '@renderer/types/api';
import { useAuthStore } from '@renderer/stores/authStore';
import { useConnectionStore } from '@renderer/stores/connectionStore';
import { requestOverride } from '@renderer/stores/overrideStore';

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details: ApiErrorBody['details'] = {},
  ) {
    super(message);
  }
}

/** Errors a manager PIN can resolve: the dialog opens automatically and the request is retried. */
const OVERRIDABLE = new Set(['OVERRIDE_REQUIRED', 'CREDIT_LIMIT_EXCEEDED', 'CREDIT_BLOCKED', 'CUSTOMER_OVERDUE']);

export const http = axios.create({ timeout: 30_000 });

export function setBaseUrl(backendUrl: string) {
  http.defaults.baseURL = `${backendUrl.replace(/\/+$/, '')}/api/v1`;
}
export const getBackendUrl = () => (http.defaults.baseURL ?? '').replace(/\/api\/v1$/, '');
setBaseUrl('http://localhost:5050');

type Cfg = AxiosRequestConfig & { _overrideTried?: boolean; skipOverride?: boolean; skipAuthRedirect?: boolean };

http.interceptors.request.use((config) => {
  const token = useAuthStore.getState().token;
  if (token && !config.headers.Authorization) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

/** When a login token was issued (its "iat", seconds), read from the token itself; 0 if unreadable. */
export function tokenIssuedAt(token: string | null | undefined): number {
  try {
    const part = (token ?? '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const iat = JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '='))).iat;
    return typeof iat === 'number' ? iat : 0;
  } catch {
    return 0;
  }
}

/**
 * Take a renewed token from the server only if it is newer than the one in use. A response replayed from the
 * browser cache can carry an old token; taking it would swap the current login for an expired one.
 */
export function shouldAcceptToken(fresh: unknown, current: string | null): fresh is string {
  if (typeof fresh !== 'string' || !fresh || fresh === current) return false;
  return !current || tokenIssuedAt(fresh) > tokenIssuedAt(current);
}

http.interceptors.response.use(
  (res) => {
    const fresh = res.headers['x-access-token'];
    if (shouldAcceptToken(fresh, useAuthStore.getState().token)) useAuthStore.getState().setToken(fresh);
    return res;
  },
  async (err: AxiosError<{ error?: ApiErrorBody }>) => {
    const cfg = (err.config ?? {}) as Cfg;
    if (!err.response) {
      useConnectionStore.getState().markFailure();
      throw new ApiError('NETWORK', 'Cannot reach the POS server', 0);
    }
    const body = err.response.data?.error;
    const code = body?.code ?? (err.response.status === 404 ? 'NOT_FOUND' : 'INTERNAL');
    const apiErr = new ApiError(code, body?.message ?? err.message, err.response.status, body?.details ?? {});

    if (code === 'MAINTENANCE') useConnectionStore.getState().setMaintenance(true, body?.message ?? null);
    // Log out only if the rejected request used the current token: an answer to a request sent with an older token
    // (e.g. still on its way while the user logged in again) must not end the new login.
    const current = useAuthStore.getState().token;
    const sent = String(err.config?.headers?.Authorization ?? '');
    if (code === 'UNAUTHORIZED' && !cfg.skipAuthRedirect && current && (!sent || sent === `Bearer ${current}`)) useAuthStore.getState().logout('expired');
    if (code === 'PASSWORD_CHANGE_REQUIRED') useAuthStore.getState().setMustChangePassword(true);

    // CREDIT_BLOCKED is only PIN-overridable when the server names a permission
    // (a blocked account). "Credit disabled" or "walk-in" can't be fixed with a PIN.
    const pinCanFix = OVERRIDABLE.has(code) && (code !== 'CREDIT_BLOCKED' || !!body?.details?.permission);
    if (pinCanFix && !cfg._overrideTried && !cfg.skipOverride) {
      const permission = (body?.details?.permission as string | undefined) ?? 'credit.override';
      const token = await requestOverride({ permission, reason: apiErr.message, code });
      if (token) {
        const retry: Cfg = { ...cfg, _overrideTried: true, headers: { ...(cfg.headers ?? {}), 'X-Override-Token': token } };
        return http.request(retry);
      }
    }
    throw apiErr;
  },
);

/** GET/POST helpers that unwrap the `{ data, meta }` envelope. */
export async function get<T>(url: string, params?: object, cfg: Cfg = {}): Promise<T> {
  const r = await http.get<{ data: T }>(url, { ...cfg, params: clean(params) });
  return r.data.data;
}
export async function getList<T>(url: string, params?: object): Promise<Paged<T>> {
  const r = await http.get<{ data: T[]; meta: ListMeta }>(url, { params: clean(params) });
  return { items: r.data.data, meta: r.data.meta ?? { page: 1, pageSize: r.data.data.length, total: r.data.data.length } };
}
export async function post<T>(url: string, body?: unknown, cfg: Cfg = {}): Promise<T> {
  const r = await http.post<{ data: T }>(url, body ?? {}, cfg);
  return r.data.data;
}
/** POST returning the whole envelope (e.g. sales: meta.duplicate). */
export async function postFull<T>(url: string, body?: unknown, cfg: Cfg = {}) {
  const r = await http.post<{ data: T; meta?: Record<string, unknown> }>(url, body ?? {}, cfg);
  return { data: r.data.data, meta: r.data.meta ?? {}, status: r.status };
}
export async function patch<T>(url: string, body?: unknown, cfg: Cfg = {}): Promise<T> {
  const r = await http.patch<{ data: T }>(url, body ?? {}, cfg);
  return r.data.data;
}
export async function del<T>(url: string, cfg: Cfg = {}): Promise<T> {
  const r = await http.delete<{ data: T }>(url, cfg);
  return r.data.data;
}
export async function upload<T>(url: string, file: File | Blob, fileName: string, params?: object): Promise<T> {
  const fd = new FormData();
  fd.append('file', file, fileName);
  const r = await http.post<{ data: T }>(url, fd, { params: clean(params), timeout: 300_000 });
  return r.data.data;
}
export async function download(url: string, params?: object): Promise<{ data: Uint8Array; fileName: string; type: string }> {
  const r = await http.get<ArrayBuffer>(url, { params: clean(params), responseType: 'arraybuffer', timeout: 120_000 });
  const cd = String(r.headers['content-disposition'] ?? '');
  const m = /filename="?([^"]+)"?/.exec(cd);
  return { data: new Uint8Array(r.data), fileName: m?.[1] ?? 'download', type: String(r.headers['content-type'] ?? '') };
}

function clean(params?: object) {
  if (!params) return undefined;
  return Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

/** Human message for any error (used by toasts). */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const issues = e.details?.issues;
    if (e.code === 'VALIDATION_ERROR' && Array.isArray(issues) && issues.length) {
      return `${e.message}: ${issues.map((i) => (i.path ? `${i.path} — ${i.message}` : i.message)).join('; ')}`;
    }
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
