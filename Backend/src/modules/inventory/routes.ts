import { Router } from 'express';
import { route } from '../../lib/http';
import { ListResult } from '../../lib/pagination';
import { PaginationQuery, z, zBoolQ, zCentsNonNeg, zId, zQty, zSignedQty, zYmd } from '../../lib/zod';
import * as svc from './service';

export const inventoryRouter = Router();
const base = '/inventory';
const tags = ['Inventory'];
const Id = z.object({ id: zId });
const list = <T>(r: { items: T[]; total: number }, q: { page: number; pageSize: number }) => new ListResult(r.items, { page: q.page, pageSize: q.pageSize, total: r.total });

route(inventoryRouter, base, {
  method: 'get',
  path: '/stock',
  summary: 'Stock on hand with values',
  tags,
  query: PaginationQuery.extend({ categoryId: zId.optional(), lowStock: zBoolQ.optional() }),
  handler: async ({ query, actor }) => list(await svc.stockList(actor.outletId, query), query),
});

route(inventoryRouter, base, {
  method: 'get',
  path: '/movements',
  summary: 'Stock movements',
  tags,
  query: PaginationQuery.extend({
    productId: zId.optional(),
    type: z.enum(['sale', 'return', 'grn', 'adjustment', 'transfer_out', 'transfer_in', 'stock_take', 'supplier_return', 'void']).optional(),
    from: zYmd.optional(),
    to: zYmd.optional(),
  }),
  handler: async ({ query, actor }) => list(await svc.movements(actor.outletId, query), query),
});

route(inventoryRouter, base, {
  method: 'get',
  path: '/batches',
  summary: 'Batches (FEFO order); ?expiringWithinDays=',
  tags,
  query: PaginationQuery.extend({ productId: zId.optional(), expiringWithinDays: z.coerce.number().int().min(0).optional(), includeEmpty: zBoolQ.optional() }),
  handler: async ({ query, actor }) => list(await svc.batches(actor.outletId, query), query),
});

route(inventoryRouter, base, {
  method: 'post',
  path: '/adjustments',
  summary: 'Stock adjustment (negative qty consumes batches FEFO)',
  tags,
  permission: 'inventory.adjust',
  overridable: true,
  status: 201,
  body: z.object({
    reason: z.enum(['damaged', 'expired', 'theft', 'own_use', 'correction']),
    note: z.string().max(500).optional(),
    lines: z.array(z.object({ productId: zId, qty: zSignedQty, batchId: zId.optional(), unitCost: zCentsNonNeg.optional() })).min(1),
    overrideToken: z.string().optional(),
  }),
  handler: ({ body, actor }) => svc.createAdjustment(actor, body),
});

route(inventoryRouter, base, {
  method: 'get',
  path: '/adjustments',
  summary: 'List adjustments',
  tags,
  query: PaginationQuery,
  handler: async ({ query }) => list(await svc.listAdjustments(query), query),
});

route(inventoryRouter, base, {
  method: 'post',
  path: '/stock-takes',
  summary: 'Start a stock take (snapshots system qty)',
  tags,
  permission: 'inventory.adjust',
  status: 201,
  body: z.object({ categoryIds: z.array(zId).optional(), productIds: z.array(zId).optional(), note: z.string().max(500).optional() }),
  handler: ({ body, actor }) => svc.startStockTake(actor, body),
});

route(inventoryRouter, base, {
  method: 'get',
  path: '/stock-takes',
  summary: 'List stock takes',
  tags,
  handler: () => svc.listStockTakes(),
});

route(inventoryRouter, base, {
  method: 'get',
  path: '/stock-takes/:id',
  summary: 'Stock take with lines',
  tags,
  params: Id,
  handler: ({ params }) => svc.getStockTake(params.id),
});

route(inventoryRouter, base, {
  method: 'patch',
  path: '/stock-takes/:id',
  summary: 'Enter counts (submit / cancel)',
  tags,
  permission: 'inventory.adjust',
  params: Id,
  body: z.object({
    counts: z.array(z.object({ productId: zId, countedQty: z.number().min(0).nullable() })).default([]),
    submit: z.boolean().optional(),
    cancel: z.boolean().optional(),
  }),
  handler: ({ params, body, actor }) => svc.updateCounts(actor, params.id, body),
});

route(inventoryRouter, base, {
  method: 'post',
  path: '/stock-takes/:id/approve',
  summary: 'Approve stock take → adjustments for variances',
  tags,
  permission: 'inventory.stocktake_approve',
  params: Id,
  handler: ({ params, actor }) => svc.approveStockTake(actor, params.id),
});

route(inventoryRouter, base, {
  method: 'post',
  path: '/transfers',
  summary: 'Create stock transfer (draft)',
  tags,
  permission: 'inventory.adjust',
  status: 201,
  body: z.object({ toOutletId: zId, fromOutletId: zId.optional(), note: z.string().max(500).optional(), lines: z.array(z.object({ productId: zId, qty: zQty })).min(1) }),
  handler: ({ body, actor }) => svc.createTransfer(actor, body),
});

route(inventoryRouter, base, {
  method: 'get',
  path: '/transfers',
  summary: 'List transfers',
  tags,
  query: z.object({ status: z.enum(['draft', 'dispatched', 'received', 'cancelled']).optional() }),
  handler: ({ query }) => svc.listTransfers(query),
});

route(inventoryRouter, base, {
  method: 'post',
  path: '/transfers/:id/dispatch',
  summary: 'Dispatch: deducts from the source outlet',
  tags,
  permission: 'inventory.adjust',
  params: Id,
  handler: ({ params, actor }) => svc.dispatchTransfer(actor, params.id),
});

route(inventoryRouter, base, {
  method: 'post',
  path: '/transfers/:id/receive',
  summary: 'Receive: adds to the destination with the same cost/batches',
  tags,
  permission: 'inventory.adjust',
  params: Id,
  handler: ({ params, actor }) => svc.receiveTransfer(actor, params.id),
});
