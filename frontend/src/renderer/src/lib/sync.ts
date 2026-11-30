import type { SyncStatus } from '@renderer/types/api';
import { fromNow } from './format';

/** ok = green, busy = first upload running, warn = offline / needs attention, bad = 24 h behind, off = not connected. */
export type SyncTone = 'ok' | 'busy' | 'warn' | 'bad' | 'off';

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

/** Plain-words explanation of a sync error code / message. */
export function syncProblem(s: Pick<SyncStatus, 'lastError' | 'agent'>): string | null {
  const code = s.agent?.lastErrorCode ?? null;
  if (!code && !s.lastError) return null;
  if (code === 'CLOUD_UNREACHABLE' || /Cannot reach the cloud|not available/i.test(s.lastError ?? '')) {
    return 'No internet, or the cloud server is down. Sales are safe on this PC — they are sent automatically when the connection is back.';
  }
  if (code === 'SCHEMA_MISMATCH' || /update the cloud/i.test(s.lastError ?? '')) {
    return 'The cloud server is older than this PC. Update the cloud server, then press Sync now.';
  }
  if (/not paired|was paired since|Pair again/i.test(s.lastError ?? '')) {
    return 'The cloud no longer accepts this PC (another PC was connected). Connect this PC again with a new pairing code.';
  }
  return s.lastError ?? 'The cloud could not save the data.';
}

/** Short label + colour + detail for the sidebar and the Setup page. */
export function describeSync(s: SyncStatus | undefined | null): { tone: SyncTone; label: string; detail: string } {
  if (!s || !s.paired) return { tone: 'off', label: 'Cloud backup off', detail: 'This PC is not connected to a cloud.' };
  const problem = syncProblem(s);
  const offline = s.agent?.lastErrorCode === 'CLOUD_UNREACHABLE' || /Cannot reach the cloud/i.test(s.lastError ?? '');
  if (s.stale) {
    return {
      tone: 'bad',
      label: s.lastSuccessAt ? `Cloud: last sync ${fromNow(s.lastSuccessAt)}` : 'Cloud: never synced',
      detail: problem ?? 'Nothing has reached the cloud for over 24 hours.',
    };
  }
  if (problem) {
    return {
      tone: 'warn',
      label: offline ? `Offline · ${plural(s.pending, 'change')} waiting` : 'Cloud needs attention',
      detail: problem,
    };
  }
  if (s.pending > 0 && !s.lastSuccessAt) return { tone: 'busy', label: `Uploading · ${plural(s.pending, 'change')} left`, detail: 'Sending the first full copy to the cloud.' };
  return {
    tone: 'ok',
    label: s.lastSuccessAt ? `Cloud synced ${fromNow(s.lastSuccessAt)}` : 'Cloud connected',
    detail: s.pending > 0 ? `${plural(s.pending, 'new change')} will go with the next sync.` : 'Everything is in the cloud.',
  };
}
