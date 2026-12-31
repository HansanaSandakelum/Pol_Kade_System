import { useEffect, useRef } from 'react';
import { ScanLine, Trash2 } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { formatMoney } from '@renderer/lib/money';
import { fmtQty } from '@renderer/lib/format';
import { estimateLine, useCartStore } from '@renderer/stores/cartStore';
import { Kbd } from './Kbd';
import { useSellUi } from './sellStore';
import { lineName, useNameLang, useProductsById } from '@renderer/lib/productNames';

const COLS = 'grid-cols-[36px_minmax(0,1fr)_96px_76px_88px_110px_32px]';

/** Bill lines as a keyboard-friendly table. ↑ ↓ select, + − qty, F4 qty, F5 discount, Del remove. */
export function BillTable({ onAfterAction }: { onAfterAction: () => void }) {
  const lang = useNameLang();
  const byId = useProductsById();
  const { lines, selectedLineId, quote, select, removeLine } = useCartStore();
  const open = useSellUi((s) => s.open);
  const lastSale = useSellUi((s) => s.lastSale);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.querySelector(`[data-line="${selectedLineId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedLineId, lines.length]);

  const quoteLine = (i: number) => quote?.lines.find((l) => l.key === i);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className={cn('grid shrink-0 gap-2 border-b border-line/70 px-2 pb-1.5 text-[12px] text-muted', COLS)}>
        <span>#</span>
        <span>Item</span>
        <span className="text-right">Price</span>
        <span className="text-center">
          Qty <span className="font-mono text-[10px] opacity-70">F4</span>
        </span>
        <span className="text-right">
          Disc. <span className="font-mono text-[10px] opacity-70">F5</span>
        </span>
        <span className="text-right">Total</span>
        <span />
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
        {lines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-muted">
            <ScanLine className="h-10 w-10 opacity-30" />
            <p className="text-[15px] font-medium text-ink">Scan an item to start the bill</p>
            <p className="text-[13px]">
              Type a name or code and press Enter · <Kbd>F2</Kbd> item list · <Kbd>F1</Kbd> all shortcuts
            </p>
            {lastSale && (
              <div className="mt-6 w-full max-w-md rounded-[20px] bg-accent-soft p-4 text-left">
                <p className="text-label text-accent-dark">Last sale · {lastSale.receiptNo}</p>
                <div className="mt-1 flex items-end justify-between">
                  <span className="text-sm text-ink">Total {formatMoney(lastSale.total)}</span>
                  {lastSale.changeGiven > 0 && <span className="text-2xl font-semibold tabular-nums text-accent-dark">Change {formatMoney(lastSale.changeGiven)}</span>}
                </div>
              </div>
            )}
          </div>
        ) : (
          lines.map((l, i) => {
            const ql = quoteLine(i);
            const sel = l.lineId === selectedLineId;
            const disc = (ql?.lineDiscount ?? 0) + (ql?.promoDiscount ?? 0);
            const unit = ql?.unitPrice ?? l.priceOverride ?? l.listPrice;
            return (
              <div
                key={l.lineId}
                data-line={l.lineId}
                onClick={() => select(l.lineId)}
                onDoubleClick={() => open('line', { lineFocus: 'qty' })}
                className={cn(
                  'mt-0.5 grid cursor-default items-center gap-2 rounded-xl px-2 py-1 text-[13px] transition-colors',
                  COLS,
                  sel ? 'bg-accent-tint shadow-[inset_3px_0_0_rgb(var(--c-accent))]' : 'hover:bg-raised',
                )}
              >
                <span className={cn('flex h-7 w-7 items-center justify-center rounded-lg text-[12px] font-medium tabular-nums', sel ? 'bg-accent text-accent-ink' : 'bg-raised text-muted')}>{i + 1}</span>
                <span className="min-w-0">
                  {(() => {
                    const n = lineName(byId, l.productId, l.name, lang);
                    return (
                      <span className="block truncate font-medium text-ink" title={n.sub ? `${n.main} — ${n.sub}` : n.main}>
                        {n.main}
                        {n.sub && <span className="ml-2 text-[11px] font-normal text-muted">{n.sub}</span>}
                      </span>
                    );
                  })()}
                  <span className="block truncate text-[11px] text-muted">
                    {l.misc ? 'Misc item' : l.sku}
                    {l.priceOverride !== null && <span className="ml-1 text-warning">· price changed</span>}
                    {(ql?.promoDiscount ?? 0) > 0 && <span className="ml-1 text-success">· promotion</span>}
                    {l.note && <span className="ml-1 italic">· {l.note}</span>}
                  </span>
                </span>
                <span className="text-right tabular-nums text-ink">
                  {formatMoney(unit, { symbol: false })}
                  {l.soldByWeight && <span className="text-[11px] text-muted">/{l.unit}</span>}
                </span>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    select(l.lineId);
                    open('line', { lineFocus: 'qty' });
                  }}
                  className="mx-auto rounded-full px-2.5 py-0.5 text-center text-[15px] font-semibold tabular-nums text-ink hover:bg-card"
                >
                  {fmtQty(l.qty, l.soldByWeight ? l.unit : null)}
                </button>
                <span className={cn('text-right tabular-nums', disc > 0 ? 'font-medium text-success' : 'text-muted')}>{disc > 0 ? `−${formatMoney(disc, { symbol: false })}` : '—'}</span>
                <span className="text-right font-semibold tabular-nums text-ink">{formatMoney(ql ? ql.lineTotal + ql.cartDiscountAlloc : estimateLine(l), { symbol: false })}</span>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeLine(l.lineId);
                    onAfterAction();
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-danger-tint hover:text-danger"
                  title="Remove (Del)"
                  aria-label="Remove line"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {lines.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-t border-line/70 px-2 pt-2 text-[11.5px] text-muted">
          <span>
            <Kbd>↑ ↓</Kbd> select line
          </span>
          <span>
            <Kbd>+</Kbd> <Kbd>−</Kbd> qty
          </span>
          <span>
            <Kbd>F4</Kbd> qty / price
          </span>
          <span>
            <Kbd>F5</Kbd> line discount
          </span>
          <span>
            <Kbd>Del</Kbd> remove line
          </span>
        </div>
      )}
    </div>
  );
}
