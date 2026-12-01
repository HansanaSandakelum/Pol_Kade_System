import { onSessionClosed, scheduleBackup, stopBackupJob } from './backup.job';
import { scheduleMaintenanceJobs, stopMaintenanceJobs } from './creditStatus.job';
import { syncAgent } from './sync.job';

export async function startJobs() {
  onSessionClosed();
  await scheduleBackup();
  await scheduleMaintenanceJobs();
  syncAgent.start();
}

export function stopJobs() {
  stopBackupJob();
  stopMaintenanceJobs();
  syncAgent.stop();
}
