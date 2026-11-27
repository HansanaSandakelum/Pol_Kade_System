import { Router } from 'express';
import { route } from '../../lib/http';
import { ListResult } from '../../lib/pagination';
import { PaginationQuery, z, zCentsNonNeg, zId, zYmd } from '../../lib/zod';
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
          newSellingPrice: zCentsNonNeg.optional(),
        }),
      )
      .min(1),
  }),
  handler: ({ body, actor }) => svc.createGrn(actor, body),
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
