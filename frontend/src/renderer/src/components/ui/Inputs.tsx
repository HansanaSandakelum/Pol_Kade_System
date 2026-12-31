import { forwardRef, useEffect, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { ChevronsUpDown } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { getMoneyFormat, parseMoney, toRupees } from '@renderer/lib/money';

const base =
  'w-full rounded-2xl border border-line/70 bg-raised px-4 text-sm text-ink placeholder:text-muted/70 transition-colors hover:border-line focus:border-accent focus:bg-card focus:outline-none focus:ring-4 focus:ring-accent/15 disabled:opacity-60 disabled:text-muted';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean; leading?: ReactNode }>(function Input(
  { className, invalid, leading, ...rest },
  ref,
) {
  if (leading) {
    return (
      <div className="relative">
        <span className="absolute -translate-y-1/2 pointer-events-none left-4 top-1/2 text-muted">{leading}</span>
        <input ref={ref} className={cn(base, 'h-10 pl-10', invalid && 'border-danger', className)} {...rest} />
      </div>
    );
  }
  return <input ref={ref} className={cn(base, 'h-10', invalid && 'border-danger', className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cn(base, 'min-h-[72px] py-2', className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <div className="relative">
      <select ref={ref} className={cn(base, 'h-10 appearance-none pr-9', className)} {...rest}>
        {children}
      </select>
      <ChevronsUpDown className="absolute w-4 h-4 -translate-y-1/2 pointer-events-none right-3 top-1/2 text-muted" />
    </div>
  );
});

export function Label({ children, htmlFor, className }: { children: ReactNode; htmlFor?: string; className?: string }) {
  return (
    <label htmlFor={htmlFor} className={cn('mb-1.5 block text-label text-muted', className)}>
      {children}
    </label>
  );
}

export function Field({ label, error, hint, children, className, required }: { label: ReactNode; error?: string; hint?: ReactNode; children: ReactNode; className?: string; required?: boolean }) {
  return (
    <div className={className}>
      <Label>
        {label}
        {required && <span className="text-danger"> *</span>}
      </Label>
      {children}
      {error ? <p className="mt-1 text-xs text-danger">{error}</p> : hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

/** Money input in rupees; value/onChange in cents. */
const formatMoneyInput = (input: string) => {
  const cleaned = input.replace(/[^0-9.]/g, '');
  const [whole = '', ...decimalParts] = cleaned.split('.');
  const decimal = decimalParts.join('').slice(0, 2);
  const hasDecimal = cleaned.includes('.');
  const thousands = getMoneyFormat().thousands;
  const groupedWhole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
  return `${groupedWhole}${hasDecimal ? '.' : ''}${decimal}`;
};

export function MoneyInput({ value, onChange, className, autoFocus, placeholder, disabled, id, onEnter }: {
  value: number | null;
  onChange: (cents: number | null) => void;
  className?: string;
  autoFocus?: boolean;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  onEnter?: () => void;
}) {
  const [text, setText] = useState(value === null ? '' : formatMoneyInput(String(toRupees(value))));
  useEffect(() => {
    const parsed = parseMoney(text);
    if (parsed !== value) setText(value === null ? '' : formatMoneyInput(String(toRupees(value))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <Input
      id={id}
      inputMode="decimal"
      value={text}
      disabled={disabled}
      autoFocus={autoFocus}
      placeholder={placeholder ?? '0.00'}
      className={cn('text-right tabular-nums', className)}
      onChange={(e) => {
        const t = formatMoneyInput(e.target.value);
        setText(t);
        onChange(parseMoney(t));
      }}
      onKeyDown={(e) => e.key === 'Enter' && onEnter?.()}
      onFocus={(e) => e.target.select()}
    />
  );
}

export function NumberInput({ value, onChange, decimals = 0, className, min, autoFocus, id, onEnter }: {
  value: number | null;
  onChange: (v: number | null) => void;
  decimals?: number;
  className?: string;
  min?: number;
  autoFocus?: boolean;
  id?: string;
  onEnter?: () => void;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  useEffect(() => {
    if (Number(text) !== value) setText(value === null ? '' : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <Input
      id={id}
      inputMode="decimal"
      value={text}
      autoFocus={autoFocus}
      className={cn('text-right tabular-nums', className)}
      onChange={(e) => {
        let t = e.target.value.replace(/[^0-9.-]/g, '');
        if (decimals === 0) t = t.replace(/\..*/, '');
        else if (t.includes('.')) t = t.slice(0, t.indexOf('.') + 1 + decimals);
        setText(t);
        const n = t === '' || t === '-' || t === '.' ? null : Number(t);
        onChange(n === null || Number.isNaN(n) ? null : min !== undefined ? Math.max(min, n) : n);
      }}
      onKeyDown={(e) => e.key === 'Enter' && onEnter?.()}
      onFocus={(e) => e.target.select()}
    />
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cn('inline-flex cursor-pointer items-center gap-3 text-sm', disabled && 'cursor-not-allowed opacity-50')}>
      <SwitchPrimitive.Root
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        className="relative h-6 w-11 shrink-0 rounded-full bg-ink/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent data-[state=checked]:bg-accent"
      >
        <SwitchPrimitive.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white shadow transition-transform data-[state=checked]:bg-accent-ink data-[state=checked]:translate-x-[22px]" />
      </SwitchPrimitive.Root>
      {label}
    </label>
  );
}

export function Checkbox({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cn('inline-flex cursor-pointer items-center gap-2 text-sm', disabled && 'opacity-50')}>
      <input type="checkbox" className="h-4 w-4 rounded border-line [accent-color:rgb(var(--c-accent))]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function DateRangePicker({ from, to, onChange }: { from: string; to: string; onChange: (r: { from: string; to: string }) => void }) {
  return (
    <div className="flex items-center gap-2">
      <Input type="date" value={from} max={to} onChange={(e) => onChange({ from: e.target.value, to })} className="w-[150px]" />
      <span className="text-muted">–</span>
      <Input type="date" value={to} min={from} onChange={(e) => onChange({ from, to: e.target.value })} className="w-[150px]" />
    </div>
  );
}
