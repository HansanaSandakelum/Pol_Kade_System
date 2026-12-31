/** Sell page keyboard shortcuts. Used by the help sheet (F1 / ?) and the hint bar. */
export interface SellShortcut {
  keys: string;
  label: string;
  group: 'Bill' | 'Payment' | 'Other';
  /** shown in the always-visible hint bar */
  primary?: boolean;
  /** short label for the hint bar */
  hint?: string;
}

export const SELL_SHORTCUTS: SellShortcut[] = [
  { keys: 'Esc', label: 'Back to scan / search box', group: 'Bill' },
  { keys: 'F2', label: 'Item list — ↑ ↓ choose, Enter add, - take one off, Ctrl+← → category', group: 'Bill', primary: true, hint: 'Items' },
  { keys: '3*code', label: 'Add 3 of an item (type qty * code)', group: 'Bill' },
  { keys: '↑ ↓', label: 'Select bill line', group: 'Bill' },
  { keys: '+ / −', label: 'Increase / decrease qty of selected line', group: 'Bill' },
  { keys: 'F4', label: 'Change qty / price of selected line', group: 'Bill', primary: true, hint: 'Qty' },
  { keys: 'F5', label: 'Line discount of selected line', group: 'Bill' },
  { keys: 'Del', label: 'Remove selected line', group: 'Bill' },
  { keys: 'F6', label: 'Bill discount', group: 'Bill', primary: true, hint: 'Discount' },
  { keys: 'F3', label: 'Attach / change customer', group: 'Bill', primary: true, hint: 'Customer' },
  { keys: 'Ctrl+M', label: 'Misc item (not in catalog)', group: 'Bill' },

  { keys: 'Enter', label: 'Empty search box → jump to cash', group: 'Payment' },
  { keys: 'F8', label: 'Cash — type cash received', group: 'Payment', primary: true, hint: 'Cash' },
  { keys: 'F9', label: 'Card — balance on card', group: 'Payment', primary: true, hint: 'Card' },
  { keys: 'F7', label: 'Split payment (cash + card + credit)', group: 'Payment', primary: true, hint: 'Other pay' },
  { keys: 'F10', label: 'Complete sale & print', group: 'Payment', primary: true, hint: 'Complete' },
  { keys: 'Ctrl+Enter', label: 'Complete sale & print', group: 'Payment' },

  { keys: 'F11', label: 'Hold bill', group: 'Other', primary: true, hint: 'Hold' },
  { keys: 'F12', label: 'Recall held bill', group: 'Other', primary: true, hint: 'Recall' },
  { keys: 'Ctrl+Del', label: 'Void whole bill', group: 'Other' },
  { keys: 'Ctrl+P', label: 'Reprint last receipt', group: 'Other' },
  { keys: 'Ctrl+F', label: 'Price check', group: 'Other' },
  { keys: 'Ctrl+B', label: 'Returns / refund', group: 'Other' },
  { keys: 'Ctrl+H', label: 'Shift sales history', group: 'Other' },
  { keys: 'Ctrl+Shift+F', label: 'Full-screen till mode on / off', group: 'Other' },
  { keys: 'F1', label: 'Show this shortcut list', group: 'Other', primary: true, hint: 'Help' },
];
