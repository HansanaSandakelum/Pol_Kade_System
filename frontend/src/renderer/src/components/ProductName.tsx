import { displayName } from '@renderer/lib/productNames';
import type { NameLang } from '@renderer/stores/uiStore';
import type { IndexProduct } from '@renderer/types/api';
import { LocalName } from './LocalName';

/**
 * A product's name on the till in the cashier's language (main), with the English name small underneath when
 * the main one is Sinhala / Tamil. In English mode, a search that matched a Sinhala / Tamil name shows it underneath.
 */
export function ProductName({ product, lang, query, mainClass, subClass = 'block truncate text-[12px] text-muted' }: { product: IndexProduct; lang: NameLang; query?: string; mainClass: string; subClass?: string }) {
  const d = displayName(product, lang);
  return (
    <>
      <span className={mainClass} title={d.sub ? `${d.main} — ${d.sub}` : d.main}>
        {d.main}
      </span>
      {d.sub ? <span className={subClass}>{d.sub}</span> : query !== undefined ? <LocalName product={product} query={query} className={subClass} /> : null}
    </>
  );
}
