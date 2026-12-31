import { beforeEach, describe, expect, it, vi } from 'vitest';

// pg_dump is not needed to test the reset itself: pretend the safety backup worked.
vi.mock('../src/modules/backup/service', async (orig) => ({
  ...(await orig<typeof import('../src/modules/backup/service')>()),
  runBackup: vi.fn(async () => ({ fileName: 'grocerease_test_backup.dump' })),
}));

import { prisma } from '../src/db/prisma';
import { runBackup } from '../src/modules/backup/service';
import { expandScopes } from '../src/modules/reset/service';
import { api, auth, createProduct, login, openSession, quickCredit, receive, resetDb, sell, stockOf, supplier } from './helpers';

const PIN = '9999';

describe('Setup → Reset data', () => {
  let admin: string;
  let cashier: string;
  let productId: string;
  let customerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.mocked(runBackup).mockClear();
    admin = await login('admin');
    cashier = await login('cashier');
    const session = await openSession(cashier);
    const p = await createProduct(admin, { sellingPrice: 10000 });
    productId = p.id;
    const s = await supplier(admin);
    await receive(admin, s.id, [{ productId, qty: 10, unitCost: 6000 }]);
    const c = await quickCredit(cashier, 'Nimal', '0770000021');
    customerId = c.id;
    const cash = await sell(cashier, session, { lines: [{ productId, qty: 1 }], payments: [{ method: 'cash', amount: 10000 }], total: 10000 });
    expect(cash.status).toBe(201);
    const credit = await sell(cashier, session, { customerId, lines: [{ productId, qty: 2 }], payments: [{ method: 'credit', amount: 20000 }], total: 20000 });
    expect(credit.status).toBe(201);
    const cat = await prisma.expenseCategory.findFirst() ?? (await prisma.expenseCategory.create({ data: { name: 'Electricity' } }));
    await prisma.expense.create({ data: { categoryId: cat.id, amount: 5000n, method: 'cash', businessDate: new Date('2026-12-30T00:00:00Z'), userId: (await prisma.user.findFirstOrThrow({ where: { username: 'admin' } })).id } });
    await prisma.registerSession.updateMany({ data: { status: 'closed', closedAt: new Date() } });
  });

  const reset = (token: string, scopes: string[], pin = PIN, confirm = 'RESET') =>
    api().post('/api/v1/reset').set(auth(token)).send({ scopes, confirm, pin });

  it('expands required scopes', () => {
    expect(expandScopes(['sales'])).toEqual(['sales']);
    expect(expandScopes(['products'])).toEqual(['products']);
    expect(expandScopes(['stock'])).toEqual(['stock']);
    expect(expandScopes(['purchases'])).toEqual(['purchases']);
    expect(expandScopes(['expenses'])).toEqual(['expenses']);
  });

  it('preview counts what each option would delete', async () => {
    const r = await api().get('/api/v1/reset/preview').set(auth(admin));
    expect(r.status).toBe(200);
    expect(r.body.data.counts.sales.sales).toBe(2);
    expect(r.body.data.counts.products.products).toBe(1);
    expect(r.body.data.counts.customers.customers).toBe(1);
    expect(r.body.data.counts.expenses.expenses).toBe(1);
    expect(r.body.data.openSessions).toBe(0);
  });

  it('expenses only: nothing else is touched', async () => {
    const r = await reset(admin, ['expenses']);
    expect(r.status).toBe(200);
    expect(await prisma.expense.count()).toBe(0);
    expect(await prisma.sale.count()).toBe(2);
    expect(await prisma.product.count()).toBe(1);
    expect(runBackup).toHaveBeenCalledOnce();
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'data.reset' } });
    expect((log.after as any).backup).toBe('grocerease_test_backup.dump');
  });

  it('sales history + credit book together; customers and products stay; protection is back on', async () => {
    const r = await reset(admin, ['sales', 'credit']);
    expect(r.status).toBe(200);
    expect(r.body.data.scopes).toEqual(['sales', 'credit']);
    expect(await prisma.sale.count()).toBe(0);
    expect(await prisma.registerSession.count()).toBe(0);
    expect(await prisma.creditBill.count()).toBe(0);
    expect(await prisma.creditLedger.count()).toBe(0);
    expect((await prisma.creditAccount.findUniqueOrThrow({ where: { customerId } })).balance).toBe(0n);
    expect(await prisma.customer.count({ where: { id: customerId } })).toBe(1);
    expect(await prisma.product.count()).toBe(1);
    // the database guards work again after the reset
    const p = await createProduct(admin, { sellingPrice: 1000, trackStock: false });
    const session = await openSession(cashier);
    expect((await sell(cashier, session, { lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 1000 }], total: 1000 })).status).toBe(201);
    await expect(prisma.$executeRaw`DELETE FROM sales`).rejects.toThrow(/never be deleted/);
    await expect(prisma.$executeRaw`DELETE FROM stock_movements`).rejects.toThrow(/append-only/);
  });

  it('sales history only: what customers owe stays, and the statement still works', async () => {
    const bill = await prisma.creditBill.findFirstOrThrow({ where: { customerId }, include: { sale: true } });
    expect(bill.receiptNo).toBe(bill.sale!.receiptNo);
    const r = await reset(admin, ['sales']);
    expect(r.status).toBe(200);
    expect(r.body.data.scopes).toEqual(['sales']);
    expect(await prisma.sale.count()).toBe(0);
    expect((await prisma.creditAccount.findUniqueOrThrow({ where: { customerId } })).balance).toBe(20000n);
    const kept = await prisma.creditBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(kept.saleId).toBeNull();
    expect(kept.receiptNo).toBe(bill.sale!.receiptNo);
    const open = await api().get(`/api/v1/credit/accounts/${customerId}/open-bills`).set(auth(admin));
    expect(open.body.data[0].receiptNo).toBe(bill.sale!.receiptNo);
    expect((await api().get('/api/v1/credit/verify').set(auth(admin))).body.data.ok).toBe(true);

    // payment, edit and delete of the old sale row still work (row now points at the bill)
    const pay = await api().post(`/api/v1/credit/accounts/${customerId}/payments`).set(auth(admin)).send({ tenders: [{ method: 'card', amount: 5000, card: { cardType: 'visa', last4: '4242', holderName: 'Nimal' } }] });
    expect(pay.status).toBe(201);
    const saleRow = await prisma.creditLedger.findFirstOrThrow({ where: { customerId, type: 'sale' } });
    expect(saleRow.refType).toBe('credit_bill');
    const edit = await api().patch(`/api/v1/credit/accounts/${customerId}/ledger/${saleRow.id}`).set(auth(admin)).send({ amount: 18000, note: 'Corrected old bill' });
    expect(edit.status).toBe(200);
    expect(Number((await prisma.creditBill.findUniqueOrThrow({ where: { id: bill.id } })).amount)).toBe(18000);
    expect((await prisma.creditAccount.findUniqueOrThrow({ where: { customerId } })).balance).toBe(13000n);
    expect((await api().get('/api/v1/credit/verify').set(auth(admin))).body.data.ok).toBe(true);
    const gone = await api().delete(`/api/v1/credit/accounts/${customerId}/ledger/${saleRow.id}`).set(auth(admin)).send({ reason: 'Remove old bill' });
    expect(gone.status).toBe(200);
    expect(await prisma.creditBill.count({ where: { id: bill.id } })).toBe(0);
  });

  it('customers: all but walk-in go, kept sales move to walk-in', async () => {
    const r = await reset(admin, ['customers']);
    expect(r.status).toBe(200);
    expect(await prisma.customer.count()).toBe(1);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkInDefault: true } });
    expect(await prisma.sale.count({ where: { customerId: walkIn.id } })).toBe(2);
    expect(await prisma.sale.count()).toBe(2);
  });

  it('stock only: quantities go to 0, products stay', async () => {
    expect(await stockOf(productId)).not.toBe(0);
    const r = await reset(admin, ['stock']);
    expect(r.status).toBe(200);
    expect(await stockOf(productId)).toBe(0);
    expect(await prisma.stockMovement.count()).toBe(0);
    expect(await prisma.product.count()).toBe(1);
    expect(await prisma.grn.count()).toBe(1);
  });

  it('products only: stock on hand goes; stock history, sales and purchases stay and still open', async () => {
    const grn = await prisma.grn.findFirstOrThrow();
    const r = await reset(admin, ['products']);
    expect(r.status).toBe(200);
    expect(r.body.data.scopes).toEqual(['products']);
    expect(await prisma.product.count()).toBe(0);
    expect(await prisma.stockLevel.count()).toBe(0);
    expect(await prisma.stockBatch.count()).toBe(0);
    // Stock history stays and still opens.
    const movements = await prisma.stockMovement.count();
    expect(movements).toBeGreaterThan(0);
    const m = await api().get('/api/v1/inventory/movements').set(auth(admin));
    expect(m.status).toBe(200);
    expect(m.body.data[0].product).toBeNull();
    // Sales history stays, item names included.
    expect(await prisma.sale.count()).toBe(2);
    const line = await prisma.saleLine.findFirstOrThrow();
    expect(line.nameSnapshot).toBeTruthy();
    const sale = await api().get(`/api/v1/sales/${line.saleId}`).set(auth(admin));
    expect(sale.status).toBe(200);
    // Suppliers and GRNs stay; the GRN shows the product as missing.
    expect(await prisma.supplier.count()).toBe(1);
    const g = await api().get(`/api/v1/grns/${grn.id}`).set(auth(admin));
    expect(g.status).toBe(200);
    expect(g.body.data.lines[0].product).toBeNull();
    // What customers owe stays.
    expect((await prisma.creditAccount.findUniqueOrThrow({ where: { customerId } })).balance).toBe(20000n);
    expect(await prisma.user.count()).toBeGreaterThanOrEqual(3);
    expect(await prisma.setting.count()).toBeGreaterThan(0);
    expect(await prisma.customer.count({ where: { id: customerId } })).toBe(1);
  });

  it('products + stock together: stock history goes too', async () => {
    const r = await reset(admin, ['products', 'stock']);
    expect(r.status).toBe(200);
    expect(await prisma.product.count()).toBe(0);
    expect(await prisma.stockMovement.count()).toBe(0);
    expect(await prisma.sale.count()).toBe(2);
  });

  it('suppliers & purchases only: products, stock and sales stay', async () => {
    const before = await stockOf(productId);
    const r = await reset(admin, ['purchases']);
    expect(r.status).toBe(200);
    expect(r.body.data.scopes).toEqual(['purchases']);
    expect(await prisma.supplier.count()).toBe(0);
    expect(await prisma.grn.count()).toBe(0);
    expect(await prisma.product.count()).toBe(1);
    expect(await stockOf(productId)).toBe(before);
    expect(await prisma.sale.count()).toBe(2);
  });

  it('refuses: wrong PIN, no RESET, not admin, open register', async () => {
    expect((await reset(admin, ['expenses'], '1234')).status).toBe(403);
    expect((await reset(admin, ['expenses'], PIN, 'reset')).status).toBe(422);
    const manager = await login('manager');
    expect((await reset(manager, ['expenses'])).status).toBe(403);
    expect((await api().get('/api/v1/reset/preview').set(auth(cashier))).status).toBe(403);
    await openSession(cashier);
    const open = await reset(admin, ['sales']);
    expect(open.status).toBe(409);
    expect(await prisma.sale.count()).toBe(2);
    expect(await prisma.expense.count()).toBe(1);
    expect(runBackup).not.toHaveBeenCalled();
  });
});
