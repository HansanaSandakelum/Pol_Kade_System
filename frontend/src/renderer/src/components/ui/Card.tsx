import type { ReactNode } from 'react';
import { Loader2, Package } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { getBackendUrl } from '@renderer/api/client';
import { getMoneyFormat } from '@renderer/lib/money';

export function Card({ title, actions, children, className, bodyClassName, subtitle }: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn('rounded-panel bg-card', className)}>
      {(title || actions) && (
        <header className="flex items-start justify-between gap-3 px-4 pb-1.5 pt-3.5">
          <div className="min-w-0">
            {title && <h3 className="text-[15px] font-medium leading-snug text-ink">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cn('px-4 pb-3.5', !(title || actions) && 'pt-3.5', bodyClassName)}>{children}</div>
    </section>
  );
}

/** Splits "Rs.1,250.50" / "-Rs.5.00" into sign, currency symbol and number so the symbol can be set smaller. */
function splitMoney(value: ReactNode): { sign: string; symbol: string; num: string } | null {
  if (typeof value !== 'string') return null;
  const { symbol } = getMoneyFormat();
  if (!symbol) return null;
  const m = value.match(/^([+-]?)(.*)$/);
  if (!m || !m[2].startsWith(symbol)) return null;
  return { sign: m[1], symbol: symbol.trim(), num: m[2].slice(symbol.length).trim() };
}

export function KpiStat({ label, value, delta, tone }: { label: string; value: ReactNode; delta?: ReactNode; tone?: 'up' | 'down' | 'neutral' }) {
  const money = splitMoney(value);
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
  // Long values get a bit smaller, and the size also follows the card's own width (container query),
  // so a number never gets cut off ("Rs.12,3…") in narrow 3- or 4-column grids.
  const len = text?.length ?? 0;
  const max = len >= 14 ? 24 : len >= 11 ? 26 : 30;
  return (
    <div className="flex min-w-0 flex-col rounded-panel bg-card px-4 py-3 [container-type:inline-size]">
      <p className="truncate text-[13px] leading-5 text-muted" title={label}>
        {label}
      </p>
      <p
        className="mt-1.5 overflow-hidden text-ellipsis whitespace-nowrap font-medium leading-tight tracking-tight text-ink tabular-nums"
        style={{ fontSize: `clamp(17px, ${len ? Math.min(14, 150 / len) : 14}cqi, ${max}px)` }}
        title={text}
      >
        {money ? (
          <>
            {money.sign}
            <span className="mr-[0.15em] text-[0.6em] font-normal text-muted">{money.symbol}</span>
            {money.num}
          </>
        ) : (
          value
        )}
      </p>
      {delta && <p className={cn('mt-auto pt-2 text-[13px] leading-5', tone === 'down' ? 'text-danger' : tone === 'up' ? 'text-success' : 'text-muted')}>{delta}</p>}
    </div>
  );
}

const badgeTones = {
  lime: 'bg-accent text-accent-ink',
  olive: 'bg-accent-soft text-accent-dark',
  grey: 'bg-ink/[0.07] text-muted',
  red: 'bg-danger-tint text-danger',
  amber: 'bg-warning-tint text-warning',
  green: 'bg-success-tint text-success',
  dark: 'bg-ink text-card',
};
export type BadgeTone = keyof typeof badgeTones;

export function Badge({ tone = 'grey', children, className }: { tone?: BadgeTone; children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium', badgeTones[tone], className)}>{children}</span>;
}

const statusMap: Record<string, { tone: BadgeTone; label: string }> = {
  ok: { tone: 'green', label: 'OK' },
  due_soon: { tone: 'amber', label: 'Due soon' },
  overdue: { tone: 'red', label: 'Overdue' },
  blocked: { tone: 'dark', label: 'Blocked' },
  open: { tone: 'amber', label: 'Unpaid' },
  partial: { tone: 'olive', label: 'Partially paid' },
  paid: { tone: 'green', label: 'Paid' },
  unpaid: { tone: 'amber', label: 'Unpaid' },
  written_off: { tone: 'grey', label: 'Written off' },
  voided: { tone: 'grey', label: 'Voided' },
  completed: { tone: 'green', label: 'Completed' },
  partially_returned: { tone: 'amber', label: 'Part returned' },
  returned: { tone: 'grey', label: 'Returned' },
  draft: { tone: 'grey', label: 'Draft' },
  ordered: { tone: 'olive', label: 'Ordered' },
  dispatched: { tone: 'lime', label: 'Dispatched' },
  partially_received: { tone: 'amber', label: 'Part received' },
  received: { tone: 'green', label: 'Received' },
  cancelled: { tone: 'grey', label: 'Cancelled' },
  counting: { tone: 'amber', label: 'Counting' },
  submitted: { tone: 'olive', label: 'Submitted' },
  approved: { tone: 'green', label: 'Approved' },
  closed: { tone: 'grey', label: 'Closed' },
  success: { tone: 'green', label: 'Success' },
  failed: { tone: 'red', label: 'Failed' },
  running: { tone: 'amber', label: 'Running' },
};

export function StatusPill({ status }: { status: string }) {
  const s = statusMap[status] ?? { tone: 'grey' as BadgeTone, label: status };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3 rounded-2xl bg-raised p-3.5 text-muted">{icon ?? <Package className="h-6 w-6" />}</div>
      <p className="text-[15px] font-medium text-ink">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-md bg-ink/[0.07]', className)} />;
}

export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <div className={cn('flex items-center justify-center gap-2 py-10 text-muted', className)}>
      <Loader2 className="h-5 w-5 animate-spin" />
      {label && <span className="text-sm">{label}</span>}
    </div>
  );
}

/** Product image (rounded) or a neutral package placeholder. */
export function ProductThumb({ url, size = 40, className }: { url?: string | null; size?: number; className?: string }) {
  const src = url ? (url.startsWith('http') ? url : `${getBackendUrl()}${url}`) : null;
  return (
    <div className={cn('flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-raised text-muted/70', className)} style={{ width: size, height: size }}>
      {src ? <img src={src} alt="" className="h-full w-full object-cover" loading="lazy" /> : <Package style={{ width: size * 0.45, height: size * 0.45 }} />}
    </div>
  );
}

/** One-line product cell for tables: small picture (optional), name, then the SKU in small grey text. */
export function ProductCell({ name, sku, imageUrl, thumb = false, badge }: { name: ReactNode; sku?: string | null; imageUrl?: string | null; thumb?: boolean; badge?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      {thumb && <ProductThumb url={imageUrl} size={24} className="rounded-md" />}
      <span className="truncate font-medium">{name}</span>
      {badge}
      {sku && <span className="shrink-0 font-mono text-[11px] text-muted">{sku}</span>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[22px] font-normal leading-tight tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
