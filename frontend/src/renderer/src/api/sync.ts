import { get, post } from './client';
import type { SyncPushResult, SyncStatus } from '@renderer/types/api';

/** Cloud sync of this PC (backend docs/SYNC.md). Sending a big first copy can take a while → long timeouts. */
export const syncApi = {
  status: () => get<SyncStatus>('/sync/status'),
  pair: (cloudUrl: string, code: string) =>
    post<{ cloudUrl: string; deviceId: string; queued: number }>('/sync/pair', { cloudUrl, code }, { timeout: 120_000 }),
  unpair: () => post<SyncStatus>('/sync/unpair'),
  now: () => post<SyncPushResult>('/sync/now', undefined, { timeout: 180_000 }),
  /** Replaces ALL data on this PC with the cloud copy. Runs in the background; progress comes with GET /health. */
  restore: (cloudUrl: string, code: string, replaceExisting?: boolean) =>
    post<{ started: boolean; tables: number; rowsTotal: number }>('/sync/restore', { cloudUrl, code, replaceExisting }, { timeout: 120_000 }),
};
