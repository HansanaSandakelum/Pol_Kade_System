import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, CreditCard, Landmark, QrCode, Star, Trash2, Wallet, type LucideIcon } from 'lucide-react';
import { Button, Input, Modal, Numpad, Spinner } from '@renderer/components/ui';
import { cn } from '@renderer/lib/cn';
import { formatMoney, parseMoney, quickTenders, toRupees } from '@renderer/lib/money';
import { fmtDay, ymd } from '@renderer/lib/format';
import { salesApi } from '@renderer/api/sales';
import { ApiError, errorMessage } from '@renderer/api/client';
import { useProductIndex } from '@renderer/api/productIndex';
import { toSaleLines, useCartStore } from '@renderer/stores/cartStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { toast } from '@renderer/stores/toastStore';
import { useSettingsData } from '@renderer/hooks/useAppData';
import { isLocked } from '@renderer/stores/authStore';
import { LIVE_METHODS, SOON_METHODS } from '@renderer/lib/payments';
import type { PaymentInput, PaymentMethod, Sale } from '@renderer/types/api';
import { creditSlipHtml, saleReceiptHtml } from '../receipts/templates';
import { openDrawer, printReceiptHtml } from '../receipts/print';
import { QuickCreditForm } from './CustomerDialogs';
import { useSellUi } from './sellStore';
import dayjs from 'dayjs';

interface PayRow {
  id: string;
  method: PaymentMethod;
  amount: number; // cash: tendered
  reference?: string;
}

const META: Partial<Record<PaymentMethod, { icon: LucideIcon; key?: string }>> = {
  cash: { icon: Banknote, key: 'C' },
  card: { icon: CreditCard, key: 'D' },
  credit: { icon: Wallet, key: 'K' },
  qr: { icon: QrCode },
  bank: { icon: Landmark },
  loyalty: { icon: Star },
};

export function PaymentModal({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { dialog, close, setLastSale } = useSellUi();
  const cart = useCartStore();
  const settings = useSettingsData();
  const cfg = useConfigStore((s) => s.config);
  const [rows, setRows] = useState<PayRow[]>([]);
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [entry, setEntry] = useState('');
  const [reference, setReference] = useState('');
  const [needsCreditReg, setNeedsCreditReg] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const clientSaleId = useRef<string>(crypto.randomUUID());

  const isOpen = dialog === 'pay';
  useEffect(() => {
    if (isOpen) {
      setRows([]);
      setMethod('cash');
      setEntry('');
      setReference('');
      setNeedsCreditReg(false);
      clientSaleId.current = crypto.randomUUID();
    }
  }, [isOpen]);

  const methods = useMemo(() => Array.from(new Set([...rows.map((r) => r.method), method])), [rows, method]);
  const customerId = cart.customer && !cart.customer.isWalkIn ? cart.customer.id : null;
  const quote = useQuery({
    queryKey: ['pay-quote', JSON.stringify(toSaleLines(cart.lines)), customerId, cart.cartDiscount, rows.map((r) => r.method).sort().join(',') || method],
    queryFn: () => salesApi.quote({ customerId, lines: toSaleLines(cart.lines), cartDiscount: cart.cartDiscount, paymentMethods: methods }),
    enabled: isOpen && cart.lines.length > 0,
    staleTime: 0,
  });

  const due = quote.data?.total ?? 0;
  const nonCash = rows.filter((r) => r.method !== 'cash').reduce((a, r) => a + r.amount, 0);
  const cash = rows.filter((r) => r.method === 'cash').reduce((a, r) => a + r.amount, 0);
  const remaining = Math.max(0, due - nonCash - cash);
  const change = Math.max(0, cash - Math.max(0, due - nonCash));
  const creditAmount = rows.filter((r) => r.method === 'credit').reduce((a, r) => a + r.amount, 0);
  const credit = quote.data?.customer?.credit ?? null;
  // Only cash, card and credit can be used today; QR, bank and loyalty show greyed out as "coming soon".
  const enabled = (settings?.paymentMethods ?? []).filter((m) => m.enabled && LIVE_METHODS.includes(m.method));

  // Default the entry to the remaining amount whenever it changes.
  useEffect(() => {
    if (isOpen) setEntry(remaining > 0 ? String(toRupees(remaining)) : '');
  }, [isOpen, remaining, method]);

  const selectMethod = (m: PaymentMethod) => {
    setMethod(m);
    setReference('');
    if (m === 'credit' && (!cart.customer || cart.customer.isWalkIn)) setNeedsCreditReg(true);
  };

  const addRow = (m: PaymentMethod = method, amountCents?: number) => {
    let amt = amountCents ?? parseMoney(entry) ?? 0;
    if (amt <= 0) return;
    if (m !== 'cash') amt = Math.min(amt, Math.max(0, due - nonCash)); // non-cash can't exceed the bill
    if (m === 'credit' && quote.data) amt = Math.min(amt, quote.data.lines.every((l) => l.creditAllowed) ? amt : quote.data.creditAllowedTotal - creditAmount);
    if (amt <= 0) return toast.warning(m === 'credit' ? 'No credit-allowed amount left on this bill' : 'Nothing left to pay');
    setRows((rs) => [...rs, { id: crypto.randomUUID(), method: m, amount: amt, reference: reference.trim() || undefined }]);
    setReference('');
  };

  const complete = async () => {
    if (submitting || !quote.data) return;
    let payRows = rows;
    if (remaining > 0) {
      // Enter with an amount typed: add it first
      const amt = parseMoney(entry) ?? 0;
      if (amt >= remaining) {
        payRows = [...rows, { id: 'auto', method, amount: method === 'cash' ? amt : remaining, reference: reference || undefined }];
      } else return toast.warning(`${formatMoney(remaining)} still to pay`);
    }
    const nonCashT = payRows.filter((r) => r.method !== 'cash').reduce((a, r) => a + r.amount, 0);
    const payments: PaymentInput[] = payRows.map((r) =>
      r.method === 'cash' ? { method: 'cash', amount: r.amount, tendered: r.amount } : { method: r.method, amount: r.amount, reference: r.reference },
    );
    if (nonCashT > due) return toast.error('Non-cash payments are more than the bill');
    setSubmitting(true);
    try {
      const { sale, duplicate } = await salesApi.create({
        clientSaleId: clientSaleId.current,
        sessionId,
        customerId,
        lines: toSaleLines(cart.lines),
        cartDiscount: cart.cartDiscount,
        payments,
        total: due,
      });
      afterSale(sale, duplicate);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PRICE_MISMATCH') {
        toast.error('Prices changed', `New total ${formatMoney((e.details?.serverTotals as { total?: number })?.total)} — please check and pay again.`);
        void useProductIndex.getState().refresh(true);
        setRows([]);
        void quote.refetch();
      } else if (e instanceof ApiError && e.code === 'SESSION_NOT_OPEN') {
        toast.error('The register is closed', 'Open the register and try again.');
        void qc.invalidateQueries({ queryKey: ['session'] });
      } else if (e instanceof ApiError && e.code === 'NETWORK') {
        toast.error('Server not reachable — sale NOT finished', 'Press Complete again when the connection is back. It will not be charged twice.');
      } else toast.error('Sale not completed', errorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  const afterSale = (sale: Sale, duplicate: boolean) => {
    const hasCash = sale.payments.some((p) => p.method === 'cash');
    const drawerMethods = new Set((settings?.paymentMethods ?? []).filter((m) => m.opensDrawer).map((m) => m.method));
    if (cfg.openDrawerOnCash && sale.payments.some((p) => drawerMethods.has(p.method) || (hasCash && p.method === 'cash'))) void openDrawer();
    if (settings) {
      void printReceiptHtml(saleReceiptHtml(sale, settings, cfg.receiptWidthMm));
      if (sale.creditBill && settings.receipt.printCreditSlip) void printReceiptHtml(creditSlipHtml(sale, settings, cfg.receiptWidthMm));
    }
    window.pos?.display.update({
      shopName: settings?.shop.name ?? '',
      currencySymbol: settings?.locale.symbol ?? 'Rs.',
      state: 'paid',
      lines: [],
      total: sale.total,
      paid: sale.paidTotal,
      change: sale.changeGiven,
      message: 'Thank you! Come again.',
    });
    setLastSale(sale);
    cart.clear();
    close();
    void qc.invalidateQueries({ queryKey: ['session'] });
    void qc.invalidateQueries({ queryKey: ['shift-sales'] });
    if (duplicate) toast.info('This sale was already saved', sale.receiptNo);
    else toast.success(sale.changeGiven > 0 ? `Change ${formatMoney(sale.changeGiven)}` : 'Sale completed', sale.receiptNo);
  };

  // Payment hotkeys: C cash, D card, K credit, Q QR, Enter complete.
  useEffect(() => {
    if (!isOpen || needsCreditReg) return;
    const onKey = (e: KeyboardEvent) => {
      if (isLocked()) return;
      const tag = (e.target as HTMLElement)?.tagName;
      const typing = tag === 'INPUT' && (e.target as HTMLInputElement).dataset.hotkeys !== 'allow';
      if (e.key === 'Enter' && !e.defaultPrevented) {
        e.preventDefault();
        void complete();
        return;
      }
      if (typing || e.ctrlKey || e.altKey) return;
      const k = e.key.toUpperCase();
      const m = (Object.keys(META) as PaymentMethod[]).find((x) => META[x]?.key === k && enabled.some((en) => en.method === x));
      if (m) {
        e.preventDefault();
        selectMethod(m);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!isOpen) return null;
  const termDays = credit?.termDays ?? settings?.credit.termDays ?? 14;

  return (
    <Modal open onClose={close} title={t('pay.title')} size="full" className="max-w-[1100px]">
      {needsCreditReg ? (
        <div className="mx-auto max-w-2xl">
          <QuickCreditForm
            onCancel={() => (setNeedsCreditReg(false), setMethod('cash'))}
            onDone={(c) => {
              cart.setCustomer({ id: c.id, name: c.name, phone: c.phone, isWalkIn: false });
              setNeedsCreditReg(false);
              setMethod('credit');
            }}
          />
        </div>
      ) : (
        <div className="grid h-full grid-cols-[1fr_360px] gap-6">
          <div className="flex min-h-0 flex-col">
            <div className="grid grid-cols-3 gap-3">
              <Big label={t('pay.due')} value={quote.isFetching && !quote.data ? '…' : formatMoney(due)} />
              <Big label={t('pay.remaining')} value={formatMoney(remaining)} tone={remaining > 0 ? 'warn' : 'ok'} />
              <Big label={t('pay.change')} value={formatMoney(change)} tone={change > 0 ? 'change' : undefined} />
            </div>
            {quote.data && quote.data.rounding !== 0 && <p className="mt-2 text-right text-[12px] text-muted">Includes cash rounding {formatMoney(quote.data.rounding)}</p>}

            <div className="mt-5 grid grid-cols-3 gap-2">
              {enabled.map(({ method: m }) => {
                const Icon = META[m]?.icon ?? Wallet;
                return (
                  <button
                    key={m}
                    onClick={() => selectMethod(m)}
                    className={cn('flex h-16 flex-col items-center justify-center gap-1 rounded-xl border text-sm font-medium transition-colors', method === m ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-card text-ink hover:bg-raised')}
                  >
                    <Icon className="h-5 w-5" />
                    <span>
                      {t(`pay.${m}`)}
                      {META[m]?.key && <span className="ml-1 text-[10px] opacity-60">{META[m]?.key}</span>}
                    </span>
                  </button>
                );
              })}
              {SOON_METHODS.map((m) => {
                const Icon = META[m]?.icon ?? Wallet;
                return (
                  <button
                    key={m}
                    type="button"
                    disabled
                    title="Available in a future update"
                    className="flex h-16 cursor-not-allowed flex-col items-center justify-center gap-0.5 rounded-xl border border-dashed border-line bg-card text-sm font-medium text-muted opacity-60"
                  >
                    <Icon className="h-5 w-5" />
                    <span>{t(`pay.${m}`)}</span>
                    <span className="text-[10px] uppercase tracking-wide">Coming soon</span>
                  </button>
                );
              })}
            </div>

            {method === 'credit' && credit && (
              <div className={cn('mt-4 grid grid-cols-5 gap-3 rounded-xl p-4 text-sm', credit.balance + creditAmount > credit.creditLimit || credit.status !== 'ok' ? 'bg-warning-tint' : 'bg-accent-tint')}>
                <Kv k="Owes now" v={formatMoney(credit.balance)} />
                <Kv k="This bill on credit" v={formatMoney(creditAmount || parseMoney(entry) || 0)} />
                <Kv k="New balance" v={formatMoney(credit.balance + (creditAmount || parseMoney(entry) || 0))} />
                <Kv k="Limit" v={formatMoney(credit.creditLimit)} />
                <Kv k="Due date" v={fmtDay(ymd(dayjs().add(termDays, 'day')))} />
                {credit.status !== 'ok' && <p className="col-span-5 font-medium text-warning">Account is {credit.status.replace('_', ' ')} — a manager PIN will be asked if a rule blocks credit.</p>}
              </div>
            )}

            <div className="mt-4 grid flex-1 grid-cols-[1fr_280px] gap-4">
              <div className="space-y-3">
                <Input
                  data-hotkeys="allow"
                  className="h-16 text-right text-3xl font-bold tabular-nums"
                  value={entry}
                  onChange={(e) => setEntry(e.target.value.replace(/[^0-9.]/g, ''))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && remaining > 0 && (parseMoney(entry) ?? 0) < remaining) {
                      e.preventDefault();
                      addRow();
                    }
                  }}
                />
                {method === 'card' && <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t('pay.reference')} />}
                {method === 'cash' && remaining > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {quickTenders(remaining).map((amt, i) => (
                      <Button key={amt} variant="secondary" size="lg" onClick={() => addRow('cash', amt)}>
                        {i === 0 ? t('pay.exact') : formatMoney(amt)}
                      </Button>
                    ))}
                  </div>
                )}
                <Button variant="soft" size="lg" className="w-full" onClick={() => addRow()} disabled={!(parseMoney(entry) ?? 0)}>
                  Add {t(`pay.${method}`)} {formatMoney(parseMoney(entry) ?? 0)}
                </Button>
              </div>
              <Numpad value={entry} onChange={setEntry} decimals={2} />
            </div>
          </div>

          <div className="flex min-h-0 flex-col rounded-panel bg-card">
            <p className="border-b border-line px-4 py-3 text-label text-muted">Payments</p>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {rows.length === 0 ? (
                <p className="p-6 text-center text-sm text-muted">Pick a method and add an amount, or press Enter to pay the rest with {t(`pay.${method}`)}.</p>
              ) : (
                rows.map((r) => (
                  <div key={r.id} className="flex items-center gap-3 border-b border-line/70 px-4 py-3">
                    <span className="flex-1">
                      <span className="block text-sm font-medium">{t(`pay.${r.method}`)}</span>
                      {r.reference && <span className="block text-[12px] text-muted">{r.reference}</span>}
                    </span>
                    <span className="font-semibold tabular-nums">{formatMoney(r.amount)}</span>
                    <button onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-danger-tint hover:text-danger" aria-label="Remove payment">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
            <div className="border-t border-line p-4">
              {quote.isError && <p className="mb-2 text-sm text-danger">{errorMessage(quote.error)}</p>}
              <Button size="xl" className="w-full" loading={submitting} disabled={!quote.data || (remaining > 0 && (parseMoney(entry) ?? 0) < remaining)} onClick={() => void complete()} kbd="Enter">
                {t('pay.complete')}
              </Button>
              {!quote.data && quote.isFetching && <Spinner className="py-2" />}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

function Big({ label, value, tone }: { label: string; value: string; tone?: 'warn' | 'ok' | 'change' }) {
  return (
    <div className={cn('rounded-card border p-4', tone === 'change' ? 'border-accent/60 bg-accent-tint' : 'border-line bg-card')}>
      <p className="text-label text-muted">{label}</p>
      <p className={cn('mt-1 font-bold leading-none tracking-tight tabular-nums', tone === 'change' ? 'text-[44px] text-ink' : 'text-[32px]', tone === 'warn' && 'text-warning', tone === 'ok' && 'text-success')}>{value}</p>
    </div>
  );
}

function Kv({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <p className="text-[11px] uppercase text-muted">{k}</p>
      <p className="font-semibold tabular-nums">{v}</p>
    </div>
  );
}
