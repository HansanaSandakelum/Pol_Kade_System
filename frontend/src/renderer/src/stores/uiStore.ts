import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Theme = 'dark' | 'light';

interface UiState {
  sidebarCollapsed: boolean;
  toggleSidebar(): void;
  /** Sell page full-screen till mode: no sidebar, window fills the screen */
  sellFocus: boolean;
  setSellFocus(v: boolean): void;
  shortcutsOpen: boolean;
  setShortcutsOpen(v: boolean): void;
  /** per-PC colour theme; light is the default */
  theme: Theme;
  setTheme(t: Theme): void;
  /** Product names on the till, per cashier on this PC (user id → language); English when not set. */
  productNames: Record<string, NameLang>;
  setProductNames(userId: string, lang: NameLang): void;
}

/** en = English names; si / ta = Sinhala / Tamil names where a product has one (English otherwise). */
export type NameLang = 'en' | 'si' | 'ta';

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      sidebarCollapsed: false,
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      sellFocus: false,
      setSellFocus: (sellFocus) => set({ sellFocus }),
      shortcutsOpen: false,
      setShortcutsOpen: (v) => set({ shortcutsOpen: v }),
      theme: 'light',
      setTheme: (theme) => set({ theme }),
      productNames: {},
      setProductNames: (userId, lang) => set({ productNames: { ...get().productNames, [userId]: lang } }),
    }),
    {
      name: 'gpos.ui',
      partialize: (s) => ({ sidebarCollapsed: s.sidebarCollapsed, theme: s.theme, sellFocus: s.sellFocus, productNames: s.productNames }),
      // v1: new light design — tills that only had the old dark default move to light once.
      version: 1,
      migrate: (persisted) => {
        const old = (persisted ?? {}) as { sidebarCollapsed?: boolean };
        return { sidebarCollapsed: old.sidebarCollapsed ?? false, theme: 'light' as Theme, sellFocus: false };
      },
    },
  ),
);

/** Apply the theme to <html> (call once at start-up; follows later changes). */
export function bindTheme() {
  const apply = (t: Theme) => document.documentElement.setAttribute('data-theme', t);
  apply(useUiStore.getState().theme);
  useUiStore.subscribe((s) => apply(s.theme));
}

/** Resolved colour of a theme token, e.g. themeColor('accent') → "rgb(166 219 125)". For SVG/canvas. */
export function themeColor(token: string, alpha = 1) {
  const ch = getComputedStyle(document.documentElement).getPropertyValue(`--c-${token}`).trim();
  return alpha === 1 ? `rgb(${ch})` : `rgb(${ch} / ${alpha})`;
}
