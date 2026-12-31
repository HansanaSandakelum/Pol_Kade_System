import { describe, expect, it } from 'vitest';
import { ledgerTypeLabel } from '@renderer/lib/format';

describe('credit statement labels in plain words', () => {
  it.each([
    [{ type: 'adjustment', debit: 2500, credit: 0 }, 'Added (adjustment)'],
    [{ type: 'adjustment', debit: 0, credit: 500 }, 'Reduced (adjustment)'],
    [{ type: 'write_off', debit: 0, credit: 6000 }, 'Written off'],
    [{ type: 'sale', debit: 1000, credit: 0 }, 'Sale'],
    [{ type: 'payment', debit: 0, credit: 1000 }, 'Payment'],
  ])('%o → %s', (entry, label) => {
    expect(ledgerTypeLabel(entry)).toBe(label);
  });
});
