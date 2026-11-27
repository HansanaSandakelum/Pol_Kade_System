/**
 * Local product cache for instant scanning/search (< 100 ms): the full lookup-index is loaded once,
 * then refreshed with ?since= deltas every 2 minutes.
 */
import { create } from 'zustand';
import type { IndexProduct } from '@renderer/types/api';
import { productsApi } from './products';

interface IndexState {
  byId: Map<string, IndexProduct>;
  byBarcode: Map<string, { product: IndexProduct; packQty: number }>;
  byPlu: Map<string, IndexProduct>;
  bySku: Map<string, IndexProduct>;
  list: IndexProduct[];
  serverTime: string | null;
  loading: boolean;
  version: number;
  refresh(full?: boolean): Promise<void>;
}

function rebuild(byId: Map<string, IndexProduct>) {
  const byBarcode = new Map<string, { product: IndexProduct; packQty: number }>();
  const byPlu = new Map<string, IndexProduct>();
  const bySku = new Map<string, IndexProduct>();
  const list: IndexProduct[] = [];
  for (const p of byId.values()) {
    if (!p.active) continue;
    list.push(p);
    bySku.set(p.sku.toLowerCase(), p);
    if (p.pluCode) {
      byPlu.set(p.pluCode, p);
      byPlu.set(p.pluCode.replace(/^0+(?=\d)/, ''), p);
    }
    for (const b of p.barcodes) byBarcode.set(b.code, { product: p, packQty: b.packQty });
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  return { byBarcode, byPlu, bySku, list };
}

export const useProductIndex = create<IndexState>((set, get) => ({
  byId: new Map(),
  byBarcode: new Map(),
  byPlu: new Map(),
  bySku: new Map(),
  list: [],
  serverTime: null,
  loading: false,
  version: 0,
  refresh: async (full = false) => {
    if (get().loading) return;
    set({ loading: true });
    try {
      const since = full ? undefined : (get().serverTime ?? undefined);
      const r = await productsApi.index(since);
      const byId = full || !since ? new Map<string, IndexProduct>() : new Map(get().byId);
      for (const p of r.items) {
        if (p.active) byId.set(p.id, p);
        else byId.delete(p.id);
      }
      set({ byId, ...rebuild(byId), serverTime: r.serverTime, version: get().version + 1 });
    } finally {
      set({ loading: false });
    }
  },
}));

/** Ranked fuzzy search over name / SKU / barcode / PLU. */
export function searchIndex(list: IndexProduct[], query: string, limit = 30): IndexProduct[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const scored: { p: IndexProduct; s: number }[] = [];
  for (const p of list) {
    const name = p.name.toLowerCase();
    let s = 0;
    if (p.sku.toLowerCase() === q || p.barcodes.some((b) => b.code === q) || p.pluCode === q) s = 1000;
    else if (name.startsWith(q)) s = 500;
    else if (words.every((w) => name.includes(w))) s = 300 - name.indexOf(words[0]);
    else if (p.sku.toLowerCase().includes(q)) s = 200;
    else if (p.barcodes.some((b) => b.code.includes(q))) s = 100;
    if (s > 0) scored.push({ p, s: s + (p.isFavourite ? 5 : 0) });
  }
  return scored
    .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name))
    .slice(0, limit)
    .map((x) => x.p);
}
