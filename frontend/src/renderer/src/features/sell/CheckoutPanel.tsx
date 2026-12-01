import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, BadgePercent, Banknote, CheckCircle2, CreditCard, Loader2, UserRound, Wallet, WalletCards } from 'lucide-react';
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
import { healStaleCart } from './staleCart';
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
 * Credit: put the whole bill on the attached customer's credit account.
 * Split payments (e.g. part cash, part credit) use the full payment popup (F7).
 */
export const CheckoutPanel = forwardRef<CheckoutPanelHandle, Props>(function CheckoutPanel({ sessionId, online, credit, onDone }, ref) {
  const settings = useSettingsData();
  const { lines, customer, cartDiscount, quote } = useCartStore();
  const open = useSellUi((s) => s.open);
  const lastSale = useSellUi((s) => s.lastSale);
  const { submit, submitting } = useSubmitSale(sessionId);

  const [mode, setMode] = useState<'cash' | 'card' | 'credit'>('cash');
  const [cashText, setCashText] = useState('');
  const [touched, setTouched] = useState(false);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const cashRef = useRef<HTMLInputElement>(null);
  const refRef = useRef<HTMLInputElement>(null);

  const enabled = (m: PaymentMethod) => (settings?.paymentMethods ?? []).some((x) => x.method === m && x.enabled);
  const cardOn = !settings || enabled('card');
  const creditOn = !settings || (enabled('credit') && settings.credit.enabled);
  const empty = lines.length === 0;
  const customerId = customer && !customer.isWalkIn ? customer.id : null;

  // Server-priced total for cash (kept live by useLiveQuote); a local estimate until it arrives.
  const estimate = lines.reduce((a, l) => a + estimateLine(l), 0);
  const cashDue = quote?.total ?? estimate;
  const cashTyped = mode !== 'cash' ? 0 : touched ? (parseMoney(cashText) ?? 0) : cashDue;
  const methods: PaymentMethod[] = mode === 'credit' ? ['credit'] : mode === 'card' || cashTyped <= 0 ? ['card'] : cashTyped >= cashDue ? ['cash'] : ['cash', 'card'];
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
  const cardAmount = mode === 'credit' ? 0 : mode === 'card' ? due : Math.max(0, due - cashTyped);
  const change = mode === 'cash' ? Math.max(0, cashTyped - due) : 0;
  // Credit: only items marked "credit allowed" can go on account.
  const creditQuote = mode === 'credit' ? altQuote.data : undefined;
  const creditBlocked = !!creditQuote && !creditQuote.lines.every((l) => l.creditAllowed) && creditQuote.creditAllowedTotal < creditQuote.total;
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
  const goCredit = () => {
    if (!creditOn) return toast.warning('Credit sales are turned off in Settings');
    setMode('credit');
    // Credit needs a named customer: open the customer picker (it also has Quick credit registration).
    if (!customerId) open('customer');
  };

  const completeCredit = async () => {
    if (!customerId) {
      toast.warning('Choose the credit customer first', 'Pick a customer or register one with Quick credit.');
      return open('customer');
    }
    setBusy(true);
    try {
      let total: number;
      try {
        const q = await salesApi.quote({ customerId, lines: toSaleLines(lines), cartDiscount, paymentMethods: ['credit'] });
        if (!q.lines.every((l) => l.creditAllowed) && q.creditAllowedTotal < q.total) {
          toast.warning('Some items cannot be sold on credit', `Only ${formatMoney(q.creditAllowedTotal)} can go on account — use split payment (F7).`);
          return;
        }
        total = q.total;
      } catch (e) {
        if (!healStaleCart(e)) toast.error('Could not price the bill', errorMessage(e));
        return;
      }
      const ok = await submit([{ method: 'credit', amount: total }], total);
      if (ok) {
        reset();
        onDone();
      }
    } finally {
      setBusy(false);
    }
  };

  const complete = async () => {
    if (working || empty) return;
    if (!online) return toast.error('The POS server is offline', 'Checkout is blocked until it reconnects.');
    if (mode === 'credit') return completeCredit();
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
        if (!healStaleCart(e)) toast.error('Could not price the bill', errorMessage(e));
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
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* Amount due — the dark highlight card */}
      <div className="shrink-0 rounded-panel bg-ink px-5 py-4 text-card">
        <div className="flex items-center justify-between text-[13px] opacity-70">
          <span>Amount due</span>
          <span>
            {lines.length} line{lines.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className="flex items-end justify-between gap-2">
          <span className="text-[36px] font-normal leading-tight tracking-tight tabular-nums">{formatMoney(due)}</span>
          {ownQuote && altQuote.isFetching && <Loader2 className="mb-2 h-4 w-4 animate-spin opacity-60" />}
        </div>
        {!empty && (
          <div className="mt-3 flex gap-2 text-[12px]">
            <div className="flex-1 rounded-2xl bg-[repeating-linear-gradient(135deg,rgb(var(--c-card)/0.22)_0_2px,transparent_2px_7px)] px-3 py-2">
              <div className="opacity-70">Subtotal</div>
              <div className="text-[13px] font-medium tabular-nums">{formatMoney(shown?.subtotal ?? estimate, { symbol: false })}</div>
            </div>
            <div className="flex-1 rounded-2xl bg-card px-3 py-2 text-ink">
              <div className="text-muted">You save</div>
              <div className={cn('text-[13px] font-semibold tabular-nums', discounts + (shown?.promoDiscountTotal ?? 0) > 0 ? 'text-success' : '')}>
                {discounts + (shown?.promoDiscountTotal ?? 0) > 0 ? `−${formatMoney(discounts + (shown?.promoDiscountTotal ?? 0), { symbol: false })}` : '—'}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-panel bg-card p-4">
        {/* Totals */}
        <div className="space-y-1 rounded-2xl bg-raised px-4 py-3 text-[13px]">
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
            <span className={cn('tabular-nums', discounts > 0 ? 'font-medium text-success' : '')}>{discounts > 0 ? `−${formatMoney(discounts)}` : '—'}</span>
          </button>
          {settings?.tax.enabled && (shown?.taxTotal ?? 0) > 0 && <Row l={`Tax${settings.tax.pricesIncludeTax ? ' (incl.)' : ''}`} r={formatMoney(shown!.taxTotal)} />}
          {(shown?.rounding ?? 0) !== 0 && <Row l="Rounding" r={formatMoney(shown!.rounding)} />}
          <div className="flex justify-between border-t border-dashed border-line pt-1.5 font-medium text-ink">
            <span>Bill total</span>
            <span className="tabular-nums">{formatMoney(due)}</span>
          </div>
        </div>

        {/* Payment mode */}
        <div role="radiogroup" aria-label="Payment method" className="grid grid-cols-3 gap-1 rounded-full bg-raised p-1">
          <ModeBtn active={mode === 'cash'} icon={Banknote} label="Cash" kbd="F8" onClick={goCash} />
          <ModeBtn active={mode === 'card'} icon={CreditCard} label="Card" kbd="F9" onClick={goCard} disabled={!cardOn} />
          <ModeBtn active={mode === 'credit'} icon={Wallet} label="Credit" onClick={goCredit} disabled={!creditOn || empty} />
        </div>

        {/* Credit: the whole bill goes on the customer's account */}
        {mode === 'credit' && !empty && (
          <div className="space-y-2 rounded-2xl bg-accent-tint p-3 text-[13px]">
            <button type="button" tabIndex={-1} onClick={() => open('customer')} className="flex w-full items-center justify-between gap-2 rounded-xl bg-card px-3 py-2 text-left hover:bg-raised">
              <span className="flex min-w-0 items-center gap-2">
                <UserRound className="h-4 w-4 shrink-0 text-muted" />
                <span className="truncate font-medium text-ink">{customerId ? customer!.name : 'Choose credit customer'}</span>
              </span>
              <Kbd>F3</Kbd>
            </button>
            {customerId && credit && (
              <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                <Row l="Owes now" r={formatMoney(credit.balance)} />
                <Row l="Available" r={formatMoney(credit.available)} />
                <Row l="New balance" r={formatMoney(credit.balance + due)} />
                <Row l="Limit" r={formatMoney(credit.creditLimit)} />
              </div>
            )}
            {customerId && !credit && <p className="text-muted">A credit account with the default limit opens with this sale.</p>}
            {customerId && credit && credit.balance + due > credit.creditLimit && <p className="font-medium text-warning">Over the credit limit — a manager PIN will be asked.</p>}
            {customerId && credit && credit.status !== 'ok' && credit.balance + due <= credit.creditLimit && (
              <p className="font-medium text-warning">Account is {credit.status.replace('_', ' ')} — a manager PIN may be asked.</p>
            )}
            {creditBlocked && <p className="font-medium text-danger">Only {formatMoney(creditQuote!.creditAllowedTotal)} of this bill can go on credit — use split payment (F7).</p>}
          </div>
        )}

        {/* Cash received */}
        {mode === 'cash' && (
          <div className="space-y-2">
            <label htmlFor="quick-cash" className="block text-[12px] text-muted">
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
              className="h-14 w-full rounded-2xl border border-transparent bg-raised px-5 text-right text-[26px] font-medium tabular-nums text-ink outline-none focus:border-accent focus:bg-card focus:ring-4 focus:ring-accent/15 disabled:opacity-50"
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
                    className="h-8 rounded-full border border-line bg-card px-3.5 text-[12px] font-medium tabular-nums text-ink hover:bg-accent-soft hover:text-accent-dark"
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
          <div className={cn('grid grid-cols-2 items-end gap-3 rounded-2xl p-3', cardOn ? 'bg-accent-tint' : 'bg-warning-tint')}>
            <div>
              <span className="flex items-center gap-1 text-[12px] text-muted">
                <CreditCard className="h-3.5 w-3.5" /> {mode === 'card' ? 'Card amount' : cardOn ? 'Balance on card' : 'Still to pay'}
              </span>
              <div className="mt-1 flex h-12 items-center justify-end rounded-2xl bg-card px-4 text-lg font-medium tabular-nums text-ink">{formatMoney(cardAmount)}</div>
            </div>
            {cardOn ? (
              <div>
                <label htmlFor="quick-card-ref" className="text-[12px] text-muted">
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
                  className="mt-1 h-12 w-full rounded-2xl border border-transparent bg-card text-center text-lg font-medium tracking-[0.25em] text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                />
              </div>
            ) : (
              <p className="text-[12px] text-warning">Card is off — take more cash or use F7.</p>
            )}
          </div>
        )}

        {/* Change */}
        {mode === 'cash' && (
          <div className="flex items-center justify-between rounded-[20px] bg-accent-soft px-4 py-3 text-accent-dark">
            <span className="text-[13px]">Change to return</span>
            <span className="text-[26px] font-semibold tabular-nums">{formatMoney(change)}</span>
          </div>
        )}

        {credit && mode !== 'credit' && (
          <div className="rounded-2xl bg-raised px-3 py-2 text-[12px] text-muted">
            <span className="font-medium text-ink">On account:</span> owes {formatMoney(credit.balance)} · available {formatMoney(credit.available)} — press <span className="font-medium text-ink">Credit</span> to put this bill on account.
          </div>
        )}

        <div className="flex-1" />
        {!online && (
          <div className="flex items-center gap-1.5 rounded-2xl bg-danger-tint px-3 py-2 text-xs font-medium text-danger">
            <AlertCircle className="h-4 w-4 shrink-0" /> Server offline — checkout is blocked.
          </div>
        )}
        <button
          type="button"
          onClick={() => open('pay')}
          disabled={empty || !online}
          className="flex h-11 shrink-0 items-center justify-center gap-2 rounded-full border border-line bg-card text-[13px] font-medium text-ink hover:bg-raised disabled:opacity-40"
        >
          <WalletCards className="h-4 w-4 text-muted" /> Split payment (cash + card + credit) <Kbd>F7</Kbd>
        </button>
      </div>

      <button
        type="button"
        onClick={() => void complete()}
        disabled={empty || working || !online || (mode === 'credit' && creditBlocked)}
        className="flex h-16 w-full shrink-0 items-center justify-center gap-2.5 rounded-[20px] bg-primary text-[16px] font-medium text-primary-ink transition-colors hover:bg-primary/85 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {working ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle2 className="h-5 w-5" />}
        {working ? 'Saving…' : mode === 'credit' ? `Put on credit · ${formatMoney(due)}` : `Complete sale · ${formatMoney(due)}`}
        <Kbd dark>F10</Kbd>
      </button>
    </div>
  );
});

function Row({ l, r, tone }: { l: string; r: string; tone?: 'success' }) {
  return (
    <div className={cn('flex justify-between', tone === 'success' ? 'text-success' : 'text-muted')}>
      <span>{l}</span>
      <span className="font-medium tabular-nums">{r}</span>
    </div>
  );
}

function ModeBtn({ active, icon: Icon, label, kbd, onClick, disabled }: { active: boolean; icon: React.ComponentType<{ className?: string }>; label: string; kbd?: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      tabIndex={-1}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex h-10 items-center justify-center gap-2 rounded-full text-[13px] font-medium transition-colors disabled:opacity-40',
        active ? 'bg-primary text-primary-ink' : 'text-muted hover:text-ink',
      )}
    >
      <Icon className="h-4 w-4" /> {label} {kbd && <Kbd dark={active}>{kbd}</Kbd>}
    </button>
  );
}
