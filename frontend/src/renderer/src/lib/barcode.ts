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

export function ean13CheckDigit(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

export const isValidEan13 = (code: string) => /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === code[12];

export interface ScaleParse {
  plu: string;
  valueType: 'weight' | 'price';
  weight?: number;
  priceCents?: number;
}

/** Same layout rules as the backend (0-based positions; default "PP IIIII VVVVV C"). */
export function parseScaleBarcode(code: string, cfg: ScaleBarcodeConfig): ScaleParse | null {
  if (!cfg.enabled || !/^\d{13}$/.test(code) || !cfg.prefixes.some((p) => code.startsWith(p)) || !isValidEan13(code)) return null;
  const plu = code.slice(cfg.pluStart, cfg.pluStart + cfg.pluLength);
  const raw = Number(code.slice(cfg.valueStart, cfg.valueStart + cfg.valueLength));
  if (cfg.valueType === 'weight') return { plu, valueType: 'weight', weight: Math.round((raw / cfg.weightDivisor) * 1000) / 1000 };
  return { plu, valueType: 'price', priceCents: Math.round((raw / cfg.priceDivisor) * 100) };
}

export const pluVariants = (plu: string) => Array.from(new Set([plu, plu.replace(/^0+(?=\d)/, '')]));

/** Internal EAN-13 for products without a barcode: prefix 200 (in-store) + 9 digits + check. */
export function internalEan13(seq: number): string {
  const first12 = `200${String(seq % 1_000_000_000).padStart(9, '0')}`;
  return first12 + ean13CheckDigit(first12);
}
