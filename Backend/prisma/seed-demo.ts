/**
 * Demo data (development / training only — never on a live shop database).
 *
 * ~200 Sri Lankan grocery products, 15 categories, 10 brands, 10 suppliers, 30 customers
 * (10 credit accounts: ok / due soon / overdue / blocked / near limit), 60 days of sales on
 * TILL-1 with daily closed sessions, returns, voids, credit payments, GRNs with batches
 * (some near expiry) and expenses.
 *
 * Every transaction goes through the real services, so ledgers, batches, balances and
 * Z-reports are consistent. Afterwards each chunk's timestamps are moved back to its demo day
 * (rows are matched by their time-ordered UUID v7 ids).
 *
 *   npm run db:seed && npm run db:seed:demo
 */
import { prisma } from '../src/db/prisma';
import { ean13CheckDigit } from '../src/lib/barcode';
import { addDays, businessDate, dateOnly, daysBetween, startOfBusinessDay, ymdCompact } from '../src/lib/dates';
import { PERMISSIONS } from '../src/lib/permissions';
import { pinFingerprint } from '../src/lib/tokens';
import type { Actor } from '../src/middleware/auth';
import { hashSecret } from '../src/modules/auth/service';
import { ensureCreditAccount, quickCredit, receivePayment, refreshAccountStatuses, updateAccount, verify } from '../src/modules/credit/service';
import { createGrn } from '../src/modules/grns/service';
import { createReturn, voidSale } from '../src/modules/returns/service';
import { createSale, quote } from '../src/modules/sales/service';
import { closeSession, openSession, sessionReport } from '../src/modules/sessions/service';
import { getSettings, invalidateSettingsCache, updateSettings } from '../src/modules/settings/service';
import { paySupplier } from '../src/modules/suppliers/service';
import { seedBase } from './seed';

const DAYS = 60;

// ── deterministic random ──
let seed = 20261119;
const rnd = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

// ── catalogue ──
type P = [name: string, rupees: number, unit: string, opts?: { weight?: boolean; batches?: boolean; pack?: number; credit?: boolean }];
const CATALOG: Record<string, P[]> = {
  'Rice & Grains': [
    ['Samba Rice', 260, 'kg', { weight: true }], ['Keeri Samba Rice', 310, 'kg', { weight: true }], ['Nadu Rice', 220, 'kg', { weight: true }],
    ['Red Raw Rice', 235, 'kg', { weight: true }], ['Suduru Samba', 330, 'kg', { weight: true }], ['Basmati Rice 1kg', 890, 'pack'],
    ['Samba Rice 5kg Bag', 1290, 'pack'], ['Nadu Rice 10kg Bag', 2150, 'pack'], ['Kurakkan Flour 500g', 340, 'pack'], ['Green Gram 500g', 420, 'pack'],
    ['Oats 500g', 650, 'pack'], ['Semolina 500g', 280, 'pack'], ['Corn Flakes 375g', 980, 'pack'],
  ],
  'Dhal & Pulses': [
    ['Red Dhal (Mysore)', 360, 'kg', { weight: true }], ['Red Dhal 1kg Pack', 395, 'pack'], ['Chickpeas 500g', 390, 'pack'], ['Cowpea 500g', 360, 'pack'],
    ['Soya Meat 90g', 120, 'pack'], ['Soya Meat Chicken 90g', 135, 'pack'], ['Toor Dhal 500g', 410, 'pack'], ['Kadala 1kg', 720, 'pack'],
    ['Moong Dhal 500g', 460, 'pack'], ['Soya Meat 250g', 290, 'pack'], ['Black Gram 500g', 480, 'pack'], ['Mixed Lentils 500g', 430, 'pack'],
  ],
  'Sugar & Salt': [
    ['White Sugar', 255, 'kg', { weight: true }], ['Brown Sugar', 310, 'kg', { weight: true }], ['White Sugar 1kg Pack', 275, 'pack'],
    ['Table Salt 400g', 90, 'pack'], ['Crystal Salt 1kg', 120, 'pack'], ['Jaggery (Kithul) 250g', 380, 'pack'], ['Treacle Kithul 350ml', 690, 'pcs'],
    ['Sugar Cubes 500g', 340, 'pack'], ['Coconut Treacle 750ml', 950, 'pcs'], ['Iodised Salt 1kg', 140, 'pack'], ['Brown Sugar 500g Pack', 175, 'pack'],
  ],
  'Flour & Baking': [
    ['Wheat Flour', 210, 'kg', { weight: true }], ['Wheat Flour 1kg Pack', 230, 'pack'], ['Rice Flour (White) 1kg', 290, 'pack'],
    ['String Hopper Flour 700g', 360, 'pack'], ['Baking Powder 100g', 180, 'pack'], ['Custard Powder 100g', 220, 'pack'], ['Yeast 10g', 85, 'pack'],
    ['Corn Flour 400g', 260, 'pack'], ['Self Raising Flour 1kg', 420, 'pack'], ['Vanilla Essence 28ml', 150, 'pcs'], ['Icing Sugar 500g', 330, 'pack'],
    ['Red Rice Flour 1kg', 320, 'pack'],
  ],
  'Tea & Coffee': [
    ['Ceylon Black Tea 100g', 340, 'pack'], ['Ceylon Black Tea 200g', 640, 'pack'], ['Ceylon Black Tea 400g', 1190, 'pack'], ['Tea Bags 50s', 520, 'pack'],
    ['Green Tea Bags 25s', 450, 'pack'], ['Instant Coffee 50g', 780, 'pcs'], ['Coffee Powder 100g', 690, 'pack'], ['Malted Drink 400g', 1150, 'pcs'],
    ['Cocoa Powder 100g', 590, 'pack'], ['Ginger Tea 25s', 420, 'pack'], ['Dust Tea 1kg', 2250, 'pack'], ['3-in-1 Coffee 10s', 560, 'pack'],
  ],
  'Milk & Dairy': [
    ['Full Cream Milk Powder 400g', 1150, 'pack'], ['Full Cream Milk Powder 1kg', 2750, 'pack'], ['Fresh Milk 1L', 590, 'pcs', { batches: true }],
    ['Fresh Milk 180ml', 140, 'pcs', { batches: true }], ['Set Yoghurt 80g', 85, 'pcs', { batches: true }], ['Curd 1L Clay Pot', 750, 'pcs', { batches: true }],
    ['Butter 200g', 990, 'pcs', { batches: true }], ['Cheese Slices 10s', 1290, 'pack', { batches: true }], ['Flavoured Milk 180ml', 160, 'pcs', { batches: true }],
    ['Condensed Milk 510g', 520, 'pcs'], ['Ice Cream 1L Vanilla', 890, 'pcs', { batches: true }], ['Ghee 200ml', 1350, 'pcs'], ['Skim Milk Powder 400g', 990, 'pack'],
  ],
  'Biscuits & Snacks': [
    ['Cream Crackers 190g', 230, 'pack'], ['Cream Crackers 490g', 560, 'pack'], ['Marie Biscuits 80g', 120, 'pack'], ['Chocolate Cream Biscuits 100g', 210, 'pack'],
    ['Lemon Puff 200g', 290, 'pack'], ['Ginger Nuts 160g', 260, 'pack'], ['Potato Chips 50g', 190, 'pack'], ['Murukku 100g', 180, 'pack'],
    ['Mixture 200g', 320, 'pack'], ['Peanuts Roasted 100g', 220, 'pack'], ['Wafers Vanilla 150g', 250, 'pack'], ['Chocolate Bar 50g', 290, 'pcs', { credit: false }],
    ['Cashew Nuts 100g', 850, 'pack'], ['Kokis 150g', 250, 'pack'],
  ],
  'Soap & Detergent': [
    ['Washing Powder 1kg', 690, 'pack'], ['Washing Powder 500g', 370, 'pack'], ['Bar Soap Laundry 120g', 95, 'pcs'], ['Dishwash Liquid 500ml', 450, 'pcs'],
    ['Dishwash Bar 400g', 220, 'pcs'], ['Floor Cleaner 1L', 680, 'pcs'], ['Toilet Cleaner 500ml', 590, 'pcs'], ['Bleach 1L', 420, 'pcs'],
    ['Fabric Softener 1L', 790, 'pcs'], ['Glass Cleaner 500ml', 520, 'pcs'], ['Liquid Detergent 1L', 980, 'pcs'], ['Scouring Pads 3s', 150, 'pack'],
  ],
  'Personal Care': [
    ['Bath Soap Sandalwood 100g', 165, 'pcs'], ['Bath Soap Herbal 100g', 155, 'pcs'], ['Toothpaste 120g', 330, 'pcs'], ['Toothbrush Medium', 180, 'pcs'],
    ['Shampoo 180ml', 690, 'pcs'], ['Shampoo Sachet', 25, 'pcs'], ['Coconut Hair Oil 100ml', 290, 'pcs'], ['Talcum Powder 100g', 320, 'pcs'],
    ['Sanitary Napkins 10s', 450, 'pack'], ['Baby Soap 75g', 210, 'pcs'], ['Face Wash 100ml', 790, 'pcs'], ['Razor Disposable 2s', 260, 'pack'],
    ['Body Lotion 200ml', 890, 'pcs'],
  ],
  Vegetables: [
    ['Carrot', 320, 'kg', { weight: true }], ['Leeks', 280, 'kg', { weight: true }], ['Beans', 450, 'kg', { weight: true }], ['Cabbage', 180, 'kg', { weight: true }],
    ['Tomato', 360, 'kg', { weight: true }], ['Potato', 290, 'kg', { weight: true }], ['Big Onion', 310, 'kg', { weight: true }], ['Red Onion', 520, 'kg', { weight: true }],
    ['Garlic', 890, 'kg', { weight: true }], ['Green Chilli', 680, 'kg', { weight: true }], ['Brinjal', 300, 'kg', { weight: true }], ['Pumpkin', 150, 'kg', { weight: true }],
    ['Okra (Bandakka)', 380, 'kg', { weight: true }], ['Beetroot', 260, 'kg', { weight: true }], ['Ginger', 950, 'kg', { weight: true }], ['Lime', 600, 'kg', { weight: true }],
  ],
  Fruits: [
    ['Banana (Ambul)', 280, 'kg', { weight: true }], ['Banana (Kolikuttu)', 420, 'kg', { weight: true }], ['Papaya', 220, 'kg', { weight: true }],
    ['Pineapple', 350, 'kg', { weight: true }], ['Mango (Karthakolomban)', 650, 'kg', { weight: true }], ['Apple Imported', 1450, 'kg', { weight: true }],
    ['Orange Imported', 1250, 'kg', { weight: true }], ['Watermelon', 180, 'kg', { weight: true }], ['King Coconut', 150, 'pcs'], ['Coconut', 160, 'pcs'],
    ['Avocado', 480, 'kg', { weight: true }], ['Grapes', 1890, 'kg', { weight: true }],
  ],
  Bakery: [
    ['Sandwich Bread 450g', 230, 'pcs', { batches: true }], ['Kurakkan Bread', 260, 'pcs', { batches: true }], ['Tea Bun', 70, 'pcs', { batches: true }],
    ['Fish Bun', 120, 'pcs', { batches: true }], ['Butter Cake 400g', 690, 'pcs', { batches: true }], ['Rusks 200g', 280, 'pack'],
    ['Roast Paan', 140, 'pcs', { batches: true }], ['Swiss Roll', 390, 'pcs', { batches: true }], ['Hot Dog Buns 6s', 320, 'pack', { batches: true }],
    ['Kimbula Bun', 80, 'pcs', { batches: true }], ['Biscuit Pudding Cup', 220, 'pcs', { batches: true }], ['Muffin Chocolate', 180, 'pcs', { batches: true }],
  ],
  'Eggs & Meat': [
    ['Eggs (each)', 48, 'pcs', { batches: true }], ['Eggs Tray (30)', 1380, 'pack', { batches: true }], ['Chicken Whole (Frozen)', 1250, 'kg', { weight: true, batches: true }],
    ['Chicken Breast', 1650, 'kg', { weight: true, batches: true }], ['Sausages Chicken 500g', 890, 'pack', { batches: true }], ['Canned Fish 425g', 590, 'pcs'],
    ['Dried Sprats 250g', 450, 'pack'], ['Maldive Fish 100g', 590, 'pack'], ['Canned Tuna 185g', 690, 'pcs'], ['Meat Balls 400g', 790, 'pack', { batches: true }],
    ['Dried Fish (Katta) 250g', 650, 'pack'], ['Eggs 10 Pack', 470, 'pack', { batches: true }],
  ],
  Beverages: [
    ['Cola 1.5L', 390, 'pcs', { pack: 6 }], ['Orange Soda 1.5L', 360, 'pcs', { pack: 6 }], ['Ginger Beer 400ml', 190, 'pcs', { pack: 12 }],
    ['Cream Soda 400ml', 180, 'pcs', { pack: 12 }], ['Mineral Water 1.5L', 130, 'pcs', { pack: 12 }], ['Mineral Water 500ml', 80, 'pcs', { pack: 24 }],
    ['Fruit Cordial Orange 750ml', 690, 'pcs'], ['Energy Drink 250ml', 350, 'pcs', { pack: 24, credit: false }], ['Mango Nectar 1L', 490, 'pcs'],
    ['Faluda Mix 400ml', 520, 'pcs'], ['Soda Water 1L', 150, 'pcs', { pack: 12 }], ['Iced Coffee 180ml', 180, 'pcs', { batches: true }],
  ],
  'Spices & Condiments': [
    ['Chilli Powder 100g', 260, 'pack'], ['Curry Powder (Roasted) 100g', 290, 'pack'], ['Turmeric Powder 50g', 160, 'pack'], ['Pepper Powder 50g', 290, 'pack'],
    ['Cinnamon Sticks 50g', 390, 'pack'], ['Cardamom 25g', 490, 'pack'], ['Mustard Seeds 100g', 150, 'pack'], ['Coconut Milk Powder 300g', 590, 'pack'],
    ['Coconut Oil 1L', 890, 'pcs'], ['Coconut Oil 375ml', 360, 'pcs'], ['Vegetable Oil 1L', 760, 'pcs'], ['Tomato Sauce 400g', 390, 'pcs'],
    ['Chilli Paste 200g', 350, 'pcs'], ['Soy Sauce 200ml', 240, 'pcs'], ['Vinegar 375ml', 140, 'pcs'], ['Lunu Miris 150g', 260, 'pack'],
  ],
};
const BRANDS = ['Lanka Fresh', 'Ceylon Gold', 'Island Choice', 'Sunrise Foods', 'Green Valley', 'Royal Harvest', 'Pure Life', 'Golden Leaf', 'Ocean Breeze', 'Hill Country'];
const SUPPLIERS = [
  ['Colombo Wholesale Traders', 'Ruwan Jayasuriya', '0112345671'], ['Kandy Rice Mills', 'Sarath Bandara', '0812234567'], ['Dambulla Veg Centre', 'Nimal Herath', '0662284455'],
  ['Island Dairy Distributors', 'Chamari Perera', '0112987654'], ['Southern Spice Co.', 'Dinesh Wickrama', '0912245678'], ['CleanHome Lanka', 'Priyanka Silva', '0114567890'],
  ['Hill Bakers', 'Kamal Fonseka', '0522234455'], ['Lanka Beverages', 'Asanka Dias', '0113456789'], ['Ocean Foods', 'Fathima Rizwan', '0312245566'], ['Tea Estates Direct', 'Lalith Rajapaksha', '0522245678'],
];
const SUPPLIER_FOR: Record<string, number> = {
  'Rice & Grains': 1, 'Dhal & Pulses': 0, 'Sugar & Salt': 0, 'Flour & Baking': 0, 'Tea & Coffee': 9, 'Milk & Dairy': 3, 'Biscuits & Snacks': 0,
  'Soap & Detergent': 5, 'Personal Care': 5, Vegetables: 2, Fruits: 2, Bakery: 6, 'Eggs & Meat': 8, Beverages: 7, 'Spices & Condiments': 4,
};
const FIRST = ['Nimal', 'Kamala', 'Sunil', 'Chandrika', 'Ruwan', 'Dilani', 'Mohamed', 'Fathima', 'Kumar', 'Priya', 'Saman', 'Anoma', 'Tharindu', 'Ishara', 'Lakshman', 'Nadeesha', 'Rizwan', 'Shanthi', 'Ajith', 'Malini', 'Pradeep', 'Sewwandi', 'Chaminda', 'Thilini', 'Roshan', 'Hasini', 'Gayan', 'Nirmala', 'Suresh', 'Kavindi'];
const LAST = ['Perera', 'Silva', 'Fernando', 'Jayawardena', 'Bandara', 'Rathnayake', 'Fazal', 'Kumarasinghe', 'Rajan', 'Wickramasinghe'];

type CreditPlan = 'ok' | 'due_soon' | 'overdue' | 'blocked' | 'near_limit';
const CREDIT_PLANS: CreditPlan[] = ['ok', 'ok', 'ok', 'due_soon', 'due_soon', 'overdue', 'overdue', 'blocked', 'near_limit', 'near_limit'];

const fullActor = (u: { id: string; name: string; username: string; roleId: string }, roleName: string, registerId: string, outletId: string): Actor => ({
  userId: u.id,
  name: u.name,
  username: u.username,
  roleId: u.roleId,
  roleName,
  permissions: new Set(PERMISSIONS),
  registerId,
  outletId,
  ip: '127.0.0.1',
  overrideToken: null,
});

// ── time shifting ──
const APPEND_ONLY = ['credit_ledger', 'stock_movements', 'sale_payments', 'credit_payments', 'credit_payment_allocations', 'cash_movements', 'supplier_ledger', 'gift_card_transactions', 'loyalty_transactions', 'supplier_payment_allocations', 'supplier_payments', 'audit_logs'];
const SHIFT: [table: string, col: string][] = [
  ['sales', 'created_at'], ['returns', 'created_at'], ['stock_movements', 'at'], ['stock_batches', 'created_at'], ['credit_ledger', 'at'],
  ['credit_bills', 'created_at'], ['credit_payments', 'created_at'], ['cash_movements', 'at'], ['register_sessions', 'opened_at'], ['audit_logs', 'at'],
  ['gift_card_transactions', 'at'], ['loyalty_transactions', 'at'], ['grns', 'created_at'], ['supplier_ledger', 'at'], ['supplier_payments', 'created_at'],
  ['expenses', 'created_at'], ['stock_adjustments', 'created_at'], ['purchase_orders', 'created_at'],
];
const uuidFloor = (ms: number) => {
  const h = ms.toString(16).padStart(12, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-7000-8000-000000000000`;
};

async function setTriggers(enabled: boolean) {
  for (const t of APPEND_ONLY) await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ${enabled ? 'ENABLE' : 'DISABLE'} TRIGGER "${t}_append_only"`);
}

/** Run `fn` and move every row it created to `day`, spread over [startHour, startHour + spanHours). */
async function chunk<T>(realToday: string, day: string, tz: string, startHour: number, spanHours: number, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now() - 2;
  const result = await fn();
  const t1 = Date.now() + 2;
  const floor = uuidFloor(t0);
  const target = new Date(startOfBusinessDay(day, tz).getTime() + startHour * 3600_000);
  const k = (spanHours * 3600_000) / Math.max(1, t1 - t0);
  const shiftDays = daysBetween(day, realToday);
  const realTag = `-${ymdCompact(realToday)}-`;
  const dayTag = `-${ymdCompact(day)}-`;
  for (const [table, col] of SHIFT) {
    await prisma.$executeRawUnsafe(
      `UPDATE "${table}" SET "${col}" = $1::timestamptz + ((demo_uuid_ms(id) - $2::bigint) * $3::float8) * interval '1 millisecond' WHERE id >= $4::uuid`,
      target,
      t0,
      k,
      floor,
    );
  }
  const d = dateOnly(day);
  await prisma.$executeRawUnsafe(`UPDATE sales SET business_date = $1, receipt_no = replace(receipt_no, $2, $3) WHERE id >= $4::uuid`, d, realTag, dayTag, floor);
  await prisma.$executeRawUnsafe(`UPDATE returns SET business_date = $1, receipt_no = replace(receipt_no, $2, $3) WHERE id >= $4::uuid`, d, realTag, dayTag, floor);
  await prisma.$executeRawUnsafe(`UPDATE expenses SET business_date = $1 WHERE id >= $2::uuid`, d, floor);
  await prisma.$executeRawUnsafe(`UPDATE register_sessions SET business_date = $1 WHERE id >= $2::uuid`, d, floor);
  await prisma.$executeRawUnsafe(`UPDATE credit_bills SET due_date = due_date - $1::int WHERE id >= $2::uuid`, shiftDays, floor);
  await prisma.$executeRawUnsafe(`UPDATE grns SET due_date = due_date - $1::int, invoice_date = $2 WHERE id >= $3::uuid`, shiftDays, d, floor);
  return result;
}

async function main() {
  const existing = await prisma.product.count();
  if (existing > 0 && !process.argv.includes('--force')) {
    console.error(`The database already has ${existing} products. Demo data is for an EMPTY development database.\nRun it on a fresh database (or pass --force).`);
    process.exit(1);
  }
  await seedBase({ quiet: true });
  const settings = await getSettings();
  const tz = settings.locale.timezone;
  const realToday = businessDate(new Date(), tz);

  const outlet = await prisma.outlet.findUniqueOrThrow({ where: { code: 'MAIN' } });
  const register = await prisma.register.findUniqueOrThrow({ where: { code: 'TILL-1' } });
  const roles = Object.fromEntries((await prisma.role.findMany()).map((r) => [r.name, r.id]));
  const adminUser = await prisma.user.findUniqueOrThrow({ where: { username: 'admin' } });
  const admin = fullActor(adminUser, 'Admin', register.id, outlet.id);
  await updateSettings(admin, {
    shop: { name: 'GrocerEase Demo Mart', address: '123 Galle Road, Colombo 03', phone: '011 234 5678', regNo: 'PV 00012345', receiptFooter: 'Thank you! Please come again. ස්තූතියි!' },
    credit: { blockWhenOverdue: false },
    targets: { dailySales: 15000000, monthlySales: 450000000 },
  });

  const mkUser = async (name: string, username: string, role: string, pin: string) =>
    prisma.user.upsert({
      where: { username },
      create: { name, username, passwordHash: await hashSecret(`${username}123!`), pinHash: await hashSecret(pin), pinFingerprint: pinFingerprint(pin), roleId: roles[role], outletId: outlet.id },
      update: {},
    });
  const cashiers = [await mkUser('Kasun Perera', 'kasun', 'Cashier', '1111'), await mkUser('Nirosha Silva', 'nirosha', 'Cashier', '3333')];
  const managerUser = await mkUser('Mala Fernando', 'mala', 'Manager', '2222');
  const manager = fullActor(managerUser, 'Manager', register.id, outlet.id);
  const cashierActors = cashiers.map((c) => fullActor(c, 'Cashier', register.id, outlet.id));
  console.log('✔ users: kasun/kasun123! (PIN 1111), nirosha/nirosha123! (PIN 3333), mala/mala123! (PIN 2222, manager)');

  // Master data
  const units = Object.fromEntries((await prisma.unit.findMany()).map((u) => [u.code, u.id]));
  const brandIds = await Promise.all(BRANDS.map((name) => prisma.brand.upsert({ where: { name }, create: { name }, update: {} }).then((b) => b.id)));
  const supplierRows = await Promise.all(SUPPLIERS.map(([name, contactPerson, phone]) => prisma.supplier.create({ data: { name, contactPerson, phone, paymentTermDays: pick([14, 30, 30, 45]) } })));
  const products: { id: string; name: string; price: number; weight: boolean; batches: boolean; cat: string; supplierId: string }[] = [];
  let plu = 1;
  let ean = 1;
  let sort = 0;
  for (const [catName, items] of Object.entries(CATALOG)) {
    const cat = await prisma.category.create({ data: { name: catName, sort: sort++ } });
    for (const [name, rupees, unit, o = {}] of items) {
      const price = rupees * 100;
      const cost = Math.round(price * (0.72 + rnd() * 0.12));
      const first12 = `479${String(ean++).padStart(9, '0')}`;
      const barcodes = o.weight ? [] : [{ code: first12 + ean13CheckDigit(first12), packQty: '1' }];
      if (o.pack) {
        const p12 = `479${String(ean++).padStart(9, '0')}`;
        barcodes.push({ code: p12 + ean13CheckDigit(p12), packQty: String(o.pack) });
      }
      const p = await prisma.product.create({
        data: {
          sku: `SKU${String(products.length + 1).padStart(4, '0')}`,
          name,
          categoryId: cat.id,
          brandId: o.weight ? null : pick(brandIds),
          unitId: units[unit],
          soldByWeight: !!o.weight,
          pluCode: o.weight ? String(plu++).padStart(5, '0') : null,
          costPrice: BigInt(cost),
          sellingPrice: BigInt(price),
          mrp: o.weight ? null : BigInt(Math.round(price * 1.05)),
          wholesalePrice: BigInt(Math.round(price * 0.94)),
          reorderLevel: o.weight ? '10.000' : String(int(5, 15)),
          reorderQty: o.weight ? '40.000' : String(int(24, 60)),
          trackBatches: !!o.batches,
          creditAllowed: o.credit ?? true,
          isFavourite: rnd() < 0.08,
          barcodes: { create: barcodes },
        },
      });
      const supplierId = supplierRows[SUPPLIER_FOR[catName]].id;
      await prisma.productSupplier.create({ data: { productId: p.id, supplierId, lastCost: BigInt(cost) } });
      products.push({ id: p.id, name, price, weight: !!o.weight, batches: !!o.batches, cat: catName, supplierId });
    }
  }
  console.log(`✔ ${products.length} products, ${Object.keys(CATALOG).length} categories, ${BRANDS.length} brands, ${SUPPLIERS.length} suppliers`);

  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION demo_uuid_ms(u uuid) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT ('x' || substr(replace(u::text, '-', ''), 1, 12))::bit(48)::bigint $$`);
  await setTriggers(false);
  try {
    const grnFor = async (supplierId: string, day: string, fresh: boolean) => {
      const items = products.filter((p) => p.supplierId === supplierId);
      const lines = items.map((p) => ({
        productId: p.id,
        qty: p.weight ? int(30, 80) : int(fresh ? 40 : 15, fresh ? 160 : 60),
        freeQty: !p.weight && rnd() < 0.15 ? int(1, 4) : 0,
        unitCost: Math.round(p.price * (0.72 + rnd() * 0.1)),
        batchNo: p.batches ? `B${ymdCompact(day).slice(2)}${int(10, 99)}` : undefined,
        expiryDate: p.batches ? addDays(day, p.cat === 'Bakery' ? int(4, 7) : p.cat === 'Milk & Dairy' ? int(10, 40) : int(20, 120)) : undefined,
      }));
      return createGrn(admin, { supplierId, invoiceNo: `INV-${int(10000, 99999)}`, lines });
    };

    // Opening stock 61 days ago
    const day0 = addDays(realToday, -(DAYS + 1));
    for (const s of supplierRows) await chunk(realToday, day0, tz, 9, 2, () => grnFor(s.id, day0, true));
    console.log('✔ opening stock received');

    // Customers
    const customers: { id: string; plan?: CreditPlan }[] = [];
    for (let i = 0; i < 30; i++) {
      const name = `${FIRST[i]} ${LAST[i % LAST.length]}`;
      const phone = `07${int(0, 8)}${String(1000000 + i * 7919).slice(0, 7)}`;
      if (i < 10) {
        const plan = CREDIT_PLANS[i];
        const limit = plan === 'near_limit' ? 1000000 : pick([500000, 750000, 1000000]);
        const r = await chunk(realToday, day0, tz, 12, 1, () => quickCredit(admin, { name, phone, nic: `${int(60, 99)}${int(1000000, 9999999)}V`, address: `${int(1, 200)}, Main Street, Colombo`, limit }));
        customers.push({ id: r.customer.id, plan });
      } else {
        const c = await prisma.customer.create({ data: { name, phone, address: rnd() < 0.5 ? 'Colombo' : null } });
        // Every registered customer is a credit customer; these ones just haven't used it yet.
        await ensureCreditAccount(prisma, c.id, settings);
        customers.push({ id: c.id });
      }
    }
    const creditCustomers = customers.filter((c) => c.plan);
    console.log('✔ 30 credit customers (10 with credit history)');

    const expenseCats = await prisma.expenseCategory.findMany();
    let salesCount = 0;
    for (let d = DAYS; d >= 1; d--) {
      const day = addDays(realToday, -d);
      await prisma.$executeRaw`DELETE FROM receipt_sequences WHERE business_date = ${dateOnly(realToday)}::date`;
      await prisma.$executeRaw`DELETE FROM doc_sequences WHERE key = ${`RET-${register.code}-${ymdCompact(realToday)}`}`;
      const cashier = cashierActors[d % 2];
      const session = await chunk(realToday, day, tz, 7.5, 0.1, () => openSession(cashier, { openingFloat: 500000 }));

      // Weekly restock per supplier (fresh items every 3 days)
      for (const [i, s] of supplierRows.entries()) {
        const freshSupplier = [2, 3, 6].includes(i);
        if ((freshSupplier && d % 3 === i % 3) || (!freshSupplier && d % 7 === i % 7)) {
          const grn = await chunk(realToday, day, tz, 8, 0.5, () => grnFor(s.id, d <= 4 ? realToday : day, false));
          if (rnd() < 0.6) await chunk(realToday, day, tz, 8.6, 0.1, () => paySupplier(admin, s.id, { amount: Number(grn.total), method: pick(['bank', 'cash', 'bank']) }));
        }
      }

      const weekend = [0, 6].includes(dateOnly(day).getUTCDay());
      const nSales = int(weekend ? 32 : 24, weekend ? 46 : 36);
      const slots = [8, 11, 14, 17];
      const per = Math.ceil(nSales / slots.length);
      for (const startHour of slots) {
        await chunk(realToday, day, tz, startHour, 2.9, async () => {
          for (let i = 0; i < per; i++) {
            const nLines = int(1, 6);
            const lines = Array.from({ length: nLines }, () => {
              const p = pick(products);
              return { productId: p.id, qty: p.weight ? Math.round((0.25 + rnd() * 2) * 1000) / 1000 : int(1, rnd() < 0.8 ? 2 : 6) };
            }).filter((l, idx, arr) => arr.findIndex((x) => x.productId === l.productId) === idx);
            const r = rnd();
            const plannedCredit = creditCustomers.filter((c) => {
              if (c.plan === 'ok') return rnd() < 0.08;
              if (c.plan === 'overdue') return d > 30 && d < 50 && rnd() < 0.1;
              if (c.plan === 'blocked') return d > 35 && rnd() < 0.08;
              if (c.plan === 'due_soon') return d === 12 && i === 0;
              if (c.plan === 'near_limit') return d <= 10 && rnd() < 0.05;
              return false;
            });
            const creditCustomer = plannedCredit[0];
            const customerId = creditCustomer ? creditCustomer.id : r < 0.25 ? pick(customers.slice(10)).id : null;
            const q = await quote(cashier, { lines, customerId, paymentMethods: creditCustomer ? ['credit'] : ['cash'] });
            const total = Number(q.total);
            let payments: any[];
            if (creditCustomer) {
              const acc = await prisma.creditAccount.findUniqueOrThrow({ where: { customerId: creditCustomer.id } });
              const room = Number(acc.creditLimit - acc.balance);
              const cap = Math.min(Number(q.creditAllowedTotal), room - (creditCustomer.plan === 'near_limit' ? 60000 : 0));
              if (cap <= 0) payments = [{ method: 'cash', amount: total }];
              else if (cap >= total) payments = [{ method: 'credit', amount: total }];
              else payments = [{ method: 'credit', amount: cap }, { method: 'cash', amount: total - cap }];
            } else if (r < 0.62) {
              const tendered = Math.ceil(total / 10000) * 10000 + (rnd() < 0.3 ? 50000 : 0);
              payments = [{ method: 'cash', amount: total, tendered: Math.max(tendered, total) }];
            } else if (r < 0.88) payments = [{ method: 'card', amount: total, reference: `**** ${int(1000, 9999)}` }];
            else payments = [{ method: 'qr', amount: total, reference: `LQR${int(100000, 999999)}` }];
            const res = await createSale(cashier, { clientSaleId: crypto.randomUUID(), sessionId: session.id, customerId, lines, payments, total });
            salesCount++;
            if (rnd() < 0.012) await voidSale(manager, res.sale.id, 'Customer cancelled at the till');
            else if (rnd() < 0.03 && payments[0].method === 'cash') {
              await createReturn(manager, res.sale.id, { lines: [{ saleLineId: res.sale.lines[0].id, qty: Number(res.sale.lines[0].qty) }], reason: pick(['Damaged pack', 'Wrong item', 'Expired']), restock: rnd() < 0.6, refundMethod: 'cash', sessionId: session.id });
            }
          }
        });
      }

      // Credit collections ("ok" customers settle weekly; "near_limit" pays a little)
      await chunk(realToday, day, tz, 19.5, 0.5, async () => {
        for (const c of creditCustomers) {
          const acc = await prisma.creditAccount.findUniqueOrThrow({ where: { customerId: c.id } });
          if (acc.balance <= 0n) continue;
          if (c.plan === 'ok' && d % 7 === 0) await receivePayment(cashier, c.id, { tenders: [{ method: 'cash', amount: Number(acc.balance) }], sessionId: session.id });
          if (c.plan === 'blocked' && d % 15 === 0 && d > 30) await receivePayment(cashier, c.id, { tenders: [{ method: 'cash', amount: Math.min(Number(acc.balance), 50000) }], sessionId: session.id });
        }
        if (d % 3 === 0) {
          const cat = pick(expenseCats);
          const amount = int(5, 40) * 10000;
          await prisma.$transaction(async (tx) => {
            const e = await tx.expense.create({ data: { categoryId: cat.id, amount: BigInt(amount), method: 'cash', paidFromSessionId: session.id, note: `${cat.name} (demo)`, userId: managerUser.id, businessDate: dateOnly(day) } });
            await tx.cashMovement.create({ data: { sessionId: session.id, type: 'expense', amount: BigInt(amount), reason: cat.name, refId: e.id, userId: managerUser.id } });
          });
        }
      });

      // Close the day with a small, realistic variance.
      await chunk(realToday, day, tz, 21, 0.2, async () => {
        const rep = await sessionReport(prisma, session.id);
        const variance = rnd() < 0.7 ? 0 : pick([-5000, -2000, -1000, 1000, 2000, -60000]);
        await closeSession(manager, session.id, { countedCash: Number(rep.cash.expected) + variance, note: variance ? 'Counted twice' : undefined });
      });
      await prisma.$executeRaw`UPDATE register_sessions SET closed_at = ${new Date(startOfBusinessDay(day, tz).getTime() + 21.3 * 3600_000)} WHERE id = ${session.id}::uuid`;
      if (d % 10 === 0) console.log(`  … ${day} done (${salesCount} sales so far)`);
    }

    await prisma.$executeRaw`DELETE FROM receipt_sequences WHERE business_date = ${dateOnly(realToday)}::date`;
    await prisma.$executeRaw`DELETE FROM doc_sequences WHERE key = ${`RET-${register.code}-${ymdCompact(realToday)}`}`;

    // Final credit states
    const blocked = creditCustomers.find((c) => c.plan === 'blocked');
    if (blocked) await updateAccount(admin, blocked.id, { blocked: true, blockedReason: 'Repeated late payments' });
    console.log(`✔ ${salesCount} sales over ${DAYS} days with daily Z-reports`);
  } finally {
    await setTriggers(true);
    await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS demo_uuid_ms(uuid)');
  }
  await updateSettings(admin, { credit: { blockWhenOverdue: true } });
  invalidateSettingsCache();
  await refreshAccountStatuses();
  const v = await verify();
  console.log(`✔ credit integrity check: ${v.ok ? 'OK' : `${v.mismatches.length} mismatches`} (${v.checkedAccounts} accounts)`);
  const statuses = await prisma.creditAccount.groupBy({ by: ['status'], _count: true });
  console.log('  credit account statuses:', statuses.map((s) => `${s.status}=${s._count}`).join(', '));
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await setTriggers(true).catch(() => undefined);
    await prisma.$disconnect();
    process.exit(1);
  });
