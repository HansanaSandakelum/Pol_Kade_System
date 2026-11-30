/**
 * Restore this PC from the cloud (phase 5, docs/SYNC.md) — e.g. the shop PC broke and this is the new one.
 *
 *  1. Checks: not a cloud database; this PC has no sales, or the user confirmed replacing them.
 *  2. Pairs with the cloud (restore mode: the old PC's key is revoked) and reads the manifest; this PC
 *     must already know every migration the cloud has.
 *  3. Background job (progress in GET /health → `restore`):
 *     safety backup of this PC → maintenance mode → ONE transaction: empty every synced table, then
 *     download the cloud copy table by table (parents first, page by page) and insert it. Nothing is
 *     queued for sending back (sync capture off). Any error → the transaction rolls back: this PC is
 *     unchanged, and the device key is not saved.
 *  4. Saves the cloud connection — this PC continues as the shop; automatic sync carries on.
 * Users, passwords and settings come from the cloud: everyone logs in again with their usual accounts.
 * Product photos are files on the old PC's disk and are not in the cloud.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { AppError } from '../../lib/errors';
import { events } from '../../lib/events';
import { logger } from '../../lib/logger';
import { setMaintenance } from '../../middleware/maintenance';
import type { Actor } from '../../middleware/auth';
import { runBackup } from '../backup/service';
import { databaseRole } from '../cloud/database';
import { getSettings, invalidateSettingsCache } from '../settings/service';
import { callCloud, normalizeCloudUrl } from './client';
import { selfReferences } from './order';
import { syncedTables } from './queue';
import { hasMigration } from './schema';

type Tx = Prisma.TransactionClient;

export interface RestoreProgress {
  state: 'idle' | 'running' | 'done' | 'failed';
  step: string;
  table: string | null;
  rowsDone: number;
  rowsTotal: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  error: string | null;
  safetyBackup: string | null;
}

const idle = (): RestoreProgress => ({ state: 'idle', step: '', table: null, rowsDone: 0, rowsTotal: 0, startedAt: null, finishedAt: null, error: null, safetyBackup: null });
let progress: RestoreProgress = idle();
let job: Promise<void> | null = null;

export const restoreProgress = (): RestoreProgress => ({ ...progress });
/** Tests: wait for the background job. */
export const restoreJob = () => job;

interface Manifest {
  schemaVersion: string;
  tables: { table: string; rows: number }[];
  rowsTotal: number;
}
interface Conn {
  cloudUrl: string;
  deviceId: string;
  deviceKey: string;
}

const q = (c: string) => `"${c}"`;

export async function startRestore(actor: Actor, body: { cloudUrl: string; code: string; replaceExisting?: boolean }) {
  if (progress.state === 'running') throw new AppError('CONFLICT', 'A restore is already running');
  const cloudUrl = normalizeCloudUrl(body.cloudUrl);
  if ((await databaseRole(prisma)) === 'cloud') throw new AppError('VALIDATION_ERROR', 'This is the cloud database — it cannot be restored from itself');
  const sales = await prisma.sale.count();
  if (sales > 0 && !body.replaceExisting) {
    throw new AppError('CONFLICT', `This PC already has ${sales.toLocaleString()} sales. Restoring replaces ALL data on this PC with the cloud copy.`, {
      needsConfirm: true,
      sales,
    });
  }

  const settings = await getSettings();
  const pair = await callCloud<{ deviceId: string; deviceKey: string }>(cloudUrl, '/sync/pair', {
    method: 'POST',
    body: { code: body.code, name: `${settings.shop.name || 'Shop'} (restored PC)`, restore: true },
  });
  const conn: Conn = { cloudUrl, deviceId: pair.deviceId, deviceKey: pair.deviceKey };
  const manifest = await callCloud<Manifest>(cloudUrl, '/sync/manifest', { ...conn, timeoutMs: 60_000 });
  if (!(await hasMigration(prisma, manifest.schemaVersion))) {
    throw new AppError('SCHEMA_MISMATCH', 'The cloud holds data from a newer version of GrocerEase — update the app on this PC first, then restore', {
      cloud: manifest.schemaVersion,
    });
  }
  const local = new Set(await syncedTables());
  const missing = manifest.tables.filter((t) => !local.has(t.table)).map((t) => t.table);
  if (missing.length) throw new AppError('SCHEMA_MISMATCH', `This PC has no table(s) ${missing.join(', ')} — update the app on this PC first`);

  progress = { ...idle(), state: 'running', step: 'Starting', rowsTotal: manifest.rowsTotal, startedAt: new Date() };
  job = run(actor, conn, manifest).finally(() => {
    job = null;
  });
  return { started: true, tables: manifest.tables.length, rowsTotal: manifest.rowsTotal };
}

async function run(actor: Actor, conn: Conn, manifest: Manifest) {
  try {
    progress.step = 'Safety backup of this PC';
    const safety = await runBackup('pre_restore', actor);
    progress.safetyBackup = safety.fileName;

    setMaintenance(true, 'Restoring this PC from the cloud — please wait');
    progress.step = 'Downloading the cloud copy';
    const self = await selfReferences(prisma);
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('grocerease.sync_capture', 'off', true)`;
        const all = await syncedTables(tx);
        await tx.$executeRawUnsafe(`TRUNCATE TABLE ${all.map(q).join(', ')}`);
        for (const { table, rows } of manifest.tables) {
          progress.table = table;
          if (rows === 0) continue;
          await restoreTable(tx, conn, table, self.get(table));
        }
        await tx.$executeRaw`DELETE FROM sync_changes`;
      },
      { timeout: 60 * 60_000, maxWait: 30_000 },
    );

    progress.step = 'Finishing';
    const now = new Date();
    const state = { cloudUrl: conn.cloudUrl, deviceId: conn.deviceId, deviceKey: conn.deviceKey, lastError: null, lastAttemptAt: now, lastSuccessAt: now, pushedTotal: 0n, snapshotQueuedAt: now };
    await prisma.syncState.upsert({ where: { id: 1 }, create: { id: 1, ...state }, update: state });
    invalidateSettingsCache();
    // The user who started the restore may not exist in the restored data → no user id on this entry.
    await audit(prisma, null, {
      action: 'sync.restore',
      entity: 'sync',
      after: { cloudUrl: conn.cloudUrl, rows: progress.rowsDone, by: actor.username ?? actor.userId, safetyBackup: progress.safetyBackup },
    });
    progress = { ...progress, state: 'done', step: 'Done', table: null, finishedAt: new Date() };
    events.emit('sync.paired');
    logger.info({ rows: progress.rowsDone }, 'restored from the cloud');
  } catch (err) {
    logger.error({ err }, 'restore from the cloud failed');
    progress = {
      ...progress,
      state: 'failed',
      step: 'Failed',
      finishedAt: new Date(),
      error: `${(err as Error).message}${progress.safetyBackup ? ` — nothing on this PC was changed (safety backup: ${progress.safetyBackup})` : ' — nothing on this PC was changed'}`,
    };
  } finally {
    setMaintenance(false);
  }
}

async function restoreTable(tx: Tx, conn: Conn, table: string, selfRef: { column: string; references: string } | undefined) {
  const buffered: string[] = [];
  let after: Record<string, unknown> | null = null;
  do {
    const query = new URLSearchParams({ table, limit: '1000' });
    if (after) query.set('after', JSON.stringify(after));
    const page: { rows: string[]; next: Record<string, unknown> | null } = await callCloud(conn.cloudUrl, `/sync/export?${query}`, { ...conn, timeoutMs: 60_000 });
    if (page.rows.length) {
      if (selfRef) buffered.push(...page.rows);
      else {
        await insertRows(tx, table, page.rows);
        progress.rowsDone += page.rows.length;
      }
    }
    after = page.next;
  } while (after);
  if (selfRef && buffered.length) await insertSelfReferencing(tx, table, selfRef, buffered);
}

function columnList(table: string, rows: string[]) {
  const cols = Object.keys(JSON.parse(rows[0]) as object);
  for (const c of cols) if (!/^[a-z_][a-z0-9_]*$/.test(c)) throw new AppError('VALIDATION_ERROR', `Bad column "${c}" in ${table}`);
  return cols.map(q).join(', ');
}

async function insertRows(tx: Tx, table: string, rows: string[]) {
  const list = columnList(table, rows);
  await tx.$executeRawUnsafe(`INSERT INTO ${q(table)} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${q(table)}, $1::jsonb)`, `[${rows.join(',')}]`);
}

/** Parents before children inside one table (e.g. sub-categories): insert in rounds until all are in. */
async function insertSelfReferencing(tx: Tx, table: string, ref: { column: string; references: string }, rows: string[]) {
  const list = columnList(table, rows);
  const json = `[${rows.join(',')}]`;
  const [c, r] = [q(ref.column), q(ref.references)];
  for (;;) {
    const n = await tx.$executeRawUnsafe(
      `INSERT INTO ${q(table)} (${list})
       SELECT ${list} FROM jsonb_populate_recordset(NULL::${q(table)}, $1::jsonb) s
       WHERE NOT EXISTS (SELECT 1 FROM ${q(table)} x WHERE x.${r} = s.${r})
         AND (s.${c} IS NULL OR EXISTS (SELECT 1 FROM ${q(table)} p WHERE p.${r} = s.${c}))`,
      json,
    );
    progress.rowsDone += n;
    if (n === 0) break;
  }
  const [{ n }] = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${q(table)}`);
  if (Number(n) !== rows.length) throw new AppError('VALIDATION_ERROR', `${table}: ${rows.length - Number(n)} row(s) point to a missing parent`);
}
