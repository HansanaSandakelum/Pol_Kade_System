/**
 * Cloud server routes (APP_MODE=cloud). These are the only routes a cloud server has.
 *
 *   POST /api/v1/cloud/pairing-codes   admin token  → one-time code to pair the shop PC
 *   POST /api/v1/sync/pair             code         → device id + device key (shown once)
 *   GET  /api/v1/sync/ping             device key   → connection / key check
 *   POST /api/v1/sync/push             device key   → apply one batch of shop changes
 *   GET  /api/v1/sync/manifest         device key   → restore: tables (insert order) + row counts
 *   GET  /api/v1/sync/export           device key   → restore: one page of a table
 */
import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { env } from '../../config/env';
import { AppError } from '../../lib/errors';
import { route } from '../../lib/http';
import { z } from '../../lib/zod';
import { schemaVersion } from '../sync/schema';
import { cloudDb } from './db';
import { authenticateDevice, createPairingCode, exportPage, pairDevice, pushBatch, restoreManifest } from './service';

export const cloudSyncRouter = Router();
export const cloudAdminRouter = Router();
const tags = ['Cloud sync'];

const bearer = (req: Request) => {
  const h = req.header('authorization') ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
};
const device = (req: Request) => authenticateDevice(cloudDb(), req.header('x-device-id'), bearer(req));

/** After 10 wrong pairing codes from one address, that address waits 15 minutes (stops code guessing). */
const failures = new Map<string, { n: number; until: number }>();
function assertNotLocked(ip: string) {
  const f = failures.get(ip);
  if (f && f.until > Date.now() && f.n >= 10) throw new AppError('ACCOUNT_LOCKED', 'Too many wrong pairing codes — wait 15 minutes');
}
function recordFailure(ip: string) {
  const now = Date.now();
  const f = failures.get(ip);
  if (!f || f.until < now) failures.set(ip, { n: 1, until: now + 15 * 60_000 });
  else f.n++;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const Key = z.record(z.string().regex(IDENT), z.union([z.string(), z.number(), z.boolean(), z.null()]));
const Op = z.discriminatedUnion('op', [
  z.object({ op: z.literal('upsert'), table: z.string().regex(IDENT), key: Key, row: z.string().min(2).max(2_000_000) }),
  z.object({ op: z.literal('delete'), table: z.string().regex(IDENT), key: Key }),
]);

route(cloudAdminRouter, '/cloud', {
  method: 'post',
  path: '/pairing-codes',
  summary: 'Create a one-time pairing code (header: Authorization: Bearer <CLOUD_ADMIN_TOKEN>)',
  tags,
  auth: false,
  status: 201,
  body: z.object({ ttlMinutes: z.number().int().min(1).max(1440).default(30) }).default({ ttlMinutes: 30 }),
  handler: async ({ body, req }) => {
    const given = bearer(req) ?? '';
    const want = env.CLOUD_ADMIN_TOKEN ?? '';
    const ok = !!want && given.length === want.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want));
    if (!ok) throw new AppError('UNAUTHORIZED', 'Wrong admin token');
    return createPairingCode(cloudDb(), body.ttlMinutes);
  },
});

route(cloudSyncRouter, '/sync', {
  method: 'post',
  path: '/pair',
  summary: 'Pair a shop PC with a one-time code',
  tags,
  auth: false,
  status: 201,
  body: z.object({
    code: z.string().min(4).max(20),
    name: z.string().min(1).max(150),
    /** the shop's outlets: a cloud holding another shop's data refuses to pair */
    outletIds: z.array(z.string().uuid()).max(100).optional(),
    /** pairing to restore this PC from the cloud (its own data will be replaced) */
    restore: z.boolean().optional(),
  }),
  handler: async ({ body, req }) => {
    const ip = req.ip ?? 'unknown';
    assertNotLocked(ip);
    try {
      return await pairDevice(cloudDb(), body);
    } catch (err) {
      if (err instanceof AppError && err.code === 'UNAUTHORIZED') recordFailure(ip);
      throw err;
    }
  },
});

route(cloudSyncRouter, '/sync', {
  method: 'get',
  path: '/ping',
  summary: 'Check the connection and the device key',
  tags,
  auth: false,
  handler: async ({ req }) => {
    const d = await device(req);
    return { ok: true, deviceId: d.id, lastPushAt: d.lastPushAt, schemaVersion: await schemaVersion(cloudDb()), serverTime: new Date().toISOString() };
  },
});

route(cloudSyncRouter, '/sync', {
  method: 'post',
  path: '/push',
  summary: 'Apply one batch of shop changes (all or nothing)',
  tags,
  auth: false,
  body: z.object({ schemaVersion: z.string().min(1).max(200), ops: z.array(Op).max(5000) }),
  handler: async ({ body, req }) => pushBatch(cloudDb(), await device(req), body),
});

route(cloudSyncRouter, '/sync', {
  method: 'get',
  path: '/manifest',
  summary: 'Restore: synced tables in insert order with row counts',
  tags,
  auth: false,
  handler: async ({ req }) => {
    await device(req);
    return restoreManifest(cloudDb());
  },
});

route(cloudSyncRouter, '/sync', {
  method: 'get',
  path: '/export',
  summary: 'Restore: one page of a table in key order (after = JSON key of the last row of the previous page)',
  tags,
  auth: false,
  query: z.object({ table: z.string().regex(IDENT), after: z.string().max(2000).optional(), limit: z.coerce.number().int().min(1).max(5000).default(1000) }),
  handler: async ({ req, query }) => {
    await device(req);
    let after: Record<string, string | number | boolean | null> | null = null;
    if (query.after) {
      try {
        after = Key.parse(JSON.parse(query.after));
      } catch {
        throw new AppError('VALIDATION_ERROR', '"after" must be a JSON key object');
      }
    }
    return exportPage(cloudDb(), query.table, after, query.limit);
  },
});
