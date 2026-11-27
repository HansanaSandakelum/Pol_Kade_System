import { Router } from 'express';
import { route } from '../../lib/http';
import { ListResult } from '../../lib/pagination';
import { PaginationQuery, z, zCentsNonNeg, zCentsPos, zId, zYmd } from '../../lib/zod';
import * as svc from './service';

export const creditRouter = Router();
const base = '/credit';
const tags = ['Credit'];
const Cust = z.object({ customerId: zId });

route(creditRouter, base, {
  method: 'get',
  path: '/summary',
  summary: 'Credit dashboard summary',
  tags,
  handler: () => svc.summary(),
});

route(creditRouter, base, {
  method: 'get',
  path: '/accounts',
  summary: 'Credit accounts with computed status',
  tags,
  query: PaginationQuery.extend({ status: z.enum(['ok', 'due_soon', 'overdue', 'blocked']).optional() }),
  handler: async ({ query }) => {
    const r = await svc.listAccounts(query);
    return new ListResult(r.items, { page: query.page, pageSize: query.pageSize, total: r.total });
  },
});

route(creditRouter, base, {
  method: 'get',
  path: '/aging',
  summary: 'Aging buckets (Current / 1–30 / 31–60 / 61–90 / 90+)',
  tags,
  handler: () => svc.aging(),
});

route(creditRouter, base, {
  method: 'get',
  path: '/verify',
  summary: 'Integrity check: cached balance vs ledger vs bills (admin)',
  tags,
  permission: 'settings.manage',
  handler: () => svc.verify(),
});

route(creditRouter, base, {
  method: 'get',
  path: '/accounts/:customerId/ledger',
  summary: 'Ledger with running balance',
  tags,
  params: Cust,
  query: z.object({ from: zYmd.optional(), to: zYmd.optional() }),
  handler: ({ params, query }) => svc.ledger(params.customerId, query.from, query.to),
});

route(creditRouter, base, {
  method: 'get',
  path: '/accounts/:customerId/open-bills',
  summary: 'Open / partially paid bills',
  tags,
  params: Cust,
  handler: ({ params }) => svc.openBills(params.customerId),
});

route(creditRouter, base, {
  method: 'post',
  path: '/accounts/:customerId/payments',
  summary: 'Receive a credit payment (FIFO or manual allocation)',
  tags,
  permission: 'credit.receive_payment',
  idempotent: true,
  status: 201,
  params: Cust,
  body: z.object({
    amount: zCentsPos,
    method: z.enum(['cash', 'card', 'qr', 'bank']),
    reference: z.string().max(100).optional(),
    sessionId: zId.optional(),
    note: z.string().max(500).optional(),
    allocations: z.array(z.object({ billId: zId, amount: zCentsPos })).optional(),
  }),
  handler: ({ params, body, actor }) => svc.receivePayment(actor, params.customerId, body),
});

route(creditRouter, base, {
  method: 'post',
  path: '/accounts/:customerId/adjustments',
  summary: 'Adjustment (debit / credit) or write-off — reason required',
  tags,
  permission: 'credit.adjust',
  overridable: true,
  status: 201,
  params: Cust,
  body: z.object({
    type: z.enum(['debit', 'credit', 'write_off']),
    amount: zCentsPos,
    reason: z.string().min(3).max(500),
    billId: zId.optional(),
    overrideToken: z.string().optional(),
  }),
  handler: ({ params, body, actor }) => svc.adjust(actor, params.customerId, body),
});

route(creditRouter, base, {
  method: 'patch',
  path: '/accounts/:customerId',
  summary: 'Change limit / term / block / enable (creates the account if missing)',
  tags,
  permission: 'credit.limit_change',
  overridable: true,
  params: Cust,
  body: z.object({
    creditLimit: zCentsNonNeg.optional(),
    termDays: z.number().int().min(0).max(365).optional(),
    blocked: z.boolean().optional(),
    blockedReason: z.string().max(300).nullable().optional(),
    enabled: z.boolean().optional(),
    overrideToken: z.string().optional(),
  }),
  handler: ({ params, body, actor }) => svc.updateAccount(actor, params.customerId, body),
});

route(creditRouter, base, {
  method: 'get',
  path: '/accounts/:customerId/reminder-text',
  summary: 'Payment reminder text (from the settings template)',
  tags,
  params: Cust,
  handler: ({ params }) => svc.reminderText(params.customerId),
});
