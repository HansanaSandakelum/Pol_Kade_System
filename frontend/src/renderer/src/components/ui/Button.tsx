import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@renderer/lib/cn';

type Variant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger' | 'soft';
type Size = 'sm' | 'md' | 'lg' | 'xl';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
  /** keyboard shortcut hint shown on the button, e.g. "F5" */
  kbd?: string;
}

const variants: Record<Variant, string> = {
  primary: 'bg-primary text-primary-ink hover:bg-primary/85 disabled:bg-primary/30',
  accent: 'bg-accent text-accent-ink hover:bg-accent/90 disabled:bg-accent/40',
  secondary: 'border border-line bg-card text-ink hover:bg-raised disabled:text-muted disabled:hover:bg-card',
  ghost: 'text-ink hover:bg-ink/5 disabled:text-muted',
  danger: 'bg-danger text-danger-ink hover:bg-danger/90 disabled:bg-danger/40',
  soft: 'bg-accent-soft text-accent-dark hover:bg-accent-soft/70 disabled:opacity-50',
};
const sizes: Record<Size, string> = {
  sm: 'h-8 px-3.5 text-[13px] gap-1.5',
  md: 'h-10 px-5 text-sm gap-2',
  lg: 'h-12 px-6 text-[15px] gap-2',
  xl: 'h-16 px-7 text-lg gap-3 rounded-[20px]',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading, icon, kbd, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap rounded-full font-medium transition-[background-color,border-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:active:scale-100',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
      {kbd && <kbd className="ml-1 rounded-full border border-current px-1.5 py-px text-[10px] font-medium opacity-50">{kbd}</kbd>}
    </button>
  );
});

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { label: string; size?: 'sm' | 'md' | 'lg' }>(function IconButton(
  { label, size = 'md', className, children, type = 'button', ...rest },
  ref,
) {
  const s = size === 'sm' ? 'h-8 w-8' : size === 'lg' ? 'h-12 w-12' : 'h-10 w-10';
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cn('inline-flex items-center justify-center rounded-full text-ink transition-colors hover:bg-ink/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40', s, className)}
      {...rest}
    >
      {children}
    </button>
  );
});
