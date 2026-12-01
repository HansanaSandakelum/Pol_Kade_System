import type { Tx } from '../../db/prisma';
import { prisma, withTx } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { AppError, notFound, validation } from '../../lib/errors';
import { lockSession, lockSupplier } from '../../lib/locks';
import { minBig } from '../../lib/money';
import type { Actor } from '../../middleware/auth';

export const grnOutstanding = (g: { total: bigint; paidAmount: bigint; returnedAmount: bigint }) => g.total - g.paidAmount - g.returnedAmount;
export const grnPayStatus = (g: { total: bigint; paidAmount: bigint; returnedAmount: bigint }) =>
  grnOutstanding(g) <= 0n ? 'paid' : g.paidAmount + g.returnedAmount > 0n ? 'partial' : 'unpaid';

/** Write a supplier ledger row and update the cached balance (balance = what we owe). Supplier must be locked. */
export async function supplierLedger(
  tx: Tx,
  supplierId: string,
  currentBalance: bigint,
  e: { type: 'grn' | 'payment' | 'return' | 'adjustment'; refType: string; refId: string; referenceNo?: string | null; debit?: bigint; credit?: bigint; userId: string; note?: string },
) {
  const balanceAfter = currentBalance + (e.credit ?? 0n) - (e.debit ?? 0n);
  await tx.supplierLedger.create({
    data: { supplierId, type: e.type, refType: e.refType, refId: e.refId, referenceNo: e.referenceNo ?? null, debit: e.debit ?? 0n, credit: e.credit ?? 0n, balanceAfter, userId: e.userId, note: e.note },
  });
  await tx.supplier.update({ where: { id: supplierId }, data: { balance: balanceAfter } });
  return balanceAfter;
}

export interface SupplierPaymentBody {
  amount: number;
  method: 'cash' | 'card' | 'bank' | 'cheque' | 'qr';
  reference?: string;
  note?: string;
  sessionId?: string;
  allocations?: { grnId: string; amount: number }[];
}

/** Pay a supplier inside an existing transaction (supplier already locked). */
export async function paySupplierTx(tx: Tx, actor: Actor, supplierId: string, balance: bigint, body: SupplierPaymentBody) {
  const amount = BigInt(body.amount);
  if (body.method === 'cash' && body.sessionId) {
    const s = await lockSession(tx, body.sessionId);
    if (!s || s.status !== 'open') throw new AppError('SESSION_NOT_OPEN', 'Session is not open');
  }
  const grns = await tx.grn.findMany({ where: { supplierId, status: { in: ['unpaid', 'partial'] } }, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }] });
  let allocations: { grnId: string; amount: bigint }[] = [];
  if (body.allocations?.length) {
    let sum = 0n;
    allocations = body.allocations.map((a, i) => {
      const g = grns.find((x) => x.id === a.grnId);
      if (!g) throw validation('GRN is not open for this supplier', [{ path: `allocations.${i}.grnId` }]);
      const amt = BigInt(a.amount);
      if (amt > grnOutstanding(g)) throw validation('Allocation exceeds GRN outstanding', [{ path: `allocations.${i}.amount`, outstanding: Number(grnOutstanding(g)) }]);
      sum += amt;
      return { grnId: a.grnId, amount: amt };
    });
    if (sum > amount) throw validation('Allocations exceed the payment');
  } else {
    let left = amount;
    for (const g of grns) {
      if (left <= 0n) break;
      const take = minBig(left, grnOutstanding(g));
      if (take > 0n) allocations.push({ grnId: g.id, amount: take });
      left -= take;
    }
  }
  const payment = await tx.supplierPayment.create({
    data: {
      supplierId,
      amount,
      method: body.method,
      reference: body.reference,
      sessionId: body.sessionId,
      note: body.note,
      userId: actor.userId,
      allocations: { create: allocations.map((a) => ({ grnId: a.grnId, amount: a.amount })) },
    },
    include: { allocations: true },
  });
  for (const a of allocations) {
    const g = grns.find((x) => x.id === a.grnId)!;
    const paidAmount = g.paidAmount + a.amount;
    await tx.grn.update({ where: { id: g.id }, data: { paidAmount, status: grnPayStatus({ ...g, paidAmount }) } });
  }
  const balanceAfter = await supplierLedger(tx, supplierId, balance, { type: 'payment', refType: 'supplier_payment', refId: payment.id, referenceNo: body.reference, debit: amount, userId: actor.userId, note: body.note });
  if (body.method === 'cash' && body.sessionId) {
    await tx.cashMovement.create({ data: { sessionId: body.sessionId, type: 'out', amount, reason: 'Supplier payment', refId: payment.id, userId: actor.userId } });
  }
  return { payment, balance: balanceAfter };
}

export async function paySupplier(actor: Actor, supplierId: string, body: SupplierPaymentBody) {
  return withTx(async (tx) => {
    const s = await lockSupplier(tx, supplierId);
    if (!s) throw notFound('Supplier');
    const r = await paySupplierTx(tx, actor, supplierId, s.balance, body);
    await audit(tx, actor, { action: 'supplier.payment', entity: 'supplier_payment', entityId: r.payment.id, after: { supplierId, amount: body.amount, method: body.method } });
    return r;
  });
}

export async function supplierLedgerList(supplierId: string) {
  const supplier = await prisma.supplier.findUnique({ where: { id: supplierId } });
  if (!supplier) throw notFound('Supplier');
  const entries = await prisma.supplierLedger.findMany({ where: { supplierId }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
  const openGrns = await prisma.grn.findMany({ where: { supplierId, status: { in: ['unpaid', 'partial'] } }, orderBy: { createdAt: 'asc' } });
  return { supplier, balance: supplier.balance, entries, openGrns: openGrns.map((g) => ({ ...g, outstanding: grnOutstanding(g) })) };
}
