import crypto from 'node:crypto';
import request from 'supertest';
import { buildApp } from '../src/app';
import { prisma } from '../src/db/prisma';
import { pinFingerprint } from '../src/lib/tokens';
import { hashSecret } from '../src/modules/auth/service';
import { invalidateSettingsCache, updateSettings } from '../src/modules/settings/service';
import { seedBase } from '../prisma/seed';

export const app = buildApp();
export const api = () => request(app);

let adminHash: { password: string; pin: string } | null = null;

/** Truncate every table (TRUNCATE skips the append-only row triggers) and re-seed the base data. */
export async function resetDb() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  if (!db.endsWith('_test')) throw new Error(`Refusing to truncate non-test database "${db}"`);
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  invalidateSettingsCache();
  process.env.SEED_ADMIN_PASSWORD = 'AdminPass123!';
  process.env.SEED_ADMIN_PIN = '9999';
  await seedBase({ quiet: true });
  await prisma.user.updateMany({ where: { username: 'admin' }, data: { mustChangePassword: false } });
  if (!adminHash) adminHash = { password: await hashSecret('CashierPass1'), pin: await hashSecret('1111') };
  const roles = await prisma.role.findMany();
  const role = (n: string) => roles.find((r) => r.name === n)!.id;
  const outlet = await prisma.outlet.findFirstOrThrow();
  await prisma.user.create({
    data: { name: 'Kasun Cashier', username: 'cashier', passwordHash: adminHash.password, pinHash: adminHash.pin, pinFingerprint: pinFingerprint('1111'), roleId: role('Cashier'), outletId: outlet.id },
  });
  await prisma.user.create({
    data: { name: 'Mala Manager', username: 'manager', passwordHash: await hashSecret('ManagerPass1'), pinHash: await hashSecret('2222'), pinFingerprint: pinFingerprint('2222'), roleId: role('Manager'), outletId: outlet.id },
  });
}

export async function login(username: 'admin' | 'cashier' | 'manager') {
  const password = { admin: 'AdminPass123!', cashier: 'CashierPass1', manager: 'ManagerPass1' }[username];
  const res = await api().post('/api/v1/auth/login').send({ username, password, registerId: 'TILL-1' });
  if (res.status !== 200) throw new Error(`login failed: ${JSON.stringify(res.body)}`);
  return res.body.data.token as string;
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

export async function setSettings(patch: Record<string, unknown>) {
  const admin = await prisma.user.findUniqueOrThrow({ where: { username: 'admin' }, include: { role: true } });
  await updateSettings({ userId: admin.id, name: admin.name, username: 'admin', roleId: admin.roleId, roleName: 'Admin', permissions: new Set(admin.role.permissions), registerId: null, outletId: admin.outletId!, ip: null, overrideToken: null }, patch);
}

export async function openSession(token: string, openingFloat = 500000) {
  const res = await api().post('/api/v1/register-sessions/open').set(auth(token)).send({ openingFloat });
  if (res.status !== 201) throw new Error(`open session failed: ${JSON.stringify(res.body)}`);
  return res.body.data.id as string;
}

export async function createProduct(token: string, body: Record<string, unknown>) {
  const res = await api()
    .post('/api/v1/products')
    .set(auth(token))
    .send({ name: `Item ${crypto.randomUUID().slice(0, 6)}`, sellingPrice: 10000, costPrice: 7000, ...body });
  if (res.status !== 201) throw new Error(`create product failed: ${JSON.stringify(res.body)}`);
  return res.body.data;
}

export async function supplier(token: string, name = 'Test Supplier') {
  const res = await api().post('/api/v1/suppliers').set(auth(token)).send({ name, paymentTermDays: 30 });
  return res.body.data;
}

/** Receive stock via a GRN. */
export async function receive(token: string, supplierId: string, lines: Record<string, unknown>[]) {
  const res = await api().post('/api/v1/grns').set(auth(token)).send({ supplierId, lines });
  if (res.status !== 201) throw new Error(`grn failed: ${JSON.stringify(res.body)}`);
  return res.body.data;
}

export const cid = () => crypto.randomUUID();

export async function sell(token: string, sessionId: string, body: Record<string, unknown>) {
  return api().post('/api/v1/sales').set(auth(token)).send({ clientSaleId: cid(), sessionId, ...body });
}

export async function quickCredit(token: string, name: string, phone: string, limit?: number) {
  const res = await api().post('/api/v1/customers/quick-credit').set(auth(token)).send({ name, phone, limit });
  if (res.status !== 201) throw new Error(`quick credit failed: ${JSON.stringify(res.body)}`);
  return res.body.data.customer;
}

export async function stockOf(productId: string) {
  const s = await prisma.stockLevel.findFirst({ where: { productId } });
  return s ? s.qty.toNumber() : 0;
}

export async function overrideToken(token: string, pin: string, permission: string) {
  const res = await api().post('/api/v1/auth/verify-pin').set(auth(token)).send({ pin, permission });
  if (res.status !== 200) throw new Error(`verify-pin failed: ${JSON.stringify(res.body)}`);
  return res.body.data.overrideToken as string;
}
