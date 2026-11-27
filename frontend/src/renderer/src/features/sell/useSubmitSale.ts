import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { salesApi } from '@renderer/api/sales';
import { ApiError, errorMessage } from '@renderer/api/client';
import { useProductIndex } from '@renderer/api/productIndex';
import { formatMoney } from '@renderer/lib/money';
import { toSaleLines, useCartStore } from '@renderer/stores/cartStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { toast } from '@renderer/stores/toastStore';
import { useSettingsData } from '@renderer/hooks/useAppData';
import type { Money, PaymentInput, Sale } from '@renderer/types/api';
import { creditSlipHtml, saleReceiptHtml } from '../receipts/templates';
import { openDrawer, printReceiptHtml } from '../receipts/print';
import { useSellUi } from './sellStore';

/**
 * Saves the current cart as a sale, then prints, opens the drawer, updates the customer display and clears the cart.
 * Shared by the inline checkout panel and the split-payment popup.
 */
export function useSubmitSale(sessionId: string) {
  const qc = useQueryClient();
  const settings = useSettingsData();
  const cfg = useConfigStore((s) => s.config);
  const [submitting, setSubmitting] = useState(false);
  // Same id on retry after a network error, so a sale is never charged twice.
  const clientSaleId = useRef<string>(crypto.randomUUID());
  const resetId = useCallback(() => {
    clientSaleId.current = crypto.randomUUID();
  }, []);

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
    useSellUi.getState().setLastSale(sale);
    useCartStore.getState().clear();
    useSellUi.getState().close();
    void qc.invalidateQueries({ queryKey: ['session'] });
    void qc.invalidateQueries({ queryKey: ['shift-sales'] });
    if (duplicate) toast.info('This sale was already saved', sale.receiptNo);
    else toast.success(sale.changeGiven > 0 ? `Change ${formatMoney(sale.changeGiven)}` : 'Sale completed', sale.receiptNo);
  };

  /** Returns true when the sale was saved. `onPriceMismatch` runs when the server re-priced the cart. */
  const submit = async (payments: PaymentInput[], total: Money, opts: { onPriceMismatch?: () => void } = {}): Promise<boolean> => {
    if (submitting) return false;
    const cart = useCartStore.getState();
    if (!cart.lines.length) return false;
    const customerId = cart.customer && !cart.customer.isWalkIn ? cart.customer.id : null;
    setSubmitting(true);
    try {
      const { sale, duplicate } = await salesApi.create({
        clientSaleId: clientSaleId.current,
        sessionId,
        customerId,
        lines: toSaleLines(cart.lines),
        cartDiscount: cart.cartDiscount,
        payments,
        total,
      });
      afterSale(sale, duplicate);
      resetId();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PRICE_MISMATCH') {
        toast.error('Prices changed', `New total ${formatMoney((e.details?.serverTotals as { total?: number })?.total)} — please check and pay again.`);
        void useProductIndex.getState().refresh(true);
        opts.onPriceMismatch?.();
      } else if (e instanceof ApiError && e.code === 'SESSION_NOT_OPEN') {
        toast.error('The register is closed', 'Open the register and try again.');
        void qc.invalidateQueries({ queryKey: ['session'] });
      } else if (e instanceof ApiError && e.code === 'NETWORK') {
        toast.error('Server not reachable — sale NOT finished', 'Press Complete again when the connection is back. It will not be charged twice.');
      } else toast.error('Sale not completed', errorMessage(e));
      return false;
    } finally {
      setSubmitting(false);
    }
  };

  return { submit, submitting, resetId };
}
