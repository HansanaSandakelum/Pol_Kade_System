import cron, { type ScheduledTask } from 'node-cron';
import { prisma } from '../db/prisma';
import { logger } from '../lib/logger';
import { refreshAccountStatuses } from '../modules/credit/service';
import { getSettings } from '../modules/settings/service';

let nightly: ScheduledTask | null = null;
let hourly: ScheduledTask | null = null;

/** Nightly: cache credit account statuses. Hourly: purge expired idempotency keys and override tokens. */
export async function scheduleMaintenanceJobs() {
  const s = await getSettings();
  nightly = cron.schedule(
    '5 0 * * *',
    async () => {
      try {
        logger.info(await refreshAccountStatuses(), 'credit statuses refreshed');
      } catch (err) {
        logger.error({ err }, 'credit status job failed');
      }
    },
    { timezone: s.locale.timezone, name: 'credit-status', noOverlap: true },
  );
  hourly = cron.schedule(
    '17 * * * *',
    async () => {
      try {
        const cutoff = new Date(Date.now() - 24 * 3600_000);
        await prisma.idempotencyKey.deleteMany({ where: { createdAt: { lt: cutoff } } });
        await prisma.overrideToken.deleteMany({ where: { expiresAt: { lt: cutoff } } });
      } catch (err) {
        logger.error({ err }, 'cleanup job failed');
      }
    },
    { name: 'cleanup', noOverlap: true },
  );
  // run once at start so statuses are fresh after downtime
  refreshAccountStatuses().catch((err) => logger.error({ err }, 'initial credit status refresh failed'));
}

export function stopMaintenanceJobs() {
  nightly?.stop();
  hourly?.stop();
}
