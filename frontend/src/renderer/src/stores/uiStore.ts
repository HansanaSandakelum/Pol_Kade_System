import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Theme = 'dark' | 'light';

interface UiState {
  sidebarCollapsed: boolean;
  toggleSidebar(): void;
  shortcutsOpen: boolean;
  setShortcutsOpen(v: boolean): void;
  /** per-PC colour theme; dark is the default */
  theme: Theme;
  setTheme(t: Theme): void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      sidebarCollapsed: false,
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      shortcutsOpen: false,
      setShortcutsOpen: (v) => set({ shortcutsOpen: v }),
      theme: 'dark',
      setTheme: (theme) => set({ theme }),
    }),
    { name: 'gpos.ui', partialize: (s) => ({ sidebarCollapsed: s.sidebarCollapsed, theme: s.theme }) },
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
