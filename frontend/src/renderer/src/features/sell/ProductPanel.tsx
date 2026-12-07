import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Minus, Plus, Scale, ScanLine, Search, X } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { formatMoney } from '@renderer/lib/money';
import { fmtQty } from '@renderer/lib/format';
import { FavouritesIcon, PASTEL_INK, categoryIcon, pastelFor } from '@renderer/lib/categoryStyle';
import { ProductThumb } from '@renderer/components/ui';
import { searchIndex, useProductIndex } from '@renderer/api/productIndex';
import { categoriesApi } from '@renderer/api/catalog';
import { useCartStore } from '@renderer/stores/cartStore';
import type { IndexProduct } from '@renderer/types/api';
import { useAddToCart } from './useAddToCart';
import { ProductName } from '@renderer/components/ProductName';
import { useNameLang } from '@renderer/lib/productNames';

export interface ProductPanelHandle {
  focusSearch(): void;
  searchValue(): string;
}

export const ProductPanel = forwardRef<ProductPanelHandle, { onPayShortcut: () => void }>(function ProductPanel({ onPayShortcut }, ref) {
  const lang = useNameLang();
  const { t } = useTranslation();
  const list = useProductIndex((s) => s.list);
  const lines = useCartStore((s) => s.lines);
  const changeQty = useCartStore((s) => s.changeQty);
  const { addProduct, scan } = useAddToCart();
  const [query, setQuery] = useState('');
  const [hi, setHi] = useState(0);
  const [cat, setCat] = useState<string>('fav');
  const inputRef = useRef<HTMLInputElement>(null);
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all, staleTime: 300_000 });

  useImperativeHandle(ref, () => ({ focusSearch: () => inputRef.current?.focus(), searchValue: () => query }));

  const results = useMemo(() => searchIndex(list, query, 40), [list, query]);
  const favourites = useMemo(() => {
    const fav = list.filter((p) => p.isFavourite);
    return fav.length ? fav : list.filter((p) => p.soldByWeight).slice(0, 60);
  }, [list]);
  const countByCat = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of list) if (p.categoryId) m.set(p.categoryId, (m.get(p.categoryId) ?? 0) + 1);
    return m;
  }, [list]);
  const cats = useMemo(() => (categories.data ?? []).filter((c) => countByCat.get(c.id)), [categories.data, countByCat]);
  const colourOf = useMemo(() => {
    const m = new Map<string, string>();
    cats.forEach((c, i) => m.set(c.id, pastelFor(i + 1)));
    return m;
  }, [cats]);
  const catName = useMemo(() => new Map(cats.map((c) => [c.id, c.name])), [cats]);
  const grid = useMemo(() => (cat === 'fav' ? favourites : list.filter((p) => p.categoryId === cat)), [list, cat, favourites]);
  const inCart = useMemo(() => {
    const m = new Map<string, { qty: number; lastLineId: string; weighed: boolean }>();
    for (const l of lines) {
      if (!l.productId) continue;
      const cur = m.get(l.productId);
      m.set(l.productId, { qty: (cur?.qty ?? 0) + (l.soldByWeight ? 1 : l.qty), lastLineId: l.lineId, weighed: l.soldByWeight });
    }
    return m;
  }, [lines]);

  const pick = (p: IndexProduct) => {
    addProduct(p);
    setQuery('');
    setHi(0);
    inputRef.current?.focus();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Search / scan */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
        <input
          ref={inputRef}
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setHi(0);
          }}
          onKeyDown={async (e) => {
            if (e.key === 'ArrowDown' && results.length) {
              e.preventDefault();
              setHi((h) => Math.min(results.length - 1, h + 1));
            } else if (e.key === 'ArrowUp' && results.length) {
              e.preventDefault();
              setHi((h) => Math.max(0, h - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              // Read the live DOM value: a scanner types faster than React re-renders, so `query` can be stale.
              const input = e.currentTarget;
              const q = input.value.trim();
              if (!q) return;
              // exact code (barcode / scale / SKU) wins over the highlighted search result
              const idx = useProductIndex.getState();
              const exact = idx.byBarcode.has(q) || idx.bySku.has(q.toLowerCase()) || /^\d{8,14}$/.test(q);
              if (exact || q !== query.trim() || results.length === 0) {
                input.value = '';
                setQuery('');
                await scan(q);
              } else pick(results[hi]);
            } else if (e.key === 'Escape') setQuery('');
            else if (e.key === ' ' && query === '') {
              e.preventDefault();
              onPayShortcut();
            }
          }}
          placeholder={t('sell.search')}
          className="h-14 w-full rounded-2xl border border-line bg-card pl-12 pr-12 text-[16px] text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
        />
        {query ? (
          <button onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-muted hover:bg-ink/10 hover:text-ink" aria-label="Clear search">
            <X className="h-4 w-4" />
          </button>
        ) : (
          <ScanLine className="pointer-events-none absolute right-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted/60" />
        )}
        {query && (
          <div className="absolute left-0 right-0 top-[62px] z-20 max-h-[60vh] overflow-y-auto rounded-2xl border border-line bg-raised p-1.5 shadow-pop">
            {results.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted">No match — press Enter to look up “{query}”</p>
            ) : (
              results.map((p, i) => (
                <button
                  key={p.id}
                  onMouseEnter={() => setHi(i)}
                  onClick={() => pick(p)}
                  className={cn('flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left', i === hi && 'bg-accent-tint')}
                >
                  <ProductThumb url={p.imageUrl} size={36} />
                  <span className="min-w-0 flex-1">
                    <ProductName product={p} lang={lang} query={query} mainClass="block truncate text-sm font-medium text-ink" />
                    <span className="block text-[12px] text-muted">
                      {p.sku}
                      {p.barcodes[0] ? ` · ${p.barcodes[0].code}` : ''}
                      {p.pluCode ? ` · PLU ${p.pluCode}` : ''}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className="block text-sm font-semibold tabular-nums">
                      {formatMoney(p.price)}
                      {p.soldByWeight && <span className="text-muted">/{p.unit}</span>}
                    </span>
                    <span className={cn('block text-[12px] tabular-nums', p.trackStock && p.stockOnHand <= 0 ? 'text-danger' : 'text-muted')}>
                      {p.trackStock ? `${fmtQty(p.stockOnHand, p.unit)} in stock` : 'not tracked'}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
        )}
      </div>

      {/* Category tiles */}
      <div className="no-scrollbar -mx-1 mt-4 flex shrink-0 gap-2.5 overflow-x-auto px-1 py-1">
        <CategoryTile active={cat === 'fav'} onClick={() => setCat('fav')} colour={pastelFor(0)} icon={FavouritesIcon} name={t('sell.allCategories')} count={favourites.length} />
        {cats.map((c) => (
          <CategoryTile key={c.id} active={cat === c.id} onClick={() => setCat(c.id)} colour={colourOf.get(c.id)!} icon={categoryIcon(c.name)} name={c.name} count={countByCat.get(c.id) ?? 0} />
        ))}
      </div>

      {/* Product cards */}
      <div className="mt-3 grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5 overflow-y-auto pb-2 pr-1">
        {grid.map((p) => {
          const c = inCart.get(p.id);
          const colour = (p.categoryId && colourOf.get(p.categoryId)) || pastelFor(0);
          const out = p.trackStock && p.stockOnHand <= 0;
          return (
            <div
              key={p.id}
              role="button"
              tabIndex={-1}
              onClick={() => pick(p)}
              className={cn(
                'group relative flex min-h-[128px] cursor-pointer flex-col overflow-hidden rounded-tile border bg-card p-3 pl-4 text-left transition-colors hover:bg-raised active:scale-[0.99]',
                c ? 'border-accent/70' : 'border-line',
              )}
            >
              <span className="absolute inset-y-0 left-0 w-1.5" style={{ background: colour }} />
              <div className="flex items-start justify-between gap-2">
                <span className="truncate text-[11px] font-medium text-muted">{(p.categoryId && catName.get(p.categoryId)) || 'Item'}</span>
                {p.soldByWeight ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-info-tint px-1.5 py-0.5 text-[10px] font-semibold text-info">
                    <Scale className="h-3 w-3" /> {p.unit ?? 'kg'}
                  </span>
                ) : out ? (
                  <span className="shrink-0 rounded-full bg-danger-tint px-1.5 py-0.5 text-[10px] font-semibold text-danger">Out</span>
                ) : null}
              </div>
              <ProductName product={p} lang={lang} mainClass="mt-1 line-clamp-2 text-[14px] font-semibold leading-snug text-ink" subClass="line-clamp-1 text-[11px] text-muted" />
              <div className="mt-auto flex items-end justify-between gap-1 pt-2">
                <span className="text-[14px] font-bold tabular-nums text-ink">
                  {formatMoney(p.price)}
                  {p.soldByWeight && <span className="text-[12px] font-normal text-muted">/{p.unit}</span>}
                </span>
                {c && !c.weighed ? (
                  <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    <StepBtn label="Remove one" onClick={() => changeQty(c.lastLineId, -1)}>
                      <Minus className="h-3.5 w-3.5" />
                    </StepBtn>
                    <span className="min-w-[18px] text-center text-[13px] font-bold tabular-nums">{fmtQty(c.qty)}</span>
                    <StepBtn label="Add one" accent onClick={() => pick(p)}>
                      <Plus className="h-3.5 w-3.5" />
                    </StepBtn>
                  </span>
                ) : c ? (
                  <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-bold text-accent-ink">×{c.qty}</span>
                ) : (
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-ink/[0.07] text-muted opacity-0 transition-opacity group-hover:opacity-100">
                    <Plus className="h-4 w-4" />
                  </span>
                )}
              </div>
            </div>
          );
        })}
        {grid.length === 0 && <p className="col-span-full py-10 text-center text-sm text-muted">No products in this category.</p>}
      </div>
    </div>
  );
});

function CategoryTile({ active, onClick, colour, icon: Icon, name, count }: { active: boolean; onClick: () => void; colour: string; icon: React.ComponentType<{ className?: string }>; name: string; count: number }) {
  return (
    <button
      onClick={onClick}
      style={{ background: colour, color: PASTEL_INK }}
      className={cn(
        'flex h-[92px] w-[128px] shrink-0 flex-col justify-between rounded-tile p-3 text-left transition-[transform,box-shadow,opacity] hover:-translate-y-0.5',
        active ? 'shadow-[0_0_0_2px_rgb(var(--c-panel)),0_0_0_4px_rgb(var(--c-ink))]' : 'opacity-80 hover:opacity-100',
      )}
    >
      <Icon className="h-5 w-5" />
      <span>
        <span className="block truncate text-[13px] font-semibold leading-tight">{name}</span>
        <span className="block text-[11px] opacity-70">
          {count} item{count === 1 ? '' : 's'}
        </span>
      </span>
    </button>
  );
}

function StepBtn({ label, onClick, accent, children }: { label: string; onClick: () => void; accent?: boolean; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      className={cn('flex h-7 w-7 items-center justify-center rounded-lg transition-colors', accent ? 'bg-accent text-accent-ink hover:bg-accent-dark' : 'bg-ink/[0.08] text-ink hover:bg-ink/15')}
    >
      {children}
    </button>
  );
}
