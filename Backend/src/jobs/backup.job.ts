import cron, { type ScheduledTask } from 'node-cron';
import { prisma } from '../db/prisma';
import { events } from '../lib/events';
import { logger } from '../lib/logger';
import { runBackup } from '../modules/backup/service';
import { getSettings } from '../modules/settings/service';
import type { Settings } from '../modules/settings/schemas';

let task: ScheduledTask | null = null;
let afterCloseTimer: NodeJS.Timeout | null = null;

export async function scheduleBackup(settings?: Settings) {
  const s = settings ?? (await getSettings());
  task?.stop();
  task = null;
  if (!s.backup.enabled) {
    logger.info('scheduled backups disabled');
    return;
  }
  if (!cron.validate(s.backup.cron)) {
    logger.error({ cron: s.backup.cron }, 'invalid backup cron expression — scheduled backups NOT running');
    return;
  }
  task = cron.schedule(
    s.backup.cron,
    async () => {
      try {
        await runBackup('scheduled');
      } catch (err) {
        logger.error({ err }, 'scheduled backup failed');
      }
    },
    { timezone: s.locale.timezone, name: 'backup', noOverlap: true },
  );
  logger.info({ cron: s.backup.cron, tz: s.locale.timezone }, 'backup scheduled');
}

/** Optional: back up shortly after the last open register session is closed. */
export function onSessionClosed() {
  events.on('session.closed', () => {
    if (afterCloseTimer) clearTimeout(afterCloseTimer);
    afterCloseTimer = setTimeout(async () => {
      try {
        const s = await getSettings();
        if (!s.backup.enabled || !s.backup.afterLastSessionClose) return;
        const open = await prisma.registerSession.count({ where: { status: 'open' } });
        if (open === 0) await runBackup('scheduled');
      } catch (err) {
        logger.error({ err }, 'after-close backup failed');
      }
    }, 5_000);
    afterCloseTimer.unref();
  });
  events.on('settings.changed', (s: Settings) => void scheduleBackup(s));
}

export function stopBackupJob() {
  task?.stop();
  if (afterCloseTimer) clearTimeout(afterCloseTimer);
}
