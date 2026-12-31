import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { api, auth, createProduct, login, openSession, quickCredit, receive, resetDb, sell, supplier } from './helpers';

const SQL = fs
  .readFileSync(path.join(__dirname, '../prisma/migrations/20261231130000_repair_credit_running_balances/migration.sql'), 'utf8')
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

describe('migration 20261231130000_repair_credit_running_balances', () => {
  let admin: string;
  let customerId: string;

  beforeEach(async () => {
    await resetDb();
    admin = await login('admin');
    const cashier = await login('cashier');
    const session = await openSession(cashier);
    const p = await createProduct(admin, { sellingPrice: 10000 });
    await receive(admin, (await supplier(admin)).id, [{ productId: p.id, qty: 10, unitCost: 6000 }]);
    customerId = (await quickCredit(cashier, 'Kamal', '0770000031')).id;
    for (const qty of [1, 2, 3]) {
      const r = await sell(cashier, session, { customerId, lines: [{ productId: p.id, qty }], payments: [{ method: 'credit', amount: qty * 10000 }], total: qty * 10000 });
      expect(r.status).toBe(201);
    }
  });

  const verify = async () => (await api().get('/api/v1/credit/verify').set(auth(admin))).body.data;

  it('rewrites out-of-order running balances and leaves totals alone', async () => {
    // What 1.0.7 left behind: an adjustment stamped at midnight, sorted before the day's sales,
    // carrying the running balance it had when it was made.
    const last = await prisma.creditLedger.findFirstOrThrow({ where: { customerId }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
    const midnight = new Date(last.at);
    midnight.setUTCHours(0, 0, 0, 0);
    await prisma.creditLedger.create({ data: { customerId, at: midnight, type: 'adjustment', debit: 5000n, balanceAfter: last.balanceAfter + 5000n } });
    await prisma.creditAccount.update({ where: { customerId }, data: { balance: last.balanceAfter + 5000n } });
    await prisma.creditBill.create({ data: { customerId, amount: 5000n, dueDate: midnight } });
    expect((await verify()).mismatches[0].problems).toEqual(['balance_vs_last_entry', 'running_balance_chain']);

    const changed = await prisma.$executeRawUnsafe(SQL);
    expect(changed).toBeGreaterThan(0);

    expect((await verify()).ok).toBe(true);
    const rows = await prisma.creditLedger.findMany({ where: { customerId }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
    expect(rows.map((r) => r.balanceAfter)).toEqual([5000n, 15000n, 35000n, 65000n]);
    expect((await prisma.creditAccount.findUniqueOrThrow({ where: { customerId } })).balance).toBe(65000n);
    // Running it again changes nothing.
    expect(await prisma.$executeRawUnsafe(SQL)).toBe(0);
  });
});
