import { useEffect } from 'react';
import { Modal } from '@renderer/components/ui';
import { useUiStore } from '@renderer/stores/uiStore';
import { isLocked } from '@renderer/stores/authStore';
import { SELL_SHORTCUTS } from './quickShortcuts';

const GROUPS = ['Bill', 'Payment', 'Other'] as const;

/** Press "?" anywhere (outside a text field), or F1 on the sell screen, to see the keyboard shortcuts. */
export function ShortcutsOverlay() {
  const { shortcutsOpen, setShortcutsOpen } = useUiStore();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isLocked()) return;
      const tag = (e.target as HTMLElement).tagName;
      if (e.key === '?' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (e.key === 'F1' && useUiStore.getState().shortcutsOpen) {
        e.preventDefault();
        setShortcutsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setShortcutsOpen]);
  return (
    <Modal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} title="Keyboard shortcuts" size="lg">
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {GROUPS.map((g) => (
          <div key={g}>
            <h3 className="mb-2 text-label font-bold text-muted">{g}</h3>
            <div className="space-y-1.5">
              {SELL_SHORTCUTS.filter((s) => s.group === g).map((s) => (
                <div key={s.keys + s.label} className="flex items-start gap-2 text-[13px]">
                  <kbd className="min-w-[72px] shrink-0 rounded border border-line bg-card px-1.5 py-0.5 text-center font-mono text-[11px] font-bold">{s.keys}</kbd>
                  <span className="text-ink">{s.label}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <p className="mt-5 text-xs text-muted">
        Typical sale: scan items → <b>F8</b> type cash → <b>Enter</b>. Cash short? The balance goes on card — type the card ref → <b>Enter</b>.
      </p>
    </Modal>
  );
}
