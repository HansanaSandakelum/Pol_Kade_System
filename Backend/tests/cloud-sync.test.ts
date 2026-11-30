import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { prisma } from '../src/db/prisma';
import { databaseRole, prepareCloudDatabase } from '../src/modules/cloud/database';
import { useCloudDb } from '../src/modules/cloud/db';
import { createPairingCode } from '../src/modules/cloud/service';
import { callCloud } from '../src/modules/sync/client';
import { SyncAgent } from '../src/jobs/sync.job';
import { queueFullSnapshot, queueStatus, readBatch, syncedTables } from '../src/modules/sync/queue';
import { schemaVersion } from '../src/modules/sync/schema';
import { pushPending } from '../src/modules/sync/service';
import { restoreJob } from '../src/modules/sync/restore';
import { api, auth, createProduct, login, openSession, quickCredit, resetDb, sell } from './helpers';

/**
 * Cloud sync end to end (phase 2): a real cloud server (APP_MODE=cloud) runs in this process on a
 * random port, backed by the second test database; the shop pairs and pushes to it over HTTP.
 */
const CLOUD_DB_URL = process.env.CLOUD_TEST_DATABASE_URL;

describe.skipIf(!CLOUD_DB_URL)('cloud sync — shop → cloud (phase 2)', () => {
  let cloud: PrismaClient;
  let server: http.Server;
  let base: string;
  let admin: string;
  let cashier: string;
  let session: string;

  async function startCloud() {
    server = http.createServer(buildApp({ mode: 'cloud' }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  async function stopCloud() {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  async function resetCloud() {
    const [{ db }] = await cloud.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    if (!db.endsWith('_cloud_test')) throw new Error(`Refusing to truncate "${db}"`);
    const tables = await cloud.$queryRaw<{ t: string }[]>`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await cloud.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((x) => `"${x.t}"`).join(', ')} CASCADE`);
  }
  /** Row count + hash of every synced table. */
  async function fingerprint(db: PrismaClient) {
    const out: Record<string, string> = {};
    for (const t of await syncedTables(prisma)) {
      const [r] = await db.$queryRawUnsafe<{ h: string | null; n: bigint }[]>(
        `SELECT md5(string_agg(to_jsonb(t)::text, '|' ORDER BY to_jsonb(t)::text)) AS h, count(*) AS n FROM "${t}" t`,
      );
      out[t] = `${r.n}:${r.h ?? ''}`;
    }
    return out;
  }
  async function expectCloudEqualsShop() {
    expect(await fingerprint(cloud)).toEqual(await fingerprint(prisma));
  }
  async function pair() {
    const { code } = await createPairingCode(cloud);
    const r = await api().post('/api/v1/sync/pair').set(auth(admin)).send({ cloudUrl: base, code });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return { ...r.body.data, code } as { deviceId: string; queued: number; code: string };
  }
  const syncNow = () => api().post('/api/v1/sync/now').set(auth(cashier));
  const conn = async () => {
    const s = await prisma.syncState.findUniqueOrThrow({ where: { id: 1 } });
    return { deviceId: s.deviceId!, deviceKey: s.deviceKey! };
  };
  let chequeNo = 700000;
  async function someBusiness() {
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const c = await quickCredit(cashier, 'Cloud Customer', `07700001${String(Math.floor(Math.random() * 90) + 10)}`);
    const s = await sell(cashier, session, { customerId: c.id, lines: [{ productId: p.id, qty: 3 }], payments: [{ method: 'credit', amount: 30000 }], total: 30000 });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    const pay = await api()
      .post(`/api/v1/credit/accounts/${c.id}/payments`)
      .set(auth(cashier))
      .send({ tenders: [{ method: 'cash', amount: 10000 }, { method: 'cheque', amount: 5000, cheque: { number: String(++chequeNo), bank: 'BOC', chequeDate: '2026-12-05' } }], sessionId: session });
    expect(pay.status, JSON.stringify(pay.body)).toBe(201);
    return { product: p, customer: c, sale: s.body.data };
  }

  beforeAll(async () => {
    cloud = new PrismaClient({ datasourceUrl: CLOUD_DB_URL });
    useCloudDb(cloud);
    await prepareCloudDatabase(cloud);
    await startCloud();
  });
  afterAll(async () => {
    await stopCloud();
    useCloudDb(null);
    await cloud.$disconnect();
  });
  beforeEach(async () => {
    if (!server.listening) await startCloud(); // a failed test may have left it stopped
    await resetDb();
    await resetCloud();
    admin = await login('admin');
    cashier = await login('cashier');
    session = await openSession(cashier);
  });

  it('keeps the shop and cloud databases apart', async () => {
    expect(await databaseRole(prisma)).toBe('shop');
    await expect(prepareCloudDatabase(prisma)).rejects.toThrow(/shop data/);
    expect(await databaseRole(cloud)).toBe('cloud');

    const guards = `SELECT
        (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND c.relnamespace = 'public'::regnamespace) AS triggers,
        (SELECT count(*)::int FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND NOT condeferrable) AS fks`;
    const [c] = await cloud.$queryRawUnsafe<{ triggers: number; fks: number }[]>(guards);
    expect(c).toEqual({ triggers: 0, fks: 0 }); // the cloud is a plain mirror
    const [s] = await prisma.$queryRawUnsafe<{ triggers: number; fks: number }[]>(guards);
    expect(s.triggers).toBeGreaterThan(100); // the shop keeps its safety and sync triggers
  });

  it('pairs with a one-time code and the cloud becomes an exact copy', async () => {
    await someBusiness();
    const before = await api().get('/api/v1/sync/status').set(auth(cashier));
    expect(before.body.data.paired).toBe(false);
    expect((await syncNow()).status).toBe(422); // not paired yet

    // Only someone with settings.manage can pair.
    const { code } = await createPairingCode(cloud);
    expect((await api().post('/api/v1/sync/pair').set(auth(cashier)).send({ cloudUrl: base, code })).status).toBe(403);
    // A wrong code is refused.
    const wrong = await api().post('/api/v1/sync/pair').set(auth(admin)).send({ cloudUrl: base, code: 'AAAA-BBBB' });
    expect(wrong.status).toBe(502);
    expect(wrong.body.error.code).toBe('CLOUD_ERROR');

    const paired = await pair();
    expect(paired.queued).toBeGreaterThan(20);
    // The code works once only.
    await expect(callCloud(base, '/sync/pair', { method: 'POST', body: { code: paired.code, name: 'Again' } })).rejects.toMatchObject({ code: 'CLOUD_ERROR' });

    const r = await syncNow();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ done: true, remaining: 0 });
    await expectCloudEqualsShop();

    const status = await api().get('/api/v1/sync/status').set(auth(cashier));
    expect(status.body.data).toMatchObject({ paired: true, pending: 0, lastError: null });
    expect(status.body.data.lastSuccessAt).not.toBeNull();
    expect(status.body.data).not.toHaveProperty('deviceKey');
  });

  it('later edits, deletes and delete-then-recreate reach the cloud', async () => {
    const { product, customer, sale } = await someBusiness();
    await pair();
    expect((await syncNow()).body.data.done).toBe(true);

    // Edits.
    expect((await api().patch(`/api/v1/products/${product.id}`).set(auth(admin)).send({ sellingPrice: 12500 })).status).toBe(200);
    // A return on the credit sale (updates the bill, the ledger and stock).
    const line = sale.lines[0];
    const ret = await api().post(`/api/v1/sales/${sale.id}/returns`).set(auth(admin)).send({ lines: [{ saleLineId: line.id, qty: 1 }], refundMethod: 'credit_account', reason: 'damaged' });
    expect([200, 201]).toContain(ret.status);
    // Hard deletes and a delete-then-recreate with the same key.
    const role = await prisma.role.create({ data: { name: 'Synced role', permissions: ['sale.create'] } });
    const supplier = await prisma.supplier.create({ data: { name: 'Cloud Supplier' } });
    await prisma.productSupplier.create({ data: { productId: product.id, supplierId: supplier.id } });
    expect((await syncNow()).body.data.done).toBe(true);
    expect(await cloud.role.count({ where: { id: role.id } })).toBe(1);

    await prisma.role.delete({ where: { id: role.id } });
    await prisma.productSupplier.delete({ where: { productId_supplierId: { productId: product.id, supplierId: supplier.id } } });
    await prisma.productSupplier.create({ data: { productId: product.id, supplierId: supplier.id, lastCost: 777n } });
    // Another credit payment.
    expect((await api().post(`/api/v1/credit/accounts/${customer.id}/payments`).set(auth(cashier)).send({ tenders: [{ method: 'cash', amount: 1000 }] })).status).toBe(201);

    expect((await syncNow()).body.data.done).toBe(true);
    expect(await cloud.role.count({ where: { id: role.id } })).toBe(0);
    expect((await cloud.productSupplier.findFirstOrThrow({ where: { productId: product.id } })).lastCost).toBe(777n);
    expect((await cloud.product.findUniqueOrThrow({ where: { id: product.id } })).sellingPrice).toBe(12500n);
    await expectCloudEqualsShop();
  });

  it('sending the same data again changes nothing (append-only rows too)', async () => {
    await someBusiness();
    await pair();
    expect((await syncNow()).body.data.done).toBe(true);

    // Full re-send of everything.
    const n = await queueFullSnapshot();
    expect(n).toBeGreaterThan(20);
    const again = await syncNow();
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.data.done).toBe(true);

    // The very same batch twice (as when the confirmation is lost on the way back).
    await prisma.$executeRaw`UPDATE products SET name = name || ' (new)'`;
    const batch = await readBatch();
    const c = await conn();
    const body = { schemaVersion: await schemaVersion(prisma), ops: batch.ops };
    await callCloud(base, '/sync/push', { method: 'POST', body, ...c });
    await callCloud(base, '/sync/push', { method: 'POST', body, ...c });
    await syncNow();
    await expectCloudEqualsShop();
  });

  it('refuses wrong keys, replaced PCs, private tables, newer shops — and a failed batch saves nothing', async () => {
    const { sale } = await someBusiness();
    await pair();
    expect((await syncNow()).body.data.done).toBe(true);
    const c = await conn();
    const version = await schemaVersion(prisma);
    const push = (ops: unknown[], over: Partial<{ schemaVersion: string; deviceKey: string }> = {}) =>
      callCloud(base, '/sync/push', { method: 'POST', body: { schemaVersion: over.schemaVersion ?? version, ops }, deviceId: c.deviceId, deviceKey: over.deviceKey ?? c.deviceKey });

    // Wrong key.
    await expect(callCloud(base, '/sync/ping', { deviceId: c.deviceId, deviceKey: 'wrong-key' })).rejects.toMatchObject({ code: 'CLOUD_ERROR' });
    // The cloud's own tables can't be written.
    await expect(push([{ op: 'upsert', table: 'cloud_devices', key: { id: c.deviceId }, row: JSON.stringify({ id: c.deviceId, name: 'x', key_hash: 'x' }) }])).rejects.toMatchObject({ code: 'CLOUD_ERROR' });
    // A shop newer than the cloud.
    await expect(push([], { schemaVersion: '29991231000000_from_the_future' })).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });

    // All or nothing: a valid row + a row that breaks a foreign key → neither is saved.
    const newRole = { id: '0193a000-0000-7000-8000-000000000001', name: 'Half batch', is_system: false, permissions: [], created_at: new Date().toISOString() };
    const lineRow = JSON.parse((await prisma.$queryRawUnsafe<{ r: string }[]>(`SELECT to_jsonb(l)::text AS r FROM sale_lines l WHERE sale_id = $1::uuid LIMIT 1`, sale.id))[0].r);
    const orphan = { ...lineRow, id: '0193a000-0000-7000-8000-000000000002', sale_id: '0193a000-0000-7000-8000-0000000000ff' };
    await expect(
      push([
        { op: 'upsert', table: 'roles', key: { id: newRole.id }, row: JSON.stringify(newRole) },
        { op: 'upsert', table: 'sale_lines', key: { id: orphan.id }, row: JSON.stringify(orphan) },
      ]),
    ).rejects.toMatchObject({ code: 'CLOUD_ERROR' });
    expect(await cloud.role.count({ where: { id: newRole.id } })).toBe(0);

    // Pairing another PC revokes this one's key.
    const { code } = await createPairingCode(cloud);
    await callCloud(base, '/sync/pair', { method: 'POST', body: { code, name: 'New PC' } });
    await expect(callCloud(base, '/sync/ping', c)).rejects.toMatchObject({ code: 'CLOUD_ERROR' });
    const r = await syncNow();
    expect(r.status).toBe(502);
    expect(r.body.error.code).toBe('CLOUD_ERROR'); // never UNAUTHORIZED: the cashier must not be logged out
  });

  it('no internet: the queue waits, then catches up', async () => {
    await pair();
    expect((await syncNow()).body.data.done).toBe(true);

    await stopCloud();
    await someBusiness(); // selling goes on while the cloud is unreachable
    const offline = await syncNow();
    expect(offline.status).toBe(502);
    expect(offline.body.error.code).toBe('CLOUD_UNREACHABLE');
    const s1 = (await api().get('/api/v1/sync/status').set(auth(cashier))).body.data;
    expect(s1.pending).toBeGreaterThan(0);
    expect(s1.lastError).toMatch(/Cannot reach the cloud/);

    await startCloud(); // back online (new port in this test)
    await prisma.syncState.update({ where: { id: 1 }, data: { cloudUrl: base } });
    const back = await syncNow();
    expect(back.body.data).toMatchObject({ done: true, remaining: 0 });
    expect((await api().get('/api/v1/sync/status').set(auth(cashier))).body.data.lastError).toBeNull();
    await expectCloudEqualsShop();
  });

  it('splits batches to stay under the size limit, and unpairing stops the sync', async () => {
    await someBusiness();
    await pair();
    const r = await pushPending({ maxBytes: 5_000 });
    expect(r.done).toBe(true);
    expect(r.batches).toBeGreaterThan(3);
    await expectCloudEqualsShop();

    expect((await api().post('/api/v1/sync/unpair').set(auth(admin))).status).toBe(200);
    expect((await api().get('/api/v1/sync/status').set(auth(cashier))).body.data.paired).toBe(false);
    expect((await syncNow()).status).toBe(422);
  });

  // ── Phase 3: the automatic agent ──

  async function waitFor(cond: () => boolean | Promise<boolean>, what: string, timeoutMs = 10_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await cond()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for: ${what}`);
  }
  const pending = async () => (await queueStatus()).pending;

  it('the agent syncs on its own, waits longer while offline and catches up', async () => {
    await pair();
    const agent = new SyncAgent();
    agent.start({ firstDelayMs: 0, intervalMs: 300 });
    try {
      await waitFor(async () => (await pending()) === 0, 'first upload');
      await someBusiness();
      await waitFor(async () => (await pending()) === 0, 'new sale sent automatically');
      await expectCloudEqualsShop();

      // Cloud unreachable: selling goes on, the agent keeps trying with longer pauses.
      await stopCloud();
      await someBusiness();
      await waitFor(() => agent.failures >= 2, 'two failed tries');
      expect(agent.lastErrorCode).toBe('CLOUD_UNREACHABLE');
      expect(agent.status()).toMatchObject({ running: true, consecutiveFailures: agent.failures });
      expect(agent.status().nextRunAt).not.toBeNull();
      expect(await pending()).toBeGreaterThan(0);

      // Back online: the queue drains by itself.
      await startCloud();
      await prisma.syncState.update({ where: { id: 1 }, data: { cloudUrl: base } });
      await waitFor(async () => agent.failures === 0 && (await pending()) === 0, 'catch-up after the cloud is back');
      await expectCloudEqualsShop();
      expect((await prisma.syncState.findUniqueOrThrow({ where: { id: 1 } })).lastError).toBeNull();
    } finally {
      agent.stop();
    }
  });

  it('closing the register sends the day straight away', async () => {
    const agent = new SyncAgent();
    agent.start({ firstDelayMs: 3_600_000, intervalMs: 3_600_000 }); // nothing automatic for an hour…
    try {
      await pair();
      await waitFor(async () => (await pending()) === 0, 'first upload after pairing'); // …pairing itself starts one
      await someBusiness();
      const x = await api().get(`/api/v1/register-sessions/${session}/x-report`).set(auth(cashier));
      const close = await api().post(`/api/v1/register-sessions/${session}/close`).set(auth(cashier)).send({ countedCash: x.body.data.cash.expected });
      expect(close.status, JSON.stringify(close.body)).toBe(200);

      await waitFor(async () => (await cloud.registerSession.findUnique({ where: { id: session } }))?.status === 'closed', 'closed register in the cloud');
      await waitFor(async () => (await pending()) === 0, 'day-end sync complete');
      await expectCloudEqualsShop();
      expect(agent.status().nextRunAt!.getTime()).toBeGreaterThan(Date.now() + 30 * 60_000); // back to the normal interval
    } finally {
      agent.stop();
    }
  });

  it('not connected: the queue is cleared; connected but 24 h without a sync: SYNC_STALE', async () => {
    await someBusiness();
    expect(await pending()).toBeGreaterThan(0);
    const agent = new SyncAgent(); // not started: one manual run
    await agent.tick();
    expect(await pending()).toBe(0);
    expect((await api().get('/api/v1/health')).body.data.warnings).not.toContain('SYNC_STALE'); // the cloud is optional

    await pair();
    expect((await syncNow()).body.data.done).toBe(true);
    const ok = (await api().get('/api/v1/health')).body.data;
    expect(ok.sync).toMatchObject({ paired: true, stale: false });
    expect(ok.warnings).not.toContain('SYNC_STALE');

    await prisma.syncState.update({ where: { id: 1 }, data: { lastSuccessAt: new Date(Date.now() - 25 * 3600_000) } });
    const stale = (await api().get('/api/v1/health')).body.data;
    expect(stale.warnings).toContain('SYNC_STALE');
    expect((await api().get('/api/v1/sync/status').set(auth(cashier))).body.data.stale).toBe(true);

    // A sale during a sync does not keep "last success" from moving: it means "everything up to when the sync began".
    await someBusiness();
    expect((await syncNow()).body.data.done).toBe(true);
    expect((await api().get('/api/v1/health')).body.data.warnings).not.toContain('SYNC_STALE');
  });

  // ── Phase 5: restore a new PC from the cloud ──

  async function restore(token: string, code: string, replaceExisting?: boolean) {
    const r = await api().post('/api/v1/sync/restore').set(auth(token)).send({ cloudUrl: base, code, replaceExisting });
    if (r.status === 202) await restoreJob();
    return r;
  }

  it('a new PC is restored from the cloud: same data, same logins, sync carries on', async () => {
    await someBusiness();
    // A parent category created AFTER its child (parent has the bigger id) — inserted in rounds.
    const child = await prisma.category.create({ data: { name: 'Child first' } });
    const parent = await prisma.category.create({ data: { name: 'Parent later' } });
    await prisma.category.update({ where: { id: child.id }, data: { parentId: parent.id } });
    await pair();
    expect((await syncNow()).body.data.done).toBe(true);
    const oldPc = await conn();
    const cloudCopy = await fingerprint(cloud);

    // The shop PC breaks: a new PC with a fresh install (its own starter data, no sales).
    await resetDb();
    const newAdmin = await login('admin');
    expect(await prisma.sale.count()).toBe(0);

    const { code } = await createPairingCode(cloud);
    const r = await restore(newAdmin, code);
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body.data.rowsTotal).toBeGreaterThan(20);

    const health = (await api().get('/api/v1/health')).body.data;
    expect(health.restore, health.restore.error).toMatchObject({ state: 'done', error: null, rowsDone: r.body.data.rowsTotal });
    expect(health.restore.safetyBackup).toMatch(/.dump$/);
    expect(health.maintenance).toBe(false);

    // Every synced table equals the cloud copy; nothing was queued to send back except the restore's own log entry.
    expect(await fingerprint(prisma)).toEqual({ ...cloudCopy, audit_logs: (await fingerprint(prisma)).audit_logs });
    expect(await pending()).toBeLessThanOrEqual(1);
    expect((await prisma.category.findUniqueOrThrow({ where: { id: child.id } })).parentId).toBe(parent.id);

    // The usual users log in again (they came back from the cloud); the new PC is now the connected one.
    const cashierAgain = await login('cashier');
    expect((await api().get('/api/v1/sync/status').set(auth(cashierAgain))).body.data).toMatchObject({ paired: true });
    await expect(callCloud(base, '/sync/ping', oldPc)).rejects.toMatchObject({ code: 'CLOUD_ERROR' }); // old PC's key revoked

    // Sync carries on from the restored PC.
    expect((await api().post('/api/v1/sync/now').set(auth(cashierAgain))).body.data.done).toBe(true);
    await expectCloudEqualsShop();
  });

  it('a different shop cannot pair into a cloud that holds data — it must restore instead', async () => {
    await someBusiness();
    await pair();
    expect((await syncNow()).body.data.done).toBe(true);

    await resetDb(); // fresh install = new outlet ids
    const newAdmin = await login('admin');
    const { code } = await createPairingCode(cloud);
    const mix = await api().post('/api/v1/sync/pair').set(auth(newAdmin)).send({ cloudUrl: base, code });
    expect(mix.status).toBe(502);
    expect(mix.body.error.message).toMatch(/Restore this PC from the cloud/);
    // The refused attempt did not use up the code: it still works for the restore.
    expect((await restore(newAdmin, code)).status).toBe(202);
    expect((await api().get('/api/v1/health')).body.data.restore.state).toBe('done');
  });

  it('restore refuses or rolls back safely: existing sales, wrong code, cloud lost mid-way', async () => {
    await someBusiness();
    await pair();
    expect((await syncNow()).body.data.done).toBe(true);
    const before = { sales: await prisma.sale.count(), deviceId: (await conn()).deviceId };

    // This PC has sales → must be confirmed (and the code is not used up).
    const { code } = await createPairingCode(cloud);
    const ask = await restore(admin, code);
    expect(ask.status).toBe(409);
    expect(ask.body.error.details).toMatchObject({ needsConfirm: true, sales: before.sales });
    // Wrong code.
    const wrong = await restore(admin, 'ZZZZ-9999', true);
    expect(wrong.status).toBe(502);

    // Confirmed, but the cloud disappears while downloading → everything rolls back.
    const started = await api().post('/api/v1/sync/restore').set(auth(admin)).send({ cloudUrl: base, code, replaceExisting: true });
    expect(started.status).toBe(202);
    await stopCloud();
    await restoreJob();
    const h = (await api().get('/api/v1/health')).body.data;
    expect(h.restore.state).toBe('failed');
    expect(h.restore.error).toMatch(/nothing on this PC was changed/);
    expect(h.maintenance).toBe(false);
    expect(await prisma.sale.count()).toBe(before.sales);
    expect((await conn()).deviceId).toBe(before.deviceId); // the new key was not kept
  });
});
