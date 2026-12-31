/** Shapes returned by the GrocerEase POS API (money = integer cents, qty = number). */
import type { Permission } from '@renderer/lib/permissions';

export type Money = number;
export type ID = string;

export interface ListMeta {
  page: number;
  pageSize: number;
  total: number;
  [k: string]: unknown;
}
export interface Paged<T> {
  items: T[];
  meta: ListMeta;
}
export interface ListQuery {
  page?: number;
  pageSize?: number;
  search?: string;
  sort?: string;
  [k: string]: string | number | boolean | undefined | null;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown> & { permission?: string; issues?: { path: string; message: string }[] };
}

// ── Auth ──
export interface User {
  id: ID;
  name: string;
  username: string;
  roleId: ID;
  outletId: ID | null;
  active: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  role?: { id: ID; name: string };
}
export interface Role {
  id: ID;
  name: string;
  isSystem: boolean;
  permissions: Permission[];
  _count?: { users: number };
}
export interface RegisterRef {
  id: ID;
  code: string;
  name: string;
  outletId: ID;
}
export interface LoginResult {
  token: string;
  user: { id: ID; name: string; username: string; outletId: ID | null; mustChangePassword: boolean };
  role: { id: ID; name: string };
  permissions: Permission[];
  register: RegisterRef | null;
}
export interface LoginTile {
  id: ID;
  name: string;
  initials: string;
  role: string;
}
export interface OverrideGrant {
  overrideToken: string;
  expiresAt: string;
  approvedBy: { id: ID; name: string };
  permission: string;
}

// ── Settings ──
export interface Settings {
  tax: { enabled: boolean; pricesIncludeTax: boolean };
  rounding: { enabled: boolean; nearestCents: number; cashOnly: boolean };
  credit: {
    enabled: boolean;
    defaultLimit: Money;
    termDays: number;
    requireNic: boolean;
    blockWhenOverdue: boolean;
    overdueGraceDays: number;
    dueSoonDays: number;
    allowAdvance: boolean;
    reminderTemplate: string;
  };
  loyalty: { enabled: boolean; spendPerPoint: Money; pointValue: Money; expiryDays: number };
  scaleBarcode: {
    enabled: boolean;
    prefixes: string[];
    pluStart: number;
    pluLength: number;
    valueStart: number;
    valueLength: number;
    valueType: 'weight' | 'price';
    weightDivisor: number;
    priceDivisor: number;
  };
  stock: { allowNegativeStock: boolean; expiringSoonDays: number };
  discounts: { cashierMaxPercent: number };
  cashVarianceAlertCents: Money;
  security: { idleLockMinutes: number };
  backup: { enabled: boolean; cron: string; keep: number; secondaryPath: string | null; afterLastSessionClose: boolean };
  shop: { name: string; address: string; phone: string; regNo: string; logoPath: string | null; receiptFooter: string };
  locale: { currency: string; symbol: string; timezone: string; language: 'en' | 'si' | 'ta' };
  targets: { dailySales: Money; monthlySales: Money };
  paymentMethods: { method: PaymentMethod; enabled: boolean; opensDrawer: boolean }[];
  receipt: { showLogo: boolean; showBarcode: boolean; showSavings: boolean; header: string; printCreditSlip: boolean; requireSignature: boolean };
  /** Cloud sync: minutes between automatic syncs. */
  sync?: { intervalMinutes: number };
}

export interface Health {
  status: 'ok' | 'degraded';
  db: 'ok' | 'down';
  version: string;
  time: string;
  maintenance: boolean;
  maintenanceReason: string | null;
  lastBackupAt: string | null;
  /** shop mode only: cloud sync summary (docs/SYNC.md). */
  sync?: { paired: boolean; lastSuccessAt: string | null; stale: boolean } | null;
  /** restore from the cloud: progress while running, then the result */
  restore?: RestoreProgress | null;
  warnings: string[];
}

/** Restore this PC from the cloud (reported by GET /health). */
export interface RestoreProgress {
  state: 'idle' | 'running' | 'done' | 'failed';
  step: string;
  table: string | null;
  rowsDone: number;
  rowsTotal: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  safetyBackup: string | null;
}

/** GET /sync/status — cloud sync of this PC. */
export interface SyncStatus {
  paired: boolean;
  cloudUrl: string | null;
  /** changes waiting to be sent */
  pending: number;
  oldestPendingAt: string | null;
  lastAttemptAt: string | null;
  /** everything that was waiting when this sync began reached the cloud */
  lastSuccessAt: string | null;
  lastError: string | null;
  pushedTotal: number;
  snapshotQueuedAt: string | null;
  /** paired, but nothing reached the cloud for 24 h */
  stale: boolean;
  agent: { running: boolean; nextRunAt: string | null; consecutiveFailures: number; lastErrorCode: string | null };
}

export interface SyncPushResult {
  batches: number;
  pushedOps: number;
  remaining: number;
  done: boolean;
}

// ── Catalog ──
export interface Barcode {
  id?: ID;
  code: string;
  packQty: number;
}
export interface Category {
  id: ID;
  parentId: ID | null;
  name: string;
  nameSi: string | null;
  nameTa: string | null;
  sort: number;
  creditAllowed: boolean;
  _count?: { products: number };
}
export interface Brand {
  id: ID;
  name: string;
}
export interface Unit {
  id: ID;
  code: string;
  name: string;
  decimals: number;
}
export interface TaxClass {
  id: ID;
  name: string;
  rateBp: number;
}
export interface CustomerGroup {
  id: ID;
  name: string;
  priceType: 'retail' | 'wholesale';
  discountBp: number;
}
export interface Product {
  id: ID;
  sku: string;
  name: string;
  nameSi: string | null;
  nameTa: string | null;
  categoryId: ID | null;
  brandId: ID | null;
  unitId: ID | null;
  soldByWeight: boolean;
  pluCode: string | null;
  costPrice: Money;
  sellingPrice: Money;
  mrp: Money | null;
  wholesalePrice: Money | null;
  taxClassId: ID | null;
  reorderLevel: number;
  reorderQty: number;
  trackStock: boolean;
  trackBatches: boolean;
  creditAllowed: boolean;
  imagePath: string | null;
  imageUrl: string | null;
  isFavourite: boolean;
  active: boolean;
  barcodes: Barcode[];
  category: { id: ID; name: string; creditAllowed: boolean } | null;
  brand: { id: ID; name: string } | null;
  unit: { id: ID; code: string; name: string; decimals: number } | null;
  taxClass: { id: ID; name: string; rateBp: number } | null;
  taxRateBp: number;
  effectiveCreditAllowed: boolean;
  stockOnHand: number | null;
  lowStock: boolean;
  batches?: StockBatch[];
  suppliers?: { supplierId: ID; supplier: { id: ID; name: string }; lastCost: Money | null }[];
  updatedAt: string;
}
export interface IndexProduct {
  id: ID;
  name: string;
  nameSi: string | null;
  nameTa: string | null;
  sku: string;
  pluCode: string | null;
  price: Money;
  wholesalePrice: Money | null;
  mrp: Money | null;
  unit: string | null;
  soldByWeight: boolean;
  categoryId: ID | null;
  isFavourite: boolean;
  trackStock: boolean;
  creditAllowed: boolean;
  taxRateBp: number;
  imageUrl: string | null;
  stockOnHand: number;
  active: boolean;
  barcodes: { code: string; packQty: number }[];
  updatedAt: string;
}
export interface LookupResult {
  product: Product;
  qty: number;
  barcode: string;
  source: 'barcode' | 'scale' | 'sku';
  linePrice?: Money;
  valueType?: 'weight' | 'price';
}
export interface Promotion {
  id: ID;
  name: string;
  type: 'percent' | 'amount' | 'buy_x_get_y' | 'multi_buy';
  value: number;
  valuePercent: number | null;
  buyQty: number | null;
  getQty: number | null;
  bundleQty: number | null;
  bundlePrice: Money | null;
  startsAt: string | null;
  endsAt: string | null;
  active: boolean;
  priority: number;
  productIds: ID[];
  categoryIds: ID[];
}

// ── Sessions ──
export interface RegisterSession {
  id: ID;
  registerId: ID;
  openedBy: ID;
  openedAt: string;
  businessDate: string;
  openingFloat: Money;
  openingDenoms: Record<string, number> | null;
  closedBy: ID | null;
  closedAt: string | null;
  expectedCash: Money | null;
  countedCash: Money | null;
  variance: Money | null;
  note: string | null;
  status: 'open' | 'closed';
  salesCount?: number;
  salesTotal?: Money;
  register?: { code: string; name: string };
}
export interface SessionReport {
  session: { id: ID; registerId: ID; registerCode: string; status: string; businessDate: string; openedAt: string; openedBy: ID; closedAt: string | null; closedBy: ID | null };
  sales: { count: number; total: Money; subtotal: Money; itemsSold: number; manualDiscounts: Money; promoDiscounts: Money; tax: Money; rounding: Money; firstReceiptNo: string | null; lastReceiptNo: string | null };
  payments: { method: string; count: number; amount: Money; tendered: Money; change: Money }[];
  voids: { count: number; amount: Money };
  returns: { count: number; amount: Money; byMethod: { method: string; count: number; amount: Money }[] };
  creditSales: Money;
  creditCollections: { method: string; count: number; amount: Money }[];
  cashMovements: { type: string; count: number; amount: Money }[];
  perCashier: { userId: ID; name: string; count: number; total: Money }[];
  cash: {
    openingFloat: Money;
    cashSalePayments: Money;
    changeGiven: Money;
    cashCreditCollections: Money;
    cashIn: Money;
    cashOut: Money;
    cashRefunds: Money;
    cashExpenses: Money;
    expected: Money;
    counted: Money | null;
    variance: Money | null;
  };
}

// ── Customers & credit ──
export type CreditStatus = 'ok' | 'due_soon' | 'overdue' | 'blocked';
export interface CreditSnapshot {
  enabled: boolean;
  creditLimit: Money;
  termDays: number;
  balance: Money;
  available: Money;
  blocked: boolean;
  blockedReason: string | null;
  status: CreditStatus;
  openBills: number;
  nextDueDate: string | null;
  overdueAmount: Money;
  oldestOverdueDays: number;
  billAmount?: Money | null;
  dueDate?: string | null;
}
export interface Customer {
  id: ID;
  name: string;
  phone: string | null;
  email: string | null;
  nic: string | null;
  address: string | null;
  groupId: ID | null;
  loyaltyPoints: number;
  notes: string | null;
  birthday: string | null;
  isWalkInDefault: boolean;
  createdAt: string;
  group?: { id: ID; name: string; priceType: string } | null;
  creditAccount?: { creditLimit: Money; balance: Money; blocked: boolean; status: CreditStatus; termDays: number; enabled: boolean; overdueAmount?: Money } | null;
  credit?: CreditSnapshot | null;
}
export interface CreditAccountRow {
  customerId: ID;
  name: string;
  phone: string | null;
  enabled: boolean;
  creditLimit: Money;
  balance: Money;
  available: Money;
  termDays: number;
  blocked: boolean;
  blockedReason: string | null;
  status: CreditStatus;
  openBills: number;
  nextDueDate: string | null;
  overdueAmount: Money;
  utilisationPct: number;
}
export interface CreditSummary {
  outstanding: Money;
  advances: Money;
  accounts: number;
  withBalance: number;
  overdueCount: number;
  overdueAmount: Money;
  dueSoonCount: number;
  blockedCount: number;
  nearLimitCount: number;
  collectionsToday: { amount: Money; count: number };
  newCreditToday: { amount: Money; count: number };
  topDebtors: CreditAccountRow[];
}
export interface LedgerEntry {
  id: ID;
  customerId: ID;
  at: string;
  type: 'sale' | 'payment' | 'return' | 'adjustment' | 'write_off';
  refType: string | null;
  refId: string | null;
  referenceNo: string | null;
  debit: Money;
  credit: Money;
  balanceAfter: Money;
  note: string | null;
}
export interface Ledger {
  customer: { id: ID; name: string; phone: string | null };
  openingBalance: Money;
  entries: LedgerEntry[];
  totals: { debit: Money; credit: Money };
  closingBalance: Money;
}
export interface CreditBill {
  id: ID;
  customerId: ID;
  saleId: ID | null;
  /** receipt number of the sale (kept even if the sales history was deleted) */
  receiptNo?: string | null;
  amount: Money;
  paidAmount: Money;
  returnedAmount: Money;
  writtenOff: Money;
  dueDate: string;
  status: 'open' | 'partial' | 'paid' | 'written_off' | 'voided';
  createdAt: string;
  outstanding: Money;
  daysPastDue: number;
  overdue: boolean;
  sale: { receiptNo: string; businessDate: string; total: Money } | null;
}
export interface Aging {
  asOf: string;
  rows: { customerId: ID; name: string; phone: string | null; current: Money; d1_30: Money; d31_60: Money; d61_90: Money; d90plus: Money; total: Money }[];
  totals: { current: Money; d1_30: Money; d31_60: Money; d61_90: Money; d90plus: Money; total: Money };
}

// ── Sales ──
export type PaymentMethod = 'cash' | 'card' | 'credit' | 'qr' | 'bank' | 'gift_card' | 'store_credit' | 'loyalty';
export type Discount = { type: 'percent'; value: number } | { type: 'amount'; value: Money };
export interface SaleLineInput {
  productId?: ID;
  misc?: { name: string; price: Money };
  qty: number;
  barcode?: string;
  unitPrice?: Money;
  linePrice?: Money;
  discount?: Discount;
  note?: string;
}
export interface PaymentInput {
  method: PaymentMethod;
  amount: Money;
  tendered?: Money;
  reference?: string;
  giftCardCode?: string;
}
export interface QuoteLine {
  key: number;
  productId: ID | null;
  name: string;
  qty: number;
  originalPrice: Money;
  unitPrice: Money;
  priceOverridden: boolean;
  gross: Money;
  promoDiscount: Money;
  promotionId: ID | null;
  lineDiscount: Money;
  cartDiscountAlloc: Money;
  net: Money;
  taxRateBp: number;
  taxAmount: Money;
  lineTotal: Money;
  creditAllowed: boolean;
}
export interface Quote {
  subtotal: Money;
  promoDiscountTotal: Money;
  lineDiscountTotal: Money;
  cartDiscountTotal: Money;
  taxTotal: Money;
  rounding: Money;
  total: Money;
  creditAllowedTotal: Money;
  lines: QuoteLine[];
  maxManualDiscountPct: number;
  requiredPermissions: string[];
  missingPermissions: string[];
  customer: { id: ID; name: string; isWalkIn: boolean; credit: CreditSnapshot | null } | null;
}
export interface SaleLine {
  id: ID;
  lineNo: number;
  productId: ID | null;
  nameSnapshot: string;
  barcodeScanned: string | null;
  qty: number;
  unitPrice: Money;
  originalPrice: Money;
  lineDiscount: Money;
  cartDiscountAlloc: Money;
  promoDiscount: Money;
  taxRateBp: number;
  taxAmount: Money;
  lineTotal: Money;
  returnedQty: number;
  note: string | null;
}
export interface SalePayment {
  id: ID;
  method: PaymentMethod;
  amount: Money;
  tendered: Money | null;
  change: Money;
  reference: string | null;
}
export interface ReturnRecord {
  id: ID;
  saleId: ID;
  receiptNo: string;
  reason: string;
  refundMethod: string;
  refundTotal: Money;
  restock: boolean;
  createdAt: string;
  refundBreakdown: { method: string; amount: Money; giftCardCode?: string }[] | null;
  lines: { id: ID; saleLineId: ID; qty: number; refundAmount: Money }[];
  sale?: { receiptNo: string };
}
export interface Sale {
  id: ID;
  clientSaleId: string;
  receiptNo: string;
  outletId: ID;
  registerId: ID;
  sessionId: ID;
  businessDate: string;
  cashierId: ID;
  customerId: ID | null;
  subtotal: Money;
  lineDiscountTotal: Money;
  cartDiscountTotal: Money;
  promoDiscountTotal: Money;
  taxTotal: Money;
  rounding: Money;
  total: Money;
  costTotal: Money;
  paidTotal: Money;
  changeGiven: Money;
  itemCount: number;
  loyaltyEarned: number;
  status: 'completed' | 'voided' | 'partially_returned' | 'returned';
  voidReason: string | null;
  note: string | null;
  createdAt: string;
  lines: SaleLine[];
  payments: SalePayment[];
  customer: (Pick<Customer, 'id' | 'name' | 'phone' | 'isWalkInDefault' | 'loyaltyPoints'> & { credit: CreditSnapshot | null }) | null;
  creditBill: { id: ID; amount: Money; dueDate: string; status: string } | null;
  returns: ReturnRecord[];
  cashier: { id: ID; name: string } | null;
  register: { id: ID; code: string; name: string } | null;
  outlet: { id: ID; code: string; name: string; address: string | null; phone: string | null } | null;
}
export interface SaleListRow {
  id: ID;
  receiptNo: string;
  businessDate: string;
  createdAt: string;
  total: Money;
  status: Sale['status'];
  cashierId: ID;
  itemCount: number;
  customer: { id: ID; name: string; phone: string | null } | null;
  payments: { method: PaymentMethod; amount: Money; change: Money }[];
}
export interface HeldBill {
  id: ID;
  registerId: ID;
  userId: ID;
  label: string | null;
  customerId: ID | null;
  payload: Record<string, unknown>;
  createdAt: string;
}
export interface GiftCard {
  id: ID;
  code: string;
  initialValue: Money;
  balance: Money;
  expiresAt: string | null;
  active: boolean;
  isStoreCredit: boolean;
  customerId: ID | null;
  createdAt: string;
  expired?: boolean;
  usable?: boolean;
  transactions?: { id: ID; amount: Money; balanceAfter: Money; refType: string | null; at: string }[];
}

// ── Inventory & purchasing ──
export interface StockRow {
  productId: ID;
  sku: string;
  name: string;
  category: string | null;
  unit: string | null;
  reorderLevel: number;
  reorderQty: number;
  costPrice: Money;
  sellingPrice: Money;
  qty: number;
  trackStock: boolean;
  trackBatches: boolean;
  lowStock: boolean;
  valueAtCost: Money;
  valueAtRetail: Money;
}
export interface StockBatch {
  id: ID;
  productId: ID;
  outletId: ID;
  batchNo: string | null;
  expiryDate: string | null;
  unitCost: Money;
  qtyReceived: number;
  qtyRemaining: number;
  createdAt: string;
  product?: { id: ID; name: string; sku: string } | null;
}
export interface StockMovement {
  id: ID;
  productId: ID;
  batchId: ID | null;
  type: string;
  qty: number;
  unitCost: Money;
  balanceAfter: number;
  refType: string | null;
  refId: string | null;
  at: string;
  product?: { id: ID; name: string; sku: string } | null;
}
export interface StockAdjustment {
  id: ID;
  reason: string;
  note: string | null;
  valueTotal: Money;
  createdAt: string;
  lines: { id: ID; productId: ID; qty: number; unitCost: Money; value: Money }[];
}
export interface StockTake {
  id: ID;
  status: 'counting' | 'submitted' | 'approved' | 'cancelled';
  note: string | null;
  createdAt: string;
  approvedAt: string | null;
  _count?: { lines: number };
  lines: { id: ID; productId: ID; systemQty: number; countedQty: number | null; variance: number | null; varianceValue: Money | null; product?: { id: ID; name: string; sku: string; costPrice: Money } | null }[];
}
export interface StockTransfer {
  id: ID;
  transferNo: string;
  fromOutletId: ID;
  toOutletId: ID;
  status: 'draft' | 'dispatched' | 'received' | 'cancelled';
  note: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  receivedAt: string | null;
  lines: { id: ID; productId: ID; qty: number }[];
}
export interface Supplier {
  id: ID;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  paymentTermDays: number;
  balance: Money;
}
export interface PurchaseOrder {
  id: ID;
  poNo: string;
  supplierId: ID;
  status: 'draft' | 'ordered' | 'dispatched' | 'partially_received' | 'received' | 'cancelled';
  expectedDate: string | null;
  notes: string | null;
  total: Money;
  createdAt: string;
  supplier?: { id: ID; name: string; phone?: string | null } | null;
  lines: { id: ID; productId: ID; qtyOrdered: number; qtyReceived: number; unitCost: Money; product?: { id: ID; name: string; sku: string } | null }[];
}
export interface Grn {
  id: ID;
  grnNo: string;
  supplierId: ID;
  poId: ID | null;
  poNo?: string | null;
  invoiceNo: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  subtotal: Money;
  discount: Money;
  total: Money;
  paidAmount: Money;
  returnedAmount: Money;
  status: 'unpaid' | 'partial' | 'paid';
  createdAt: string;
  supplier?: { id: ID; name: string } | null;
  lines?: { id: ID; productId: ID; qty: number; freeQty: number; unitCost: Money; lineTotal: Money; batchNo: string | null; expiryDate: string | null; product?: { id: ID; name: string; sku: string } | null }[];
}
export interface SupplierLedger {
  supplier: Supplier;
  balance: Money;
  entries: { id: ID; at: string; type: string; referenceNo: string | null; debit: Money; credit: Money; balanceAfter: Money; note: string | null }[];
  openGrns: (Grn & { outstanding: Money })[];
}
export interface ExpenseCategory {
  id: ID;
  name: string;
}
export interface Expense {
  id: ID;
  categoryId: ID;
  amount: Money;
  method: string;
  paidFromSessionId: ID | null;
  note: string | null;
  businessDate: string;
  createdAt: string;
  category: ExpenseCategory;
}
export interface Outlet {
  id: ID;
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  timezone: string;
}
export interface Register {
  id: ID;
  outletId: ID;
  code: string;
  name: string;
  receiptPrinterHint: string | null;
  active: boolean;
}
export interface AuditRow {
  id: ID;
  at: string;
  userId: ID | null;
  userName: string | null;
  overrideByUserId: ID | null;
  overrideByName: string | null;
  action: string;
  entity: string | null;
  entityId: string | null;
  reason: string | null;
  before: unknown;
  after: unknown;
}
export interface BackupList {
  directory: string;
  files: { fileName: string; sizeBytes: number; modifiedAt: string }[];
  logs: { id: ID; fileName: string; sizeBytes: number | null; startedAt: string; finishedAt: string | null; status: string; error: string | null; type: string }[];
  lastSuccessAt: string | null;
}
