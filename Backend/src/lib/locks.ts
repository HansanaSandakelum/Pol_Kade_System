/**
 * Row locks. Global lock order (prevents deadlocks):
 *   credit_accounts → stock_levels (sorted by product id) → gift_cards → receipt_sequences
 */
import type { Tx } from '../db/prisma';
import { dec, Decimal } from './decimal';

export interface LockedCreditAccount {
  customer_id: string;
  enabled: boolean;
  credit_limit: bigint;
  term_days: number;
  blocked: boolean;
  blocked_reason: string | null;
  balance: bigint;
}

export async function lockCreditAccount(tx: Tx, customerId: string): Promise<LockedCreditAccount | null> {
  const rows = await tx.$queryRaw<LockedCreditAccount[]>`
    SELECT customer_id, enabled, credit_limit, term_days, blocked, blocked_reason, balance
    FROM credit_accounts WHERE customer_id = ${customerId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

/** Ensure stock rows exist, then lock them in product-id order. Returns current qty per product. */
export async function lockStockLevels(tx: Tx, outletId: string, productIds: string[]): Promise<Map<string, Decimal>> {
  const ids = Array.from(new Set(productIds)).sort();
  const out = new Map<string, Decimal>();
  if (ids.length === 0) return out;
  await tx.$executeRaw`
    INSERT INTO stock_levels (product_id, outlet_id, qty)
    SELECT pid, ${outletId}::uuid, 0 FROM unnest(${ids}::uuid[]) AS pid ORDER BY pid
    ON CONFLICT (product_id, outlet_id) DO NOTHING`;
  const rows = await tx.$queryRaw<{ product_id: string; qty: unknown }[]>`
    SELECT product_id, qty FROM stock_levels
    WHERE outlet_id = ${outletId}::uuid AND product_id = ANY(${ids}::uuid[])
    ORDER BY product_id FOR UPDATE`;
  for (const r of rows) out.set(r.product_id, dec(r.qty));
  return out;
}

export interface LockedGiftCard {
  id: string;
  code: string;
  balance: bigint;
  expires_at: Date | null;
  active: boolean;
  is_store_credit: boolean;
}

export async function lockGiftCards(tx: Tx, ids: string[]): Promise<Map<string, LockedGiftCard>> {
  const sorted = Array.from(new Set(ids)).sort();
  const out = new Map<string, LockedGiftCard>();
  if (sorted.length === 0) return out;
  const rows = await tx.$queryRaw<LockedGiftCard[]>`
    SELECT id, code, balance, expires_at, active, is_store_credit FROM gift_cards
    WHERE id = ANY(${sorted}::uuid[]) ORDER BY id FOR UPDATE`;
  for (const r of rows) out.set(r.id, r);
  return out;
}

export async function lockSession(tx: Tx, sessionId: string) {
  const rows = await tx.$queryRaw<{ id: string; register_id: string; status: string; business_date: Date }[]>`
    SELECT id, register_id, status, business_date FROM register_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

export async function lockSupplier(tx: Tx, supplierId: string) {
  const rows = await tx.$queryRaw<{ id: string; balance: bigint }[]>`
    SELECT id, balance FROM suppliers WHERE id = ${supplierId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

/** Lock a sale row (voids/returns on the same sale are serialized). */
export async function lockSale(tx: Tx, saleId: string) {
  const rows = await tx.$queryRaw<{ id: string; status: string }[]>`
    SELECT id, status FROM sales WHERE id = ${saleId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}
