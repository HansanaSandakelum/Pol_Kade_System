import { create } from 'zustand';
import type { LoginResult, RegisterRef } from '@renderer/types/api';
import type { Permission } from '@renderer/lib/permissions';

interface AuthState {
  token: string | null;
  user: LoginResult['user'] | null;
  role: LoginResult['role'] | null;
  permissions: Set<string>;
  register: RegisterRef | null;
  locked: boolean;
  mustChangePassword: boolean;
  logoutReason: 'expired' | 'manual' | null;
  login(r: LoginResult): void;
  setToken(t: string): void;
  logout(reason?: 'expired' | 'manual'): void;
  lock(): void;
  unlock(r: LoginResult): void;
  setMustChangePassword(v: boolean): void;
  can(p: Permission | string): boolean;
}

const KEY = 'gpos.auth';

function restore(): Partial<AuthState> {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return {};
    const s = JSON.parse(raw);
    return { ...s, permissions: new Set(s.permissions ?? []) };
  } catch {
    return {};
  }
}

function persist(s: AuthState) {
  if (!s.token) return sessionStorage.removeItem(KEY);
  sessionStorage.setItem(KEY, JSON.stringify({ token: s.token, user: s.user, role: s.role, permissions: [...s.permissions], register: s.register, locked: s.locked, mustChangePassword: s.mustChangePassword }));
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: null,
  user: null,
  role: null,
  permissions: new Set(),
  register: null,
  locked: false,
  mustChangePassword: false,
  logoutReason: null,
  ...restore(),
  login: (r) => {
    set({ token: r.token, user: r.user, role: r.role, permissions: new Set(r.permissions), register: r.register, locked: false, mustChangePassword: r.user.mustChangePassword, logoutReason: null });
    persist(get());
  },
  setToken: (t) => {
    set({ token: t });
    persist(get());
  },
  logout: (reason = 'manual') => {
    set({ token: null, user: null, role: null, permissions: new Set(), register: null, locked: false, mustChangePassword: false, logoutReason: reason });
    persist(get());
  },
  lock: () => {
    if (!get().token) return;
    set({ locked: true });
    persist(get());
  },
  unlock: (r) => get().login(r),
  setMustChangePassword: (v) => {
    set({ mustChangePassword: v });
    persist(get());
  },
  can: (p) => get().permissions.has(p),
}));

/**
 * True while the lock screen is up. Every page-wide keyboard handler must ignore keys then,
 * or the PIN typed on the lock screen leaks into the page (scan box, F10 complete, recall 1–9 …).
 */
export const isLocked = () => useAuthStore.getState().locked;

/** Hook: does the current user hold a permission? */
export const useCan = (p: Permission | string) => useAuthStore((s) => s.permissions.has(p));
