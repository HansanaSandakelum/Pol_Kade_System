import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Discount, ID, Money, Quote, SaleLineInput } from '@renderer/types/api';
import { lineAmount } from '@renderer/lib/money';

export interface CartLine {
  lineId: string;
  productId: ID | null;
  name: string;
  sku: string | null;
  unit: string | null;
  soldByWeight: boolean;
  qty: number;
  /** current list price (cents) from the product cache */
  listPrice: Money;
  mrp: Money | null;
  /** manual price override (cents) */
  priceOverride: Money | null;
  /** price-embedded scale barcode: fixed line amount */
  linePrice: Money | null;
  discount: Discount | null;
  barcode: string | null;
  note: string | null;
  misc: boolean;
  creditAllowed: boolean;
  imageUrl: string | null;
}

export interface CartCustomer {
  id: ID;
  name: string;
  phone: string | null;
  isWalkIn: boolean;
}

interface CartState {
  lines: CartLine[];
  customer: CartCustomer | null;
  cartDiscount: Discount | null;
  selectedLineId: string | null;
  mergeRepeats: boolean;
  /** server-priced totals for the current cart (refreshed via /sales/quote) */
  quote: Quote | null;
  quoteKey: string | null;
  addLine(l: Omit<CartLine, 'lineId' | 'priceOverride' | 'discount' | 'note'> & Partial<Pick<CartLine, 'priceOverride' | 'discount' | 'note'>>): void;
  updateLine(lineId: string, patch: Partial<CartLine>): void;
  removeLine(lineId: string): void;
  changeQty(lineId: string, delta: number): void;
  select(lineId: string | null): void;
  moveSelection(dir: 1 | -1): void;
  setCustomer(c: CartCustomer | null): void;
  setCartDiscount(d: Discount | null): void;
  setQuote(key: string, q: Quote | null): void;
  setMerge(v: boolean): void;
  clear(): void;
  load(state: Pick<CartState, 'lines' | 'customer' | 'cartDiscount'>): void;
}

const newId = () => crypto.randomUUID();

export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      lines: [],
      customer: null,
      cartDiscount: null,
      selectedLineId: null,
      mergeRepeats: true,
      quote: null,
      quoteKey: null,
      addLine: (l) => {
        const s = get();
        if (s.mergeRepeats && !l.soldByWeight && !l.misc && l.linePrice === null) {
          const existing = s.lines.find((x) => x.productId === l.productId && x.productId && x.priceOverride === null && x.discount === null && x.linePrice === null && !x.soldByWeight);
          if (existing) {
            set({ lines: s.lines.map((x) => (x.lineId === existing.lineId ? { ...x, qty: round3(x.qty + l.qty) } : x)), selectedLineId: existing.lineId });
            return;
          }
        }
        const line: CartLine = { priceOverride: null, discount: null, note: null, ...l, lineId: newId() };
        set({ lines: [...s.lines, line], selectedLineId: line.lineId });
      },
      updateLine: (lineId, patch) => set({ lines: get().lines.map((x) => (x.lineId === lineId ? { ...x, ...patch } : x)) }),
      removeLine: (lineId) => {
        const lines = get().lines;
        const idx = lines.findIndex((x) => x.lineId === lineId);
        const next = lines.filter((x) => x.lineId !== lineId);
        set({ lines: next, selectedLineId: next[Math.min(idx, next.length - 1)]?.lineId ?? null });
      },
      changeQty: (lineId, delta) => {
        const line = get().lines.find((x) => x.lineId === lineId);
        if (!line || line.linePrice !== null) return;
        const q = round3(line.qty + delta);
        if (q <= 0) return get().removeLine(lineId);
        get().updateLine(lineId, { qty: q });
      },
      select: (lineId) => set({ selectedLineId: lineId }),
      moveSelection: (dir) => {
        const { lines, selectedLineId } = get();
        if (!lines.length) return;
        const i = lines.findIndex((x) => x.lineId === selectedLineId);
        const next = i < 0 ? (dir > 0 ? 0 : lines.length - 1) : Math.max(0, Math.min(lines.length - 1, i + dir));
        set({ selectedLineId: lines[next].lineId });
      },
      setCustomer: (c) => set({ customer: c }),
      setCartDiscount: (d) => set({ cartDiscount: d }),
      setQuote: (key, q) => set({ quote: q, quoteKey: key }),
      setMerge: (v) => set({ mergeRepeats: v }),
      clear: () => set({ lines: [], customer: null, cartDiscount: null, selectedLineId: null, quote: null, quoteKey: null }),
      load: (st) => set({ ...st, selectedLineId: st.lines[0]?.lineId ?? null, quote: null, quoteKey: null }),
    }),
    {
      // The current cart survives crashes and restarts.
      name: 'gpos.cart',
      partialize: (s) => ({ lines: s.lines, customer: s.customer, cartDiscount: s.cartDiscount, mergeRepeats: s.mergeRepeats }),
    },
  ),
);

export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** API line payload for /sales/quote and /sales. */
export function toSaleLines(lines: CartLine[]): SaleLineInput[] {
  return lines.map((l) => {
    const out: SaleLineInput = { qty: round3(l.qty) };
    if (l.misc) out.misc = { name: l.name, price: l.priceOverride ?? l.listPrice };
    else out.productId = l.productId!;
    if (!l.misc && l.priceOverride !== null) out.unitPrice = l.priceOverride;
    if (l.linePrice !== null) out.linePrice = l.linePrice;
    if (l.discount) out.discount = l.discount;
    if (l.barcode) out.barcode = l.barcode;
    if (l.note) out.note = l.note;
    return out;
  });
}

/** Instant local estimate shown before the server quote arrives (no promotions/tax). */
export function estimateLine(l: CartLine): Money {
  const gross = l.linePrice ?? lineAmount(l.priceOverride ?? l.listPrice, l.qty);
  if (!l.discount) return gross;
  const d = l.discount.type === 'percent' ? Math.round((gross * l.discount.value) / 100) : l.discount.value;
  return Math.max(0, gross - Math.min(d, gross));
}

export function cartKey(lines: CartLine[], customerId: string | null, cartDiscount: Discount | null, methods: string[] = []) {
  return JSON.stringify([toSaleLines(lines), customerId, cartDiscount, methods]);
}
