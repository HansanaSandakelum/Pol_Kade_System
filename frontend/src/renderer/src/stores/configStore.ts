import { create } from 'zustand';
import { DEFAULT_CONFIG, type LocalConfig } from '@shared/types/ipc';

const LS_KEY = 'gpos.localConfig';

interface ConfigState {
  config: LocalConfig;
  loaded: boolean;
  load(): Promise<LocalConfig>;
  set<K extends keyof LocalConfig>(k: K, v: LocalConfig[K]): Promise<void>;
}

/** Per-PC settings (backend URL, register, printers). Stored by Electron; localStorage in a plain browser. */
export const useConfigStore = create<ConfigState>((set, get) => ({
  config: DEFAULT_CONFIG,
  loaded: false,
  load: async () => {
    let cfg: LocalConfig = DEFAULT_CONFIG;
    if (window.pos) cfg = await window.pos.config.all();
    else {
      try {
        cfg = { ...DEFAULT_CONFIG, ...JSON.parse(localStorage.getItem(LS_KEY) ?? '{}') };
      } catch {
        cfg = DEFAULT_CONFIG;
      }
    }
    set({ config: cfg, loaded: true });
    return cfg;
  },
  set: async (k, v) => {
    if (window.pos) await window.pos.config.set(k, v);
    // Read back from the main process: e.g. "Reset to default" gives the installer's address, not the default one.
    const next = window.pos ? await window.pos.config.all() : { ...get().config, [k]: v };
    if (!window.pos) localStorage.setItem(LS_KEY, JSON.stringify(next));
    set({ config: next });
  },
}));
