import { formatMoney } from '@renderer/lib/money';
import { NumberInput } from '@renderer/components/ui';

export const DENOMINATIONS = [5000, 2000, 1000, 500, 100, 50, 20, 10, 5, 2, 1];

export function denomTotalCents(d: Record<string, number>) {
  return Object.entries(d).reduce((a, [k, n]) => a + Math.round(Number(k) * 100) * (n || 0), 0);
}

/** Count notes and coins (LKR). Keys are rupee values, counts are pieces. */
export function DenominationCounter({ value, onChange }: { value: Record<string, number>; onChange: (v: Record<string, number>) => void }) {
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-2">
      {DENOMINATIONS.map((d) => (
        <div key={d} className="flex items-center gap-3">
          <span className="w-16 text-right text-sm font-semibold tabular-nums text-ink">Rs.{d.toLocaleString()}</span>
          <span className="text-muted">×</span>
          <div className="w-20">
            <NumberInput value={value[d] ?? null} min={0} onChange={(n) => onChange({ ...value, [d]: n ?? 0 })} />
          </div>
          <span className="ml-auto text-sm tabular-nums text-muted">{formatMoney(Math.round(d * 100) * (value[d] ?? 0))}</span>
        </div>
      ))}
    </div>
  );
}
