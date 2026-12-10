import { del, download, get, getList, patch, post, upload } from './client';
import type {
  AuditRow,
  BackupList,
  Expense,
  Grn,
  ListQuery,
  PurchaseOrder,
  Role,
  Settings,
  StockAdjustment,
  StockBatch,
  StockMovement,
  StockRow,
  StockTake,
  StockTransfer,
  Supplier,
  SupplierLedger,
  User,
} from '@renderer/types/api';

export const inventoryApi = {
  stock: (q: ListQuery & { categoryId?: string; lowStock?: boolean }) => getList<StockRow>('/inventory/stock', q),
  movements: (q: ListQuery & { productId?: string; type?: string; from?: string; to?: string }) => getList<StockMovement>('/inventory/movements', q),
  batches: (q: ListQuery & { productId?: string; expiringWithinDays?: number }) => getList<StockBatch>('/inventory/batches', q),
  adjust: (b: { reason: string; note?: string; lines: { productId: string; qty: number; batchId?: string }[] }) => post<StockAdjustment>('/inventory/adjustments', b),
  adjustments: (q: ListQuery) => getList<StockAdjustment>('/inventory/adjustments', q),
  startTake: (b: { categoryIds?: string[]; productIds?: string[]; note?: string }) => post<StockTake>('/inventory/stock-takes', b),
  takes: () => get<StockTake[]>('/inventory/stock-takes'),
  take: (id: string) => get<StockTake>(`/inventory/stock-takes/${id}`),
  count: (id: string, b: { counts: { productId: string; countedQty: number | null }[]; submit?: boolean; cancel?: boolean }) => patch<StockTake>(`/inventory/stock-takes/${id}`, b),
  approveTake: (id: string) => post<StockTake & { varianceValue: number }>(`/inventory/stock-takes/${id}/approve`),
  transfers: (status?: string) => get<StockTransfer[]>('/inventory/transfers', { status }),
  createTransfer: (b: { toOutletId: string; note?: string; lines: { productId: string; qty: number }[] }) => post<StockTransfer>('/inventory/transfers', b),
  dispatch: (id: string) => post<StockTransfer>(`/inventory/transfers/${id}/dispatch`),
  receive: (id: string) => post<StockTransfer>(`/inventory/transfers/${id}/receive`),
};

export const purchasesApi = {
  suppliers: (q: ListQuery) => getList<Supplier>('/suppliers', q),
  supplier: (id: string) => get<Supplier>(`/suppliers/${id}`),
  createSupplier: (b: Partial<Supplier>) => post<Supplier>('/suppliers', b),
  updateSupplier: (id: string, b: Partial<Supplier>) => patch<Supplier>(`/suppliers/${id}`, b),
  supplierLedger: (id: string) => get<SupplierLedger>(`/suppliers/${id}/ledger`),
  paySupplier: (id: string, b: { amount: number; method: string; reference?: string; note?: string; sessionId?: string }, key: string) =>
    post(`/suppliers/${id}/payments`, b, { headers: { 'Idempotency-Key': key } }),
  pos: (q: ListQuery & { status?: string; supplierId?: string }) => getList<PurchaseOrder>('/purchase-orders', q),
  po: (id: string) => get<PurchaseOrder>(`/purchase-orders/${id}`),
  createPo: (b: { supplierId: string; expectedDate?: string; notes?: string; lines: { productId: string; qtyOrdered: number; unitCost: number }[] }) => post<PurchaseOrder>('/purchase-orders', b),
  updatePo: (id: string, b: { expectedDate?: string | null; notes?: string | null; lines?: { productId: string; qtyOrdered: number; unitCost: number }[] }) => patch<PurchaseOrder>(`/purchase-orders/${id}`, b),
  poStatus: (id: string, status: string) => post<PurchaseOrder>(`/purchase-orders/${id}/status`, { status }),
  deletePo: (id: string) => del(`/purchase-orders/${id}`),
  suggest: () =>
    get<{ count: number; groups: { supplierId: string | null; supplierName: string | null; items: { productId: string; sku: string; name: string; qty: number; reorderLevel: number; suggestedQty: number; unitCost: number }[] }[] }>('/purchase-orders/suggest'),
  grns: (q: ListQuery & { supplierId?: string; status?: string }) => getList<Grn>('/grns', q),
  grn: (id: string) => get<Grn>(`/grns/${id}`),
  payGrn: (id: string, b: { payments: { amount: number; method: 'cash' | 'card' | 'cheque' | 'bank'; reference?: string; note?: string }[]; sessionId?: string }, key: string) =>
    post(`/grns/${id}/payments`, b, { headers: { 'Idempotency-Key': key } }),
  createGrn: (
    b: {
      supplierId: string;
      poId?: string;
      invoiceNo?: string;
      invoiceDate?: string;
      discount?: number;
      paidAmount?: number;
      paymentMethod?: string;
      payments?: { amount: number; method: 'cash' | 'card' | 'cheque' | 'bank' | 'qr'; reference?: string; note?: string }[];
      sessionId?: string;
      lines: { productId: string; qty: number; freeQty?: number; unitCost: number; batchNo?: string; expiryDate?: string; reorderLevel?: number; newSellingPrice?: number }[];
    },
    key: string,
  ) => post<Grn>('/grns', b, { headers: { 'Idempotency-Key': key } }),
  supplierReturn: (b: { supplierId: string; grnId?: string; reason: string; lines: { productId: string; qty: number; unitCost?: number }[] }) => post('/supplier-returns', b),
  supplierReturns: (q: ListQuery) => getList<{ id: string; returnNo: string; supplierId: string; total: number; reason: string; createdAt: string }>('/supplier-returns', q),
};

export const expensesApi = {
  list: (q: ListQuery & { from?: string; to?: string; categoryId?: string }) => getList<Expense>('/expenses', q),
  create: (b: { categoryId: string; amount: number; method: string; paidFromSessionId?: string | null; note?: string; businessDate?: string }) => post<Expense>('/expenses', b),
  remove: (id: string) => del(`/expenses/${id}`),
};

export const settingsApi = {
  get: () => get<Settings>('/settings'),
  update: (patchBody: Partial<Record<keyof Settings, unknown>>) => patch<Settings>('/settings', patchBody),
};

export const usersApi = {
  list: (q: ListQuery) => getList<User>('/users', q),
  create: (b: { name: string; username: string; password: string; pin?: string; roleId: string }) => post<User>('/users', b),
  update: (id: string, b: Partial<{ name: string; username: string; password: string; pin: string; roleId: string; active: boolean }>) => patch<User>(`/users/${id}`, b),
  remove: (id: string) => del(`/users/${id}`),
  roles: () => get<Role[]>('/roles'),
  createRole: (b: { name: string; permissions: string[] }) => post<Role>('/roles', b),
  updateRole: (id: string, b: { name?: string; permissions?: string[] }) => patch<Role>(`/roles/${id}`, b),
  deleteRole: (id: string) => del(`/roles/${id}`),
};

export const backupApi = {
  run: () => post<{ fileName: string; sizeBytes: number; status: string }>('/backup', {}, { timeout: 600_000 }),
  list: () => get<BackupList>('/backup/list'),
  download: (file: string) => download(`/backup/${encodeURIComponent(file)}`),
  restoreFile: (fileName: string) => post<{ restored: string; preRestoreBackup: string }>('/backup/restore', { fileName }, { timeout: 1_800_000 }),
  restoreUpload: (file: Blob, name: string) => upload<{ restored: string; preRestoreBackup: string }>('/backup/restore', file, name),
};

export const auditApi = {
  list: (q: ListQuery & { userId?: string; action?: string; from?: string; to?: string }) => getList<AuditRow>('/reports/audit-log', q),
};
