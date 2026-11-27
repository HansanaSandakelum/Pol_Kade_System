import type { PosBridge } from '@shared/types/ipc';

declare global {
  interface Window {
    /** Present inside Electron; undefined when the renderer runs in a plain browser. */
    pos?: PosBridge;
  }
}

export {};
