import crypto from 'node:crypto';
import { prisma, withTx, type Tx } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { billStatus, fifoAllocate, outstanding } from '../../lib/creditMath';
import { businessDate, dateOnly, ymdCompact, ymdOf } from '../../lib/dates';
import { dec, Decimal, q3, qstr } from '../../lib/decimal';
import { AppError, conflict, notFound, validation } from '../../lib/errors';
import type { BatchAllocation } from '../../lib/inventoryMath';
import { lockCreditAccount, lockGiftCards, lockSale, lockStockLevels } from '../../lib/locks';
import { divRoundHalfUp, minBig } from '../../lib/money';
import { Approvals } from '../../lib/override';
import { nextDocNo } from '../../lib/sequences';
import type { Actor } from '../../middleware/auth';
import { restoreAllocations } from '../inventory/stock';
import { getSale } from '../sales/service';
import { getSettings } from '../settings/service';

export interface ReturnBody {
  lines: { saleLineId: string; qty: number }[];
  reason: string;
  restock: boolean;
  refundMethod: 'cash' | 'card' | 'store_credit' | 'credit_account';
  /** where any refund beyond the credit outstanding goes when refundMethod = credit_account */
  excessMethod?: 'cash' | 'card' | 'store_credit';
  sessionId?: string;
}

async function openSessionFor(tx: Tx, actor: Actor, sessionId?: string) {
  const s = sessionId
    ? await tx.registerSession.findUnique({ where: { id: sessionId } })
    : actor.registerId
      ? await tx.registerSession.findFirst({ where: { registerId: actor.registerId, status: 'open' } })
      : null;
  if (!s || s.status !== 'open') throw new AppError('SESSION_NOT_OPEN', 'A cash refund needs an open register session');
  return s;
}

const parseAlloc = (j: unknown): BatchAllocation[] => ((j as any)?.batches ?? []) as BatchAllocation[];

export async function createReturn(actor: Actor, saleId: string, body: ReturnBody) {
  const approvals = new Approvals(actor);
  await approvals.require('sale.return');
  const settings = await getSettings();
  const today = businessDate(new Date(), settings.locale.timezone);

  return withTx(async (tx) => {
    const locked = await lockSale(tx, saleId);
    if (!locked) throw notFound('Sale');
    if (locked.status === 'voided') throw conflict('A voided sale cannot be returned');
    const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { lines: true, creditBill: true } });
    const priorReturnLines = await tx.returnLine.findMany({ where: { saleLine: { saleId } } });

    // Validate quantities and compute refunds per line.
    const byLine = new Map(sale.lines.map((l) => [l.id, l]));
    const merged = new Map<string, Decimal>();
    for (const r of body.lines) merged.set(r.saleLineId, (merged.get(r.saleLineId) ?? new Decimal(0)).plus(q3(r.qty)));
    const computed = [...merged.entries()].map(([lineId, qty]) => {
      const line = byLine.get(lineId);
      if (!line) throw validation('Line does not belong to this sale', [{ path: 'lines', saleLineId: lineId }]);
      const lineQty = dec(line.qty);
      const returned = dec(line.returnedQty);
      const remaining = lineQty.minus(returned);
      if (qty.gt(remaining)) {
        throw new AppError('RETURN_QTY_EXCEEDED', `Only ${remaining.toNumber()} of ${line.nameSnapshot} can be returned`, {
          saleLineId: lineId,
          requested: qty.toNumber(),
          returnable: remaining.toNumber(),
        });
      }
      const prior = priorReturnLines.filter((r) => r.saleLineId === lineId);
      const priorRefund = prior.reduce((a, r) => a + r.refundAmount, 0n);
      const priorTax = prior.reduce((a, r) => a + r.taxAmount, 0n);
      const priorCost = prior.reduce((a, r) => a + r.costAmount, 0n);
      const final = returned.plus(qty).eq(lineQty);
      const qtyM = BigInt(qty.mul(1000).toFixed(0));
      const lineQtyM = BigInt(lineQty.mul(1000).toFixed(0));
      const refund = final ? line.lineTotal - priorRefund : divRoundHalfUp(line.lineTotal * qtyM, lineQtyM);
      const tax = final ? line.taxAmount - priorTax : divRoundHalfUp(line.taxAmount * qtyM, lineQtyM);
      const cost = final ? line.costTotal - priorCost : divRoundHalfUp(line.costTotal * qtyM, lineQtyM);
      const alreadyRestocked = prior.filter((r) => r.restocked).reduce((a, r) => a.plus(dec(r.qty)), new Decimal(0));
      return { line, qty, refund, tax, cost, alreadyRestocked, newReturned: returned.plus(qty) };
    });

    const fullyReturned = sale.lines.every((l) => {
      const c = computed.find((x) => x.line.id === l.id);
      return (c ? c.newReturned : dec(l.returnedQty)).eq(dec(l.qty));
    });
    let refundTotal = computed.reduce((a, c) => a + c.refund, 0n);
    if (fullyReturned) refundTotal += sale.rounding; // give back the rounding on a full return
    if (refundTotal < 0n) refundTotal = 0n;

    // Refund allocation: the sale's credit bill first, then (credit_account) other open bills, rest to a method.
    const breakdown: { method: string; amount: bigint; giftCardCode?: string; billId?: string }[] = [];
    let remaining = refundTotal;
    const creditApplied: { billId: string; amount: bigint }[] = [];
    const wantsAccount = body.refundMethod === 'credit_account';
    if ((sale.creditBill && outstanding(sale.creditBill) > 0n) || wantsAccount) {
      if (!sale.customerId) throw validation('Sale has no customer');
      const acc = await lockCreditAccount(tx, sale.customerId); // lock order #1
      if (!acc && wantsAccount) throw validation('Customer has no credit account');
      if (acc) {
        if (sale.creditBill && sale.creditBill.status !== 'voided') {
          const take = minBig(remaining, outstanding(sale.creditBill));
          if (take > 0n) creditApplied.push({ billId: sale.creditBill.id, amount: take });
          remaining -= take;
        }
        if (wantsAccount && remaining > 0n) {
          const others = await tx.creditBill.findMany({ where: { customerId: sale.customerId, status: { in: ['open', 'partial'] }, id: { not: sale.creditBill?.id } } });
          const f = fifoAllocate(others.map((b) => ({ ...b, dueDate: ymdOf(b.dueDate) })), remaining);
          creditApplied.push(...f.allocations);
          remaining = f.unallocated;
        }
        const creditTotal = creditApplied.reduce((a, c) => a + c.amount, 0n);
        if (creditTotal > 0n) {
          for (const c of creditApplied) {
            const b = await tx.creditBill.findUniqueOrThrow({ where: { id: c.billId } });
            const returnedAmount = b.returnedAmount + c.amount;
            await tx.creditBill.update({ where: { id: b.id }, data: { returnedAmount, status: billStatus({ ...b, returnedAmount }) } });
            breakdown.push({ method: 'credit_account', amount: c.amount, billId: b.id });
          }
          const balanceAfter = acc.balance - creditTotal;
          await tx.creditLedger.create({
            data: { customerId: sale.customerId, type: 'return', refType: 'sale', refId: sale.id, referenceNo: sale.receiptNo, credit: creditTotal, balanceAfter, userId: actor.userId, note: body.reason },
          });
          await tx.creditAccount.update({ where: { customerId: sale.customerId }, data: { balance: balanceAfter } });
        }
      }
    }

    // Stock (lock order #2).
    const products = await tx.product.findMany({ where: { id: { in: computed.map((c) => c.line.productId!).filter(Boolean) } } });
    const prodById = new Map(products.map((p) => [p.id, p]));
    const restockLines = body.restock ? computed.filter((c) => c.line.productId && prodById.get(c.line.productId)?.trackStock) : [];
    const levels = await lockStockLevels(tx, sale.outletId, restockLines.map((c) => c.line.productId!));

    const seqPrefix = `RET-${(await tx.register.findUniqueOrThrow({ where: { id: sale.registerId } })).code}`;
    const receiptNo = await nextDocNo(tx, seqPrefix, ymdCompact(today), 4);

    let session: { id: string } | null = null;
    const method = wantsAccount ? (body.excessMethod ?? 'cash') : body.refundMethod;
    if (remaining > 0n && method === 'cash') session = await openSessionFor(tx, actor, body.sessionId);
    else if (body.sessionId || actor.registerId) session = await tx.registerSession.findFirst({ where: { id: body.sessionId, registerId: body.sessionId ? undefined : actor.registerId ?? undefined, status: 'open' } });

    const ret = await tx.return.create({
      data: {
        saleId,
        receiptNo,
        sessionId: session?.id ?? null,
        businessDate: dateOnly(today),
        userId: actor.userId,
        overrideBy: approvals.overrideBy,
        reason: body.reason,
        refundMethod: 'pending',
        refundTotal,
        costTotal: computed.reduce((a, c) => a + c.cost, 0n),
        taxTotal: computed.reduce((a, c) => a + c.tax, 0n),
        restock: body.restock,
      },
    });

    for (const c of computed) {
      const p = c.line.productId ? prodById.get(c.line.productId) : undefined;
      const restocked = body.restock && !!p?.trackStock;
      if (restocked && p) {
        const r = await restoreAllocations(tx, {
          outletId: sale.outletId,
          productId: p.id,
          allocations: parseAlloc(c.line.batchAllocations),
          lineQty: dec(c.line.qty),
          alreadyReturned: c.alreadyRestocked,
          qty: c.qty,
          currentQty: levels.get(p.id) ?? new Decimal(0),
          fallbackUnitCost: c.line.unitCost,
          trackBatches: p.trackBatches,
          type: 'return',
          ref: { refType: 'return', refId: ret.id, userId: actor.userId },
        });
        levels.set(p.id, r.balanceAfter);
      }
      await tx.returnLine.create({ data: { returnId: ret.id, saleLineId: c.line.id, qty: qstr(c.qty), refundAmount: c.refund, taxAmount: c.tax, costAmount: c.cost, restocked } });
      await tx.saleLine.update({ where: { id: c.line.id }, data: { returnedQty: qstr(c.newReturned) } });
    }

    // Remaining refund through the chosen method.
    if (remaining > 0n) {
      if (method === 'cash') {
        await tx.cashMovement.create({ data: { sessionId: session!.id, type: 'refund', amount: remaining, reason: `Return ${receiptNo}`, refId: ret.id, userId: actor.userId } });
        breakdown.push({ method: 'cash', amount: remaining });
      } else if (method === 'store_credit') {
        const code = `SC-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
        const gc = await tx.giftCard.create({ data: { code, initialValue: remaining, balance: remaining, isStoreCredit: true, customerId: sale.customerId } });
        await tx.giftCardTransaction.create({ data: { giftCardId: gc.id, amount: remaining, balanceAfter: remaining, refType: 'return', refId: ret.id, userId: actor.userId } });
        breakdown.push({ method: 'store_credit', amount: remaining, giftCardCode: code });
      } else {
        breakdown.push({ method, amount: remaining });
      }
    }
    const methods = Array.from(new Set(breakdown.map((b) => b.method)));
    await tx.return.update({ where: { id: ret.id }, data: { refundMethod: methods.length === 1 ? methods[0] : methods.length === 0 ? body.refundMethod : 'mixed', refundBreakdown: breakdown.map((b) => ({ ...b, amount: Number(b.amount) })) } });

    // Loyalty: reverse earned points proportionally (cumulative, exact on full return).
    if (sale.loyaltyEarned > 0 && sale.customerId) {
      const priorRefundTotal = (await tx.return.aggregate({ where: { saleId, id: { not: ret.id } }, _sum: { refundTotal: true } }))._sum.refundTotal ?? 0n;
      const cumulative = priorRefundTotal + refundTotal;
      const target = fullyReturned || sale.total === 0n ? sale.loyaltyEarned : Number((BigInt(sale.loyaltyEarned) * cumulative) / sale.total);
      const already = -((await tx.loyaltyTransaction.aggregate({ where: { saleId, type: 'adjust' }, _sum: { points: true } }))._sum.points ?? 0);
      const delta = Math.min(target, sale.loyaltyEarned) - already;
      if (delta > 0) {
        await tx.customer.update({ where: { id: sale.customerId }, data: { loyaltyPoints: { decrement: delta } } });
        await tx.loyaltyTransaction.create({ data: { customerId: sale.customerId, saleId, points: -delta, type: 'adjust', note: `Return ${receiptNo}` } });
      }
    }

    await tx.sale.update({ where: { id: saleId }, data: { status: fullyReturned ? 'returned' : 'partially_returned' } });
    await approvals.consume(tx, `return:${ret.id}`);
    await audit(tx, actor, {
      action: 'sale.return',
      entity: 'return',
      entityId: ret.id,
      reason: body.reason,
      overrideByUserId: approvals.overrideBy,
      after: { saleId, receiptNo, refundTotal, breakdown, restock: body.restock },
    });
    const full = await tx.return.findUniqueOrThrow({ where: { id: ret.id }, include: { lines: true } });
    return { return: full, sale: await getSale(tx, saleId) };
  });
}

export async function voidSale(actor: Actor, saleId: string, reason: string) {
  const approvals = new Approvals(actor);
  await approvals.require('sale.void');
  return withTx(async (tx) => {
    const locked = await lockSale(tx, saleId);
    if (!locked) throw notFound('Sale');
    if (locked.status !== 'completed') throw conflict(`Sale is ${locked.status} and cannot be voided`);
    const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { lines: true, payments: true, creditBill: true } });
    const session = await tx.registerSession.findUnique({ where: { id: sale.sessionId } });
    if (!session || session.status !== 'open') throw new AppError('SESSION_NOT_OPEN', 'A sale can only be voided in its own open session');

    // Credit (lock order #1).
    if (sale.creditBill && sale.customerId) {
      const acc = await lockCreditAccount(tx, sale.customerId);
      const bill = sale.creditBill;
      if (bill.paidAmount > 0n || bill.returnedAmount > 0n || bill.writtenOff > 0n) throw conflict('The credit bill already has payments — use a return instead');
      const balanceAfter = acc!.balance - bill.amount;
      await tx.creditBill.update({ where: { id: bill.id }, data: { returnedAmount: bill.amount, status: 'voided' } });
      await tx.creditLedger.create({
        data: { customerId: sale.customerId, type: 'adjustment', refType: 'sale_void', refId: sale.id, referenceNo: sale.receiptNo, credit: bill.amount, balanceAfter, userId: actor.userId, note: `Void: ${reason}` },
      });
      await tx.creditAccount.update({ where: { customerId: sale.customerId }, data: { balance: balanceAfter } });
    }

    // Stock (lock order #2).
    const products = await tx.product.findMany({ where: { id: { in: sale.lines.map((l) => l.productId!).filter(Boolean) } } });
    const prodById = new Map(products.map((p) => [p.id, p]));
    const stockLines = sale.lines.filter((l) => l.productId && prodById.get(l.productId)?.trackStock && l.batchAllocations);
    const levels = await lockStockLevels(tx, sale.outletId, stockLines.map((l) => l.productId!));
    for (const l of stockLines) {
      const p = prodById.get(l.productId!)!;
      const r = await restoreAllocations(tx, {
        outletId: sale.outletId,
        productId: p.id,
        allocations: parseAlloc(l.batchAllocations),
        lineQty: dec(l.qty),
        alreadyReturned: new Decimal(0),
        qty: dec(l.qty),
        currentQty: levels.get(p.id) ?? new Decimal(0),
        fallbackUnitCost: l.unitCost,
        trackBatches: p.trackBatches,
        type: 'void',
        ref: { refType: 'sale_void', refId: sale.id, userId: actor.userId },
      });
      levels.set(p.id, r.balanceAfter);
    }

    // Gift cards (lock order #3).
    const gcPays = sale.payments.filter((p) => p.giftCardId);
    const cards = await lockGiftCards(tx, gcPays.map((p) => p.giftCardId!));
    for (const p of gcPays) {
      const c = cards.get(p.giftCardId!)!;
      const after = c.balance + p.amount;
      c.balance = after;
      await tx.giftCard.update({ where: { id: c.id }, data: { balance: after } });
      await tx.giftCardTransaction.create({ data: { giftCardId: c.id, amount: p.amount, balanceAfter: after, refType: 'sale_void', refId: sale.id, userId: actor.userId } });
    }

    // Loyalty: undo earn and redeem.
    if (sale.customerId) {
      const txs = await tx.loyaltyTransaction.findMany({ where: { saleId } });
      const net = txs.reduce((a, t) => a + t.points, 0);
      if (net !== 0) {
        await tx.customer.update({ where: { id: sale.customerId }, data: { loyaltyPoints: { decrement: net } } });
        await tx.loyaltyTransaction.create({ data: { customerId: sale.customerId, saleId, points: -net, type: 'adjust', note: 'Void' } });
      }
    }

    await tx.sale.update({ where: { id: saleId }, data: { status: 'voided', voidReason: reason, voidedBy: actor.userId, voidedAt: new Date(), overrideBy: approvals.overrideBy ?? sale.overrideBy } });
    await approvals.consume(tx, `void:${saleId}`);
    await audit(tx, actor, { action: 'sale.void', entity: 'sale', entityId: saleId, reason, overrideByUserId: approvals.overrideBy, before: { status: sale.status, total: sale.total, receiptNo: sale.receiptNo } });
    return getSale(tx, saleId);
  });
}

export async function listReturns(q: { from?: string; to?: string; page: number; pageSize: number }) {
  const where = q.from || q.to ? { businessDate: { gte: q.from ? dateOnly(q.from) : undefined, lte: q.to ? dateOnly(q.to) : undefined } } : {};
  const [items, total] = await Promise.all([
    prisma.return.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { lines: true, sale: { select: { receiptNo: true } } } }),
    prisma.return.count({ where }),
  ]);
  return { items, total };
}
