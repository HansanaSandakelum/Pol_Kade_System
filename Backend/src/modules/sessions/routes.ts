import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { route } from '../../lib/http';
import { ListResult } from '../../lib/pagination';
import { PaginationQuery, z, zCentsNonNeg, zCentsPos, zId, zYmd } from '../../lib/zod';
import * as svc from './service';

export const sessionsRouter = Router();
const base = '/register-sessions';
const Denoms = z.record(z.string().regex(/^\d+(\.\d+)?$/), z.number().int().min(0));
const Id = z.object({ id: zId });

route(sessionsRouter, base, {
  method: 'post',
  path: '/open',
  summary: 'Open a register session',
  tags: ['Register sessions'],
  permission: 'session.open_close',
  status: 201,
  body: z.object({ registerId: zId.optional(), openingFloat: zCentsNonNeg, openingDenoms: Denoms.nullable().optional(), note: z.string().max(500).optional() }),
  handler: ({ body, actor }) => svc.openSession(actor, body),
});

route(sessionsRouter, base, {
  method: 'get',
  path: '/current',
  summary: 'Current open session of a register (or null)',
  tags: ['Register sessions'],
  query: z.object({ registerId: zId.optional() }),
  handler: ({ query, actor }) => svc.currentSession(actor, query.registerId),
});

route(sessionsRouter, base, {
  method: 'post',
  path: '/:id/cash-movement',
  summary: 'Cash in / cash out (cash out needs expenses.cash_out)',
  tags: ['Register sessions'],
  permission: 'session.open_close',
  params: Id,
  status: 201,
  body: z.object({ type: z.enum(['in', 'out']), amount: zCentsPos, reason: z.string().min(1).max(500) }),
  handler: ({ params, body, actor }) => svc.addCashMovement(actor, params.id, body),
});

route(sessionsRouter, base, {
  method: 'get',
  path: '/:id/x-report',
  summary: 'X-report (live, session stays open)',
  tags: ['Register sessions'],
  params: Id,
  handler: ({ params }) => svc.sessionReport(prisma, params.id),
});

route(sessionsRouter, base, {
  method: 'post',
  path: '/:id/close',
  summary: 'Close session → Z-report (variance above alert needs manager override)',
  tags: ['Register sessions'],
  permission: 'session.open_close',
  params: Id,
  body: z.object({ countedCash: zCentsNonNeg, countedDenoms: Denoms.nullable().optional(), note: z.string().max(500).optional(), overrideToken: z.string().optional() }),
  handler: ({ params, body, actor }) => svc.closeSession(actor, params.id, body),
});

route(sessionsRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List sessions',
  tags: ['Register sessions'],
  query: PaginationQuery.extend({ from: zYmd.optional(), to: zYmd.optional(), registerId: zId.optional() }),
  handler: async ({ query }) => {
    const r = await svc.listSessions(query);
    return new ListResult(r.items, { page: query.page, pageSize: query.pageSize, total: r.total });
  },
});

route(sessionsRouter, base, {
  method: 'get',
  path: '/:id',
  summary: 'Session detail with Z-report',
  tags: ['Register sessions'],
  params: Id,
  handler: ({ params }) => svc.getSession(params.id),
});
