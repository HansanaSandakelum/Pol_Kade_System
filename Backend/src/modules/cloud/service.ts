/**
 * Cloud side of the sync: pairing codes, device keys and receiving pushes. See docs/SYNC.md.
 */
import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { AppError } from '../../lib/errors';
import type { SyncOp } from '../sync/queue';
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
export async function pairDevice(db: PrismaClient, body: { code: string; name: string }) {
  const codeHash = sha256(normalizeCode(body.code));
  return db.$transaction(async (tx) => {
    const now = new Date();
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
