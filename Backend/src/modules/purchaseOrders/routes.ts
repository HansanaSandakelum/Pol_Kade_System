import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { businessDate, dateOnly } from '../../lib/dates';
import { dec, Decimal, qstr } from '../../lib/decimal';
import { conflict, notFound } from '../../lib/errors';
import { route } from '../../lib/http';
import { listResult, pageArgs } from '../../lib/pagination';
import { mulQty } from '../../lib/money';
import { nextDocNo } from '../../lib/sequences';
import { PaginationQuery, z, zCentsNonNeg, zId, zQty, zYmd } from '../../lib/zod';
import { getSettings } from '../settings/service';

export const purchaseOrdersRouter = Router();
const base = '/purchase-orders';
const tags = ['Purchase orders'];
const Id = z.object({ id: zId });
const Lines = z.array(z.object({ productId: zId, qtyOrdered: zQty, unitCost: zCentsNonNeg })).min(1);

const TRANSITIONS: Record<string, string[]> = {
  draft: ['ordered', 'cancelled'],
  ordered: ['dispatched', 'cancelled', 'draft'],
  dispatched: ['cancelled'],
  partially_received: ['received', 'cancelled'],
  received: [],
  cancelled: [],
};

const totalOf = (lines: { qtyOrdered: number; unitCost: number }[]) => lines.reduce((a, l) => a + mulQty(BigInt(l.unitCost), l.qtyOrdered), 0n);

route(purchaseOrdersRouter, base, {
  method: 'get',
  path: '/suggest',
  summary: 'Reorder suggestions (qty ≤ reorder level), grouped by last supplier',
  tags,
  handler: async ({ actor }) => {
    const rows = await prisma.$queryRaw<any[]>`
      SELECT p.id AS "productId", p.sku, p.name, coalesce(s.qty,0) AS qty, p.reorder_level AS "reorderLevel", p.reorder_qty AS "reorderQty",
             p.cost_price AS "costPrice", ps.supplier_id AS "supplierId", sup.name AS "supplierName", ps.last_cost AS "lastCost"
      FROM products p
      LEFT JOIN stock_levels s ON s.product_id = p.id AND s.outlet_id = ${actor.outletId}::uuid
      LEFT JOIN LATERAL (SELECT supplier_id, last_cost FROM product_suppliers WHERE product_id = p.id ORDER BY last_cost NULLS LAST LIMIT 1) ps ON true
      LEFT JOIN suppliers sup ON sup.id = ps.supplier_id
      WHERE p.deleted_at IS NULL AND p.active AND p.track_stock AND coalesce(s.qty,0) <= p.reorder_level
      ORDER BY sup.name NULLS LAST, p.name`;
    const items = rows.map((r) => {
      const qty = dec(r.qty);
      const level = dec(r.reorderLevel);
      const rq = dec(r.reorderQty);
      const suggested = rq.gt(0) ? Decimal.max(rq, level.minus(qty)) : Decimal.max(level.mul(2).minus(qty), 1);
      return {
        ...r,
        qty: qty.toNumber(),
        reorderLevel: level.toNumber(),
        reorderQty: rq.toNumber(),
        suggestedQty: suggested.toNumber(),
        unitCost: Number(r.lastCost ?? r.costPrice),
        costPrice: Number(r.costPrice),
        lastCost: r.lastCost === null ? null : Number(r.lastCost),
      };
    });
    const groups = new Map<string, { supplierId: string | null; supplierName: string | null; items: typeof items }>();
    for (const i of items) {
      const k = i.supplierId ?? 'none';
      if (!groups.has(k)) groups.set(k, { supplierId: i.supplierId, supplierName: i.supplierName, items: [] });
      groups.get(k)!.items.push(i);
    }
    return { count: items.length, groups: [...groups.values()] };
  },
});

route(purchaseOrdersRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List purchase orders',
  tags,
  query: PaginationQuery.extend({ status: z.enum(['draft', 'ordered', 'dispatched', 'partially_received', 'received', 'cancelled']).optional(), supplierId: zId.optional() }),
  handler: async ({ query }) => {
    const where: any = {};
    if (query.status) where.status = query.status;
    if (query.supplierId) where.supplierId = query.supplierId;
    if (query.search) where.poNo = { contains: query.search, mode: 'insensitive' };
    const [items, total] = await Promise.all([prisma.purchaseOrder.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(query), include: { lines: true } }), prisma.purchaseOrder.count({ where })]);
    const sup = new Map((await prisma.supplier.findMany({ where: { id: { in: items.map((i) => i.supplierId) } }, select: { id: true, name: true } })).map((s) => [s.id, s]));
    return listResult(items.map((i) => ({ ...i, supplier: sup.get(i.supplierId) ?? null })), query, total);
  },
});

route(purchaseOrdersRouter, base, {
  method: 'get',
  path: '/:id',
  summary: 'Purchase order detail',
  tags,
  params: Id,
  handler: async ({ params }) => {
    const po = await prisma.purchaseOrder.findUnique({ where: { id: params.id }, include: { lines: true } });
    if (!po) throw notFound('Purchase order');
    const products = new Map((await prisma.product.findMany({ where: { id: { in: po.lines.map((l) => l.productId) } }, select: { id: true, name: true, sku: true } })).map((p) => [p.id, p]));
    const supplier = await prisma.supplier.findUnique({ where: { id: po.supplierId }, select: { id: true, name: true, phone: true } });
    return { ...po, supplier, lines: po.lines.map((l) => ({ ...l, product: products.get(l.productId) ?? null })) };
  },
});

route(purchaseOrdersRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Create purchase order (draft)',
  tags,
  permission: 'purchases.manage',
  status: 201,
  body: z.object({ supplierId: zId, expectedDate: zYmd.optional(), notes: z.string().max(1000).optional(), lines: Lines }),
  handler: async ({ body, actor }) => {
    const settings = await getSettings();
    return prisma.$transaction(async (tx) => {
      const poNo = await nextDocNo(tx, 'PO', businessDate(new Date(), settings.locale.timezone).slice(0, 4));
      const po = await tx.purchaseOrder.create({
        data: {
          poNo,
          supplierId: body.supplierId,
          outletId: actor.outletId,
          expectedDate: body.expectedDate ? dateOnly(body.expectedDate) : null,
          notes: body.notes,
          total: totalOf(body.lines),
          createdBy: actor.userId,
          lines: { create: body.lines.map((l) => ({ productId: l.productId, qtyOrdered: qstr(l.qtyOrdered), unitCost: BigInt(l.unitCost) })) },
        },
        include: { lines: true },
      });
      await audit(tx, actor, { action: 'po.create', entity: 'purchase_order', entityId: po.id, after: po });
      return po;
    });
  },
});

route(purchaseOrdersRouter, base, {
  method: 'patch',
  path: '/:id',
  summary: 'Edit a draft purchase order',
  tags,
  permission: 'purchases.manage',
  params: Id,
  body: z.object({ expectedDate: zYmd.nullable().optional(), notes: z.string().max(1000).nullable().optional(), lines: Lines.optional() }),
  handler: ({ params, body, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.purchaseOrder.findUnique({ where: { id: params.id }, include: { lines: true } });
      if (!before) throw notFound('Purchase order');
      if (before.status !== 'draft' && body.lines) throw conflict('Only draft orders can change lines');
      if (body.lines) {
        await tx.purchaseOrderLine.deleteMany({ where: { poId: params.id } });
        await tx.purchaseOrderLine.createMany({ data: body.lines.map((l) => ({ poId: params.id, productId: l.productId, qtyOrdered: qstr(l.qtyOrdered), unitCost: BigInt(l.unitCost) })) });
      }
      const po = await tx.purchaseOrder.update({
        where: { id: params.id },
        data: {
          expectedDate: body.expectedDate === undefined ? undefined : body.expectedDate ? dateOnly(body.expectedDate) : null,
          notes: body.notes,
          total: body.lines ? totalOf(body.lines) : undefined,
        },
        include: { lines: true },
      });
      await audit(tx, actor, { action: 'po.update', entity: 'purchase_order', entityId: po.id, before, after: po });
      return po;
    }),
});

route(purchaseOrdersRouter, base, {
  method: 'post',
  path: '/:id/status',
  summary: 'Change status (draft → ordered → dispatched; cancel)',
  tags,
  permission: 'purchases.manage',
  params: Id,
  body: z.object({ status: z.enum(['draft', 'ordered', 'dispatched', 'cancelled', 'received']) }),
  handler: ({ params, body, actor }) =>
    prisma.$transaction(async (tx) => {
      const po = await tx.purchaseOrder.findUnique({ where: { id: params.id } });
      if (!po) throw notFound('Purchase order');
      if (!TRANSITIONS[po.status]?.includes(body.status)) throw conflict(`Cannot change ${po.status} → ${body.status}`);
      const updated = await tx.purchaseOrder.update({ where: { id: params.id }, data: { status: body.status } });
      await audit(tx, actor, { action: 'po.status', entity: 'purchase_order', entityId: po.id, before: { status: po.status }, after: { status: body.status } });
      return updated;
    }),
});

route(purchaseOrdersRouter, base, {
  method: 'delete',
  path: '/:id',
  summary: 'Delete a draft (others are cancelled instead)',
  tags,
  permission: 'purchases.manage',
  params: Id,
  handler: ({ params, actor }) =>
    prisma.$transaction(async (tx) => {
      const po = await tx.purchaseOrder.findUnique({ where: { id: params.id } });
      if (!po) throw notFound('Purchase order');
      if (po.status === 'draft') await tx.purchaseOrder.delete({ where: { id: params.id } });
      else if (['ordered', 'dispatched'].includes(po.status)) await tx.purchaseOrder.update({ where: { id: params.id }, data: { status: 'cancelled' } });
      else throw conflict(`A ${po.status} order cannot be deleted`);
      await audit(tx, actor, { action: 'po.delete', entity: 'purchase_order', entityId: params.id, before: po });
      return { id: params.id, deleted: po.status === 'draft', cancelled: po.status !== 'draft' };
    }),
});
