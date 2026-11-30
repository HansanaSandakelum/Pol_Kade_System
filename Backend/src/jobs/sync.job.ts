/**
 * Cloud sync agent (phase 3, docs/SYNC.md) — runs on the shop PC inside the API service, so it keeps
 * syncing while the POS window is closed.
 *
 *  - Connected: sends the queue every `settings.sync.intervalMinutes` (default 2). A big queue (first sync)
 *    is sent in slices with a 2-second pause, so one run never holds the server for long.
 *  - No internet / cloud down: waits longer after each failure (2 → 4 → 8 → 10 min) and catches up when
 *    the cloud answers again. Nothing is lost — the queue just waits.
 *  - The cloud refuses (needs a person: update the cloud, pair again): retries every 30 min.
 *  - Register closed: syncs straight away (the forced day-end sync). Just paired: starts the first upload.
 *  - Not connected: nothing to send; the queue is cleared (pairing queues a fresh full copy anyway).
 */
import { prisma } from '../db/prisma';
import { AppError } from '../lib/errors';
import { events } from '../lib/events';
import { logger } from '../lib/logger';
import { getSettings } from '../modules/settings/service';
import { pushPending, type PushResult } from '../modules/sync/service';

export const CATCH_UP_MS = 2_000;
export const MAX_RETRY_MS = 10 * 60_000;
export const NEEDS_ATTENTION_MS = 30 * 60_000;
/** Batches per run (≈ 50,000 changes); the rest follows after CATCH_UP_MS. */
const BATCHES_PER_RUN = 100;

/** How long to wait before the next run. */
export function nextDelay(o: { intervalMs: number; failures: number; remaining?: number; errorCode?: string | null }): number {
  if (o.failures === 0) return (o.remaining ?? 0) > 0 ? CATCH_UP_MS : o.intervalMs;
  if (o.errorCode === 'SCHEMA_MISMATCH' || o.errorCode === 'CLOUD_ERROR') return NEEDS_ATTENTION_MS;
  return Math.min(o.intervalMs * 2 ** (o.failures - 1), MAX_RETRY_MS);
}

/** Clears the queue while not connected. One statement, so a pairing that commits meanwhile is never touched. */
async function dropQueueWhileUnpaired(): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM sync_changes
    WHERE NOT EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND cloud_url IS NOT NULL AND device_key IS NOT NULL)`;
}

async function isPaired() {
  const s = await prisma.syncState.findUnique({ where: { id: 1 }, select: { cloudUrl: true, deviceKey: true } });
  return !!(s?.cloudUrl && s.deviceKey);
}

export class SyncAgent {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private busy = false;
  private again = false;
  private intervalOverrideMs: number | null = null;
  private onClosed = () => this.runSoon();
  failures = 0;
  lastErrorCode: string | null = null;
  nextRunAt: Date | null = null;

  /** `intervalMs` overrides the setting (tests). */
  start(opts: { firstDelayMs?: number; intervalMs?: number } = {}) {
    if (!this.stopped) return;
    this.stopped = false;
    this.intervalOverrideMs = opts.intervalMs ?? null;
    events.on('session.closed', this.onClosed);
    events.on('sync.paired', this.onClosed);
    this.schedule(opts.firstDelayMs ?? 10_000);
  }

  stop() {
    this.stopped = true;
    events.off('session.closed', this.onClosed);
    events.off('sync.paired', this.onClosed);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextRunAt = null;
    this.failures = 0;
    this.lastErrorCode = null;
  }

  /** Run as soon as possible (register closed). If a run is busy, run once more right after it. */
  runSoon() {
    if (this.stopped) return;
    if (this.busy) this.again = true;
    else this.schedule(0);
  }

  /** Manual "Sync now": runs at once and reports the result or the error to the caller. */
  async syncNow(): Promise<PushResult> {
    if (this.stopped) return pushPending();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const { result, error } = await this.run();
    if (error) throw error;
    return result!;
  }

  status() {
    return { running: !this.stopped, nextRunAt: this.nextRunAt, consecutiveFailures: this.failures, lastErrorCode: this.lastErrorCode };
  }

  /** One run of the loop (exported for tests). */
  async tick() {
    this.timer = null;
    await this.run();
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.nextRunAt = new Date(Date.now() + ms);
    this.timer = setTimeout(() => void this.tick(), ms);
    this.timer.unref();
  }

  private async intervalMs() {
    if (this.intervalOverrideMs !== null) return this.intervalOverrideMs;
    try {
      return (await getSettings()).sync.intervalMinutes * 60_000;
    } catch {
      return 2 * 60_000;
    }
  }

  private async run(): Promise<{ result?: PushResult; error?: unknown }> {
    this.busy = true;
    this.nextRunAt = null;
    const intervalMs = await this.intervalMs();
    let delay = intervalMs;
    let out: { result?: PushResult; error?: unknown } = {};
    try {
      if (!(await isPaired())) {
        const dropped = await dropQueueWhileUnpaired();
        if (dropped > 0) logger.debug({ dropped }, 'cloud sync: not connected — queue cleared');
        this.failures = 0;
        this.lastErrorCode = null;
        out = { error: new AppError('VALIDATION_ERROR', 'This PC is not connected to a cloud — pair it first (Setup → Cloud sync)') };
      } else {
        const result = await pushPending({ maxBatches: BATCHES_PER_RUN });
        if (this.failures > 0) logger.info({ pushedOps: result.pushedOps }, 'cloud sync: connected again');
        this.failures = 0;
        this.lastErrorCode = null;
        delay = nextDelay({ intervalMs, failures: 0, remaining: result.remaining });
        out = { result };
      }
    } catch (err) {
      this.failures++;
      this.lastErrorCode = err instanceof AppError ? err.code : 'INTERNAL';
      delay = nextDelay({ intervalMs, failures: this.failures, errorCode: this.lastErrorCode });
      // Log the first failure of a streak only: being offline for hours must not flood the log.
      if (this.failures === 1) logger.warn({ code: this.lastErrorCode, msg: (err as Error).message }, 'cloud sync failed — will retry');
      out = { error: err };
    } finally {
      this.busy = false;
    }
    if (this.again) {
      this.again = false;
      delay = 0;
    }
    this.schedule(delay);
    return out;
  }
}

export const syncAgent = new SyncAgent();
