/** Reports — raw SQL, filtered by business_date in the shop timezone, net of returns, voids excluded. */
import { Prisma } from '@prisma/client';
import { prisma } from '../../db/prisma';
import { addDays, businessDate, businessRange, daysBetween, startOfMonth, startOfWeek } from '../../lib/dates';
import { getSettings } from '../settings/service';
import * as credit from '../credit/service';

const N = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const pct = (num: number, den: number) => (den === 0 ? 0 : Math.round((num / den) * 10000) / 100);

export async function today() {
  const s = await getSettings();
  return businessDate(new Date(), s.locale.timezone);
}

export async function defaultRange(from?: string, to?: string) {
  const t = await today();
  return { from: from ?? to ?? t, to: to ?? from ?? t };
}

function previousRange(from: string, to: string, mode: 'previous_period' | 'last_year') {
  if (mode === 'last_year') {
    const shift = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`.replace(/-02-29$/, '-02-28');
    return { from: shift(from), to: shift(to) };
  }
  const len = daysBetween(from, to) + 1;
  return { from: addDays(from, -len), to: addDays(from, -1) };
}

// ── Net sales facts (sale lines minus return lines) ──

const DIMENSIONS = {
  product: { key: Prisma.raw('f.product_id::text'), label: Prisma.raw("coalesce(p.name, f.name_snapshot)") },
  category: { key: Prisma.raw('coalesce(p.category_id::text, \'none\')'), label: Prisma.raw("coalesce(c.name, 'Uncategorised')") },
  brand: { key: Prisma.raw('coalesce(p.brand_id::text, \'none\')'), label: Prisma.raw("coalesce(b.name, 'No brand')") },
  supplier: { key: Prisma.raw('coalesce(ps.supplier_id::text, \'none\')'), label: Prisma.raw("coalesce(sup.name, 'No supplier')") },
  cashier: { key: Prisma.raw('f.cashier_id::text'), label: Prisma.raw('u.name') },
  customer: { key: Prisma.raw('coalesce(f.customer_id::text, \'none\')'), label: Prisma.raw("coalesce(cu.name, 'Walk-in')") },
  hour: { key: Prisma.raw("lpad(f.hour::text, 2, '0')"), label: Prisma.raw("lpad(f.hour::text, 2, '0') || ':00'") },
  weekday: { key: Prisma.raw('f.isodow::text'), label: Prisma.raw("(ARRAY['Mon','Tue','Wed','Thu','Fri','Sat','Sun'])[f.isodow]") },
} as const;
export type SalesReportType = keyof typeof DIMENSIONS;

const BUCKETS = {
  day: Prisma.raw("to_char(f.business_date, 'YYYY-MM-DD')"),
  week: Prisma.raw("to_char(date_trunc('week', f.business_date), 'YYYY-MM-DD')"),
  month: Prisma.raw("to_char(f.business_date, 'YYYY-MM')"),
};

export interface SalesFilters {
  categoryId?: string;
  brandId?: string;
  supplierId?: string;
  cashierId?: string;
  customerId?: string;
  productId?: string;
}

function factsSql(from: string, to: string, tz: string, f: SalesFilters) {
  const filters: Prisma.Sql[] = [];
  if (f.categoryId) filters.push(Prisma.sql`p.category_id = ${f.categoryId}::uuid`);
  if (f.brandId) filters.push(Prisma.sql`p.brand_id = ${f.brandId}::uuid`);
  if (f.supplierId) filters.push(Prisma.sql`ps.supplier_id = ${f.supplierId}::uuid`);
  if (f.cashierId) filters.push(Prisma.sql`f.cashier_id = ${f.cashierId}::uuid`);
  if (f.customerId) filters.push(Prisma.sql`f.customer_id = ${f.customerId}::uuid`);
  if (f.productId) filters.push(Prisma.sql`f.product_id = ${f.productId}::uuid`);
  const where = filters.length ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}` : Prisma.empty;
  return Prisma.sql`
    WITH f AS (
      SELECT s.business_date, s.cashier_id, s.customer_id, s.id AS sale_id, l.product_id, l.name_snapshot,
             extract(hour FROM s.created_at AT TIME ZONE ${tz})::int AS hour, extract(isodow FROM s.business_date)::int AS isodow,
             l.qty, (l.line_total - l.tax_amount) AS revenue, l.tax_amount AS tax, l.cost_total AS cogs, 1 AS is_sale
      FROM sales s JOIN sale_lines l ON l.sale_id = s.id
      WHERE s.status <> 'voided' AND s.business_date BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT r.business_date, s.cashier_id, s.customer_id, NULL, l.product_id, l.name_snapshot,
             extract(hour FROM r.created_at AT TIME ZONE ${tz})::int, extract(isodow FROM r.business_date)::int,
             -rl.qty, -(rl.refund_amount - rl.tax_amount), -rl.tax_amount, -rl.cost_amount, 0
      FROM returns r JOIN return_lines rl ON rl.return_id = r.id JOIN sale_lines l ON l.id = rl.sale_line_id JOIN sales s ON s.id = r.sale_id
      WHERE r.business_date BETWEEN ${from}::date AND ${to}::date
    ), ff AS (
      SELECT f.*, p.category_id, p.brand_id FROM f
      LEFT JOIN products p ON p.id = f.product_id
      LEFT JOIN LATERAL (SELECT supplier_id FROM product_suppliers WHERE product_id = f.product_id ORDER BY supplier_id LIMIT 1) ps ON true
      ${where}
    )`;
}

const measureExpr = {
  revenue: Prisma.raw('sum(f.revenue)'),
  qty: Prisma.raw('sum(f.qty)'),
  gross_profit: Prisma.raw('sum(f.revenue - f.cogs)'),
  margin: Prisma.raw('CASE WHEN sum(f.revenue) = 0 THEN 0 ELSE round(sum(f.revenue - f.cogs) * 100.0 / sum(f.revenue), 2) END'),
  transactions: Prisma.raw('count(DISTINCT f.sale_id)'),
};
export type Measure = keyof typeof measureExpr;

async function salesTotals(from: string, to: string, tz: string, filters: SalesFilters) {
  const [t] = await prisma.$queryRaw<any[]>`
    ${factsSql(from, to, tz, filters)}
    SELECT coalesce(sum(f.revenue),0) AS revenue, coalesce(sum(f.cogs),0) AS cogs, coalesce(sum(f.tax),0) AS tax,
           coalesce(sum(f.qty),0) AS qty, count(DISTINCT f.sale_id) AS transactions
    FROM ff f`;
  const revenue = N(t.revenue);
  const cogs = N(t.cogs);
  return { revenue, cogs, grossProfit: revenue - cogs, marginPct: pct(revenue - cogs, revenue), tax: N(t.tax), qty: N(t.qty), transactions: N(t.transactions) };
}

export async function salesReport(q: { type: SalesReportType; measure: Measure; from?: string; to?: string; groupBy: 'day' | 'week' | 'month'; compare: 'none' | 'previous_period' | 'last_year'; limit?: number } & SalesFilters) {
  const settings = await getSettings();
  const tz = settings.locale.timezone;
  const { from, to } = await defaultRange(q.from, q.to);
  const dim = DIMENSIONS[q.type];
  const bucket = BUCKETS[q.groupBy];
  const base = factsSql(from, to, tz, q);
  const joins = Prisma.sql`
    FROM ff f
    LEFT JOIN products p ON p.id = f.product_id
    LEFT JOIN categories c ON c.id = f.category_id
    LEFT JOIN brands b ON b.id = f.brand_id
    LEFT JOIN LATERAL (SELECT supplier_id FROM product_suppliers WHERE product_id = f.product_id ORDER BY supplier_id LIMIT 1) ps ON true
    LEFT JOIN suppliers sup ON sup.id = ps.supplier_id
    LEFT JOIN users u ON u.id = f.cashier_id
    LEFT JOIN customers cu ON cu.id = f.customer_id`;

  const rows = await prisma.$queryRaw<any[]>`
    ${base}
    SELECT ${dim.key} AS key, min(${dim.label}) AS label, min(p.sku) AS sku, min(p.image_path) AS image_path,
           sum(f.revenue) AS revenue, sum(f.cogs) AS cogs, sum(f.tax) AS tax, sum(f.qty) AS qty, count(DISTINCT f.sale_id) AS transactions
    ${joins}
    GROUP BY 1 ORDER BY ${q.measure === 'qty' ? Prisma.raw('sum(f.qty)') : q.measure === 'transactions' ? Prisma.raw('count(DISTINCT f.sale_id)') : Prisma.raw('sum(f.revenue)')} DESC
    LIMIT ${q.limit ?? 500}`;
  const bucketRows = await prisma.$queryRaw<any[]>`
    ${base}
    SELECT ${dim.key} AS key, ${bucket} AS bucket, ${measureExpr[q.measure]} AS value
    ${joins}
    GROUP BY 1, 2 ORDER BY 2`;
  const columns = Array.from(new Set(bucketRows.map((r) => r.bucket as string))).sort();
  const byKey = new Map<string, Record<string, number>>();
  for (const r of bucketRows) {
    const m = byKey.get(r.key) ?? {};
    m[r.bucket] = N(r.value);
    byKey.set(r.key, m);
  }
  const out = rows.map((r) => {
    const revenue = N(r.revenue);
    const cogs = N(r.cogs);
    return {
      key: r.key,
      label: r.label,
      sku: q.type === 'product' ? r.sku : undefined,
      imageUrl: q.type === 'product' && r.image_path ? `/uploads/${r.image_path}` : undefined,
      buckets: Object.fromEntries(columns.map((c) => [c, byKey.get(r.key)?.[c] ?? 0])),
      revenue,
      cogs,
      grossProfit: revenue - cogs,
      marginPct: pct(revenue - cogs, revenue),
      tax: N(r.tax),
      qty: N(r.qty),
      transactions: N(r.transactions),
    };
  });
  const totals = await salesTotals(from, to, tz, q);
  let compareTotals: Awaited<ReturnType<typeof salesTotals>> & { from: string; to: string } | undefined;
  if (q.compare !== 'none') {
    const prev = previousRange(from, to, q.compare);
    compareTotals = { ...(await salesTotals(prev.from, prev.to, tz, q)), ...prev };
  }
  return { type: q.type, measure: q.measure, from, to, groupBy: q.groupBy, columns, rows: out, totals, compareTotals };
}

// ── Dashboard ──

function periodRange(period: 'today' | 'week' | 'month', t: string) {
  if (period === 'today') return { from: t, to: t };
  if (period === 'week') return { from: startOfWeek(t), to: t };
  return { from: startOfMonth(t), to: t };
}

async function headline(from: string, to: string) {
  const [s] = await prisma.$queryRaw<any[]>`
    SELECT count(*) AS n, coalesce(sum(total),0) AS total, coalesce(sum(item_count),0) AS items,
           coalesce(sum(total - tax_total - cost_total),0) AS gp
    FROM sales WHERE status <> 'voided' AND business_date BETWEEN ${from}::date AND ${to}::date`;
  const [r] = await prisma.$queryRaw<any[]>`
    SELECT coalesce(sum(refund_total),0) AS refunds, coalesce(sum(refund_total - tax_total - cost_total),0) AS gp
    FROM returns WHERE business_date BETWEEN ${from}::date AND ${to}::date`;
  const totalSales = N(s.total) - N(r.refunds);
  const n = N(s.n);
  return { totalSales, transactions: n, avgSaleValue: n ? Math.round(totalSales / n) : 0, avgItemsPerSale: n ? Math.round((N(s.items) / n) * 100) / 100 : 0, grossProfit: N(s.gp) - N(r.gp) };
}

export async function dashboard(q: { period: 'today' | 'week' | 'month'; outletId: string }) {
  const settings = await getSettings();
  const t = await today();
  const { from, to } = periodRange(q.period, t);
  const len = daysBetween(from, to) + 1;
  const prev = q.period === 'month' ? { from: startOfMonth(addDays(from, -1)), to: addDays(startOfMonth(addDays(from, -1)), len - 1) } : { from: addDays(from, -len), to: addDays(from, -1) };
  const [cur, before] = await Promise.all([headline(from, to), headline(prev.from, prev.to)]);
  const series = await prisma.$queryRaw<any[]>`
    WITH d AS (SELECT generate_series(${from}::date, ${to}::date, '1 day')::date AS day)
    SELECT to_char(d.day, 'YYYY-MM-DD') AS date,
      coalesce((SELECT sum(total) FROM sales WHERE status <> 'voided' AND business_date = d.day), 0)
      - coalesce((SELECT sum(refund_total) FROM returns WHERE business_date = d.day), 0) AS total
    FROM d ORDER BY d.day`;
  const lowStock = await prisma.$queryRaw<any[]>`
    SELECT p.id, p.name, p.sku, coalesce(s.qty,0) AS qty, p.reorder_level AS "reorderLevel"
    FROM products p LEFT JOIN stock_levels s ON s.product_id = p.id AND s.outlet_id = ${q.outletId}::uuid
    WHERE p.deleted_at IS NULL AND p.active AND p.track_stock AND coalesce(s.qty,0) <= p.reorder_level
    ORDER BY coalesce(s.qty,0) - p.reorder_level ASC LIMIT 10`;
  const expiring = await prisma.$queryRaw<any[]>`
    SELECT b.id, b.product_id AS "productId", p.name, b.batch_no AS "batchNo", to_char(b.expiry_date, 'YYYY-MM-DD') AS "expiryDate", b.qty_remaining AS qty
    FROM stock_batches b JOIN products p ON p.id = b.product_id
    WHERE b.outlet_id = ${q.outletId}::uuid AND b.qty_remaining > 0 AND b.expiry_date IS NOT NULL
      AND b.expiry_date <= ${addDays(t, settings.stock.expiringSoonDays)}::date
    ORDER BY b.expiry_date LIMIT 10`;
  const topProducts = await prisma.$queryRaw<any[]>`
    SELECT l.product_id AS "productId", min(l.name_snapshot) AS name, sum(l.qty) AS qty, sum(l.line_total) AS revenue
    FROM sales s JOIN sale_lines l ON l.sale_id = s.id
    WHERE s.status <> 'voided' AND s.business_date BETWEEN ${from}::date AND ${to}::date AND l.product_id IS NOT NULL
    GROUP BY l.product_id ORDER BY sum(l.line_total) DESC LIMIT 10`;
  const [pendingTransfers, dispatchedPOs, creditSummary] = await Promise.all([
    prisma.stockTransfer.findMany({ where: { toOutletId: q.outletId, status: 'dispatched' }, orderBy: { dispatchedAt: 'asc' }, take: 10 }),
    prisma.purchaseOrder.findMany({ where: { outletId: q.outletId, status: { in: ['ordered', 'dispatched', 'partially_received'] } }, orderBy: { expectedDate: 'asc' }, take: 10 }),
    credit.summary(),
  ]);
  const targetValue = q.period === 'month' ? settings.targets.monthlySales : q.period === 'today' ? settings.targets.dailySales : settings.targets.dailySales * 7;
  return {
    period: q.period,
    from,
    to,
    totalSales: cur.totalSales,
    comparePrevious: { from: prev.from, to: prev.to, totalSales: before.totalSales, deltaPct: pct(cur.totalSales - before.totalSales, before.totalSales) },
    deltaAmount: cur.totalSales - before.totalSales,
    avgSaleValue: cur.avgSaleValue,
    avgItemsPerSale: cur.avgItemsPerSale,
    transactions: cur.transactions,
    grossProfit: cur.grossProfit,
    salesSeries: series.map((s) => ({ date: s.date, total: N(s.total) })),
    targets: { target: targetValue, achieved: cur.totalSales, pct: pct(cur.totalSales, targetValue) },
    pendingTransfers,
    dispatchedPOs,
    lowStock: lowStock.map((r) => ({ ...r, qty: N(r.qty), reorderLevel: N(r.reorderLevel) })),
    expiringSoon: expiring.map((r) => ({ ...r, qty: N(r.qty) })),
    credit: { outstanding: creditSummary.outstanding, overdueCount: creditSummary.overdueCount, overdueAmount: creditSummary.overdueAmount },
    topProducts: topProducts.map((r) => ({ ...r, qty: N(r.qty), revenue: N(r.revenue) })),
  };
}

// ── Inventory ──

export async function inventoryReport(q: { outletId: string; from?: string; to?: string; deadDays: number; expiryDays: number }) {
  const settings = await getSettings();
  const { from, to } = await defaultRange(q.from, q.to);
  const r = businessRange(from, to, settings.locale.timezone);
  const t = await today();
  const valuation = await prisma.$queryRaw<any[]>`
    SELECT coalesce(c.name, 'Uncategorised') AS category, count(*) AS products,
           sum(greatest(coalesce(s.qty,0),0)) AS qty,
           sum(round(greatest(coalesce(s.qty,0),0) * p.cost_price)) AS "valueAtCost",
           sum(round(greatest(coalesce(s.qty,0),0) * p.selling_price)) AS "valueAtRetail"
    FROM products p LEFT JOIN stock_levels s ON s.product_id = p.id AND s.outlet_id = ${q.outletId}::uuid
    LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.deleted_at IS NULL AND p.track_stock GROUP BY 1 ORDER BY 1`;
  const lowStock = await prisma.$queryRaw<any[]>`
    SELECT p.id, p.sku, p.name, coalesce(s.qty,0) AS qty, p.reorder_level AS "reorderLevel", p.reorder_qty AS "reorderQty"
    FROM products p LEFT JOIN stock_levels s ON s.product_id = p.id AND s.outlet_id = ${q.outletId}::uuid
    WHERE p.deleted_at IS NULL AND p.active AND p.track_stock AND coalesce(s.qty,0) <= p.reorder_level ORDER BY p.name`;
  const deadStock = await prisma.$queryRaw<any[]>`
    SELECT p.id, p.sku, p.name, s.qty, round(s.qty * p.cost_price) AS "valueAtCost",
      (SELECT max(at) FROM stock_movements m WHERE m.product_id = p.id AND m.type = 'sale') AS "lastSoldAt"
    FROM products p JOIN stock_levels s ON s.product_id = p.id AND s.outlet_id = ${q.outletId}::uuid
    WHERE p.deleted_at IS NULL AND s.qty > 0 AND NOT EXISTS (
      SELECT 1 FROM stock_movements m WHERE m.product_id = p.id AND m.type = 'sale' AND m.at >= now() - make_interval(days => ${q.deadDays}::int))
    ORDER BY "valueAtCost" DESC`;
  const movementSummary = await prisma.$queryRaw<any[]>`
    SELECT type::text AS type, count(*) AS movements, sum(qty) AS qty, sum(round(qty * unit_cost)) AS value
    FROM stock_movements WHERE outlet_id = ${q.outletId}::uuid AND at >= ${r.start} AND at < ${r.end} GROUP BY 1 ORDER BY 1`;
  const expiry = await prisma.$queryRaw<any[]>`
    SELECT b.id, p.name, p.sku, b.batch_no AS "batchNo", to_char(b.expiry_date, 'YYYY-MM-DD') AS "expiryDate", b.qty_remaining AS qty,
           round(b.qty_remaining * b.unit_cost) AS "valueAtCost", (b.expiry_date - ${t}::date) AS "daysLeft"
    FROM stock_batches b JOIN products p ON p.id = b.product_id
    WHERE b.outlet_id = ${q.outletId}::uuid AND b.qty_remaining > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date <= ${addDays(t, q.expiryDays)}::date
    ORDER BY b.expiry_date`;
  const num = (rows: any[]) => rows.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'bigint' || (v && typeof v === 'object' && 'toNumber' in (v as any)) ? N(v) : v])));
  const val = num(valuation);
  return {
    from,
    to,
    valuation: { byCategory: val, totalAtCost: val.reduce((a, v: any) => a + v.valueAtCost, 0), totalAtRetail: val.reduce((a, v: any) => a + v.valueAtRetail, 0) },
    lowStock: num(lowStock),
    deadStock: num(deadStock),
    movementSummary: num(movementSummary),
    expiry: num(expiry),
  };
}

// ── Payments ──

export async function paymentsReport(q: { from?: string; to?: string }) {
  const { from, to } = await defaultRange(q.from, q.to);
  const byDay = await prisma.$queryRaw<any[]>`
    SELECT to_char(s.business_date, 'YYYY-MM-DD') AS date, p.method::text AS method, count(*) AS count, sum(p.amount - p.change) AS amount
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id
    WHERE s.status <> 'voided' AND s.business_date BETWEEN ${from}::date AND ${to}::date GROUP BY 1, 2 ORDER BY 1, 2`;
  const bySession = await prisma.$queryRaw<any[]>`
    SELECT s.session_id AS "sessionId", r.code AS register, to_char(rs.business_date, 'YYYY-MM-DD') AS date, p.method::text AS method, sum(p.amount - p.change) AS amount
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id JOIN register_sessions rs ON rs.id = s.session_id JOIN registers r ON r.id = rs.register_id
    WHERE s.status <> 'voided' AND s.business_date BETWEEN ${from}::date AND ${to}::date GROUP BY 1, 2, 3, 4 ORDER BY 3, 2, 4`;
  const refunds = await prisma.$queryRaw<any[]>`
    SELECT refund_method AS method, count(*) AS count, sum(refund_total) AS amount FROM returns
    WHERE business_date BETWEEN ${from}::date AND ${to}::date GROUP BY 1`;
  const methods = Array.from(new Set(byDay.map((r) => r.method))).sort();
  const totals = Object.fromEntries(methods.map((m) => [m, byDay.filter((r) => r.method === m).reduce((a, r) => a + N(r.amount), 0)]));
  return {
    from,
    to,
    methods,
    byDay: byDay.map((r) => ({ ...r, count: N(r.count), amount: N(r.amount) })),
    bySession: bySession.map((r) => ({ ...r, amount: N(r.amount) })),
    refunds: refunds.map((r) => ({ ...r, count: N(r.count), amount: N(r.amount) })),
    totals,
    grandTotal: Object.values(totals).reduce((a: number, b) => a + Number(b), 0),
  };
}

// ── Credit ──

export async function creditReport(q: { from?: string; to?: string }) {
  const settings = await getSettings();
  const { from, to } = await defaultRange(q.from, q.to);
  const r = businessRange(from, to, settings.locale.timezone);
  const [summary, aging, accounts] = await Promise.all([credit.summary(), credit.aging(), credit.listAccounts({ page: 1, pageSize: 100000, status: 'overdue' })]);
  const collections = await prisma.$queryRaw<any[]>`
    SELECT t.method::text AS method, count(*) AS count, sum(t.amount) AS amount
    FROM credit_payment_tenders t JOIN credit_payments p ON p.id = t.payment_id
    WHERE p.created_at >= ${r.start} AND p.created_at < ${r.end} GROUP BY 1 ORDER BY 1`;
  const newCredit = await prisma.$queryRaw<any[]>`
    SELECT to_char(s.business_date, 'YYYY-MM-DD') AS date, count(*) AS count, sum(b.amount) AS amount
    FROM credit_bills b JOIN sales s ON s.id = b.sale_id
    WHERE s.business_date BETWEEN ${from}::date AND ${to}::date AND s.status <> 'voided' GROUP BY 1 ORDER BY 1`;
  return {
    from,
    to,
    outstanding: summary.outstanding,
    summary,
    aging,
    collections: collections.map((c) => ({ ...c, count: N(c.count), amount: N(c.amount) })),
    newCredit: newCredit.map((c) => ({ ...c, count: N(c.count), amount: N(c.amount) })),
    overdue: accounts.items,
  };
}

// ── Register closures ──

export async function registerClosures(q: { from?: string; to?: string; registerId?: string }) {
  const { from, to } = await defaultRange(q.from, q.to);
  const rows = await prisma.$queryRaw<any[]>`
    SELECT rs.id, r.code AS register, to_char(rs.business_date, 'YYYY-MM-DD') AS "businessDate", rs.opened_at AS "openedAt", rs.closed_at AS "closedAt",
           uo.name AS "openedBy", uc.name AS "closedBy", rs.opening_float AS "openingFloat", rs.expected_cash AS "expectedCash",
           rs.counted_cash AS "countedCash", rs.variance, rs.status::text AS status,
           (SELECT coalesce(sum(total),0) FROM sales WHERE session_id = rs.id AND status <> 'voided') AS "salesTotal",
           (SELECT count(*) FROM sales WHERE session_id = rs.id AND status <> 'voided') AS "salesCount"
    FROM register_sessions rs JOIN registers r ON r.id = rs.register_id
    JOIN users uo ON uo.id = rs.opened_by LEFT JOIN users uc ON uc.id = rs.closed_by
    WHERE rs.business_date BETWEEN ${from}::date AND ${to}::date AND (${q.registerId ?? null}::uuid IS NULL OR rs.register_id = ${q.registerId ?? null}::uuid)
    ORDER BY rs.opened_at`;
  const out = rows.map((x) => ({ ...x, openingFloat: N(x.openingFloat), expectedCash: x.expectedCash === null ? null : N(x.expectedCash), countedCash: x.countedCash === null ? null : N(x.countedCash), variance: x.variance === null ? null : N(x.variance), salesTotal: N(x.salesTotal), salesCount: N(x.salesCount) }));
  return { from, to, rows: out, totalVariance: out.reduce((a, x) => a + (x.variance ?? 0), 0) };
}

// ── Gift cards ──

export async function giftCardsReport(q: { from?: string; to?: string }) {
  const settings = await getSettings();
  const { from, to } = await defaultRange(q.from, q.to);
  const r = businessRange(from, to, settings.locale.timezone);
  const movements = await prisma.$queryRaw<any[]>`
    SELECT coalesce(t.ref_type, 'other') AS kind, g.is_store_credit AS "storeCredit", count(*) AS count, sum(t.amount) AS amount
    FROM gift_card_transactions t JOIN gift_cards g ON g.id = t.gift_card_id
    WHERE t.at >= ${r.start} AND t.at < ${r.end} GROUP BY 1, 2 ORDER BY 1`;
  const [liability] = await prisma.$queryRaw<any[]>`
    SELECT coalesce(sum(balance) FILTER (WHERE NOT is_store_credit),0) AS gift, coalesce(sum(balance) FILTER (WHERE is_store_credit),0) AS store,
           count(*) FILTER (WHERE balance > 0) AS open_cards
    FROM gift_cards WHERE active AND (expires_at IS NULL OR expires_at > now())`;
  return {
    from,
    to,
    movements: movements.map((m) => ({ ...m, count: N(m.count), amount: N(m.amount) })),
    outstandingLiability: { giftCards: N(liability.gift), storeCredit: N(liability.store), openCards: N(liability.open_cards) },
  };
}

// ── Tax ──

export async function taxReport(q: { from?: string; to?: string }) {
  const { from, to } = await defaultRange(q.from, q.to);
  const rows = await prisma.$queryRaw<any[]>`
    WITH x AS (
      SELECT l.tax_rate_bp AS rate, l.line_total - l.tax_amount AS taxable, l.tax_amount AS tax
      FROM sales s JOIN sale_lines l ON l.sale_id = s.id
      WHERE s.status <> 'voided' AND s.business_date BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT l.tax_rate_bp, -(rl.refund_amount - rl.tax_amount), -rl.tax_amount
      FROM returns r JOIN return_lines rl ON rl.return_id = r.id JOIN sale_lines l ON l.id = rl.sale_line_id
      WHERE r.business_date BETWEEN ${from}::date AND ${to}::date
    )
    SELECT rate, sum(taxable) AS taxable, sum(tax) AS tax FROM x GROUP BY rate ORDER BY rate`;
  const settings = await getSettings();
  const out = rows.map((r) => ({ rateBp: N(r.rate), ratePct: N(r.rate) / 100, taxable: N(r.taxable), tax: N(r.tax) }));
  return { from, to, taxEnabled: settings.tax.enabled, pricesIncludeTax: settings.tax.pricesIncludeTax, rows: out, totals: { taxable: out.reduce((a, r) => a + r.taxable, 0), tax: out.reduce((a, r) => a + r.tax, 0) } };
}

// ── Profit & loss ──

export async function profitLoss(q: { from?: string; to?: string }) {
  const { from, to } = await defaultRange(q.from, q.to);
  const [s] = await prisma.$queryRaw<any[]>`
    SELECT coalesce(sum(total - tax_total),0) AS net, coalesce(sum(cost_total),0) AS cogs, coalesce(sum(tax_total),0) AS tax,
           coalesce(sum(line_discount_total + cart_discount_total + promo_discount_total),0) AS discounts, coalesce(sum(rounding),0) AS rounding
    FROM sales WHERE status <> 'voided' AND business_date BETWEEN ${from}::date AND ${to}::date`;
  const [r] = await prisma.$queryRaw<any[]>`
    SELECT coalesce(sum(refund_total - tax_total),0) AS net, coalesce(sum(cost_total),0) AS cogs FROM returns
    WHERE business_date BETWEEN ${from}::date AND ${to}::date`;
  const expenses = await prisma.$queryRaw<any[]>`
    SELECT c.name AS category, sum(e.amount) AS amount FROM expenses e JOIN expense_categories c ON c.id = e.category_id
    WHERE e.deleted_at IS NULL AND e.business_date BETWEEN ${from}::date AND ${to}::date GROUP BY 1 ORDER BY 2 DESC`;
  const settings = await getSettings();
  const range = businessRange(from, to, settings.locale.timezone);
  const [adj] = await prisma.$queryRaw<any[]>`
    SELECT coalesce(sum(value_total),0) AS value FROM stock_adjustments
    WHERE created_at >= ${range.start} AND created_at < ${range.end}`;
  const sales = N(s.net);
  const returns = N(r.net);
  const netSales = sales - returns;
  const cogs = N(s.cogs) - N(r.cogs);
  const grossProfit = netSales - cogs;
  const exp = expenses.map((e) => ({ category: e.category, amount: N(e.amount) }));
  const expTotal = exp.reduce((a, e) => a + e.amount, 0);
  const stockLoss = -Math.min(0, N(adj.value));
  return {
    from,
    to,
    sales,
    returns,
    netSales,
    discounts: N(s.discounts),
    taxCollected: N(s.tax),
    cogs,
    grossProfit,
    grossMarginPct: pct(grossProfit, netSales),
    expenses: exp,
    expensesTotal: expTotal,
    stockAdjustmentLoss: stockLoss,
    netProfit: grossProfit - expTotal - stockLoss,
  };
}

// ── Audit log ──

export async function auditLog(q: { userId?: string; action?: string; from?: string; to?: string; entity?: string; entityId?: string; page: number; pageSize: number }) {
  const settings = await getSettings();
  const where: Prisma.AuditLogWhereInput = {};
  if (q.userId) where.OR = [{ userId: q.userId }, { overrideByUserId: q.userId }];
  if (q.action) where.action = { startsWith: q.action };
  if (q.entity) where.entity = q.entity;
  if (q.entityId) where.entityId = q.entityId;
  if (q.from || q.to) {
    const r = businessRange(q.from ?? '2000-01-01', q.to ?? '2999-12-31', settings.locale.timezone);
    where.at = { gte: r.start, lt: r.end };
  }
  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({ where, orderBy: { at: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.auditLog.count({ where }),
  ]);
  const ids = Array.from(new Set(items.flatMap((i) => [i.userId, i.overrideByUserId]).filter((x): x is string => !!x)));
  const users = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return { items: items.map((i) => ({ ...i, userName: i.userId ? users.get(i.userId) ?? null : null, overrideByName: i.overrideByUserId ? users.get(i.overrideByUserId) ?? null : null })), total };
}
