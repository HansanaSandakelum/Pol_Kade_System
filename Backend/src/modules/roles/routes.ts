import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { conflict, notFound } from '../../lib/errors';
import { route } from '../../lib/http';
import { PERMISSIONS } from '../../lib/permissions';
import { z, zId } from '../../lib/zod';

export const rolesRouter = Router();

const RoleBody = z.object({
  name: z.string().min(1).max(50),
  permissions: z.array(z.enum(PERMISSIONS)),
});

route(rolesRouter, '/roles', {
  method: 'get',
  path: '/',
  summary: 'List roles',
  tags: ['Roles'],
  permission: 'users.manage',
  handler: async () => prisma.role.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { users: true } } } }),
});

route(rolesRouter, '/roles', {
  method: 'get',
  path: '/permissions',
  summary: 'All permission strings',
  tags: ['Roles'],
  handler: async () => PERMISSIONS,
});

route(rolesRouter, '/roles', {
  method: 'get',
  path: '/:id',
  summary: 'Get role',
  tags: ['Roles'],
  permission: 'users.manage',
  params: z.object({ id: zId }),
  handler: async ({ params }) => {
    const r = await prisma.role.findUnique({ where: { id: params.id } });
    if (!r) throw notFound('Role');
    return r;
  },
});

route(rolesRouter, '/roles', {
  method: 'post',
  path: '/',
  summary: 'Create role',
  tags: ['Roles'],
  permission: 'users.manage',
  status: 201,
  body: RoleBody,
  handler: ({ body, actor }) =>
    prisma.$transaction(async (tx) => {
      const r = await tx.role.create({ data: { name: body.name, permissions: body.permissions } });
      await audit(tx, actor, { action: 'role.create', entity: 'role', entityId: r.id, after: r });
      return r;
    }),
});

route(rolesRouter, '/roles', {
  method: 'patch',
  path: '/:id',
  summary: 'Update role',
  tags: ['Roles'],
  permission: 'users.manage',
  params: z.object({ id: zId }),
  body: RoleBody.partial(),
  handler: ({ params, body, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.role.findUnique({ where: { id: params.id } });
      if (!before) throw notFound('Role');
      if (before.isSystem && before.name === 'Admin' && body.permissions && !body.permissions.includes('users.manage')) {
        throw conflict('The Admin role must keep users.manage');
      }
      if (before.isSystem && body.name && body.name !== before.name) throw conflict('System roles cannot be renamed');
      const r = await tx.role.update({ where: { id: params.id }, data: body });
      await audit(tx, actor, { action: 'role.update', entity: 'role', entityId: r.id, before, after: r });
      return r;
    }),
});

route(rolesRouter, '/roles', {
  method: 'delete',
  path: '/:id',
  summary: 'Delete role (not system roles, not in use)',
  tags: ['Roles'],
  permission: 'users.manage',
  params: z.object({ id: zId }),
  handler: ({ params, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.role.findUnique({ where: { id: params.id }, include: { _count: { select: { users: true } } } });
      if (!before) throw notFound('Role');
      if (before.isSystem) throw conflict('System roles cannot be deleted');
      if (before._count.users > 0) throw conflict('Role is assigned to users');
      await tx.role.delete({ where: { id: params.id } });
      await audit(tx, actor, { action: 'role.delete', entity: 'role', entityId: params.id, before });
      return { id: params.id, deleted: true };
    }),
});
