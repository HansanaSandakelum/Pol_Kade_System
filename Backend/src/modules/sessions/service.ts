import { Prisma } from '@prisma/client';
import { prisma, withTx, type Db } from '../../db/prisma';
import { audit, jsonSafe } from '../../lib/audit';
import { denomsTotal, expectedCash } from '../../lib/cashMath';
import { businessDate, dateOnly } from '../../lib/dates';
import { AppError, notFound, validation } from '../../lib/errors';
import { events } from '../../lib/events';
import { lockSession } from '../../lib/locks';
import { Approvals } from '../../lib/override';
import type { Actor } from '../../middleware/auth';
import { getSettings } from '../settings/service';

const n = (v: unknown) => BigInt((v as any) ?? 0);

function requireRegister(actor: Actor, registerId?: string | null): string {
  const id = registerId ?? actor.registerId;
  if (!id) throw validation('registerId is required (log in from a till or pass registerId)');
  return id;
}

export async function openSession(actor: Actor, body: { registerId?: string; openingFloat: number; openingDenoms?: Record<string, number> | null; note?: string }) {
  const registerId = requireRegister(actor, body.registerId);
  const register = await prisma.register.findUnique({ where: { id: registerId } });
  if (!register || !register.active) throw notFound('Register');
  const settings = await getSettings();
  const float = body.openingDenoms ? denomsTotal(body.openingDenoms) : BigInt(body.openingFloat);
  if (body.openingDenoms && float !== BigInt(body.openingFloat)) {
    throw validation('openingFloat does not match the denomination count', [{ path: 'openingFloat', expected: Number(float) }]);
  }
  try {
    return await prisma.$transaction(async (tx) => {
      const s = await tx.registerSession.create({
        data: {
          registerId,
          openedBy: actor.userId,
          openingFloat: float,
          openingDenoms: body.openingDenoms ?? undefined,
          businessDate: dateOnly(businessDate(new Date(), settings.locale.timezone)),
          note: body.note,
        },
      });
      await audit(tx, actor, { action: 'session.open', entity: 'register_session', entityId: s.id, registerId, after: s });
      return s;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const open = await prisma.registerSession.findFirst({ where: { registerId, status: 'open' } });
      throw new AppError('SESSION_ALREADY_OPEN', 'A session is already open on this register', { sessionId: open?.id });
    }
    throw err;
  }
}

export async function currentSession(actor: Actor, registerId?: string) {
  const id = requireRegister(actor, registerId);
  const s = await prisma.registerSession.findFirst({ where: { registerId: id, status: 'open' } });
  if (!s) return null;
  const report = await sessionReport(prisma, s.id);
  return { ...s, expectedCash: report.cash.expected, salesCount: report.sales.count, salesTotal: report.sales.total };
}

export async function addCashMovement(actor: Actor, sessionId: string, body: { type: 'in' | 'out'; amount: number; reason: string }) {
  const approvals = new Approvals(actor);
  if (body.type === 'out') await approvals.require('expenses.cash_out');
  return withTx(async (tx) => {
    const s = await lockSession(tx, sessionId);
    if (!s) throw notFound('Session');
    if (s.status !== 'open') throw new AppError('SESSION_NOT_OPEN', 'Session is closed');
    const m = await tx.cashMovement.create({
      data: { sessionId, type: body.type, amount: BigInt(body.amount), reason: body.reason, userId: actor.userId },
    });
    await approvals.consume(tx, `cash_movement:${m.id}`);
    await audit(tx, actor, {
      action: `session.cash_${body.type}`,
      entity: 'cash_movement',
      entityId: m.id,
      after: m,
      reason: body.reason,
      overrideByUserId: approvals.overrideBy,
      registerId: s.register_id,
    });
    return m;
  });
}

/** X-report (live) / Z-report numbers for one session. */
export async function sessionReport(db: Db, sessionId: string) {
  const session = await db.registerSession.findUnique({ where: { id: sessionId }, include: { register: true } });
  if (!session) throw notFound('Session');

  const [salesAgg] = await db.$queryRaw<any[]>`
    SELECT count(*)::int AS count, coalesce(sum(total),0) AS total, coalesce(sum(subtotal),0) AS subtotal,
           coalesce(sum(line_discount_total + cart_discount_total),0) AS manual_discounts,
           coalesce(sum(promo_discount_total),0) AS promo_discounts, coalesce(sum(tax_total),0) AS tax,
           coalesce(sum(rounding),0) AS rounding, coalesce(sum(item_count),0) AS items,
           min(receipt_no) AS first_receipt, max(receipt_no) AS last_receipt
    FROM sales WHERE session_id = ${sessionId}::uuid AND status <> 'voided'`;
  const [voids] = await db.$queryRaw<any[]>`
    SELECT count(*)::int AS count, coalesce(sum(total),0) AS amount FROM sales
    WHERE session_id = ${sessionId}::uuid AND status = 'voided'`;
  const payments = await db.$queryRaw<any[]>`
    SELECT p.method::text AS method, count(*)::int AS count, coalesce(sum(p.amount),0) AS tendered,
           coalesce(sum(p.change),0) AS change, coalesce(sum(p.amount - p.change),0) AS net
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id
    WHERE s.session_id = ${sessionId}::uuid AND s.status <> 'voided'
    GROUP BY p.method ORDER BY p.method`;
  const [returns] = await db.$queryRaw<any[]>`
    SELECT count(*)::int AS count, coalesce(sum(refund_total),0) AS amount FROM returns WHERE session_id = ${sessionId}::uuid`;
  const returnsByMethod = await db.$queryRaw<any[]>`
    SELECT refund_method AS method, count(*)::int AS count, coalesce(sum(refund_total),0) AS amount
    FROM returns WHERE session_id = ${sessionId}::uuid GROUP BY refund_method ORDER BY refund_method`;
  const collections = await db.$queryRaw<any[]>`
    SELECT t.method::text AS method, count(*)::int AS count, coalesce(sum(t.amount),0) AS amount
    FROM credit_payment_tenders t JOIN credit_payments p ON p.id = t.payment_id
    WHERE p.session_id = ${sessionId}::uuid GROUP BY t.method ORDER BY t.method`;
  const movements = await db.$queryRaw<any[]>`
    SELECT type::text AS type, count(*)::int AS count, coalesce(sum(amount),0) AS amount
    FROM cash_movements WHERE session_id = ${sessionId}::uuid GROUP BY type`;
  const perCashier = await db.$queryRaw<any[]>`
    SELECT s.cashier_id AS "userId", u.name, count(*)::int AS count, coalesce(sum(s.total),0) AS total
    FROM sales s JOIN users u ON u.id = s.cashier_id
    WHERE s.session_id = ${sessionId}::uuid AND s.status <> 'voided'
    GROUP BY s.cashier_id, u.name ORDER BY u.name`;

  const mv = (t: string) => n(movements.find((m) => m.type === t)?.amount);
  const cashPay = payments.find((p) => p.method === 'cash');
  const creditSales = n(payments.find((p) => p.method === 'credit')?.net);
  const components = {
    openingFloat: session.openingFloat,
    cashSalePayments: n(cashPay?.tendered),
    changeGiven: n(cashPay?.change),
    cashCreditCollections: mv('credit_collection'),
    cashIn: mv('in'),
    cashOut: mv('out'),
    cashRefunds: mv('refund'),
    cashExpenses: mv('expense'),
  };
  const expected = expectedCash(components);

  return {
    session: {
      id: session.id,
      registerId: session.registerId,
      registerCode: session.register.code,
      status: session.status,
      businessDate: session.businessDate,
      openedAt: session.openedAt,
      openedBy: session.openedBy,
      closedAt: session.closedAt,
      closedBy: session.closedBy,
    },
    sales: {
      count: salesAgg.count,
      total: n(salesAgg.total),
      subtotal: n(salesAgg.subtotal),
      itemsSold: Number(salesAgg.items),
      manualDiscounts: n(salesAgg.manual_discounts),
      promoDiscounts: n(salesAgg.promo_discounts),
      tax: n(salesAgg.tax),
      rounding: n(salesAgg.rounding),
      firstReceiptNo: salesAgg.first_receipt,
      lastReceiptNo: salesAgg.last_receipt,
    },
    payments: payments.map((p) => ({ method: p.method, count: p.count, amount: n(p.net), tendered: n(p.tendered), change: n(p.change) })),
    voids: { count: voids.count, amount: n(voids.amount) },
    returns: { count: returns.count, amount: n(returns.amount), byMethod: returnsByMethod.map((r) => ({ ...r, amount: n(r.amount) })) },
    creditSales,
    creditCollections: collections.map((c) => ({ method: c.method, count: c.count, amount: n(c.amount) })),
    cashMovements: movements.map((m) => ({ type: m.type, count: m.count, amount: n(m.amount) })),
    perCashier: perCashier.map((c) => ({ ...c, total: n(c.total) })),
    cash: {
      ...components,
      expected,
      counted: session.countedCash,
      variance: session.variance,
    },
  };
}

export async function closeSession(
  actor: Actor,
  sessionId: string,
  body: { countedCash: number; countedDenoms?: Record<string, number> | null; note?: string },
) {
  const settings = await getSettings();
  const approvals = new Approvals(actor);
  const result = await withTx(async (tx) => {
    const s = await lockSession(tx, sessionId);
    if (!s) throw notFound('Session');
    if (s.status !== 'open') throw new AppError('SESSION_NOT_OPEN', 'Session is already closed');
    const counted = body.countedDenoms ? denomsTotal(body.countedDenoms) : BigInt(body.countedCash);
    if (body.countedDenoms && counted !== BigInt(body.countedCash)) {
      throw validation('countedCash does not match the denomination count', [{ path: 'countedCash', expected: Number(counted) }]);
    }
    const report = await sessionReport(tx, sessionId);
    const variance = counted - report.cash.expected;
    const abs = variance < 0n ? -variance : variance;
    const overAlert = abs > BigInt(settings.cashVarianceAlertCents);
    if (overAlert) await approvals.require('session.close_with_variance', tx);

    const z = { ...report, cash: { ...report.cash, counted, variance } };
    z.session.status = 'closed';
    const closed = await tx.registerSession.update({
      where: { id: sessionId },
      data: {
        status: 'closed',
        closedAt: new Date(),
        closedBy: actor.userId,
        expectedCash: report.cash.expected,
        countedCash: counted,
        countedDenoms: body.countedDenoms ?? undefined,
        variance,
        note: body.note,
        zReport: jsonSafe(z),
      },
    });
    await approvals.consume(tx, `session_close:${sessionId}`);
    await audit(tx, actor, {
      action: variance !== 0n ? 'session.close_with_variance' : 'session.close',
      entity: 'register_session',
      entityId: sessionId,
      registerId: s.register_id,
      after: { expected: report.cash.expected, counted, variance },
      overrideByUserId: approvals.overrideBy,
      reason: body.note,
    });
    return { session: closed, zReport: jsonSafe(z) };
  });
  events.emit('session.closed', { sessionId, registerId: result.session.registerId });
  return result;
}

export async function listSessions(q: { from?: string; to?: string; registerId?: string; page: number; pageSize: number }) {
  const where: Prisma.RegisterSessionWhereInput = {};
  if (q.registerId) where.registerId = q.registerId;
  if (q.from || q.to) where.businessDate = { gte: q.from ? dateOnly(q.from) : undefined, lte: q.to ? dateOnly(q.to) : undefined };
  const [items, total] = await Promise.all([
    prisma.registerSession.findMany({
      where,
      orderBy: { openedAt: 'desc' },
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      omit: { zReport: true },
      include: { register: { select: { code: true, name: true } } },
    }),
    prisma.registerSession.count({ where }),
  ]);
  return { items, total };
}

export async function getSession(sessionId: string) {
  const s = await prisma.registerSession.findUnique({ where: { id: sessionId }, include: { register: true, cashMovements: { orderBy: { at: 'asc' } } } });
  if (!s) throw notFound('Session');
  const report = s.status === 'closed' && s.zReport ? s.zReport : jsonSafe(await sessionReport(prisma, sessionId));
  return { ...s, zReport: undefined, report };
}
