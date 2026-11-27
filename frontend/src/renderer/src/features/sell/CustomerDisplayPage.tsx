import { useEffect, useState } from 'react';
import type { CustomerDisplayPayload } from '@shared/types/ipc';
import { fmtQty } from '@renderer/lib/format';

const money = (c: number, sym: string) => `${sym}${(c / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Customer-facing second screen (separate Electron window, route #/display). */
export function CustomerDisplayPage() {
  const [p, setP] = useState<CustomerDisplayPayload | null>(null);
  useEffect(() => window.pos?.display.onUpdate(setP), []);
  const sym = p?.currencySymbol ?? 'Rs.';

  if (!p || p.state === 'idle' || (p.state === 'cart' && p.lines.length === 0)) {
    return (
      <div className="flex h-screen flex-col items-center justify-center bg-sidebar text-white">
        <div className="flex h-24 w-24 items-center justify-center rounded-3xl bg-accent-soft text-5xl font-bold text-sidebar">G</div>
        <h1 className="mt-8 text-5xl font-bold tracking-tight">{p?.shopName || 'Welcome'}</h1>
        <p className="mt-3 text-xl text-sidebar-muted">{p?.message ?? 'Welcome! Ayubowan! Vanakkam!'}</p>
      </div>
    );
  }
  if (p.state === 'paid') {
    return (
      <div className="flex h-screen flex-col items-center justify-center bg-sidebar text-white">
        <p className="text-2xl text-sidebar-muted">Total {money(p.total, sym)}</p>
        {!!p.change && (
          <>
            <p className="mt-8 text-3xl text-accent-soft">Your change</p>
            <p className="text-[120px] font-bold leading-none tabular-nums">{money(p.change, sym)}</p>
          </>
        )}
        <p className="mt-10 text-3xl">{p.message ?? 'Thank you!'}</p>
      </div>
    );
  }
  return (
    <div className="flex h-screen bg-panel">
      <div className="flex-1 overflow-hidden p-8">
        <h2 className="text-2xl font-semibold text-muted">{p.shopName}</h2>
        <div className="mt-6 space-y-2">
          {p.lines.slice(-12).map((l, i) => (
            <div key={i} className="flex justify-between text-2xl">
              <span>
                {l.name} <span className="text-muted">× {fmtQty(l.qty)}</span>
              </span>
              <span className="tabular-nums">{money(l.total, sym)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="flex w-[40%] flex-col justify-center bg-sidebar p-10 text-white">
        {p.lastItem && (
          <div className="mb-10">
            <p className="text-xl text-sidebar-muted">Last item</p>
            <p className="text-3xl font-semibold">{p.lastItem.name}</p>
            <p className="text-4xl tabular-nums text-accent-soft">{money(p.lastItem.total, sym)}</p>
          </div>
        )}
        <p className="text-2xl text-sidebar-muted">Total</p>
        <p className="text-[96px] font-bold leading-none tabular-nums">{money(p.total, sym)}</p>
      </div>
    </div>
  );
}
