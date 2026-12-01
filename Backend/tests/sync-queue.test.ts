import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { ackBatch, queueFullSnapshot, queueStatus, readBatch, syncedTables, type SyncOp } from '../src/modules/sync/queue';
import { api, auth, createProduct, login, openSession, quickCredit, resetDb, sell } from './helpers';

const clearQueue = () => prisma.$executeRaw`DELETE FROM sync_changes`;
const queued = () => prisma.$queryRaw<{ table_name: string; row_key: Record<string, unknown>; op: string }[]>`SELECT table_name, row_key, op FROM sync_changes ORDER BY seq`;
const tablesIn = (ops: SyncOp[]) => [...new Set(ops.map((o) => o.table))];

describe('cloud sync — change queue (phase 1)', () => {
  let admin: string;
  let cashier: string;
  let session: string;

  beforeEach(async () => {
    await resetDb();
    admin = await login('admin');
    cashier = await login('cashier');
    session = await openSession(cashier);
  });

  it('every table is either tracked by the sync triggers or explicitly excluded', async () => {
    const all = await prisma.$queryRaw<{ t: string }[]>`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`;
    const [{ excluded }] = await prisma.$queryRaw<{ excluded: string[] }[]>`SELECT grocerease_sync_excluded() AS excluded`;
    const triggers = await prisma.$queryRaw<{ name: string }[]>`SELECT tgname AS name FROM pg_trigger WHERE NOT tgisinternal`;
    const names = new Set(triggers.map((t) => t.name));
    const synced = await syncedTables();
    for (const { t } of all) {
      if (excluded.includes(t)) {
        expect(synced, `${t} is excluded`).not.toContain(t);
        continue;
      }
      // A failure here means a migration added a table without ending in: SELECT grocerease_sync_install();
      expect(names.has(`${t}_sync_ins_del`) && names.has(`${t}_sync_upd`), `table "${t}" has no sync triggers`).toBe(true);
    }
    expect(synced).toContain('sales');
    expect(synced).not.toContain('held_bills');
  });

  it('a sale, a credit payment, a price edit and a delete all reach the queue with the current row', async () => {
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const c = await quickCredit(cashier, 'Sync Test', '0770000030');
    await clearQueue();

    // Credit sale.
    const sale = await sell(cashier, session, { customerId: c.id, lines: [{ productId: p.id, qty: 2 }], payments: [{ method: 'credit', amount: 20000 }], total: 20000 });
    expect(sale.status).toBe(201);
    // Credit payment (cash + cheque).
    const pay = await api()
      .post(`/api/v1/credit/accounts/${c.id}/payments`)
      .set(auth(cashier))
      .send({ tenders: [{ method: 'cash', amount: 5000 }, { method: 'cheque', amount: 5000, cheque: { number: '555001', bank: 'BOC', chequeDate: '2026-12-01' } }], sessionId: session });
    expect(pay.status).toBe(201);
    // Price edit.
    expect((await api().patch(`/api/v1/products/${p.id}`).set(auth(admin)).send({ sellingPrice: 12500 })).status).toBe(200);
    // A delete.
    const role = await prisma.role.create({ data: { name: 'Temp role', permissions: [] } });
    await prisma.role.delete({ where: { id: role.id } });

    const batch = await readBatch(prisma, 10_000);
    const tables = tablesIn(batch.ops);
    for (const t of ['sales', 'sale_lines', 'sale_payments', 'credit_bills', 'credit_ledger', 'credit_accounts', 'credit_payments', 'credit_payment_tenders', 'credit_payment_allocations', 'cash_movements', 'products', 'audit_logs']) {
      expect(tables, `expected ${t} in the batch`).toContain(t);
    }
    // Parents before children.
    const first = (t: string) => batch.ops.findIndex((o) => o.table === t);
    expect(first('sales')).toBeLessThan(first('sale_lines'));
    expect(first('credit_payments')).toBeLessThan(first('credit_payment_tenders'));

    // Upserts carry the current row as exact JSON text.
    const prod = batch.ops.find((o) => o.op === 'upsert' && o.table === 'products' && o.key.id === p.id);
    expect(prod?.op).toBe('upsert');
    expect(JSON.parse((prod as { row: string }).row).selling_price).toBe(12500);
    // The product was changed in several statements but is sent once.
    expect(batch.ops.filter((o) => o.table === 'products' && o.key.id === p.id)).toHaveLength(1);

    // The role was created and deleted inside the batch: no upsert, one delete.
    const roleOps = batch.ops.filter((o) => o.table === 'roles' && o.key.id === role.id);
    expect(roleOps.map((o) => o.op)).toEqual(['delete']);

    // The cheque tender keeps its details.
    const tender = batch.ops.find((o) => o.op === 'upsert' && o.table === 'credit_payment_tenders' && JSON.parse(o.row).method === 'cheque') as { row: string } | undefined;
    expect(JSON.parse(tender!.row).details).toMatchObject({ number: '555001', bank: 'BOC' });
  });

  it('composite keys, no-op updates, excluded tables and capture-off writes', async () => {
    const p = await createProduct(admin, { sellingPrice: 1000, trackStock: true });
    const supplier = await prisma.supplier.create({ data: { name: 'Key Supplier' } });
    await clearQueue();

    // product_suppliers has a two-column key.
    await prisma.productSupplier.create({ data: { productId: p.id, supplierId: supplier.id, lastCost: 500n } });
    const q1 = await queued();
    expect(q1).toHaveLength(1);
    expect(Object.keys(q1[0].row_key).sort()).toEqual(['product_id', 'supplier_id']);
    const b1 = await readBatch();
    expect(b1.ops[0]).toMatchObject({ op: 'upsert', table: 'product_suppliers' });
    expect(JSON.parse((b1.ops[0] as { row: string }).row).last_cost).toBe(500);
    await clearQueue();

    // An update that changes nothing is not queued.
    await prisma.$executeRaw`UPDATE products SET name = name WHERE id = ${p.id}::uuid`;
    expect(await queued()).toHaveLength(0);

    // Excluded tables are never queued.
    await prisma.idempotencyKey.create({ data: { key: 'k1', scope: 'test', statusCode: 0, response: {} } });
    expect(await queued()).toHaveLength(0);

    // Writes made with capture switched off (e.g. a restore from the cloud) are not queued.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('grocerease.sync_capture', 'off', true)`;
      await tx.$executeRaw`UPDATE products SET name = 'Restored name' WHERE id = ${p.id}::uuid`;
    });
    expect(await queued()).toHaveLength(0);
  });

  it('delete then re-create with the same key ends with the row; ack removes only the sent entries', async () => {
    const p = await createProduct(admin, { sellingPrice: 1000, trackStock: false });
    const s = await prisma.supplier.findFirst();
    const supplier = s ?? (await prisma.supplier.create({ data: { name: 'Sync Supplier' } }));
    await prisma.productSupplier.create({ data: { productId: p.id, supplierId: supplier.id } });
    await clearQueue();

    await prisma.productSupplier.delete({ where: { productId_supplierId: { productId: p.id, supplierId: supplier.id } } });
    await prisma.productSupplier.create({ data: { productId: p.id, supplierId: supplier.id } });
    const batch = await readBatch();
    expect(batch.ops.filter((o) => o.table === 'product_suppliers').map((o) => o.op)).toEqual(['delete', 'upsert']);

    // A change made after the batch was read stays queued after the ack.
    await prisma.$executeRaw`UPDATE products SET name = 'Changed later' WHERE id = ${p.id}::uuid`;
    expect(await ackBatch(prisma, batch.seqs)).toBe(batch.seqs.length);
    const left = await queued();
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ table_name: 'products', op: 'U' });
  });

  it('full snapshot queues every row, parents before children', async () => {
    const p = await createProduct(admin, { sellingPrice: 1000, trackStock: false });
    const c = await quickCredit(cashier, 'Snapshot', '0770000031');
    await sell(cashier, session, { customerId: c.id, lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'credit', amount: 1000 }], total: 1000 });
    await clearQueue();

    const n = await queueFullSnapshot();
    const tables = await syncedTables();
    let expected = 0;
    for (const t of tables) {
      const [{ count }] = await prisma.$queryRawUnsafe<{ count: bigint }[]>(`SELECT count(*) AS count FROM "${t}"`);
      expected += Number(count);
    }
    expect(n).toBe(expected);

    const order = (await queued()).map((r) => r.table_name);
    const firstAt = (t: string) => order.indexOf(t);
    const lastAt = (t: string) => order.lastIndexOf(t);
    expect(lastAt('customers')).toBeLessThan(firstAt('credit_accounts'));
    expect(lastAt('sales')).toBeLessThan(firstAt('sale_lines'));
    expect(lastAt('sales')).toBeLessThan(firstAt('credit_bills'));
    expect(lastAt('outlets')).toBeLessThan(firstAt('registers'));

    const status = await queueStatus();
    expect(status.pending).toBe(n);
    expect(status.paired).toBe(false);
    expect(status.snapshotQueuedAt).not.toBeNull();
  });
});
