import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { ean13CheckDigit } from '../src/lib/barcode';
import { api, auth, cid, createProduct, login, openSession, quickCredit, receive, resetDb, sell, setSettings, stockOf, supplier } from './helpers';

describe('sales', () => {
  let admin: string;
  let cashier: string;
  let session: string;
  let sup: { id: string };

  beforeEach(async () => {
    await resetDb();
    admin = await login('admin');
    cashier = await login('cashier');
    session = await openSession(cashier);
    sup = await supplier(admin);
  });

  it('creates a cash sale: FEFO stock, receipt number, change', async () => {
    const p = await createProduct(admin, { sellingPrice: 25000, trackBatches: true, barcodes: [{ code: '4790000000017' }] });
    await receive(admin, sup.id, [
      { productId: p.id, qty: 5, unitCost: 18000, batchNo: 'LATE', expiryDate: '2027-06-01' },
      { productId: p.id, qty: 3, unitCost: 17000, batchNo: 'EARLY', expiryDate: '2027-01-01' },
    ]);
    const res = await sell(cashier, session, { lines: [{ productId: p.id, qty: 4, barcode: '4790000000017' }], payments: [{ method: 'cash', amount: 100000, tendered: 120000 }], total: 100000 });
    expect(res.status).toBe(201);
    const s = res.body.data;
    expect(s.receiptNo).toMatch(/^MAIN-TILL-1-\d{8}-0001$/);
    expect(s.total).toBe(100000);
    expect(s.changeGiven).toBe(20000);
    expect(s.paidTotal).toBe(120000);
    const alloc = s.lines[0].batchAllocations.batches;
    expect(alloc.map((a: any) => a.qty)).toEqual(['3.000', '1.000']); // EARLY batch first
    expect(s.lines[0].costTotal).toBe(3 * 17000 + 18000);
    expect(await stockOf(p.id)).toBe(4);
    const second = await sell(cashier, session, { lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'card', amount: 25000 }], total: 25000 });
    expect(second.body.data.receiptNo).toMatch(/-0002$/);
  });

  it('PRICE_MISMATCH when the till total is stale', async () => {
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    await api().patch(`/api/v1/products/${p.id}`).set(auth(admin)).send({ sellingPrice: 11000 });
    const res = await sell(cashier, session, { lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 10000 }], total: 10000 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PRICE_MISMATCH');
    expect(res.body.error.details.serverTotals.total).toBe(11000);
    expect(await prisma.sale.count()).toBe(0);
  });

  it('duplicate clientSaleId returns the existing sale (sequential and parallel)', async () => {
    const p = await createProduct(admin, { sellingPrice: 5000 });
    await receive(admin, sup.id, [{ productId: p.id, qty: 10, unitCost: 3000 }]);
    const body = { clientSaleId: cid(), sessionId: session, lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 5000 }], total: 5000 };
    const first = await api().post('/api/v1/sales').set(auth(cashier)).send(body);
    const again = await api().post('/api/v1/sales').set(auth(cashier)).send(body);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.meta.duplicate).toBe(true);
    expect(again.body.data.id).toBe(first.body.data.id);

    const parallelBody = { ...body, clientSaleId: cid() };
    const results = await Promise.all(Array.from({ length: 5 }, () => api().post('/api/v1/sales').set(auth(cashier)).send(parallelBody)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200 && r.body.meta.duplicate)).toHaveLength(4);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    expect(await prisma.sale.count()).toBe(2);
    expect(await stockOf(p.id)).toBe(8);
  });

  it('two parallel sales of the last unit with negative stock off → exactly one succeeds', async () => {
    await setSettings({ stock: { allowNegativeStock: false } });
    const p = await createProduct(admin, { sellingPrice: 5000 });
    await receive(admin, sup.id, [{ productId: p.id, qty: 1, unitCost: 3000 }]);
    const mk = () => sell(cashier, session, { lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 5000 }], total: 5000 });
    const results = await Promise.all([mk(), mk()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await stockOf(p.id)).toBe(0);
  });

  it('receipt numbers stay unique under parallel load', async () => {
    const p = await createProduct(admin, { sellingPrice: 1000, trackStock: false });
    const results = await Promise.all(Array.from({ length: 8 }, () => sell(cashier, session, { lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 1000 }], total: 1000 })));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const nos = results.map((r) => r.body.data.receiptNo);
    expect(new Set(nos).size).toBe(8);
  });

  it('split cash + credit for a walk-in registered via quick-credit', async () => {
    const p = await createProduct(admin, { sellingPrice: 150000, trackStock: false });
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkInDefault: true } });
    const refused = await sell(cashier, session, { customerId: walkIn.id, lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 50000 }, { method: 'credit', amount: 100000 }], total: 150000 });
    expect(refused.body.error.code).toBe('CREDIT_BLOCKED');
    expect(refused.body.error.details.reason).toBe('walk_in');

    const c = await quickCredit(cashier, 'Sunil Fernando', '0771234567');
    expect(c.credit.creditLimit).toBe(500000);
    const res = await sell(cashier, session, { customerId: c.id, lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 50000 }, { method: 'credit', amount: 100000 }], total: 150000 });
    expect(res.status).toBe(201);
    const sale = res.body.data;
    expect(sale.creditBill.amount).toBe(100000);
    expect(sale.customer.credit.balance).toBe(100000);
    expect(sale.customer.credit.available).toBe(400000);
    const ledger = await prisma.creditLedger.findMany({ where: { customerId: c.id } });
    expect(ledger).toHaveLength(1);
    expect(Number(ledger[0].debit)).toBe(100000);
    expect(Number(ledger[0].balanceAfter)).toBe(100000);
    const z = await api().get(`/api/v1/register-sessions/${session}/x-report`).set(auth(cashier));
    expect(z.body.data.creditSales).toBe(100000);

    const again = await quickCredit(cashier, 'Sunil Fernando', '0771234567');
    expect(again.id).toBe(c.id);
  });

  it('credit limit / overdue / blocked are enforced and can be overridden', async () => {
    const p = await createProduct(admin, { sellingPrice: 300000, trackStock: false });
    const c = await quickCredit(cashier, 'Nimal Perera', '0711111111');
    const creditSale = (amount: number, overrideToken?: string) =>
      sell(cashier, session, { customerId: c.id, lines: [{ productId: p.id, qty: amount / 300000 }], payments: [{ method: 'credit', amount }], total: amount, overrideToken });

    expect((await creditSale(300000)).status).toBe(201);
    const over = await creditSale(300000);
    expect(over.body.error.code).toBe('CREDIT_LIMIT_EXCEEDED');
    expect(over.body.error.details.available).toBe(200000);

    const tok = (await api().post('/api/v1/auth/verify-pin').set(auth(cashier)).send({ pin: '2222', permission: 'credit.override' })).body.data.overrideToken;
    const allowed = await creditSale(300000, tok);
    expect(allowed.status).toBe(201);
    expect(await prisma.auditLog.count({ where: { action: 'credit.over_limit' } })).toBe(1);

    await prisma.$executeRaw`UPDATE credit_bills SET due_date = current_date - 10 WHERE customer_id = ${c.id}::uuid`;
    await api().patch(`/api/v1/credit/accounts/${c.id}`).set(auth(admin)).send({ creditLimit: 5000000 });
    const overdue = await creditSale(300000);
    expect(overdue.body.error.code).toBe('CUSTOMER_OVERDUE');

    await prisma.$executeRaw`UPDATE credit_bills SET due_date = current_date + 10 WHERE customer_id = ${c.id}::uuid`;
    await api().patch(`/api/v1/credit/accounts/${c.id}`).set(auth(admin)).send({ blocked: true, blockedReason: 'Cheque bounced' });
    const blocked = await creditSale(300000);
    expect(blocked.body.error.code).toBe('CREDIT_BLOCKED');
  });

  it('two parallel credit sales that together exceed the limit → exactly one succeeds', async () => {
    const p = await createProduct(admin, { sellingPrice: 300000, trackStock: false });
    const c = await quickCredit(cashier, 'Kamala Silva', '0722222222');
    const mk = () => sell(cashier, session, { customerId: c.id, lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'credit', amount: 300000 }], total: 300000 });
    const results = await Promise.all([mk(), mk()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const acc = await prisma.creditAccount.findUniqueOrThrow({ where: { customerId: c.id } });
    expect(Number(acc.balance)).toBe(300000);
  });

  it('credit is limited to credit-allowed lines', async () => {
    const cat = (await api().post('/api/v1/categories').set(auth(admin)).send({ name: 'Cigarettes', creditAllowed: false })).body.data;
    const a = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const b = await createProduct(admin, { sellingPrice: 20000, trackStock: false, categoryId: cat.id });
    const c = await quickCredit(cashier, 'Ruwan', '0733333333');
    const res = await sell(cashier, session, { customerId: c.id, lines: [{ productId: a.id, qty: 1 }, { productId: b.id, qty: 1 }], payments: [{ method: 'credit', amount: 30000 }], total: 30000 });
    expect(res.status).toBe(422);
    expect(res.body.error.details.issues[0].maxCredit).toBe(10000);
  });

  it('SESSION_NOT_OPEN after close', async () => {
    const p = await createProduct(admin, { sellingPrice: 1000, trackStock: false });
    await api().post(`/api/v1/register-sessions/${session}/close`).set(auth(cashier)).send({ countedCash: 500000 });
    const res = await sell(cashier, session, { lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 1000 }], total: 1000 });
    expect(res.body.error.code).toBe('SESSION_NOT_OPEN');
    const twice = await api().post('/api/v1/register-sessions/open').set(auth(cashier)).send({ openingFloat: 0 });
    expect(twice.status).toBe(201);
    const third = await api().post('/api/v1/register-sessions/open').set(auth(cashier)).send({ openingFloat: 0 });
    expect(third.body.error.code).toBe('SESSION_ALREADY_OPEN');
  });

  it('scale barcodes (weight and price) resolve via lookup and sell correctly', async () => {
    const kg = (await prisma.unit.findUniqueOrThrow({ where: { code: 'kg' } })).id;
    const carrot = await createProduct(admin, { name: 'Carrot', sellingPrice: 32000, soldByWeight: true, unitId: kg, pluCode: '00123', trackStock: false });
    const weightCode = '200012301235' + ean13CheckDigit('200012301235');
    const w = await api().get(`/api/v1/products/lookup?barcode=${weightCode}`).set(auth(cashier));
    expect(w.body.data.product.id).toBe(carrot.id);
    expect(w.body.data.qty).toBe(1.235);

    await setSettings({ scaleBarcode: { valueType: 'price' } });
    const priceCode = '200012340000' + ean13CheckDigit('200012340000'); // value 40000 / 100 = Rs 400.00
    const pr = await api().get(`/api/v1/products/lookup?barcode=${priceCode}`).set(auth(cashier));
    expect(pr.body.data.linePrice).toBe(40000);
    expect(pr.body.data.qty).toBe(1.25);
    const sale = await sell(cashier, session, { lines: [{ productId: carrot.id, qty: pr.body.data.qty, linePrice: 40000, barcode: priceCode }], payments: [{ method: 'cash', amount: 40000 }], total: 40000 });
    expect(sale.status).toBe(201);
    expect((await api().get('/api/v1/products/lookup?barcode=0000').set(auth(cashier))).status).toBe(404);
  });

  it('tax disabled → zeros; enabling tax works without code changes', async () => {
    const vat = (await prisma.taxClass.findUniqueOrThrow({ where: { name: 'VAT 18%' } })).id;
    const p = await createProduct(admin, { sellingPrice: 11800, taxClassId: vat, trackStock: false });
    const q1 = await api().post('/api/v1/sales/quote').set(auth(cashier)).send({ lines: [{ productId: p.id, qty: 1 }] });
    expect(q1.body.data.taxTotal).toBe(0);
    await setSettings({ tax: { enabled: true } });
    const q2 = await api().post('/api/v1/sales/quote').set(auth(cashier)).send({ lines: [{ productId: p.id, qty: 1 }] });
    expect(q2.body.data.taxTotal).toBe(1800);
    expect(q2.body.data.total).toBe(11800);
    const res = await sell(cashier, session, { lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 11800 }], total: 11800 });
    expect(res.body.data.taxTotal).toBe(1800);
  });

  it('held bills survive and can be recalled', async () => {
    const h = await api().post('/api/v1/held-bills').set(auth(cashier)).send({ label: 'Lady in blue', payload: { lines: [{ productId: 'x', qty: 2 }] } });
    expect(h.status).toBe(201);
    const list = await api().get('/api/v1/held-bills').set(auth(cashier));
    expect(list.body.data).toHaveLength(1);
    expect((await api().delete(`/api/v1/held-bills/${h.body.data.id}`).set(auth(cashier))).status).toBe(200);
  });
});
