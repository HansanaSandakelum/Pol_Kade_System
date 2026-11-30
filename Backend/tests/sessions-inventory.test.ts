import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { prisma } from '../src/db/prisma';
import { api, auth, createProduct, login, openSession, overrideToken, quickCredit, receive, resetDb, sell, stockOf, supplier } from './helpers';

describe('register sessions, inventory, reports, backup', () => {
  let admin: string;
  let cashier: string;
  let session: string;

  beforeEach(async () => {
    await resetDb();
    admin = await login('admin');
    cashier = await login('cashier');
    session = await openSession(cashier, 500000);
  });

  it('Z-report numbers and expected cash; variance above alert needs a manager', async () => {
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const expCat = (await prisma.expenseCategory.findFirstOrThrow({ where: { name: 'Transport' } })).id;
    await sell(cashier, session, { lines: [{ productId: p.id, qty: 3 }], payments: [{ method: 'cash', amount: 30000, tendered: 50000 }], total: 30000 });
    await sell(cashier, session, { lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'card', amount: 10000, reference: 'VISA 1234' }], total: 10000 });
    const c = await quickCredit(cashier, 'Lal', '0779999999');
    await sell(cashier, session, { customerId: c.id, lines: [{ productId: p.id, qty: 2 }], payments: [{ method: 'credit', amount: 20000 }], total: 20000 });
    await api().post(`/api/v1/credit/accounts/${c.id}/payments`).set(auth(cashier)).send({ tenders: [{ method: 'cash', amount: 5000 }], sessionId: session });
    await api().post(`/api/v1/register-sessions/${session}/cash-movement`).set(auth(cashier)).send({ type: 'in', amount: 20000, reason: 'Change from bank' });
    const outDenied = await api().post(`/api/v1/register-sessions/${session}/cash-movement`).set(auth(cashier)).send({ type: 'out', amount: 1000, reason: 'Petty' });
    expect(outDenied.body.error.code).toBe('OVERRIDE_REQUIRED');
    await api().post(`/api/v1/register-sessions/${session}/cash-movement`).set(auth(admin)).send({ type: 'out', amount: 1000, reason: 'Petty' });
    const ex = await api().post('/api/v1/expenses').set(auth(admin)).send({ categoryId: expCat, amount: 2000, method: 'cash', paidFromSessionId: session, note: 'Three-wheeler' });
    expect(ex.status).toBe(201);

    const expected = 500000 + 50000 - 20000 + 5000 + 20000 - 1000 - 2000; // 552000
    const x = await api().get(`/api/v1/register-sessions/${session}/x-report`).set(auth(cashier));
    expect(x.body.data.cash.expected).toBe(expected);
    expect(x.body.data.sales).toMatchObject({ count: 3, total: 60000, itemsSold: 6 });
    expect(x.body.data.payments.find((p: any) => p.method === 'cash').amount).toBe(30000);

    const short = await api().post(`/api/v1/register-sessions/${session}/close`).set(auth(cashier)).send({ countedCash: expected - 60000 });
    expect(short.body.error.code).toBe('OVERRIDE_REQUIRED');
    expect(short.body.error.details.permission).toBe('session.close_with_variance');
    const tok = await overrideToken(cashier, '2222', 'session.close_with_variance');
    const closed = await api().post(`/api/v1/register-sessions/${session}/close`).set(auth(cashier)).send({ countedCash: expected - 60000, overrideToken: tok, note: 'Short' });
    expect(closed.status).toBe(200);
    const z = closed.body.data.zReport;
    expect(z.cash.variance).toBe(-60000);
    expect(z.creditSales).toBe(20000);
    expect(z.perCashier[0]).toMatchObject({ name: 'Kasun Cashier', count: 3 });
    expect(z.sales.firstReceiptNo).toMatch(/-0001$/);
    expect(z.sales.lastReceiptNo).toMatch(/-0003$/);
    const detail = await api().get(`/api/v1/register-sessions/${session}`).set(auth(admin));
    expect(detail.body.data.report.cash.expected).toBe(expected);
  });

  it('GRN: batches, weighted average cost, free qty, selling price update, supplier ledger + payment', async () => {
    const sup = await supplier(admin, 'Lanka Distributors');
    const p = await createProduct(admin, { sellingPrice: 30000, costPrice: 0, trackBatches: true });
    await receive(admin, sup.id, [{ productId: p.id, qty: 10, unitCost: 20000, batchNo: 'A', expiryDate: '2027-03-01' }]);
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).costPrice)).toBe(20000);
    const grn = await receive(admin, sup.id, [{ productId: p.id, qty: 10, freeQty: 2, unitCost: 26400, batchNo: 'B', expiryDate: '2027-06-01', newSellingPrice: 32000 }]);
    // (10 × 20000 + 10 × 26400) / 22 = 21091
    const prod = await prisma.product.findUniqueOrThrow({ where: { id: p.id } });
    expect(Number(prod.costPrice)).toBe(21091);
    expect(Number(prod.sellingPrice)).toBe(32000);
    expect(await stockOf(p.id)).toBe(22);
    const batchB = await prisma.stockBatch.findFirstOrThrow({ where: { productId: p.id, batchNo: 'B' } });
    expect(Number(batchB.unitCost)).toBe(22000); // 264000 / 12
    const s = await prisma.supplier.findUniqueOrThrow({ where: { id: sup.id } });
    expect(Number(s.balance)).toBe(200000 + 264000);
    const pay = await api().post(`/api/v1/suppliers/${sup.id}/payments`).set(auth(admin)).send({ amount: 250000, method: 'bank' });
    expect(pay.body.data.balance).toBe(214000);
    expect((await prisma.grn.findFirstOrThrow({ where: { grnNo: { not: grn.grnNo } } })).status).toBe('paid');
    expect((await prisma.grn.findUniqueOrThrow({ where: { id: grn.id } })).status).toBe('partial');
    const ret = await api().post('/api/v1/supplier-returns').set(auth(admin)).send({ supplierId: sup.id, grnId: grn.id, reason: 'Damaged', lines: [{ productId: p.id, qty: 1, unitCost: 22000 }] });
    expect(ret.status).toBe(201);
    expect(await stockOf(p.id)).toBe(21);
  });

  it('stock take approval keeps sales made during counting', async () => {
    const sup = await supplier(admin);
    const p = await createProduct(admin, { sellingPrice: 1000 });
    await receive(admin, sup.id, [{ productId: p.id, qty: 50, unitCost: 600 }]);
    const st = (await api().post('/api/v1/inventory/stock-takes').set(auth(admin)).send({ productIds: [p.id] })).body.data;
    expect(st.lines[0].systemQty).toBe(50);
    await sell(cashier, session, { lines: [{ productId: p.id, qty: 5 }], payments: [{ method: 'cash', amount: 5000 }], total: 5000 });
    // counted 48 at the time of the snapshot → 2 missing; current 45 → 43
    await api().patch(`/api/v1/inventory/stock-takes/${st.id}`).set(auth(admin)).send({ counts: [{ productId: p.id, countedQty: 48 }], submit: true });
    const approved = await api().post(`/api/v1/inventory/stock-takes/${st.id}/approve`).set(auth(admin));
    expect(approved.status).toBe(200);
    expect(await stockOf(p.id)).toBe(43);
    expect(approved.body.data.varianceValue).toBe(-1200);
    expect(await prisma.auditLog.count({ where: { action: 'inventory.stocktake_approve' } })).toBe(1);
  });

  it('adjustments consume FEFO and are audited; low stock and expiring lists', async () => {
    const sup = await supplier(admin);
    const p = await createProduct(admin, { sellingPrice: 1000, trackBatches: true, reorderLevel: 5 });
    await receive(admin, sup.id, [
      { productId: p.id, qty: 4, unitCost: 500, batchNo: 'OLD', expiryDate: '2026-12-01' },
      { productId: p.id, qty: 4, unitCost: 600, batchNo: 'NEW', expiryDate: '2027-12-01' },
    ]);
    const adj = await api().post('/api/v1/inventory/adjustments').set(auth(admin)).send({ reason: 'expired', lines: [{ productId: p.id, qty: -3 }] });
    expect(adj.status).toBe(201);
    expect(adj.body.data.valueTotal).toBe(-1500);
    const old = await prisma.stockBatch.findFirstOrThrow({ where: { batchNo: 'OLD' } });
    expect(old.qtyRemaining.toNumber()).toBe(1);
    const low = await api().get('/api/v1/inventory/stock?lowStock=true').set(auth(admin));
    expect(low.body.data.map((r: any) => r.productId)).toContain(p.id);
    const exp = await api().get('/api/v1/inventory/batches?expiringWithinDays=60').set(auth(admin));
    expect(exp.body.data.map((b: any) => b.batchNo)).toContain('OLD');
  });

  it('sales report equals sales minus returns; P&L and dashboard run', async () => {
    const p = await createProduct(admin, { sellingPrice: 10000, costPrice: 6000, trackStock: false });
    const s = (await sell(cashier, session, { lines: [{ productId: p.id, qty: 3 }], payments: [{ method: 'cash', amount: 30000 }], total: 30000 })).body.data;
    await sell(cashier, session, { lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'card', amount: 10000 }], total: 10000 });
    await api().post(`/api/v1/sales/${s.id}/returns`).set(auth(admin)).send({ lines: [{ saleLineId: s.lines[0].id, qty: 1 }], reason: 'Return test' });
    const rep = await api().get('/api/v1/reports/sales?type=product&measure=revenue').set(auth(admin));
    expect(rep.status).toBe(200);
    expect(rep.body.data.totals.revenue).toBe(30000);
    expect(rep.body.data.totals.cogs).toBe(18000);
    expect(rep.body.data.rows[0].qty).toBe(3);
    const pl = await api().get('/api/v1/reports/profit-loss').set(auth(admin));
    expect(pl.body.data).toMatchObject({ netSales: 30000, cogs: 18000, grossProfit: 12000 });
    const dash = await api().get('/api/v1/reports/dashboard?period=today').set(auth(admin));
    expect(dash.body.data.totalSales).toBe(30000);
    expect(dash.body.data.transactions).toBe(2);
    const xlsx = await api().get('/api/v1/reports/sales?type=category&export=xlsx').set(auth(admin));
    expect(xlsx.headers['content-type']).toContain('spreadsheetml');
    const csv = await api().get('/api/v1/reports/payments?export=csv').set(auth(admin));
    expect(csv.text).toContain('method');
    for (const r of ['inventory', 'payments', 'credit', 'register-closures', 'gift-cards', 'tax', 'audit-log']) {
      expect((await api().get(`/api/v1/reports/${r}`).set(auth(admin))).status).toBe(200);
    }
    expect((await api().get('/api/v1/reports/profit-loss').set(auth(cashier))).status).toBe(403);
  });

  it('backup creates a dump file and logs it', async () => {
    const res = await api().post('/api/v1/backup').set(auth(admin));
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('success');
    const file = path.join(env.BACKUP_DIR, res.body.data.fileName);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file).subarray(0, 5).toString()).toBe('PGDMP');
    const list = await api().get('/api/v1/backup/list').set(auth(admin));
    expect(list.body.data.files.map((f: any) => f.fileName)).toContain(res.body.data.fileName);
    expect((await api().get('/api/v1/backup/..%2F..%2F.env').set(auth(admin))).status).toBe(422);
    expect((await api().post('/api/v1/backup').set(auth(cashier))).status).toBe(403);
  });

  it('restore: pre-restore backup, maintenance mode, data rolled back, migrations applied', async () => {
    const backup = (await api().post('/api/v1/backup').set(auth(admin))).body.data;
    await createProduct(admin, { name: 'Created after backup', sellingPrice: 100 });
    expect(await prisma.product.count({ where: { name: 'Created after backup' } })).toBe(1);

    const restoring = api().post('/api/v1/backup/restore').set(auth(admin)).send({ fileName: backup.fileName });
    const res = await restoring;
    expect(res.status).toBe(200);
    expect(res.body.data.preRestoreBackup).toMatch(/_pre_restore\.dump$/);
    expect(await prisma.product.count({ where: { name: 'Created after backup' } })).toBe(0);
    const health = await api().get('/api/v1/health');
    expect(health.body.data.maintenance).toBe(false);
    expect((await api().post('/api/v1/backup/restore').set(auth(admin)).send({ fileName: '../x.dump' })).status).toBe(422);
  }, 120_000);

  it('maintenance mode returns 503 MAINTENANCE except /health', async () => {
    const { setMaintenance } = await import('../src/middleware/maintenance');
    setMaintenance(true, 'Restoring');
    try {
      const r = await api().get('/api/v1/products').set(auth(admin));
      expect(r.status).toBe(503);
      expect(r.body.error.code).toBe('MAINTENANCE');
      expect((await api().get('/api/v1/health')).body.data.maintenance).toBe(true);
    } finally {
      setMaintenance(false);
    }
  });
});
