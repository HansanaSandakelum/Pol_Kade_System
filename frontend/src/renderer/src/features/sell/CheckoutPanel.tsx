import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, BadgePercent, Banknote, CheckCircle2, CreditCard, Loader2, WalletCards } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { formatMoney, parseMoney, quickTenders, toRupees } from '@renderer/lib/money';
import { salesApi } from '@renderer/api/sales';
import { errorMessage } from '@renderer/api/client';
import { cartKey, estimateLine, toSaleLines, useCartStore } from '@renderer/stores/cartStore';
import { useSettingsData } from '@renderer/hooks/useAppData';
import { toast } from '@renderer/stores/toastStore';
import type { CreditSnapshot, PaymentInput, PaymentMethod } from '@renderer/types/api';
import { Kbd } from './Kbd';
import { useSellUi } from './sellStore';
import { useSubmitSale } from './useSubmitSale';

export interface CheckoutPanelHandle {
  focusCash(): void;
  focusCard(): void;
  submit(): void;
  /** a barcode was scanned while a payment field had focus: undo what it typed */
  cancelTyping(): void;
}

interface Props {
  sessionId: string;
  online: boolean;
  credit: CreditSnapshot | null;
  /** focus goes back to the scan box */
  onDone(): void;
}

/**
 * Quick checkout on the sell screen: totals, cash received, card balance and change, all inline.
 * Typical sale: scan → F8 type cash → Enter. Cash short? The rest goes on card.
 * Credit / QR / gift card / split payments use the full payment popup (F7).
 */
export const CheckoutPanel = forwardRef<CheckoutPanelHandle, Props>(function CheckoutPanel({ sessionId, online, credit, onDone }, ref) {
  const settings = useSettingsData();
  const { lines, customer, cartDiscount, quote } = useCartStore();
  const open = useSellUi((s) => s.open);
  const lastSale = useSellUi((s) => s.lastSale);
  const { submit, submitting } = useSubmitSale(sessionId);

  const [mode, setMode] = useState<'cash' | 'card'>('cash');
  const [cashText, setCashText] = useState('');
  const [touched, setTouched] = useState(false);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const cashRef = useRef<HTMLInputElement>(null);
  const refRef = useRef<HTMLInputElement>(null);

  const enabled = (m: PaymentMethod) => (settings?.paymentMethods ?? []).some((x) => x.method === m && x.enabled);
  const cardOn = !settings || enabled('card');
  const empty = lines.length === 0;
  const customerId = customer && !customer.isWalkIn ? customer.id : null;

  // Server-priced total for cash (kept live by useLiveQuote); a local estimate until it arrives.
  const estimate = lines.reduce((a, l) => a + estimateLine(l), 0);
  const cashDue = quote?.total ?? estimate;
  const cashTyped = mode === 'card' ? 0 : touched ? (parseMoney(cashText) ?? 0) : cashDue;
  const methods: PaymentMethod[] = mode === 'card' || cashTyped <= 0 ? ['card'] : cashTyped >= cashDue ? ['cash'] : ['cash', 'card'];
  const ownQuote = !(methods.length === 1 && methods[0] === 'cash');

  // Card / mixed payments can price differently (cash rounding), so ask the server for those.
  const altQuote = useQuery({
    queryKey: ['quick-quote', cartKey(lines, customerId, cartDiscount, methods)],
    queryFn: () => salesApi.quote({ customerId, lines: toSaleLines(lines), cartDiscount, paymentMethods: methods }),
    enabled: ownQuote && !empty && online,
    staleTime: 5_000,
    placeholderData: (prev) => prev,
  });
  const shown = ownQuote ? (altQuote.data ?? quote) : quote;
  const due = ownQuote ? (altQuote.data?.total ?? cashDue) : cashDue;
  const cardAmount = mode === 'card' ? due : Math.max(0, due - cashTyped);
  const change = mode === 'cash' ? Math.max(0, cashTyped - due) : 0;
  const discounts = (shown?.lineDiscountTotal ?? 0) + (shown?.cartDiscountTotal ?? 0);
  const working = busy || submitting;

  const reset = () => {
    setMode('cash');
    setTouched(false);
    setCashText('');
    setReference('');
  };
  // New bill (sold, held, voided, recalled): start payment fresh.
  useEffect(() => {
    if (empty) reset();
  }, [empty]);
  useEffect(() => {
    reset();
  }, [lastSale?.id]);

  const focusSelect = (el: HTMLInputElement | null) => {
    if (!el) return;
    el.focus();
    el.select();
  };
  const goCash = () => {
    setMode('cash');
    setTimeout(() => focusSelect(cashRef.current), 0);
  };
  const goCard = () => {
    if (!cardOn) return toast.warning('Card payments are turned off in Settings');
    setMode('card');
    setTimeout(() => focusSelect(refRef.current), 0);
  };

  const complete = async () => {
    if (working || empty) return;
    if (!online) return toast.error('The POS server is offline', 'Checkout is blocked until it reconnects.');
    if (cardAmount > 0 && !cardOn) {
      toast.warning(`${formatMoney(cardAmount)} still to pay`, 'Cash received is less than the amount due.');
      return focusSelect(cashRef.current);
    }
    setBusy(true);
    try {
      // Fresh server price for the exact payment mix, so the sale is never rejected for a stale total.
      let total: number;
      try {
        total = (await salesApi.quote({ customerId, lines: toSaleLines(lines), cartDiscount, paymentMethods: methods })).total;
      } catch (e) {
        toast.error('Could not price the bill', errorMessage(e));
        return;
      }
      const cash = mode === 'card' ? 0 : touched ? (parseMoney(cashText) ?? 0) : total;
      const card = mode === 'card' ? total : Math.max(0, total - cash);
      const payments: PaymentInput[] = [];
      if (cash > 0) payments.push({ method: 'cash', amount: cash, tendered: cash });
      if (card > 0) payments.push({ method: 'card', amount: card, reference: reference.trim() || undefined });
      if (!payments.length) payments.push({ method: 'cash', amount: 0, tendered: 0 });
      const ok = await submit(payments, total);
      if (ok) {
        reset();
        onDone();
      }
    } finally {
      setBusy(false);
    }
  };

  useImperativeHandle(ref, () => ({
    focusCash: goCash,
    focusCard: goCard,
    submit: () => void complete(),
    cancelTyping: () => {
      setTouched(false);
      setCashText('');
      setReference('');
    },
  }));

  const enter = (fn: () => void) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.ctrlKey) {
      e.preventDefault();
      fn();
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 rounded-panel border border-line bg-card p-3">
      {/* Amount due */}
      <div className="shrink-0 rounded-card bg-ink px-4 py-3 text-canvas">
        <div className="flex items-center justify-between text-[12px] opacity-60">
          <span>Amount due</span>
          <span>
            {lines.length} line{lines.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className="flex items-end justify-between gap-2">
          <span className="text-[34px] font-bold leading-tight tracking-tight tabular-nums">{formatMoney(due)}</span>
          {ownQuote && altQuote.isFetching && <Loader2 className="mb-2 h-4 w-4 animate-spin opacity-60" />}
        </div>
      </div>

      <div className="-m-1 min-h-0 flex-1 space-y-2.5 overflow-y-auto p-1">
        {/* Totals */}
        <div className="space-y-1 rounded-card bg-raised p-3 text-[13px]">
          <Row l="Subtotal" r={formatMoney(shown?.subtotal ?? estimate)} />
          {(shown?.promoDiscountTotal ?? 0) > 0 && <Row l="Promotions" r={`−${formatMoney(shown!.promoDiscountTotal)}`} tone="success" />}
          <button
            type="button"
            tabIndex={-1}
            disabled={empty}
            onClick={() => open('cartDiscount')}
            className="flex w-full items-center justify-between rounded-lg py-0.5 text-muted hover:text-ink disabled:hover:text-muted"
          >
            <span className="flex items-center gap-1.5">
              <BadgePercent className="h-3.5 w-3.5" /> Bill discount
              {cartDiscount && <span className="text-ink">({cartDiscount.type === 'percent' ? `${cartDiscount.value}%` : formatMoney(cartDiscount.value)})</span>}
              <Kbd>F6</Kbd>
            </span>
            <span className={cn('tabular-nums', discounts > 0 ? 'font-semibold text-success' : '')}>{discounts > 0 ? `−${formatMoney(discounts)}` : '—'}</span>
          </button>
          {settings?.tax.enabled && (shown?.taxTotal ?? 0) > 0 && <Row l={`Tax${settings.tax.pricesIncludeTax ? ' (incl.)' : ''}`} r={formatMoney(shown!.taxTotal)} />}
          {(shown?.rounding ?? 0) !== 0 && <Row l="Rounding" r={formatMoney(shown!.rounding)} />}
          <div className="flex justify-between border-t border-dashed border-line pt-1.5 font-semibold text-ink">
            <span>Bill total</span>
            <span className="tabular-nums">{formatMoney(due)}</span>
          </div>
        </div>

        {/* Payment mode */}
        <div className="grid grid-cols-2 gap-2">
          <ModeBtn active={mode === 'cash'} icon={Banknote} label="Cash" kbd="F8" onClick={goCash} />
          <ModeBtn active={mode === 'card'} icon={CreditCard} label="Card" kbd="F9" onClick={goCard} disabled={!cardOn} />
        </div>

        {/* Cash received */}
        {mode === 'cash' && (
          <div className="space-y-2 rounded-card bg-raised p-3">
            <label htmlFor="quick-cash" className="block text-[12px] font-semibold text-muted">
              Cash received{cardOn ? ' — less than due puts the balance on card' : ''}
            </label>
            <input
              id="quick-cash"
              ref={cashRef}
              inputMode="decimal"
              disabled={empty}
              value={touched ? cashText : empty ? '' : String(toRupees(cashDue))}
              onChange={(e) => {
                setTouched(true);
                setCashText(e.target.value.replace(/[^0-9.]/g, ''));
              }}
              onFocus={(e) => e.target.select()}
              onKeyDown={enter(() => (cardAmount > 0 && cardOn ? focusSelect(refRef.current) : void complete()))}
              className="h-14 w-full rounded-xl border border-line bg-card text-center text-[28px] font-bold tabular-nums text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent/25 disabled:opacity-50"
            />
            {!empty && (
              <div className="flex flex-wrap gap-1.5">
                {quickTenders(cashDue).map((amt, i) => (
                  <button
                    key={amt}
                    type="button"
                    tabIndex={-1}
                    onClick={() => {
                      setTouched(true);
                      setCashText(String(toRupees(amt)));
                      focusSelect(cashRef.current);
                    }}
                    className="h-8 rounded-lg border border-line bg-card px-2.5 text-[12px] font-semibold tabular-nums text-ink hover:bg-ink/[0.06]"
                  >
                    {i === 0 ? 'Exact' : formatMoney(amt)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Card */}
        {cardAmount > 0 && !empty && (
          <div className={cn('grid grid-cols-2 items-end gap-3 rounded-card border p-3', cardOn ? 'border-accent/40 bg-raised' : 'border-warning/50 bg-warning-tint')}>
            <div>
              <span className="flex items-center gap-1 text-[12px] font-semibold text-muted">
                <CreditCard className="h-3.5 w-3.5" /> {mode === 'card' ? 'Card amount' : cardOn ? 'Balance on card' : 'Still to pay'}
              </span>
              <div className="mt-1 flex h-11 items-center justify-center rounded-xl border border-line bg-card text-lg font-bold tabular-nums text-ink">{formatMoney(cardAmount)}</div>
            </div>
            {cardOn ? (
              <div>
                <label htmlFor="quick-card-ref" className="text-[12px] font-semibold text-muted">
                  Card last 4 / ref.
                </label>
                <input
                  id="quick-card-ref"
                  ref={refRef}
                  maxLength={24}
                  placeholder="• • • •"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  onKeyDown={enter(() => void complete())}
                  className="mt-1 h-11 w-full rounded-xl border border-line bg-card text-center text-lg font-bold tracking-[0.25em] text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent/25"
                />
              </div>
            ) : (
              <p className="text-[12px] text-warning">Card is off — take more cash or use F7.</p>
            )}
          </div>
        )}

        {/* Change */}
        {mode === 'cash' && (
          <div className="flex items-center justify-between rounded-card bg-raised px-3 py-2.5">
            <span className="text-[13px] font-semibold text-muted">Change to return</span>
            <span className={cn('text-[26px] font-bold tabular-nums', change > 0 ? 'text-success' : 'text-ink')}>{formatMoney(change)}</span>
          </div>
        )}

        {credit && (
          <div className="rounded-card bg-raised px-3 py-2 text-[12px] text-muted">
            <span className="font-semibold text-ink">On account:</span> owes {formatMoney(credit.balance)} · available {formatMoney(credit.available)} — use <Kbd>F7</Kbd> to put this bill on credit.
          </div>
        )}
      </div>

      {!online && (
        <div className="flex items-center gap-1.5 rounded-xl bg-danger-tint px-3 py-2 text-xs font-medium text-danger">
          <AlertCircle className="h-4 w-4 shrink-0" /> Server offline — checkout is blocked.
        </div>
      )}

      <button
        type="button"
        onClick={() => open('pay')}
        disabled={empty || !online}
        className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-line bg-raised text-[13px] font-semibold text-ink hover:bg-ink/[0.08] disabled:opacity-40"
      >
        <WalletCards className="h-4 w-4 text-muted" /> Other / split payment (credit, QR, gift card) <Kbd>F7</Kbd>
      </button>
      <button
        type="button"
        onClick={() => void complete()}
        disabled={empty || working || !online}
        className="flex h-16 w-full shrink-0 items-center justify-center gap-2 rounded-card bg-accent text-[17px] font-bold text-accent-ink shadow-sm transition-colors hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-40"
      >
        {working ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle2 className="h-5 w-5" />}
        {working ? 'Saving…' : `Complete sale · ${formatMoney(due)}`}
        <Kbd dark>F10</Kbd>
      </button>
    </div>
  );
});

function Row({ l, r, tone }: { l: string; r: string; tone?: 'success' }) {
  return (
    <div className={cn('flex justify-between', tone === 'success' ? 'text-success' : 'text-muted')}>
      <span>{l}</span>
      <span className="font-semibold tabular-nums">{r}</span>
    </div>
  );
}

function ModeBtn({ active, icon: Icon, label, kbd, onClick, disabled }: { active: boolean; icon: React.ComponentType<{ className?: string }>; label: string; kbd: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex h-11 items-center justify-center gap-2 rounded-card border text-sm font-semibold transition-colors disabled:opacity-40',
        active ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-raised text-muted hover:text-ink',
      )}
    >
      <Icon className="h-4 w-4" /> {label} <Kbd dark={active}>{kbd}</Kbd>
    </button>
  );
}
