import { Delete } from 'lucide-react';
import { cn } from '@renderer/lib/cn';

/** Large touch numpad that edits a text value (digits + optional decimal point). */
export function Numpad({ value, onChange, decimals = 2, onEnter, className }: { value: string; onChange: (v: string) => void; decimals?: number; onEnter?: () => void; className?: string }) {
  const press = (k: string) => {
    if (k === 'back') return onChange(value.slice(0, -1));
    if (k === 'clear') return onChange('');
    if (k === '.') {
      if (decimals === 0 || value.includes('.')) return;
      return onChange(value === '' ? '0.' : `${value}.`);
    }
    const dot = value.indexOf('.');
    if (dot >= 0 && value.length - dot > decimals) return;
    onChange(value === '0' ? k : value + k);
  };
  const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', decimals > 0 ? '.' : 'clear', '0', 'back'];
  return (
    <div className={cn('grid grid-cols-3 gap-2', className)}>
      {keys.map((k) => (
        <button
          key={k}
          type="button"
          onClick={() => press(k)}
          className="flex h-14 items-center justify-center rounded-2xl bg-raised text-xl font-medium text-ink transition-colors hover:bg-ink/[0.08] active:bg-accent-soft"
        >
          {k === 'back' ? <Delete className="h-5 w-5" /> : k === 'clear' ? 'C' : k}
        </button>
      ))}
      {onEnter && (
        <button type="button" onClick={onEnter} className="col-span-3 h-14 rounded-2xl bg-primary text-lg font-medium text-primary-ink active:bg-primary/85">
          Enter
        </button>
      )}
    </div>
  );
}
