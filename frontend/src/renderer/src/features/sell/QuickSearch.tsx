import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Barcode, List } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { formatMoney } from '@renderer/lib/money';
import { fmtQty } from '@renderer/lib/format';
import { searchIndex, useProductIndex } from '@renderer/api/productIndex';
import type { IndexProduct } from '@renderer/types/api';
import { Kbd } from './Kbd';
import { useAddToCart } from './useAddToCart';
import { ProductName } from '@renderer/components/ProductName';
import { useNameLang } from '@renderer/lib/productNames';

const MAX_RESULTS = 8;

/** "3*4792000000001" → qty 3 + code. */
export const parseQtyPrefix = (raw: string): { qty: number; query: string } => {
  const m = raw.match(/^\s*(\d{1,3})\s*[*xX]\s*(.*)$/);
  return m ? { qty: Math.max(1, Number(m[1])), query: m[2].trim() } : { qty: 1, query: raw.trim() };
};

export interface QuickSearchHandle {
  focus(): void;
  /** clears the box; returns true when there was text to clear */
  clear(): boolean;
  value(): string;
}

interface Props {
  /** Enter with an empty box (go to payment) */
  onEmptyEnter(): void;
  onOpenPicker(query: string): void;
}

/** Scan / search box. Enter adds the exact code, else the highlighted match. ↑ ↓ move in the dropdown. */
export const QuickSearch = forwardRef<QuickSearchHandle, Props>(function QuickSearch({ onEmptyEnter, onOpenPicker }, ref) {
  const lang = useNameLang();
  const list = useProductIndex((s) => s.list);
  const { addProduct, scan } = useAddToCart();
  const [query, setQuery] = useState('');
  const [hi, setHi] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    clear: () => {
      const had = !!inputRef.current?.value;
      if (inputRef.current) inputRef.current.value = '';
      setQuery('');
      setHi(0);
      return had;
    },
    value: () => inputRef.current?.value ?? query,
  }));

  const { qty, query: clean } = parseQtyPrefix(query);
  const results = useMemo(() => searchIndex(list, clean, MAX_RESULTS), [list, clean]);

  const pick = (p: IndexProduct, times = qty) => {
    addProduct(p, times > 1 ? { qty: times } : {});
    setQuery('');
    setHi(0);
    inputRef.current?.focus();
  };

  const onKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && results.length) {
      e.preventDefault();
      setHi((h) => Math.min(results.length - 1, h + 1));
    } else if (e.key === 'ArrowUp' && results.length) {
      e.preventDefault();
      setHi((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter' && !e.ctrlKey) {
      e.preventDefault();
      // Read the live DOM value: a scanner types faster than React re-renders, so `query` can be stale.
      const input = e.currentTarget;
      const raw = input.value;
      if (!raw.trim()) return onEmptyEnter();
      const { qty: n, query: q } = parseQtyPrefix(raw);
      if (!q) return;
      // exact code (barcode / scale / SKU) wins over the highlighted search result
      const idx = useProductIndex.getState();
      const exact = idx.byBarcode.has(q) || idx.bySku.has(q.toLowerCase()) || /^\d{8,14}$/.test(q);
      if (exact || raw !== query || results.length === 0) {
        input.value = '';
        setQuery('');
        setHi(0);
        await scan(q, n);
      } else pick(results[hi], n);
    }
  };

  return (
    <div className="relative shrink-0">
      <Barcode className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
      <input
        id="quick-search"
        ref={inputRef}
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setHi(0);
        }}
        onKeyDown={(e) => void onKeyDown(e)}
        placeholder="Scan barcode / type item — English, සිංහල or Singlish · Enter adds · 3*code adds 3"
        className="h-14 w-full rounded-full border-[1.5px] border-line bg-card pl-12 pr-40 text-[15px] text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none focus:ring-[5px] focus:ring-accent/15"
      />
      <button
        type="button"
        tabIndex={-1}
        onClick={() => onOpenPicker(clean)}
        className="absolute right-2 top-1/2 inline-flex h-10 -translate-y-1/2 items-center gap-1.5 rounded-full bg-raised px-3.5 text-[12px] font-medium text-muted hover:text-ink"
        title="Open item list (F2)"
      >
        <List className="h-3.5 w-3.5" /> Item list <Kbd>F2</Kbd>
      </button>

      {clean && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 overflow-hidden rounded-[20px] border border-line/60 bg-card p-1.5 shadow-pop">
          {results.length === 0 ? (
            <p className="px-4 py-5 text-center text-sm text-muted">No match — press Enter to look up “{clean}”</p>
          ) : (
            results.map((p, i) => {
              const out = p.trackStock && p.stockOnHand <= 0;
              return (
                <button
                  key={p.id}
                  type="button"
                  tabIndex={-1}
                  onMouseEnter={() => setHi(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(p);
                  }}
                  className={cn('grid w-full grid-cols-[1fr_auto_auto] items-center gap-4 rounded-2xl px-3 py-2.5 text-left text-[13px]', i === hi && 'bg-accent-tint', out && 'opacity-60')}
                >
                  <span className="min-w-0">
                    <ProductName product={p} lang={lang} query={clean} mainClass="block truncate font-medium text-ink" subClass="block truncate text-[12px] text-ink/70" />
                    <span className="block truncate text-[11px] text-muted">
                      {p.sku}
                      {p.barcodes[0] ? ` · ${p.barcodes[0].code}` : ''}
                      {p.pluCode ? ` · PLU ${p.pluCode}` : ''}
                    </span>
                  </span>
                  <span className={cn('text-[12px] tabular-nums', out ? 'text-danger' : 'text-muted')}>
                    {!p.trackStock ? '' : out ? 'Out of stock' : `${fmtQty(p.stockOnHand, p.unit)} in stock`}
                  </span>
                  <span className="w-28 text-right font-semibold tabular-nums text-ink">
                    {qty > 1 && <span className="font-normal text-muted">{qty} × </span>}
                    {formatMoney(p.price)}
                    {p.soldByWeight && <span className="font-normal text-muted">/{p.unit}</span>}
                  </span>
                </button>
              );
            })
          )}
          <div className="mt-1 border-t border-line/60 px-3 pb-1 pt-2 text-[11px] text-muted">↑ ↓ choose · Enter add · Esc clear</div>
        </div>
      )}
    </div>
  );
});
