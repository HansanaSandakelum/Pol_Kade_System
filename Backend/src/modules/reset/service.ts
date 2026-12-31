import argon2 from 'argon2';
import { prisma, withTx, type Tx } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { AppError, conflict, notFound, validation } from '../../lib/errors';
import type { Actor } from '../../middleware/auth';
import { runBackup } from '../backup/service';

/**
 * "Reset data" (Setup → Reset data, Admin only): permanently delete chosen kinds of data so the
 * shop can start fresh. A backup is taken first.
 *
 * The database refuses deletes on sales and on append-only money/stock tables (row triggers, see
 * migration 20261119045200_constraints). Inside one transaction those protection triggers are
 * switched off for the affected tables only, rows are DELETEd, and the triggers are switched back
 * on — a rollback restores them too. DELETE (not TRUNCATE) keeps the cloud-sync capture triggers
 * firing, so a paired cloud mirror receives the deletions.
 */

export const RESET_SCOPES = ['sales', 'credit', 'customers', 'products', 'stock', 'purchases', 'expenses'] as const;
export type ResetScope = (typeof RESET_SCOPES)[number];

/**
 * Scopes that must be reset together with a scope (their rows point at it).
 * Products need nothing else: their stock on hand (levels, batches) and unfinished stock takes and
 * transfers go with them — those cannot exist without the product — but stock history stays
 * unless "stock" is chosen too. Old sales keep their item names (sale_lines.name_snapshot); old
 * GRNs, purchase orders and stock history show the product as missing — every reader handles that.
 */
export const SCOPE_REQUIRES: Record<ResetScope, ResetScope[]> = {
  sales: [],
  credit: [],
  customers: ['credit'],
  products: [],
  stock: [],
  purchases: [],
  expenses: [],
};

export function expandScopes(scopes: readonly ResetScope[]): ResetScope[] {
  const out = new Set<ResetScope>();
  const add = (s: ResetScope) => {
    if (out.has(s)) return;
    out.add(s);
    SCOPE_REQUIRES[s].forEach(add);
  };
  scopes.forEach(add);
  return RESET_SCOPES.filter((s) => out.has(s));
}

/** Protection triggers that block the deletes, per table. */
const PROTECTION_TRIGGERS: Record<string, string> = {
  sales: 'sales_no_delete',
  sale_lines: 'sale_lines_no_delete',
  returns: 'returns_no_delete',
  sale_payments: 'sale_payments_append_only',
  loyalty_transactions: 'loyalty_transactions_append_only',
  gift_card_transactions: 'gift_card_transactions_append_only',
  stock_movements: 'stock_movements_append_only',
  supplier_ledger: 'supplier_ledger_append_only',
  supplier_payments: 'supplier_payments_append_only',
  supplier_payment_allocations: 'supplier_payment_allocations_append_only',
};

async function count(table: string, where = 'TRUE') {
  const [r] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${table}" WHERE ${where}`);
  return Number(r.n);
}

export async function preview() {
  const [sales, returns, creditEntries, customers, products, stockMovements, suppliers, grns, expenses, openSessions] = await Promise.all([
    count('sales'),
    count('returns'),
    count('credit_ledger'),
    count('customers', 'NOT is_walk_in_default'),
    count('products'),
    count('stock_movements'),
    count('suppliers'),
    count('grns'),
    count('expenses'),
    count('register_sessions', `status = 'open'`),
  ]);
  return {
    counts: {
      sales: { sales, returns },
      credit: { entries: creditEntries },
      customers: { customers },
      products: { products },
      stock: { movements: stockMovements },
      purchases: { suppliers, grns },
      expenses: { expenses },
    },
    openSessions,
    requires: SCOPE_REQUIRES,
  };
}

type Counts = Record<string, number>;

/** DELETE and remember how many rows went. */
async function del(tx: Tx, counts: Counts, table: string, where = 'TRUE') {
  const n = await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE ${where}`);
  counts[table] = (counts[table] ?? 0) + n;
}

async function withProtectionOff<T>(tx: Tx, fn: () => Promise<T>) {
  const entries = Object.entries(PROTECTION_TRIGGERS);
  for (const [table, trigger] of entries) await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`);
  const result = await fn();
  for (const [table, trigger] of entries) await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`);
  return result;
}

async function wipe(tx: Tx, scopes: Set<ResetScope>): Promise<Counts> {
  const c: Counts = {};
  const has = (s: ResetScope) => scopes.has(s);

  if (has('credit')) {
    await del(tx, c, 'credit_payment_allocations');
    await del(tx, c, 'credit_payment_tenders');
    await del(tx, c, 'credit_payments');
    await del(tx, c, 'credit_ledger');
    await del(tx, c, 'credit_bills');
    await tx.$executeRawUnsafe(`UPDATE "credit_accounts" SET balance = 0, status = CASE WHEN blocked THEN 'blocked' ELSE 'ok' END, updated_at = now() WHERE balance <> 0 OR status NOT IN ('ok', 'blocked')`);
  }

  if (has('sales')) {
    if (!has('credit')) {
      // Keep what customers owe: statement rows and bills stop pointing at the sales being deleted.
      // Bills keep their receipt number (credit_bills.receipt_no) for display.
      await tx.$executeRawUnsafe(`UPDATE "credit_ledger" l SET ref_type = 'credit_bill', ref_id = b.id::text FROM "credit_bills" b WHERE l.ref_type = 'sale' AND b.sale_id IS NOT NULL AND l.ref_id = b.sale_id::text`);
      await tx.$executeRawUnsafe(`UPDATE "credit_bills" SET sale_id = NULL WHERE sale_id IS NOT NULL`);
    }
    await del(tx, c, 'return_lines');
    await del(tx, c, 'returns');
    await del(tx, c, 'sale_payments');
    await del(tx, c, 'sale_lines');
    await del(tx, c, 'loyalty_transactions', 'sale_id IS NOT NULL');
    await del(tx, c, 'held_bills');
    await del(tx, c, 'sales');
    await del(tx, c, 'cash_movements');
    await tx.$executeRawUnsafe(`UPDATE "expenses" SET paid_from_session_id = NULL WHERE paid_from_session_id IS NOT NULL`);
    await del(tx, c, 'register_sessions');
    await del(tx, c, 'receipt_sequences');
    // Points that came from sales are gone: recompute from what is left.
    await tx.$executeRawUnsafe(`UPDATE "customers" cu SET loyalty_points = coalesce((SELECT sum(points) FROM loyalty_transactions l WHERE l.customer_id = cu.id), 0)`);
  }

  if (has('customers')) {
    const keep = `(SELECT id FROM customers WHERE is_walk_in_default)`;
    await tx.$executeRawUnsafe(`UPDATE "sales" SET customer_id = ${keep} WHERE customer_id IS NOT NULL AND customer_id NOT IN ${keep}`);
    await tx.$executeRawUnsafe(`UPDATE "held_bills" SET customer_id = NULL WHERE customer_id IS NOT NULL`);
    await del(tx, c, 'loyalty_transactions', `customer_id NOT IN ${keep}`);
    await del(tx, c, 'gift_card_transactions', `gift_card_id IN (SELECT id FROM gift_cards WHERE customer_id IS NOT NULL)`);
    await del(tx, c, 'gift_cards', 'customer_id IS NOT NULL');
    await del(tx, c, 'credit_accounts', `customer_id NOT IN ${keep}`);
    await del(tx, c, 'customers', 'NOT is_walk_in_default');
  }

  if (has('purchases')) {
    await tx.$executeRawUnsafe(`UPDATE "stock_batches" SET grn_line_id = NULL WHERE grn_line_id IS NOT NULL`);
    await del(tx, c, 'supplier_payment_allocations');
    await del(tx, c, 'supplier_payments');
    await del(tx, c, 'supplier_ledger');
    await del(tx, c, 'supplier_return_lines');
    await del(tx, c, 'supplier_returns');
    await del(tx, c, 'grn_lines');
    await del(tx, c, 'grns');
    await del(tx, c, 'purchase_order_lines');
    await del(tx, c, 'purchase_orders');
    await del(tx, c, 'product_suppliers');
    await del(tx, c, 'suppliers');
  }

  if (has('stock')) {
    await del(tx, c, 'stock_movements');
    await del(tx, c, 'stock_batches');
    await del(tx, c, 'stock_adjustment_lines');
    await del(tx, c, 'stock_adjustments');
    await del(tx, c, 'stock_take_lines');
    await del(tx, c, 'stock_takes');
    await del(tx, c, 'stock_transfer_lines');
    await del(tx, c, 'stock_transfers');
    if (has('products')) await del(tx, c, 'stock_levels');
    else c.stock_levels_zeroed = await tx.$executeRawUnsafe(`UPDATE "stock_levels" SET qty = 0 WHERE qty <> 0`);
  }

  if (has('products')) {
    await del(tx, c, 'promotion_targets');
    await del(tx, c, 'product_barcodes');
    await del(tx, c, 'product_suppliers');
    // A held bill holds a cart of products: it could not be finished once they are gone.
    await del(tx, c, 'held_bills');
    if (!has('stock')) {
      // Stock on hand belongs to the product; finished stock history stays.
      await del(tx, c, 'stock_levels');
      await del(tx, c, 'stock_batches');
      const openTakes = `(SELECT id FROM stock_takes WHERE status IN ('counting', 'submitted'))`;
      await del(tx, c, 'stock_take_lines', `stock_take_id IN ${openTakes}`);
      await del(tx, c, 'stock_takes', `status IN ('counting', 'submitted')`);
      const openTransfers = `(SELECT id FROM stock_transfers WHERE status IN ('draft', 'dispatched'))`;
      await del(tx, c, 'stock_transfer_lines', `transfer_id IN ${openTransfers}`);
      await del(tx, c, 'stock_transfers', `status IN ('draft', 'dispatched')`);
    }
    await del(tx, c, 'products');
    await tx.$executeRawUnsafe(`UPDATE "categories" SET parent_id = NULL WHERE parent_id IS NOT NULL`);
    await del(tx, c, 'categories');
    await del(tx, c, 'brands');
    await del(tx, c, 'doc_sequences', `key = 'SKU'`);
  }

  if (has('expenses')) await del(tx, c, 'expenses');

  // Document numbers restart (GRN-…, TRF-…) once their documents are gone.
  if (has('purchases')) await del(tx, c, 'doc_sequences', `key LIKE 'GRN%'`);
  if (has('stock')) await del(tx, c, 'doc_sequences', `key LIKE 'TRF%'`);
  return c;
}

export async function resetData(actor: Actor, input: { scopes: ResetScope[]; pin: string }) {
  const scopes = expandScopes(input.scopes);
  if (!scopes.length) throw validation('Choose what to reset');

  const user = await prisma.user.findUnique({ where: { id: actor.userId } });
  if (!user) throw notFound('User');
  if (!user.pinHash) throw new AppError('FORBIDDEN', 'You have no PIN yet. Set a PIN in Users first.');
  if (!(await argon2.verify(user.pinHash, input.pin))) throw new AppError('FORBIDDEN', 'PIN is wrong');

  if (scopes.includes('sales') && (await count('register_sessions', `status = 'open'`)) > 0) {
    throw conflict('A register is open. Close the register first, then reset the sales history.');
  }

  // Safety copy first — if it fails, nothing is deleted.
  const backup = await runBackup('manual', actor);

  const deleted = await withTx(
    async (tx) => {
      const counts = await withProtectionOff(tx, () => wipe(tx, new Set(scopes)));
      await audit(tx, actor, { action: 'data.reset', entity: 'system', after: { scopes, deleted: counts, backup: backup.fileName } });
      return counts;
    },
    { timeout: 10 * 60_000 },
  );
  return { scopes, deleted, backupFile: backup.fileName };
}
