import { prisma, type Db } from '../../db/prisma';

/** Connected, but nothing has reached the cloud for this long → the SYNC_STALE warning. */
export const SYNC_STALE_MS = 24 * 3600_000;

/**
 * True when this PC is paired and the cloud has not received everything for 24 hours
 * (counted from the last complete sync, or from pairing if none has succeeded yet).
 * A PC that is not paired is never stale: the cloud is optional.
 */
export async function isSyncStale(db: Db = prisma, now = Date.now()): Promise<boolean> {
  const s = await db.syncState.findUnique({ where: { id: 1 } });
  if (!s?.cloudUrl || !s.deviceKey) return false;
  const since = s.lastSuccessAt ?? s.snapshotQueuedAt;
  return !since || now - since.getTime() > SYNC_STALE_MS;
}
