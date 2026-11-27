import crypto from 'node:crypto';
import { Router } from 'express';
import { prisma, withTx } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { AppError, notFound } from '../../lib/errors';
import { route } from '../../lib/http';
import { listResult, pageArgs } from '../../lib/pagination';
import { PaginationQuery, z, zBoolQ, zCentsPos, zId } from '../../lib/zod';

export const giftCardsRouter = Router();
const base = '/gift-cards';
const tags = ['Gift cards'];

route(giftCardsRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List gift cards / store credit vouchers',
  tags,
  query: PaginationQuery.extend({ storeCredit: zBoolQ.optional(), active: zBoolQ.optional() }),
  handler: async ({ query }) => {
    const where: any = {};
    if (query.search) where.code = { contains: query.search, mode: 'insensitive' };
    if (query.storeCredit !== undefined) where.isStoreCredit = query.storeCredit;
    if (query.active !== undefined) where.active = query.active;
    const [items, total] = await Promise.all([prisma.giftCard.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(query) }), prisma.giftCard.count({ where })]);
    return listResult(items, query, total);
  },
});

route(giftCardsRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Issue a gift card (sold for cash: pass sessionId to record the cash in)',
  tags,
  permission: 'customers.manage',
  status: 201,
  body: z.object({
    code: z.string().min(4).max(64).optional(),
    value: zCentsPos,
    expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
    customerId: zId.nullable().optional(),
    sessionId: zId.optional(),
  }),
  handler: ({ body, actor }) =>
    withTx(async (tx) => {
      const code = body.code ?? `GC-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
      const value = BigInt(body.value);
      if (body.sessionId) {
        const s = await tx.registerSession.findUnique({ where: { id: body.sessionId } });
        if (!s || s.status !== 'open') throw new AppError('SESSION_NOT_OPEN', 'Session is not open');
      }
      const gc = await tx.giftCard.create({
        data: { code, initialValue: value, balance: value, expiresAt: body.expiresAt ? new Date(body.expiresAt) : null, customerId: body.customerId ?? null },
      });
      await tx.giftCardTransaction.create({ data: { giftCardId: gc.id, amount: value, balanceAfter: value, refType: 'issue', userId: actor.userId } });
      if (body.sessionId) {
        await tx.cashMovement.create({ data: { sessionId: body.sessionId, type: 'in', amount: value, reason: `Gift card ${code}`, refId: gc.id, userId: actor.userId } });
      }
      await audit(tx, actor, { action: 'gift_card.issue', entity: 'gift_card', entityId: gc.id, after: gc });
      return gc;
    }),
});

route(giftCardsRouter, base, {
  method: 'get',
  path: '/:code',
  summary: 'Gift card by code (balance + history)',
  tags,
  params: z.object({ code: z.string().min(1).max(64) }),
  handler: async ({ params }) => {
    const gc = await prisma.giftCard.findUnique({ where: { code: params.code }, include: { transactions: { orderBy: { at: 'desc' } } } });
    if (!gc) throw notFound('Gift card');
    return { ...gc, expired: !!gc.expiresAt && gc.expiresAt < new Date(), usable: gc.active && gc.balance > 0n && (!gc.expiresAt || gc.expiresAt >= new Date()) };
  },
});
