import { ApiError } from '@renderer/api/client';
import { useProductIndex } from '@renderer/api/productIndex';
import { useCartStore } from '@renderer/stores/cartStore';
import { toast } from '@renderer/stores/toastStore';

/**
 * The open bill is kept on this PC (so it survives a crash). If the shop's data was replaced since — a restore,
 * a demo, a fresh start — some of its products or its customer no longer exist on the server.
 * Then: remove exactly those from the bill, reload the product list (its barcodes may be stale too), tell the cashier.
 * Returns true when it fixed the bill; the live quote then re-prices what is left.
 */
export function healStaleCart(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  const cart = useCartStore.getState();

  if (e.code === 'NOT_FOUND' && /customer/i.test(e.message) && cart.customer && !cart.customer.isWalkIn) {
    cart.setCustomer(null);
    void useProductIndex.getState().refresh(true);
    toast.warning('Customer removed from the bill', 'That customer is no longer in the system — choose the customer again.');
    return true;
  }

  if (e.code !== 'VALIDATION_ERROR') return false;
  const issues = (e.details as { issues?: { path?: string; message?: string }[] } | undefined)?.issues ?? [];
  const gone = new Set(
    issues
      .filter((i) => /not found|inactive/i.test(i.message ?? ''))
      .map((i) => /^lines\.(\d+)\.productId$/.exec(i.path ?? '')?.[1])
      .filter((x): x is string => x !== undefined)
      .map(Number),
  );
  if (gone.size === 0) return false;
  const stale = cart.lines.filter((_, i) => gone.has(i));
  for (const l of stale) cart.removeLine(l.lineId);
  void useProductIndex.getState().refresh(true);
  const names = stale.map((l) => l.name).slice(0, 3).join(', ') + (stale.length > 3 ? ', …' : '');
  toast.warning(
    `${stale.length} item${stale.length === 1 ? '' : 's'} removed from the bill`,
    `${names} — no longer in the product list (the shop data was replaced). Scan ${stale.length === 1 ? 'it' : 'them'} again.`,
  );
  return true;
}
