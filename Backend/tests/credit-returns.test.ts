import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { api, auth, createProduct, login, openSession, quickCredit, receive, resetDb, sell, stockOf, supplier } from './helpers';

describe('credit payments, returns, voids', () => {
  let admin: string;
  let cashier: string;
  let session: string;

  beforeEach(async () => {
    await resetDb();
    admin = await login('admin');
    cashier = await login('cashier');
    session = await openSession(cashier);
  });

  async function creditSale(customerId: string, productId: string, qty: number, price: number) {
    const total = qty * price;
    const r = await sell(cashier, session, { customerId, lines: [{ productId, qty }], payments: [{ method: 'credit', amount: total }], total });
    expect(r.status).toBe(201);
    return r.body.data;
  }

  it('FIFO payment allocation, ledger running balance, idempotency key, verify', async () => {
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const c = await quickCredit(cashier, 'Chaminda', '0770000001');
    const s1 = await creditSale(c.id, p.id, 3, 10000); // 30000
    const s2 = await creditSale(c.id, p.id, 2, 10000); // 20000
    await prisma.creditBill.update({ where: { saleId: s1.id }, data: { dueDate: new Date('2026-01-01T00:00:00Z') } });

    const key = 'pay-abc-1';
    const pay = () => api().post(`/api/v1/credit/accounts/${c.id}/payments`).set(auth(cashier)).set('Idempotency-Key', key).send({ amount: 35000, method: 'cash', sessionId: session });
    const res = await pay();
    expect(res.status).toBe(201);
    const replay = await pay();
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(await prisma.creditPayment.count()).toBe(1);

    const b1 = await prisma.creditBill.findUniqueOrThrow({ where: { saleId: s1.id } });
    const b2 = await prisma.creditBill.findUniqueOrThrow({ where: { saleId: s2.id } });
    expect([b1.status, Number(b1.paidAmount)]).toEqual(['paid', 30000]);
    expect([b2.status, Number(b2.paidAmount)]).toEqual(['partial', 5000]);
    expect(res.body.data.balance).toBe(15000);

    const ledger = await api().get(`/api/v1/credit/accounts/${c.id}/ledger`).set(auth(admin));
    expect(ledger.body.data.entries.map((e: any) => e.balanceAfter)).toEqual([30000, 50000, 15000]);

    const over = await api().post(`/api/v1/credit/accounts/${c.id}/payments`).set(auth(cashier)).send({ amount: 999999, method: 'cash' });
    expect(over.status).toBe(422);

    const x = await api().get(`/api/v1/register-sessions/${session}/x-report`).set(auth(cashier));
    expect(x.body.data.creditCollections[0]).toMatchObject({ method: 'cash', amount: 35000 });
    expect(x.body.data.cash.expected).toBe(500000 + 35000);

    const aging = await api().get('/api/v1/credit/aging').set(auth(admin));
    expect(aging.body.data.totals.total).toBe(15000);
    const verify = await api().get('/api/v1/credit/verify').set(auth(admin));
    expect(verify.body.data.ok).toBe(true);
  });

  it('manual allocation, adjustment and write-off (audited, permission checked)', async () => {
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const c = await quickCredit(cashier, 'Dilani', '0770000002');
    const s1 = await creditSale(c.id, p.id, 1, 10000);
    const s2 = await creditSale(c.id, p.id, 1, 10000);
    const b2 = await prisma.creditBill.findUniqueOrThrow({ where: { saleId: s2.id } });
    await api().post(`/api/v1/credit/accounts/${c.id}/payments`).set(auth(cashier)).send({ amount: 4000, method: 'card', allocations: [{ billId: b2.id, amount: 4000 }] });
    expect(Number((await prisma.creditBill.findUniqueOrThrow({ where: { id: b2.id } })).paidAmount)).toBe(4000);

    const denied = await api().post(`/api/v1/credit/accounts/${c.id}/adjustments`).set(auth(cashier)).send({ type: 'write_off', amount: 10000, reason: 'Bad debt' });
    expect(denied.body.error.code).toBe('OVERRIDE_REQUIRED');
    const wo = await api().post(`/api/v1/credit/accounts/${c.id}/adjustments`).set(auth(admin)).send({ type: 'write_off', amount: 10000, reason: 'Bad debt', billId: (await prisma.creditBill.findUniqueOrThrow({ where: { saleId: s1.id } })).id });
    expect(wo.status).toBe(201);
    expect((await prisma.creditBill.findUniqueOrThrow({ where: { saleId: s1.id } })).status).toBe('written_off');
    const debit = await api().post(`/api/v1/credit/accounts/${c.id}/adjustments`).set(auth(admin)).send({ type: 'debit', amount: 2500, reason: 'Old notebook balance' });
    expect(debit.body.data.credit.balance).toBe(6000 + 2500);
    expect(await prisma.auditLog.count({ where: { action: { in: ['credit.write_off', 'credit.adjustment'] } } })).toBe(2);
    expect((await api().get('/api/v1/credit/verify').set(auth(admin))).body.data.ok).toBe(true);

    const reminder = await api().get(`/api/v1/credit/accounts/${c.id}/reminder-text`).set(auth(admin));
    expect(reminder.body.data.text).toContain('Dilani');
    expect(reminder.body.data.text).toContain('85.00');
  });

  it('return to credit account reduces the bill; partial returns refund exactly; loyalty/stock restored', async () => {
    const sup = await supplier(admin);
    const p = await createProduct(admin, { sellingPrice: 3333 });
    await receive(admin, sup.id, [{ productId: p.id, qty: 10, unitCost: 2000 }]);
    const c = await quickCredit(cashier, 'Pradeep', '0770000003');
    const sale = await creditSale(c.id, p.id, 3, 3333); // 9999
    const line = sale.lines[0];

    const denied = await api().post(`/api/v1/sales/${sale.id}/returns`).set(auth(cashier)).send({ lines: [{ saleLineId: line.id, qty: 1 }], reason: 'Damaged pack' });
    expect(denied.body.error.code).toBe('OVERRIDE_REQUIRED');

    const r1 = await api().post(`/api/v1/sales/${sale.id}/returns`).set(auth(admin)).send({ lines: [{ saleLineId: line.id, qty: 1 }], reason: 'Wrong item', refundMethod: 'credit_account' });
    expect(r1.status).toBe(201);
    expect(r1.body.data.return.refundTotal).toBe(3333);
    expect(r1.body.data.sale.status).toBe('partially_returned');
    expect(await stockOf(p.id)).toBe(8);

    const tooMany = await api().post(`/api/v1/sales/${sale.id}/returns`).set(auth(admin)).send({ lines: [{ saleLineId: line.id, qty: 3 }], reason: 'Again' });
    expect(tooMany.body.error.code).toBe('RETURN_QTY_EXCEEDED');

    const r2 = await api().post(`/api/v1/sales/${sale.id}/returns`).set(auth(admin)).send({ lines: [{ saleLineId: line.id, qty: 2 }], reason: 'Expired', restock: false, refundMethod: 'credit_account' });
    expect(r2.body.data.return.refundTotal).toBe(6666); // exact remainder
    expect(r2.body.data.sale.status).toBe('returned');
    expect(await stockOf(p.id)).toBe(8); // damaged/expired: not restocked
    const bill = await prisma.creditBill.findUniqueOrThrow({ where: { saleId: sale.id } });
    expect([bill.status, Number(bill.returnedAmount)]).toEqual(['paid', 9999]);
    const acc = await prisma.creditAccount.findUniqueOrThrow({ where: { customerId: c.id } });
    expect(Number(acc.balance)).toBe(0);
    expect((await api().get('/api/v1/credit/verify').set(auth(admin))).body.data.ok).toBe(true);
  });

  it('cash return → refund cash movement in the current session', async () => {
    const p = await createProduct(admin, { sellingPrice: 5000, trackStock: false });
    const sale = (await sell(cashier, session, { lines: [{ productId: p.id, qty: 2 }], payments: [{ method: 'cash', amount: 10000 }], total: 10000 })).body.data;
    const r = await api().post(`/api/v1/sales/${sale.id}/returns`).set(auth(admin)).send({ lines: [{ saleLineId: sale.lines[0].id, qty: 1 }], reason: 'Customer changed mind' });
    expect(r.status).toBe(201);
    const x = await api().get(`/api/v1/register-sessions/${session}/x-report`).set(auth(cashier));
    expect(x.body.data.cash.cashRefunds).toBe(5000);
    expect(x.body.data.cash.expected).toBe(500000 + 10000 - 5000);
    const store = await api().post(`/api/v1/sales/${sale.id}/returns`).set(auth(admin)).send({ lines: [{ saleLineId: sale.lines[0].id, qty: 1 }], reason: 'Gift', refundMethod: 'store_credit' });
    const code = store.body.data.return.refundBreakdown[0].giftCardCode;
    const gc = await api().get(`/api/v1/gift-cards/${code}`).set(auth(cashier));
    expect(gc.body.data.balance).toBe(5000);
  });

  it('void reverses stock, batches, credit bill and ledger', async () => {
    const sup = await supplier(admin);
    const p = await createProduct(admin, { sellingPrice: 10000, trackBatches: true });
    await receive(admin, sup.id, [{ productId: p.id, qty: 5, unitCost: 6000, batchNo: 'B1', expiryDate: '2027-01-01' }]);
    const c = await quickCredit(cashier, 'Ishara', '0770000004');
    const sale = (await sell(cashier, session, { customerId: c.id, lines: [{ productId: p.id, qty: 2 }], payments: [{ method: 'cash', amount: 5000 }, { method: 'credit', amount: 15000 }], total: 20000 })).body.data;
    expect(await stockOf(p.id)).toBe(3);

    const denied = await api().post(`/api/v1/sales/${sale.id}/void`).set(auth(cashier)).send({ reason: 'Wrong customer' });
    expect(denied.body.error.code).toBe('OVERRIDE_REQUIRED');
    const v = await api().post(`/api/v1/sales/${sale.id}/void`).set(auth(admin)).send({ reason: 'Wrong customer' });
    expect(v.status).toBe(200);
    expect(v.body.data.status).toBe('voided');
    expect(await stockOf(p.id)).toBe(5);
    const batch = await prisma.stockBatch.findFirstOrThrow({ where: { productId: p.id, batchNo: 'B1' } });
    expect(batch.qtyRemaining.toNumber()).toBe(5);
    expect(Number((await prisma.creditAccount.findUniqueOrThrow({ where: { customerId: c.id } })).balance)).toBe(0);
    expect((await prisma.creditBill.findUniqueOrThrow({ where: { saleId: sale.id } })).status).toBe('voided');
    const x = await api().get(`/api/v1/register-sessions/${session}/x-report`).set(auth(cashier));
    expect(x.body.data.voids).toEqual({ count: 1, amount: 20000 });
    expect(x.body.data.cash.expected).toBe(500000);
    expect((await api().post(`/api/v1/sales/${sale.id}/void`).set(auth(admin)).send({ reason: 'again' })).status).toBe(409);
    expect((await api().get('/api/v1/credit/verify').set(auth(admin))).body.data.ok).toBe(true);
  });

  it('ledger rows are append-only at the database level', async () => {
    const p = await createProduct(admin, { sellingPrice: 1000, trackStock: false });
    const c = await quickCredit(cashier, 'Test', '0770000005');
    await creditSale(c.id, p.id, 1, 1000);
    await expect(prisma.$executeRaw`UPDATE credit_ledger SET debit = 1`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM sales`).rejects.toThrow(/never be deleted/);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkInDefault: true } });
    await expect(prisma.creditAccount.create({ data: { customerId: walkIn.id, creditLimit: 1n, termDays: 1 } })).rejects.toThrow(/walk-in/);
  });
});
