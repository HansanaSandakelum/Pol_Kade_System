import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { conflict, notFound } from '../../lib/errors';
import { route } from '../../lib/http';
import { listResult, pageArgs, sortArgs } from '../../lib/pagination';
import { PaginationQuery, z, zCentsPos, zId } from '../../lib/zod';
import * as svc from './service';

export const suppliersRouter = Router();
const base = '/suppliers';
const tags = ['Suppliers'];
const Id = z.object({ id: zId });

const SupplierBody = z.object({
  name: z.string().min(1).max(150),
  contactPerson: z.string().max(100).nullable().optional(),
  phone: z.string().max(30).nullable().optional(),
  email: z.string().email().nullable().optional(),
  address: z.string().max(300).nullable().optional(),
  paymentTermDays: z.number().int().min(0).max(365).optional(),
});

route(suppliersRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List suppliers',
  tags,
  query: PaginationQuery,
  handler: async ({ query }) => {
    const where: any = { deletedAt: null };
    if (query.search) where.OR = [{ name: { contains: query.search, mode: 'insensitive' } }, { phone: { contains: query.search } }];
    const [items, total] = await Promise.all([
      prisma.supplier.findMany({ where, orderBy: sortArgs(query.sort, ['name', 'balance', 'createdAt'], { name: 'asc' }), ...pageArgs(query) }),
      prisma.supplier.count({ where }),
    ]);
    return listResult(items, query, total);
  },
});

route(suppliersRouter, base, {
  method: 'get',
  path: '/:id',
  summary: 'Get supplier',
  tags,
  params: Id,
  handler: async ({ params }) => {
    const s = await prisma.supplier.findFirst({ where: { id: params.id, deletedAt: null }, include: { products: { include: { product: { select: { id: true, name: true, sku: true } } } } } });
    if (!s) throw notFound('Supplier');
    return s;
  },
});

route(suppliersRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Create supplier',
  tags,
  permission: 'purchases.manage',
  status: 201,
  body: SupplierBody,
  handler: ({ body, actor }) =>
    prisma.$transaction(async (tx) => {
      const s = await tx.supplier.create({ data: body });
      await audit(tx, actor, { action: 'supplier.create', entity: 'supplier', entityId: s.id, after: s });
      return s;
    }),
});

route(suppliersRouter, base, {
  method: 'patch',
  path: '/:id',
  summary: 'Update supplier',
  tags,
  permission: 'purchases.manage',
  params: Id,
  body: SupplierBody.partial(),
  handler: ({ params, body, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.supplier.findFirst({ where: { id: params.id, deletedAt: null } });
      if (!before) throw notFound('Supplier');
      const s = await tx.supplier.update({ where: { id: params.id }, data: body });
      await audit(tx, actor, { action: 'supplier.update', entity: 'supplier', entityId: s.id, before, after: s });
      return s;
    }),
});

route(suppliersRouter, base, {
  method: 'delete',
  path: '/:id',
  summary: 'Soft-delete supplier (balance must be zero)',
  tags,
  permission: 'purchases.manage',
  params: Id,
  handler: ({ params, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.supplier.findFirst({ where: { id: params.id, deletedAt: null } });
      if (!before) throw notFound('Supplier');
      if (before.balance !== 0n) throw conflict('Supplier has an outstanding balance');
      await tx.supplier.update({ where: { id: params.id }, data: { deletedAt: new Date() } });
      await audit(tx, actor, { action: 'supplier.delete', entity: 'supplier', entityId: params.id, before });
      return { id: params.id, deleted: true };
    }),
});

route(suppliersRouter, base, {
  method: 'get',
  path: '/:id/ledger',
  summary: 'Supplier ledger + open GRNs',
  tags,
  params: Id,
  handler: ({ params }) => svc.supplierLedgerList(params.id),
});

route(suppliersRouter, base, {
  method: 'post',
  path: '/:id/payments',
  summary: 'Pay a supplier (FIFO or manual allocation to GRNs)',
  tags,
  permission: 'purchases.manage',
  idempotent: true,
  status: 201,
  params: Id,
  body: z.object({
    amount: zCentsPos,
    method: z.enum(['cash', 'card', 'bank', 'qr']),
    reference: z.string().max(100).optional(),
    note: z.string().max(500).optional(),
    sessionId: zId.optional(),
    allocations: z.array(z.object({ grnId: zId, amount: zCentsPos })).optional(),
  }),
  handler: ({ params, body, actor }) => svc.paySupplier(actor, params.id, body),
});
