/** Pure inventory math: FEFO allocation and weighted-average cost. */
import Decimal from 'decimal.js';
import { decToCents, mulQty } from './money';

export interface BatchForAlloc {
  id: string;
  expiryDate: Date | null;
  createdAt: Date;
  qtyRemaining: Decimal;
  unitCost: bigint;
}

export interface BatchAllocation {
  batchId: string;
  qty: string; // decimal string (3 dp)
  unitCost: number; // cents
}

/** Sort for FEFO: earliest expiry first (no expiry last), then oldest batch. */
export function fefoSort<T extends { expiryDate: Date | null; createdAt: Date }>(batches: T[]): T[] {
  return [...batches].sort((a, b) => {
    const ea = a.expiryDate ? a.expiryDate.getTime() : Number.POSITIVE_INFINITY;
    const eb = b.expiryDate ? b.expiryDate.getTime() : Number.POSITIVE_INFINITY;
    if (ea !== eb) return ea - eb;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });
}

/**
 * Allocate `qty` across batches FEFO. Returns the allocations and any shortfall
 * (quantity that could not be covered by batches — only possible with negative stock allowed).
 */
export function allocateFefo(batches: BatchForAlloc[], qty: Decimal): { allocations: BatchAllocation[]; shortfall: Decimal } {
  let remaining = new Decimal(qty);
  const allocations: BatchAllocation[] = [];
  for (const b of fefoSort(batches)) {
    if (remaining.lte(0)) break;
    if (b.qtyRemaining.lte(0)) continue;
    const take = Decimal.min(remaining, b.qtyRemaining);
    allocations.push({ batchId: b.id, qty: take.toFixed(3), unitCost: Number(b.unitCost) });
    remaining = remaining.minus(take);
  }
  return { allocations, shortfall: Decimal.max(remaining, 0) };
}

/** Cost of an allocation; any shortfall is valued at `fallbackUnitCost`. */
export function allocationCost(allocs: BatchAllocation[], shortfall: Decimal, fallbackUnitCost: bigint): bigint {
  let total = new Decimal(0);
  for (const a of allocs) total = total.plus(new Decimal(a.qty).mul(a.unitCost));
  total = total.plus(shortfall.mul(fallbackUnitCost.toString()));
  return decToCents(total);
}

/**
 * Weighted average cost after receiving stock.
 * newCost = (max(onHand,0) × oldCost + receivedValue) / (max(onHand,0) + receivedQty)
 * Free quantity is part of receivedQty at zero cost.
 */
export function weightedAverageCost(onHand: Decimal, oldCost: bigint, receivedQty: Decimal, receivedValue: bigint): bigint {
  const base = Decimal.max(onHand, 0);
  const totalQty = base.plus(receivedQty);
  if (totalQty.lte(0)) return oldCost;
  const value = base.mul(oldCost.toString()).plus(receivedValue.toString());
  return decToCents(value.div(totalQty));
}

/** Unit cost of a received line (paid qty × cost spread over paid + free qty). */
export function effectiveUnitCost(qty: Decimal, freeQty: Decimal, unitCost: bigint): bigint {
  const total = qty.plus(freeQty);
  if (total.lte(0)) return unitCost;
  return decToCents(new Decimal(mulQty(unitCost, qty).toString()).div(total));
}
