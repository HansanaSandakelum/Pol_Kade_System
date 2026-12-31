import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Lock } from 'lucide-react';
import { Button, Card, Field, Input, Spinner } from '@renderer/components/ui';
import { errorMessage } from '@renderer/api/client';
import { RESET_SCOPES, resetApi, type ResetPreview, type ResetResult, type ResetScope } from '@renderer/api/reset';
import { cn } from '@renderer/lib/cn';
import { toast } from '@renderer/stores/toastStore';

const n = (v: number) => v.toLocaleString();

const SCOPES: Record<ResetScope, { title: string; text: string; count: (c: ResetPreview['counts']) => string }> = {
  sales: {
    title: 'Sales history',
    text: 'All bills, returns, register sessions and cash records. Receipt numbers start again from 1. What customers owe on credit stays — tick Customer credit book too if you want to clear that.',
    count: (c) => `${n(c.sales.sales)} sales · ${n(c.sales.returns)} returns`,
  },
  credit: {
    title: 'Customer credit book',
    text: 'All credit bills, payments and statement rows. Every customer’s balance becomes 0. Customers and their limits stay.',
    count: (c) => `${n(c.credit.entries)} statement rows`,
  },
  customers: {
    title: 'Customers',
    text: 'All customers (the walk-in customer stays). Their gift cards and loyalty points go too.',
    count: (c) => `${n(c.customers.customers)} customers`,
  },
  products: {
    title: 'Products',
    text: 'All products, barcodes, categories and brands. Their stock on hand goes with them, and unfinished stock takes and transfers are cancelled. Use this before importing a new product list. Past bills keep their item names; old GRNs, purchase orders and stock history show the item as deleted. Tick Stock quantities too to clear stock history.',
    count: (c) => `${n(c.products.products)} products`,
  },
  stock: {
    title: 'Stock quantities',
    text: 'Every product’s stock becomes 0, and stock history (adjustments, stock takes, transfers) is cleared. Products stay.',
    count: (c) => `${n(c.stock.movements)} stock movements`,
  },
  purchases: {
    title: 'Suppliers & purchases',
    text: 'All suppliers, purchase orders, GRNs, supplier returns, payments and balances. Products and their stock stay.',
    count: (c) => `${n(c.purchases.suppliers)} suppliers · ${n(c.purchases.grns)} GRNs`,
  },
  expenses: {
    title: 'Expenses',
    text: 'All recorded expenses. Expense categories stay.',
    count: (c) => `${n(c.expenses.expenses)} expenses`,
  },
};

export function ResetDataSection() {
  const preview = useQuery({ queryKey: ['reset-preview'], queryFn: resetApi.preview, staleTime: 0 });
  const [picked, setPicked] = useState<Set<ResetScope>>(new Set());
  const [typed, setTyped] = useState('');
  const [pin, setPin] = useState('');
  const [result, setResult] = useState<ResetResult | null>(null);
  const requires = preview.data?.requires;

  // Picked scopes plus what they need; `because` says which picked scope forced each one.
  const { all, because } = useMemo(() => {
    const out = new Set<ResetScope>();
    const why = new Map<ResetScope, ResetScope>();
    const add = (s: ResetScope, by?: ResetScope) => {
      if (out.has(s)) return;
      out.add(s);
      if (by && !picked.has(s)) why.set(s, by);
      (requires?.[s] ?? []).forEach((r) => add(r, by ?? s));
    };
    picked.forEach((s) => add(s));
    return { all: RESET_SCOPES.filter((s) => out.has(s)), because: why };
  }, [picked, requires]);

  const run = useMutation({
    mutationFn: () => resetApi.run([...picked], pin),
    onSuccess: (r) => {
      setResult(r);
      toast.success('Data deleted', `Backup saved first: ${r.backupFile}`);
    },
    onError: (e) => toast.error('Nothing was deleted', errorMessage(e)),
  });

  const salesBlocked = all.includes('sales') && (preview.data?.openSessions ?? 0) > 0;
  const ready = all.length > 0 && typed === 'RESET' && /^\d{4,8}$/.test(pin) && !salesBlocked;

  if (result) {
    return (
      <Card title="Reset finished">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-success" />
          <div className="space-y-2 text-sm">
            <p>Deleted: {result.scopes.map((s) => SCOPES[s].title).join(', ')}.</p>
            <p className="text-muted">
              A backup was saved first: <b className="text-ink">{result.backupFile}</b>. If something was deleted by mistake, restore it from Setup → Backup &amp; restore.
            </p>
            <Button className="mt-2" onClick={() => window.location.reload()}>
              Reload the app
            </Button>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 rounded-2xl border border-danger/40 bg-danger-tint p-4 text-sm">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-danger" />
        <div>
          <p className="font-medium text-ink">Reset data — deletes data permanently</p>
          <p className="text-muted">Use this to clear old data and start fresh. A backup is made automatically before anything is deleted. Users, settings and the audit log are always kept.</p>
        </div>
      </div>

      <Card title="1. Choose what to delete">
        {!preview.data ? (
          <Spinner />
        ) : (
          <div className="space-y-2">
            {RESET_SCOPES.map((s) => {
              const on = all.includes(s);
              const forcedBy = because.get(s);
              return (
                <label
                  key={s}
                  className={cn(
                    'flex cursor-pointer items-start gap-3 rounded-2xl border p-3 transition',
                    on ? 'border-danger/60 bg-danger-tint' : 'border-line hover:bg-raised',
                    forcedBy && 'cursor-default',
                  )}
                >
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 [accent-color:rgb(var(--c-danger))]"
                    checked={on}
                    disabled={!!forcedBy}
                    onChange={(e) =>
                      setPicked((cur) => {
                        const next = new Set(cur);
                        if (e.target.checked) next.add(s);
                        else next.delete(s);
                        return next;
                      })
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-medium text-ink">{SCOPES[s].title}</span>
                      <span className="text-[13px] tabular-nums text-muted">{SCOPES[s].count(preview.data.counts)}</span>
                    </span>
                    <span className="block text-[13px] text-muted">{SCOPES[s].text}</span>
                    {forcedBy && (
                      <span className="mt-1 flex items-center gap-1 text-[12px] font-medium text-danger">
                        <Lock className="h-3 w-3" /> Needed because {SCOPES[forcedBy].title.toLowerCase()} is being deleted
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </Card>

      {all.length > 0 && (
        <Card title="2. Confirm">
          <div className="space-y-4">
            <p className="text-sm">
              This will permanently delete: <b>{all.map((s) => SCOPES[s].title).join(', ')}</b>.
            </p>
            {salesBlocked && <p className="rounded-xl bg-warning-tint p-3 text-sm text-ink">A register is open. Close the register first, then reset the sales history.</p>}
            <Field label='Type RESET to confirm'>
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="RESET" autoComplete="off" />
            </Field>
            <Field label="Your PIN" hint="The PIN you use to approve things at the till.">
              <Input type="password" inputMode="numeric" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} placeholder="••••" autoComplete="off" className="w-40 tracking-widest" />
            </Field>
            <Button variant="danger" disabled={!ready} loading={run.isPending} onClick={() => run.mutate()}>
              {run.isPending ? 'Making a backup and deleting…' : 'Delete selected data'}
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
