import type { ReactNode } from 'react';
import { cn } from '@renderer/lib/cn';

export interface TabItem<T extends string> {
  value: T;
  label: ReactNode;
  badge?: number | string | null;
}

/** Underline tabs (report style). */
export function Tabs<T extends string>({ items, value, onChange, className }: { items: TabItem<T>[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cn('no-scrollbar flex gap-6 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_rgb(var(--c-line))]', className)}>
      {items.map((t) => (
        <button
          key={t.value}
          role="tab"
          aria-selected={t.value === value}
          onClick={() => onChange(t.value)}
          className={cn(
            'flex shrink-0 items-center gap-2 border-b-2 pb-3 pt-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            t.value === value ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink',
          )}
        >
          {t.label}
          {t.badge ? <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-ink">{t.badge}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Segmented control (Today / This Week / This Month). */
export function SegmentedControl<T extends string>({ items, value, onChange, size = 'md' }: { items: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; size?: 'md' | 'lg' }) {
  return (
    <div className="inline-flex rounded-xl border border-line bg-card p-1">
      {items.map((t) => (
        <button
          key={t.value}
          onClick={() => onChange(t.value)}
          className={cn(
            'rounded-lg px-3 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            size === 'lg' ? 'h-11 text-[15px]' : 'h-8 text-[13px]',
            t.value === value ? 'bg-accent text-accent-ink' : 'text-muted hover:text-ink',
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
