import { describe, expect, it } from 'vitest';
import { ean13CheckDigit, isValidEan13, parseScaleBarcode, pluVariants, type ScaleBarcodeConfig } from './barcode';

const cfg: ScaleBarcodeConfig = {
  enabled: true,
  prefixes: ['20', '21', '22', '23', '24', '25', '26', '27', '28', '29'],
  pluStart: 2,
  pluLength: 5,
  valueStart: 7,
  valueLength: 5,
  valueType: 'weight',
  weightDivisor: 1000,
  priceDivisor: 100,
};
const make = (first12: string) => first12 + ean13CheckDigit(first12);

describe('EAN-13', () => {
  it('validates check digits', () => {
    expect(isValidEan13('4006381333931')).toBe(true);
    expect(isValidEan13('4006381333932')).toBe(false);
    expect(isValidEan13('12345')).toBe(false);
  });
});

describe('scale barcodes', () => {
  it('parses weight barcodes', () => {
    const code = make('200012301235'); // PLU 00123, 1.235 kg
    const r = parseScaleBarcode(code, cfg)!;
    expect(r.plu).toBe('00123');
    expect(r.weight).toBe(1.235);
  });

  it('parses price-embedded barcodes', () => {
    const code = make('210004503450'); // PLU 00045, Rs 34.50
    const r = parseScaleBarcode(code, { ...cfg, valueType: 'price' })!;
    expect(r.plu).toBe('00045');
    expect(r.priceCents).toBe(3450);
  });

  it('rejects bad check digit, wrong prefix and disabled config', () => {
    const good = make('200012301235');
    const bad = good.slice(0, 12) + String((Number(good[12]) + 1) % 10);
    expect(parseScaleBarcode(bad, cfg)).toBeNull();
    expect(parseScaleBarcode(make('400012301235'), cfg)).toBeNull();
    expect(parseScaleBarcode(good, { ...cfg, enabled: false })).toBeNull();
  });

  it('PLU variants strip leading zeros', () => {
    expect(pluVariants('00123')).toEqual(['00123', '123']);
    expect(pluVariants('00000')).toEqual(['00000', '0']);
  });
});
