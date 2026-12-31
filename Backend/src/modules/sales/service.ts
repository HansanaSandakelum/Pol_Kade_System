import { Prisma } from '@prisma/client';
import { prisma, withTx, type Db } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { addDays, businessDate, dateOnly, ymdOf } from '../../lib/dates';
import { dec, Decimal, q3, qstr } from '../../lib/decimal';
import { AppError, notFound, validation } from '../../lib/errors';
import { lockCreditAccount, lockGiftCards, lockStockLevels } from '../../lib/locks';
import { Approvals } from '../../lib/override';
import { priceCart, type PricingResult } from '../../lib/pricing';
import { formatReceiptNo, nextReceiptSeq } from '../../lib/sequences';
import type { Actor } from '../../middleware/auth';
import { deductStock } from '../inventory/stock';
import { activePromotions } from '../promotions/routes';
import { getSettings } from '../settings/service';
import type { Settings } from '../settings/schemas';
import type { CreateSaleInput, PaymentIn, QuoteInput, SaleLineIn } from './schemas';
import { creditSnapshot, ensureCreditAccount } from '../credit/service';

const NON_CASH_METHODS = new Set(['card', 'credit', 'qr', 'bank', 'gift_card', 'store_credit', 'loyalty']);

export async function walkInCustomer(db: Db = prisma) {
  const c = await db.customer.findFirst({ where: { isWalkInDefault: true } });
  if (!c) throw new AppError('INTERNAL', 'Walk-in customer is missing — run the seed');
  return c;
}

async function loadCustomer(db: Db, customerId: string | null | undefined) {
  if (!customerId) return null;
  const c = await db.customer.findFirst({ where: { id: customerId, deletedAt: null }, include: { group: true } });
  if (!c) throw notFound('Customer');
  return c;
}

type LoadedProduct = Prisma.ProductGetPayload<{ include: { category: true; taxClass: true; unit: true } }>;

/** Load products + run the pricing engine (shared by quote and create). */
async function priceRequest(
  db: Db,
  settings: Settings,
  input: { lines: SaleLineIn[]; cartDiscount?: QuoteInput['cartDiscount']; customerId?: string | null },
  paymentMethods: string[],
) {
  const customer = await loadCustomer(db, input.customerId);
  const ids = Array.from(new Set(input.lines.filter((l) => l.productId).map((l) => l.productId!)));
  const products = await db.product.findMany({ where: { id: { in: ids } }, include: { category: true, taxClass: true, unit: true } });
  const byId = new Map<string, LoadedProduct>(products.map((p) => [p.id, p]));
  const issues: { path: string; message: string }[] = [];

  const lines = input.lines.map((l, i) => {
    if (l.misc) {
      return {
        key: i,
        productId: null,
        categoryId: null,
        name: l.misc.name,
        qty: q3(l.qty),
        sellingPrice: BigInt(l.misc.price),
        wholesalePrice: null,
        priceOverride: null,
        linePrice: null,
        discount: l.discount ?? null,
        taxRateBp: 0,
        creditAllowed: true,
      };
    }
    const p = byId.get(l.productId!);
    if (!p || p.deletedAt || !p.active) {
      issues.push({ path: `lines.${i}.productId`, message: 'Product not found or inactive' });
      return null;
    }
    const decimals = p.soldByWeight ? 3 : (p.unit?.decimals ?? 0);
    if (!q3(l.qty).eq(q3(l.qty).toDecimalPlaces(decimals))) issues.push({ path: `lines.${i}.qty`, message: `${p.name} allows ${decimals} decimals` });
    return {
      key: i,
      productId: p.id,
      categoryId: p.categoryId,
      name: p.name,
      qty: q3(l.qty),
      sellingPrice: p.sellingPrice,
      wholesalePrice: p.wholesalePrice,
      priceOverride: l.unitPrice !== undefined ? BigInt(l.unitPrice) : null,
      linePrice: l.linePrice !== undefined ? BigInt(l.linePrice) : null,
      discount: l.discount ?? null,
      taxRateBp: p.taxClass?.rateBp ?? 0,
      creditAllowed: p.creditAllowed && (p.category?.creditAllowed ?? true),
    };
  });
  if (issues.length) throw validation('Invalid sale lines', issues);

  const pricing = priceCart({
    lines: lines as NonNullable<(typeof lines)[number]>[],
    priceType: customer?.group?.priceType ?? 'retail',
    groupDiscountBp: customer?.group?.discountBp ?? 0,
    cartDiscount: input.cartDiscount ?? null,
    promotions: await activePromotions(db),
    settings: {
      taxEnabled: settings.tax.enabled,
      pricesIncludeTax: settings.tax.pricesIncludeTax,
      roundingEnabled: settings.rounding.enabled,
      roundingNearestCents: settings.rounding.nearestCents,
      roundingCashOnly: settings.rounding.cashOnly,
    },
    paymentMethods,
  });
  return { pricing, customer, byId };
}

/** Permissions this cart needs (discounts, overrides, misc items). */
function requiredPermissions(pricing: PricingResult, lines: SaleLineIn[], settings: Settings, paymentMethods: string[]) {
  const req: string[] = [];
  if (pricing.hasManualDiscount) {
    req.push('sale.discount.basic');
    if (pricing.maxManualDiscountPct > settings.discounts.cashierMaxPercent) req.push('sale.discount.high');
  }
  if (pricing.hasPriceOverride) req.push('sale.price_override');
  if (lines.some((l) => l.misc)) req.push('sale.misc_item');
  if (paymentMethods.includes('credit')) req.push('credit.give');
  return req;
}

export function totalsOf(p: PricingResult) {
  return {
    subtotal: p.subtotal,
    promoDiscountTotal: p.promoDiscountTotal,
    lineDiscountTotal: p.lineDiscountTotal,
    cartDiscountTotal: p.cartDiscountTotal,
    taxTotal: p.taxTotal,
    rounding: p.rounding,
    total: p.total,
    creditAllowedTotal: p.creditAllowedTotal,
  };
}

export async function quote(actor: Actor, input: QuoteInput) {
  const settings = await getSettings();
  const methods = input.paymentMethods ?? input.payments?.map((p) => p.method) ?? [];
  const { pricing, customer } = await priceRequest(prisma, settings, input, methods);
  const perms = requiredPermissions(pricing, input.lines, settings, methods);
  return {
    ...totalsOf(pricing),
    lines: pricing.lines.map((l) => ({ ...l, qty: l.qty.toNumber() })),
    maxManualDiscountPct: pricing.maxManualDiscountPct,
    requiredPermissions: perms,
    missingPermissions: perms.filter((p) => !actor.permissions.has(p)),
    customer: customer ? { id: customer.id, name: customer.name, isWalkIn: customer.isWalkInDefault, credit: await creditSnapshot(prisma, customer.id) } : null,
  };
}

interface PaymentPlan {
  method: PaymentIn['method'];
  amount: bigint; // stored amount (cash: tendered)
  change: bigint;
  tendered: bigint | null;
  reference: string | null;
  giftCardCode?: string;
  giftCardId?: string;
}

/** Validate payments vs total: non-cash ≤ total, cash covers the rest, change only from cash. */
export function planPayments(payments: PaymentIn[], total: bigint): { plan: PaymentPlan[]; paidTotal: bigint; change: bigint; creditAmount: bigint } {
  const nonCash = payments.filter((p) => NON_CASH_METHODS.has(p.method)).reduce((a, p) => a + BigInt(p.amount), 0n);
  if (nonCash > total) throw validation('Non-cash payments exceed the sale total', [{ path: 'payments', message: 'non-cash > total' }]);
  const cashRows = payments.filter((p) => p.method === 'cash');
  const cashTendered = cashRows.reduce((a, p) => a + BigInt(p.tendered ?? p.amount), 0n);
  const cashDue = total - nonCash;
  if (cashRows.length === 0 && cashDue !== 0n) throw validation('Payments do not cover the total', [{ path: 'payments', message: `short by ${cashDue}` }]);
  if (cashTendered < cashDue) throw validation('Cash tendered is less than the amount due', [{ path: 'payments', message: `short by ${cashDue - cashTendered}` }]);
  for (const p of cashRows) if (p.tendered !== undefined && p.tendered < p.amount) throw validation('tendered must be ≥ amount');
  let change = cashTendered - cashDue;
  const totalChange = change;
  const plan: PaymentPlan[] = payments.map((p) => ({
    method: p.method,
    amount: p.method === 'cash' ? BigInt(p.tendered ?? p.amount) : BigInt(p.amount),
    tendered: p.method === 'cash' ? BigInt(p.tendered ?? p.amount) : null,
    change: 0n,
    reference: p.reference ?? null,
    giftCardCode: p.giftCardCode,
    giftCardId: p.giftCardId,
  }));
  for (let i = plan.length - 1; i >= 0 && change > 0n; i--) {
    if (plan[i].method !== 'cash') continue;
    const c = change < plan[i].amount ? change : plan[i].amount;
    plan[i].change = c;
    change -= c;
  }
  const paidTotal = plan.reduce((a, p) => a + p.amount, 0n);
  const creditAmount = plan.filter((p) => p.method === 'credit').reduce((a, p) => a + p.amount, 0n);
  return { plan, paidTotal, change: totalChange, creditAmount };
}

export const saleInclude = {
  lines: { orderBy: { lineNo: 'asc' } },
  payments: true,
  customer: { select: { id: true, name: true, phone: true, isWalkInDefault: true, loyaltyPoints: true } },
  creditBill: true,
  returns: { include: { lines: true }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.SaleInclude;

export async function getSale(db: Db, id: string) {
  const s = await db.sale.findUnique({ where: { id }, include: saleInclude });
  if (!s) throw notFound('Sale');
  const [cashier, register, outlet] = await Promise.all([
    db.user.findUnique({ where: { id: s.cashierId }, select: { id: true, name: true } }),
    db.register.findUnique({ where: { id: s.registerId }, select: { id: true, code: true, name: true } }),
    db.outlet.findUnique({ where: { id: s.outletId }, select: { id: true, code: true, name: true, address: true, phone: true } }),
  ]);
  const credit = s.customer && !s.customer.isWalkInDefault ? await creditSnapshot(db, s.customer.id) : null;
  return {
    ...s,
    cashier,
    register,
    outlet,
    customer: s.customer ? { ...s.customer, credit: credit ? { ...credit, billAmount: s.creditBill?.amount ?? null, dueDate: s.creditBill?.dueDate ?? credit.nextDueDate } : null } : null,
  };
}

export async function createSale(actor: Actor, input: CreateSaleInput): Promise<{ sale: Awaited<ReturnType<typeof getSale>>; duplicate: boolean }> {
  const existing = await prisma.sale.findUnique({ where: { clientSaleId: input.clientSaleId }, select: { id: true } });
  if (existing) return { sale: await getSale(prisma, existing.id), duplicate: true };

  const settings = await getSettings();
  const tz = settings.locale.timezone;
  const registerId = input.registerId ?? actor.registerId;
  if (!registerId) throw validation('registerId is required');

  try {
    return await withTx(async (tx) => {
      // Serialize requests with the same clientSaleId (double-click / retry).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.clientSaleId}, 0))`;
      const dup = await tx.sale.findUnique({ where: { clientSaleId: input.clientSaleId }, select: { id: true } });
      if (dup) return { sale: await getSale(tx, dup.id), duplicate: true };

      // 2. Session must be open on this register (FOR SHARE blocks a concurrent close).
      const [session] = await tx.$queryRaw<{ id: string; register_id: string; status: string }[]>`
        SELECT id, register_id, status FROM register_sessions WHERE id = ${input.sessionId}::uuid FOR SHARE`;
      if (!session || session.status !== 'open' || session.register_id !== registerId) {
        throw new AppError('SESSION_NOT_OPEN', 'No open session on this register', { sessionId: input.sessionId });
      }
      const register = await tx.register.findUniqueOrThrow({ where: { id: registerId }, include: { outlet: true } });

      // 3. Reprice on the server.
      const methods = input.payments.map((p) => p.method);
      const { pricing, customer: requested, byId } = await priceRequest(tx, settings, input, methods);
      if (BigInt(input.total) !== pricing.total) {
        throw new AppError('PRICE_MISMATCH', 'Prices changed — please review the bill', {
          clientTotal: input.total,
          serverTotals: { ...totalsOf(pricing), lines: pricing.lines.map((l) => ({ key: l.key, productId: l.productId, unitPrice: l.unitPrice, lineTotal: l.lineTotal })) },
        });
      }

      // 4. Permissions / manager override.
      const approvals = new Approvals(actor);
      const perms = requiredPermissions(pricing, input.lines, settings, methods);
      for (const p of perms) await approvals.require(p, tx);

      // 5. Payments.
      const pay = planPayments(input.payments, pricing.total);
      const customer = requested ?? (await walkInCustomer(tx));
      const today = businessDate(new Date(), tz);

      // 6. Credit (lock order #1: credit_accounts).
      let creditAccount: Awaited<ReturnType<typeof lockCreditAccount>> = null;
      let creditOverride = false;
      if (pay.creditAmount > 0n) {
        if (!settings.credit.enabled) throw new AppError('CREDIT_BLOCKED', 'Credit sales are disabled in settings', { reason: 'disabled' });
        if (customer.isWalkInDefault) {
          throw new AppError('CREDIT_BLOCKED', 'Register the customer (quick credit) before selling on credit', { reason: 'walk_in' });
        }
        // Every registered customer is a credit customer: open a default account if one is missing.
        await ensureCreditAccount(tx, customer.id, settings);
        creditAccount = await lockCreditAccount(tx, customer.id);
        if (!creditAccount || !creditAccount.enabled) {
          throw new AppError('CREDIT_BLOCKED', 'Credit is turned off for this customer — enable it in their credit book', { reason: 'disabled_account', customerId: customer.id });
        }
        const allCreditAllowed = pricing.lines.every((l) => l.creditAllowed);
        const creditCap = allCreditAllowed ? pricing.total : pricing.creditAllowedTotal;
        if (pay.creditAmount > creditCap) {
          throw validation('Some items cannot be sold on credit', [{ path: 'payments', message: `credit allowed up to ${creditCap}`, maxCredit: Number(creditCap) }]);
        }
        const overrideOr = async (code: 'CREDIT_BLOCKED' | 'CUSTOMER_OVERDUE' | 'CREDIT_LIMIT_EXCEEDED', message: string, details: object) => {
          if (await approvals.can('credit.override', tx)) {
            creditOverride = true;
            return;
          }
          throw new AppError(code, message, { ...details, permission: 'credit.override' });
        };
        if (creditAccount.blocked) await overrideOr('CREDIT_BLOCKED', 'Credit is blocked for this customer', { reason: creditAccount.blocked_reason });
        if (settings.credit.blockWhenOverdue) {
          const cutoff = dateOnly(addDays(today, -settings.credit.overdueGraceDays));
          const overdue = await tx.creditBill.findFirst({ where: { customerId: customer.id, status: { in: ['open', 'partial'] }, dueDate: { lt: cutoff } }, orderBy: { dueDate: 'asc' } });
          if (overdue) await overrideOr('CUSTOMER_OVERDUE', 'Customer has overdue credit bills', { billId: overdue.id, dueDate: ymdOf(overdue.dueDate) });
        }
        const newBalance = creditAccount.balance + pay.creditAmount;
        if (newBalance > creditAccount.credit_limit) {
          await overrideOr('CREDIT_LIMIT_EXCEEDED', 'Credit limit exceeded', {
            balance: Number(creditAccount.balance),
            limit: Number(creditAccount.credit_limit),
            available: Number(creditAccount.credit_limit - creditAccount.balance),
            requested: Number(pay.creditAmount),
          });
        }
      }

      // 7. Stock (lock order #2: stock_levels sorted by product id).
      const stockLines = pricing.lines.filter((l) => l.productId && byId.get(l.productId)?.trackStock);
      const levels = await lockStockLevels(tx, register.outletId, stockLines.map((l) => l.productId!));
      if (!settings.stock.allowNegativeStock) {
        const need = new Map<string, Decimal>();
        for (const l of stockLines) need.set(l.productId!, (need.get(l.productId!) ?? new Decimal(0)).plus(l.qty));
        const short = [...need.entries()]
          .filter(([pid, q]) => (levels.get(pid) ?? new Decimal(0)).lt(q))
          .map(([pid, q]) => ({ productId: pid, name: byId.get(pid)?.name, requested: q.toNumber(), available: (levels.get(pid) ?? new Decimal(0)).toNumber() }));
        if (short.length) throw new AppError('INSUFFICIENT_STOCK', 'Not enough stock', { products: short });
      }

      // 8. Gift cards / store credit (lock order #3) and loyalty.
      const gcPays = pay.plan.filter((p) => p.method === 'gift_card' || p.method === 'store_credit');
      const gcIds: string[] = [];
      for (const p of gcPays) {
        const card = p.giftCardId
          ? await tx.giftCard.findUnique({ where: { id: p.giftCardId } })
          : p.giftCardCode
            ? await tx.giftCard.findUnique({ where: { code: p.giftCardCode } })
            : null;
        if (!card) throw notFound('Gift card');
        p.giftCardId = card.id;
        gcIds.push(card.id);
      }
      const cards = await lockGiftCards(tx, gcIds);
      const gcUse = new Map<string, bigint>();
      for (const p of gcPays) gcUse.set(p.giftCardId!, (gcUse.get(p.giftCardId!) ?? 0n) + p.amount);
      for (const [id, amt] of gcUse) {
        const c = cards.get(id)!;
        if (!c.active) throw validation(`Gift card ${c.code} is not active`);
        if (c.expires_at && c.expires_at < new Date()) throw validation(`Gift card ${c.code} has expired`);
        if (c.balance < amt) throw validation(`Gift card ${c.code} balance is ${c.balance}`, [{ path: 'payments', balance: Number(c.balance) }]);
      }
      const loyaltyPay = pay.plan.filter((p) => p.method === 'loyalty').reduce((a, p) => a + p.amount, 0n);
      let pointsRedeemed = 0;
      if (loyaltyPay > 0n) {
        if (!settings.loyalty.enabled) throw validation('Loyalty is disabled');
        if (customer.isWalkInDefault) throw validation('Loyalty needs a registered customer');
        pointsRedeemed = Number((loyaltyPay + BigInt(settings.loyalty.pointValue) - 1n) / BigInt(settings.loyalty.pointValue));
      }

      // 10. Receipt number (lock order #4).
      const seq = await nextReceiptSeq(tx, registerId, today);
      const receiptNo = formatReceiptNo(register.outlet.code, register.code, today, seq);

      // 11. Insert the sale.
      const loyaltyEarned =
        settings.loyalty.enabled && !customer.isWalkInDefault ? Number((pricing.total - loyaltyPay) / BigInt(settings.loyalty.spendPerPoint)) : 0;
      const sale = await tx.sale.create({
        data: {
          clientSaleId: input.clientSaleId,
          receiptNo,
          outletId: register.outletId,
          registerId,
          sessionId: input.sessionId,
          businessDate: dateOnly(today),
          cashierId: actor.userId,
          customerId: customer.id,
          subtotal: pricing.subtotal,
          lineDiscountTotal: pricing.lineDiscountTotal,
          cartDiscountTotal: pricing.cartDiscountTotal,
          promoDiscountTotal: pricing.promoDiscountTotal,
          taxTotal: pricing.taxTotal,
          rounding: pricing.rounding,
          total: pricing.total,
          paidTotal: pay.paidTotal,
          changeGiven: pay.change,
          itemCount: qstr(pricing.lines.reduce((a, l) => a.plus(l.qty), new Decimal(0))),
          loyaltyEarned,
          overrideBy: approvals.overrideBy,
          note: input.note,
          payments: {
            create: pay.plan.map((p) => ({ method: p.method, amount: p.amount, tendered: p.tendered, change: p.change, reference: p.reference, giftCardId: p.giftCardId ?? null })),
          },
        },
      });

      let costTotal = 0n;
      for (const l of pricing.lines) {
        const prod = l.productId ? byId.get(l.productId) : undefined;
        let unitCost = prod?.costPrice ?? 0n;
        let lineCost = 0n;
        let allocations: unknown = null;
        if (prod?.trackStock) {
          const r = await deductStock(tx, {
            outletId: register.outletId,
            productId: prod.id,
            qty: l.qty,
            currentQty: levels.get(prod.id) ?? new Decimal(0),
            allowNegative: settings.stock.allowNegativeStock,
            fallbackUnitCost: prod.costPrice,
            type: 'sale',
            ref: { refType: 'sale', refId: sale.id, userId: actor.userId },
          });
          levels.set(prod.id, r.balanceAfter);
          lineCost = r.costTotal;
          unitCost = r.unitCost;
          allocations = { batches: r.allocations, shortfall: r.shortfall.toFixed(3) };
        } else if (prod) {
          lineCost = BigInt(dec(prod.costPrice.toString()).mul(l.qty).toDecimalPlaces(0).toFixed(0));
        }
        costTotal += lineCost;
        const lineIn: SaleLineIn | undefined = input.lines[l.key];
        await tx.saleLine.create({
          data: {
            saleId: sale.id,
            lineNo: l.key + 1,
            productId: l.productId,
            nameSnapshot: l.name,
            barcodeScanned: lineIn?.barcode ?? null,
            qty: qstr(l.qty),
            unitPrice: l.unitPrice,
            originalPrice: l.originalPrice,
            lineDiscount: l.lineDiscount,
            cartDiscountAlloc: l.cartDiscountAlloc,
            promoDiscount: l.promoDiscount,
            promotionId: l.promotionId,
            taxRateBp: l.taxRateBp,
            taxAmount: l.taxAmount,
            lineTotal: l.lineTotal,
            unitCost,
            costTotal: lineCost,
            batchAllocations: allocations as any,
            creditAllowed: l.creditAllowed,
            note: lineIn?.note,
          },
        });
      }
      await tx.sale.update({ where: { id: sale.id }, data: { costTotal } });

      // Credit bill + ledger debit.
      if (creditAccount && pay.creditAmount > 0n) {
        const balanceAfter = creditAccount.balance + pay.creditAmount;
        const dueDate = addDays(today, creditAccount.term_days);
        await tx.creditBill.create({ data: { customerId: customer.id, saleId: sale.id, receiptNo, amount: pay.creditAmount, dueDate: dateOnly(dueDate) } });
        await tx.creditLedger.create({
          data: { customerId: customer.id, type: 'sale', refType: 'sale', refId: sale.id, referenceNo: receiptNo, debit: pay.creditAmount, balanceAfter, userId: actor.userId },
        });
        await tx.creditAccount.update({ where: { customerId: customer.id }, data: { balance: balanceAfter } });
        if (creditOverride) {
          await audit(tx, actor, {
            action: 'credit.over_limit',
            entity: 'sale',
            entityId: sale.id,
            overrideByUserId: approvals.overrideBy,
            after: { customerId: customer.id, creditAmount: pay.creditAmount, balanceBefore: creditAccount.balance, limit: creditAccount.credit_limit, blocked: creditAccount.blocked },
          });
        }
      }

      // Gift card / store credit decrements.
      for (const [id, amt] of gcUse) {
        const c = cards.get(id)!;
        const after = c.balance - amt;
        await tx.giftCard.update({ where: { id }, data: { balance: after } });
        await tx.giftCardTransaction.create({ data: { giftCardId: id, amount: -amt, balanceAfter: after, refType: 'sale', refId: sale.id, userId: actor.userId } });
      }
      // Loyalty redeem / earn.
      if (pointsRedeemed > 0) {
        const n = await tx.$executeRaw`UPDATE customers SET loyalty_points = loyalty_points - ${pointsRedeemed} WHERE id = ${customer.id}::uuid AND loyalty_points >= ${pointsRedeemed}`;
        if (n === 0) throw validation('Not enough loyalty points');
        await tx.loyaltyTransaction.create({ data: { customerId: customer.id, saleId: sale.id, points: -pointsRedeemed, type: 'redeem' } });
      }
      if (loyaltyEarned > 0) {
        await tx.customer.update({ where: { id: customer.id }, data: { loyaltyPoints: { increment: loyaltyEarned } } });
        await tx.loyaltyTransaction.create({ data: { customerId: customer.id, saleId: sale.id, points: loyaltyEarned, type: 'earn' } });
      }

      // Overrides / high discounts are audited.
      await approvals.consume(tx, `sale:${sale.id}`);
      if (approvals.overrideBy) {
        await audit(tx, actor, { action: 'sale.override', entity: 'sale', entityId: sale.id, overrideByUserId: approvals.overrideBy, after: { permissions: approvals.usedPermissions, receiptNo } });
      }
      if (perms.includes('sale.discount.high')) {
        await audit(tx, actor, {
          action: 'sale.discount_high',
          entity: 'sale',
          entityId: sale.id,
          overrideByUserId: approvals.overrideBy,
          after: { maxManualDiscountPct: pricing.maxManualDiscountPct, lineDiscountTotal: pricing.lineDiscountTotal, cartDiscountTotal: pricing.cartDiscountTotal },
        });
      }
      return { sale: await getSale(tx, sale.id), duplicate: false };
    });
  } catch (err) {
    // A parallel request with the same clientSaleId committed first.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && String(err.meta?.target ?? '').includes('client_sale_id')) {
      const s = await prisma.sale.findUniqueOrThrow({ where: { clientSaleId: input.clientSaleId } });
      return { sale: await getSale(prisma, s.id), duplicate: true };
    }
    throw err;
  }
}

export interface SaleListQuery {
  page: number;
  pageSize: number;
  search?: string;
  from?: string;
  to?: string;
  customerId?: string;
  cashierId?: string;
  sessionId?: string;
  status?: 'completed' | 'voided' | 'partially_returned' | 'returned';
  paymentMethod?: string;
}

export async function listSales(actor: Actor, q: SaleListQuery) {
  const where: Prisma.SaleWhereInput = {};
  if (q.search) where.OR = [{ receiptNo: { contains: q.search, mode: 'insensitive' } }, { customer: { name: { contains: q.search, mode: 'insensitive' } } }, { customer: { phone: { contains: q.search } } }];
  if (q.from || q.to) where.businessDate = { gte: q.from ? dateOnly(q.from) : undefined, lte: q.to ? dateOnly(q.to) : undefined };
  if (q.customerId) where.customerId = q.customerId;
  if (q.sessionId) where.sessionId = q.sessionId;
  if (q.status) where.status = q.status;
  if (q.paymentMethod) where.payments = { some: { method: q.paymentMethod as any } };
  if (!actor.permissions.has('reports.view_all')) where.cashierId = actor.userId;
  else if (q.cashierId) where.cashierId = q.cashierId;
  const [items, total] = await Promise.all([
    prisma.sale.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      include: { customer: { select: { id: true, name: true, phone: true } }, payments: { select: { method: true, amount: true, change: true } } },
    }),
    prisma.sale.count({ where }),
  ]);
  return { items, total };
}

export async function saleByReceipt(receiptNo: string) {
  const s = await prisma.sale.findUnique({ where: { receiptNo }, select: { id: true } });
  if (!s) throw notFound('Sale');
  return getSale(prisma, s.id);
}

