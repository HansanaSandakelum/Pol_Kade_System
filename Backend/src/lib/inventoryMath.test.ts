import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { allocateFefo, allocationCost, effectiveUnitCost, weightedAverageCost } from './inventoryMath';

const b = (id: string, expiry: string | null, created: string, qty: number, cost: number) => ({
  id,
  expiryDate: expiry ? new Date(expiry) : null,
  createdAt: new Date(created),
  qtyRemaining: new Decimal(qty),
  unitCost: BigInt(cost),
});

describe('FEFO allocation', () => {
  const batches = [b('none', null, '2026-01-01', 10, 100), b('late', '2026-12-01', '2026-01-02', 5, 120), b('early', '2026-06-01', '2026-02-01', 3, 110), b('early-old', '2026-06-01', '2026-01-15', 2, 105)];

  it('takes earliest expiry first, then oldest, no-expiry last', () => {
    const r = allocateFefo(batches, new Decimal(12));
    expect(r.allocations.map((a) => [a.batchId, a.qty])).toEqual([
      ['early-old', '2.000'],
      ['early', '3.000'],
      ['late', '5.000'],
      ['none', '2.000'],
    ]);
    expect(r.shortfall.toNumber()).toBe(0);
  });

  it('reports a shortfall and values it at the fallback cost', () => {
    const r = allocateFefo([b('x', null, '2026-01-01', 1.5, 200)], new Decimal(2));
    expect(r.shortfall.toNumber()).toBe(0.5);
    expect(allocationCost(r.allocations, r.shortfall, 100n)).toBe(350n);
  });
});

describe('weighted average cost', () => {
  it('blends on-hand and received value', () => {
    expect(weightedAverageCost(new Decimal(10), 100n, new Decimal(10), 1400n)).toBe(120n);
  });
  it('ignores negative on-hand', () => {
    expect(weightedAverageCost(new Decimal(-5), 100n, new Decimal(10), 1500n)).toBe(150n);
  });
  it('free qty lowers the cost', () => {
    // 10 paid @ 120 + 2 free → 1200 / 12 = 100
    expect(weightedAverageCost(new Decimal(0), 0n, new Decimal(12), 1200n)).toBe(100n);
    expect(effectiveUnitCost(new Decimal(10), new Decimal(2), 120n)).toBe(100n);
  });
});
