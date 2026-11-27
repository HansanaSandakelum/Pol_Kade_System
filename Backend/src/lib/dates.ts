/** Business-day helpers. A "business date" is a YYYY-MM-DD string in the shop timezone. */

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function parts(d: Date, tz: string) {
  const p = Object.fromEntries(fmt(tz).formatToParts(d).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

export function businessDate(now: Date, tz: string): string {
  const p = parts(now, tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

export function hourInTz(d: Date, tz: string): number {
  return parts(d, tz).h;
}

/** YYYY-MM-DD → Date at UTC midnight (what Prisma expects for @db.Date columns). */
export const dateOnly = (ymd: string): Date => new Date(`${ymd}T00:00:00.000Z`);
/** Date (from a @db.Date column) → YYYY-MM-DD. */
export const ymdOf = (d: Date): string => d.toISOString().slice(0, 10);

export function addDays(ymd: string, days: number): string {
  const d = dateOnly(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return ymdOf(d);
}

export function daysBetween(fromYmd: string, toYmd: string): number {
  return Math.round((dateOnly(toYmd).getTime() - dateOnly(fromYmd).getTime()) / 86_400_000);
}

function tzOffsetMs(at: Date, tz: string): number {
  const p = parts(at, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Instant at which business day `ymd` starts in `tz`. */
export function startOfBusinessDay(ymd: string, tz: string): Date {
  const guess = dateOnly(ymd).getTime();
  let t = guess - tzOffsetMs(new Date(guess), tz);
  t = guess - tzOffsetMs(new Date(t), tz);
  return new Date(t);
}

/** [start, end) instants covering business dates from..to inclusive. */
export function businessRange(fromYmd: string, toYmd: string, tz: string): { start: Date; end: Date } {
  return { start: startOfBusinessDay(fromYmd, tz), end: startOfBusinessDay(addDays(toYmd, 1), tz) };
}

export function startOfWeek(ymd: string): string {
  const dow = dateOnly(ymd).getUTCDay(); // 0 = Sunday
  return addDays(ymd, -((dow + 6) % 7)); // weeks start on Monday
}

export function startOfMonth(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

export const ymdCompact = (ymd: string) => ymd.replaceAll('-', '');
