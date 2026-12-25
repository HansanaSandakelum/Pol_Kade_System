import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronRight, Minus, Plus, Scale, Search } from 'lucide-react';
import { Modal } from '@renderer/components/ui';
import { cn } from '@renderer/lib/cn';
import { formatMoney } from '@renderer/lib/money';
import { fmtQty } from '@renderer/lib/format';
import { searchIndex, useProductIndex } from '@renderer/api/productIndex';
import { categoriesApi } from '@renderer/api/catalog';
import { useCartStore } from '@renderer/stores/cartStore';
import type { IndexProduct } from '@renderer/types/api';
import { Kbd } from './Kbd';
import { parseQtyPrefix } from './QuickSearch';
import { useSellUi } from './sellStore';
import { useAddToCart } from './useAddToCart';
import { ProductName } from '@renderer/components/ProductName';
import { useNameLang } from '@renderer/lib/productNames';

const PAGE_STEP = 15;
const MAX_ROWS = 300;

/** F2 item list: filter by typing, ↑ ↓ choose, Enter add, - take one off (empty search box), Ctrl+← → category. Items already on the bill are marked. */
export function ItemPickerDialog() {
  const lang = useNameLang();
  const { dialog, pickerQuery, close } = useSellUi();
  const isOpen = dialog === 'picker';
  const list = useProductIndex((s) => s.list);
  const lines = useCartStore((s) => s.lines);
  const changeQty = useCartStore((s) => s.changeQty);
  const removeLine = useCartStore((s) => s.removeLine);
  const { addProduct } = useAddToCart();
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all, staleTime: 300_000 });
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('all');
  const [hi, setHi] = useState(0);
  const [feedback, setFeedback] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const categoryStripRef = useRef<HTMLDivElement>(null);
  const categoryRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    if (!isOpen) return;
    setQuery(pickerQuery);
    setHi(0);
    setFeedback(null);
    setTimeout(() => inputRef.current?.select(), 0);
  }, [isOpen, pickerQuery]);

  useEffect(() => {
    if (!feedback) return;
    const t = setTimeout(() => setFeedback(null), 2500);
    return () => clearTimeout(t);
  }, [feedback]);

  const { qty, query: q } = parseQtyPrefix(query);
  const activeList = useMemo(() => list.filter((p) => p.active !== false), [list]);
  const cats = useMemo(() => {
    const used = new Set(activeList.map((p) => p.categoryId).filter(Boolean));
    return [{ id: 'all', name: 'All items' }, ...(categories.data ?? []).filter((c) => used.has(c.id)).map((c) => ({ id: c.id, name: c.name }))];
  }, [activeList, categories.data]);
  const catName = useMemo(() => new Map(cats.map((c) => [c.id, c.name])), [cats]);

  const rows = useMemo(() => {
    const inCat = cat === 'all' ? activeList : activeList.filter((p) => p.categoryId === cat);
    const base = q ? searchIndex(inCat, q, MAX_ROWS) : [...inCat].sort((a, b) => a.name.localeCompare(b.name));
    return base.slice(0, MAX_ROWS);
  }, [activeList, cat, q]);

  const onBill = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lines) if (l.productId) m.set(l.productId, (m.get(l.productId) ?? 0) + l.qty);
    return m;
  }, [lines]);

  useEffect(() => setHi(0), [q, cat]);
  useEffect(() => {
    const strip = categoryStripRef.current;
    const active = categoryRefs.current.get(cat);
    if (!strip || !active) return;

    const stripRect = strip.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (activeRect.left < stripRect.left) {
      strip.scrollLeft -= stripRect.left - activeRect.left;
    } else if (activeRect.right > stripRect.right) {
      strip.scrollLeft += activeRect.right - stripRect.right;
    }
  }, [cat, cats]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-row="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [hi]);

  if (!isOpen) return null;

  const add = (p: IndexProduct | undefined) => {
    if (!p) return;
    if (p.soldByWeight && qty === 1) {
      // weighed item: the weight popup takes over
      addProduct(p);
      return;
    }
    addProduct(p, qty > 1 ? { qty } : {});
    setFeedback(`Added ${fmtQty(qty)} × ${p.name}`);
    setQuery('');
    inputRef.current?.focus();
  };

  /** Take one off the product's last line on the bill (0.1 for weighed items, like - on the bill). */
  const takeOne = (p: IndexProduct | undefined) => {
    if (!p) return;
    const line = [...lines].reverse().find((l) => l.productId === p.id);
    if (!line) {
      setFeedback(`${p.name} is not on the bill`);
      return;
    }
    const step = line.soldByWeight ? 0.1 : 1;
    if (line.linePrice !== null || line.qty <= step) {
      // a fixed-amount line (e.g. price-embedded scale barcode) cannot change its quantity: remove it
      removeLine(line.lineId);
      setFeedback(`${p.name} removed from the bill`);
    } else {
      changeQty(line.lineId, -step);
      setFeedback(`Took ${fmtQty(step)} × ${p.name} off`);
    }
    inputRef.current?.focus();
  };

  const moveCat = (dir: number) => {
    const i = cats.findIndex((c) => c.id === cat);
    setCat(cats[(i + dir + cats.length) % cats.length].id);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const last = Math.max(0, rows.length - 1);
    if (e.key === 'F2') {
      e.preventDefault();
      close();
    } else if (ctrl && e.key === 'ArrowRight') {
      e.preventDefault();
      moveCat(1);
    } else if (ctrl && e.key === 'ArrowLeft') {
      e.preventDefault();
      moveCat(-1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHi((h) => Math.min(last, h + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, h - 1));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      setHi((h) => Math.min(last, h + PAGE_STEP));
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, h - PAGE_STEP));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      add(rows[hi]);
    } else if (e.key === '-' && query === '') {
      // only with an empty search box, so names like "coca-cola" can still be typed
      e.preventDefault();
      takeOne(rows[hi]);
    }
  };

  return (
    <Modal open onClose={close} title="Item list" size="screen">
      <div className="flex flex-col h-full gap-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Type to filter — ↑ ↓ choose · Enter add · - take one off · 3* adds 3"
            className="h-12 w-full rounded-card border-2 border-line bg-card pl-10 pr-3 text-[15px] text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
          />
        </div>
        <div ref={categoryStripRef} className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
          <Kbd>Ctrl+← →</Kbd>
          {cats.map((c) => (
            <button
              key={c.id}
              ref={(element) => {
                if (element) categoryRefs.current.set(c.id, element);
                else categoryRefs.current.delete(c.id);
              }}
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => {
                e.preventDefault();
                setCat(c.id);
                inputRef.current?.focus();
              }}
              className={cn(
                'h-8 whitespace-nowrap rounded-full px-3 text-[12px] font-semibold',
                cat === c.id ? 'bg-accent text-accent-ink' : 'border border-line text-muted hover:text-ink',
              )}
            >
              {c.name}
            </button>
          ))}
        </div>

        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto border rounded-card border-line">
          <table className="w-full table-fixed border-collapse text-[13px]">
            <colgroup>
              <col className="w-[124px]" />
              <col />
              <col className="w-[150px]" />
              <col className="w-[140px]" />
              <col className="w-[100px]" />
              <col className="w-[110px]" />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-raised text-[12px] text-muted">
              <tr>
                <th className="px-3 py-2 font-semibold text-center">Bill</th>
                <th className="px-3 py-2 font-semibold text-left">Item</th>
                <th className="px-3 py-2 font-semibold text-left">SKU / Barcode</th>
                <th className="px-3 py-2 font-semibold text-left">Category</th>
                <th className="px-3 py-2 font-semibold text-right">Stock</th>
                <th className="px-3 py-2 font-semibold text-right">Price</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p, i) => {
                const out = p.trackStock && p.stockOnHand <= 0;
                const isHi = i === hi;
                const billQty = onBill.get(p.id) ?? 0;
                return (
                  <tr
                    key={p.id}
                    data-row={i}
                    onMouseEnter={() => setHi(i)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      add(p);
                    }}
                    className={cn(
                      'cursor-pointer border-b border-line/70',
                      isHi ? 'bg-accent-tint outline outline-2 -outline-offset-2 outline-accent' : billQty > 0 ? 'bg-success-tint' : '',
                      out && 'opacity-55',
                    )}
                  >
                    <td className="px-3 py-1.5 text-center">
                      {billQty > 0 ? (
                        <span className="inline-flex items-center gap-1">
                          <QtyButton label={`Take one ${p.name} off`} onPress={() => takeOne(p)}>
                            <Minus className="h-3.5 w-3.5" />
                          </QtyButton>
                          <span className="inline-flex h-6 items-center gap-0.5 rounded-full bg-success px-2 text-[12px] font-bold text-canvas">
                            <Check className="h-3.5 w-3.5" />
                            {fmtQty(billQty)}
                          </span>
                          <QtyButton label={`Add one ${p.name}`} onPress={() => add(p)}>
                            <Plus className="h-3.5 w-3.5" />
                          </QtyButton>
                        </span>
                      ) : isHi ? (
                        <ChevronRight className="w-4 h-4 mx-auto text-accent" />
                      ) : null}
                    </td>
                    <td className={cn('truncate px-3 py-1.5 text-ink', billQty > 0 ? 'font-bold' : 'font-semibold')}>
                      <ProductName product={p} lang={lang} query={query} mainClass="" subClass="ml-2 text-[12px] font-normal text-muted" />
                      {p.soldByWeight && <Scale className="ml-1.5 inline h-3.5 w-3.5 text-info" />}
                    </td>
                    <td className="truncate px-3 py-1.5 font-mono text-[11px] text-muted">
                      {p.sku}
                      {p.barcodes[0] ? ` · ${p.barcodes[0].code}` : ''}
                    </td>
                    <td className="truncate px-3 py-1.5 text-muted">{(p.categoryId && catName.get(p.categoryId)) || '—'}</td>
                    <td className={cn('px-3 py-1.5 text-right font-semibold tabular-nums', out ? 'text-danger' : 'text-muted')}>{!p.trackStock ? '—' : out ? 'Out' : fmtQty(p.stockOnHand, p.unit)}</td>
                    <td className="px-3 py-1.5 text-right font-bold tabular-nums text-ink">
                      {isHi && qty > 1 && <span className="font-normal text-muted">{qty} × </span>}
                      {formatMoney(p.price, { symbol: false })}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 && <div className="py-16 text-xs text-center text-muted">No items match{q ? ` “${q}”` : ''}</div>}
        </div>

        <div className="flex items-center justify-between gap-3 text-[11px] text-muted">
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            <span>
              <Kbd>↑ ↓</Kbd> move
            </span>
            <span>
              <Kbd>PgUp</Kbd> <Kbd>PgDn</Kbd> jump
            </span>
            <span>
              <Kbd>Enter</Kbd> add
            </span>
            <span>
              <Kbd>-</Kbd> take one off
            </span>
            <span>
              <Kbd>Esc</Kbd> / <Kbd>F2</Kbd> close
            </span>
          </span>
          {feedback ? (
            <span className="font-semibold text-success">{feedback}</span>
          ) : (
            <span>
              {rows.length} items · {rows.filter((p) => onBill.has(p.id)).length} on bill
            </span>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Small − / + on a row. Mouse-down is handled here so the row's own "add" doesn't fire and the search box keeps focus. */
function QtyButton({ label, onPress, children }: { label: string; onPress: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      title={label}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onPress();
      }}
      className="flex items-center justify-center w-6 h-6 border rounded-full border-line bg-card text-muted hover:border-accent hover:text-accent"
    >
      {children}
    </button>
  );
}
