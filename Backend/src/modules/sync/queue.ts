/**
 * Cloud sync — the change queue on the shop PC (phase 1).
 *
 * Database triggers (migration 20261130020000_sync_change_log) record the primary key of every
 * inserted / updated / deleted row of a synced table in `sync_changes`. This module turns a slice
 * of that queue into an ordered list of operations for the cloud, and removes entries once the
 * cloud has confirmed them. See docs/SYNC.md.
 */
import { prisma, type Db } from '../../db/prisma';

export type RowKey = Record<string, unknown>;

/** Make the cloud's row equal to `row`. `row` is the exact JSON text of the whole row (to_jsonb), so no number loses precision. */
export interface SyncUpsert {
  op: 'upsert';
  table: string;
  key: RowKey;
  row: string;
}
/** Remove the row with this key from the cloud. */
export interface SyncDelete {
  op: 'delete';
  table: string;
  key: RowKey;
}
export type SyncOp = SyncUpsert | SyncDelete;

export interface SyncBatch {
  /** Queue entries this batch covers — pass them to ackBatch() once the cloud confirms. */
  seqs: bigint[];
  /** Operations in the order they must be applied. */
  ops: SyncOp[];
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
function assertIdent(name: string) {
  if (!IDENT.test(name)) throw new Error(`Unexpected identifier in the sync queue: ${JSON.stringify(name)}`);
  return name;
}

/** Stable identity of a row: table + its key values in column order. */
function rowId(table: string, key: RowKey) {
  return `${table}|${Object.keys(key)
    .sort()
    .map((k) => `${k}=${JSON.stringify(key[k])}`)
    .join('|')}`;
}

/**
 * Reads the oldest `limit` queue entries and builds the operations to send.
 *
 * - An upsert carries the row's *current* state (read now, not when it changed). A row changed
 *   several times is sent once, at its first position, so parents still come before children.
 * - A row deleted since it was queued is skipped — its own delete entry comes later in the queue.
 * - Deletes keep their position. A row deleted and then created again with the same key is
 *   sent as upsert → delete → upsert, so the cloud ends up with the row.
 */
export async function readBatch(db: Db = prisma, limit = 500): Promise<SyncBatch> {
  const changes = await db.$queryRaw<{ seq: bigint; table_name: string; row_key: RowKey; op: 'U' | 'D' }[]>`
    SELECT seq, table_name, row_key, op FROM sync_changes ORDER BY seq LIMIT ${limit}`;
  if (changes.length === 0) return { seqs: [], ops: [] };

  // Current state of every row with an upsert entry: one query per table.
  const keysByTable = new Map<string, RowKey[]>();
  for (const c of changes) {
    if (c.op !== 'U') continue;
    const list = keysByTable.get(c.table_name) ?? [];
    list.push(c.row_key);
    keysByTable.set(c.table_name, list);
  }
  const current = new Map<string, string>();
  for (const [table, keys] of keysByTable) {
    assertIdent(table);
    const cols = Object.keys(keys[0]).map(assertIdent);
    const keyObj = cols.map((c) => `'${c}', t."${c}"`).join(', ');
    const on = cols.map((c) => `t."${c}" = k."${c}"`).join(' AND ');
    const rows = await db.$queryRawUnsafe<{ key: RowKey; row: string }[]>(
      `SELECT jsonb_build_object(${keyObj}) AS key, to_jsonb(t)::text AS row
         FROM "${table}" t
         JOIN jsonb_populate_recordset(NULL::"${table}", $1::jsonb) k ON ${on}`,
      JSON.stringify(keys),
    );
    for (const r of rows) current.set(rowId(table, r.key), r.row);
  }

  const ops: SyncOp[] = [];
  const upserted = new Set<string>();
  for (const c of changes) {
    const id = rowId(c.table_name, c.row_key);
    if (c.op === 'D') {
      ops.push({ op: 'delete', table: c.table_name, key: c.row_key });
      upserted.delete(id);
      continue;
    }
    if (upserted.has(id)) continue;
    const row = current.get(id);
    if (row === undefined) continue;
    ops.push({ op: 'upsert', table: c.table_name, key: c.row_key, row });
    upserted.add(id);
  }
  return { seqs: changes.map((c) => c.seq), ops };
}

/** Removes confirmed entries. Only the given ones: a change made while the batch was in flight stays queued. */
export async function ackBatch(db: Db, seqs: bigint[]): Promise<number> {
  if (seqs.length === 0) return 0;
  return db.$executeRaw`DELETE FROM sync_changes WHERE seq = ANY(${seqs.map(String)}::bigint[])`;
}

/** Queues every row of every synced table (first sync, or a full re-send to a new cloud). Returns the number queued. */
export async function queueFullSnapshot(db: Db = prisma): Promise<number> {
  const [r] = await db.$queryRaw<{ n: bigint }[]>`SELECT grocerease_sync_queue_all() AS n`;
  return Number(r.n);
}

/** Tables that are synced (everything except temporary / PC-only tables). */
export async function syncedTables(db: Db = prisma): Promise<string[]> {
  const rows = await db.$queryRaw<{ t: string }[]>`SELECT grocerease_sync_tables() AS t`;
  return rows.map((r) => r.t);
}

export async function queueStatus(db: Db = prisma) {
  const [q] = await db.$queryRaw<{ pending: bigint; oldest: Date | null }[]>`
    SELECT count(*) AS pending, min(changed_at) AS oldest FROM sync_changes`;
  const s = await db.syncState.findUnique({ where: { id: 1 } });
  return {
    pending: Number(q.pending),
    oldestPendingAt: q.oldest,
    paired: !!(s?.cloudUrl && s?.deviceKey),
    cloudUrl: s?.cloudUrl ?? null,
    lastAttemptAt: s?.lastAttemptAt ?? null,
    lastSuccessAt: s?.lastSuccessAt ?? null,
    lastError: s?.lastError ?? null,
    pushedTotal: Number(s?.pushedTotal ?? 0n),
    snapshotQueuedAt: s?.snapshotQueuedAt ?? null,
  };
}
