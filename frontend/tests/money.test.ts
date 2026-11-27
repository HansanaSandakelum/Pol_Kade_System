import { describe, expect, it } from 'vitest';
import { allocate, formatMoney, lineAmount, parseMoney, quickTenders, setMoneyFormat } from '@renderer/lib/money';

describe('money', () => {
  setMoneyFormat({ symbol: 'Rs.', decimals: 2, thousands: ',' });

  it('formats integer cents', () => {
    expect(formatMoney(125050)).toBe('Rs.1,250.50');
    expect(formatMoney(5)).toBe('Rs.0.05');
    expect(formatMoney(-199)).toBe('-Rs.1.99');
    expect(formatMoney(100, { sign: true })).toBe('+Rs.1.00');
    expect(formatMoney(123456789, { symbol: false })).toBe('1,234,567.89');
  });

  it('parses rupee text to cents without floats', () => {
    expect(parseMoney('1,250.5')).toBe(125050);
    expect(parseMoney('0.1')).toBe(10);
    expect(parseMoney('19.99')).toBe(1999);
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('1.234')).toBeNull();
  });

  it('price × decimal qty rounds half-up without float drift', () => {
    expect(lineAmount(25000, 1.235)).toBe(30875);
    expect(lineAmount(333, 0.5)).toBe(167);
    expect(lineAmount(1999, 3)).toBe(5997);
    expect(lineAmount(10, 0.1 + 0.2)).toBe(3);
  });

  it('allocates proportionally and sums exactly', () => {
    const parts = allocate(1001, [3333, 3333, 3334]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1001);
    expect(allocate(10, [0, 0])).toEqual([5, 5]);
  });

  it('suggests quick tenders above the amount due', () => {
    expect(quickTenders(123450)).toEqual([123450, 130000, 150000, 200000, 500000]);
    expect(quickTenders(0)).toEqual([]);
  });
});
