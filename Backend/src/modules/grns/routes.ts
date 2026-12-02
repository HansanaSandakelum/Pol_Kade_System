import { Router } from 'express';
import { route } from '../../lib/http';
import { ListResult } from '../../lib/pagination';
import { PaginationQuery, z, zCentsNonNeg, zCentsPos, zId, zYmd } from '../../lib/zod';
import * as svc from './service';

export const grnsRouter = Router();
const base = '/grns';
const tags = ['GRN'];

route(grnsRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Receive goods (GRN): batches, stock, weighted average cost, supplier ledger',
  tags,
  permission: 'purchases.manage',
  idempotent: true,
  status: 201,
  body: z.object({
    supplierId: zId,
    poId: zId.optional(),
    invoiceNo: z.string().max(64).optional(),
    invoiceDate: zYmd.optional(),
    discount: zCentsNonNeg.optional(),
    paidAmount: zCentsNonNeg.optional(),
    paymentMethod: z.enum(['cash', 'card', 'bank', 'qr']).optional(),
    payments: z.array(z.object({
      amount: zCentsPos,
      method: z.enum(['cash', 'card', 'cheque', 'bank', 'qr']),
      reference: z.string().trim().max(100).optional(),
      note: z.string().trim().max(500).optional(),
    })).max(4).optional(),
    sessionId: zId.optional(),
    lines: z
      .array(
        z.object({
          productId: zId,
          qty: z.number().min(0),
          freeQty: z.number().min(0).optional(),
          unitCost: zCentsNonNeg,
          batchNo: z.string().max(64).optional(),
          expiryDate: zYmd.optional(),
          reorderLevel: z.number().min(0).optional(),
          newSellingPrice: zCentsNonNeg.optional(),
        }),
      )
      .min(1),
  }),
  handler: ({ body, actor }) => svc.createGrn(actor, body),
});

route(grnsRouter, base, {
  method: 'post',
  path: '/:id/payments',
  summary: 'Pay an outstanding GRN with one or more tenders',
  tags,
  permission: 'purchases.manage',
  idempotent: true,
  status: 201,
  params: z.object({ id: zId }),
  body: z.object({
    payments: z.array(z.object({
      amount: zCentsPos,
      method: z.enum(['cash', 'card', 'cheque', 'bank']),
      reference: z.string().trim().max(100).optional(),
      note: z.string().trim().max(500).optional(),
    })).min(1).max(4),
    sessionId: zId.optional(),
  }),
  handler: ({ params, body, actor }) => svc.payGrn(actor, params.id, body),
});

route(grnsRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List GRNs',
  tags,
  query: PaginationQuery.extend({ supplierId: zId.optional(), status: z.enum(['unpaid', 'partial', 'paid']).optional() }),
  handler: async ({ query }) => {
    const r = await svc.listGrns(query);
    return new ListResult(r.items, { page: query.page, pageSize: query.pageSize, total: r.total });
  },
});

route(grnsRouter, base, {
  method: 'get',
  path: '/:id',
  summary: 'GRN detail',
  tags,
  params: z.object({ id: zId }),
  handler: ({ params }) => svc.getGrn(params.id),
});
