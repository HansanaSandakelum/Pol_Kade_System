import { create } from 'zustand';
import type { Health } from '@renderer/types/api';

type Status = 'starting' | 'online' | 'offline';

interface ConnectionState {
  status: Status;
  everConnected: boolean;
  startedAt: number;
  health: Health | null;
  maintenance: boolean;
  maintenanceReason: string | null;
  markOk(h: Health): void;
  markFailure(): void;
  setMaintenance(on: boolean, reason: string | null): void;
  restartWaiting(): void;
}

export const useConnectionStore = create<ConnectionState>((set, get) => ({
  status: 'starting',
  everConnected: false,
  startedAt: Date.now(),
  health: null,
  maintenance: false,
  maintenanceReason: null,
  markOk: (h) => set({ status: 'online', everConnected: true, health: h, maintenance: h.maintenance, maintenanceReason: h.maintenanceReason }),
  markFailure: () => set({ status: get().everConnected ? 'offline' : 'starting' }),
  setMaintenance: (on, reason) => set({ maintenance: on, maintenanceReason: reason }),
  restartWaiting: () => set({ status: 'starting', startedAt: Date.now() }),
}));
