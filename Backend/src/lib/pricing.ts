/**
 * Pricing engine — the server is authoritative. Pure: no I/O, fully unit tested.
 *
 * Order per line:
 *   base price (wholesale for wholesale groups, else selling; or an authorised price override)
 *   → promotion (highest priority applicable; buy-X-get-Y / multi-buy computed across qty)
 *   → customer-group discount
 *   → manual line discount
 *   → cart discount, allocated proportionally by net amount (last line takes the remainder)
 *   → tax (only when enabled; inclusive or exclusive; rounded per line)
 * Then a rounding adjustment on the grand total (nearest N cents) when configured.
 */
import Decimal from 'decimal.js';
import { allocateProportional, applyBp, decToCents, divRoundHalfUp, minBig, mulQty, percentToBp, roundToNearest } from './money';

export type DiscountInput = { type: 'percent'; value: number } | { type: 'amount'; value: number };

export interface PromotionRule {
  id: string;
  type: 'percent' | 'amount' | 'buy_x_get_y' | 'multi_buy';
  /** percent → basis points; amount → cents off per unit */
  value: bigint;
  buyQty: number | null;
  getQty: number | null;
  bundleQty: number | null;
  bundlePrice: bigint | null;
  priority: number;
  productIds: string[];
  categoryIds: string[];
}

export interface PricingLineInput {
  key: number;
  productId: string | null;
  categoryId: string | null;
  name: string;
  qty: Decimal;
  sellingPrice: bigint;
  wholesalePrice: bigint | null;
  /** authorised unit price override (cents) */
  priceOverride?: bigint | null;
  /** price-embedded scale barcode: gross amount of the line is exactly this */
  linePrice?: bigint | null;
  discount?: DiscountInput | null;
  taxRateBp: number;
  creditAllowed: boolean;
}

export interface PricingSettings {
  taxEnabled: boolean;
  pricesIncludeTax: boolean;
  roundingEnabled: boolean;
  roundingNearestCents: number;
  roundingCashOnly: boolean;
}

export interface PricingInput {
  lines: PricingLineInput[];
  priceType: 'retail' | 'wholesale';
  groupDiscountBp: number;
  cartDiscount?: DiscountInput | null;
  promotions: PromotionRule[];
  settings: PricingSettings;
  /** payment methods present — decides whether cash rounding applies */
  paymentMethods: string[];
}

export interface PricedLine {
  key: number;
  productId: string | null;
  name: string;
  qty: Decimal;
  originalPrice: bigint;
  unitPrice: bigint;
  priceOverridden: boolean;
  gross: bigint;
  promoDiscount: bigint;
  promotionId: string | null;
  lineDiscount: bigint;
  cartDiscountAlloc: bigint;
  net: bigint;
  taxRateBp: number;
  taxAmount: bigint;
  lineTotal: bigint;
  creditAllowed: boolean;
}

export interface PricingResult {
  lines: PricedLine[];
  subtotal: bigint;
  promoDiscountTotal: bigint;
  lineDiscountTotal: bigint;
  cartDiscountTotal: bigint;
  taxTotal: bigint;
  rounding: bigint;
  total: bigint;
  /** sum of line totals that may be paid on credit (before rounding) */
  creditAllowedTotal: bigint;
  /** largest manual discount as a % of the post-promotion amount (line or cart) */
  maxManualDiscountPct: number;
  hasManualDiscount: boolean;
  hasPriceOverride: boolean;
}

function discountAmount(base: bigint, d: DiscountInput | null | undefined): bigint {
  if (!d || base <= 0n) return 0n;
  if (d.type === 'percent') {
    const bp = percentToBp(Math.max(0, Math.min(100, d.value)));
    return minBig(applyBp(base, bp), base);
  }
  const amt = BigInt(Math.max(0, Math.round(d.value)));
  return minBig(amt, base);
}

function promoApplies(p: PromotionRule, line: PricingLineInput) {
  return (
    (line.productId !== null && p.productIds.includes(line.productId)) ||
    (line.categoryId !== null && p.categoryIds.includes(line.categoryId))
  );
}

/** Discount (cents) a promotion gives on one line. */
export function promotionDiscount(p: PromotionRule, unitPrice: bigint, qty: Decimal, gross: bigint): bigint {
  switch (p.type) {
    case 'percent':
      return minBig(applyBp(gross, p.value), gross);
    case 'amount':
      return minBig(mulQty(p.value, qty), gross);
    case 'buy_x_get_y': {
      const buy = p.buyQty ?? 0;
      const get = p.getQty ?? 0;
      if (buy <= 0 || get <= 0) return 0n;
      const groups = qty.div(buy + get).floor();
      const free = groups.mul(get);
      return minBig(mulQty(unitPrice, free), gross);
    }
    case 'multi_buy': {
      const n = p.bundleQty ?? 0;
      if (n <= 0 || p.bundlePrice === null) return 0n;
      const bundles = qty.div(n).floor();
      const perBundleSaving = unitPrice * BigInt(n) - p.bundlePrice;
      if (perBundleSaving <= 0n) return 0n;
      return minBig(decToCents(bundles.mul(perBundleSaving.toString())), gross);
    }
  }
}

export function priceCart(input: PricingInput): PricingResult {
  const { settings } = input;
  let hasPriceOverride = false;
  let maxManualDiscountPct = 0;
  let hasManualDiscount = false;

  // 1–4: per-line base price, promotion, group discount, manual line discount
  const stage = input.lines.map((l) => {
    const base =
      input.priceType === 'wholesale' && l.wholesalePrice !== null && l.wholesalePrice !== undefined
        ? l.wholesalePrice
        : l.sellingPrice;
    const overridden = l.priceOverride !== null && l.priceOverride !== undefined && l.priceOverride !== base;
    if (overridden) hasPriceOverride = true;
    const unitPrice = overridden ? (l.priceOverride as bigint) : base;
    const gross = l.linePrice !== null && l.linePrice !== undefined ? l.linePrice : mulQty(unitPrice, l.qty);

    let promoDiscount = 0n;
    let promotionId: string | null = null;
    if (!overridden) {
      const candidates = input.promotions
        .filter((p) => promoApplies(p, l))
        .map((p) => ({ p, d: promotionDiscount(p, unitPrice, l.qty, gross) }))
        .filter((c) => c.d > 0n)
        .sort((a, b) => b.p.priority - a.p.priority || (b.d > a.d ? 1 : b.d < a.d ? -1 : 0));
      if (candidates.length > 0) {
        promoDiscount = candidates[0].d;
        promotionId = candidates[0].p.id;
      }
      if (input.groupDiscountBp > 0) promoDiscount += applyBp(gross - promoDiscount, input.groupDiscountBp);
    }
    const afterPromo = gross - promoDiscount;
    const lineDiscount = discountAmount(afterPromo, l.discount);
    if (lineDiscount > 0n) {
      hasManualDiscount = true;
      if (afterPromo > 0n) maxManualDiscountPct = Math.max(maxManualDiscountPct, Number((lineDiscount * 10000n) / afterPromo) / 100);
    }
    return { l, unitPrice, overridden, gross, promoDiscount, promotionId, lineDiscount, afterLine: afterPromo - lineDiscount };
  });

  // 5: cart discount allocated proportionally by net
  const netBeforeCart = stage.reduce((a, s) => a + s.afterLine, 0n);
  const cartDiscountTotal = discountAmount(netBeforeCart, input.cartDiscount);
  if (cartDiscountTotal > 0n) {
    hasManualDiscount = true;
    if (netBeforeCart > 0n) {
      // effective overall manual discount vs post-promotion total
      const afterPromoTotal = stage.reduce((a, s) => a + (s.gross - s.promoDiscount), 0n);
      const manual = stage.reduce((a, s) => a + s.lineDiscount, 0n) + cartDiscountTotal;
      maxManualDiscountPct = Math.max(maxManualDiscountPct, Number((manual * 10000n) / afterPromoTotal) / 100);
    }
  }
  const allocs = allocateProportional(
    cartDiscountTotal,
    stage.map((s) => s.afterLine),
  );

  // 6: tax per line
  const lines: PricedLine[] = stage.map((s, i) => {
    const cartDiscountAlloc = allocs[i] ?? 0n;
    const net = s.afterLine - cartDiscountAlloc;
    const rate = settings.taxEnabled ? s.l.taxRateBp : 0;
    let taxAmount = 0n;
    let lineTotal = net;
    if (rate > 0) {
      if (settings.pricesIncludeTax) {
        taxAmount = divRoundHalfUp(net * BigInt(rate), 10000n + BigInt(rate));
      } else {
        taxAmount = applyBp(net, rate);
        lineTotal = net + taxAmount;
      }
    }
    return {
      key: s.l.key,
      productId: s.l.productId,
      name: s.l.name,
      qty: s.l.qty,
      originalPrice: s.l.sellingPrice,
      unitPrice: s.unitPrice,
      priceOverridden: s.overridden,
      gross: s.gross,
      promoDiscount: s.promoDiscount,
      promotionId: s.promotionId,
      lineDiscount: s.lineDiscount,
      cartDiscountAlloc,
      net,
      taxRateBp: rate,
      taxAmount,
      lineTotal,
      creditAllowed: s.l.creditAllowed,
    };
  });

  const sum = (f: (l: PricedLine) => bigint) => lines.reduce((a, l) => a + f(l), 0n);
  const preRounding = sum((l) => l.lineTotal);

  // 7: rounding
  let rounding = 0n;
  const hasCash = input.paymentMethods.length === 0 || input.paymentMethods.includes('cash');
  if (settings.roundingEnabled && settings.roundingNearestCents > 1 && (!settings.roundingCashOnly || hasCash)) {
    rounding = roundToNearest(preRounding, BigInt(settings.roundingNearestCents)) - preRounding;
  }

  return {
    lines,
    subtotal: sum((l) => l.gross),
    promoDiscountTotal: sum((l) => l.promoDiscount),
    lineDiscountTotal: sum((l) => l.lineDiscount),
    cartDiscountTotal,
    taxTotal: sum((l) => l.taxAmount),
    rounding,
    total: preRounding + rounding,
    creditAllowedTotal: lines.filter((l) => l.creditAllowed).reduce((a, l) => a + l.lineTotal, 0n),
    maxManualDiscountPct,
    hasManualDiscount,
    hasPriceOverride,
  };
}
