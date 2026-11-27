import { Router } from 'express';
import { forbidden } from '../../lib/errors';
import { route, SENT } from '../../lib/http';
import { ListResult } from '../../lib/pagination';
import { sendSheets, type Sheet } from '../../lib/tabular';
import { z, zId, zYmd } from '../../lib/zod';
import type { Actor } from '../../middleware/auth';
import * as svc from './service';

export const reportsRouter = Router();
const base = '/reports';
const tags = ['Reports'];

const ExportQ = { export: z.enum(['csv', 'xlsx']).optional(), section: z.string().optional() };
const Range = { from: zYmd.optional(), to: zYmd.optional() };

function requireReports(actor: Actor, ownAllowed = false) {
  if (actor.permissions.has('reports.view_all')) return;
  if (ownAllowed && actor.permissions.has('reports.view_own')) return;
  throw forbidden('Missing permission: reports.view_all');
}

/** Return JSON, or stream the report as CSV/XLSX when ?export= is given. */
async function output(ctx: { res: any; query: any }, name: string, data: any, sheets: (d: any) => Sheet[]) {
  if (!ctx.query.export) return data;
  await sendSheets(ctx.res, ctx.query.export, `${name}_${data.from ?? ''}_${data.to ?? ''}`.replace(/_+$/, ''), sheets(data), ctx.query.section);
  return SENT;
}

route(reportsRouter, base, {
  method: 'get',
  path: '/dashboard',
  summary: 'Dashboard KPIs',
  tags,
  query: z.object({ period: z.enum(['today', 'week', 'month']).default('today'), outletId: zId.optional(), ...ExportQ }),
  handler: async (ctx) => {
    requireReports(ctx.actor, true);
    const d = await svc.dashboard({ period: ctx.query.period, outletId: ctx.query.outletId ?? ctx.actor.outletId });
    return output(ctx, 'dashboard', d, (x) => [
      { name: 'salesSeries', rows: x.salesSeries },
      { name: 'topProducts', rows: x.topProducts },
      { name: 'lowStock', rows: x.lowStock },
      { name: 'expiringSoon', rows: x.expiringSoon },
    ]);
  },
});

route(reportsRouter, base, {
  method: 'get',
  path: '/sales',
  summary: 'Sales analysis by product/category/brand/supplier/cashier/customer/hour/weekday',
  tags,
  query: z.object({
    type: z.enum(['product', 'category', 'brand', 'supplier', 'cashier', 'customer', 'hour', 'weekday']).default('product'),
    measure: z.enum(['revenue', 'qty', 'gross_profit', 'margin', 'transactions']).default('revenue'),
    groupBy: z.enum(['day', 'week', 'month']).default('day'),
    compare: z.enum(['none', 'previous_period', 'last_year']).default('none'),
    categoryId: zId.optional(),
    brandId: zId.optional(),
    supplierId: zId.optional(),
    cashierId: zId.optional(),
    customerId: zId.optional(),
    productId: zId.optional(),
    limit: z.coerce.number().int().min(1).max(5000).optional(),
    ...Range,
    ...ExportQ,
  }),
  handler: async (ctx) => {
    requireReports(ctx.actor, true);
    const q = { ...ctx.query };
    if (!ctx.actor.permissions.has('reports.view_all')) q.cashierId = ctx.actor.userId;
    const d = await svc.salesReport(q);
    return output(ctx, `sales-${q.type}`, d, (x) => [
      {
        name: 'sales',
        rows: x.rows.map((r: any) => ({ label: r.label, sku: r.sku ?? '', revenue: r.revenue, cogs: r.cogs, grossProfit: r.grossProfit, marginPct: r.marginPct, tax: r.tax, qty: r.qty, transactions: r.transactions, ...Object.fromEntries(Object.entries(r.buckets).map(([k, v]) => [`${q.measure} ${k}`, v])) })),
      },
    ]);
  },
});

route(reportsRouter, base, {
  method: 'get',
  path: '/inventory',
  summary: 'Inventory: valuation, low stock, dead stock, movement summary, expiry',
  tags,
  query: z.object({ ...Range, deadDays: z.coerce.number().int().min(1).default(60), expiryDays: z.coerce.number().int().min(0).default(30), ...ExportQ }),
  handler: async (ctx) => {
    requireReports(ctx.actor);
    const d = await svc.inventoryReport({ ...ctx.query, outletId: ctx.actor.outletId });
    return output(ctx, 'inventory', d, (x) => [
      { name: 'valuation', rows: x.valuation.byCategory },
      { name: 'lowStock', rows: x.lowStock },
      { name: 'deadStock', rows: x.deadStock },
      { name: 'movements', rows: x.movementSummary },
      { name: 'expiry', rows: x.expiry },
    ]);
  },
});

route(reportsRouter, base, {
  method: 'get',
  path: '/payments',
  summary: 'Payments by method × day / session',
  tags,
  query: z.object({ ...Range, ...ExportQ }),
  handler: async (ctx) => {
    requireReports(ctx.actor);
    const d = await svc.paymentsReport(ctx.query);
    return output(ctx, 'payments', d, (x) => [
      { name: 'byDay', rows: x.byDay },
      { name: 'bySession', rows: x.bySession },
      { name: 'refunds', rows: x.refunds },
    ]);
  },
});

route(reportsRouter, base, {
  method: 'get',
  path: '/credit',
  summary: 'Credit: outstanding, aging, collections, new credit, overdue list',
  tags,
  query: z.object({ ...Range, ...ExportQ }),
  handler: async (ctx) => {
    requireReports(ctx.actor);
    const d = await svc.creditReport(ctx.query);
    return output(ctx, 'credit', d, (x) => [
      { name: 'aging', rows: x.aging.rows },
      { name: 'overdue', rows: x.overdue },
      { name: 'collections', rows: x.collections },
      { name: 'newCredit', rows: x.newCredit },
    ]);
  },
});

route(reportsRouter, base, {
  method: 'get',
  path: '/register-closures',
  summary: 'Register sessions with expected / counted / variance',
  tags,
  query: z.object({ ...Range, registerId: zId.optional(), ...ExportQ }),
  handler: async (ctx) => {
    requireReports(ctx.actor);
    const d = await svc.registerClosures(ctx.query);
    return output(ctx, 'register-closures', d, (x) => [{ name: 'closures', rows: x.rows }]);
  },
});

route(reportsRouter, base, {
  method: 'get',
  path: '/gift-cards',
  summary: 'Gift cards / store credit: issued, redeemed, outstanding liability',
  tags,
  query: z.object({ ...Range, ...ExportQ }),
  handler: async (ctx) => {
    requireReports(ctx.actor);
    const d = await svc.giftCardsReport(ctx.query);
    return output(ctx, 'gift-cards', d, (x) => [{ name: 'movements', rows: x.movements }]);
  },
});

route(reportsRouter, base, {
  method: 'get',
  path: '/tax',
  summary: 'Tax by rate (net of returns)',
  tags,
  query: z.object({ ...Range, ...ExportQ }),
  handler: async (ctx) => {
    requireReports(ctx.actor);
    const d = await svc.taxReport(ctx.query);
    return output(ctx, 'tax', d, (x) => [{ name: 'tax', rows: x.rows }]);
  },
});

route(reportsRouter, base, {
  method: 'get',
  path: '/profit-loss',
  summary: 'Profit & loss: sales − returns − COGS − expenses',
  tags,
  query: z.object({ ...Range, ...ExportQ }),
  handler: async (ctx) => {
    requireReports(ctx.actor);
    const d = await svc.profitLoss(ctx.query);
    return output(ctx, 'profit-loss', d, (x) => [
      {
        name: 'pnl',
        rows: [
          { line: 'Sales (net of tax)', amount: x.sales },
          { line: 'Returns', amount: -x.returns },
          { line: 'Net sales', amount: x.netSales },
          { line: 'Cost of goods sold', amount: -x.cogs },
          { line: 'Gross profit', amount: x.grossProfit },
          ...x.expenses.map((e: any) => ({ line: `Expense: ${e.category}`, amount: -e.amount })),
          { line: 'Stock adjustment loss', amount: -x.stockAdjustmentLoss },
          { line: 'Net profit', amount: x.netProfit },
        ],
      },
    ]);
  },
});

route(reportsRouter, base, {
  method: 'get',
  path: '/audit-log',
  summary: 'Audit log (filter by user / action / date)',
  tags,
  query: z.object({
    userId: zId.optional(),
    action: z.string().max(64).optional(),
    entity: z.string().max(64).optional(),
    entityId: z.string().max(64).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(50),
    ...Range,
    ...ExportQ,
  }),
  handler: async (ctx) => {
    if (!ctx.actor.permissions.has('users.manage') && !ctx.actor.permissions.has('reports.view_all')) throw forbidden();
    const q = ctx.query;
    const d = await svc.auditLog(q.export ? { ...q, page: 1, pageSize: 100000 } : q);
    if (q.export) {
      return output(ctx, 'audit-log', { ...d, from: q.from, to: q.to }, (x) => [
        { name: 'audit', rows: x.items.map((i: any) => ({ at: i.at, user: i.userName, overrideBy: i.overrideByName, action: i.action, entity: i.entity, entityId: i.entityId, reason: i.reason })) },
      ]);
    }
    return new ListResult(d.items, { page: q.page, pageSize: q.pageSize, total: d.total });
  },
});
