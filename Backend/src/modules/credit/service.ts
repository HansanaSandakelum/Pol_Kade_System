import { Prisma } from '@prisma/client';
import { prisma, withTx, type Db, type Tx } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { accountStatus, agingBuckets, billStatus, fifoAllocate, outstanding, type BillLike } from '../../lib/creditMath';
import { addDays, businessDate, businessRange, dateOnly, ymdOf } from '../../lib/dates';
import { AppError, conflict, notFound, validation } from '../../lib/errors';
import { lockCreditAccount, lockSession } from '../../lib/locks';
import { Approvals } from '../../lib/override';
import type { Actor } from '../../middleware/auth';
import { getSettings } from '../settings/service';

const toBill = (b: { id: string; amount: bigint; paidAmount: bigint; returnedAmount: bigint; writtenOff: bigint; dueDate: Date; createdAt: Date; status: string }): BillLike => ({
  ...b,
  dueDate: ymdOf(b.dueDate),
});

const rupees = (c: bigint, symbol: string) => `${symbol} ${(Number(c) / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Credit summary of one customer (for receipts, the till and customer screens). */
export async function creditSnapshot(db: Db, customerId: string) {
  const acc = await db.creditAccount.findUnique({ where: { customerId } });
  if (!acc) return null;
  const settings = await getSettings();
  const today = businessDate(new Date(), settings.locale.timezone);
  const bills = (await db.creditBill.findMany({ where: { customerId, status: { in: ['open', 'partial'] } }, orderBy: { dueDate: 'asc' } })).map(toBill);
  const overdue = bills.filter((b) => b.dueDate < today);
  return {
    enabled: acc.enabled,
    creditLimit: acc.creditLimit,
    termDays: acc.termDays,
    balance: acc.balance,
    available: acc.creditLimit - acc.balance,
    blocked: acc.blocked,
    blockedReason: acc.blockedReason,
    status: accountStatus(acc, bills, today, settings.credit.dueSoonDays),
    openBills: bills.length,
    nextDueDate: bills[0]?.dueDate ?? null,
    overdueAmount: overdue.reduce((a, b) => a + outstanding(b), 0n),
    oldestOverdueDays: overdue.length ? Math.round((dateOnly(today).getTime() - dateOnly(overdue[0].dueDate).getTime()) / 86_400_000) : 0,
  };
}

/**
 * Every registered customer is a credit customer: open their account with the shop's
 * default limit and term if they don't have one yet. Never for the walk-in record.
 */
export async function ensureCreditAccount(db: Db, customerId: string, settings: Awaited<ReturnType<typeof getSettings>>, limit?: bigint) {
  const existing = await db.creditAccount.findUnique({ where: { customerId } });
  if (existing) return { account: existing, created: false };
  const account = await db.creditAccount.create({ data: { customerId, creditLimit: limit ?? BigInt(settings.credit.defaultLimit), termDays: settings.credit.termDays } });
  return { account, created: true };
}

export async function quickCredit(actor: Actor, body: { name: string; phone: string; nic?: string; address?: string; limit?: number }) {
  const settings = await getSettings();
  if (!settings.credit.enabled) throw new AppError('CREDIT_BLOCKED', 'Credit is disabled in settings', { reason: 'disabled' });
  if (settings.credit.requireNic && !body.nic) throw validation('NIC is required for credit customers', [{ path: 'nic', message: 'required' }]);
  const approvals = new Approvals(actor);
  if (body.limit !== undefined && body.limit > settings.credit.defaultLimit) await approvals.require('credit.limit_change');
  const limit = BigInt(body.limit ?? settings.credit.defaultLimit);

  return withTx(async (tx) => {
    let customer = await tx.customer.findUnique({ where: { phone: body.phone }, include: { creditAccount: true } });
    if (customer?.isWalkInDefault) throw validation('This phone belongs to the walk-in record');
    if (customer?.deletedAt) {
      customer = await tx.customer.update({ where: { id: customer.id }, data: { deletedAt: null }, include: { creditAccount: true } });
    }
    let existing = false;
    if (customer?.creditAccount) {
      existing = true;
    } else {
      if (!customer) {
        customer = await tx.customer.create({ data: { name: body.name, phone: body.phone, nic: body.nic, address: body.address }, include: { creditAccount: true } });
      } else {
        await tx.customer.update({ where: { id: customer.id }, data: { nic: customer.nic ?? body.nic, address: customer.address ?? body.address } });
      }
      await tx.creditAccount.create({ data: { customerId: customer.id, creditLimit: limit, termDays: settings.credit.termDays } });
      await approvals.consume(tx, `quick_credit:${customer.id}`);
      await audit(tx, actor, {
        action: 'credit.account_create',
        entity: 'customer',
        entityId: customer.id,
        after: { name: customer.name, phone: body.phone, limit, termDays: settings.credit.termDays },
        overrideByUserId: approvals.overrideBy,
      });
    }
    const c = await tx.customer.findUniqueOrThrow({ where: { id: customer!.id } });
    return { customer: { ...c, credit: await creditSnapshot(tx, c.id) }, existing };
  });
}

export interface ChequeDetails {
  number: string;
  bank: string;
  branch?: string;
  chequeDate: string; // YYYY-MM-DD (may be post-dated)
  drawer?: string;
}
export interface CardDetails {
  cardType: 'visa' | 'mastercard' | 'amex' | 'other';
  last4: string; // never the full card number
  holderName: string;
}
export interface BankTransferDetails {
  bank: string;
  reference: string;
  transferDate: string; // YYYY-MM-DD
  fromAccount?: string;
}
export type Tender =
  | { method: 'cash'; amount: number }
  | { method: 'cheque'; amount: number; cheque: ChequeDetails }
  | { method: 'card'; amount: number; card: CardDetails }
  | { method: 'bank'; amount: number; bankTransfer: BankTransferDetails };

export interface PaymentBody {
  /** One or more parts, e.g. cash + cheque in the same receipt. */
  tenders: Tender[];
  sessionId?: string;
  note?: string;
  allocations?: { billId: string; amount: number }[];
}

function tenderRow(t: Tender): { method: Tender['method']; amount: bigint; reference: string | null; details: Prisma.InputJsonValue | undefined; label: string } {
  const amount = BigInt(t.amount);
  switch (t.method) {
    case 'cash':
      return { method: 'cash', amount, reference: null, details: undefined, label: 'Cash' };
    case 'cheque':
      return { method: 'cheque', amount, reference: t.cheque.number, details: { ...t.cheque }, label: `Cheque #${t.cheque.number} ${t.cheque.bank}` };
    case 'card':
      return { method: 'card', amount, reference: t.card.last4, details: { ...t.card }, label: `Card ****${t.card.last4} ${t.card.holderName}` };
    case 'bank':
      return { method: 'bank', amount, reference: t.bankTransfer.reference, details: { ...t.bankTransfer }, label: `Bank ${t.bankTransfer.reference}` };
  }
}

export async function receivePayment(actor: Actor, customerId: string, body: PaymentBody) {
  const settings = await getSettings();
  if (!body.tenders.length) throw validation('Add at least one payment');
  const tenders = body.tenders.map(tenderRow);
  if (tenders.some((t) => t.amount <= 0n)) throw validation('Every payment amount must be positive');
  return withTx(async (tx) => {
    const acc = await lockCreditAccount(tx, customerId);
    if (!acc) throw notFound('Credit account');
    const amount = tenders.reduce((a, t) => a + t.amount, 0n);
    const cashAmount = tenders.filter((t) => t.method === 'cash').reduce((a, t) => a + t.amount, 0n);
    if (!settings.credit.allowAdvance && amount > acc.balance) {
      throw validation('Payment is more than the outstanding balance', [{ path: 'tenders', balance: Number(acc.balance) }]);
    }
    if (body.sessionId) {
      const s = await lockSession(tx, body.sessionId);
      if (!s || s.status !== 'open') throw new AppError('SESSION_NOT_OPEN', 'Session is not open');
    }
    // The same cheque or bank transfer must not be recorded twice.
    for (const [i, t] of body.tenders.entries()) {
      if (t.method !== 'cheque' && t.method !== 'bank') continue;
      const ref = t.method === 'cheque' ? t.cheque.number : t.bankTransfer.reference;
      const bank = (t.method === 'cheque' ? t.cheque.bank : t.bankTransfer.bank).trim().toLowerCase();
      const dupInBody = body.tenders.some((o, j) => j < i && o.method === t.method && (o.method === 'cheque' ? o.cheque.number : o.method === 'bank' ? o.bankTransfer.reference : null) === ref);
      const seen = await tx.creditPaymentTender.findMany({ where: { method: t.method, reference: ref }, select: { details: true } });
      const dupInDb = seen.some((s) => String((s.details as any)?.bank ?? '').trim().toLowerCase() === bank);
      if (dupInBody || dupInDb) {
        throw conflict(t.method === 'cheque' ? `Cheque #${ref} (${bank}) was already recorded` : `Bank transfer ${ref} was already recorded`, { path: `tenders.${i}` });
      }
    }
    const bills = await tx.creditBill.findMany({ where: { customerId, status: { in: ['open', 'partial'] } } });
    let allocations: { billId: string; amount: bigint }[];
    if (body.allocations?.length) {
      const byId = new Map(bills.map((b) => [b.id, b]));
      let sum = 0n;
      allocations = body.allocations.map((a, i) => {
        const b = byId.get(a.billId);
        if (!b) throw validation('Bill is not open for this customer', [{ path: `allocations.${i}.billId` }]);
        const amt = BigInt(a.amount);
        if (amt <= 0n || amt > outstanding(b)) throw validation('Allocation exceeds bill outstanding', [{ path: `allocations.${i}.amount`, outstanding: Number(outstanding(b)) }]);
        sum += amt;
        return { billId: a.billId, amount: amt };
      });
      if (sum > amount) throw validation('Allocations exceed the payment amount');
    } else {
      allocations = fifoAllocate(bills.map(toBill), amount).allocations;
    }

    const methods = new Set(tenders.map((t) => t.method));
    const summary = tenders.map((t) => t.label).join(' + ').slice(0, 190);
    const payment = await tx.creditPayment.create({
      data: {
        customerId,
        amount,
        method: methods.size === 1 ? tenders[0].method : null,
        reference: tenders.length === 1 ? tenders[0].reference : null,
        sessionId: body.sessionId,
        receivedBy: actor.userId,
        note: body.note,
        allocations: { create: allocations.map((a) => ({ creditBillId: a.billId, amount: a.amount })) },
        tenders: { create: tenders.map((t) => ({ method: t.method, amount: t.amount, reference: t.reference, details: t.details })) },
      },
      include: { allocations: true, tenders: true },
    });
    for (const a of allocations) {
      const b = bills.find((x) => x.id === a.billId)!;
      const paid = b.paidAmount + a.amount;
      await tx.creditBill.update({ where: { id: b.id }, data: { paidAmount: paid, status: billStatus({ ...b, paidAmount: paid }) } });
    }
    const balanceAfter = acc.balance - amount;
    await tx.creditLedger.create({
      data: { customerId, type: 'payment', refType: 'credit_payment', refId: payment.id, referenceNo: summary, credit: amount, balanceAfter, userId: actor.userId, note: body.note },
    });
    await tx.creditAccount.update({ where: { customerId }, data: { balance: balanceAfter } });
    // Only the cash part goes into the till drawer.
    if (cashAmount > 0n && body.sessionId) {
      await tx.cashMovement.create({ data: { sessionId: body.sessionId, type: 'credit_collection', amount: cashAmount, reason: 'Credit payment', refId: payment.id, userId: actor.userId } });
    }
    await audit(tx, actor, {
      action: 'credit.payment',
      entity: 'credit_payment',
      entityId: payment.id,
      after: { customerId, amount, tenders: tenders.map(({ label: _label, ...t }) => t), allocations },
    });
    return { payment, balance: balanceAfter, credit: await creditSnapshot(tx, customerId) };
  });
}

export interface AdjustmentBody {
  type: 'debit' | 'credit' | 'write_off';
  amount: number;
  reason: string;
  date?: string;
  billId?: string;
}

export async function adjust(actor: Actor, customerId: string, body: AdjustmentBody) {
  const approvals = new Approvals(actor);
  await approvals.require('credit.adjust');
  const settings = await getSettings();
  const today = businessDate(new Date(), settings.locale.timezone);
  // Today (or no date) → stamp the real time, so the entry sorts after today's sales.
  // A past date is stamped at that day's start; the ledger is rebuilt below so the
  // running balances stay in date order.
  const backdated = !!body.date && body.date < today;
  const transactionDate = backdated ? dateOnly(body.date!) : new Date();
  return withTx(async (tx) => {
    const acc = await lockCreditAccount(tx, customerId);
    if (!acc) throw notFound('Credit account');
    const amount = BigInt(body.amount);
    let balanceAfter: bigint;
    let entry: Prisma.CreditLedgerUncheckedCreateInput;
    if (body.type === 'debit') {
      const bill = await tx.creditBill.create({ data: { customerId, amount, dueDate: dateOnly(addDays(backdated ? body.date! : today, acc.term_days)), createdAt: transactionDate } });
      balanceAfter = acc.balance + amount;
      entry = { customerId, type: 'adjustment', refType: 'credit_bill', refId: bill.id, debit: amount, balanceAfter, userId: actor.userId, note: body.reason, at: transactionDate };
    } else {
      const bills = await tx.creditBill.findMany({ where: { customerId, status: { in: ['open', 'partial'] }, ...(body.billId ? { id: body.billId } : {}) } });
      if (body.billId && bills.length === 0) throw validation('Bill is not open');
      const { allocations, unallocated } = fifoAllocate(bills.map(toBill), amount);
      if (unallocated > 0n) throw validation('Amount is more than the open bills', [{ path: 'amount', maxAmount: Number(amount - unallocated) }]);
      for (const a of allocations) {
        const b = bills.find((x) => x.id === a.billId)!;
        const writtenOff = b.writtenOff + a.amount;
        await tx.creditBill.update({ where: { id: b.id }, data: { writtenOff, status: billStatus({ ...b, writtenOff }) } });
      }
      balanceAfter = acc.balance - amount;
      entry = {
        customerId,
        type: body.type === 'write_off' ? 'write_off' : 'adjustment',
        refType: 'credit_bill',
        refId: allocations.map((a) => a.billId).join(','),
        credit: amount,
        balanceAfter,
        userId: actor.userId,
        note: body.reason,
        at: transactionDate,
      };
    }
    let led = await tx.creditLedger.create({ data: entry });
    await tx.creditAccount.update({ where: { customerId }, data: { balance: balanceAfter } });
    if (backdated) {
      await rebuildCreditLedger(tx, customerId);
      led = await tx.creditLedger.findUniqueOrThrow({ where: { id: led.id } });
    }
    await approvals.consume(tx, `credit_adjust:${led.id}`);
    await audit(tx, actor, {
      action: body.type === 'write_off' ? 'credit.write_off' : 'credit.adjustment',
      entity: 'credit_account',
      entityId: customerId,
      before: { balance: acc.balance },
      after: { balance: balanceAfter, type: body.type, amount },
      reason: body.reason,
      overrideByUserId: approvals.overrideBy,
    });
    return { ledgerEntry: led, credit: await creditSnapshot(tx, customerId) };
  });
}

export async function updateAccount(
  actor: Actor,
  customerId: string,
  body: { creditLimit?: number; termDays?: number; blocked?: boolean; blockedReason?: string | null; enabled?: boolean },
) {
  const approvals = new Approvals(actor);
  await approvals.require('credit.limit_change');
  const settings = await getSettings();
  return withTx(async (tx) => {
    const customer = await tx.customer.findFirst({ where: { id: customerId, deletedAt: null } });
    if (!customer) throw notFound('Customer');
    if (customer.isWalkInDefault) throw validation('Credit is never allowed for the walk-in customer');
    const before = await lockCreditAccount(tx, customerId);
    const data = {
      creditLimit: body.creditLimit !== undefined ? BigInt(body.creditLimit) : undefined,
      termDays: body.termDays,
      blocked: body.blocked,
      blockedReason: body.blocked === false ? null : body.blockedReason,
      enabled: body.enabled,
    };
    const acc = before
      ? await tx.creditAccount.update({ where: { customerId }, data })
      : await tx.creditAccount.create({
          data: { customerId, creditLimit: data.creditLimit ?? BigInt(settings.credit.defaultLimit), termDays: data.termDays ?? settings.credit.termDays, blocked: data.blocked ?? false, blockedReason: data.blockedReason, enabled: data.enabled ?? true },
        });
    await approvals.consume(tx, `credit_account:${customerId}`);
    const actions: string[] = [];
    if (!before) actions.push('credit.account_create');
    if (before && body.creditLimit !== undefined && BigInt(body.creditLimit) !== before.credit_limit) actions.push('credit.limit_change');
    if (before && body.blocked !== undefined && body.blocked !== before.blocked) actions.push(body.blocked ? 'credit.block' : 'credit.unblock');
    if (actions.length === 0) actions.push('credit.account_update');
    for (const action of actions) {
      await audit(tx, actor, { action, entity: 'credit_account', entityId: customerId, before, after: acc, reason: body.blockedReason ?? null, overrideByUserId: approvals.overrideBy });
    }
    return { ...acc, ...(await creditSnapshot(tx, customerId)) };
  });
}

export async function ledger(customerId: string, from?: string, to?: string) {
  const settings = await getSettings();
  const tz = settings.locale.timezone;
  const where: Prisma.CreditLedgerWhereInput = { customerId };
  let opening = 0n;
  if (from || to) {
    const r = businessRange(from ?? '2000-01-01', to ?? '2999-12-31', tz);
    where.at = { gte: r.start, lt: r.end };
    if (from) {
      const prev = await prisma.creditLedger.findFirst({ where: { customerId, at: { lt: r.start } }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
      opening = prev?.balanceAfter ?? 0n;
    }
  }
  const entries = await prisma.creditLedger.findMany({ where, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
  const customer = await prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, phone: true } });
  if (!customer) throw notFound('Customer');
  return {
    customer,
    openingBalance: opening,
    entries,
    totals: { debit: entries.reduce((a, e) => a + e.debit, 0n), credit: entries.reduce((a, e) => a + e.credit, 0n) },
    closingBalance: entries.length ? entries[entries.length - 1].balanceAfter : opening,
  };
}

export async function openBills(customerId: string) {
  const settings = await getSettings();
  const today = businessDate(new Date(), settings.locale.timezone);
  const bills = await prisma.creditBill.findMany({
    where: { customerId, status: { in: ['open', 'partial'] } },
    orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
    include: { sale: { select: { receiptNo: true, businessDate: true, total: true } } },
  });
  return bills.map((b) => {
    const due = ymdOf(b.dueDate);
    return { ...b, outstanding: outstanding(b), daysPastDue: Math.max(0, Math.round((dateOnly(today).getTime() - b.dueDate.getTime()) / 86_400_000)), overdue: due < today };
  });
}

/** The credit bill a sale/return statement row belongs to: by sale (normal) or by bill id
    (after Reset data deleted the sales history, the rows point at the bill itself). */
function billForEntry(tx: Db, customerId: string, entry: { refType: string | null; refId: string | null }) {
  if (!entry.refId) return null;
  return entry.refType === 'credit_bill'
    ? tx.creditBill.findFirst({ where: { customerId, id: entry.refId } })
    : tx.creditBill.findFirst({ where: { customerId, saleId: entry.refId } });
}

async function rebuildCreditLedger(tx: Db, customerId: string) {
  const entries = await tx.creditLedger.findMany({
    where: { customerId },
    orderBy: [{ at: 'asc' }, { id: 'asc' }],
  });
  let balance = 0n;
  for (const entry of entries) {
    balance += entry.debit - entry.credit;
    if (entry.balanceAfter !== balance) {
      await tx.creditLedger.update({ where: { id: entry.id }, data: { balanceAfter: balance } });
    }
  }
  await tx.creditAccount.update({ where: { customerId }, data: { balance } });
  return balance;
}

export async function updateLedgerEntry(
  actor: Actor,
  customerId: string,
  entryId: string,
  body: { amount?: number; date?: string; note?: string },
) {
  const approvals = new Approvals(actor);
  await approvals.require('credit.statement_manage');
  return withTx(async (tx) => {
    const acc = await lockCreditAccount(tx, customerId);
    if (!acc) throw notFound('Credit account');
    const entry = await tx.creditLedger.findFirst({ where: { id: entryId, customerId } });
    if (!entry) throw notFound('Credit ledger entry');
    const newAmount = body.amount ? BigInt(body.amount) : null;
    const newAt = body.date ? dateOnly(body.date) : null;

    if (entry.type === 'payment' && entry.refType === 'credit_payment' && entry.refId) {
      const payment = await tx.creditPayment.findFirst({
        where: { id: entry.refId, customerId },
        include: { allocations: true, tenders: true },
      });
      if (!payment) throw notFound('Credit payment');

      if (newAmount) {
        for (const allocation of payment.allocations) {
          const bill = await tx.creditBill.findUnique({ where: { id: allocation.creditBillId } });
          if (!bill) throw notFound('Credit bill');
          const paidAmount = bill.paidAmount - allocation.amount;
          await tx.creditBill.update({
            where: { id: bill.id },
            data: { paidAmount: paidAmount < 0n ? 0n : paidAmount, status: billStatus({ ...bill, paidAmount: paidAmount < 0n ? 0n : paidAmount }) },
          });
        }
        await tx.creditPaymentAllocation.deleteMany({ where: { paymentId: payment.id } });

        const bills = await tx.creditBill.findMany({
          where: { customerId, status: { in: ['open', 'partial'] } },
          orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        });
        const allocationResult = fifoAllocate(bills.map(toBill), newAmount);
        if (allocationResult.unallocated > 0n) throw validation('Payment amount exceeds available open bills');
        await tx.creditPaymentAllocation.createMany({
          data: allocationResult.allocations.map((allocation) => ({ paymentId: payment.id, creditBillId: allocation.billId, amount: allocation.amount })),
        });
        for (const allocation of allocationResult.allocations) {
          const bill = bills.find((item) => item.id === allocation.billId)!;
          const paidAmount = bill.paidAmount + allocation.amount;
          await tx.creditBill.update({ where: { id: bill.id }, data: { paidAmount, status: billStatus({ ...bill, paidAmount }) } });
        }

        await tx.creditPayment.update({ where: { id: payment.id }, data: { amount: newAmount } });
        if (payment.tenders.length === 1) {
          await tx.creditPaymentTender.update({ where: { id: payment.tenders[0].id }, data: { amount: newAmount } });
        } else if (payment.tenders.length > 1) {
          const oldTenderTotal = payment.tenders.reduce((sum, tender) => sum + tender.amount, 0n);
          let remaining = newAmount;
          for (let i = 0; i < payment.tenders.length; i++) {
            const tender = payment.tenders[i];
            const amount = i === payment.tenders.length - 1
              ? remaining
              : (tender.amount * newAmount) / oldTenderTotal;
            await tx.creditPaymentTender.update({ where: { id: tender.id }, data: { amount } });
            remaining -= amount;
            if (remaining <= 0n && i < payment.tenders.length - 1) throw validation('Payment amount cannot be distributed across the existing tender split');
          }
        }
      }
      await tx.creditLedger.update({
        where: { id: entry.id },
        data: {
          ...(newAmount ? { credit: newAmount } : {}),
          ...(newAt ? { at: newAt } : {}),
          ...(body.note ? { note: body.note } : {}),
          ...(body.note ? { referenceNo: body.note } : {}),
        },
      });
      await tx.creditPayment.update({
        where: { id: payment.id },
        data: {
          ...(newAt ? { createdAt: newAt } : {}),
          ...(body.note ? { note: body.note } : {}),
        },
      });
    } else if (entry.type === 'sale' && (entry.refType === 'sale' || entry.refType === 'credit_bill') && entry.refId) {
      if (newAmount) {
        const bill = await billForEntry(tx, customerId, entry);
        if (bill) await tx.creditBill.update({ where: { id: bill.id }, data: { amount: newAmount, status: billStatus({ ...bill, amount: newAmount }) } });
      }
      await tx.creditLedger.update({
        where: { id: entry.id },
        data: {
          ...(newAmount ? { debit: newAmount } : {}),
          ...(newAt ? { at: newAt } : {}),
          ...(body.note ? { note: body.note } : {}),
        },
      });
    } else if (entry.type === 'return' && (entry.refType === 'sale' || entry.refType === 'credit_bill') && entry.refId) {
      if (newAmount) {
        const bill = await billForEntry(tx, customerId, entry);
        if (bill) {
          const returnedAmount = newAmount;
          await tx.creditBill.update({ where: { id: bill.id }, data: { returnedAmount, status: billStatus({ ...bill, returnedAmount }) } });
        }
      }
      await tx.creditLedger.update({
        where: { id: entry.id },
        data: {
          ...(newAmount ? { credit: newAmount } : {}),
          ...(newAt ? { at: newAt } : {}),
          ...(body.note ? { note: body.note } : {}),
        },
      });
    } else if (entry.type === 'adjustment' || entry.type === 'write_off') {
      await tx.creditLedger.update({
        where: { id: entry.id },
        data: {
          ...(newAmount ? (entry.debit > 0n ? { debit: newAmount } : { credit: newAmount }) : {}),
          ...(newAt ? { at: newAt } : {}),
          ...(body.note ? { note: body.note } : {}),
        },
      });
      if (entry.refType === 'credit_bill' && entry.refId && newAmount) {
        if (entry.debit > 0n) {
          const bill = await tx.creditBill.findUnique({ where: { id: entry.refId } });
          if (bill) await tx.creditBill.update({ where: { id: bill.id }, data: { amount: newAmount, status: billStatus({ ...bill, amount: newAmount }) } });
        } else if (entry.credit > 0n) {
          const billIds = entry.refId.split(',').filter(Boolean);
          for (const billId of billIds) {
            const bill = await tx.creditBill.findUnique({ where: { id: billId } });
            if (bill) await tx.creditBill.update({ where: { id: bill.id }, data: { writtenOff: newAmount, status: billStatus({ ...bill, writtenOff: newAmount }) } });
          }
        }
      }
    } else {
      throw validation('This statement entry cannot be edited');
    }

    const balance = await rebuildCreditLedger(tx, customerId);
    await approvals.consume(tx, `ledger_edit:${entryId}`);
    await audit(tx, actor, {
      action: 'credit.statement_edit',
      entity: 'credit_ledger',
      entityId: entryId,
      before: { balanceAfter: entry.balanceAfter, debit: entry.debit, credit: entry.credit, note: entry.note },
      after: { amount: body.amount, date: body.date, note: body.note, balance },
      overrideByUserId: approvals.overrideBy,
    });
    return { ledgerEntry: await tx.creditLedger.findUnique({ where: { id: entryId } }), credit: await creditSnapshot(tx, customerId) };
  });
}

async function deleteCreditBillHard(tx: Tx, billId: string) {
  await tx.creditPaymentAllocation.deleteMany({ where: { creditBillId: billId } });
  await tx.creditBill.delete({ where: { id: billId } });
}

async function hardDeleteOne(tx: Tx, actor: Actor, customerId: string, entryId: string, reason: string) {
  const entry = await tx.creditLedger.findFirst({ where: { id: entryId, customerId } });
  if (!entry) throw notFound('Credit ledger entry');

  if (entry.type === 'payment' && entry.refType === 'credit_payment' && entry.refId) {
    const payment = await tx.creditPayment.findFirst({
      where: { id: entry.refId, customerId },
      include: { allocations: true, tenders: true },
    });
    if (payment) {
      for (const allocation of payment.allocations) {
        const bill = await tx.creditBill.findUnique({ where: { id: allocation.creditBillId } });
        if (bill) {
          const paidAmount = bill.paidAmount - allocation.amount;
          await tx.creditBill.update({
            where: { id: bill.id },
            data: { paidAmount: paidAmount < 0n ? 0n : paidAmount, status: billStatus({ ...bill, paidAmount: paidAmount < 0n ? 0n : paidAmount }) },
          });
        }
      }
      await tx.cashMovement.deleteMany({ where: { refId: payment.id, type: 'credit_collection' } });
      await tx.creditPaymentAllocation.deleteMany({ where: { paymentId: payment.id } });
      await tx.creditPaymentTender.deleteMany({ where: { paymentId: payment.id } });
      await tx.creditPayment.delete({ where: { id: payment.id } });
    }
  } else if (entry.type === 'sale' && (entry.refType === 'sale' || entry.refType === 'credit_bill') && entry.refId) {
    const bill = await billForEntry(tx, customerId, entry);
    if (bill) await deleteCreditBillHard(tx, bill.id);
  } else if (entry.type === 'return' && (entry.refType === 'sale' || entry.refType === 'credit_bill') && entry.refId) {
    const bill = await billForEntry(tx, customerId, entry);
    if (bill) {
      const returnedAmount = bill.returnedAmount - entry.credit;
      await tx.creditBill.update({
        where: { id: bill.id },
        data: { returnedAmount: returnedAmount < 0n ? 0n : returnedAmount, status: billStatus({ ...bill, returnedAmount: returnedAmount < 0n ? 0n : returnedAmount }) },
      });
    }
  } else if ((entry.type === 'adjustment' || entry.type === 'write_off') && entry.refType === 'credit_bill') {
    if (entry.debit > 0n && entry.refId) {
      const bill = await tx.creditBill.findFirst({ where: { id: entry.refId, customerId } });
      if (bill) await deleteCreditBillHard(tx, bill.id);
    } else if (entry.credit > 0n && entry.refId) {
      const billIds = entry.refId.split(',').filter(Boolean);
      let remaining = entry.credit;
      for (const billId of billIds) {
        if (remaining <= 0n) break;
        const bill = await tx.creditBill.findUnique({ where: { id: billId } });
        if (!bill) continue;
        const take = remaining < bill.writtenOff ? remaining : bill.writtenOff;
        if (take > 0n) {
          await tx.creditBill.update({
            where: { id: bill.id },
            data: { writtenOff: bill.writtenOff - take, status: billStatus({ ...bill, writtenOff: bill.writtenOff - take }) },
          });
          remaining -= take;
        }
      }
    }
  }

  await tx.creditLedger.delete({ where: { id: entry.id } });

  const remaining = await tx.creditLedger.findMany({
    where: { customerId },
    select: { debit: true, credit: true },
  });
  const balance = remaining.reduce((sum, row) => sum + row.debit - row.credit, 0n);
  await tx.creditAccount.update({ where: { customerId }, data: { balance } });

  await audit(tx, actor, {
    action: 'credit.statement_hard_delete',
    entity: 'credit_ledger',
    entityId: entry.id,
    before: { balanceAfter: entry.balanceAfter, debit: entry.debit, credit: entry.credit, type: entry.type },
    after: { deleted: true, balance },
    reason,
  });
}

export async function hardDeleteLedgerEntry(actor: Actor, customerId: string, entryId: string, reason: string) {
  const approvals = new Approvals(actor);
  await approvals.require('credit.statement_manage');
  return withTx(async (tx) => {
    await lockCreditAccount(tx, customerId);
    await hardDeleteOne(tx, actor, customerId, entryId, reason);
    await approvals.consume(tx, `ledger_hard_delete:${entryId}`);
    return { credit: await creditSnapshot(tx, customerId) };
  });
}

export async function hardDeleteLedgerEntries(actor: Actor, customerId: string, entryIds: string[], reason: string) {
  const approvals = new Approvals(actor);
  await approvals.require('credit.statement_manage');
  return withTx(async (tx) => {
    await lockCreditAccount(tx, customerId);
    for (const entryId of entryIds) await hardDeleteOne(tx, actor, customerId, entryId, reason);
    await approvals.consume(tx, `ledger_hard_delete:${entryIds.join(',')}`);
    return { credit: await creditSnapshot(tx, customerId), deletedCount: entryIds.length };
  });
}

async function allAccounts() {
  return prisma.creditAccount.findMany({
    include: { customer: { select: { id: true, name: true, phone: true, deletedAt: true } } },
  });
}

async function openBillsByCustomer() {
  const bills = await prisma.creditBill.findMany({ where: { status: { in: ['open', 'partial'] } } });
  const m = new Map<string, BillLike[]>();
  for (const b of bills) {
    const list = m.get(b.customerId) ?? [];
    list.push(toBill(b));
    m.set(b.customerId, list);
  }
  return m;
}

export async function listAccounts(q: { search?: string; status?: string; page: number; pageSize: number; sort?: string }) {
  const settings = await getSettings();
  const today = businessDate(new Date(), settings.locale.timezone);
  const [accounts, billsBy] = await Promise.all([allAccounts(), openBillsByCustomer()]);
  let rows = accounts
    .filter((a) => !a.customer.deletedAt)
    .map((a) => {
      const bills = billsBy.get(a.customerId) ?? [];
      const overdue = bills.filter((b) => b.dueDate < today);
      return {
        customerId: a.customerId,
        name: a.customer.name,
        phone: a.customer.phone,
        enabled: a.enabled,
        creditLimit: a.creditLimit,
        balance: a.balance,
        available: a.creditLimit - a.balance,
        termDays: a.termDays,
        blocked: a.blocked,
        blockedReason: a.blockedReason,
        status: accountStatus(a, bills, today, settings.credit.dueSoonDays),
        openBills: bills.length,
        nextDueDate: bills.map((b) => b.dueDate).sort()[0] ?? null,
        overdueAmount: overdue.reduce((s, b) => s + outstanding(b), 0n),
        utilisationPct: a.creditLimit > 0n ? Number((a.balance * 10000n) / a.creditLimit) / 100 : 0,
      };
    });
  if (q.search) {
    const s = q.search.toLowerCase();
    rows = rows.filter((r) => r.name.toLowerCase().includes(s) || (r.phone ?? '').includes(s));
  }
  if (q.status) rows = rows.filter((r) => r.status === q.status);
  const [field, dir] = (q.sort ?? 'balance:desc').split(':');
  const k = field as keyof (typeof rows)[number];
  rows.sort((a, b) => {
    const x = a[k] as any;
    const y = b[k] as any;
    const c = x === y ? 0 : x === null ? 1 : y === null ? -1 : x > y ? 1 : -1;
    return dir === 'desc' ? -c : c;
  });
  const total = rows.length;
  return { items: rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), total };
}

export async function aging() {
  const settings = await getSettings();
  const today = businessDate(new Date(), settings.locale.timezone);
  const [accounts, billsBy] = await Promise.all([allAccounts(), openBillsByCustomer()]);
  const rows = accounts
    .map((a) => ({ customerId: a.customerId, name: a.customer.name, phone: a.customer.phone, ...agingBuckets(billsBy.get(a.customerId) ?? [], today) }))
    .filter((r) => r.total > 0n)
    .sort((a, b) => (b.total > a.total ? 1 : -1));
  const totals = agingBuckets([...billsBy.values()].flat(), today);
  return { asOf: today, buckets: ['current', 'd1_30', 'd31_60', 'd61_90', 'd90plus'], rows, totals };
}

export async function summary() {
  const settings = await getSettings();
  const tz = settings.locale.timezone;
  const today = businessDate(new Date(), tz);
  const { items } = await listAccounts({ page: 1, pageSize: 100000 });
  const r = businessRange(today, today, tz);
  const [collections, newCredit] = await Promise.all([
    prisma.creditPayment.aggregate({ where: { createdAt: { gte: r.start, lt: r.end } }, _sum: { amount: true }, _count: true }),
    prisma.creditBill.aggregate({ where: { createdAt: { gte: r.start, lt: r.end }, saleId: { not: null } }, _sum: { amount: true }, _count: true }),
  ]);
  const by = (s: string) => items.filter((i) => i.status === s);
  return {
    outstanding: items.reduce((a, i) => a + (i.balance > 0n ? i.balance : 0n), 0n),
    advances: items.reduce((a, i) => a + (i.balance < 0n ? -i.balance : 0n), 0n),
    accounts: items.length,
    withBalance: items.filter((i) => i.balance > 0n).length,
    overdueCount: by('overdue').length,
    overdueAmount: items.reduce((a, i) => a + i.overdueAmount, 0n),
    dueSoonCount: by('due_soon').length,
    blockedCount: by('blocked').length,
    nearLimitCount: items.filter((i) => i.utilisationPct >= 90).length,
    collectionsToday: { amount: collections._sum.amount ?? 0n, count: collections._count },
    newCreditToday: { amount: newCredit._sum.amount ?? 0n, count: newCredit._count },
    topDebtors: [...items].sort((a, b) => (b.balance > a.balance ? 1 : -1)).slice(0, 10),
  };
}

/** Integrity check: cached balance vs ledger vs bills. */
export async function verify() {
  const rows = await prisma.$queryRaw<any[]>`
    WITH led AS (
      SELECT customer_id, sum(debit) - sum(credit) AS ledger_sum, count(*) AS n FROM credit_ledger GROUP BY customer_id
    ), last AS (
      SELECT DISTINCT ON (customer_id) customer_id, balance_after FROM credit_ledger ORDER BY customer_id, at DESC, id DESC
    ), bills AS (
      SELECT customer_id, sum(amount - paid_amount - returned_amount - written_off) AS outstanding FROM credit_bills GROUP BY customer_id
    ), adv AS (
      SELECT p.customer_id, sum(p.amount - coalesce(a.alloc, 0)) AS unallocated
      FROM credit_payments p LEFT JOIN (SELECT payment_id, sum(amount) AS alloc FROM credit_payment_allocations GROUP BY payment_id) a ON a.payment_id = p.id
      GROUP BY p.customer_id
    ), chain AS (
      SELECT customer_id, count(*) FILTER (WHERE balance_after <> running) AS broken FROM (
        SELECT customer_id, balance_after, sum(debit - credit) OVER (PARTITION BY customer_id ORDER BY at, id) AS running FROM credit_ledger
      ) x GROUP BY customer_id
    )
    SELECT c.customer_id, cu.name, c.balance, coalesce(led.ledger_sum, 0) AS ledger_sum, coalesce(last.balance_after, 0) AS last_balance,
           coalesce(bills.outstanding, 0) AS bills_outstanding, coalesce(adv.unallocated, 0) AS unallocated_payments,
           coalesce(chain.broken, 0) AS broken_chain
    FROM credit_accounts c JOIN customers cu ON cu.id = c.customer_id
    LEFT JOIN led ON led.customer_id = c.customer_id LEFT JOIN last ON last.customer_id = c.customer_id
    LEFT JOIN bills ON bills.customer_id = c.customer_id LEFT JOIN adv ON adv.customer_id = c.customer_id
    LEFT JOIN chain ON chain.customer_id = c.customer_id`;
  const mismatches = rows
    .map((r) => {
      const balance = BigInt(r.balance);
      const ledgerSum = BigInt(r.ledger_sum);
      const last = BigInt(r.last_balance);
      const billsNet = BigInt(r.bills_outstanding) - BigInt(r.unallocated_payments);
      const problems: string[] = [];
      if (balance !== ledgerSum) problems.push('balance_vs_ledger_sum');
      if (balance !== last) problems.push('balance_vs_last_entry');
      if (balance !== billsNet) problems.push('balance_vs_bills');
      if (Number(r.broken_chain) > 0) problems.push('running_balance_chain');
      return { customerId: r.customer_id, name: r.name, balance, ledgerSum, lastBalanceAfter: last, billsOutstanding: BigInt(r.bills_outstanding), unallocatedPayments: BigInt(r.unallocated_payments), problems };
    })
    .filter((r) => r.problems.length > 0);
  return { checkedAccounts: rows.length, ok: mismatches.length === 0, mismatches };
}

export async function reminderText(customerId: string) {
  const settings = await getSettings();
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw notFound('Customer');
  const snap = await creditSnapshot(prisma, customerId);
  if (!snap) throw notFound('Credit account');
  const sym = settings.locale.symbol;
  const overdueText = snap.overdueAmount > 0n ? `${rupees(snap.overdueAmount, sym)} is overdue (${snap.oldestOverdueDays} days). ` : '';
  const vars: Record<string, string> = {
    name: customer.name,
    shop: settings.shop.name,
    shopPhone: settings.shop.phone,
    balance: rupees(snap.balance, sym),
    overdue: rupees(snap.overdueAmount, sym),
    overdueText,
    dueDate: snap.nextDueDate ?? businessDate(new Date(), settings.locale.timezone),
    limit: rupees(snap.creditLimit, sym),
  };
  const text = settings.credit.reminderTemplate.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? `{${k}}`).replace(/\s+/g, ' ').trim();
  return { customerId, phone: customer.phone, text, variables: vars };
}

/** Nightly: cache account status (ok / due_soon / overdue / blocked). */
export async function refreshAccountStatuses() {
  const settings = await getSettings();
  const today = businessDate(new Date(), settings.locale.timezone);
  const [accounts, billsBy] = await Promise.all([allAccounts(), openBillsByCustomer()]);
  let changed = 0;
  for (const a of accounts) {
    const status = accountStatus(a, billsBy.get(a.customerId) ?? [], today, settings.credit.dueSoonDays);
    if (status !== a.status) {
      await prisma.creditAccount.update({ where: { customerId: a.customerId }, data: { status } });
      changed++;
    }
  }
  return { accounts: accounts.length, changed };
}

export async function ensureNoCreditOnWalkIn(customerId: string) {
  const c = await prisma.customer.findUnique({ where: { id: customerId } });
  if (c?.isWalkInDefault) throw conflict('Credit is never allowed for the walk-in customer');
}
