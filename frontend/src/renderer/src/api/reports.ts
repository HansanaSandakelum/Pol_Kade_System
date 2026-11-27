import { download, get } from './client';

export type Period = 'today' | 'week' | 'month';

export interface DashboardData {
  period: Period;
  from: string;
  to: string;
  totalSales: number;
  comparePrevious: { from: string; to: string; totalSales: number; deltaPct: number };
  deltaAmount: number;
  avgSaleValue: number;
  avgItemsPerSale: number;
  transactions: number;
  grossProfit: number;
  salesSeries: { date: string; total: number }[];
  targets: { target: number; achieved: number; pct: number };
  pendingTransfers: { id: string; transferNo: string; fromOutletId: string; toOutletId: string; dispatchedAt: string | null }[];
  dispatchedPOs: { id: string; poNo: string; status: string; total: number; expectedDate: string | null }[];
  lowStock: { id: string; name: string; sku: string; qty: number; reorderLevel: number }[];
  expiringSoon: { id: string; productId: string; name: string; batchNo: string | null; expiryDate: string; qty: number }[];
  credit: { outstanding: number; overdueCount: number; overdueAmount: number };
  topProducts: { productId: string; name: string; qty: number; revenue: number }[];
}

export interface SalesReport {
  type: string;
  measure: string;
  from: string;
  to: string;
  groupBy: string;
  columns: string[];
  rows: { key: string; label: string; sku?: string; imageUrl?: string; buckets: Record<string, number>; revenue: number; cogs: number; grossProfit: number; marginPct: number; tax: number; qty: number; transactions: number }[];
  totals: { revenue: number; cogs: number; grossProfit: number; marginPct: number; tax: number; qty: number; transactions: number };
  compareTotals?: { revenue: number; cogs: number; grossProfit: number; marginPct: number; tax: number; qty: number; transactions: number; from: string; to: string };
}

export const reportsApi = {
  dashboard: (period: Period) => get<DashboardData>('/reports/dashboard', { period }),
  sales: (q: Record<string, string | number | undefined>) => get<SalesReport>('/reports/sales', q),
  /** any report as JSON (inventory, payments, credit, register-closures, gift-cards, tax, profit-loss) */
  generic: <T = Record<string, unknown>>(name: string, q: Record<string, string | number | undefined>) => get<T>(`/reports/${name}`, q),
  export: (name: string, q: Record<string, string | number | undefined>, format: 'csv' | 'xlsx') => download(`/reports/${name}`, { ...q, export: format }),
};
