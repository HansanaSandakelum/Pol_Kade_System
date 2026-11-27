import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { priceCart, type PricingInput, type PricingLineInput, type PromotionRule } from './pricing';

const settings = { taxEnabled: false, pricesIncludeTax: true, roundingEnabled: false, roundingNearestCents: 100, roundingCashOnly: true };
const line = (o: Partial<PricingLineInput> = {}): PricingLineInput => ({
  key: 0,
  productId: 'p1',
  categoryId: 'c1',
  name: 'Item',
  qty: new Decimal(1),
  sellingPrice: 10000n,
  wholesalePrice: 9000n,
  taxRateBp: 1800,
  creditAllowed: true,
  ...o,
});
const input = (o: Partial<PricingInput> = {}): PricingInput => ({
  lines: [line()],
  priceType: 'retail',
  groupDiscountBp: 0,
  promotions: [],
  settings,
  paymentMethods: ['cash'],
  ...o,
});
const promo = (o: Partial<PromotionRule>): PromotionRule => ({
  id: 'pr',
  type: 'percent',
  value: 1000n,
  buyQty: null,
  getQty: null,
  bundleQty: null,
  bundlePrice: null,
  priority: 0,
  productIds: ['p1'],
  categoryIds: [],
  ...o,
});

describe('pricing engine', () => {
  it('prices a simple cart; tax disabled → 0', () => {
    const r = priceCart(input({ lines: [line({ qty: new Decimal(3) })] }));
    expect(r.subtotal).toBe(30000n);
    expect(r.taxTotal).toBe(0n);
    expect(r.total).toBe(30000n);
  });

  it('uses wholesale price for wholesale groups', () => {
    expect(priceCart(input({ priceType: 'wholesale' })).total).toBe(9000n);
  });

  it('applies a price override and skips promotions', () => {
    const r = priceCart(input({ lines: [line({ priceOverride: 8000n })], promotions: [promo({})] }));
    expect(r.hasPriceOverride).toBe(true);
    expect(r.promoDiscountTotal).toBe(0n);
    expect(r.total).toBe(8000n);
  });

  it('percent and amount promotions; highest priority wins', () => {
    const r = priceCart(input({ promotions: [promo({ value: 1000n, priority: 1 }), promo({ id: 'b', type: 'amount', value: 3000n, priority: 5 })] }));
    expect(r.lines[0].promotionId).toBe('b');
    expect(r.total).toBe(7000n);
  });

  it('buy X get Y across qty', () => {
    const r = priceCart(input({ lines: [line({ qty: new Decimal(7) })], promotions: [promo({ type: 'buy_x_get_y', buyQty: 2, getQty: 1 })] }));
    // 7 units → 2 groups of 3 → 2 free
    expect(r.promoDiscountTotal).toBe(20000n);
    expect(r.total).toBe(50000n);
  });

  it('multi-buy bundle price', () => {
    const r = priceCart(input({ lines: [line({ qty: new Decimal(5) })], promotions: [promo({ type: 'multi_buy', bundleQty: 2, bundlePrice: 15000n })] }));
    // 2 bundles save 5000 each
    expect(r.promoDiscountTotal).toBe(10000n);
    expect(r.total).toBe(40000n);
  });

  it('category promotion targets', () => {
    const r = priceCart(input({ promotions: [promo({ productIds: [], categoryIds: ['c1'] })] }));
    expect(r.total).toBe(9000n);
  });

  it('line discount then cart discount allocated proportionally — sums exactly', () => {
    const lines = [line({ key: 0, sellingPrice: 3333n }), line({ key: 1, productId: 'p2', sellingPrice: 3333n }), line({ key: 2, productId: 'p3', sellingPrice: 3334n, discount: { type: 'amount', value: 100 } })];
    const r = priceCart(input({ lines, cartDiscount: { type: 'amount', value: 1001 } }));
    const allocSum = r.lines.reduce((a, l) => a + l.cartDiscountAlloc, 0n);
    expect(allocSum).toBe(1001n);
    expect(r.lineDiscountTotal).toBe(100n);
    expect(r.total).toBe(10000n - 100n - 1001n);
    expect(r.hasManualDiscount).toBe(true);
    expect(r.maxManualDiscountPct).toBeCloseTo(11.01, 1);
  });

  it('percent cart discount', () => {
    const r = priceCart(input({ lines: [line({ qty: new Decimal(2) })], cartDiscount: { type: 'percent', value: 10 } }));
    expect(r.cartDiscountTotal).toBe(2000n);
    expect(r.maxManualDiscountPct).toBe(10);
  });

  it('inclusive tax: total unchanged, tax extracted', () => {
    const r = priceCart(input({ lines: [line({ sellingPrice: 11800n })], settings: { ...settings, taxEnabled: true } }));
    expect(r.taxTotal).toBe(1800n);
    expect(r.total).toBe(11800n);
  });

  it('exclusive tax: added on top, per line rounding', () => {
    const r = priceCart(input({ lines: [line({ sellingPrice: 999n }), line({ key: 1, productId: 'p2', sellingPrice: 999n })], settings: { ...settings, taxEnabled: true, pricesIncludeTax: false } }));
    expect(r.lines[0].taxAmount).toBe(180n); // 179.82 → 180
    expect(r.taxTotal).toBe(360n);
    expect(r.total).toBe(1998n + 360n);
  });

  it('cash rounding only when cash is used', () => {
    const s = { ...settings, roundingEnabled: true, roundingNearestCents: 100 };
    const lines = [line({ sellingPrice: 12345n })];
    expect(priceCart(input({ lines, settings: s, paymentMethods: ['cash'] })).rounding).toBe(-45n);
    expect(priceCart(input({ lines, settings: s, paymentMethods: ['card'] })).rounding).toBe(0n);
    expect(priceCart(input({ lines, settings: { ...s, roundingCashOnly: false }, paymentMethods: ['card'] })).total).toBe(12300n);
  });

  it('price-embedded scale line uses the label price', () => {
    const r = priceCart(input({ lines: [line({ qty: new Decimal('1.235'), linePrice: 30900n })] }));
    expect(r.total).toBe(30900n);
  });

  it('credit-allowed total excludes restricted lines', () => {
    const r = priceCart(input({ lines: [line(), line({ key: 1, productId: 'p2', creditAllowed: false })] }));
    expect(r.creditAllowedTotal).toBe(10000n);
  });

  it('customer group discount', () => {
    expect(priceCart(input({ groupDiscountBp: 500 })).total).toBe(9500n);
  });
});
