import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { api, auth, createProduct, login, openSession, overrideToken, resetDb, sell } from './helpers';

describe('auth, PIN login and manager override', () => {
  beforeAll(resetDb);

  it('logs in with password and returns permissions + register', async () => {
    const res = await api().post('/api/v1/auth/login').send({ username: 'cashier', password: 'CashierPass1', registerId: 'TILL-1' });
    expect(res.status).toBe(200);
    expect(res.body.data.permissions).toContain('sale.create');
    expect(res.body.data.register.code).toBe('TILL-1');
    expect(res.body.data.role.name).toBe('Cashier');
  });

  it('API answers are never cached by the browser (a replayed answer would bring back an old X-Access-Token)', async () => {
    const admin = await login('admin');
    const res = await api().get('/api/v1/settings').set(auth(admin));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect((await api().get('/api/v1/health')).headers['cache-control']).toBe('no-store');
  });

  it('rejects wrong password with UNAUTHORIZED and audits it', async () => {
    const res = await api().post('/api/v1/auth/login').send({ username: 'cashier', password: 'nope' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(await prisma.auditLog.count({ where: { action: 'auth.login_failed' } })).toBeGreaterThan(0);
  });

  it('lists users for the PIN tiles without sensitive data', async () => {
    const res = await api().get('/api/v1/auth/users-for-login');
    expect(res.status).toBe(200);
    const kasun = res.body.data.find((u: any) => u.name === 'Kasun Cashier');
    expect(kasun.initials).toBe('KC');
    expect(JSON.stringify(res.body)).not.toContain('Hash');
  });

  it('PIN login works and 5 wrong PINs lock the user for 5 minutes', async () => {
    const manager = await prisma.user.findUniqueOrThrow({ where: { username: 'manager' } });
    const ok = await api().post('/api/v1/auth/login').send({ userId: manager.id, pin: '2222' });
    expect(ok.status).toBe(200);
    for (let i = 0; i < 5; i++) await api().post('/api/v1/auth/login').send({ userId: manager.id, pin: '0000' });
    const locked = await api().post('/api/v1/auth/login').send({ userId: manager.id, pin: '2222' });
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
    await prisma.user.update({ where: { id: manager.id }, data: { lockedUntil: null, failedPinCount: 0 } });
  });

  it('requires a token for protected routes', async () => {
    const res = await api().get('/api/v1/products');
    expect(res.status).toBe(401);
  });

  it('forces a password change before anything else', async () => {
    await prisma.user.update({ where: { username: 'manager' }, data: { mustChangePassword: true } });
    const token = await login('manager');
    const blocked = await api().get('/api/v1/products').set(auth(token));
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const changed = await api().post('/api/v1/auth/change-password').set(auth(token)).send({ currentPassword: 'ManagerPass1', newPassword: 'ManagerPass1' });
    expect(changed.status).toBe(200);
    expect((await api().get('/api/v1/products').set(auth(token))).status).toBe(200);
  });

  it('cashier high discount → OVERRIDE_REQUIRED; manager PIN token approves once (single use)', async () => {
    const admin = await login('admin');
    const cashier = await login('cashier');
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const session = await openSession(cashier);
    const body = { lines: [{ productId: p.id, qty: 1, discount: { type: 'percent', value: 20 } }], payments: [{ method: 'cash', amount: 8000 }], total: 8000 };

    const denied = await sell(cashier, session, body);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('OVERRIDE_REQUIRED');
    expect(denied.body.error.details.permission).toBe('sale.discount.high');

    const bad = await api().post('/api/v1/auth/verify-pin').set(auth(cashier)).send({ pin: '1111', permission: 'sale.discount.high' });
    expect(bad.status).toBe(403); // cashier's own PIN lacks the permission

    const tokenOk = await overrideToken(cashier, '2222', 'sale.discount.high');
    const approved = await sell(cashier, session, { ...body, overrideToken: tokenOk });
    expect(approved.status).toBe(201);
    const manager = await prisma.user.findUniqueOrThrow({ where: { username: 'manager' } });
    expect(approved.body.data.overrideBy).toBe(manager.id);
    const auditRow = await prisma.auditLog.findFirst({ where: { action: 'sale.override', entityId: approved.body.data.id } });
    expect(auditRow?.overrideByUserId).toBe(manager.id);

    const reused = await sell(cashier, session, { ...body, overrideToken: tokenOk });
    expect(reused.body.error.code).toBe('OVERRIDE_REQUIRED');
  });

  it('basic discount within the cashier limit needs no override', async () => {
    const admin = await login('admin');
    const cashier = await login('cashier');
    const p = await createProduct(admin, { sellingPrice: 10000, trackStock: false });
    const session = (await prisma.registerSession.findFirstOrThrow({ where: { status: 'open' } })).id;
    const res = await sell(cashier, session, { lines: [{ productId: p.id, qty: 1, discount: { type: 'percent', value: 5 } }], payments: [{ method: 'cash', amount: 9500 }], total: 9500 });
    expect(res.status).toBe(201);
  });
});
