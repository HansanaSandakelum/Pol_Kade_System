import { describe, expect, it } from 'vitest';
import { CATCH_UP_MS, MAX_RETRY_MS, NEEDS_ATTENTION_MS, nextDelay } from './sync.job';

const twoMin = 2 * 60_000;

describe('cloud sync agent — when to run next', () => {
  it('runs every interval while everything is sent', () => {
    expect(nextDelay({ intervalMs: twoMin, failures: 0, remaining: 0 })).toBe(twoMin);
  });

  it('keeps going quickly while a big queue is being sent', () => {
    expect(nextDelay({ intervalMs: twoMin, failures: 0, remaining: 12_000 })).toBe(CATCH_UP_MS);
  });

  it('waits longer after each failed try, up to 10 minutes', () => {
    const d = (failures: number) => nextDelay({ intervalMs: twoMin, failures, errorCode: 'CLOUD_UNREACHABLE' });
    expect([d(1), d(2), d(3), d(4), d(9)]).toEqual([twoMin, 4 * 60_000, 8 * 60_000, MAX_RETRY_MS, MAX_RETRY_MS]);
  });

  it('retries every 30 minutes when a person must act (update the cloud, pair again)', () => {
    expect(nextDelay({ intervalMs: twoMin, failures: 1, errorCode: 'SCHEMA_MISMATCH' })).toBe(NEEDS_ATTENTION_MS);
    expect(nextDelay({ intervalMs: twoMin, failures: 5, errorCode: 'CLOUD_ERROR' })).toBe(NEEDS_ATTENTION_MS);
  });
});
