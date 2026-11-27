import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { env } from '../../config/env';
import { route } from '../../lib/http';
import { getMaintenance } from '../../middleware/maintenance';

export const healthRouter = Router();

route(healthRouter, '/health', {
  method: 'get',
  path: '/',
  summary: 'Health check',
  tags: ['Health'],
  auth: false,
  handler: async () => {
    let db: 'ok' | 'down' = 'ok';
    let lastBackupAt: Date | null = null;
    try {
      await prisma.$queryRaw`SELECT 1`;
      const last = await prisma.backupLog.findFirst({ where: { status: 'success' }, orderBy: { finishedAt: 'desc' } });
      lastBackupAt = last?.finishedAt ?? null;
    } catch {
      db = 'down';
    }
    const warnings: string[] = [];
    if (db === 'ok' && (!lastBackupAt || Date.now() - lastBackupAt.getTime() > 36 * 3600_000)) {
      warnings.push('BACKUP_STALE');
    }
    const m = getMaintenance();
    return {
      status: db === 'ok' ? 'ok' : 'degraded',
      db,
      version: env.version,
      time: new Date().toISOString(),
      maintenance: m.on,
      maintenanceReason: m.reason,
      lastBackupAt,
      warnings,
    };
  },
});
