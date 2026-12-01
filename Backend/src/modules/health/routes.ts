import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { env } from '../../config/env';
import { route } from '../../lib/http';
import { getMaintenance } from '../../middleware/maintenance';
import { isSyncStale } from '../sync/stale';
import { restoreProgress } from '../sync/restore';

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
    let sync: { paired: boolean; lastSuccessAt: Date | null; stale: boolean } | null = null;
    try {
      await prisma.$queryRaw`SELECT 1`;
      const last = await prisma.backupLog.findFirst({ where: { status: 'success' }, orderBy: { finishedAt: 'desc' } });
      lastBackupAt = last?.finishedAt ?? null;
      if (env.APP_MODE === 'shop') {
        const s = await prisma.syncState.findUnique({ where: { id: 1 } });
        sync = { paired: !!(s?.cloudUrl && s.deviceKey), lastSuccessAt: s?.lastSuccessAt ?? null, stale: await isSyncStale() };
      }
    } catch {
      db = 'down';
    }
    const warnings: string[] = [];
    if (env.APP_MODE === 'shop' && db === 'ok' && (!lastBackupAt || Date.now() - lastBackupAt.getTime() > 36 * 3600_000)) {
      warnings.push('BACKUP_STALE');
    }
    // Connected to a cloud, but nothing reached it for 24 hours (docs/SYNC.md).
    if (sync?.stale) warnings.push('SYNC_STALE');
    const m = getMaintenance();
    return {
      status: db === 'ok' ? 'ok' : 'degraded',
      db,
      mode: env.APP_MODE,
      version: env.version,
      time: new Date().toISOString(),
      maintenance: m.on,
      maintenanceReason: m.reason,
      lastBackupAt,
      sync,
      // Restore from the cloud: progress while running (the app shows it on the maintenance screen).
      restore: env.APP_MODE === 'shop' && restoreProgress().state !== 'idle' ? restoreProgress() : null,
      warnings,
    };
  },
});
