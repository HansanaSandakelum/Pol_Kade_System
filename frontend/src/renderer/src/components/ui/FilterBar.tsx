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
    <div className="rounded-panel bg-card px-4 pb-2 pt-3">
      <div className="flex flex-wrap items-end gap-3">{children}</div>
      {open && more && <div className="mt-3 flex flex-wrap items-end gap-3 border-t border-line pt-3">{more}</div>}
      {more && (
        <div className="mt-2 text-center">
          <button onClick={() => setOpen(!open)} className="text-label font-medium text-accent hover:underline">
            {open ? 'Fewer filters' : 'More filters'}
          </button>
        </div>
      )}
    </div>
  );
}
