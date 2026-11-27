import type { NextFunction, Request, Response } from 'express';

let maintenance: { on: boolean; reason: string | null; since: Date | null } = { on: false, reason: null, since: null };

export const getMaintenance = () => maintenance;
export function setMaintenance(on: boolean, reason: string | null = null) {
  maintenance = { on, reason: on ? reason : null, since: on ? new Date() : null };
}

/** While a restore runs every request except /health returns 503 MAINTENANCE. */
export function maintenanceGuard(req: Request, res: Response, next: NextFunction) {
  if (!maintenance.on || req.path.endsWith('/health')) return next();
  res.status(503).json({ error: { code: 'MAINTENANCE', message: maintenance.reason ?? 'System maintenance in progress' } });
}
