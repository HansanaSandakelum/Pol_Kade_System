import { useEffect, useRef } from 'react';
import { salesApi } from '@renderer/api/sales';
import { cartKey, toSaleLines, useCartStore } from '@renderer/stores/cartStore';
import { healStaleCart } from './staleCart';

/** Keep the server-priced quote in sync with the cart (debounced). Totals on screen come from the server. */
export function useLiveQuote() {
  const { lines, customer, cartDiscount, setQuote } = useCartStore();
  const seq = useRef(0);
  useEffect(() => {
    const key = cartKey(lines, customer?.id ?? null, cartDiscount);
    if (lines.length === 0) {
      setQuote(key, null);
      return;
    }
    const my = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const q = await salesApi.quote({ customerId: customer?.isWalkIn ? null : (customer?.id ?? null), lines: toSaleLines(lines), cartDiscount, paymentMethods: ['cash'] });
        if (my === seq.current) setQuote(key, q);
      } catch (e) {
        if (my === seq.current) {
          setQuote(key, null);
          healStaleCart(e); // products / customer from replaced shop data → removed from the bill
        }
      }
    }, 120);
    return () => clearTimeout(t);
  }, [lines, customer, cartDiscount, setQuote]);
}
