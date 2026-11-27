import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { notFound } from '../../lib/errors';
import { respond, route } from '../../lib/http';
import { ListResult } from '../../lib/pagination';
import { PaginationQuery, z, zId, zPaymentMethod, zQty, zYmd } from '../../lib/zod';
import * as returns from '../returns/service';
import { CreateSaleBody, QuoteBody } from './schemas';
import * as svc from './service';

export const salesRouter = Router();
const base = '/sales';
const tags = ['Sales'];
const Id = z.object({ id: zId });

route(salesRouter, base, {
  method: 'post',
  path: '/quote',
  summary: 'Price a cart without saving (server-authoritative totals)',
  tags,
  body: QuoteBody,
  handler: ({ body, actor }) => svc.quote(actor, body),
});

route(salesRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Create a sale (idempotent by clientSaleId)',
  description:
    'Returns 201 with the sale. If clientSaleId already exists, returns 200 with the existing sale and meta.duplicate = true (DUPLICATE_SALE).',
  tags,
  permission: 'sale.create',
  status: 201,
  body: CreateSaleBody,
  handler: async ({ body, actor }) => {
    const r = await svc.createSale(actor, body);
    return r.duplicate ? respond(r.sale, { status: 200, meta: { duplicate: true, code: 'DUPLICATE_SALE' } }) : respond(r.sale, { status: 201 });
  },
});

route(salesRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List sales (cashiers with reports.view_own see their own)',
  tags,
  query: PaginationQuery.extend({
    from: zYmd.optional(),
    to: zYmd.optional(),
    customerId: zId.optional(),
    cashierId: zId.optional(),
    sessionId: zId.optional(),
    status: z.enum(['completed', 'voided', 'partially_returned', 'returned']).optional(),
    paymentMethod: zPaymentMethod.optional(),
  }),
  handler: async ({ query, actor }) => {
    const r = await svc.listSales(actor, query);
    return new ListResult(r.items, { page: query.page, pageSize: query.pageSize, total: r.total });
  },
});

route(salesRouter, base, {
  method: 'get',
  path: '/returns',
  summary: 'List returns',
  tags,
  query: PaginationQuery.extend({ from: zYmd.optional(), to: zYmd.optional() }),
  handler: async ({ query }) => {
    const r = await returns.listReturns(query);
    return new ListResult(r.items, { page: query.page, pageSize: query.pageSize, total: r.total });
  },
});

route(salesRouter, base, {
  method: 'get',
  path: '/by-receipt/:receiptNo',
  summary: 'Find a sale by receipt number',
  tags,
  params: z.object({ receiptNo: z.string().min(1).max(64) }),
  handler: ({ params }) => svc.saleByReceipt(params.receiptNo),
});

route(salesRouter, base, {
  method: 'get',
  path: '/:id',
  summary: 'Get sale (receipt data incl. customer credit)',
  tags,
  params: Id,
  handler: ({ params }) => svc.getSale(prisma, params.id),
});

route(salesRouter, base, {
  method: 'post',
  path: '/:id/void',
  summary: 'Void a sale (same open session; reason required)',
  tags,
  permission: 'sale.void',
  overridable: true,
  params: Id,
  body: z.object({ reason: z.string().min(3).max(500), overrideToken: z.string().optional() }),
  handler: ({ params, body, actor }) => returns.voidSale(actor, params.id, body.reason),
});

route(salesRouter, base, {
  method: 'post',
  path: '/:id/returns',
  summary: 'Return items (restock or damaged; refund cash/card/store credit/credit account)',
  tags,
  permission: 'sale.return',
  overridable: true,
  idempotent: true,
  status: 201,
  params: Id,
  body: z.object({
    lines: z.array(z.object({ saleLineId: zId, qty: zQty })).min(1),
    reason: z.string().min(3).max(500),
    restock: z.boolean().default(true),
    refundMethod: z.enum(['cash', 'card', 'store_credit', 'credit_account']).default('cash'),
    excessMethod: z.enum(['cash', 'card', 'store_credit']).optional(),
    sessionId: zId.optional(),
    overrideToken: z.string().optional(),
  }),
  handler: ({ params, body, actor }) => returns.createReturn(actor, params.id, body),
});

// ── Held bills (stored in the DB so they survive restarts) ──
export const heldBillsRouter = Router();

route(heldBillsRouter, '/held-bills', {
  method: 'get',
  path: '/',
  summary: 'Held bills of a register',
  tags: ['Held bills'],
  query: z.object({ registerId: zId.optional() }),
  handler: ({ query, actor }) =>
    prisma.heldBill.findMany({ where: { registerId: query.registerId ?? actor.registerId ?? undefined }, orderBy: { createdAt: 'asc' } }),
});

route(heldBillsRouter, '/held-bills', {
  method: 'post',
  path: '/',
  summary: 'Hold a bill',
  tags: ['Held bills'],
  permission: 'sale.hold',
  status: 201,
  body: z.object({
    registerId: zId.optional(),
    label: z.string().max(100).optional(),
    customerId: zId.nullable().optional(),
    payload: z.record(z.any()),
  }),
  handler: async ({ body, actor }) => {
    const registerId = body.registerId ?? actor.registerId;
    if (!registerId) throw notFound('Register');
    return prisma.heldBill.create({ data: { registerId, userId: actor.userId, label: body.label, customerId: body.customerId ?? null, payload: body.payload } });
  },
});

route(heldBillsRouter, '/held-bills', {
  method: 'delete',
  path: '/:id',
  summary: 'Delete (recall) a held bill',
  tags: ['Held bills'],
  permission: 'sale.hold',
  params: Id,
  handler: async ({ params }) => {
    const r = await prisma.heldBill.deleteMany({ where: { id: params.id } });
    if (r.count === 0) throw notFound('Held bill');
    return { id: params.id, deleted: true };
  },
});
