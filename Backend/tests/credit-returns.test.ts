import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { getSettings } from '../src/modules/settings/service';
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
    const pay = () => api().post(`/api/v1/credit/accounts/${c.id}/payments`).set(auth(cashier)).set('Idempotency-Key', key).send({ tenders: [{ method: 'cash', amount: 35000 }], sessionId: session });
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

    const over = await api().post(`/api/v1/credit/accounts/${c.id}/payments`).set(auth(cashier)).send({ tenders: [{ method: 'cash', amount: 999999 }] });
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
    await api().post(`/api/v1/credit/accounts/${c.id}/payments`).set(auth(cashier)).send({ tenders: [{ method: 'card', amount: 4000, card: { cardType: 'visa', last4: '4242', holderName: 'Test Customer' } }], allocations: [{ billId: b2.id, amount: 4000 }] });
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

  it('database guards: sales are never deleted, no credit for walk-in', async () => {
    // Credit statement rows may be corrected or hard-deleted since migration
    // 20261231090000_hard_delete_credit_statement; sales stay protected.
    const p = await createProduct(admin, { sellingPrice: 1000, trackStock: false });
    const c = await quickCredit(cashier, 'Test', '0770000005');
    await creditSale(c.id, p.id, 1, 1000);
    await expect(prisma.$executeRaw`DELETE FROM sales`).rejects.toThrow(/never be deleted/);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkInDefault: true } });
    await expect(prisma.creditAccount.create({ data: { customerId: walkIn.id, creditLimit: 1n, termDays: 1 } })).rejects.toThrow(/walk-in/);
  });

  it('dated adjustments keep the running balance in date order', async () => {
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const c = await quickCredit(cashier, 'Kamal', '0770000006');
    await creditSale(c.id, p.id, 1, 10000);
    // Today's adjustment sorts after today's sale.
    const today = await api().post(`/api/v1/credit/accounts/${c.id}/adjustments`).set(auth(admin)).send({ type: 'debit', amount: 500, reason: 'Today' });
    expect(today.body.data.ledgerEntry.balanceAfter).toBe(10500);
    // A backdated one goes before the sale and the later balances are rebuilt.
    const back = await api().post(`/api/v1/credit/accounts/${c.id}/adjustments`).set(auth(admin)).send({ type: 'debit', amount: 2000, reason: 'Old notebook', date: '2026-01-05' });
    expect(back.status).toBe(201);
    expect(back.body.data.ledgerEntry.balanceAfter).toBe(2000);
    expect(back.body.data.credit.balance).toBe(12500);
    const rows = await prisma.creditLedger.findMany({ where: { customerId: c.id }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
    expect(rows.map((r) => Number(r.balanceAfter))).toEqual([2000, 12000, 12500]);
    expect((await api().get('/api/v1/credit/verify').set(auth(admin))).body.data.ok).toBe(true);
  });

  it('every registered customer is a credit customer', async () => {
    const settings = await getSettings();
    const p = await createProduct(admin, { sellingPrice: 1000, trackStock: false });

    // New customer → default credit account, can buy on credit straight away.
    const created = await api().post('/api/v1/customers').set(auth(admin)).send({ name: 'Ajith', phone: '0770000010' });
    expect(created.status).toBe(201);
    expect(created.body.data.credit).not.toBeNull();
    const acc = await prisma.creditAccount.findUniqueOrThrow({ where: { customerId: created.body.data.id } });
    expect(acc.creditLimit).toBe(BigInt(settings.credit.defaultLimit));
    expect(acc.termDays).toBe(settings.credit.termDays);
    await creditSale(created.body.data.id, p.id, 1, 1000);

    // Admin/Manager can set the opening limit (also above the default).
    const big = settings.credit.defaultLimit * 3;
    const withLimit = await api().post('/api/v1/customers').set(auth(admin)).send({ name: 'Wholesale Kade', phone: '0770000012', creditLimit: big });
    expect(withLimit.status).toBe(201);
    expect(withLimit.body.data.credit.creditLimit).toBe(big);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'credit.account_create', entityId: withLimit.body.data.id } });
    expect(audit).toBeTruthy();

    // Mobile number is required, can't be cleared and can't be reused.
    expect((await api().post('/api/v1/customers').set(auth(admin)).send({ name: 'No Phone' })).status).toBe(422);
    expect((await api().patch(`/api/v1/customers/${withLimit.body.data.id}`).set(auth(admin)).send({ phone: null })).status).toBe(422);
    const dup = await api().post('/api/v1/customers').set(auth(admin)).send({ name: 'Copy', phone: '0770000012' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toContain('Wholesale Kade');
    const noPhoneImport = await api().post('/api/v1/customers/import?dryRun=true').set(auth(admin)).attach('file', Buffer.from('name,phone\nKamal,\nNimal,0771112299'), 'c.csv');
    expect(noPhoneImport.body.data.errors).toHaveLength(1);
    expect(noPhoneImport.body.data.errors[0].row).toBe(2);

    // Import → accounts for every imported customer.
    const imp = await api().post('/api/v1/customers/import?dryRun=false').set(auth(admin)).attach('file', Buffer.from('name,phone\nAmal,0771112223\nBimal,0771112224'), 'c.csv');
    expect(imp.body.data.applied).toBe(true);
    const imported = await prisma.customer.findMany({ where: { phone: { in: ['0771112223', '0771112224'] } }, include: { creditAccount: true } });
    expect(imported.every((c) => c.creditAccount)).toBe(true);

    // A legacy customer without an account gets one opened by their first credit sale.
    const legacy = await prisma.customer.create({ data: { name: 'Legacy', phone: '0770000011' } });
    await creditSale(legacy.id, p.id, 2, 1000);
    expect((await prisma.creditAccount.findUniqueOrThrow({ where: { customerId: legacy.id } })).balance).toBe(2000n);

    // A switched-off account is refused without offering a manager override.
    await prisma.creditAccount.update({ where: { customerId: legacy.id }, data: { enabled: false } });
    const off = await sell(cashier, session, { customerId: legacy.id, lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'credit', amount: 1000 }], total: 1000 });
    expect(off.body.error.code).toBe('CREDIT_BLOCKED');
    expect(off.body.error.details.permission).toBeUndefined();

    // Walk-in still can never take credit.
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkInDefault: true } });
    const w = await sell(cashier, session, { customerId: walkIn.id, lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'credit', amount: 1000 }], total: 1000 });
    expect(w.body.error.code).toBe('CREDIT_BLOCKED');
    expect((await api().get('/api/v1/credit/verify').set(auth(admin))).body.data.ok).toBe(true);
  });

  it('one payment split across cash, cheque, card and bank transfer, each with details', async () => {
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const c = await quickCredit(cashier, 'Split', '0770000020');
    await creditSale(c.id, p.id, 10, 10000); // owes 100000
    const url = `/api/v1/credit/accounts/${c.id}/payments`;
    const cheque = { method: 'cheque', amount: 40000, cheque: { number: '123456', bank: 'Commercial Bank', branch: 'Kandy', chequeDate: '2026-12-15', drawer: 'Split Traders' } };
    const tenders = [
      { method: 'cash', amount: 20000 },
      cheque,
      { method: 'card', amount: 25000, card: { cardType: 'mastercard', last4: '1234', holderName: 'S. Perera' } },
      { method: 'bank', amount: 10000, bankTransfer: { bank: 'BOC', reference: 'TRX-001', transferDate: '2026-11-30' } },
    ];

    // Details are required for each non-cash method.
    const missing = await api().post(url).set(auth(cashier)).send({ tenders: [{ method: 'cheque', amount: 1000 }] });
    expect(missing.status).toBe(422);
    const badCard = await api().post(url).set(auth(cashier)).send({ tenders: [{ method: 'card', amount: 1000, card: { cardType: 'visa', last4: '12', holderName: 'X' } }] });
    expect(badCard.status).toBe(422);

    const res = await api().post(url).set(auth(cashier)).send({ tenders, sessionId: session });
    expect(res.status).toBe(201);
    expect(res.body.data.balance).toBe(100000 - 95000);
    const pay = await prisma.creditPayment.findUniqueOrThrow({ where: { id: res.body.data.payment.id }, include: { tenders: true } });
    expect(pay.amount).toBe(95000n);
    expect(pay.method).toBeNull(); // mixed
    expect(pay.tenders.map((t) => t.method).sort()).toEqual(['bank', 'card', 'cash', 'cheque']);
    expect(pay.tenders.find((t) => t.method === 'cheque')!.details).toMatchObject({ number: '123456', bank: 'Commercial Bank', chequeDate: '2026-12-15' });
    expect(pay.tenders.find((t) => t.method === 'card')!.details).toMatchObject({ last4: '1234', holderName: 'S. Perera' });
    const led = await prisma.creditLedger.findFirstOrThrow({ where: { customerId: c.id, type: 'payment' } });
    expect(led.referenceNo).toContain('Cheque #123456');

    // Only the cash part goes into the drawer; the register report lists every tender.
    const x = await api().get(`/api/v1/register-sessions/${session}/x-report`).set(auth(cashier));
    expect(x.body.data.cash.expected).toBe(500000 + 20000);

    // The same cheque can't be recorded twice.
    const again = await api().post(url).set(auth(cashier)).send({ tenders: [{ ...cheque, amount: 1000 }] });
    expect(again.status).toBe(409);
    expect((await api().get('/api/v1/credit/verify').set(auth(admin))).body.data.ok).toBe(true);
  });
});
