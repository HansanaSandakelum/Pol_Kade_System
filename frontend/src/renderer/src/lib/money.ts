/** Money is always integer cents (minor units). Formatting is for display only. */
export type Money = number;

export interface MoneyFormat {
  symbol: string;
  decimals: number;
  thousands: string;
}

let fmt: MoneyFormat = { symbol: 'Rs.', decimals: 2, thousands: ',' };
export const setMoneyFormat = (f: Partial<MoneyFormat>) => (fmt = { ...fmt, ...f });
export const getMoneyFormat = () => fmt;

/** 125050 → "Rs.1,250.50" */
export function formatMoney(cents: Money | null | undefined, opts: { symbol?: boolean; sign?: boolean } = {}): string {
  const v = Math.round(cents ?? 0);
  const neg = v < 0;
  const abs = Math.abs(v);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const wholeStr = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, fmt.thousands);
  const num = fmt.decimals > 0 ? `${wholeStr}.${String(frac).padStart(2, '0').slice(0, fmt.decimals)}` : wholeStr;
  const sym = opts.symbol === false ? '' : fmt.symbol;
  const sign = neg ? '-' : opts.sign && v > 0 ? '+' : '';
  return `${sign}${sym}${num}`;
}

/** "1,250.5" / "1250.50" → 125050. Returns null for invalid input. */
export function parseMoney(input: string | number | null | undefined): Money | null {
  if (input === null || input === undefined) return null;
  const s = String(input).replace(/[^0-9.-]/g, '');
  if (s === '' || s === '-' || s === '.') return null;
  if (!/^-?\d*(\.\d{0,2})?$/.test(s)) return null;
  const [w, f = ''] = s.replace('-', '').split('.');
  const cents = Number(w || '0') * 100 + Number((f + '00').slice(0, 2));
  return s.startsWith('-') ? -cents : cents;
}

/** cents → plain rupee number for inputs (12345 → 123.45) */
export const toRupees = (cents: Money) => Math.round(cents) / 100;

/** half-up rounding of price × qty (qty up to 3 decimals) without float drift */
export function lineAmount(unitCents: Money, qty: number): Money {
  const qtyMilli = Math.round(qty * 1000);
  const v = unitCents * qtyMilli;
  return v >= 0 ? Math.floor((v + 500) / 1000) : -Math.floor((-v + 500) / 1000);
}

/** Split `total` proportionally by weights; the last share takes the remainder (sum is exact). */
export function allocate(total: Money, weights: Money[]): Money[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((a, b) => a + b, 0);
  let used = 0;
  return weights.map((w, i) => {
    if (i === weights.length - 1) return total - used;
    const share = sum === 0 ? Math.round(total / weights.length) : Math.round((total * w) / sum);
    used += share;
    return share;
  });
}

/** Quick-tender suggestions: exact, then the next round amounts in notes. */
export function quickTenders(due: Money): Money[] {
  if (due <= 0) return [];
  const out = new Set<Money>([due]);
  for (const note of [10000, 50000, 100000, 500000]) {
    const up = Math.ceil(due / note) * note;
    if (up > due) out.add(up);
  }
  return [...out].sort((a, b) => a - b).slice(0, 5);
}
