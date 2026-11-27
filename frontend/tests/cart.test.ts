import { beforeEach, describe, expect, it } from 'vitest';
import { cartKey, estimateLine, toSaleLines, useCartStore, type CartLine } from '@renderer/stores/cartStore';

const base = { sku: 'S1', unit: 'pcs', soldByWeight: false, mrp: null, linePrice: null, barcode: null, misc: false, creditAllowed: true, imageUrl: null };

describe('cart store', () => {
  beforeEach(() => useCartStore.getState().clear());

  it('merges repeated scans of the same product', () => {
    const s = useCartStore.getState();
    s.addLine({ ...base, productId: 'p1', name: 'Tea', qty: 1, listPrice: 34000 });
    s.addLine({ ...base, productId: 'p1', name: 'Tea', qty: 1, listPrice: 34000 });
    s.addLine({ ...base, productId: 'p1', name: 'Tea', qty: 12, listPrice: 34000 }); // pack barcode
    const lines = useCartStore.getState().lines;
    expect(lines).toHaveLength(1);
    expect(lines[0].qty).toBe(14);
  });

  it('keeps weighed items and scale-label items as separate lines', () => {
    const s = useCartStore.getState();
    s.addLine({ ...base, productId: 'veg', name: 'Carrot', soldByWeight: true, unit: 'kg', qty: 0.5, listPrice: 32000 });
    s.addLine({ ...base, productId: 'veg', name: 'Carrot', soldByWeight: true, unit: 'kg', qty: 0.75, listPrice: 32000 });
    expect(useCartStore.getState().lines).toHaveLength(2);
  });

  it('does not merge when merging is switched off', () => {
    const s = useCartStore.getState();
    s.setMerge(false);
    s.addLine({ ...base, productId: 'p1', name: 'Tea', qty: 1, listPrice: 100 });
    s.addLine({ ...base, productId: 'p1', name: 'Tea', qty: 1, listPrice: 100 });
    expect(useCartStore.getState().lines).toHaveLength(2);
    s.setMerge(true);
  });

  it('qty changes and removal', () => {
    const s = useCartStore.getState();
    s.addLine({ ...base, productId: 'p1', name: 'Tea', qty: 2, listPrice: 100 });
    const id = useCartStore.getState().lines[0].lineId;
    s.changeQty(id, -1);
    expect(useCartStore.getState().lines[0].qty).toBe(1);
    s.changeQty(id, -1);
    expect(useCartStore.getState().lines).toHaveLength(0);
  });

  it('builds API lines: misc items, overrides, scale label prices, discounts', () => {
    const lines: CartLine[] = [
      { ...base, lineId: 'a', productId: 'p1', name: 'Tea', qty: 2, listPrice: 100, priceOverride: 90, discount: { type: 'percent', value: 5 }, note: 'gift' },
      { ...base, lineId: 'b', productId: null, name: 'Bag', misc: true, qty: 1, listPrice: 2500, priceOverride: null, discount: null, note: null },
      { ...base, lineId: 'c', productId: 'veg', name: 'Carrot', soldByWeight: true, qty: 1.2345, listPrice: 32000, linePrice: 39500, priceOverride: null, discount: null, note: null, barcode: '2000123039503' },
    ];
    expect(toSaleLines(lines)).toEqual([
      { qty: 2, productId: 'p1', unitPrice: 90, discount: { type: 'percent', value: 5 }, note: 'gift' },
      { qty: 1, misc: { name: 'Bag', price: 2500 } },
      { qty: 1.235, productId: 'veg', linePrice: 39500, barcode: '2000123039503' },
    ]);
  });

  it('local estimate applies overrides and line discounts', () => {
    const l = { ...base, lineId: 'a', productId: 'p1', name: 'Tea', qty: 3, listPrice: 1000, priceOverride: null, discount: { type: 'amount' as const, value: 500 }, note: null };
    expect(estimateLine(l)).toBe(2500);
    expect(estimateLine({ ...l, discount: { type: 'percent', value: 10 } })).toBe(2700);
    expect(estimateLine({ ...l, discount: null, linePrice: 1234 })).toBe(1234);
  });

  it('quote key changes when anything that affects the price changes', () => {
    const l = [{ ...base, lineId: 'a', productId: 'p1', name: 'Tea', qty: 1, listPrice: 100, priceOverride: null, discount: null, note: null }];
    expect(cartKey(l, null, null)).not.toBe(cartKey(l, 'cust', null));
    expect(cartKey(l, null, null)).not.toBe(cartKey(l, null, { type: 'percent', value: 5 }));
  });
});
