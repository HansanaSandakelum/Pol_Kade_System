import Decimal from 'decimal.js';

/** Money is always integer cents as bigint. Rounding is half-up (away from zero for negatives). */

export function divRoundHalfUp(n: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error('division by zero');
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const neg = n < 0n;
  const a = neg ? -n : n;
  const q = (a * 2n + d) / (2n * d);
  return neg ? -q : q;
}

/** Round a Decimal amount of cents to integer cents (half-up). */
export function decToCents(v: Decimal.Value): bigint {
  const d = new Decimal(v).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return BigInt(d.toFixed(0));
}

/** unit price (cents) × qty (decimal) → cents, half-up. */
export function mulQty(unitCents: bigint, qty: Decimal.Value): bigint {
  return decToCents(new Decimal(unitCents.toString()).mul(qty));
}

/** amount × basis points / 10000, half-up. */
export function applyBp(amount: bigint, bp: number | bigint): bigint {
  return divRoundHalfUp(amount * BigInt(bp), 10000n);
}

/** Percent (e.g. 12.5) → basis points (1250). */
export function percentToBp(pct: number): number {
  return Math.round(pct * 100);
}

/**
 * Split `total` across `weights` proportionally. Every share except the last is
 * rounded half-up; the last receives the remainder so the parts sum exactly to `total`.
 */
export function allocateProportional(total: bigint, weights: bigint[]): bigint[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((a, b) => a + b, 0n);
  const out: bigint[] = [];
  let allocated = 0n;
  for (let i = 0; i < weights.length; i++) {
    if (i === weights.length - 1) {
      out.push(total - allocated);
    } else {
      const share =
        sum === 0n ? divRoundHalfUp(total, BigInt(weights.length)) : divRoundHalfUp(total * weights[i], sum);
      out.push(share);
      allocated += share;
    }
  }
  return out;
}

/** Round to the nearest multiple of `step` cents (half-up). */
export function roundToNearest(amount: bigint, step: bigint): bigint {
  if (step <= 1n) return amount;
  return divRoundHalfUp(amount, step) * step;
}

export const sumBig = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
export const minBig = (a: bigint, b: bigint) => (a < b ? a : b);
export const maxBig = (a: bigint, b: bigint) => (a > b ? a : b);
export const big = (v: number | bigint | string | null | undefined): bigint =>
  v === null || v === undefined ? 0n : BigInt(v);
