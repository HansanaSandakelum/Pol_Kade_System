/**
 * Stock engine. Callers MUST lock the stock_levels rows first (lib/locks.lockStockLevels),
 * inside the same transaction. Invariant kept: Σ batch.qty_remaining == max(stock_level.qty, 0).
 */
import type { StockMovementType } from '@prisma/client';
import type { Tx } from '../../db/prisma';
import { dec, Decimal, qstr } from '../../lib/decimal';
import { AppError } from '../../lib/errors';
import { allocateFefo, allocationCost, type BatchAllocation } from '../../lib/inventoryMath';
import { divRoundHalfUp } from '../../lib/money';

export interface MoveRef {
  refType: string;
  refId: string;
  userId: string | null;
}

export interface DeductResult {
  allocations: BatchAllocation[];
  shortfall: Decimal;
  costTotal: bigint;
  unitCost: bigint;
  balanceAfter: Decimal;
}

/** Deduct qty FEFO from batches; movements are written per batch (plus one for any un-batched shortfall). */
export async function deductStock(
  tx: Tx,
  a: {
    outletId: string;
    productId: string;
    qty: Decimal;
    currentQty: Decimal;
    allowNegative: boolean;
    fallbackUnitCost: bigint;
    type: StockMovementType;
    ref: MoveRef;
    /** consume specific batches only (transfers/supplier returns) — default FEFO over all */
    batchIds?: string[];
  },
): Promise<DeductResult> {
  if (!a.allowNegative && a.currentQty.lt(a.qty)) {
    throw new AppError('INSUFFICIENT_STOCK', 'Not enough stock', {
      products: [{ productId: a.productId, requested: a.qty.toNumber(), available: a.currentQty.toNumber() }],
    });
  }
  const batches = await tx.stockBatch.findMany({
    where: { productId: a.productId, outletId: a.outletId, qtyRemaining: { gt: 0 }, ...(a.batchIds ? { id: { in: a.batchIds } } : {}) },
  });
  const { allocations, shortfall } = allocateFefo(
    batches.map((b) => ({ id: b.id, expiryDate: b.expiryDate, createdAt: b.createdAt, qtyRemaining: dec(b.qtyRemaining), unitCost: b.unitCost })),
    a.qty,
  );
  let balance = a.currentQty;
  for (const al of allocations) {
    await tx.stockBatch.update({ where: { id: al.batchId }, data: { qtyRemaining: { decrement: al.qty } } });
    balance = balance.minus(al.qty);
    await tx.stockMovement.create({
      data: {
        productId: a.productId,
        outletId: a.outletId,
        batchId: al.batchId,
        type: a.type,
        qty: dec(al.qty).neg().toFixed(3),
        unitCost: BigInt(al.unitCost),
        balanceAfter: qstr(balance),
        ...a.ref,
      },
    });
  }
  if (shortfall.gt(0)) {
    balance = balance.minus(shortfall);
    await tx.stockMovement.create({
      data: {
        productId: a.productId,
        outletId: a.outletId,
        batchId: null,
        type: a.type,
        qty: shortfall.neg().toFixed(3),
        unitCost: a.fallbackUnitCost,
        balanceAfter: qstr(balance),
        ...a.ref,
      },
    });
  }
  await tx.stockLevel.update({
    where: { productId_outletId: { productId: a.productId, outletId: a.outletId } },
    data: { qty: qstr(balance) },
  });
  const costTotal = allocationCost(allocations, shortfall, a.fallbackUnitCost);
  const unitCost = a.qty.gt(0) ? BigInt(dec(costTotal.toString()).div(a.qty).toDecimalPlaces(0).toFixed(0)) : 0n;
  return { allocations, shortfall, costTotal, unitCost, balanceAfter: balance };
}

/** Get (or create) the single "no-batch" batch for products without batch tracking. */
async function defaultBatch(tx: Tx, outletId: string, productId: string, unitCost: bigint) {
  const existing = await tx.stockBatch.findFirst({ where: { productId, outletId, batchNo: null, expiryDate: null, grnLineId: null }, orderBy: { createdAt: 'asc' } });
  if (existing) return existing;
  return tx.stockBatch.create({ data: { productId, outletId, batchNo: null, expiryDate: null, unitCost, qtyReceived: '0', qtyRemaining: '0' } });
}

/**
 * Add qty. If the level is negative, the incoming qty first fills the deficit (no batch quantity),
 * so batches never hold stock that was already sold.
 */
export async function addStock(
  tx: Tx,
  a: {
    outletId: string;
    productId: string;
    qty: Decimal;
    currentQty: Decimal;
    unitCost: bigint;
    type: StockMovementType;
    ref: MoveRef;
    /** existing batch to return stock into */
    batchId?: string | null;
    /** create a new batch (GRN) */
    newBatch?: { batchNo: string | null; expiryDate: Date | null; grnLineId: string | null };
    /** product.track_batches — if false and no batch given, the default no-batch batch is used */
    trackBatches: boolean;
  },
): Promise<{ batchId: string; balanceAfter: Decimal }> {
  const deficit = a.currentQty.lt(0) ? a.currentQty.neg() : new Decimal(0);
  const toBatch = Decimal.max(a.qty.minus(Decimal.min(a.qty, deficit)), 0);
  let batchId: string;
  if (a.newBatch && (a.trackBatches || a.newBatch.batchNo || a.newBatch.expiryDate)) {
    const b = await tx.stockBatch.create({
      data: {
        productId: a.productId,
        outletId: a.outletId,
        batchNo: a.newBatch.batchNo,
        expiryDate: a.newBatch.expiryDate,
        grnLineId: a.newBatch.grnLineId,
        unitCost: a.unitCost,
        qtyReceived: qstr(a.qty),
        qtyRemaining: qstr(toBatch),
      },
    });
    batchId = b.id;
  } else {
    const existing = a.batchId ? await tx.stockBatch.findUnique({ where: { id: a.batchId } }) : null;
    const b = existing ?? (await defaultBatch(tx, a.outletId, a.productId, a.unitCost));
    batchId = b.id;
    // The default batch's unit cost is kept at the weighted average by the GRN (see grns service).
    await tx.stockBatch.update({
      where: { id: b.id },
      data: { qtyRemaining: { increment: qstr(toBatch) }, qtyReceived: a.newBatch ? { increment: qstr(a.qty) } : undefined },
    });
  }
  const balance = a.currentQty.plus(a.qty);
  await tx.stockMovement.create({
    data: {
      productId: a.productId,
      outletId: a.outletId,
      batchId,
      type: a.type,
      qty: qstr(a.qty),
      unitCost: a.unitCost,
      balanceAfter: qstr(balance),
      ...a.ref,
    },
  });
  await tx.stockLevel.update({ where: { productId_outletId: { productId: a.productId, outletId: a.outletId } }, data: { qty: qstr(balance) } });
  return { batchId, balanceAfter: balance };
}

/**
 * Put `qty` back into the batches it came from, newest allocation first (reverse allocation).
 * `alreadyReturned` skips quantity restored by earlier partial returns of the same line.
 */
export async function restoreAllocations(
  tx: Tx,
  a: {
    outletId: string;
    productId: string;
    allocations: BatchAllocation[];
    lineQty: Decimal;
    alreadyReturned: Decimal;
    qty: Decimal;
    currentQty: Decimal;
    fallbackUnitCost: bigint;
    trackBatches: boolean;
    type: StockMovementType;
    ref: MoveRef;
  },
): Promise<{ costTotal: bigint; balanceAfter: Decimal }> {
  // Allocation sequence (in order consumed), plus any un-batched shortfall at the end.
  const allocated = a.allocations.reduce((s, x) => s.plus(x.qty), new Decimal(0));
  const seq: { batchId: string | null; qty: Decimal; unitCost: bigint }[] = a.allocations.map((x) => ({ batchId: x.batchId, qty: dec(x.qty), unitCost: BigInt(x.unitCost) }));
  if (a.lineQty.gt(allocated)) seq.push({ batchId: null, qty: a.lineQty.minus(allocated), unitCost: a.fallbackUnitCost });

  let skip = a.alreadyReturned;
  let left = a.qty;
  let balance = a.currentQty;
  let cost = new Decimal(0);
  for (let i = seq.length - 1; i >= 0 && left.gt(0); i--) {
    let avail = seq[i].qty;
    if (skip.gt(0)) {
      const s = Decimal.min(skip, avail);
      skip = skip.minus(s);
      avail = avail.minus(s);
    }
    if (avail.lte(0)) continue;
    const take = Decimal.min(avail, left);
    const r = await addStock(tx, {
      outletId: a.outletId,
      productId: a.productId,
      qty: take,
      currentQty: balance,
      unitCost: seq[i].unitCost,
      type: a.type,
      ref: a.ref,
      batchId: seq[i].batchId,
      trackBatches: a.trackBatches,
    });
    balance = r.balanceAfter;
    cost = cost.plus(take.mul(seq[i].unitCost.toString()));
    left = left.minus(take);
  }
  if (left.gt(0)) {
    const r = await addStock(tx, { outletId: a.outletId, productId: a.productId, qty: left, currentQty: balance, unitCost: a.fallbackUnitCost, type: a.type, ref: a.ref, trackBatches: a.trackBatches });
    balance = r.balanceAfter;
    cost = cost.plus(left.mul(a.fallbackUnitCost.toString()));
  }
  return { costTotal: BigInt(cost.toDecimalPlaces(0).toFixed(0)), balanceAfter: balance };
}

export const unitCostOf = (cost: bigint, qty: Decimal) => (qty.gt(0) ? divRoundHalfUp(cost * 1000n, BigInt(qty.mul(1000).toFixed(0))) : 0n);
