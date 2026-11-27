import { prisma, withTx } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { addDays, businessDate, dateOnly } from '../../lib/dates';
import { dec, Decimal, q3, qstr } from '../../lib/decimal';
import { notFound, validation } from '../../lib/errors';
import { effectiveUnitCost, weightedAverageCost } from '../../lib/inventoryMath';
import { lockStockLevels, lockSupplier } from '../../lib/locks';
import { allocateProportional, decToCents, mulQty } from '../../lib/money';
import { nextDocNo } from '../../lib/sequences';
import type { Actor } from '../../middleware/auth';
import { addStock } from '../inventory/stock';
import { getSettings } from '../settings/service';
import { paySupplierTx, supplierLedger } from '../suppliers/service';

export interface GrnInput {
  supplierId: string;
  poId?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  discount?: number;
  paidAmount?: number;
  paymentMethod?: 'cash' | 'card' | 'bank' | 'qr';
  sessionId?: string;
  lines: { productId: string; qty: number; freeQty?: number; unitCost: number; batchNo?: string; expiryDate?: string; newSellingPrice?: number }[];
}

export async function createGrn(actor: Actor, body: GrnInput) {
  const settings = await getSettings();
  const today = businessDate(new Date(), settings.locale.timezone);
  return withTx(
    async (tx) => {
      const supplier = await tx.supplier.findFirst({ where: { id: body.supplierId, deletedAt: null } });
      if (!supplier) throw notFound('Supplier');
      const po = body.poId ? await tx.purchaseOrder.findUnique({ where: { id: body.poId }, include: { lines: true } }) : null;
      if (body.poId && !po) throw notFound('Purchase order');
      if (po && (po.status === 'cancelled' || po.status === 'received' || po.status === 'draft')) throw validation(`Purchase order is ${po.status}`);
      const products = new Map((await tx.product.findMany({ where: { id: { in: body.lines.map((l) => l.productId) }, deletedAt: null } })).map((p) => [p.id, p]));
      body.lines.forEach((l, i) => {
        if (!products.has(l.productId)) throw validation('Unknown product', [{ path: `lines.${i}.productId` }]);
      });

      const lineTotals = body.lines.map((l) => mulQty(BigInt(l.unitCost), q3(l.qty)));
      const subtotal = lineTotals.reduce((a, b) => a + b, 0n);
      const discount = BigInt(body.discount ?? 0);
      if (discount > subtotal) throw validation('Discount is more than the subtotal');
      const total = subtotal - discount;
      const discAlloc = allocateProportional(discount, lineTotals);

      const grnNo = await nextDocNo(tx, 'GRN', today.slice(0, 4));
      const dueDate = addDays(body.invoiceDate ?? today, supplier.paymentTermDays);
      const grn = await tx.grn.create({
        data: {
          grnNo,
          supplierId: supplier.id,
          poId: po?.id ?? null,
          outletId: actor.outletId,
          invoiceNo: body.invoiceNo,
          invoiceDate: body.invoiceDate ? dateOnly(body.invoiceDate) : null,
          dueDate: dateOnly(dueDate),
          subtotal,
          discount,
          total,
          receivedBy: actor.userId,
        },
      });

      const levels = await lockStockLevels(tx, actor.outletId, body.lines.map((l) => l.productId));
      const costNow = new Map([...products.values()].map((p) => [p.id, p.costPrice]));
      for (let i = 0; i < body.lines.length; i++) {
        const l = body.lines[i];
        const p = products.get(l.productId)!;
        const qty = q3(l.qty);
        const free = q3(l.freeQty ?? 0);
        const received = qty.plus(free);
        const netValue = lineTotals[i] - discAlloc[i];
        const unitCost = received.gt(0) ? decToCents(dec(netValue.toString()).div(received)) : effectiveUnitCost(qty, free, BigInt(l.unitCost));
        const gl = await tx.grnLine.create({
          data: {
            grnId: grn.id,
            productId: p.id,
            qty: qstr(qty),
            freeQty: qstr(free),
            unitCost: BigInt(l.unitCost),
            lineTotal: lineTotals[i],
            batchNo: l.batchNo ?? null,
            expiryDate: l.expiryDate ? dateOnly(l.expiryDate) : null,
            newSellingPrice: l.newSellingPrice !== undefined ? BigInt(l.newSellingPrice) : null,
          },
        });
        const current = levels.get(p.id) ?? new Decimal(0);
        const newCost = weightedAverageCost(current, costNow.get(p.id)!, received, netValue);
        costNow.set(p.id, newCost);
        if (p.trackStock) {
          const r = await addStock(tx, {
            outletId: actor.outletId,
            productId: p.id,
            qty: received,
            currentQty: current,
            unitCost,
            type: 'grn',
            ref: { refType: 'grn', refId: grn.id, userId: actor.userId },
            newBatch: { batchNo: l.batchNo ?? null, expiryDate: l.expiryDate ? dateOnly(l.expiryDate) : null, grnLineId: gl.id },
            trackBatches: p.trackBatches,
          });
          levels.set(p.id, r.balanceAfter);
          // the shared "no-batch" batch carries the weighted average cost
          const b = await tx.stockBatch.findUniqueOrThrow({ where: { id: r.batchId } });
          if (b.grnLineId === null) await tx.stockBatch.update({ where: { id: b.id }, data: { unitCost: newCost } });
        }
        const priceUpdate = l.newSellingPrice !== undefined && BigInt(l.newSellingPrice) !== p.sellingPrice;
        await tx.product.update({ where: { id: p.id }, data: { costPrice: newCost, ...(priceUpdate ? { sellingPrice: BigInt(l.newSellingPrice!) } : {}) } });
        if (priceUpdate) {
          await audit(tx, actor, { action: 'product.price_change', entity: 'product', entityId: p.id, before: { sellingPrice: p.sellingPrice }, after: { sellingPrice: l.newSellingPrice, via: grnNo } });
        }
        await tx.productSupplier.upsert({
          where: { productId_supplierId: { productId: p.id, supplierId: supplier.id } },
          create: { productId: p.id, supplierId: supplier.id, lastCost: BigInt(l.unitCost) },
          update: { lastCost: BigInt(l.unitCost) },
        });
      }

      // Purchase order progress.
      if (po) {
        for (const l of body.lines) {
          const pl = po.lines.find((x) => x.productId === l.productId && dec(x.qtyReceived).lt(dec(x.qtyOrdered))) ?? po.lines.find((x) => x.productId === l.productId);
          if (pl) {
            await tx.purchaseOrderLine.update({ where: { id: pl.id }, data: { qtyReceived: { increment: qstr(q3(l.qty).plus(q3(l.freeQty ?? 0))) } } });
          }
        }
        const lines = await tx.purchaseOrderLine.findMany({ where: { poId: po.id } });
        const done = lines.every((x) => dec(x.qtyReceived).gte(dec(x.qtyOrdered)));
        await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: done ? 'received' : 'partially_received' } });
      }

      // Supplier ledger (+ optional payment on receipt).
      const locked = await lockSupplier(tx, supplier.id);
      let balance = await supplierLedger(tx, supplier.id, locked!.balance, { type: 'grn', refType: 'grn', refId: grn.id, referenceNo: body.invoiceNo ?? grnNo, credit: total, userId: actor.userId });
      if (body.paidAmount && body.paidAmount > 0) {
        if (BigInt(body.paidAmount) > total) throw validation('Paid amount is more than the GRN total');
        const r = await paySupplierTx(tx, actor, supplier.id, balance, {
          amount: body.paidAmount,
          method: body.paymentMethod ?? 'cash',
          sessionId: body.sessionId,
          reference: body.invoiceNo ?? grnNo,
          allocations: [{ grnId: grn.id, amount: body.paidAmount }],
        });
        balance = r.balance;
      }
      await audit(tx, actor, { action: 'grn.create', entity: 'grn', entityId: grn.id, after: { grnNo, supplierId: supplier.id, total, lines: body.lines.length } });
      return tx.grn.findUniqueOrThrow({ where: { id: grn.id }, include: { lines: true } });
    },
    { timeout: 60_000 },
  );
}

export async function listGrns(q: { supplierId?: string; status?: string; page: number; pageSize: number; search?: string }) {
  const where: any = {};
  if (q.supplierId) where.supplierId = q.supplierId;
  if (q.status) where.status = q.status;
  if (q.search) where.OR = [{ grnNo: { contains: q.search, mode: 'insensitive' } }, { invoiceNo: { contains: q.search, mode: 'insensitive' } }];
  const [items, total] = await Promise.all([
    prisma.grn.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.grn.count({ where }),
  ]);
  const suppliers = new Map((await prisma.supplier.findMany({ where: { id: { in: items.map((g) => g.supplierId) } }, select: { id: true, name: true } })).map((s) => [s.id, s]));
  return { items: items.map((g) => ({ ...g, supplier: suppliers.get(g.supplierId) ?? null })), total };
}

export async function getGrn(id: string) {
  const g = await prisma.grn.findUnique({ where: { id }, include: { lines: true } });
  if (!g) throw notFound('GRN');
  const [supplier, products] = await Promise.all([
    prisma.supplier.findUnique({ where: { id: g.supplierId }, select: { id: true, name: true } }),
    prisma.product.findMany({ where: { id: { in: g.lines.map((l) => l.productId) } }, select: { id: true, name: true, sku: true } }),
  ]);
  const pm = new Map(products.map((p) => [p.id, p]));
  return { ...g, supplier, lines: g.lines.map((l) => ({ ...l, product: pm.get(l.productId) ?? null })) };
}
