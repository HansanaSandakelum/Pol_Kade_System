import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { conflict, notFound, validation } from '../../lib/errors';
import { route, SENT } from '../../lib/http';
import { ListResult, listResult, pageArgs, sortArgs } from '../../lib/pagination';
import { parseUpload, sendTable } from '../../lib/tabular';
import { uploadSingle } from '../../lib/upload';
import { PaginationQuery, z, zBoolQ, zCentsNonNeg, zId, zYmd } from '../../lib/zod';
import { Approvals } from '../../lib/override';
import { creditSnapshot, ensureCreditAccount, quickCredit } from '../credit/service';
import { getSettings } from '../settings/service';
import { accountStatus, outstanding } from '../../lib/creditMath';
import { businessDate, ymdOf } from '../../lib/dates';

export const customersRouter = Router();
const base = '/customers';
const tags = ['Customers'];
const Id = z.object({ id: zId });

const CustomerBody = z.object({
  name: z.string().min(1).max(150),
  /** Required: every customer is a credit customer and is found by mobile number. */
  phone: z.string().trim().regex(/^[0-9+ -]{7,20}$/, 'Mobile number is required (7–20 digits)'),
  email: z.string().email().nullable().optional(),
  nic: z.string().max(20).nullable().optional(),
  address: z.string().max(300).nullable().optional(),
  groupId: zId.nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  birthday: zYmd.nullable().optional(),
});

const mapIn = (b: any) => ({ ...b, birthday: b.birthday === undefined ? undefined : b.birthday ? new Date(`${b.birthday}T00:00:00Z`) : null });

async function withCredit<T extends { id: string }>(c: T) {
  return { ...c, credit: await creditSnapshot(prisma, c.id) };
}

route(customersRouter, base, {
  method: 'post',
  path: '/quick-credit',
  summary: 'Register a walk-in for credit (creates or reuses by phone)',
  tags,
  permission: 'credit.give',
  overridable: true,
  status: 201,
  body: z.object({
    name: z.string().min(1).max(150),
    phone: z.string().regex(/^[0-9+ -]{7,20}$/),
    nic: z.string().max(20).optional(),
    address: z.string().max(300).optional(),
    limit: zCentsNonNeg.optional(),
    overrideToken: z.string().optional(),
  }),
  handler: ({ body, actor }) => quickCredit(actor, body),
});

route(customersRouter, base, {
  method: 'get',
  path: '/export',
  summary: 'Export customers',
  tags,
  permission: 'customers.manage',
  query: z.object({ format: z.enum(['csv', 'xlsx']).default('csv') }),
  handler: async ({ query, res }) => {
    const rows = await prisma.customer.findMany({ where: { deletedAt: null, isWalkInDefault: false }, include: { creditAccount: true, group: true }, orderBy: { name: 'asc' } });
    await sendTable(
      res,
      query.format,
      'customers',
      [
        { key: 'name', header: 'name' },
        { key: 'phone', header: 'phone' },
        { key: 'email', header: 'email' },
        { key: 'nic', header: 'nic' },
        { key: 'address', header: 'address' },
        { key: 'group', header: 'group' },
        { key: 'loyaltyPoints', header: 'loyalty_points' },
        { key: 'creditLimit', header: 'credit_limit', type: 'money' },
        { key: 'balance', header: 'credit_balance', type: 'money' },
        { key: 'notes', header: 'notes' },
      ],
      rows.map((r) => ({ ...r, group: r.group?.name ?? '', creditLimit: r.creditAccount?.creditLimit ?? null, balance: r.creditAccount?.balance ?? null })),
    );
    return SENT;
  },
});

route(customersRouter, base, {
  method: 'post',
  path: '/import',
  summary: 'Import customers from CSV/XLSX (upsert by phone; ?dryRun=true)',
  tags,
  permission: 'customers.manage',
  upload: uploadSingle('file'),
  query: z.object({ dryRun: zBoolQ.default('true') }),
  handler: async ({ req, query, actor }) => {
    const file = (req as any).file;
    if (!file) throw validation('Upload a CSV or XLSX file in field "file"');
    const rows = await parseUpload(file);
    const settings = await getSettings();
    const errors: { row: number; message: string }[] = [];
    const valid = rows
      .map((r, i) => {
        const parsed = CustomerBody.safeParse({ name: r.name, phone: r.phone ? String(r.phone) : undefined, email: r.email || null, nic: r.nic || null, address: r.address || null, notes: r.notes || null });
        if (!parsed.success) {
          errors.push({ row: i + 2, message: parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') });
          return null;
        }
        if (settings.credit.requireNic && !parsed.data.nic) {
          errors.push({ row: i + 2, message: 'nic: required for credit customers' });
          return null;
        }
        return parsed.data;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    if (query.dryRun || errors.length) return { dryRun: true, total: rows.length, valid: valid.length, errors, applied: false };
    await prisma.$transaction(async (tx) => {
      let accountsCreated = 0;
      for (const c of valid) {
        const saved = await tx.customer.upsert({ where: { phone: c.phone }, create: c as any, update: c as any });
        if (saved.isWalkInDefault) continue;
        if ((await ensureCreditAccount(tx, saved.id, settings)).created) accountsCreated++;
      }
      await audit(tx, actor, { action: 'customer.import', entity: 'customer', after: { count: valid.length, creditAccountsCreated: accountsCreated } });
    });
    return { dryRun: false, total: rows.length, valid: valid.length, errors, applied: true };
  },
});

route(customersRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List customers',
  tags,
  query: PaginationQuery.extend({ hasCredit: zBoolQ.optional(), groupId: zId.optional(), includeWalkIn: zBoolQ.optional() }),
  handler: async ({ query }) => {
    const where: Prisma.CustomerWhereInput = { deletedAt: null };
    if (!query.includeWalkIn) where.isWalkInDefault = false;
    if (query.search) {
      where.OR = [{ name: { contains: query.search, mode: 'insensitive' } }, { phone: { contains: query.search } }, { nic: { contains: query.search, mode: 'insensitive' } }];
    }
    if (query.hasCredit !== undefined) where.creditAccount = query.hasCredit ? { isNot: null } : { is: null };
    if (query.groupId) where.groupId = query.groupId;
    const settings = await getSettings();
    const today = businessDate(new Date(), settings.locale.timezone);
    const [items, total, openBills] = await Promise.all([
      prisma.customer.findMany({
        where,
        include: { creditAccount: true, group: { select: { id: true, name: true, priceType: true } } },
        orderBy: sortArgs(query.sort, ['name', 'createdAt', 'loyaltyPoints'], { name: 'asc' }),
        ...pageArgs(query),
      }),
      prisma.customer.count({ where }),
      prisma.creditBill.findMany({
        where: { status: { in: ['open', 'partial'] } },
        select: { customerId: true, amount: true, paidAmount: true, returnedAmount: true, writtenOff: true, dueDate: true, status: true },
      }),
    ]);
    const billsByCustomer = new Map<string, (typeof openBills)[number][]>();
    for (const bill of openBills) {
      const list = billsByCustomer.get(bill.customerId) ?? [];
      list.push(bill);
      billsByCustomer.set(bill.customerId, list);
    }
    const liveItems = items.map((item) => {
      if (!item.creditAccount) return item;
      const bills = (billsByCustomer.get(item.id) ?? []).map((bill) => ({
        ...bill,
        dueDate: ymdOf(bill.dueDate),
        createdAt: new Date(),
      }));
      return {
        ...item,
        creditAccount: {
          ...item.creditAccount,
          status: accountStatus(item.creditAccount, bills, today, settings.credit.dueSoonDays),
          overdueAmount: bills
            .filter((bill) => bill.dueDate < today)
            .reduce((sum, bill) => sum + outstanding(bill), 0n),
        },
      };
    });
    return listResult(liveItems, query, total);
  },
});

route(customersRouter, base, {
  method: 'get',
  path: '/:id',
  summary: 'Customer with credit summary',
  tags,
  params: Id,
  handler: async ({ params }) => {
    const c = await prisma.customer.findFirst({ where: { id: params.id, deletedAt: null }, include: { group: true } });
    if (!c) throw notFound('Customer');
    return withCredit(c);
  },
});

route(customersRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Create customer',
  tags,
  permission: 'customers.manage',
  status: 201,
  body: CustomerBody.extend({ creditLimit: zCentsNonNeg.optional(), overrideToken: z.string().optional() }),
  handler: async ({ body: { creditLimit, overrideToken: _o, ...body }, actor }) => {
    const settings = await getSettings();
    if (settings.credit.requireNic && !body.nic) throw validation('NIC is required for credit customers', [{ path: 'nic', message: 'required' }]);
    // A limit above the shop default needs credit.limit_change (Managers and Admins have it).
    const approvals = new Approvals(actor);
    if (creditLimit !== undefined && creditLimit > settings.credit.defaultLimit) await approvals.require('credit.limit_change');
    return prisma.$transaction(async (tx) => {
      const taken = await tx.customer.findUnique({ where: { phone: body.phone }, select: { name: true, deletedAt: true } });
      if (taken) throw conflict(`Mobile ${body.phone} already belongs to ${taken.name}${taken.deletedAt ? ' (deleted)' : ''}`, { path: 'phone' });
      const c = await tx.customer.create({ data: mapIn(body) });
      // Every registered customer is a credit customer (given limit, or the default from Settings).
      const { account } = await ensureCreditAccount(tx, c.id, settings, creditLimit !== undefined ? BigInt(creditLimit) : undefined);
      await approvals.consume(tx, `customer_create:${c.id}`);
      await audit(tx, actor, { action: 'customer.create', entity: 'customer', entityId: c.id, after: c });
      await audit(tx, actor, {
        action: 'credit.account_create',
        entity: 'customer',
        entityId: c.id,
        after: { limit: account.creditLimit, termDays: account.termDays },
        overrideByUserId: approvals.overrideBy,
      });
      return { ...c, credit: await creditSnapshot(tx, c.id) };
    });
  },
});

route(customersRouter, base, {
  method: 'patch',
  path: '/:id',
  summary: 'Update customer',
  tags,
  permission: 'customers.manage',
  params: Id,
  body: CustomerBody.partial(),
  handler: ({ params, body, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.customer.findFirst({ where: { id: params.id, deletedAt: null } });
      if (!before) throw notFound('Customer');
      if (before.isWalkInDefault && body.phone) throw conflict('The walk-in record cannot have a phone number');
      if (body.phone && body.phone !== before.phone) {
        const taken = await tx.customer.findUnique({ where: { phone: body.phone }, select: { name: true } });
        if (taken) throw conflict(`Mobile ${body.phone} already belongs to ${taken.name}`, { path: 'phone' });
      }
      const c = await tx.customer.update({ where: { id: params.id }, data: mapIn(body) });
      await audit(tx, actor, { action: 'customer.update', entity: 'customer', entityId: c.id, before, after: c });
      return withCredit(c);
    }),
});

route(customersRouter, base, {
  method: 'delete',
  path: '/:id',
  summary: 'Soft-delete customer (not when a credit balance is outstanding)',
  tags,
  permission: 'customers.manage',
  params: Id,
  handler: ({ params, actor }) =>
    prisma.$transaction(async (tx) => {
      const before = await tx.customer.findFirst({ where: { id: params.id, deletedAt: null }, include: { creditAccount: true } });
      if (!before) throw notFound('Customer');
      if (before.isWalkInDefault) throw conflict('The walk-in customer cannot be deleted');
      if (before.creditAccount && before.creditAccount.balance !== 0n) throw conflict('Customer has a credit balance');
      await tx.customer.update({ where: { id: params.id }, data: { deletedAt: new Date(), phone: null } });
      await audit(tx, actor, { action: 'customer.delete', entity: 'customer', entityId: params.id, before });
      return { id: params.id, deleted: true };
    }),
});

route(customersRouter, base, {
  method: 'get',
  path: '/:id/sales',
  summary: 'Sales of a customer',
  tags,
  params: Id,
  query: PaginationQuery,
  handler: async ({ params, query }) => {
    const where = { customerId: params.id };
    const [items, total] = await Promise.all([
      prisma.sale.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(query), include: { payments: { select: { method: true, amount: true, change: true } }, creditBill: true } }),
      prisma.sale.count({ where }),
    ]);
    return new ListResult(items, { page: query.page, pageSize: query.pageSize, total });
  },
});

route(customersRouter, base, {
  method: 'get',
  path: '/:id/loyalty',
  summary: 'Loyalty balance and history',
  tags,
  params: Id,
  handler: async ({ params }) => {
    const c = await prisma.customer.findUnique({ where: { id: params.id }, select: { id: true, name: true, loyaltyPoints: true } });
    if (!c) throw notFound('Customer');
    const history = await prisma.loyaltyTransaction.findMany({ where: { customerId: params.id }, orderBy: { at: 'desc' }, take: 200 });
    return { ...c, history };
  },
});
