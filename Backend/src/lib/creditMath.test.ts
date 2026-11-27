import { describe, expect, it } from 'vitest';
import { cashExpectedSample } from './testdata';
import { accountStatus, agingBuckets, billStatus, fifoAllocate } from './creditMath';
import { expectedCash, denomsTotal } from './cashMath';
import { addDays, businessDate, businessRange, startOfBusinessDay, startOfWeek } from './dates';

const bill = (id: string, amount: number, due: string, created = '2026-01-01T00:00:00Z', paid = 0) => ({
  id,
  amount: BigInt(amount),
  paidAmount: BigInt(paid),
  returnedAmount: 0n,
  writtenOff: 0n,
  dueDate: due,
  createdAt: new Date(created),
  status: paid > 0 ? 'partial' : 'open',
});

describe('FIFO credit allocation', () => {
  it('pays the oldest due date first, then creation time', () => {
    const r = fifoAllocate([bill('b2', 1000, '2026-02-10'), bill('b1', 500, '2026-02-01', '2026-01-01T00:00:00Z', 200), bill('b3', 700, '2026-02-10', '2025-12-01T00:00:00Z')], 1500n);
    expect(r.allocations).toEqual([
      { billId: 'b1', amount: 300n },
      { billId: 'b3', amount: 700n },
      { billId: 'b2', amount: 500n },
    ]);
    expect(r.unallocated).toBe(0n);
  });
  it('returns the unallocated rest (advance)', () => {
    expect(fifoAllocate([bill('a', 100, '2026-01-01')], 150n).unallocated).toBe(50n);
  });
});

describe('bill status', () => {
  it('open / partial / paid / written_off', () => {
    expect(billStatus({ amount: 100n, paidAmount: 0n, returnedAmount: 0n, writtenOff: 0n })).toBe('open');
    expect(billStatus({ amount: 100n, paidAmount: 40n, returnedAmount: 0n, writtenOff: 0n })).toBe('partial');
    expect(billStatus({ amount: 100n, paidAmount: 60n, returnedAmount: 40n, writtenOff: 0n })).toBe('paid');
    expect(billStatus({ amount: 100n, paidAmount: 60n, returnedAmount: 0n, writtenOff: 40n })).toBe('written_off');
  });
});

describe('aging buckets', () => {
  it('buckets outstanding by days past due', () => {
    const today = '2026-06-30';
    const r = agingBuckets([bill('a', 100, '2026-07-05'), bill('b', 200, '2026-06-20'), bill('c', 300, '2026-05-15'), bill('d', 400, '2026-04-15'), bill('e', 500, '2026-01-01'), bill('f', 50, '2026-06-30')], today);
    expect(r).toEqual({ current: 150n, d1_30: 200n, d31_60: 300n, d61_90: 400n, d90plus: 500n, total: 1550n });
  });
});

describe('account status', () => {
  const today = '2026-06-10';
  it('blocked > overdue > due_soon > ok', () => {
    expect(accountStatus({ blocked: true }, [], today, 3)).toBe('blocked');
    expect(accountStatus({ blocked: false }, [bill('a', 1, '2026-06-09')], today, 3)).toBe('overdue');
    expect(accountStatus({ blocked: false }, [bill('a', 1, '2026-06-13')], today, 3)).toBe('due_soon');
    expect(accountStatus({ blocked: false }, [bill('a', 1, '2026-06-20')], today, 3)).toBe('ok');
    expect(accountStatus({ blocked: false }, [], today, 3)).toBe('ok');
  });
});

describe('expected cash', () => {
  it('follows the drawer formula', () => {
    expect(expectedCash(cashExpectedSample)).toBe(500000n + 120000n - 15000n + 30000n + 10000n - 5000n - 2000n - 3000n);
  });
  it('sums denominations (keys in rupees)', () => {
    expect(denomsTotal({ '5000': 2, '1000': 3, '0.5': 4 })).toBe(1300200n);
  });
});

describe('business dates (Asia/Colombo, +05:30)', () => {
  it('computes the business day', () => {
    expect(businessDate(new Date('2026-06-30T18:29:59Z'), 'Asia/Colombo')).toBe('2026-06-30');
    expect(businessDate(new Date('2026-06-30T18:30:00Z'), 'Asia/Colombo')).toBe('2026-07-01');
  });
  it('day boundaries and ranges', () => {
    expect(startOfBusinessDay('2026-07-01', 'Asia/Colombo').toISOString()).toBe('2026-06-30T18:30:00.000Z');
    const r = businessRange('2026-07-01', '2026-07-02', 'Asia/Colombo');
    expect(r.end.toISOString()).toBe('2026-07-02T18:30:00.000Z');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(startOfWeek('2026-11-19')).toBe('2026-11-16');
  });
});
