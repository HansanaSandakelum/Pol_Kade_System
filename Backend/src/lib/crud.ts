/** Generic CRUD routes for simple master-data tables (brands, units, tax classes …). */
import { Router } from 'express';
import type { ZodObject, ZodRawShape } from 'zod';
import { prisma } from '../db/prisma';
import { audit } from './audit';
import { notFound } from './errors';
import { route } from './http';
import { listResult, pageArgs, sortArgs } from './pagination';
import { PaginationQuery, z, zId } from './zod';

export interface CrudOptions<S extends ZodRawShape> {
  model: string; // prisma delegate name, e.g. 'brand'
  entity: string; // audit entity, e.g. 'brand'
  tag: string;
  createSchema: ZodObject<S>;
  readPermission?: string;
  writePermission: string;
  searchFields?: string[];
  sortFields?: string[];
  defaultSort?: Record<string, 'asc' | 'desc'>;
  softDelete?: boolean;
  include?: Record<string, unknown>;
  /** transform validated input → prisma data */
  mapIn?: (input: any) => any;
}

export function crudRouter<S extends ZodRawShape>(basePath: string, o: CrudOptions<S>): Router {
  const router = Router();
  const delegate = () => (prisma as any)[o.model];
  const notDeleted = o.softDelete ? { deletedAt: null } : {};
  const mapIn = o.mapIn ?? ((x: any) => x);
  const Params = z.object({ id: zId });

  route(router, basePath, {
    method: 'get',
    path: '/',
    summary: `List ${o.entity}s`,
    tags: [o.tag],
    permission: o.readPermission,
    query: PaginationQuery.extend({ all: z.enum(['true', 'false']).optional() }),
    handler: async ({ query }) => {
      const where: any = { ...notDeleted };
      if (query.search && o.searchFields?.length) {
        where.OR = o.searchFields.map((f) => ({ [f]: { contains: query.search, mode: 'insensitive' } }));
      }
      const orderBy = sortArgs(query.sort, o.sortFields ?? ['name', 'createdAt'], o.defaultSort ?? { name: 'asc' });
      const paging = query.all === 'true' ? {} : pageArgs(query);
      const [items, total] = await Promise.all([
        delegate().findMany({ where, orderBy, include: o.include, ...paging }),
        delegate().count({ where }),
      ]);
      return listResult(items, query.all === 'true' ? { ...query, page: 1, pageSize: total || 1 } : query, total);
    },
  });

  route(router, basePath, {
    method: 'get',
    path: '/:id',
    summary: `Get ${o.entity}`,
    tags: [o.tag],
    permission: o.readPermission,
    params: Params,
    handler: async ({ params }) => {
      const item = await delegate().findFirst({ where: { id: params.id, ...notDeleted }, include: o.include });
      if (!item) throw notFound(o.entity);
      return item;
    },
  });

  route(router, basePath, {
    method: 'post',
    path: '/',
    summary: `Create ${o.entity}`,
    tags: [o.tag],
    permission: o.writePermission,
    body: o.createSchema,
    status: 201,
    handler: async ({ body, actor }) =>
      prisma.$transaction(async (tx) => {
        const item = await (tx as any)[o.model].create({ data: mapIn(body), include: o.include });
        await audit(tx, actor, { action: `${o.entity}.create`, entity: o.entity, entityId: item.id, after: item });
        return item;
      }),
  });

  route(router, basePath, {
    method: 'patch',
    path: '/:id',
    summary: `Update ${o.entity}`,
    tags: [o.tag],
    permission: o.writePermission,
    params: Params,
    body: o.createSchema.partial(),
    handler: async ({ params, body, actor }) =>
      prisma.$transaction(async (tx) => {
        const before = await (tx as any)[o.model].findFirst({ where: { id: params.id, ...notDeleted } });
        if (!before) throw notFound(o.entity);
        const item = await (tx as any)[o.model].update({ where: { id: params.id }, data: mapIn(body), include: o.include });
        await audit(tx, actor, { action: `${o.entity}.update`, entity: o.entity, entityId: item.id, before, after: item });
        return item;
      }),
  });

  route(router, basePath, {
    method: 'delete',
    path: '/:id',
    summary: `Delete ${o.entity}`,
    tags: [o.tag],
    permission: o.writePermission,
    params: Params,
    handler: async ({ params, actor }) =>
      prisma.$transaction(async (tx) => {
        const before = await (tx as any)[o.model].findFirst({ where: { id: params.id, ...notDeleted } });
        if (!before) throw notFound(o.entity);
        if (o.softDelete) await (tx as any)[o.model].update({ where: { id: params.id }, data: { deletedAt: new Date() } });
        else await (tx as any)[o.model].delete({ where: { id: params.id } });
        await audit(tx, actor, { action: `${o.entity}.delete`, entity: o.entity, entityId: params.id, before });
        return { id: params.id, deleted: true };
      }),
  });

  return router;
}
