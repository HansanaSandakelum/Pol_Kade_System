import { create } from 'zustand';
import type { Sale } from '@renderer/types/api';

export type SellDialog =
  | null
  | 'line'
  | 'weight'
  | 'customer'
  | 'cartDiscount'
  | 'hold'
  | 'recall'
  | 'priceCheck'
  | 'returns'
  | 'history'
  | 'misc'
  | 'pay'
  | 'void'
  | 'cash'
  | 'picker';

interface SellUiState {
  dialog: SellDialog;
  /** line opened in the line editor, and which field to focus */
  lineFocus: 'qty' | 'price' | 'discount' | 'note';
  /** product waiting for a weight */
  weightProductId: string | null;
  lastSale: Sale | null;
  returnReceipt: string | null;
  /** text carried from the scan box into the F2 item list */
  pickerQuery: string;
  open(d: SellDialog, opts?: { lineFocus?: SellUiState['lineFocus']; weightProductId?: string; returnReceipt?: string; pickerQuery?: string }): void;
  close(): void;
  setLastSale(s: Sale | null): void;
}

export const useSellUi = create<SellUiState>((set) => ({
  dialog: null,
  lineFocus: 'qty',
  weightProductId: null,
  lastSale: null,
  returnReceipt: null,
  pickerQuery: '',
  open: (d, opts) => set({ dialog: d, lineFocus: opts?.lineFocus ?? 'qty', weightProductId: opts?.weightProductId ?? null, returnReceipt: opts?.returnReceipt ?? null, pickerQuery: opts?.pickerQuery ?? '' }),
  close: () => set({ dialog: null, weightProductId: null }),
  setLastSale: (s) => set({ lastSale: s }),
}));
