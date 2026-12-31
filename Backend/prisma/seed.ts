/**
 * Base (production) seed — idempotent. Creates roles, admin user (forced password change),
 * outlet MAIN, register TILL-1, walk-in customer, default settings, units, tax classes,
 * expense categories and customer groups.
 *
 *   SEED_ADMIN_PASSWORD (default "ChangeMe123!")   SEED_ADMIN_PIN (default "9999")
 */
import { prisma } from '../src/db/prisma';
import { ROLE_MATRIX } from '../src/lib/permissions';
import { pinFingerprint } from '../src/lib/tokens';
import { hashSecret } from '../src/modules/auth/service';
import { SettingsSchema } from '../src/modules/settings/schemas';

export async function seedBase(opts: { quiet?: boolean } = {}) {
  const log = (...a: unknown[]) => !opts.quiet && console.log(...a);

  const roles: Record<string, string> = {};
  for (const [name, permissions] of Object.entries(ROLE_MATRIX)) {
    const r = await prisma.role.upsert({
      where: { name },
      create: { name, isSystem: true, permissions: [...permissions] },
      update: { isSystem: true, permissions: [...permissions] },
    });
    roles[name] = r.id;
  }
  log('✔ roles: Admin, Manager, Cashier');

  const outlet = await prisma.outlet.upsert({
    where: { code: 'MAIN' },
    create: { code: 'MAIN', name: 'Main Shop', timezone: 'Asia/Colombo' },
    update: {},
  });
  await prisma.register.upsert({
    where: { code: 'TILL-1' },
    create: { code: 'TILL-1', name: 'Till 1', outletId: outlet.id },
    update: {},
  });
  log('✔ outlet MAIN, register TILL-1');

  const existingAdmin = await prisma.user.findUnique({ where: { username: 'admin' } });
  if (!existingAdmin) {
    const password = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe123!';
    const pin = process.env.SEED_ADMIN_PIN ?? '9999';
    await prisma.user.create({
      data: {
        name: 'Administrator',
        username: 'admin',
        passwordHash: await hashSecret(password),
        pinHash: await hashSecret(pin),
        pinFingerprint: pinFingerprint(pin),
        roleId: roles.Admin,
        outletId: outlet.id,
        mustChangePassword: true,
      },
    });
    log(`✔ admin user created — username "admin", password "${password}", PIN "${pin}" (password change forced at first login)`);
  } else {
    log('• admin user already exists');
  }

  const walkIn = await prisma.customer.findFirst({ where: { isWalkInDefault: true } });
  if (!walkIn) await prisma.customer.create({ data: { name: 'Walk-in Customer', isWalkInDefault: true } });
  log('✔ walk-in customer');

  const settings = await prisma.setting.findUnique({ where: { id: 1 } });
  const data = SettingsSchema.parse(settings?.data ?? {});
  await prisma.setting.upsert({ where: { id: 1 }, create: { id: 1, data }, update: { data } });
  log('✔ settings (defaults)');

  const units: [string, string, number][] = [
    ['pcs', 'Pieces', 0],
    ['kg', 'Kilogram', 3],
    ['g', 'Gram', 0],
    ['l', 'Litre', 3],
    ['ml', 'Millilitre', 0],
    ['pack', 'Pack', 0],
    ['dozen', 'Dozen', 0],
  ];
  for (const [code, name, decimals] of units) await prisma.unit.upsert({ where: { code }, create: { code, name, decimals }, update: {} });
  for (const [name, rateBp] of [
    ['No tax', 0],
    ['VAT 18%', 1800],
  ] as const) {
    await prisma.taxClass.upsert({ where: { name }, create: { name, rateBp }, update: {} });
  }
  for (const name of ['Rent', 'Electricity', 'Water', 'Salaries', 'Transport', 'Packaging', 'Maintenance', 'Tea & refreshments', 'Other']) {
    await prisma.expenseCategory.upsert({ where: { name }, create: { name }, update: {} });
  }
  await prisma.customerGroup.upsert({ where: { name: 'Retail' }, create: { name: 'Retail', priceType: 'retail' }, update: {} });
  await prisma.customerGroup.upsert({ where: { name: 'Wholesale' }, create: { name: 'Wholesale', priceType: 'wholesale' }, update: {} });
  log('✔ units, tax classes, expense categories, customer groups');
}

if (require.main === module) {
  seedBase()
    .then(() => prisma.$disconnect())
    .catch(async (e) => {
      console.error(e);
      await prisma.$disconnect();
      process.exit(1);
    });
}
