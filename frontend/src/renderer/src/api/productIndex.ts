/**
 * Local product cache for instant scanning/search (< 100 ms): the full lookup-index is loaded once,
 * then refreshed with ?since= deltas every 2 minutes.
 */
import { create } from 'zustand';
import type { IndexProduct } from '@renderer/types/api';
import { productsApi } from './products';
import { hasSinhala, phoneticKey, sinhalaKey } from '@renderer/lib/singlish';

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

/**
 * Text as compared by the search: Unicode-normalised, lower case, and without the invisible joiners
 * (ZWJ / ZWNJ / zero-width space). Sinhala conjuncts such as ශ්‍රී are typed with or without a ZWJ
 * depending on the keyboard — both spellings must find the same product.
 */
export const searchText = (s: string) => s.normalize('NFC').replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').toLowerCase();

/** English, Sinhala and Tamil names of a product, prepared once per product object. */
const namesCache = new WeakMap<IndexProduct, string[]>();
function searchNames(p: IndexProduct): string[] {
  let n = namesCache.get(p);
  if (!n) {
    n = [p.name, p.nameSi, p.nameTa].filter((x): x is string => !!x && !!x.trim()).map(searchText);
    namesCache.set(p, n);
  }
  return n;
}

/** How well one name matches: starts with the query > contains every word (earlier is better) > no match. */
function nameScore(name: string, q: string, words: string[]): number {
  if (name.startsWith(q)) return 500;
  if (words.every((w) => name.includes(w))) return 300 - name.indexOf(words[0]);
  return 0;
}

/** Phonetic keys of the Sinhala names (name, nameSi) of a product, for Singlish search. Prepared once per product. */
const phoneticCache = new WeakMap<IndexProduct, string[]>();
function phoneticNames(p: IndexProduct): string[] {
  let n = phoneticCache.get(p);
  if (!n) {
    n = [p.name, p.nameSi].filter((x): x is string => !!x && hasSinhala(x)).map(sinhalaKey);
    phoneticCache.set(p, n);
  }
  return n;
}

/** Typed text prepared for Singlish search, or null when it isn't Singlish (Sinhala letters, a number, too short). */
interface PhoneticQuery {
  q: string;
  words: string[];
}
function phoneticQuery(query: string): PhoneticQuery | null {
  const t = searchText(query.trim());
  if (hasSinhala(t) || !/[a-z]/.test(t) || t.replace(/\s/g, '').length < 2) return null;
  const q = phoneticKey(t);
  return q ? { q, words: q.split(' ') } : null;
}

/**
 * How well one typed word matches the words of a name: 3 = a whole word, 2 = the start of a word, 1 = inside a word,
 * 0 = no match. The word may carry one extra vowel at the end: Sinhala words ending in ් are often typed with one
 * ("kadi" for කාඩ්, "saboni" for සබන්).
 */
function wordLevel(nameWords: string[], w: string): number {
  const bare = w.length >= 3 && /[aiu]$/.test(w) ? w.slice(0, -1) : null;
  let best = 0;
  for (const nw of nameWords) {
    if (nw === w || nw === bare) return 3;
    if (nw.startsWith(w) || (bare && nw.startsWith(bare))) best = 2;
    else if (best < 1 && nw.includes(w)) best = 1;
  }
  return best;
}

/**
 * Like nameScore, for Singlish: every typed word must match. Whole words rank above starts of words ("thee" finds
 * තේ before ටිකන්), and a name whose first word matches ranks higher. Between 100 and 200, i.e. always below a match
 * on the letters as typed (nameScore), so "tea" still lists the English TEA products first.
 */
function phoneticScore(name: string, { words }: PhoneticQuery): number {
  const nameWords = name.split(' ');
  const levels = words.map((w) => wordLevel(nameWords, w));
  const weakest = Math.min(...levels);
  if (weakest === 0) return 0;
  const average = levels.reduce((a, b) => a + b, 0) / levels.length;
  const firstWordMatches = wordLevel(nameWords.slice(0, 1), words[0]) >= 2;
  return 110 + 25 * weakest + 5 * average + (firstWordMatches ? 10 : 0) - Math.min(nameWords.length, 9);
}

/**
 * The Sinhala or Tamil name that matched the query, when the English name did not — shown under the
 * product in search results, so the cashier sees why it was found. Null otherwise.
 */
export function matchedLocalName(p: IndexProduct, query: string): string | null {
  const q = searchText(query.trim());
  if (!q) return null;
  const words = q.split(/\s+/);
  if (nameScore(searchText(p.name), q, words) > 0) return null;
  for (const local of [p.nameSi, p.nameTa]) {
    if (local && nameScore(searchText(local), q, words) > 0) return local;
  }
  // Singlish: found through the Sinhala name while the main name is English → show the Sinhala name.
  const pq = phoneticQuery(query);
  if (pq && p.nameSi && !hasSinhala(p.name) && phoneticScore(sinhalaKey(p.nameSi), pq) > 0) return p.nameSi;
  return null;
}

/** Ranked fuzzy search over the English / Sinhala / Tamil name, SKU, barcode and PLU. */
export function searchIndex(list: IndexProduct[], query: string, limit = 30): IndexProduct[] {
  const q = searchText(query.trim());
  if (!q) return [];
  const words = q.split(/\s+/);
  const pq = phoneticQuery(q);
  const scored: { p: IndexProduct; s: number }[] = [];
  for (const p of list) {
    let s = 0;
    if (p.sku.toLowerCase() === q || p.barcodes.some((b) => b.code === q) || p.pluCode === q) s = 1000;
    else s = Math.max(0, ...searchNames(p).map((n) => nameScore(n, q, words)));
    // Singlish ("seeni" → සීනි), only when the letters as typed found nothing: it always ranks below such a match.
    if (pq && s === 0) s = Math.max(0, ...phoneticNames(p).map((n) => phoneticScore(n, pq)));
    if (s === 0 && p.sku.toLowerCase().includes(q)) s = 200;
    else if (s === 0 && p.barcodes.some((b) => b.code.includes(q))) s = 100;
    if (s > 0) scored.push({ p, s: s + (p.isFavourite ? 5 : 0) });
  }
  return scored
    .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name))
    .slice(0, limit)
    .map((x) => x.p);
}
