import { useCallback } from 'react';
import { useProductIndex } from '@renderer/api/productIndex';
import { productsApi } from '@renderer/api/products';
import { ApiError } from '@renderer/api/client';
import { parseScaleBarcode, pluVariants } from '@renderer/lib/barcode';
import { useCartStore } from '@renderer/stores/cartStore';
import { toast } from '@renderer/stores/toastStore';
import { useSettingsData } from '@renderer/hooks/useAppData';
import type { IndexProduct, Product } from '@renderer/types/api';
import { useSellUi } from './sellStore';

type AnyProduct = IndexProduct | Product;

const priceOf = (p: AnyProduct) => ('price' in p ? p.price : p.sellingPrice);
const unitOf = (p: AnyProduct) => ('price' in p ? p.unit : (p.unit?.code ?? null));
const creditOf = (p: AnyProduct) => ('price' in p ? p.creditAllowed : p.effectiveCreditAllowed);

let audio: AudioContext | null = null;

/** Short confirmation / error tone. One shared AudioContext — creating one per scan is slow. */
export function beep(ok = false) {
  try {
    audio ??= new AudioContext();
    const ctx = audio;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = ok ? 1200 : 220;
    g.gain.value = 0.08;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + (ok ? 0.06 : 0.25));
  } catch {
    /* audio is optional */
  }
}

export function useAddToCart() {
  const settings = useSettingsData();
  const addLine = useCartStore((s) => s.addLine);
  const openUi = useSellUi((s) => s.open);

  /** Add a product. Weighed items without a qty open the weight dialog. */
  const addProduct = useCallback(
    (p: AnyProduct, opts: { qty?: number; barcode?: string | null; linePrice?: number | null } = {}) => {
      if (p.soldByWeight && opts.qty === undefined && opts.linePrice === undefined) {
        openUi('weight', { weightProductId: p.id });
        return;
      }
      if (p.trackStock && 'stockOnHand' in p && p.stockOnHand !== null && p.stockOnHand <= 0 && settings && !settings.stock.allowNegativeStock) {
        toast.warning(`${p.name} is out of stock`);
      }
      addLine({
        productId: p.id,
        name: p.name,
        sku: p.sku,
        unit: unitOf(p),
        soldByWeight: p.soldByWeight,
        qty: opts.qty ?? 1,
        listPrice: priceOf(p),
        mrp: p.mrp ?? null,
        linePrice: opts.linePrice ?? null,
        barcode: opts.barcode ?? null,
        misc: false,
        creditAllowed: creditOf(p),
        imageUrl: p.imageUrl ?? null,
      });
    },
    [addLine, openUi, settings],
  );

  /** Resolve a scanned/typed code: local barcode → scale barcode → SKU → server lookup. `times` multiplies the qty ("3*code"). */
  const scan = useCallback(
    async (raw: string, times = 1): Promise<boolean> => {
      const code = raw.trim();
      if (!code) return false;
      const idx = useProductIndex.getState();
      const hit = idx.byBarcode.get(code);
      if (hit) {
        addProduct(hit.product, { qty: hit.packQty * times, barcode: code });
        beep(true);
        return true;
      }
      if (settings) {
        const sc = parseScaleBarcode(code, settings.scaleBarcode);
        if (sc) {
          const p = pluVariants(sc.plu)
            .map((v) => idx.byPlu.get(v))
            .find(Boolean);
          if (p) {
            if (sc.valueType === 'weight') addProduct(p, { qty: sc.weight!, barcode: code });
            else addProduct(p, { qty: p.price > 0 ? Math.round((sc.priceCents! / p.price) * 1000) / 1000 : 1, linePrice: sc.priceCents!, barcode: code });
            beep(true);
            return true;
          }
        }
      }
      const bySku = idx.bySku.get(code.toLowerCase());
      if (bySku) {
        addProduct(bySku, times > 1 ? { qty: times, barcode: null } : { barcode: null });
        beep(true);
        return true;
      }
      try {
        const r = await productsApi.lookup(code);
        addProduct(r.product, { qty: r.linePrice ? r.qty : r.qty * times, barcode: code, linePrice: r.linePrice ?? null });
        beep(true);
        void idx.refresh();
        return true;
      } catch (e) {
        beep(false);
        if (e instanceof ApiError && e.code === 'NOT_FOUND') toast.error(`No product for ${code}`);
        else toast.error('Lookup failed', e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    [addProduct, settings],
  );

  return { addProduct, scan };
}
