import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { conflict, notFound, validation } from '../../lib/errors';
import { route } from '../../lib/http';
import { listResult, pageArgs, sortArgs } from '../../lib/pagination';
import { pinFingerprint } from '../../lib/tokens';
import { PaginationQuery, z, zId } from '../../lib/zod';
import { hashSecret } from '../auth/service';

export const usersRouter = Router();

const select = {
  id: true,
  name: true,
  username: true,
  roleId: true,
  outletId: true,
  active: true,
  mustChangePassword: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  role: { select: { id: true, name: true } },
};

const UserBody = z.object({
  name: z.string().min(1).max(100),
  username: z.string().min(3).max(50).regex(/^[a-zA-Z0-9._-]+$/),
  password: z.string().min(8).optional(),
  pin: z.string().regex(/^\d{4,8}$/).optional(),
  roleId: zId,
  outletId: zId.nullable().optional(),
  active: z.boolean().optional(),
});

async function secretFields(body: { password?: string; pin?: string }, excludeUserId?: string) {
  const data: Record<string, unknown> = {};
  if (body.password) data.passwordHash = await hashSecret(body.password);
  if (body.pin) {
    const fp = pinFingerprint(body.pin);
    const clash = await prisma.user.findFirst({ where: { pinFingerprint: fp, NOT: excludeUserId ? { id: excludeUserId } : undefined } });
    if (clash) throw conflict('This PIN is already used by another user', { field: 'pin' });
    data.pinHash = await hashSecret(body.pin);
    data.pinFingerprint = fp;
  }
  return data;
}

route(usersRouter, '/users', {
  method: 'get',
  path: '/',
  summary: 'List users',
  tags: ['Users'],
  permission: 'users.manage',
  query: PaginationQuery,
  handler: async ({ query }) => {
    const where: any = { deletedAt: null };
    if (query.search) where.OR = [{ name: { contains: query.search, mode: 'insensitive' } }, { username: { contains: query.search, mode: 'insensitive' } }];
    const [items, total] = await Promise.all([
      prisma.user.findMany({ where, select, orderBy: sortArgs(query.sort, ['name', 'username', 'createdAt'], { name: 'asc' }), ...pageArgs(query) }),
      prisma.user.count({ where }),
    ]);
    return listResult(items, query, total);
  },
});

route(usersRouter, '/users', {
  method: 'get',
  path: '/:id',
  summary: 'Get user',
  tags: ['Users'],
  permission: 'users.manage',
  params: z.object({ id: zId }),
  handler: async ({ params }) => {
    const u = await prisma.user.findFirst({ where: { id: params.id, deletedAt: null }, select });
    if (!u) throw notFound('User');
    return u;
  },
});

route(usersRouter, '/users', {
  method: 'post',
  path: '/',
  summary: 'Create user',
  tags: ['Users'],
  permission: 'users.manage',
  status: 201,
  body: UserBody.extend({ password: z.string().min(8) }),
  handler: async ({ body, actor }) => {
    const secrets = await secretFields(body);
    return prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { name: body.name, username: body.username, roleId: body.roleId, outletId: body.outletId ?? null, active: body.active ?? true, passwordHash: secrets.passwordHash as string, ...secrets },
        select,
      });
      await audit(tx, actor, { action: 'user.create', entity: 'user', entityId: u.id, after: u });
      return u;
    });
  },
});

route(usersRouter, '/users', {
  method: 'patch',
  path: '/:id',
  summary: 'Update user (incl. password / PIN reset)',
  tags: ['Users'],
  permission: 'users.manage',
  params: z.object({ id: zId }),
  body: UserBody.partial(),
  handler: async ({ params, body, actor }) => {
    const before = await prisma.user.findFirst({ where: { id: params.id, deletedAt: null }, select });
    if (!before) throw notFound('User');
    if (params.id === actor.userId && body.active === false) throw validation('You cannot deactivate yourself');
    const secrets = await secretFields(body, params.id);
    return prisma.$transaction(async (tx) => {
      const { password: _p, pin: _n, ...rest } = body;
      const u = await tx.user.update({ where: { id: params.id }, data: { ...rest, ...secrets }, select });
      await audit(tx, actor, {
        action: 'user.update',
        entity: 'user',
        entityId: u.id,
        before,
        after: { ...u, passwordChanged: !!body.password, pinChanged: !!body.pin },
      });
      return u;
    });
  },
});

route(usersRouter, '/users', {
  method: 'delete',
  path: '/:id',
  summary: 'Deactivate (soft delete) user',
  tags: ['Users'],
  permission: 'users.manage',
  params: z.object({ id: zId }),
  handler: async ({ params, actor }) => {
    if (params.id === actor.userId) throw validation('You cannot delete yourself');
    return prisma.$transaction(async (tx) => {
      const before = await tx.user.findFirst({ where: { id: params.id, deletedAt: null }, select });
      if (!before) throw notFound('User');
      await tx.user.update({ where: { id: params.id }, data: { deletedAt: new Date(), active: false, pinFingerprint: null } });
      await audit(tx, actor, { action: 'user.delete', entity: 'user', entityId: params.id, before });
      return { id: params.id, deleted: true };
    });
  },
});
