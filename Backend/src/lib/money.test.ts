import { describe, expect, it } from 'vitest';
import { allocateProportional, applyBp, divRoundHalfUp, mulQty, roundToNearest } from './money';

describe('money', () => {
  it('rounds half-up (away from zero)', () => {
    expect(divRoundHalfUp(5n, 2n)).toBe(3n);
    expect(divRoundHalfUp(4n, 3n)).toBe(1n);
    expect(divRoundHalfUp(-5n, 2n)).toBe(-3n);
    expect(divRoundHalfUp(7n, -2n)).toBe(-4n);
    expect(() => divRoundHalfUp(1n, 0n)).toThrow();
  });

  it('multiplies price by decimal qty with half-up rounding', () => {
    expect(mulQty(25000n, '1.235')).toBe(30875n);
    expect(mulQty(333n, '0.5')).toBe(167n); // 166.5 → 167
    expect(mulQty(100n, 3)).toBe(300n);
  });

  it('applies basis points', () => {
    expect(applyBp(10000n, 1800)).toBe(1800n);
    expect(applyBp(999n, 500)).toBe(50n); // 49.95 → 50
  });

  it('allocates proportionally and sums exactly (last takes remainder)', () => {
    const parts = allocateProportional(1000n, [333n, 333n, 334n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(1000n);
    const odd = allocateProportional(101n, [1n, 1n, 1n]);
    expect(odd).toEqual([34n, 34n, 33n]);
    expect(allocateProportional(10n, [0n, 0n])).toEqual([5n, 5n]);
    expect(allocateProportional(7n, [])).toEqual([]);
  });

  it('rounds to the nearest step', () => {
    expect(roundToNearest(12349n, 100n)).toBe(12300n);
    expect(roundToNearest(12350n, 100n)).toBe(12400n);
    expect(roundToNearest(12345n, 1n)).toBe(12345n);
  });
});
