import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../db/prisma';
import { AppError } from '../lib/errors';
import { signAccess, verifyAccess } from '../lib/tokens';
import { ROLE_MATRIX } from '../lib/permissions';

export interface Actor {
  userId: string;
  name: string;
  username: string;
  roleId: string;
  roleName: string;
  permissions: Set<string>;
  registerId: string | null;
  outletId: string;
  ip: string | null;
  /** single-use manager override token (header X-Override-Token or body.overrideToken) */
  overrideToken: string | null;
}

const PASSWORD_CHANGE_ALLOWED = ['/api/v1/auth/me', '/api/v1/auth/change-password'];

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new AppError('UNAUTHORIZED', 'Login required');
  let claims;
  try {
    claims = verifyAccess(token);
  } catch {
    throw new AppError('UNAUTHORIZED', 'Session expired, please log in again');
  }
  const user = await prisma.user.findUnique({ where: { id: claims.sub }, include: { role: true } });
  if (!user || !user.active || user.deletedAt) throw new AppError('UNAUTHORIZED', 'User is not active');
  if (user.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.includes(req.originalUrl.split('?')[0])) {
    throw new AppError('PASSWORD_CHANGE_REQUIRED', 'Please change your password before continuing');
  }

  const rolePermissions = new Set<string>(user.role.permissions);
  const matrix = ROLE_MATRIX[user.role.name as 'Admin' | 'Manager' | 'Cashier'];
  if (matrix) for (const permission of matrix) rolePermissions.add(permission);

  const actor: Actor = {
    userId: user.id,
    name: user.name,
    username: user.username,
    roleId: user.roleId,
    roleName: user.role.name,
    permissions: rolePermissions,
    registerId: claims.registerId,
    outletId: claims.outletId,
    ip: req.ip ?? null,
    overrideToken: req.header('x-override-token') ?? (typeof req.body?.overrideToken === 'string' ? req.body.overrideToken : null),
  };
  (req as any).actor = actor;

  // Sliding session: refresh the token on activity once it is older than 1 hour.
  if (claims.iat && Date.now() / 1000 - claims.iat > 3600) {
    _res.setHeader(
      'X-Access-Token',
      signAccess({ sub: user.id, roleId: user.roleId, registerId: claims.registerId, outletId: claims.outletId }),
    );
  }
  next();
}
