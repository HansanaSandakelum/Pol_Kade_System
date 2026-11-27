/** Pure credit math: bill outstanding, FIFO allocation, aging buckets and account status. */
import { daysBetween } from './dates';
import { minBig } from './money';

export interface BillLike {
  id: string;
  amount: bigint;
  paidAmount: bigint;
  returnedAmount: bigint;
  writtenOff: bigint;
  dueDate: string; // YYYY-MM-DD
  createdAt: Date;
  status: string;
}

export const outstanding = (b: Pick<BillLike, 'amount' | 'paidAmount' | 'returnedAmount' | 'writtenOff'>) =>
  b.amount - b.paidAmount - b.returnedAmount - b.writtenOff;

export function billStatus(b: Pick<BillLike, 'amount' | 'paidAmount' | 'returnedAmount' | 'writtenOff'>): 'open' | 'partial' | 'paid' | 'written_off' {
  const out = outstanding(b);
  if (out <= 0n) return b.writtenOff > 0n && b.paidAmount + b.returnedAmount < b.amount ? 'written_off' : 'paid';
  if (b.paidAmount + b.returnedAmount + b.writtenOff > 0n) return 'partial';
  return 'open';
}

/** FIFO by due date, then creation time, over open/partial bills. */
export function fifoAllocate(bills: BillLike[], amount: bigint): { allocations: { billId: string; amount: bigint }[]; unallocated: bigint } {
  const open = bills
    .filter((b) => (b.status === 'open' || b.status === 'partial') && outstanding(b) > 0n)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.createdAt.getTime() - b.createdAt.getTime());
  let left = amount;
  const allocations: { billId: string; amount: bigint }[] = [];
  for (const b of open) {
    if (left <= 0n) break;
    const take = minBig(left, outstanding(b));
    allocations.push({ billId: b.id, amount: take });
    left -= take;
  }
  return { allocations, unallocated: left };
}

export interface AgingBuckets {
  current: bigint;
  d1_30: bigint;
  d31_60: bigint;
  d61_90: bigint;
  d90plus: bigint;
  total: bigint;
}

export function agingBuckets(bills: Pick<BillLike, 'amount' | 'paidAmount' | 'returnedAmount' | 'writtenOff' | 'dueDate'>[], today: string): AgingBuckets {
  const r: AgingBuckets = { current: 0n, d1_30: 0n, d31_60: 0n, d61_90: 0n, d90plus: 0n, total: 0n };
  for (const b of bills) {
    const out = outstanding(b);
    if (out <= 0n) continue;
    const past = daysBetween(b.dueDate, today);
    if (past <= 0) r.current += out;
    else if (past <= 30) r.d1_30 += out;
    else if (past <= 60) r.d31_60 += out;
    else if (past <= 90) r.d61_90 += out;
    else r.d90plus += out;
    r.total += out;
  }
  return r;
}

export type AccountStatus = 'blocked' | 'overdue' | 'due_soon' | 'ok';

/** blocked > overdue (any open bill past due) > due_soon (due within N days) > ok */
export function accountStatus(
  account: { blocked: boolean },
  openBills: Pick<BillLike, 'amount' | 'paidAmount' | 'returnedAmount' | 'writtenOff' | 'dueDate'>[],
  today: string,
  dueSoonDays: number,
): AccountStatus {
  if (account.blocked) return 'blocked';
  const live = openBills.filter((b) => outstanding(b) > 0n);
  if (live.some((b) => b.dueDate < today)) return 'overdue';
  if (live.some((b) => daysBetween(today, b.dueDate) <= dueSoonDays)) return 'due_soon';
  return 'ok';
}
