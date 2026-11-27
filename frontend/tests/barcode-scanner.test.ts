import { describe, expect, it } from 'vitest';
import { ean13CheckDigit, internalEan13, isValidEan13, parseScaleBarcode, pluVariants, type ScaleBarcodeConfig } from '@renderer/lib/barcode';
import { ScannerDetector } from '@renderer/lib/scanner';

const cfg: ScaleBarcodeConfig = { enabled: true, prefixes: ['20', '21', '22', '23', '24', '25', '26', '27', '28', '29'], pluStart: 2, pluLength: 5, valueStart: 7, valueLength: 5, valueType: 'weight', weightDivisor: 1000, priceDivisor: 100 };
const make = (first12: string) => first12 + ean13CheckDigit(first12);

describe('barcodes', () => {
  it('validates EAN-13', () => {
    expect(isValidEan13('4006381333931')).toBe(true);
    expect(isValidEan13('4006381333932')).toBe(false);
  });
  it('parses weight and price scale labels (same rules as the server)', () => {
    expect(parseScaleBarcode(make('200012301235'), cfg)).toEqual({ plu: '00123', valueType: 'weight', weight: 1.235 });
    expect(parseScaleBarcode(make('200012340000'), { ...cfg, valueType: 'price' })).toEqual({ plu: '00123', valueType: 'price', priceCents: 40000 });
    expect(parseScaleBarcode(make('470012301235'), cfg)).toBeNull();
    expect(parseScaleBarcode(make('200012301235'), { ...cfg, enabled: false })).toBeNull();
  });
  it('generates valid internal EAN-13 codes', () => {
    const c = internalEan13(42);
    expect(c).toHaveLength(13);
    expect(isValidEan13(c)).toBe(true);
    expect(pluVariants('00042')).toEqual(['00042', '42']);
  });
});

describe('scanner burst detection', () => {
  const feedAll = (d: ScannerDetector, text: string, gap: number, start = 1000) => {
    let t = start;
    let out: string | null = null;
    for (const ch of text) out = d.feed(ch, (t += gap)).code ?? out;
    return d.feed('Enter', t + gap).code ?? out;
  };
  it('detects a fast scanner burst ending with Enter', () => {
    expect(feedAll(new ScannerDetector(), '4791234567890', 8)).toBe('4791234567890');
  });
  it('ignores human typing', () => {
    expect(feedAll(new ScannerDetector(), '4791234567890', 120)).toBeNull();
  });
  it('ignores very short bursts', () => {
    expect(feedAll(new ScannerDetector(), '12', 5)).toBeNull();
  });
});
