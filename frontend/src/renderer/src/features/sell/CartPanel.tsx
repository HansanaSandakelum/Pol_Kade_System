import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Ban,
  BadgePercent,
  ChevronRight,
  ClipboardList,
  History,
  Minus,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  ScanSearch,
  ShoppingBag,
  Trash2,
  Undo2,
  User,
  UserRoundSearch,
} from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { formatMoney, lineAmount } from '@renderer/lib/money';
import { fmtQty } from '@renderer/lib/format';
import { Badge, Button } from '@renderer/components/ui';
import { estimateLine, useCartStore } from '@renderer/stores/cartStore';
import { useSettingsData } from '@renderer/hooks/useAppData';
import type { CreditSnapshot } from '@renderer/types/api';
import { useSellUi } from './sellStore';
import { lineName, useNameLang, useProductsById } from '@renderer/lib/productNames';

export function CartPanel({ onPay, onReprint, credit }: { onPay: () => void; onReprint: () => void; credit: CreditSnapshot | null }) {
  const lang = useNameLang();
  const byId = useProductsById();
  const { t } = useTranslation();
  const settings = useSettingsData();
  const { lines, customer, cartDiscount, selectedLineId, quote, select, changeQty, removeLine } = useCartStore();
  const open = useSellUi((s) => s.open);
  const lastSale = useSellUi((s) => s.lastSale);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-line="${selectedLineId}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedLineId, lines.length]);

  const quoteLine = (i: number) => quote?.lines.find((l) => l.key === i);
  const itemCount = lines.reduce((a, l) => a + (l.soldByWeight ? 1 : l.qty), 0);
  const estimate = lines.reduce((a, l) => a + estimateLine(l), 0);
  const total = quote?.total ?? estimate;
  const discounts = (quote?.lineDiscountTotal ?? 0) + (quote?.cartDiscountTotal ?? 0);
  const mrpSaving = lines.reduce((a, l) => (l.mrp && l.mrp > (l.priceOverride ?? l.listPrice) ? a + lineAmount(l.mrp - (l.priceOverride ?? l.listPrice), l.qty) : a), 0);
  const saved = discounts + (quote?.promoDiscountTotal ?? 0) + mrpSaving;
  const named = customer && !customer.isWalkIn;

  return (
    <div className="flex h-full min-h-0 flex-col rounded-panel border border-line bg-card">
      {/* Header: bill + customer */}
      <div className="px-4 pb-3 pt-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-[17px] font-bold text-ink">
            <ShoppingBag className="h-5 w-5 text-accent" /> Current bill
          </h2>
          <span className="rounded-full bg-ink/[0.07] px-2.5 py-1 text-[12px] font-medium text-muted">{t('sell.items', { count: Math.round(itemCount * 1000) / 1000 })}</span>
        </div>
        <button onClick={() => open('customer')} className="mt-3 flex w-full items-center gap-3 rounded-2xl bg-raised p-2.5 text-left transition-colors hover:bg-ink/[0.08]">
          <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', named ? 'bg-accent text-accent-ink' : 'bg-ink/[0.08] text-muted')}>
            {named ? <User className="h-5 w-5" /> : <UserRoundSearch className="h-5 w-5" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-ink">{named ? customer.name : t('sell.walkIn')}</span>
            <span className="block truncate text-[12px] text-muted">{customer?.phone ?? 'F3 · choose a customer'}</span>
          </span>
          {credit ? (
            <span className="shrink-0 text-right text-[11px] leading-tight">
              <Badge tone={credit.status === 'ok' ? 'green' : credit.status === 'due_soon' ? 'amber' : credit.status === 'overdue' ? 'red' : 'dark'}>Credit {credit.status.replace('_', ' ')}</Badge>
              <span className="mt-1 block text-muted">
                Owes <b className="text-ink">{formatMoney(credit.balance)}</b>
              </span>
              <span className="block text-muted">
                Avail. <b className="text-ink">{formatMoney(credit.available)}</b> / {formatMoney(credit.creditLimit)}
              </span>
            </span>
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
          )}
        </button>
      </div>

      {/* Lines */}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto border-t border-line px-2 py-2">
        {lines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center">
            <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-ink/[0.06]">
              <ScanSearch className="h-8 w-8 text-muted/60" />
            </span>
            <p className="mt-3 text-[15px] font-semibold text-ink">{t('sell.emptyCart')}</p>
            <p className="mt-1 text-[13px] text-muted">Scan a barcode, search, or tap a product.</p>
            {lastSale && (
              <div className="mt-6 w-full rounded-2xl border border-accent/40 bg-accent-tint p-4 text-left">
                <p className="text-label text-accent-dark">Last sale · {lastSale.receiptNo}</p>
                <div className="mt-1 flex items-end justify-between">
                  <span className="text-sm text-ink">Total {formatMoney(lastSale.total)}</span>
                  {lastSale.changeGiven > 0 && <span className="text-xl font-bold tabular-nums text-ink">Change {formatMoney(lastSale.changeGiven)}</span>}
                </div>
              </div>
            )}
          </div>
        ) : (
          lines.map((l, i) => {
            const ql = quoteLine(i);
            const sel = l.lineId === selectedLineId;
            return (
              <div
                key={l.lineId}
                data-line={l.lineId}
                onClick={() => select(l.lineId)}
                onDoubleClick={() => open('line', { lineFocus: 'qty' })}
                className={cn('mb-1 flex cursor-pointer items-start gap-3 rounded-xl px-2.5 py-2 transition-colors', sel ? 'bg-accent-tint ring-1 ring-accent/50' : 'hover:bg-ink/[0.04]')}
              >
                <span className={cn('mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tabular-nums', sel ? 'bg-accent text-accent-ink' : 'bg-ink/[0.08] text-muted')}>{i + 1}</span>
                <div className="min-w-0 flex-1">
                  {(() => {
                    const n = lineName(byId, l.productId, l.name, lang);
                    return (
                      <>
                        <p className="truncate text-sm font-semibold text-ink">{n.main}</p>
                        {n.sub && <p className="truncate text-[11px] text-muted">{n.sub}</p>}
                      </>
                    );
                  })()}
                  <p className="text-[12px] text-muted tabular-nums">
                    {fmtQty(l.qty, l.soldByWeight ? l.unit : null)} × {formatMoney(ql?.unitPrice ?? l.priceOverride ?? l.listPrice)}
                    {l.priceOverride !== null && <span className="ml-1 text-warning">(price changed)</span>}
                    {l.note && <span className="ml-1 italic">· {l.note}</span>}
                  </p>
                  {(ql?.promoDiscount ?? 0) > 0 && <p className="text-[12px] text-success">Promotion −{formatMoney(ql!.promoDiscount)}</p>}
                  {(ql?.lineDiscount ?? 0) > 0 && <p className="text-[12px] text-accent-dark">Discount −{formatMoney(ql!.lineDiscount)}</p>}
                  {!l.creditAllowed && <p className="text-[11px] text-muted">No credit on this item</p>}
                  {sel && (
                    <div className="mt-2 flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                      {l.linePrice === null && (
                        <>
                          <Step label="Decrease" onClick={() => changeQty(l.lineId, l.soldByWeight ? -0.1 : -1)}>
                            <Minus className="h-4 w-4" />
                          </Step>
                          <span className="min-w-[44px] text-center text-sm font-bold tabular-nums">{fmtQty(l.qty)}</span>
                          <Step label="Increase" onClick={() => changeQty(l.lineId, l.soldByWeight ? 0.1 : 1)}>
                            <Plus className="h-4 w-4" />
                          </Step>
                        </>
                      )}
                      <button onClick={() => open('line', { lineFocus: 'discount' })} className="ml-1 rounded-lg px-2 py-1 text-[12px] font-medium text-accent hover:bg-accent/10">
                        Edit · F4
                      </button>
                      <button onClick={() => removeLine(l.lineId)} className="ml-auto rounded-lg p-1.5 text-muted hover:bg-danger-tint hover:text-danger" aria-label="Remove line" title="Remove (Del)">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </div>
                <p className="w-24 shrink-0 text-right text-sm font-bold tabular-nums text-ink">{formatMoney(ql ? ql.lineTotal + ql.cartDiscountAlloc : estimateLine(l))}</p>
              </div>
            );
          })
        )}
      </div>

      {/* Totals */}
      <div className="mx-3 rounded-2xl bg-raised px-4 py-3 text-sm">
        <Row l={t('sell.subtotal')} r={formatMoney(quote?.subtotal ?? estimate)} />
        {(quote?.promoDiscountTotal ?? 0) > 0 && <Row l={t('sell.promotions')} r={`−${formatMoney(quote!.promoDiscountTotal)}`} tone="success" />}
        {discounts > 0 && <Row l={`${t('sell.discounts')}${cartDiscount ? ` (cart ${cartDiscount.type === 'percent' ? `${cartDiscount.value}%` : formatMoney(cartDiscount.value)})` : ''}`} r={`−${formatMoney(discounts)}`} tone="success" />}
        {settings?.tax.enabled && (quote?.taxTotal ?? 0) > 0 && <Row l={`${t('sell.tax')}${settings.tax.pricesIncludeTax ? ' (incl.)' : ''}`} r={formatMoney(quote!.taxTotal)} />}
        {(quote?.rounding ?? 0) !== 0 && <Row l={t('sell.rounding')} r={formatMoney(quote!.rounding)} />}
        <div className="mt-2 flex items-end justify-between border-t border-dashed border-line pt-2">
          <span className="text-[15px] font-semibold text-ink">{t('sell.total')}</span>
          <span className="text-[30px] font-bold leading-none tracking-tight tabular-nums text-ink">{formatMoney(total)}</span>
        </div>
        {saved > 0 && <p className="mt-1 text-right text-[12px] font-medium text-success">{t('sell.saved', { amount: formatMoney(saved) })}</p>}
      </div>

      {/* Actions */}
      <div className="grid grid-cols-4 gap-1.5 px-3 pt-3">
        <Act icon={PauseCircle} label={t('sell.hold')} kbd="F5" onClick={() => open('hold')} disabled={!lines.length} />
        <Act icon={PlayCircle} label={t('sell.recall')} kbd="F6" onClick={() => open('recall')} />
        <Act icon={BadgePercent} label={t('sell.cartDiscount')} kbd="F9" onClick={() => open('cartDiscount')} disabled={!lines.length} />
        <Act icon={ClipboardList} label={t('sell.misc')} onClick={() => open('misc')} />
        <Act icon={ScanSearch} label={t('sell.priceCheck')} kbd="F7" onClick={() => open('priceCheck')} />
        <Act icon={Undo2} label={t('sell.returns')} kbd="F8" onClick={() => open('returns')} />
        <Act icon={Printer} label={t('sell.reprint')} kbd="F10" onClick={onReprint} disabled={!lastSale} />
        <Act icon={History} label={t('sell.history')} onClick={() => open('history')} />
      </div>
      <div className="flex gap-2 p-3">
        <Button variant="secondary" size="xl" className="px-5 hover:border-danger/50 hover:text-danger" onClick={() => open('void')} disabled={!lines.length} title="Void bill (Ctrl+Del)" aria-label="Void bill">
          <Ban className="h-5 w-5" />
        </Button>
        <Button size="xl" className="flex-1 justify-between px-6 text-lg" onClick={onPay} disabled={!lines.length}>
          <span className="flex items-center gap-2">
            {t('sell.pay')}
            <kbd className="rounded-md border border-current px-1 text-[10px] font-semibold opacity-50">F12</kbd>
          </span>
          <span className="tabular-nums">{formatMoney(total)}</span>
        </Button>
      </div>
    </div>
  );
}

function Row({ l, r, tone }: { l: string; r: string; tone?: 'success' }) {
  return (
    <div className={cn('flex justify-between py-0.5', tone === 'success' ? 'text-success' : 'text-muted')}>
      <span>{l}</span>
      <span className="tabular-nums">{r}</span>
    </div>
  );
}

function Step({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} aria-label={label} className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-card text-ink transition-colors hover:bg-raised">
      {children}
    </button>
  );
}

function Act({ icon: Icon, label, kbd, onClick, disabled }: { icon: React.ComponentType<{ className?: string }>; label: string; kbd?: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={kbd ? `${label} (${kbd})` : label}
      className="relative flex h-[56px] flex-col items-center justify-center gap-1 rounded-xl bg-raised px-1 text-[12px] font-medium text-ink transition-colors hover:bg-ink/[0.09] disabled:opacity-35 disabled:hover:bg-raised"
    >
      <Icon className="h-[18px] w-[18px] text-muted" />
      <span className="w-full truncate text-center leading-tight">{label}</span>
      {kbd && <span className="absolute right-1.5 top-1 text-[9px] font-semibold text-muted/80">{kbd}</span>}
    </button>
  );
}
