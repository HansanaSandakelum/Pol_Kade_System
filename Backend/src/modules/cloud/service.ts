/**
 * Cloud side of the sync: pairing codes, device keys and receiving pushes. See docs/SYNC.md.
 */
import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { AppError } from '../../lib/errors';
import type { RowKey, SyncOp } from '../sync/queue';
import { tablesInInsertOrder } from '../sync/order';
import { hasMigration, schemaVersion } from '../sync/schema';
import { applyOps, loadTableMeta } from './apply';

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sameHash = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** No 0/O or 1/I — easy to read out over the phone. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function createPairingCode(db: PrismaClient, ttlMinutes = 30) {
  const bytes = crypto.randomBytes(8);
  const raw = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
  await db.cloudPairingCode.create({ data: { codeHash: sha256(raw), expiresAt } });
  return { code, expiresAt };
}

/**
 * Turns a one-time code into a device key. One shop = one active PC: pairing revokes any earlier device,
 * so a replaced or stolen PC can no longer push.
 */
export async function pairDevice(db: PrismaClient, body: { code: string; name: string; outletIds?: string[]; restore?: boolean }) {
  const codeHash = sha256(normalizeCode(body.code));
  return db.$transaction(async (tx) => {
    const now = new Date();
    // Never mix two shops: a cloud that already holds a shop's data only accepts that same shop
    // (same outlets) — or a PC that is about to be restored from it (which replaces its own data).
    if (!body.restore && body.outletIds) {
      const outlets = await tx.outlet.findMany({ select: { id: true } });
      if (outlets.length > 0 && !outlets.some((o) => body.outletIds!.includes(o.id))) {
        throw new AppError(
          'CONFLICT',
          'This cloud already holds the data of another shop (or of this shop before it was reinstalled). ' +
            'To continue that shop on this PC, use "Restore this PC from the cloud". For a new shop, use an empty cloud database.',
        );
      }
    }
    const claimed = await tx.cloudPairingCode.updateMany({ where: { codeHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    if (claimed.count !== 1) throw new AppError('UNAUTHORIZED', 'The pairing code is wrong, already used or expired — create a new one');
    const deviceKey = crypto.randomBytes(32).toString('base64url');
    await tx.cloudDevice.updateMany({ where: { revokedAt: null }, data: { revokedAt: now } });
    const device = await tx.cloudDevice.create({ data: { name: body.name, keyHash: sha256(deviceKey) } });
    await tx.cloudPairingCode.update({ where: { codeHash }, data: { deviceId: device.id } });
    return { deviceId: device.id, deviceKey, schemaVersion: await schemaVersion(tx) };
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function authenticateDevice(db: PrismaClient, deviceId: string | undefined, deviceKey: string | undefined) {
  const fail = () => new AppError('UNAUTHORIZED', 'This shop PC is not paired with the cloud, or another PC was paired since. Pair again.');
  if (!deviceId || !deviceKey || !UUID.test(deviceId)) throw fail();
  const d = await db.cloudDevice.findUnique({ where: { id: deviceId } });
  if (!d || d.revokedAt || !sameHash(sha256(deviceKey), d.keyHash)) throw fail();
  return d;
}

/** The cloud must already have every migration the shop has (update the cloud first, then the shop). */
async function assertSchema(db: PrismaClient, shopVersion: string) {
  if (await hasMigration(db, shopVersion)) return;
  throw new AppError('SCHEMA_MISMATCH', 'The cloud server is older than this shop PC — update the cloud server first', {
    shop: shopVersion,
    cloud: await schemaVersion(db),
  });
}

// ── Restore: the shop downloads the cloud copy ──

/** Tables in insert order (parents first) with row counts, and the cloud's database version. */
export async function restoreManifest(db: PrismaClient) {
  const order = await tablesInInsertOrder(db);
  const tables: { table: string; rows: number }[] = [];
  for (const t of order) {
    const [r] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${t}"`);
    tables.push({ table: t, rows: Number(r.n) });
  }
  return { schemaVersion: await schemaVersion(db), tables, rowsTotal: tables.reduce((a, t) => a + t.rows, 0) };
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * One page of a table in primary-key order (keyset paging: `after` = the last key of the previous page).
 * Rows are exact JSON text. A page stops at `limit` rows or ~3 MB, so it fits serverless response limits.
 */
export async function exportPage(db: PrismaClient, table: string, after: RowKey | null, limit = 1000, maxBytes = 3_000_000) {
  const synced = new Set((await db.$queryRaw<{ t: string }[]>`SELECT grocerease_sync_tables() AS t`).map((r) => r.t));
  if (!IDENT.test(table) || !synced.has(table)) throw new AppError('VALIDATION_ERROR', `Table "${table}" is not synced`);
  const [{ pk }] = await db.$queryRawUnsafe<{ pk: string[] }[]>(`SELECT grocerease_sync_pk_columns('public."${table}"'::regclass) AS pk`);
  const q = (c: string) => `"${c}"`;
  const order = pk.map((c) => `t.${q(c)}`).join(', ');
  if (after && (Object.keys(after).length !== pk.length || !pk.every((c) => c in after))) {
    throw new AppError('VALIDATION_ERROR', `"after" must hold the key of ${table}: ${pk.join(', ')}`);
  }
  const rows = after
    ? await db.$queryRawUnsafe<{ row: string }[]>(
        `SELECT to_jsonb(t)::text AS row FROM "${table}" t, jsonb_populate_record(NULL::"${table}", $1::jsonb) k
         WHERE (${order}) > (${pk.map((c) => `k.${q(c)}`).join(', ')}) ORDER BY ${order} LIMIT ${limit + 0}`,
        JSON.stringify(after),
      )
    : await db.$queryRawUnsafe<{ row: string }[]>(`SELECT to_jsonb(t)::text AS row FROM "${table}" t ORDER BY ${order} LIMIT ${limit + 0}`);

  const out: string[] = [];
  let bytes = 0;
  for (const r of rows) {
    if (out.length > 0 && bytes + r.row.length > maxBytes) break;
    out.push(r.row);
    bytes += r.row.length;
  }
  const more = out.length < rows.length || rows.length === limit;
  const last = out.length ? (JSON.parse(out[out.length - 1]) as Record<string, unknown>) : null;
  const next = more && last ? Object.fromEntries(pk.map((c) => [c, last[c]])) : null;
  return { table, rows: out, next };
}

export async function pushBatch(db: PrismaClient, device: { id: string }, body: { schemaVersion: string; ops: SyncOp[] }) {
  await assertSchema(db, body.schemaVersion);
  try {
    await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${device.id}))`; // one push per device at a time
        await tx.$executeRawUnsafe('SET CONSTRAINTS ALL DEFERRED');
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '25s'`);
        await tx.$queryRaw`SELECT set_config('grocerease.sync_capture', 'off', true)`;
        await applyOps(tx, body.ops, await loadTableMeta(tx));
        await tx.cloudDevice.update({ where: { id: device.id }, data: { lastPushAt: new Date(), pushedOps: { increment: body.ops.length } } });
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
  } catch (err) {
    if (err instanceof AppError) throw err;
    // A database error (e.g. a foreign key the batch broke) — nothing was saved; the shop keeps the batch queued.
    const msg = err instanceof Prisma.PrismaClientKnownRequestError || err instanceof Prisma.PrismaClientUnknownRequestError ? err.message : String(err);
    throw new AppError('VALIDATION_ERROR', `The cloud could not save this batch: ${msg.split('\n').filter(Boolean).pop()}`);
  }
  return { applied: body.ops.length, schemaVersion: await schemaVersion(db) };
}
