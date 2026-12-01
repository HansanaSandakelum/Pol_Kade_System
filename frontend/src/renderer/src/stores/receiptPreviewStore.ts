import { create } from 'zustand';

export interface ReceiptToShow {
  html: string;
  title: string;
  /** suggested PDF file name, without ".pdf" */
  fileName: string;
}

/**
 * Receipts waiting to be shown on screen: "View receipt", or every print while no receipt printer is
 * chosen in Setup → Hardware (a credit sale gives a receipt and a credit slip → two in the queue).
 */
interface ReceiptPreviewState {
  queue: ReceiptToShow[];
  show(r: ReceiptToShow): void;
  next(): void;
  closeAll(): void;
}

export const useReceiptPreview = create<ReceiptPreviewState>((set) => ({
  queue: [],
  show: (r) => set((s) => ({ queue: [...s.queue, r].slice(-10) })),
  next: () => set((s) => ({ queue: s.queue.slice(1) })),
  closeAll: () => set({ queue: [] }),
}));
