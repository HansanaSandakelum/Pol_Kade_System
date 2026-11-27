import { Router } from 'express';
import { prisma, withTx } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { businessDate } from '../../lib/dates';
import { Decimal, q3, qstr } from '../../lib/decimal';
import { notFound, validation } from '../../lib/errors';
import { route } from '../../lib/http';
import { listResult, pageArgs } from '../../lib/pagination';
import { lockStockLevels, lockSupplier } from '../../lib/locks';
import { mulQty } from '../../lib/money';
import { nextDocNo } from '../../lib/sequences';
import { PaginationQuery, z, zCentsNonNeg, zId, zQty } from '../../lib/zod';
import { deductStock } from '../inventory/stock';
import { getSettings } from '../settings/service';
import { grnPayStatus, supplierLedger } from '../suppliers/service';

export const supplierReturnsRouter = Router();
const base = '/supplier-returns';
const tags = ['Supplier returns'];

route(supplierReturnsRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Return goods to a supplier (stock out, reduces what we owe)',
  tags,
  permission: 'purchases.manage',
  status: 201,
  body: z.object({
    supplierId: zId,
    grnId: zId.optional(),
    reason: z.string().min(3).max(500),
    lines: z.array(z.object({ productId: zId, qty: zQty, unitCost: zCentsNonNeg.optional(), batchId: zId.optional() })).min(1),
  }),
  handler: async ({ body, actor }) => {
    const settings = await getSettings();
    return withTx(async (tx) => {
      const supplier = await tx.supplier.findFirst({ where: { id: body.supplierId, deletedAt: null } });
      if (!supplier) throw notFound('Supplier');
      const grn = body.grnId ? await tx.grn.findUnique({ where: { id: body.grnId } }) : null;
      if (body.grnId && (!grn || grn.supplierId !== supplier.id)) throw validation('GRN does not belong to this supplier');
      const products = new Map((await tx.product.findMany({ where: { id: { in: body.lines.map((l) => l.productId) } } })).map((p) => [p.id, p]));
      const levels = await lockStockLevels(tx, actor.outletId, body.lines.map((l) => l.productId));
      const returnNo = await nextDocNo(tx, 'SRN', businessDate(new Date(), settings.locale.timezone).slice(0, 4));
      const sr = await tx.supplierReturn.create({ data: { returnNo, supplierId: supplier.id, outletId: actor.outletId, grnId: grn?.id ?? null, reason: body.reason, total: 0n, userId: actor.userId } });
      let total = 0n;
      for (const l of body.lines) {
        const p = products.get(l.productId);
        if (!p) throw validation('Unknown product');
        const qty = q3(l.qty);
        let allocations: unknown = null;
        let unitCost = l.unitCost !== undefined ? BigInt(l.unitCost) : p.costPrice;
        if (p.trackStock) {
          const r = await deductStock(tx, {
            outletId: actor.outletId,
            productId: p.id,
            qty,
            currentQty: levels.get(p.id) ?? new Decimal(0),
            allowNegative: settings.stock.allowNegativeStock,
            fallbackUnitCost: p.costPrice,
            type: 'supplier_return',
            ref: { refType: 'supplier_return', refId: sr.id, userId: actor.userId },
            batchIds: l.batchId ? [l.batchId] : undefined,
          });
          levels.set(p.id, r.balanceAfter);
          allocations = { batches: r.allocations, shortfall: r.shortfall.toFixed(3) };
          if (l.unitCost === undefined) unitCost = r.unitCost;
        }
        const lineTotal = mulQty(unitCost, qty);
        total += lineTotal;
        await tx.supplierReturnLine.create({ data: { supplierReturnId: sr.id, productId: p.id, qty: qstr(qty), unitCost, lineTotal, batchAllocations: allocations as any } });
      }
      await tx.supplierReturn.update({ where: { id: sr.id }, data: { total } });
      if (grn) {
        const returnedAmount = grn.returnedAmount + total;
        await tx.grn.update({ where: { id: grn.id }, data: { returnedAmount, status: grnPayStatus({ ...grn, returnedAmount }) } });
      }
      const locked = await lockSupplier(tx, supplier.id);
      await supplierLedger(tx, supplier.id, locked!.balance, { type: 'return', refType: 'supplier_return', refId: sr.id, referenceNo: returnNo, debit: total, userId: actor.userId, note: body.reason });
      await audit(tx, actor, { action: 'supplier.return', entity: 'supplier_return', entityId: sr.id, reason: body.reason, after: { returnNo, total } });
      return tx.supplierReturn.findUniqueOrThrow({ where: { id: sr.id }, include: { lines: true } });
    });
  },
});

route(supplierReturnsRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List supplier returns',
  tags,
  query: PaginationQuery.extend({ supplierId: zId.optional() }),
  handler: async ({ query }) => {
    const where = query.supplierId ? { supplierId: query.supplierId } : {};
    const [items, total] = await Promise.all([prisma.supplierReturn.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(query), include: { lines: true } }), prisma.supplierReturn.count({ where })]);
    return listResult(items, query, total);
  },
});
