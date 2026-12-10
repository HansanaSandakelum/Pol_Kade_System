import { useProductIndex } from '@renderer/api/productIndex';
import { useAuthStore } from '@renderer/stores/authStore';
import { useUiStore, type NameLang } from '@renderer/stores/uiStore';

/**
 * Product names on the till in the cashier's language. Each cashier picks English / සිං / த on the Sell page;
 * it is remembered per cashier on this PC. A product without a name in that language shows its English name.
 */
export function useNameLang(): NameLang {
  const userId = useAuthStore((s) => s.user?.id);
  return useUiStore((s) => (userId ? s.productNames[userId] : undefined) ?? 'en');
}

export function useSetNameLang(): (lang: NameLang) => void {
  const userId = useAuthStore((s) => s.user?.id);
  const set = useUiStore((s) => s.setProductNames);
  return (lang) => userId && set(userId, lang);
}

export interface Named {
  name: string;
  nameSi?: string | null;
  nameTa?: string | null;
}

/**
 * main: the name to show big; sub: the English name underneath when main is Sinhala / Tamil (so other staff
 * can still read the screen), otherwise null.
 */
export function displayName(p: Named, lang: NameLang): { main: string; sub: string | null } {
  const local = lang === 'si' ? p.nameSi : lang === 'ta' ? p.nameTa : null;
  return local && local.trim() ? { main: local.trim(), sub: p.name } : { main: p.name, sub: null };
}

/** The local product list, for bill lines (read once per component, then lineName() per line). */
export const useProductsById = () => useProductIndex((s) => s.byId);

/** A bill line's name: its product's Sinhala / Tamil name from the local product list (misc items keep their typed name). */
export function lineName(byId: Map<string, Named>, productId: string | null | undefined, name: string, lang: NameLang) {
  const p = productId ? byId.get(productId) : undefined;
  return displayName(p ? { name, nameSi: p.nameSi, nameTa: p.nameTa } : { name }, lang);
}
