import type { ReactNode } from 'react';
import { Loader2, Package } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { getBackendUrl } from '@renderer/api/client';

export function Card({ title, actions, children, className, bodyClassName, subtitle }: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn('rounded-card border border-line bg-card', className)}>
      {(title || actions) && (
        <header className="flex items-start justify-between gap-3 px-5 pb-2 pt-4">
          <div className="min-w-0">
            {title && <h3 className="text-[15px] font-semibold leading-snug text-ink">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cn('px-5 pb-5', !(title || actions) && 'pt-5', bodyClassName)}>{children}</div>
    </section>
  );
}

export function KpiStat({ label, value, delta, tone }: { label: string; value: ReactNode; delta?: ReactNode; tone?: 'up' | 'down' | 'neutral' }) {
  // Long amounts (Rs.1,234,567.89) step down in size instead of wrapping mid-number.
  const len = typeof value === 'string' ? value.length : 0;
  const size = len >= 15 ? 'text-[18px]' : len >= 13 ? 'text-[21px]' : len >= 12 ? 'text-[24px]' : 'text-[28px]';
  return (
    <div className="min-w-0 rounded-card border border-line bg-card p-5">
      <p className="text-label font-medium uppercase text-muted">{label}</p>
      <p className={cn('mt-2 truncate pb-1 font-semibold leading-tight tracking-tight text-ink tabular-nums', size)} title={typeof value === 'string' ? value : undefined}>
        {value}
      </p>
      {delta && <p className={cn('mt-2 text-[13px]', tone === 'down' ? 'text-danger' : tone === 'up' ? 'text-success' : 'text-muted')}>{delta}</p>}
    </div>
  );
}

const badgeTones = {
  lime: 'bg-accent text-accent-ink',
  olive: 'bg-accent-tint text-accent-dark',
  grey: 'bg-ink/[0.08] text-muted',
  red: 'bg-danger-tint text-danger',
  amber: 'bg-warning-tint text-warning',
  green: 'bg-success-tint text-success',
  dark: 'bg-ink text-panel',
};
export type BadgeTone = keyof typeof badgeTones;

export function Badge({ tone = 'grey', children, className }: { tone?: BadgeTone; children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', badgeTones[tone], className)}>{children}</span>;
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
      <div className="mb-3 rounded-full bg-ink/5 p-3 text-muted">{icon ?? <Package className="h-6 w-6" />}</div>
      <p className="text-[15px] font-semibold text-ink">{title}</p>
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
    <div className={cn('flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-ink/[0.06] text-muted/70', className)} style={{ width: size, height: size }}>
      {src ? <img src={src} alt="" className="h-full w-full object-cover" loading="lazy" /> : <Package style={{ width: size * 0.45, height: size * 0.45 }} />}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[28px] font-bold leading-tight tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
