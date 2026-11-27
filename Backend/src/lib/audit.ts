import type { Db } from '../db/prisma';
import type { Actor } from '../middleware/auth';

/** JSON-safe clone (BigInt → number, Decimal → number, Date → ISO). */
export const jsonSafe = (v: unknown): any => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export interface AuditEntry {
  action: string;
  entity?: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  overrideByUserId?: string | null;
  userId?: string | null;
  registerId?: string | null;
  ip?: string | null;
}

/** Write an audit row. Call with the transaction client so it commits atomically with the action. */
export async function audit(db: Db, actor: Actor | null, e: AuditEntry) {
  await db.auditLog.create({
    data: {
      action: e.action,
      entity: e.entity ?? null,
      entityId: e.entityId ?? null,
      before: jsonSafe(e.before) ?? undefined,
      after: jsonSafe(e.after) ?? undefined,
      reason: e.reason ?? null,
      overrideByUserId: e.overrideByUserId ?? null,
      userId: e.userId ?? actor?.userId ?? null,
      registerId: e.registerId ?? actor?.registerId ?? null,
      ip: e.ip ?? actor?.ip ?? null,
    },
  });
}
