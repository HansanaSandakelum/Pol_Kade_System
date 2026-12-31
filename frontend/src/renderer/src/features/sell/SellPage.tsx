import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Ban, ClipboardList, History, Keyboard, Lock, Maximize2, Minimize2, PauseCircle, PlayCircle, Printer, ScanSearch, Undo2, User, UserRoundSearch, WifiOff } from 'lucide-react';
import { isLocked, useAuthStore } from '@renderer/stores/authStore';
import { Spinner } from '@renderer/components/ui';
import { cn } from '@renderer/lib/cn';
import { formatMoney } from '@renderer/lib/money';
import { customersApi } from '@renderer/api/customers';
import { heldBillsApi } from '@renderer/api/sales';
import { useCurrentSession, useSettingsData } from '@renderer/hooks/useAppData';
import { useCartStore, estimateLine } from '@renderer/stores/cartStore';
import { useConnectionStore } from '@renderer/stores/connectionStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { useUiStore } from '@renderer/stores/uiStore';
import { ScannerDetector } from '@renderer/lib/scanner';
import type { RegisterSession } from '@renderer/types/api';
import { saleReceiptHtml } from '../receipts/templates';
import { printReceiptHtml } from '../receipts/print';
import { OpenRegisterPanel } from '../session/SessionPages';
import { BillTable } from './BillTable';
import { CheckoutPanel, type CheckoutPanelHandle } from './CheckoutPanel';
import { ItemPickerDialog } from './ItemPickerDialog';
import { Kbd } from './Kbd';
import { PaymentModal } from './PaymentModal';
import { QuickSearch, type QuickSearchHandle } from './QuickSearch';
import { CustomerDialog } from './CustomerDialogs';
import { ReturnsDialog, ShiftSalesDialog } from './ReturnsAndHistory';
import { CartDiscountDialog, HoldDialog, LineEditDialog, MiscItemDialog, PriceCheckDialog, RecallDialog, VoidCartDialog, WeightDialog } from './SellDialogs';
import { SELL_SHORTCUTS } from './quickShortcuts';
import { useSellUi } from './sellStore';
import { useAddToCart } from './useAddToCart';
import { useLiveQuote } from './useQuote';
import { useNameLang, useSetNameLang } from '@renderer/lib/productNames';
import type { NameLang } from '@renderer/stores/uiStore';

export function SellPage() {
  const session = useCurrentSession();
  if (session.isLoading) return <Spinner className="h-full" label="Checking register…" />;
  if (!session.data) return <OpenRegisterPanel />;
  return <SellScreen session={session.data} />;
}

/** Quick sell screen: keyboard-first, billing and payment on one screen. F1 lists every shortcut. */
function SellScreen({ session }: { session: RegisterSession }) {
  const settings = useSettingsData();
  const cfg = useConfigStore((s) => s.config);
  const online = useConnectionStore((s) => s.status === 'online');
  const shortcutsOpen = useUiStore((s) => s.shortcutsOpen);
  const sellFocus = useUiStore((s) => s.sellFocus);
  const setSellFocus = useUiStore((s) => s.setSellFocus);
  const searchRef = useRef<QuickSearchHandle>(null);
  const checkoutRef = useRef<CheckoutPanelHandle>(null);
  const ui = useSellUi();
  const cart = useCartStore();
  const { scan } = useAddToCart();
  useLiveQuote();

  const customerId = cart.customer && !cart.customer.isWalkIn ? cart.customer.id : null;
  const customer = useQuery({ queryKey: ['customer', customerId], queryFn: () => customersApi.get(customerId!), enabled: !!customerId, staleTime: 10_000 });
  const credit = cart.quote?.customer?.credit ?? customer.data?.credit ?? null;
  const held = useQuery({ queryKey: ['held-bills'], queryFn: heldBillsApi.list, staleTime: 30_000 });
  const heldCount = held.data?.length ?? 0;
  const named = cart.customer && !cart.customer.isWalkIn;
  const empty = cart.lines.length === 0;

  const focusSearch = () => setTimeout(() => searchRef.current?.focus(), 0);
  const reprint = () => {
    const s = useSellUi.getState().lastSale;
    if (s && settings) void printReceiptHtml(saleReceiptHtml(s, settings, cfg.receiptWidthMm));
  };

  // Barcode scanner bursts, caught in the capture phase so a scan can never land in (and submit) the cash / card field.
  useEffect(() => {
    const detector = new ScannerDetector();
    const onKey = (e: KeyboardEvent) => {
      if (isLocked() || useSellUi.getState().dialog || useUiStore.getState().shortcutsOpen) return detector.reset();
      const target = e.target as HTMLElement;
      if (target.id === 'quick-search') return detector.reset(); // the scan box handles its own Enter
      const inInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
      const r = detector.feed(e.key, e.timeStamp);
      if (r.code) {
        e.preventDefault();
        e.stopPropagation();
        if (inInput) checkoutRef.current?.cancelTyping();
        void scan(r.code);
        searchRef.current?.focus();
      } else if (r.isBurst) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [scan]);

  // Global keyboard shortcuts (only while no popup is open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useSellUi.getState();
      if (isLocked() || st.dialog || useUiStore.getState().shortcutsOpen) return;
      const target = e.target as HTMLElement;
      const inInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
      const inSearch = target.id === 'quick-search';
      const c = useCartStore.getState();
      const sel = c.selectedLineId;
      const has = c.lines.length > 0;
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.defaultPrevented) return;

      const fkeys: Record<string, () => void> = {
        F1: () => useUiStore.getState().setShortcutsOpen(true),
        F2: () => st.open('picker', { pickerQuery: inSearch ? (target as HTMLInputElement).value.replace(/^\s*\d{1,3}\s*[*xX]\s*/, '').trim() : '' }),
        F3: () => st.open('customer'),
        F4: () => sel && st.open('line', { lineFocus: 'qty' }),
        F5: () => sel && st.open('line', { lineFocus: 'discount' }),
        F6: () => has && st.open('cartDiscount'),
        F7: () => has && online && st.open('pay'),
        F8: () => checkoutRef.current?.focusCash(),
        F9: () => checkoutRef.current?.focusCard(),
        F10: () => checkoutRef.current?.submit(),
        F11: () => has && st.open('hold'),
        F12: () => st.open('recall'),
      };
      if (fkeys[e.key] && !ctrl && !e.altKey) {
        e.preventDefault();
        fkeys[e.key]();
        return;
      }

      // Ctrl+Shift+F: full-screen till mode on/off.
      if (ctrl && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        const u = useUiStore.getState();
        u.setSellFocus(!u.sellFocus);
        return;
      }

      if (ctrl && !e.altKey) {
        const k = e.key.toLowerCase();
        const cmds: Record<string, () => void> = {
          enter: () => checkoutRef.current?.submit(),
          delete: () => has && st.open('void'),
          p: reprint,
          f: () => st.open('priceCheck'),
          b: () => st.open('returns'),
          h: () => st.open('history'),
          m: () => st.open('misc'),
        };
        if (cmds[k]) {
          e.preventDefault();
          cmds[k]();
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        searchRef.current?.clear();
        searchRef.current?.focus();
        return;
      }

      // Bill-line keys work when the scan box is empty or nothing is focused.
      const lineKeys = !inInput || (inSearch && (target as HTMLInputElement).value === '');
      if (!lineKeys) return;
      if (e.key === 'ArrowUp') return (e.preventDefault(), c.moveSelection(-1));
      if (e.key === 'ArrowDown') return (e.preventDefault(), c.moveSelection(1));
      if (sel && (e.key === '+' || e.key === '=' || e.key === '-')) {
        e.preventDefault();
        const line = c.lines.find((l) => l.lineId === sel);
        c.changeQty(sel, (e.key === '-' ? -1 : 1) * (line?.soldByWeight ? 0.1 : 1));
        return;
      }
      if (sel && e.key === 'Delete') {
        e.preventDefault();
        c.removeLine(sel);
        return;
      }
      // Start typing anywhere → the scan box (English letters, digits or Sinhala letters).
      if (!inInput && e.key.length === 1 && /[a-z0-9\u0D80-\u0DFF]/i.test(e.key) && !e.altKey) searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, cfg.receiptWidthMm, online]);

  // Focus the scan box again after popups close.
  useEffect(() => {
    if (!ui.dialog && !shortcutsOpen) searchRef.current?.focus();
  }, [ui.dialog, shortcutsOpen]);

  // Customer display.
  useEffect(() => {
    if (!window.pos || !cfg.customerDisplay) return;
    const last = cart.lines.find((l) => l.lineId === cart.selectedLineId) ?? cart.lines[cart.lines.length - 1];
    window.pos.display.update({
      shopName: settings?.shop.name ?? '',
      currencySymbol: settings?.locale.symbol ?? 'Rs.',
      state: cart.lines.length ? 'cart' : 'idle',
      lines: cart.lines.map((l, i) => ({ name: l.name, qty: l.qty, total: cart.quote?.lines.find((q) => q.key === i)?.lineTotal ?? estimateLine(l) })),
      lastItem: last ? { name: last.name, qty: last.qty, total: estimateLine(last) } : null,
      total: cart.quote?.total ?? cart.lines.reduce((a, l) => a + estimateLine(l), 0),
    });
  }, [cart.lines, cart.quote, cart.selectedLineId, cfg.customerDisplay, settings]);
  useEffect(() => {
    if (window.pos && cfg.customerDisplay) window.pos.display.open();
  }, [cfg.customerDisplay]);

  const hints = SELL_SHORTCUTS.filter((s) => s.primary);

  return (
    <div className="flex h-full select-none flex-col gap-2.5 overflow-hidden px-1 pt-1">
      {!online && (
        <div className="flex shrink-0 items-center gap-2 rounded-2xl bg-danger-tint px-4 py-2 text-sm font-medium text-danger">
          <WifiOff className="h-4 w-4" /> The POS server is offline — checkout is blocked until it reconnects. The bill is kept.
        </div>
      )}

      {/* Header */}
      <div className="no-scrollbar flex shrink-0 items-center gap-2 overflow-x-auto">
        <div className="mr-2 flex min-w-[180px] flex-1 items-baseline gap-3">
          <h1 className="text-[20px] font-normal leading-tight tracking-tight text-ink">Sell</h1>
          <p className="flex items-center gap-1.5 whitespace-nowrap text-[12.5px] text-muted">
            <span className="h-[7px] w-[7px] rounded-full bg-success" />
            {session.register?.name ?? 'Register'} open
            {session.salesCount !== undefined && (
              <span>
                · {session.salesCount} {session.salesCount === 1 ? 'sale' : 'sales'} today
              </span>
            )}
          </p>
        </div>
        <Pill onClick={() => ui.open('customer')} className="min-w-0 pl-1.5">
          <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full', named ? 'bg-accent text-accent-ink' : 'bg-accent-soft text-accent-dark')}>
            {named ? <User className="h-4 w-4" /> : <UserRoundSearch className="h-4 w-4" />}
          </span>
          <span className="max-w-[200px] truncate">{named ? cart.customer!.name : 'Walk-in customer'}</span>
          {credit && <span className="text-[11px] text-muted">owes {formatMoney(credit.balance)}</span>}
          <Kbd>F3</Kbd>
        </Pill>
        <Pill onClick={() => ui.open('recall')}>
          <PlayCircle className="h-4 w-4 text-muted" /> Held
          {heldCount > 0 && <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-ink">{heldCount}</span>}
          <Kbd>F12</Kbd>
        </Pill>
        <IconPill label="Hold bill (F11)" onClick={() => ui.open('hold')} disabled={empty}>
          <PauseCircle className="h-[18px] w-[18px]" />
        </IconPill>
        <IconPill label="Void bill (Ctrl+Del)" onClick={() => ui.open('void')} disabled={empty} danger>
          <Ban className="h-[18px] w-[18px]" />
        </IconPill>
        <IconPill label="Misc item (Ctrl+M)" onClick={() => ui.open('misc')}>
          <ClipboardList className="h-4 w-4" />
        </IconPill>
        <IconPill label="Price check (Ctrl+F)" onClick={() => ui.open('priceCheck')}>
          <ScanSearch className="h-4 w-4" />
        </IconPill>
        <IconPill label="Returns (Ctrl+B)" onClick={() => ui.open('returns')}>
          <Undo2 className="h-4 w-4" />
        </IconPill>
        <IconPill label="Reprint last receipt (Ctrl+P)" onClick={reprint} disabled={!ui.lastSale}>
          <Printer className="h-4 w-4" />
        </IconPill>
        <IconPill label="Shift sales (Ctrl+H)" onClick={() => ui.open('history')}>
          <History className="h-4 w-4" />
        </IconPill>
        <IconPill label="Keyboard shortcuts (F1)" onClick={() => useUiStore.getState().setShortcutsOpen(true)}>
          <Keyboard className="h-4 w-4" />
        </IconPill>
        <NameLangSwitch />
        {sellFocus && (
          <IconPill label="Lock the till" onClick={() => useAuthStore.getState().lock()}>
            <Lock className="h-4 w-4" />
          </IconPill>
        )}
        <Pill onClick={() => setSellFocus(!sellFocus)} className={cn(sellFocus ? 'bg-ink text-card hover:bg-ink/85' : '')}>
          {sellFocus ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          {sellFocus ? 'Exit full screen' : 'Full screen'}
          <Kbd dark={sellFocus}>Ctrl+Shift+F</Kbd>
        </Pill>
      </div>

      {/* Main: scan + bill | checkout */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_400px] gap-2.5 2xl:grid-cols-[minmax(0,1fr)_440px]">
        <div className="flex min-h-0 min-w-0 flex-col gap-2 rounded-panel bg-card p-3">
          <QuickSearch ref={searchRef} onEmptyEnter={() => !empty && checkoutRef.current?.focusCash()} onOpenPicker={(q) => ui.open('picker', { pickerQuery: q })} />
          <BillTable onAfterAction={focusSearch} />
        </div>
        <CheckoutPanel ref={checkoutRef} sessionId={session.id} online={online} credit={credit} onDone={focusSearch} />
      </div>

      {/* Shortcut hint bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[11.5px] text-muted">
        {hints.map((s) => (
          <span key={s.keys} className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full bg-card pl-1 pr-2.5">
            <Kbd>{s.keys}</Kbd> {s.hint ?? s.label}
          </span>
        ))}
      </div>

      <PaymentModal sessionId={session.id} />
      <ItemPickerDialog />
      <LineEditDialog />
      <WeightDialog />
      <CartDiscountDialog />
      <MiscItemDialog />
      <PriceCheckDialog />
      <HoldDialog />
      <RecallDialog />
      <VoidCartDialog />
      <CustomerDialog />
      <ReturnsDialog />
      <ShiftSalesDialog />
    </div>
  );
}

function Pill({ onClick, disabled, className, children }: { onClick: () => void; disabled?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-card px-4 text-[13px] font-medium text-ink transition-colors hover:bg-accent-tint disabled:opacity-40 disabled:hover:bg-card',
        className,
      )}
    >
      {children}
    </button>
  );
}

function IconPill({ label, onClick, disabled, danger, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={cn(
        'flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-card transition-colors disabled:opacity-40',
        danger ? 'text-danger hover:bg-danger-tint' : 'text-ink hover:bg-accent-tint',
      )}
    >
      {children}
    </button>
  );
}

/** Product names on the till in English, Sinhala or Tamil — remembered per cashier on this PC. */
function NameLangSwitch() {
  const lang = useNameLang();
  const setLang = useSetNameLang();
  const options: { value: NameLang; label: string; title: string }[] = [
    { value: 'en', label: 'EN', title: 'Product names in English' },
    { value: 'si', label: 'සිං', title: 'නිෂ්පාදන නම් සිංහලෙන් (Product names in Sinhala)' },
    { value: 'ta', label: 'த', title: 'பொருள் பெயர்கள் தமிழில் (Product names in Tamil)' },
  ];
  return (
    <div role="radiogroup" aria-label="Product name language" className="flex h-11 shrink-0 items-center gap-0.5 rounded-full bg-card p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={lang === o.value}
          tabIndex={-1}
          title={o.title}
          onClick={() => setLang(o.value)}
          className={cn('h-9 min-w-9 rounded-full px-2.5 text-[13px] font-semibold transition-colors', lang === o.value ? 'bg-accent text-accent-ink' : 'text-muted hover:bg-accent-tint hover:text-ink')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
