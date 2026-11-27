import { Prisma } from '@prisma/client';
import { prisma, withTx } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { addDays, businessDate, businessRange, dateOnly, ymdCompact } from '../../lib/dates';
import { dec, Decimal, q3, qstr } from '../../lib/decimal';
import { AppError, conflict, notFound, validation } from '../../lib/errors';
import { lockStockLevels } from '../../lib/locks';
import { mulQty } from '../../lib/money';
import { Approvals } from '../../lib/override';
import { nextDocNo } from '../../lib/sequences';
import type { Actor } from '../../middleware/auth';
import { getSettings } from '../settings/service';
import { addStock, deductStock } from './stock';

// ── Stock views ──

export async function stockList(outletId: string, q: { search?: string; categoryId?: string; lowStock?: boolean; page: number; pageSize: number }) {
  const search = q.search ? `%${q.search}%` : null;
  const rows = await prisma.$queryRaw<any[]>`
    SELECT p.id AS "productId", p.sku, p.name, c.name AS category, u.code AS unit, p.reorder_level AS "reorderLevel",
           p.reorder_qty AS "reorderQty", p.cost_price AS "costPrice", p.selling_price AS "sellingPrice",
           coalesce(s.qty, 0) AS qty, p.track_stock AS "trackStock", p.track_batches AS "trackBatches",
           (coalesce(s.qty,0) <= p.reorder_level) AS "lowStock", count(*) OVER() AS total_count
    FROM products p
    LEFT JOIN stock_levels s ON s.product_id = p.id AND s.outlet_id = ${outletId}::uuid
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN units u ON u.id = p.unit_id
    WHERE p.deleted_at IS NULL AND p.track_stock
      AND (${search}::text IS NULL OR p.name ILIKE ${search} OR p.sku ILIKE ${search})
      AND (${q.categoryId ?? null}::uuid IS NULL OR p.category_id = ${q.categoryId ?? null}::uuid)
      AND (${q.lowStock ?? false} = false OR coalesce(s.qty,0) <= p.reorder_level)
    ORDER BY p.name
    LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`;
  const total = rows.length ? Number(rows[0].total_count) : 0;
  return {
    items: rows.map(({ total_count: _t, ...r }) => ({
      ...r,
      qty: Number(r.qty),
      reorderLevel: Number(r.reorderLevel),
      reorderQty: Number(r.reorderQty),
      costPrice: Number(r.costPrice),
      sellingPrice: Number(r.sellingPrice),
      valueAtCost: Number(mulQty(BigInt(r.costPrice), Decimal.max(dec(r.qty), 0))),
      valueAtRetail: Number(mulQty(BigInt(r.sellingPrice), Decimal.max(dec(r.qty), 0))),
    })),
    total,
  };
}

export async function movements(outletId: string, q: { productId?: string; type?: string; from?: string; to?: string; page: number; pageSize: number }) {
  const settings = await getSettings();
  const where: Prisma.StockMovementWhereInput = { outletId };
  if (q.productId) where.productId = q.productId;
  if (q.type) where.type = q.type as any;
  if (q.from || q.to) {
    const r = businessRange(q.from ?? '2000-01-01', q.to ?? '2999-12-31', settings.locale.timezone);
    where.at = { gte: r.start, lt: r.end };
  }
  const [items, total] = await Promise.all([
    prisma.stockMovement.findMany({ where, orderBy: [{ at: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.stockMovement.count({ where }),
  ]);
  const names = new Map((await prisma.product.findMany({ where: { id: { in: items.map((i) => i.productId) } }, select: { id: true, name: true, sku: true } })).map((p) => [p.id, p]));
  return { items: items.map((m) => ({ ...m, product: names.get(m.productId) ?? null })), total };
}

export async function batches(outletId: string, q: { productId?: string; expiringWithinDays?: number; includeEmpty?: boolean; page: number; pageSize: number }) {
  const settings = await getSettings();
  const where: Prisma.StockBatchWhereInput = { outletId };
  if (q.productId) where.productId = q.productId;
  if (!q.includeEmpty) where.qtyRemaining = { gt: 0 };
  if (q.expiringWithinDays !== undefined) {
    where.expiryDate = { not: null, lte: dateOnly(addDays(businessDate(new Date(), settings.locale.timezone), q.expiringWithinDays)) };
  }
  const [items, total] = await Promise.all([
    prisma.stockBatch.findMany({ where, orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.stockBatch.count({ where }),
  ]);
  const names = new Map((await prisma.product.findMany({ where: { id: { in: items.map((i) => i.productId) } }, select: { id: true, name: true, sku: true } })).map((p) => [p.id, p]));
  return { items: items.map((b) => ({ ...b, product: names.get(b.productId) ?? null })), total };
}

// ── Adjustments ──

export interface AdjustmentInput {
  reason: 'damaged' | 'expired' | 'theft' | 'own_use' | 'correction';
  note?: string;
  lines: { productId: string; qty: number; batchId?: string; unitCost?: number }[];
}

export async function createAdjustment(actor: Actor, body: AdjustmentInput) {
  const approvals = new Approvals(actor);
  await approvals.require('inventory.adjust');
  return withTx(async (tx) => {
    const products = await tx.product.findMany({ where: { id: { in: body.lines.map((l) => l.productId) }, deletedAt: null } });
    const byId = new Map(products.map((p) => [p.id, p]));
    for (const l of body.lines) {
      const p = byId.get(l.productId);
      if (!p) throw validation('Unknown product', [{ path: 'lines', productId: l.productId }]);
      if (!p.trackStock) throw validation(`${p.name} does not track stock`);
    }
    const levels = await lockStockLevels(tx, actor.outletId, body.lines.map((l) => l.productId));
    const adj = await tx.stockAdjustment.create({ data: { outletId: actor.outletId, reason: body.reason, note: body.note, userId: actor.userId, overrideBy: approvals.overrideBy } });
    let valueTotal = 0n;
    for (const l of body.lines) {
      const p = byId.get(l.productId)!;
      const qty = q3(l.qty);
      const current = levels.get(p.id) ?? new Decimal(0);
      const ref = { refType: 'stock_adjustment', refId: adj.id, userId: actor.userId };
      let value: bigint;
      let unitCost: bigint;
      if (qty.lt(0)) {
        const r = await deductStock(tx, { outletId: actor.outletId, productId: p.id, qty: qty.neg(), currentQty: current, allowNegative: true, fallbackUnitCost: p.costPrice, type: 'adjustment', ref, batchIds: l.batchId ? [l.batchId] : undefined });
        levels.set(p.id, r.balanceAfter);
        value = -r.costTotal;
        unitCost = r.unitCost;
      } else {
        unitCost = l.unitCost !== undefined ? BigInt(l.unitCost) : p.costPrice;
        const r = await addStock(tx, { outletId: actor.outletId, productId: p.id, qty, currentQty: current, unitCost, type: 'adjustment', ref, batchId: l.batchId ?? null, trackBatches: p.trackBatches });
        levels.set(p.id, r.balanceAfter);
        value = mulQty(unitCost, qty);
      }
      valueTotal += value;
      await tx.stockAdjustmentLine.create({ data: { adjustmentId: adj.id, productId: p.id, qty: qstr(qty), unitCost, value } });
    }
    await tx.stockAdjustment.update({ where: { id: adj.id }, data: { valueTotal } });
    await approvals.consume(tx, `stock_adjustment:${adj.id}`);
    await audit(tx, actor, { action: 'inventory.adjustment', entity: 'stock_adjustment', entityId: adj.id, reason: `${body.reason}${body.note ? `: ${body.note}` : ''}`, overrideByUserId: approvals.overrideBy, after: { lines: body.lines, valueTotal } });
    return tx.stockAdjustment.findUniqueOrThrow({ where: { id: adj.id }, include: { lines: true } });
  });
}

export async function listAdjustments(q: { page: number; pageSize: number }) {
  const [items, total] = await Promise.all([
    prisma.stockAdjustment.findMany({ orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { lines: true } }),
    prisma.stockAdjustment.count(),
  ]);
  return { items, total };
}

// ── Stock takes ──

export async function startStockTake(actor: Actor, body: { categoryIds?: string[]; productIds?: string[]; note?: string }) {
  return withTx(async (tx) => {
    const where: Prisma.ProductWhereInput = { deletedAt: null, trackStock: true };
    if (body.productIds?.length) where.id = { in: body.productIds };
    else if (body.categoryIds?.length) where.categoryId = { in: body.categoryIds };
    const products = await tx.product.findMany({ where, select: { id: true } });
    if (products.length === 0) throw validation('No products in scope');
    const levels = await lockStockLevels(tx, actor.outletId, products.map((p) => p.id));
    const st = await tx.stockTake.create({
      data: {
        outletId: actor.outletId,
        scope: { categoryIds: body.categoryIds ?? [], productIds: body.productIds ?? [] },
        note: body.note,
        createdBy: actor.userId,
        lines: { create: products.map((p) => ({ productId: p.id, systemQty: qstr(levels.get(p.id) ?? 0) })) },
      },
      include: { lines: true },
    });
    await audit(tx, actor, { action: 'inventory.stocktake_start', entity: 'stock_take', entityId: st.id, after: { products: products.length } });
    return st;
  });
}

export async function getStockTake(id: string) {
  const st = await prisma.stockTake.findUnique({ where: { id }, include: { lines: true } });
  if (!st) throw notFound('Stock take');
  const prods = new Map((await prisma.product.findMany({ where: { id: { in: st.lines.map((l) => l.productId) } }, select: { id: true, name: true, sku: true, costPrice: true } })).map((p) => [p.id, p]));
  return { ...st, lines: st.lines.map((l) => ({ ...l, product: prods.get(l.productId) ?? null })).sort((a, b) => (a.product?.name ?? '').localeCompare(b.product?.name ?? '')) };
}

export async function updateCounts(actor: Actor, id: string, body: { counts: { productId: string; countedQty: number | null }[]; submit?: boolean; cancel?: boolean }) {
  return withTx(async (tx) => {
    const st = await tx.stockTake.findUnique({ where: { id } });
    if (!st) throw notFound('Stock take');
    if (st.status !== 'counting' && st.status !== 'submitted') throw conflict(`Stock take is ${st.status}`);
    for (const c of body.counts) {
      const n = await tx.stockTakeLine.updateMany({ where: { stockTakeId: id, productId: c.productId }, data: { countedQty: c.countedQty === null ? null : qstr(c.countedQty) } });
      if (n.count === 0) throw validation('Product is not in this stock take', [{ productId: c.productId }]);
    }
    if (body.cancel) await tx.stockTake.update({ where: { id }, data: { status: 'cancelled' } });
    else if (body.submit) await tx.stockTake.update({ where: { id }, data: { status: 'submitted' } });
    await audit(tx, actor, { action: 'inventory.stocktake_count', entity: 'stock_take', entityId: id, after: { counts: body.counts.length, submit: !!body.submit, cancel: !!body.cancel } });
    return tx.stockTake.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  });
}

/**
 * Approve: adjustment per line = counted − snapshot. Applied to the CURRENT qty, so sales made
 * while counting are kept: new qty = current + (counted − snapshot).
 */
export async function approveStockTake(actor: Actor, id: string) {
  return withTx(async (tx) => {
    const st = await tx.stockTake.findUnique({ where: { id }, include: { lines: true } });
    if (!st) throw notFound('Stock take');
    if (st.status !== 'counting' && st.status !== 'submitted') throw conflict(`Stock take is ${st.status}`);
    const counted = st.lines.filter((l) => l.countedQty !== null);
    const products = new Map((await tx.product.findMany({ where: { id: { in: counted.map((l) => l.productId) } } })).map((p) => [p.id, p]));
    const levels = await lockStockLevels(tx, st.outletId, counted.map((l) => l.productId));
    let totalValue = 0n;
    for (const l of counted) {
      const p = products.get(l.productId)!;
      const variance = dec(l.countedQty).minus(dec(l.systemQty));
      let value = 0n;
      if (!variance.eq(0)) {
        const current = levels.get(p.id) ?? new Decimal(0);
        const ref = { refType: 'stock_take', refId: st.id, userId: actor.userId };
        if (variance.lt(0)) {
          const r = await deductStock(tx, { outletId: st.outletId, productId: p.id, qty: variance.neg(), currentQty: current, allowNegative: true, fallbackUnitCost: p.costPrice, type: 'stock_take', ref });
          levels.set(p.id, r.balanceAfter);
          value = -r.costTotal;
        } else {
          const r = await addStock(tx, { outletId: st.outletId, productId: p.id, qty: variance, currentQty: current, unitCost: p.costPrice, type: 'stock_take', ref, trackBatches: p.trackBatches });
          levels.set(p.id, r.balanceAfter);
          value = mulQty(p.costPrice, variance);
        }
      }
      totalValue += value;
      await tx.stockTakeLine.update({ where: { id: l.id }, data: { variance: qstr(variance), varianceValue: value } });
    }
    await tx.stockTake.update({ where: { id }, data: { status: 'approved', approvedBy: actor.userId, approvedAt: new Date() } });
    await audit(tx, actor, { action: 'inventory.stocktake_approve', entity: 'stock_take', entityId: id, after: { lines: counted.length, varianceValue: totalValue } });
    return { ...(await getStockTakeTx(tx, id)), varianceValue: totalValue };
  });
}

async function getStockTakeTx(tx: Prisma.TransactionClient, id: string) {
  return tx.stockTake.findUniqueOrThrow({ where: { id }, include: { lines: true } });
}

export async function listStockTakes() {
  return prisma.stockTake.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { _count: { select: { lines: true } } } });
}

// ── Transfers ──

export async function createTransfer(actor: Actor, body: { toOutletId: string; fromOutletId?: string; note?: string; lines: { productId: string; qty: number }[] }) {
  const from = body.fromOutletId ?? actor.outletId;
  if (from === body.toOutletId) throw validation('Source and destination must differ');
  return withTx(async (tx) => {
    const to = await tx.outlet.findUnique({ where: { id: body.toOutletId } });
    if (!to) throw notFound('Destination outlet');
    const settings = await getSettings(tx);
    const transferNo = await nextDocNo(tx, 'TRF', ymdCompact(businessDate(new Date(), settings.locale.timezone)).slice(0, 4));
    const t = await tx.stockTransfer.create({
      data: { transferNo, fromOutletId: from, toOutletId: body.toOutletId, note: body.note, createdBy: actor.userId, lines: { create: body.lines.map((l) => ({ productId: l.productId, qty: qstr(l.qty) })) } },
      include: { lines: true },
    });
    await audit(tx, actor, { action: 'inventory.transfer_create', entity: 'stock_transfer', entityId: t.id, after: t });
    return t;
  });
}

export async function dispatchTransfer(actor: Actor, id: string) {
  const settings = await getSettings();
  return withTx(async (tx) => {
    const t = await tx.stockTransfer.findUnique({ where: { id }, include: { lines: true } });
    if (!t) throw notFound('Transfer');
    if (t.status !== 'draft') throw conflict(`Transfer is ${t.status}`);
    const products = new Map((await tx.product.findMany({ where: { id: { in: t.lines.map((l) => l.productId) } } })).map((p) => [p.id, p]));
    const levels = await lockStockLevels(tx, t.fromOutletId, t.lines.map((l) => l.productId));
    for (const l of t.lines) {
      const p = products.get(l.productId)!;
      const r = await deductStock(tx, {
        outletId: t.fromOutletId,
        productId: p.id,
        qty: dec(l.qty),
        currentQty: levels.get(p.id) ?? new Decimal(0),
        allowNegative: settings.stock.allowNegativeStock,
        fallbackUnitCost: p.costPrice,
        type: 'transfer_out',
        ref: { refType: 'stock_transfer', refId: t.id, userId: actor.userId },
      });
      levels.set(p.id, r.balanceAfter);
      const batchMeta = await tx.stockBatch.findMany({ where: { id: { in: r.allocations.map((a) => a.batchId) } } });
      await tx.stockTransferLine.update({
        where: { id: l.id },
        data: {
          batchAllocations: {
            batches: r.allocations.map((a) => {
              const b = batchMeta.find((x) => x.id === a.batchId);
              return { ...a, batchNo: b?.batchNo ?? null, expiryDate: b?.expiryDate ?? null };
            }),
            shortfall: r.shortfall.toFixed(3),
            fallbackUnitCost: Number(p.costPrice),
          } as any,
        },
      });
    }
    await tx.stockTransfer.update({ where: { id }, data: { status: 'dispatched', dispatchedBy: actor.userId, dispatchedAt: new Date() } });
    await audit(tx, actor, { action: 'inventory.transfer_dispatch', entity: 'stock_transfer', entityId: id });
    return tx.stockTransfer.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  });
}

export async function receiveTransfer(actor: Actor, id: string) {
  return withTx(async (tx) => {
    const t = await tx.stockTransfer.findUnique({ where: { id }, include: { lines: true } });
    if (!t) throw notFound('Transfer');
    if (t.status !== 'dispatched') throw conflict(`Transfer is ${t.status}`);
    const products = new Map((await tx.product.findMany({ where: { id: { in: t.lines.map((l) => l.productId) } } })).map((p) => [p.id, p]));
    const levels = await lockStockLevels(tx, t.toOutletId, t.lines.map((l) => l.productId));
    for (const l of t.lines) {
      const p = products.get(l.productId)!;
      const alloc = (l.batchAllocations as any) ?? { batches: [], shortfall: '0', fallbackUnitCost: Number(p.costPrice) };
      const parts: { qty: Decimal; unitCost: bigint; batchNo: string | null; expiry: Date | null }[] = [
        ...alloc.batches.map((b: any) => ({ qty: dec(b.qty), unitCost: BigInt(b.unitCost), batchNo: b.batchNo, expiry: b.expiryDate ? new Date(b.expiryDate) : null })),
      ];
      if (dec(alloc.shortfall).gt(0)) parts.push({ qty: dec(alloc.shortfall), unitCost: BigInt(alloc.fallbackUnitCost), batchNo: null, expiry: null });
      for (const part of parts) {
        const r = await addStock(tx, {
          outletId: t.toOutletId,
          productId: p.id,
          qty: part.qty,
          currentQty: levels.get(p.id) ?? new Decimal(0),
          unitCost: part.unitCost,
          type: 'transfer_in',
          ref: { refType: 'stock_transfer', refId: t.id, userId: actor.userId },
          newBatch: { batchNo: part.batchNo, expiryDate: part.expiry, grnLineId: null },
          trackBatches: p.trackBatches,
        });
        levels.set(p.id, r.balanceAfter);
      }
    }
    await tx.stockTransfer.update({ where: { id }, data: { status: 'received', receivedBy: actor.userId, receivedAt: new Date() } });
    await audit(tx, actor, { action: 'inventory.transfer_receive', entity: 'stock_transfer', entityId: id });
    return tx.stockTransfer.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  });
}

export async function listTransfers(q: { status?: string }) {
  return prisma.stockTransfer.findMany({ where: q.status ? { status: q.status as any } : {}, orderBy: { createdAt: 'desc' }, take: 200, include: { lines: true } });
}

export const _forTests = { AppError };
