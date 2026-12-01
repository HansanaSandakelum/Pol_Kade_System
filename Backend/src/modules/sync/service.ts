/**
 * Shop side of the cloud sync: pairing and sending the queue. See docs/SYNC.md.
 * Phase 3 adds the 2-minute timer, retries and the forced sync at day end on top of pushPending().
 */
import { prisma } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { events } from '../../lib/events';
import { AppError } from '../../lib/errors';
import type { Actor } from '../../middleware/auth';
import { databaseRole } from '../cloud/database';
import { getSettings } from '../settings/service';
import { callCloud, normalizeCloudUrl } from './client';
import { ackBatch, queueFullSnapshot, queueStatus, readBatch } from './queue';
import { schemaVersion } from './schema';

/** Stay under the 4.5 MB request limit of serverless hosts (Vercel). */
export const MAX_PUSH_BYTES = 3_500_000;
export const BATCH_SIZE = 500;

async function connection() {
  const s = await prisma.syncState.findUnique({ where: { id: 1 } });
  if (!s?.cloudUrl || !s.deviceId || !s.deviceKey) {
    throw new AppError('VALIDATION_ERROR', 'This PC is not connected to a cloud — pair it first (Setup → Cloud sync)');
  }
  return { cloudUrl: s.cloudUrl, deviceId: s.deviceId, deviceKey: s.deviceKey };
}

/**
 * Pairs this PC with a cloud using a one-time code, then queues a fresh full copy of the database
 * (anything queued before pairing is dropped — the full copy already contains it).
 */
export async function pairWithCloud(actor: Actor, body: { cloudUrl: string; code: string }) {
  const cloudUrl = normalizeCloudUrl(body.cloudUrl);
  if ((await databaseRole(prisma)) === 'cloud') throw new AppError('VALIDATION_ERROR', 'This database is a cloud database — a shop cannot pair with it');
  const settings = await getSettings();
  const outletIds = (await prisma.outlet.findMany({ select: { id: true } })).map((o) => o.id);
  const r = await callCloud<{ deviceId: string; deviceKey: string; schemaVersion: string }>(cloudUrl, '/sync/pair', {
    method: 'POST',
    body: { code: body.code, name: settings.shop.name || 'Shop', outletIds },
  });
  return prisma.$transaction(
    async (tx) => {
      const data = { cloudUrl, deviceId: r.deviceId, deviceKey: r.deviceKey, lastError: null, lastSuccessAt: null, lastAttemptAt: null, pushedTotal: 0n };
      await tx.syncState.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
      await tx.$executeRaw`DELETE FROM sync_changes`;
      const queued = await queueFullSnapshot(tx);
      await audit(tx, actor, { action: 'sync.pair', entity: 'sync', after: { cloudUrl, deviceId: r.deviceId, queued } });
      return { cloudUrl, deviceId: r.deviceId, queued, cloudSchemaVersion: r.schemaVersion };
    },
    { timeout: 120_000 },
  ).then((result) => {
    events.emit('sync.paired'); // the agent starts the first upload straight away
    return result;
  });
}

export async function unpair(actor: Actor) {
  const before = await prisma.syncState.findUnique({ where: { id: 1 } });
  await prisma.syncState.upsert({
    where: { id: 1 },
    create: { id: 1 },
    update: { cloudUrl: null, deviceId: null, deviceKey: null, lastError: null },
  });
  await audit(prisma, actor, { action: 'sync.unpair', entity: 'sync', before: { cloudUrl: before?.cloudUrl ?? null, deviceId: before?.deviceId ?? null } });
  return queueStatus();
}

export interface PushResult {
  batches: number;
  pushedOps: number;
  remaining: number;
  done: boolean;
}

let running: Promise<PushResult> | null = null;

/**
 * Sends the queue to the cloud, oldest first, one batch at a time; each batch is removed only after
 * the cloud confirms it. Safe to call often: a call while another is running joins it.
 */
export function pushPending(opts: { maxBatches?: number; batchSize?: number; maxBytes?: number } = {}): Promise<PushResult> {
  if (!running) {
    running = doPush(opts).finally(() => {
      running = null;
    });
  }
  return running;
}

async function doPush({ maxBatches = Infinity, batchSize = BATCH_SIZE, maxBytes = MAX_PUSH_BYTES }: { maxBatches?: number; batchSize?: number; maxBytes?: number }): Promise<PushResult> {
  const conn = await connection();
  const startedAt = new Date();
  const version = await schemaVersion(prisma);
  await prisma.syncState.update({ where: { id: 1 }, data: { lastAttemptAt: new Date() } });
  let batches = 0;
  let pushedOps = 0;
  let size = batchSize;
  try {
    // Nothing waiting: still check the connection and the key, so "synced" means the cloud really answered.
    if ((await queueStatus()).pending === 0) {
      await callCloud(conn.cloudUrl, '/sync/ping', { deviceId: conn.deviceId, deviceKey: conn.deviceKey, timeoutMs: 15_000 });
    }
    while (batches < maxBatches) {
      const batch = await readBatch(prisma, size);
      if (batch.seqs.length === 0) break;
      if (batch.ops.length > 0) {
        const payload = { schemaVersion: version, ops: batch.ops };
        const bytes = Buffer.byteLength(JSON.stringify(payload));
        if (bytes > maxBytes) {
          if (size > 1) {
            size = Math.max(1, Math.floor(size / 2));
            continue;
          }
          throw new AppError('VALIDATION_ERROR', `A single ${batch.ops[0].table} row is too large to send (${bytes} bytes)`);
        }
        await callCloud(conn.cloudUrl, '/sync/push', { method: 'POST', body: payload, deviceId: conn.deviceId, deviceKey: conn.deviceKey, timeoutMs: 60_000 });
      }
      await ackBatch(prisma, batch.seqs);
      await prisma.syncState.update({ where: { id: 1 }, data: { pushedTotal: { increment: batch.ops.length } } });
      batches++;
      pushedOps += batch.ops.length;
      size = batchSize;
    }
  } catch (err) {
    await prisma.syncState.update({ where: { id: 1 }, data: { lastError: (err as Error).message.slice(0, 500) } });
    throw err;
  }
  // "Synced up to <startedAt>": everything that was waiting when this run began has reached the cloud
  // (changes made during the run go next time — so a busy shop still counts as up to date).
  const { pending, oldestPendingAt } = await queueStatus();
  if (pending === 0 || (oldestPendingAt && oldestPendingAt >= startedAt)) {
    await prisma.syncState.update({ where: { id: 1 }, data: { lastSuccessAt: startedAt, lastError: null } });
  }
  return { batches, pushedOps, remaining: pending, done: pending === 0 };
}
