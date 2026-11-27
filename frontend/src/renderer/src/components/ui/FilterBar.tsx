import { useState, type ReactNode } from 'react';
import { cn } from '@renderer/lib/cn';
import { Label } from './Inputs';

export function FilterItem({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-[170px] flex-1', className)}>
      <Label>{label}</Label>
      {children}
    </div>
  );
}

/** Card with labelled filters in a row, plus an expandable "MORE FILTERS" section. */
export function FilterBar({ children, more }: { children: ReactNode; more?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-card border border-line bg-card px-5 pb-3 pt-4">
      <div className="flex flex-wrap items-end gap-4">{children}</div>
      {open && more && <div className="mt-4 flex flex-wrap items-end gap-4 border-t border-line pt-4">{more}</div>}
      {more && (
        <div className="mt-3 text-center">
          <button onClick={() => setOpen(!open)} className="text-label font-semibold uppercase text-accent hover:underline">
            {open ? 'Fewer filters' : 'More filters'}
          </button>
        </div>
      )}
    </div>
  );
}
