import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, LayoutGrid, ScanLine, Search } from 'lucide-react';
import { Button, Input, Modal, ProductThumb } from '@renderer/components/ui';
import { searchIndex, useProductIndex } from '@renderer/api/productIndex';
import { categoriesApi } from '@renderer/api/catalog';
import { cn } from '@renderer/lib/cn';
import { formatMoney } from '@renderer/lib/money';
import { fmtQty } from '@renderer/lib/format';
import type { IndexProduct } from '@renderer/types/api';
import { LocalName } from '@renderer/components/LocalName';

/**
 * Search-or-scan box that returns a product from the local catalogue cache,
 * plus a "Browse" button that opens the full product list (category filter, multi-select).
 */
export function ProductPicker({
  onPick,
  placeholder = 'Scan or search a product to add',
  autoFocus,
  browse = true,
}: {
  onPick: (p: IndexProduct, packQty: number) => void;
  placeholder?: string;
  autoFocus?: boolean;
  /** show the "Browse" button (off for single-choice filters) */
  browse?: boolean;
}) {
  const list = useProductIndex((s) => s.list);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [browsing, setBrowsing] = useState(false);
  const results = useMemo(() => searchIndex(list, q, 10), [list, q]);
  const pick = (p: IndexProduct, pack = 1) => {
    onPick(p, pack);
    setQ('');
    setHi(0);
  };
  return (
    <div className="relative">
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <Input
            autoFocus={autoFocus}
            leading={<ScanLine className="h-4 w-4" />}
            value={q}
            placeholder={placeholder}
            onChange={(e) => (setQ(e.target.value), setHi(0))}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setHi((h) => Math.min(results.length - 1, h + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setHi((h) => Math.max(0, h - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const v = e.currentTarget.value.trim();
                const idx = useProductIndex.getState();
                const bc = idx.byBarcode.get(v);
                if (bc) return pick(bc.product, bc.packQty);
                const sku = idx.bySku.get(v.toLowerCase());
                if (sku) return pick(sku);
                if (results[hi]) pick(results[hi]);
              } else if (e.key === 'Escape') setQ('');
            }}
          />
        </div>
        {browse && (
          <Button variant="secondary" icon={<LayoutGrid className="h-4 w-4" />} onClick={() => setBrowsing(true)}>
            Browse products
          </Button>
        )}
      </div>
      {q && results.length > 0 && (
        <div className="absolute left-0 right-0 top-11 z-30 max-h-80 overflow-y-auto rounded-xl border border-line bg-card shadow-xl">
          {results.map((p, i) => (
            <button key={p.id} onMouseEnter={() => setHi(i)} onClick={() => pick(p)} className={`flex w-full items-center gap-3 px-3 py-2 text-left ${i === hi ? 'bg-accent-tint' : ''}`}>
              <ProductThumb url={p.imageUrl} size={30} />
              <span className="flex-1">
                <span className="block text-sm font-medium">{p.name}</span>
                <LocalName product={p} query={q} />
                <span className="block text-[12px] text-muted">{p.sku}</span>
              </span>
              <span className="text-right text-[12px] text-muted">
                {formatMoney(p.price)}
                <br />
                {fmtQty(p.stockOnHand, p.unit)} in stock
              </span>
            </button>
          ))}
        </div>
      )}
      {browsing && <ProductBrowser onClose={() => setBrowsing(false)} onAdd={(ps) => ps.forEach((p) => onPick(p, 1))} />}
    </div>
  );
}

const MAX_ROWS = 500;

/** Full product list: filter by text and category, tick several products, add them in one go. */
function ProductBrowser({ onClose, onAdd }: { onClose: () => void; onAdd: (products: IndexProduct[]) => void }) {
  const list = useProductIndex((s) => s.list);
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all, staleTime: 300_000 });
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('all');
  const [lowOnly, setLowOnly] = useState(false);
  const [picked, setPicked] = useState<Map<string, IndexProduct>>(new Map());
  const [hi, setHi] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const active = useMemo(() => list.filter((p) => p.active !== false), [list]);
  const cats = useMemo(() => {
    const used = new Set(active.map((p) => p.categoryId).filter(Boolean));
    return [{ id: 'all', name: 'All products' }, ...(categories.data ?? []).filter((c) => used.has(c.id)).map((c) => ({ id: c.id, name: c.name }))];
  }, [active, categories.data]);

  const rows = useMemo(() => {
    let base = cat === 'all' ? active : active.filter((p) => p.categoryId === cat);
    if (lowOnly) base = base.filter((p) => p.trackStock && p.stockOnHand <= 0);
    const sorted = query.trim() ? searchIndex(base, query, MAX_ROWS) : [...base].sort((a, b) => a.name.localeCompare(b.name));
    return sorted.slice(0, MAX_ROWS);
  }, [active, cat, lowOnly, query]);

  useEffect(() => setHi(0), [query, cat, lowOnly]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-row="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [hi]);

  const toggle = (p: IndexProduct) =>
    setPicked((m) => {
      const n = new Map(m);
      if (n.has(p.id)) n.delete(p.id);
      else n.set(p.id, p);
      return n;
    });
  const allShownPicked = rows.length > 0 && rows.every((p) => picked.has(p.id));
  const toggleAllShown = () =>
    setPicked((m) => {
      const n = new Map(m);
      if (allShownPicked) rows.forEach((p) => n.delete(p.id));
      else rows.forEach((p) => n.set(p.id, p));
      return n;
    });
  const done = () => {
    const chosen = picked.size ? [...picked.values()] : rows[hi] ? [rows[hi]] : [];
    if (!chosen.length) return;
    onAdd(chosen);
    onClose();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Choose products"
      description="Tick the products to add (Space), then press Add. ↑ ↓ move · Enter adds."
      size="xl"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <span className="text-sm text-muted">{picked.size ? `${picked.size} selected` : 'Nothing selected'}</span>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={done} disabled={!picked.size && !rows[hi]}>
              {picked.size ? `Add ${picked.size} product${picked.size === 1 ? '' : 's'}` : 'Add product'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <Input
          autoFocus
          leading={<Search className="h-4 w-4" />}
          value={query}
          placeholder="Filter by name, SKU or barcode"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setHi((h) => Math.min(rows.length - 1, h + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setHi((h) => Math.max(0, h - 1));
            } else if (e.key === ' ' && (e.ctrlKey || !query)) {
              e.preventDefault();
              if (rows[hi]) toggle(rows[hi]);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              done();
            }
          }}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          {cats.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCat(c.id)}
              className={cn('h-8 rounded-full border px-3 text-[12px] font-medium transition-colors', cat === c.id ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-card text-ink hover:bg-raised')}
            >
              {c.name}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setLowOnly((v) => !v)}
            className={cn('h-8 rounded-full border px-3 text-[12px] font-medium transition-colors', lowOnly ? 'border-warning bg-warning-tint text-warning' : 'border-dashed border-line bg-card text-muted hover:bg-raised')}
          >
            Out of stock only
          </button>
        </div>

        <div className="overflow-hidden rounded-xl border border-line">
          <div className="flex items-center gap-3 border-b border-line bg-raised px-3 py-2 text-[12px] text-muted">
            <input type="checkbox" className="h-4 w-4 [accent-color:rgb(var(--c-accent))]" checked={allShownPicked} onChange={toggleAllShown} aria-label="Select all shown" />
            <span className="flex-1">
              {rows.length} product{rows.length === 1 ? '' : 's'}
              {rows.length === MAX_ROWS ? ' (first 500 — type to narrow)' : ''}
            </span>
            <span className="w-24 text-right">Price</span>
            <span className="w-24 text-right">In stock</span>
          </div>
          <div ref={listRef} className="max-h-[52vh] overflow-y-auto">
            {rows.length === 0 ? (
              <p className="p-8 text-center text-sm text-muted">No products match.</p>
            ) : (
              rows.map((p, i) => {
                const on = picked.has(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-row={i}
                    onMouseEnter={() => setHi(i)}
                    onClick={() => toggle(p)}
                    onDoubleClick={() => (onAdd([p]), onClose())}
                    className={cn('flex w-full items-center gap-3 border-b border-line/60 px-3 py-2 text-left last:border-b-0', on ? 'bg-accent-tint' : i === hi ? 'bg-raised' : '')}
                  >
                    <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded border', on ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-card')}>
                      {on && <Check className="h-3 w-3" />}
                    </span>
                    <ProductThumb url={p.imageUrl} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">{p.name}</span>
                      <LocalName product={p} query={query} />
                      <span className="block truncate text-[12px] text-muted">{p.sku}</span>
                    </span>
                    <span className="w-24 text-right text-[13px] tabular-nums text-ink">{formatMoney(p.price)}</span>
                    <span className={cn('w-24 text-right text-[13px] tabular-nums', p.trackStock && p.stockOnHand <= 0 ? 'font-medium text-danger' : 'text-muted')}>
                      {p.trackStock ? fmtQty(p.stockOnHand, p.unit) : '—'}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
