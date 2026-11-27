import type { NextFunction, Request, Response } from 'express';
import { AppError, overrideRequired } from '../lib/errors';
import { Approvals } from '../lib/override';
import type { Actor } from './auth';

/**
 * Route-level permission check. For overridable actions the request passes when a valid
 * override token is present; the service then consumes it inside its transaction via `Approvals`.
 */
export function requirePermission(permission: string, opts: { overridable?: boolean } = {}) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const actor = (req as any).actor as Actor | undefined;
    if (!actor) throw new AppError('UNAUTHORIZED', 'Login required');
    if (actor.permissions.has(permission)) return next();
    if (opts.overridable) {
      const approvals = new Approvals(actor);
      if (await approvals.can(permission)) return next();
      throw overrideRequired(permission);
    }
    throw new AppError('FORBIDDEN', `Missing permission: ${permission}`, { permission });
  };
}
