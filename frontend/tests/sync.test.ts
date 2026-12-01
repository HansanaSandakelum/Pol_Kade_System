import { describe, expect, it } from 'vitest';
import { describeSync, syncProblem } from '@renderer/lib/sync';
import type { SyncStatus } from '@renderer/types/api';

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const status = (over: Partial<SyncStatus> = {}): SyncStatus => ({
  paired: true,
  cloudUrl: 'http://localhost:5060',
  pending: 0,
  oldestPendingAt: null,
  lastAttemptAt: minutesAgo(1),
  lastSuccessAt: minutesAgo(1),
  lastError: null,
  pushedTotal: 1200,
  snapshotQueuedAt: minutesAgo(60),
  stale: false,
  ...over,
  agent: { running: true, nextRunAt: null, consecutiveFailures: 0, lastErrorCode: null, ...over.agent },
});

describe('cloud sync status in plain words', () => {
  it('not connected', () => {
    expect(describeSync(undefined).tone).toBe('off');
    expect(describeSync(status({ paired: false }))).toMatchObject({ tone: 'off', label: 'Cloud backup off' });
  });

  it('everything sent', () => {
    const d = describeSync(status());
    expect(d.tone).toBe('ok');
    expect(d.label).toMatch(/^Cloud synced .*ago$/);
    expect(d.detail).toBe('Everything is in the cloud.');
  });

  it('a few new changes waiting for the next run is still "ok"', () => {
    expect(describeSync(status({ pending: 12 }))).toMatchObject({ tone: 'ok', detail: '12 new changes will go with the next sync.' });
  });

  it('first upload after pairing', () => {
    expect(describeSync(status({ pending: 1500, lastSuccessAt: null }))).toMatchObject({ tone: 'busy', label: 'Uploading · 1,500 changes left' });
  });

  it('offline: shows how much is waiting and says the data is safe', () => {
    const d = describeSync(
      status({ pending: 37, lastError: 'Cannot reach the cloud (ECONNREFUSED) — no internet, or the cloud server is down', agent: { running: true, nextRunAt: null, consecutiveFailures: 2, lastErrorCode: 'CLOUD_UNREACHABLE' } }),
    );
    expect(d).toMatchObject({ tone: 'warn', label: 'Offline · 37 changes waiting' });
    expect(d.detail).toMatch(/Sales are safe on this PC/);
  });

  it('cloud needs updating / PC replaced → needs attention', () => {
    expect(syncProblem(status({ lastError: 'x', agent: { running: true, nextRunAt: null, consecutiveFailures: 1, lastErrorCode: 'SCHEMA_MISMATCH' } }))).toMatch(/Update the cloud server/);
    const replaced = describeSync(status({ lastError: 'Cloud: This shop PC is not paired with the cloud, or another PC was paired since. Pair again.', agent: { running: true, nextRunAt: null, consecutiveFailures: 1, lastErrorCode: 'CLOUD_ERROR' } }));
    expect(replaced).toMatchObject({ tone: 'warn', label: 'Cloud needs attention' });
    expect(replaced.detail).toMatch(/Connect this PC again/);
  });

  it('24 hours behind wins over everything else', () => {
    expect(describeSync(status({ stale: true, lastSuccessAt: minutesAgo(26 * 60) })).tone).toBe('bad');
    expect(describeSync(status({ stale: true, lastSuccessAt: null })).label).toBe('Cloud: never synced');
  });

  it('one change, singular', () => {
    expect(describeSync(status({ pending: 1, lastError: 'Cannot reach the cloud', agent: { running: true, nextRunAt: null, consecutiveFailures: 1, lastErrorCode: 'CLOUD_UNREACHABLE' } })).label).toBe('Offline · 1 change waiting');
  });
});
