import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';

dayjs.extend(relativeTime);

let dateFormat = 'DD MMM YYYY';
export const setDateFormat = (f: string) => (dateFormat = f);

export const fmtDate = (d: string | Date | null | undefined) => (d ? dayjs(d).format(dateFormat) : '—');
export const fmtDateTime = (d: string | Date | null | undefined) => (d ? dayjs(d).format(`${dateFormat} HH:mm`) : '—');
export const fmtTime = (d: string | Date | null | undefined) => (d ? dayjs(d).format('HH:mm') : '—');
export const fromNow = (d: string | Date | null | undefined) => (d ? dayjs(d).fromNow() : '—');
/** @db.Date values come back as "2026-11-19T00:00:00.000Z" — show the calendar day, no timezone shift. */
export const fmtDay = (d: string | null | undefined) => (d ? dayjs(d.slice(0, 10)).format(dateFormat) : '—');
export const ymd = (d: dayjs.ConfigType = new Date()) => dayjs(d).format('YYYY-MM-DD');

export function fmtQty(q: number | null | undefined, unit?: string | null) {
  const v = q ?? 0;
  const s = Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return unit ? `${s} ${unit}` : s;
}

export const fmtPct = (v: number | null | undefined) => `${(v ?? 0).toFixed(1)}%`;

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

/** Plain-words label for a credit statement row ("Added (adjustment)" instead of "adjustment"). */
export function ledgerTypeLabel(entry: { type: string; debit?: number | null; credit?: number | null }) {
  if (entry.type === 'adjustment') return entry.debit ? 'Added (adjustment)' : 'Reduced (adjustment)';
  if (entry.type === 'write_off') return 'Written off';
  const t = entry.type.replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}
