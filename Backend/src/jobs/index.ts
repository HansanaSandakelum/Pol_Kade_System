import { onSessionClosed, scheduleBackup, stopBackupJob } from './backup.job';
import { scheduleMaintenanceJobs, stopMaintenanceJobs } from './creditStatus.job';

export async function startJobs() {
  onSessionClosed();
  await scheduleBackup();
  await scheduleMaintenanceJobs();
}

export function stopJobs() {
  stopBackupJob();
  stopMaintenanceJobs();
}
