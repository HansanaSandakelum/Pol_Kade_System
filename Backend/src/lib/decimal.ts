import Decimal from 'decimal.js';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export { Decimal };

/** Convert numbers, strings, decimal.js or Prisma.Decimal values into decimal.js. */
export const dec = (v: unknown): Decimal => {
  if (v === null || v === undefined) return new Decimal(0);
  if (v instanceof Decimal) return v;
  if (typeof v === 'number' || typeof v === 'string') return new Decimal(v);
  return new Decimal(String(v));
};
/** Quantities are NUMERIC(14,3). */
export const q3 = (v: Decimal.Value) => new Decimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
export const qstr = (v: Decimal.Value) => q3(v).toFixed(3);
