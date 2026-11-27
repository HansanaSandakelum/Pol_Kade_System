import { Router } from 'express';
import { prisma, type Db } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { notFound, validation } from '../../lib/errors';
import { route } from '../../lib/http';
import type { PromotionRule } from '../../lib/pricing';
import { PaginationQuery, z, zBoolQ, zCentsNonNeg, zId } from '../../lib/zod';

export const promotionsRouter = Router();
const base = '/promotions';
const tags = ['Promotions'];

const PromoBody = z
  .object({
    name: z.string().min(1).max(100),
    type: z.enum(['percent', 'amount', 'buy_x_get_y', 'multi_buy']),
    /** percent → percent value (e.g. 10 = 10 %); amount → cents off per unit */
    value: z.number().min(0).default(0),
    buyQty: z.number().int().positive().nullable().optional(),
    getQty: z.number().int().positive().nullable().optional(),
    bundleQty: z.number().int().positive().nullable().optional(),
    bundlePrice: zCentsNonNeg.nullable().optional(),
    startsAt: z.string().datetime({ offset: true }).nullable().optional(),
    endsAt: z.string().datetime({ offset: true }).nullable().optional(),
    active: z.boolean().optional(),
    priority: z.number().int().optional(),
    productIds: z.array(zId).default([]),
    categoryIds: z.array(zId).default([]),
  })
  .superRefine((p, ctx) => {
    if (p.type === 'buy_x_get_y' && (!p.buyQty || !p.getQty)) ctx.addIssue({ code: 'custom', path: ['buyQty'], message: 'buyQty and getQty are required' });
    if (p.type === 'multi_buy' && (!p.bundleQty || p.bundlePrice === undefined || p.bundlePrice === null))
      ctx.addIssue({ code: 'custom', path: ['bundleQty'], message: 'bundleQty and bundlePrice are required' });
    if (p.type === 'percent' && p.value > 100) ctx.addIssue({ code: 'custom', path: ['value'], message: 'max 100 %' });
  });

const include = { targets: true };

function toData(b: any) {
  return {
    name: b.name,
    type: b.type,
    value: b.value === undefined ? undefined : BigInt(b.type === 'percent' ? Math.round(b.value * 100) : Math.round(b.value)),
    buyQty: b.buyQty,
    getQty: b.getQty,
    bundleQty: b.bundleQty,
    bundlePrice: b.bundlePrice === undefined || b.bundlePrice === null ? b.bundlePrice : BigInt(b.bundlePrice),
    startsAt: b.startsAt === undefined ? undefined : b.startsAt ? new Date(b.startsAt) : null,
    endsAt: b.endsAt === undefined ? undefined : b.endsAt ? new Date(b.endsAt) : null,
    active: b.active,
    priority: b.priority,
  };
}

const shape = (p: any) => ({
  ...p,
  valuePercent: p.type === 'percent' ? Number(p.value) / 100 : null,
  productIds: p.targets.filter((t: any) => t.productId).map((t: any) => t.productId),
  categoryIds: p.targets.filter((t: any) => t.categoryId).map((t: any) => t.categoryId),
});

/** Active promotions at `now`, in the pricing engine's shape. */
export async function activePromotions(db: Db = prisma, now = new Date()): Promise<PromotionRule[]> {
  const rows = await db.promotion.findMany({
    where: { active: true, AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }] },
    include,
  });
  return rows.map((p) => ({
    id: p.id,
    type: p.type,
    value: p.value,
    buyQty: p.buyQty,
    getQty: p.getQty,
    bundleQty: p.bundleQty,
    bundlePrice: p.bundlePrice,
    priority: p.priority,
    productIds: p.targets.filter((t) => t.productId).map((t) => t.productId!),
    categoryIds: p.targets.filter((t) => t.categoryId).map((t) => t.categoryId!),
  }));
}

route(promotionsRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List promotions',
  tags,
  query: PaginationQuery.extend({ active: zBoolQ.optional() }),
  handler: async ({ query }) => {
    const where: any = {};
    if (query.active !== undefined) where.active = query.active;
    if (query.search) where.name = { contains: query.search, mode: 'insensitive' };
    const rows = await prisma.promotion.findMany({ where, include, orderBy: [{ active: 'desc' }, { priority: 'desc' }, { name: 'asc' }] });
    return rows.map(shape);
  },
});

route(promotionsRouter, base, {
  method: 'get',
  path: '/:id',
  summary: 'Get promotion',
  tags,
  params: z.object({ id: zId }),
  handler: async ({ params }) => {
    const p = await prisma.promotion.findUnique({ where: { id: params.id }, include });
    if (!p) throw notFound('Promotion');
    return shape(p);
  },
});

route(promotionsRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Create promotion',
  tags,
  permission: 'catalog.manage',
  status: 201,
  body: PromoBody,
  handler: ({ body, actor }) =>
    prisma.$transaction(async (tx) => {
      if (!body.productIds.length && !body.categoryIds.length) throw validation('Pick at least one product or category');
      const p = await tx.promotion.create({
        data: {
          ...(toData(body) as any),
          targets: { create: [...body.productIds.map((productId) => ({ productId })), ...body.categoryIds.map((categoryId) => ({ categoryId }))] },
        },
        include,
      });
      await audit(tx, actor, { action: 'promotion.create', entity: 'promotion', entityId: p.id, after: p });
      return shape(p);
    }),
});

route(promotionsRouter, base, {
  method: 'patch',
  path: '/:id',
  summary: 'Update promotion',
  tags,
  permission: 'catalog.manage',
  params: z.object({ id: zId }),
  body: z.object({
    name: z.string().min(1).max(100).optional(),
    value: z.number().min(0).optional(),
    buyQty: z.number().int().positive().nullable().optional(),
    getQty: z.number().int().positive().nullable().optional(),
    bundleQty: z.number().int().positive().nullable().optional(),
    bundlePrice: zCentsNonNeg.nullable().optional(),
    startsAt: z.string().datetime({ offset: true }).nullable().optional(),
    endsAt: z.string().datetime({ offset: true }).nullable().optional(),
    active: z.boolean().optional(),
    priority: z.number().int().optional(),
    productIds: z.array(zId).optional(),
    categoryIds: z.array(zId).optional(),
  }),
  handler: ({ params, body, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.promotion.findUnique({ where: { id: params.id }, include });
      if (!before) throw notFound('Promotion');
      const data = toData({ ...body, type: before.type });
      await tx.promotion.update({ where: { id: params.id }, data: data as any });
      if (body.productIds || body.categoryIds) {
        await tx.promotionTarget.deleteMany({ where: { promotionId: params.id } });
        await tx.promotionTarget.createMany({
          data: [
            ...(body.productIds ?? []).map((productId) => ({ promotionId: params.id, productId })),
            ...(body.categoryIds ?? []).map((categoryId) => ({ promotionId: params.id, categoryId })),
          ],
        });
      }
      const p = await tx.promotion.findUniqueOrThrow({ where: { id: params.id }, include });
      await audit(tx, actor, { action: 'promotion.update', entity: 'promotion', entityId: p.id, before, after: p });
      return shape(p);
    }),
});

route(promotionsRouter, base, {
  method: 'delete',
  path: '/:id',
  summary: 'Delete promotion (past sales keep their promotion id)',
  tags,
  permission: 'catalog.manage',
  params: z.object({ id: zId }),
  handler: ({ params, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.promotion.findUnique({ where: { id: params.id }, include });
      if (!before) throw notFound('Promotion');
      await tx.promotion.delete({ where: { id: params.id } });
      await audit(tx, actor, { action: 'promotion.delete', entity: 'promotion', entityId: params.id, before });
      return { id: params.id, deleted: true };
    }),
});
