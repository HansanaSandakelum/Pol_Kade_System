import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';

export interface AccessClaims {
  sub: string;
  roleId: string;
  registerId: string | null;
  outletId: string;
  typ: 'access';
  iat?: number;
  exp?: number;
}

export interface OverrideClaims {
  sub: string; // approving manager
  perm: string;
  jti: string;
  typ: 'override';
}

export function signAccess(c: Omit<AccessClaims, 'typ' | 'iat' | 'exp'>): string {
  return jwt.sign({ ...c, typ: 'access' }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN as any, algorithm: 'HS256' });
}

export function verifyAccess(token: string): AccessClaims {
  const c = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as AccessClaims;
  if (c.typ !== 'access') throw new Error('wrong token type');
  return c;
}

export function signOverride(managerId: string, perm: string): { token: string; jti: string; expiresAt: Date } {
  const jti = crypto.randomUUID();
  const token = jwt.sign({ perm, jti, typ: 'override' }, env.JWT_SECRET, {
    subject: managerId,
    expiresIn: 120,
    algorithm: 'HS256',
  });
  return { token, jti, expiresAt: new Date(Date.now() + 120_000) };
}

export function verifyOverride(token: string): OverrideClaims {
  const c = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as OverrideClaims;
  if (c.typ !== 'override') throw new Error('wrong token type');
  return c;
}

/** Deterministic PIN fingerprint (HMAC) — lets us enforce unique PINs and find the PIN owner fast. */
export const pinFingerprint = (pin: string) => crypto.createHmac('sha256', env.pinPepper).update(`pin:${pin}`).digest('hex');
