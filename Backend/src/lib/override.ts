/**
 * Manager override: a single-use token (2 min) obtained via POST /auth/verify-pin.
 * One approval covers every permission the approving manager holds within one operation.
 * The token is consumed inside the business transaction, so a rollback leaves it unused.
 */
import { prisma, type Db, type Tx } from '../db/prisma';
import { overrideRequired } from './errors';
import { verifyOverride } from './tokens';
import type { Actor } from '../middleware/auth';

interface VerifiedOverride {
  managerId: string;
  jti: string;
  permissions: Set<string>;
}

export class Approvals {
  overrideBy: string | null = null;
  readonly usedPermissions: string[] = [];
  private verified: VerifiedOverride | null | undefined;

  constructor(private readonly actor: Actor) {}

  has(perm: string) {
    return this.actor.permissions.has(perm);
  }

  private async verify(db: Db): Promise<VerifiedOverride | null> {
    if (this.verified !== undefined) return this.verified;
    this.verified = null;
    const token = this.actor.overrideToken;
    if (!token) return null;
    try {
      const c = verifyOverride(token);
      const row = await db.overrideToken.findUnique({ where: { jti: c.jti } });
      if (!row || row.usedAt || row.expiresAt < new Date()) return null;
      const mgr = await db.user.findUnique({ where: { id: c.sub }, include: { role: true } });
      if (!mgr || !mgr.active || mgr.deletedAt) return null;
      this.verified = { managerId: mgr.id, jti: c.jti, permissions: new Set(mgr.role.permissions) };
    } catch {
      this.verified = null;
    }
    return this.verified;
  }

  /** Is the permission satisfied by the actor or by a valid override token? (does not throw) */
  async can(perm: string, db: Db = prisma): Promise<boolean> {
    if (this.has(perm)) return true;
    const v = await this.verify(db);
    if (v && v.permissions.has(perm)) {
      this.overrideBy = v.managerId;
      this.usedPermissions.push(perm);
      return true;
    }
    return false;
  }

  /** Throws OVERRIDE_REQUIRED { permission } unless satisfied. */
  async require(perm: string, db: Db = prisma): Promise<void> {
    if (!(await this.can(perm, db))) throw overrideRequired(perm);
  }

  /** Mark the override token used. Must run inside the business transaction. */
  async consume(tx: Tx, usedFor: string): Promise<void> {
    if (!this.overrideBy || !this.verified) return;
    const n = await tx.overrideToken.updateMany({
      where: { jti: this.verified.jti, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date(), usedFor },
    });
    if (n.count === 0) throw overrideRequired(this.usedPermissions[0] ?? 'override');
  }
}
