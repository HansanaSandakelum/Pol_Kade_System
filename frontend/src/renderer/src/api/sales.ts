import { del, get, getList, post, postFull } from './client';
import type { Discount, HeldBill, ListQuery, PaymentInput, Quote, ReturnRecord, Sale, SaleLineInput, SaleListRow } from '@renderer/types/api';

export interface CreateSaleBody {
  clientSaleId: string;
  sessionId: string;
  customerId?: string | null;
  lines: SaleLineInput[];
  cartDiscount?: Discount | null;
  payments: PaymentInput[];
  total: number;
  note?: string;
}

export const salesApi = {
  quote: (b: { customerId?: string | null; lines: SaleLineInput[]; cartDiscount?: Discount | null; paymentMethods?: string[] }) =>
    post<Quote>('/sales/quote', b, { skipOverride: true }),
  create: async (b: CreateSaleBody) => {
    const r = await postFull<Sale>('/sales', b);
    return { sale: r.data, duplicate: r.meta.duplicate === true };
  },
  list: (q: ListQuery & { from?: string; to?: string; sessionId?: string; customerId?: string; cashierId?: string; status?: string }) => getList<SaleListRow>('/sales', q),
  get: (id: string) => get<Sale>(`/sales/${id}`),
  byReceipt: (receiptNo: string) => get<Sale>(`/sales/by-receipt/${encodeURIComponent(receiptNo)}`),
  void: (id: string, reason: string) => post<Sale>(`/sales/${id}/void`, { reason }),
  createReturn: (
    id: string,
    b: { lines: { saleLineId: string; qty: number }[]; reason: string; restock: boolean; refundMethod: string; excessMethod?: string; sessionId?: string },
    idempotencyKey: string,
  ) => post<{ return: ReturnRecord; sale: Sale }>(`/sales/${id}/returns`, b, { headers: { 'Idempotency-Key': idempotencyKey } }),
  returns: (q: ListQuery & { from?: string; to?: string }) => getList<ReturnRecord>('/sales/returns', q),
};

export const heldBillsApi = {
  list: () => get<HeldBill[]>('/held-bills'),
  create: (b: { label?: string; customerId?: string | null; payload: Record<string, unknown> }) => post<HeldBill>('/held-bills', b),
  remove: (id: string) => del(`/held-bills/${id}`),
};
