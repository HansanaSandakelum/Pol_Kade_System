import { create } from 'zustand';

export interface OverrideRequest {
  permission: string;
  reason: string;
  code: string;
}

interface OverrideState {
  pending: (OverrideRequest & { resolve: (token: string | null) => void }) | null;
  open(req: OverrideRequest): Promise<string | null>;
  finish(token: string | null): void;
}

/** One manager-PIN prompt at a time; callers await the override token (or null when cancelled). */
export const useOverrideStore = create<OverrideState>((set, get) => ({
  pending: null,
  open: (req) =>
    new Promise((resolve) => {
      get().pending?.resolve(null);
      set({ pending: { ...req, resolve } });
    }),
  finish: (token) => {
    get().pending?.resolve(token);
    set({ pending: null });
  },
}));

export const requestOverride = (req: OverrideRequest) => useOverrideStore.getState().open(req);
