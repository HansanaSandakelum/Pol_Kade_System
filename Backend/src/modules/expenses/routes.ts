import { Router } from 'express';
import { prisma, withTx } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { businessDate, dateOnly } from '../../lib/dates';
import { AppError, notFound } from '../../lib/errors';
import { route } from '../../lib/http';
import { listResult, pageArgs } from '../../lib/pagination';
import { lockSession } from '../../lib/locks';
import { Approvals } from '../../lib/override';
import { PaginationQuery, z, zCentsPos, zId, zYmd } from '../../lib/zod';
import { getSettings } from '../settings/service';

export const expensesRouter = Router();
const base = '/expenses';
const tags = ['Expenses'];
const Id = z.object({ id: zId });

const ExpenseBody = z.object({
  categoryId: zId,
  amount: zCentsPos,
  method: z.enum(['cash', 'card', 'bank', 'qr']),
  /** cash paid from the drawer of this open session (needs expenses.cash_out) */
  paidFromSessionId: zId.nullable().optional(),
  note: z.string().max(500).optional(),
  businessDate: zYmd.optional(),
  overrideToken: z.string().optional(),
});

route(expensesRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List expenses',
  tags,
  query: PaginationQuery.extend({ from: zYmd.optional(), to: zYmd.optional(), categoryId: zId.optional() }),
  handler: async ({ query }) => {
    const where: any = { deletedAt: null };
    if (query.categoryId) where.categoryId = query.categoryId;
    if (query.from || query.to) where.businessDate = { gte: query.from ? dateOnly(query.from) : undefined, lte: query.to ? dateOnly(query.to) : undefined };
    if (query.search) where.note = { contains: query.search, mode: 'insensitive' };
    const [items, total, sum] = await Promise.all([
      prisma.expense.findMany({ where, orderBy: [{ businessDate: 'desc' }, { createdAt: 'desc' }], ...pageArgs(query), include: { category: true } }),
      prisma.expense.count({ where }),
      prisma.expense.aggregate({ where, _sum: { amount: true } }),
    ]);
    const r = listResult(items, query, total);
    (r.meta as any).sumAmount = sum._sum.amount ?? 0n;
    return r;
  },
});

route(expensesRouter, base, {
  method: 'get',
  path: '/:id',
  summary: 'Get expense',
  tags,
  params: Id,
  handler: async ({ params }) => {
    const e = await prisma.expense.findFirst({ where: { id: params.id, deletedAt: null }, include: { category: true } });
    if (!e) throw notFound('Expense');
    return e;
  },
});

route(expensesRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Record expense (optionally paid from the drawer)',
  tags,
  permission: 'expenses.manage',
  status: 201,
  body: ExpenseBody,
  handler: async ({ body, actor }) => {
    const approvals = new Approvals(actor);
    if (body.paidFromSessionId) await approvals.require('expenses.cash_out');
    const settings = await getSettings();
    return withTx(async (tx) => {
      if (body.paidFromSessionId) {
        if (body.method !== 'cash') throw new AppError('VALIDATION_ERROR', 'Only cash can be paid from the drawer');
        const s = await lockSession(tx, body.paidFromSessionId);
        if (!s || s.status !== 'open') throw new AppError('SESSION_NOT_OPEN', 'Session is not open');
      }
      const e = await tx.expense.create({
        data: {
          categoryId: body.categoryId,
          amount: BigInt(body.amount),
          method: body.method,
          paidFromSessionId: body.paidFromSessionId ?? null,
          note: body.note,
          userId: actor.userId,
          businessDate: dateOnly(body.businessDate ?? businessDate(new Date(), settings.locale.timezone)),
        },
        include: { category: true },
      });
      if (body.paidFromSessionId) {
        await tx.cashMovement.create({ data: { sessionId: body.paidFromSessionId, type: 'expense', amount: e.amount, reason: e.category.name, refId: e.id, userId: actor.userId } });
      }
      await approvals.consume(tx, `expense:${e.id}`);
      await audit(tx, actor, { action: 'expense.create', entity: 'expense', entityId: e.id, after: e, overrideByUserId: approvals.overrideBy });
      return e;
    });
  },
});

route(expensesRouter, base, {
  method: 'patch',
  path: '/:id',
  summary: 'Update expense note / category (amounts are immutable — delete and re-enter)',
  tags,
  permission: 'expenses.manage',
  params: Id,
  body: z.object({ categoryId: zId.optional(), note: z.string().max(500).optional() }),
  handler: ({ params, body, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.expense.findFirst({ where: { id: params.id, deletedAt: null } });
      if (!before) throw notFound('Expense');
      const e = await tx.expense.update({ where: { id: params.id }, data: body, include: { category: true } });
      await audit(tx, actor, { action: 'expense.update', entity: 'expense', entityId: e.id, before, after: e });
      return e;
    }),
});

route(expensesRouter, base, {
  method: 'delete',
  path: '/:id',
  summary: 'Delete expense (drawer cash is put back with a reversing cash-in)',
  tags,
  permission: 'expenses.manage',
  params: Id,
  handler: ({ params, actor }) =>
    withTx(async (tx) => {
      const before = await tx.expense.findFirst({ where: { id: params.id, deletedAt: null } });
      if (!before) throw notFound('Expense');
      if (before.paidFromSessionId) {
        const s = await lockSession(tx, before.paidFromSessionId);
        if (!s || s.status !== 'open') throw new AppError('SESSION_NOT_OPEN', 'The drawer session of this expense is closed');
        await tx.cashMovement.create({ data: { sessionId: before.paidFromSessionId, type: 'in', amount: before.amount, reason: 'Expense deleted', refId: before.id, userId: actor.userId } });
      }
      await tx.expense.update({ where: { id: params.id }, data: { deletedAt: new Date() } });
      await audit(tx, actor, { action: 'expense.delete', entity: 'expense', entityId: params.id, before });
      return { id: params.id, deleted: true };
    }),
});
