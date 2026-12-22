import type { ReactNode } from 'react';
import { cn } from '@renderer/lib/cn';

export interface TabItem<T extends string> {
  value: T;
  label: ReactNode;
  badge?: number | string | null;
}

/** Pill tabs on a white track (page sections, report types). */
export function Tabs<T extends string>({ items, value, onChange, className }: { items: TabItem<T>[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div className={cn('no-scrollbar overflow-x-auto overflow-y-hidden', className)}>
      <div role="tablist" className="inline-flex gap-1 rounded-full bg-card p-1">
        {items.map((t) => (
          <button
            key={t.value}
            role="tab"
            aria-selected={t.value === value}
            onClick={() => onChange(t.value)}
            className={cn(
              'flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              t.value === value ? 'bg-primary text-primary-ink' : 'text-muted hover:bg-raised hover:text-ink',
            )}
          >
            {t.label}
            {t.badge ? <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-ink">{t.badge}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Segmented control (Today / This Week / This Month). */
export function SegmentedControl<T extends string>({ items, value, onChange, size = 'md' }: { items: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; size?: 'md' | 'lg' }) {
  return (
    <div className="inline-flex rounded-full bg-raised p-1">
      {items.map((t) => (
        <button
          key={t.value}
          onClick={() => onChange(t.value)}
          className={cn(
            'rounded-full px-4 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            size === 'lg' ? 'h-11 text-[15px]' : 'h-8 text-[13px]',
            t.value === value ? 'bg-primary text-primary-ink' : 'text-muted hover:text-ink',
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
