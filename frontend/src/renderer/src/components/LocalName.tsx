import { matchedLocalName } from '@renderer/api/productIndex';
import type { IndexProduct } from '@renderer/types/api';

/** Under a search result: the Sinhala / Tamil name that matched what was typed (nothing otherwise). */
export function LocalName({ product, query, className = 'block truncate text-[12px] text-muted' }: { product: IndexProduct; query: string; className?: string }) {
  const name = matchedLocalName(product, query);
  return name ? <span className={className}>{name}</span> : null;
}
