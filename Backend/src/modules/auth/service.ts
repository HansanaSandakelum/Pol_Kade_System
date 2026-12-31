import argon2 from 'argon2';
import { effectivePermissions } from '../../lib/permissions';
import { prisma } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { AppError } from '../../lib/errors';
import { pinFingerprint, signAccess, signOverride } from '../../lib/tokens';
import type { Actor } from '../../middleware/auth';

const MAX_PIN_FAILS = 5;
const LOCK_MINUTES = 5;
export const ARGON = { type: argon2.argon2id } as const;

export const hashSecret = (s: string) => argon2.hash(s, ARGON);

async function resolveRegister(registerId: string | undefined) {
  if (registerId) {
    const reg = await prisma.register.findFirst({ where: { OR: [{ id: isUuid(registerId) ? registerId : undefined }, { code: registerId }] } });
    if (!reg || !reg.active) throw new AppError('VALIDATION_ERROR', 'Unknown or inactive register', { issues: [{ path: 'registerId', message: 'not found' }] });
    return reg;
  }
  return null;
}

const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);

function publicUser(u: { id: string; name: string; username: string; outletId: string | null; mustChangePassword: boolean; lastLoginAt: Date | null }) {
  return { id: u.id, name: u.name, username: u.username, outletId: u.outletId, mustChangePassword: u.mustChangePassword, lastLoginAt: u.lastLoginAt };
}

async function failAudit(userId: string | null, ip: string | null, reason: string, registerId: string | null) {
  await audit(prisma, null, { action: 'auth.login_failed', entity: 'user', entityId: userId, userId, ip, reason, registerId });
}

export async function login(input: { username?: string; password?: string; userId?: string; pin?: string; registerId?: string }, ip: string | null) {
  const register = await resolveRegister(input.registerId);
  const user = input.username
    ? await prisma.user.findUnique({ where: { username: input.username }, include: { role: true } })
    : await prisma.user.findUnique({ where: { id: input.userId! }, include: { role: true } });

  if (!user || !user.active || user.deletedAt) {
    await failAudit(user?.id ?? null, ip, 'unknown or inactive user', register?.id ?? null);
    throw new AppError('UNAUTHORIZED', 'Invalid credentials');
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    await failAudit(user.id, ip, 'account locked', register?.id ?? null);
    throw new AppError('ACCOUNT_LOCKED', 'Too many wrong PINs. Try again in a few minutes.', { lockedUntil: user.lockedUntil });
  }

  let ok = false;
  if (input.password !== undefined) {
    ok = await argon2.verify(user.passwordHash, input.password);
  } else if (input.pin !== undefined && user.pinHash) {
    ok = await argon2.verify(user.pinHash, input.pin);
    if (!ok) {
      const fails = user.failedPinCount + 1;
      await prisma.user.update({
        where: { id: user.id },
        data: fails >= MAX_PIN_FAILS ? { failedPinCount: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) } : { failedPinCount: fails },
      });
    }
  }
  if (!ok) {
    await failAudit(user.id, ip, input.pin !== undefined ? 'wrong pin' : 'wrong password', register?.id ?? null);
    throw new AppError('UNAUTHORIZED', 'Invalid credentials');
  }

  const outletId = register?.outletId ?? user.outletId ?? (await prisma.outlet.findFirstOrThrow({ orderBy: { createdAt: 'asc' } })).id;
  const updated = await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), failedPinCount: 0, lockedUntil: null } });
  await audit(prisma, null, { action: 'auth.login', entity: 'user', entityId: user.id, userId: user.id, ip, registerId: register?.id ?? null });

  const token = signAccess({ sub: user.id, roleId: user.roleId, registerId: register?.id ?? null, outletId });
  return {
    token,
    user: publicUser(updated),
    role: { id: user.role.id, name: user.role.name },
    permissions: effectivePermissions(user.role),
    register: register ? { id: register.id, code: register.code, name: register.name, outletId: register.outletId } : null,
    mustChangePassword: updated.mustChangePassword,
  };
}

export async function me(actor: Actor) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: actor.userId }, include: { role: true } });
  const register = actor.registerId ? await prisma.register.findUnique({ where: { id: actor.registerId } }) : null;
  return {
    user: publicUser(user),
    role: { id: user.role.id, name: user.role.name },
    permissions: effectivePermissions(user.role),
    register: register ? { id: register.id, code: register.code, name: register.name, outletId: register.outletId } : null,
    outletId: actor.outletId,
  };
}

export async function usersForLogin() {
  const users = await prisma.user.findMany({
    where: { active: true, deletedAt: null, pinHash: { not: null } },
    select: { id: true, name: true, role: { select: { name: true } } },
    orderBy: { name: 'asc' },
  });
  return users.map((u) => ({
    id: u.id,
    name: u.name,
    initials: u.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join(''),
    role: u.role.name,
  }));
}

/** Find the user whose PIN matches; if they hold `permission`, issue a single-use override token. */
export async function verifyPin(actor: Actor, pin: string, permission: string) {
  const fp = pinFingerprint(pin);
  const mgr = await prisma.user.findFirst({ where: { pinFingerprint: fp, active: true, deletedAt: null }, include: { role: true } });
  if (!mgr || !mgr.pinHash || !(await argon2.verify(mgr.pinHash, pin)) || (mgr.lockedUntil && mgr.lockedUntil > new Date())) {
    await audit(prisma, actor, { action: 'auth.override_failed', reason: `wrong pin for ${permission}` });
    throw new AppError('UNAUTHORIZED', 'Invalid PIN');
  }
  if (!effectivePermissions(mgr.role).includes(permission)) {
    await audit(prisma, actor, { action: 'auth.override_denied', overrideByUserId: mgr.id, reason: permission });
    throw new AppError('FORBIDDEN', `${mgr.name} does not have permission ${permission}`, { permission });
  }
  const t = signOverride(mgr.id, permission);
  await prisma.overrideToken.create({ data: { jti: t.jti, userId: mgr.id, permission, expiresAt: t.expiresAt } });
  await audit(prisma, actor, { action: 'auth.override_granted', overrideByUserId: mgr.id, reason: permission });
  return { overrideToken: t.token, expiresAt: t.expiresAt, approvedBy: { id: mgr.id, name: mgr.name }, permission };
}

export async function changePassword(actor: Actor, currentPassword: string, newPassword: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: actor.userId } });
  if (!(await argon2.verify(user.passwordHash, currentPassword))) throw new AppError('UNAUTHORIZED', 'Current password is wrong');
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash: await hashSecret(newPassword), mustChangePassword: false } });
    await audit(tx, actor, { action: 'user.password_change', entity: 'user', entityId: user.id });
  });
  return { ok: true };
}

export function refresh(actor: Actor) {
  return { token: signAccess({ sub: actor.userId, roleId: actor.roleId, registerId: actor.registerId, outletId: actor.outletId }) };
}
