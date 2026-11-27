export interface ScaleBarcodeConfig {
  enabled: boolean;
  prefixes: string[];
  pluStart: number;
  pluLength: number;
  valueStart: number;
  valueLength: number;
  valueType: 'weight' | 'price';
  weightDivisor: number;
  priceDivisor: number;
}

function ean13Sum(first12: string) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return sum;
}

export function ean13CheckDigit(first12: string): string {
  return String((10 - (ean13Sum(first12) % 10)) % 10);
}

/** Validate the EAN-13 check digit. */
export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  return ean13CheckDigit(code.slice(0, 12)) === code[12];
}

export interface ParsedScaleBarcode {
  plu: string;
  rawValue: number;
  valueType: 'weight' | 'price';
  /** kg (or the product's base unit) when valueType = weight */
  weight?: number;
  /** cents when valueType = price */
  priceCents?: number;
}

/**
 * Parse an in-store scale EAN-13 barcode (positions are 0-based).
 * Default layout "PP IIIII VVVVV C": prefix 20–29, PLU at 2..6, value at 7..11, check digit.
 * Returns null when the code is not a valid scale code.
 */
export function parseScaleBarcode(code: string, cfg: ScaleBarcodeConfig): ParsedScaleBarcode | null {
  if (!cfg.enabled || !/^\d{13}$/.test(code)) return null;
  if (!cfg.prefixes.some((p) => code.startsWith(p))) return null;
  if (!isValidEan13(code)) return null;
  const plu = code.slice(cfg.pluStart, cfg.pluStart + cfg.pluLength);
  const rawValue = Number(code.slice(cfg.valueStart, cfg.valueStart + cfg.valueLength));
  if (cfg.valueType === 'weight') {
    return { plu, rawValue, valueType: 'weight', weight: rawValue / cfg.weightDivisor };
  }
  // priceDivisor converts the embedded value to rupees; × 100 → cents
  const priceCents = Math.round((rawValue / cfg.priceDivisor) * 100);
  return { plu, rawValue, valueType: 'price', priceCents };
}

/** PLU "00123" should match a product plu_code of "00123" or "123". */
export const pluVariants = (plu: string) => Array.from(new Set([plu, plu.replace(/^0+(?=\d)/, '')]));
