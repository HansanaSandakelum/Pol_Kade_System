import { del, download, get, getList, patch, post, upload } from './client';
import type { Aging, CreditAccountRow, CreditBill, CreditSnapshot, CreditSummary, Customer, Ledger, ListQuery, SaleListRow } from '@renderer/types/api';

/** One part of a credit payment. Card: only the last 4 digits are ever stored. */
export type CreditTender =
  | { method: 'cash'; amount: number }
  | { method: 'cheque'; amount: number; cheque: { number: string; bank: string; branch?: string; chequeDate: string; drawer?: string } }
  | { method: 'card'; amount: number; card: { cardType: 'visa' | 'mastercard' | 'amex' | 'other'; last4: string; holderName: string } }
  | { method: 'bank'; amount: number; bankTransfer: { bank: string; reference: string; transferDate: string; fromAccount?: string } };

export type CustomerInput =Partial<Pick<Customer, 'name' | 'phone' | 'email' | 'nic' | 'address' | 'groupId' | 'notes' | 'birthday'>>;

export const customersApi = {
  list: (q: ListQuery & { hasCredit?: boolean; groupId?: string; includeWalkIn?: boolean }) => getList<Customer>('/customers', q),
  get: (id: string) => get<Customer>(`/customers/${id}`),
  /** creditLimit: opening credit limit (cents); omitted → the shop default. */
  create: (b: CustomerInput & { creditLimit?: number }) => post<Customer>('/customers', b),
  update: (id: string, b: CustomerInput) => patch<Customer>(`/customers/${id}`, b),
  remove: (id: string) => del(`/customers/${id}`),
  quickCredit: (b: { name: string; phone: string; nic?: string; address?: string; limit?: number }) =>
    post<{ customer: Customer & { credit: CreditSnapshot | null }; existing: boolean }>('/customers/quick-credit', b),
  sales: (id: string, q: ListQuery) => getList<SaleListRow & { creditBill: unknown }>(`/customers/${id}/sales`, q),
  loyalty: (id: string) => get<{ id: string; name: string; loyaltyPoints: number; history: { id: string; points: number; type: string; at: string; note: string | null }[] }>(`/customers/${id}/loyalty`),
  importFile: (file: Blob, name: string, dryRun: boolean) => upload<{ dryRun: boolean; total: number; valid: number; errors: { row: number; message: string }[]; applied: boolean }>('/customers/import', file, name, { dryRun }),
  exportFile: (format: 'csv' | 'xlsx') => download('/customers/export', { format }),
};

export const creditApi = {
  summary: () => get<CreditSummary>('/credit/summary'),
  accounts: (q: ListQuery & { status?: string }) => getList<CreditAccountRow>('/credit/accounts', q),
  aging: () => get<Aging>('/credit/aging'),
  ledger: (customerId: string, from?: string, to?: string) => get<Ledger>(`/credit/accounts/${customerId}/ledger`, { from, to }),
  openBills: (customerId: string) => get<CreditBill[]>(`/credit/accounts/${customerId}/open-bills`),
  pay: (customerId: string, b: { tenders: CreditTender[]; sessionId?: string; note?: string; allocations?: { billId: string; amount: number }[] }, key: string) =>
    post<{ payment: { id: string; amount: number; allocations: { creditBillId: string; amount: number }[]; tenders: { method: CreditTender['method']; amount: number; reference: string | null }[] }; balance: number; credit: CreditSnapshot }>(
      `/credit/accounts/${customerId}/payments`,
      b,
      { headers: { 'Idempotency-Key': key } },
    ),
  adjust: (customerId: string, b: { type: 'debit' | 'credit' | 'write_off'; amount: number; reason: string; date?: string; billId?: string }) =>
    post<{ credit: CreditSnapshot }>(`/credit/accounts/${customerId}/adjustments`, b),
  updateLedgerEntry: (customerId: string, entryId: string, b: { amount?: number; date?: string; note?: string }) =>
    patch<{ ledgerEntry: unknown; credit: CreditSnapshot }>(`/credit/accounts/${customerId}/ledger/${entryId}`, b),
  removeLedgerEntries: (customerId: string, entryIds: string[], reason: string) =>
    del<{ credit: CreditSnapshot; deletedCount: number }>(`/credit/accounts/${customerId}/ledger`, { data: { entryIds, reason } }),
  update: (customerId: string, b: { creditLimit?: number; termDays?: number; blocked?: boolean; blockedReason?: string | null; enabled?: boolean }) =>
    patch<CreditSnapshot>(`/credit/accounts/${customerId}`, b),
  reminder: (customerId: string) => get<{ text: string; phone: string | null; variables: Record<string, string> }>(`/credit/accounts/${customerId}/reminder-text`),
};
