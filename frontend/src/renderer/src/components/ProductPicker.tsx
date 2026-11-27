import { useMemo, useState } from 'react';
import { ScanLine } from 'lucide-react';
import { Input, ProductThumb } from '@renderer/components/ui';
import { searchIndex, useProductIndex } from '@renderer/api/productIndex';
import { formatMoney } from '@renderer/lib/money';
import { fmtQty } from '@renderer/lib/format';
import type { IndexProduct } from '@renderer/types/api';

/** Search-or-scan box that returns a product from the local catalogue cache. */
export function ProductPicker({ onPick, placeholder = 'Scan or search a product to add', autoFocus }: { onPick: (p: IndexProduct, packQty: number) => void; placeholder?: string; autoFocus?: boolean }) {
  const list = useProductIndex((s) => s.list);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const results = useMemo(() => searchIndex(list, q, 10), [list, q]);
  const pick = (p: IndexProduct, pack = 1) => {
    onPick(p, pack);
    setQ('');
    setHi(0);
  };
  return (
    <div className="relative">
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
      {q && results.length > 0 && (
        <div className="absolute left-0 right-0 top-11 z-30 max-h-80 overflow-y-auto rounded-xl border border-line bg-card shadow-xl">
          {results.map((p, i) => (
            <button key={p.id} onMouseEnter={() => setHi(i)} onClick={() => pick(p)} className={`flex w-full items-center gap-3 px-3 py-2 text-left ${i === hi ? 'bg-accent-tint' : ''}`}>
              <ProductThumb url={p.imageUrl} size={30} />
              <span className="flex-1">
                <span className="block text-sm font-medium">{p.name}</span>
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
    </div>
  );
}
