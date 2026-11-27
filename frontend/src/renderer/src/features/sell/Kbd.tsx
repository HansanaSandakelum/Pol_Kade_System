import type { ReactNode } from 'react';
import { cn } from '@renderer/lib/cn';

/** Keyboard key chip, e.g. <Kbd>F8</Kbd>. `dark` for use on the dark amount-due block / accent buttons. */
export function Kbd({ children, dark, className }: { children: ReactNode; dark?: boolean; className?: string }) {
  return (
    <kbd
      className={cn(
        'rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold leading-none',
        dark ? 'border-current bg-transparent text-current opacity-60' : 'border-line bg-card text-muted',
        className,
      )}
    >
      {children}
    </kbd>
  );
}
