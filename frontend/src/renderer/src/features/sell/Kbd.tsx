import type { ReactNode } from 'react';
import { cn } from '@renderer/lib/cn';

/** Keyboard key chip, e.g. <Kbd>F8</Kbd>. `dark` for use on the dark amount-due block / accent buttons. */
export function Kbd({ children, dark, className }: { children: ReactNode; dark?: boolean; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-block rounded-full border px-2 py-[3px] font-sans text-[10.5px] font-medium leading-none',
        dark ? 'border-current bg-transparent text-current opacity-60' : 'border-line bg-raised text-muted',
        className,
      )}
    >
      {children}
    </kbd>
  );
}
