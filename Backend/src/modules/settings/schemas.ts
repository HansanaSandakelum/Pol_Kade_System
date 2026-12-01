import { z } from '../../lib/zod';

const prefixes = Array.from({ length: 10 }, (_, i) => String(20 + i));

export const SettingsSchema = z.object({
  tax: z.object({ enabled: z.boolean().default(false), pricesIncludeTax: z.boolean().default(true) }).default({}),
  rounding: z
    .object({
      enabled: z.boolean().default(false),
      nearestCents: z.number().int().min(1).default(100),
      cashOnly: z.boolean().default(true),
    })
    .default({}),
  credit: z
    .object({
      enabled: z.boolean().default(true),
      defaultLimit: z.number().int().min(0).default(500000),
      termDays: z.number().int().min(0).default(14),
      requireNic: z.boolean().default(false),
      blockWhenOverdue: z.boolean().default(true),
      overdueGraceDays: z.number().int().min(0).default(0),
      dueSoonDays: z.number().int().min(0).default(3),
      allowAdvance: z.boolean().default(false),
      reminderTemplate: z
        .string()
        .default(
          'Dear {name}, your outstanding balance at {shop} is {balance}. {overdueText}Please settle by {dueDate}. Thank you. {shopPhone}',
        ),
    })
    .default({}),
  loyalty: z
    .object({
      enabled: z.boolean().default(false),
      spendPerPoint: z.number().int().min(1).default(10000),
      pointValue: z.number().int().min(1).default(100),
      expiryDays: z.number().int().min(0).default(365),
    })
    .default({}),
  scaleBarcode: z
    .object({
      enabled: z.boolean().default(true),
      prefixes: z.array(z.string().regex(/^\d{1,3}$/)).default(prefixes),
      pluStart: z.number().int().min(0).max(12).default(2),
      pluLength: z.number().int().min(1).max(10).default(5),
      valueStart: z.number().int().min(0).max(12).default(7),
      valueLength: z.number().int().min(1).max(10).default(5),
      valueType: z.enum(['weight', 'price']).default('weight'),
      weightDivisor: z.number().positive().default(1000),
      priceDivisor: z.number().positive().default(100),
    })
    .default({}),
  stock: z.object({ allowNegativeStock: z.boolean().default(true), expiringSoonDays: z.number().int().min(1).default(30) }).default({}),
  discounts: z.object({ cashierMaxPercent: z.number().min(0).max(100).default(5) }).default({}),
  cashVarianceAlertCents: z.number().int().min(0).default(50000),
  security: z.object({ idleLockMinutes: z.number().int().min(1).default(5) }).default({}),
  /** Cloud sync (docs/SYNC.md): minutes between automatic syncs while connected. */
  sync: z.object({ intervalMinutes: z.number().int().min(1).max(60).default(2) }).default({}),
  backup: z
    .object({
      enabled: z.boolean().default(true),
      cron: z.string().default('0 22 * * *'),
      keep: z.number().int().min(1).default(30),
      secondaryPath: z.string().nullable().default(null),
      afterLastSessionClose: z.boolean().default(true),
    })
    .default({}),
  shop: z
    .object({
      name: z.string().default('GrocerEase'),
      address: z.string().default(''),
      phone: z.string().default(''),
      regNo: z.string().default(''),
      logoPath: z.string().nullable().default(null),
      receiptFooter: z.string().default('Thank you! Come again.'),
    })
    .default({}),
  locale: z
    .object({
      currency: z.string().default('LKR'),
      symbol: z.string().default('Rs.'),
      timezone: z.string().default('Asia/Colombo'),
      language: z.enum(['en', 'si', 'ta']).default('en'),
    })
    .default({}),
  targets: z.object({ dailySales: z.number().int().min(0).default(0), monthlySales: z.number().int().min(0).default(0) }).default({}),
  /** Payment methods shown at the till, in this order. */
  paymentMethods: z
    .array(
      z.object({
        method: z.enum(['cash', 'card', 'credit', 'qr', 'bank', 'gift_card', 'store_credit', 'loyalty']),
        enabled: z.boolean(),
        opensDrawer: z.boolean(),
      }),
    )
    .default([
      { method: 'cash', enabled: true, opensDrawer: true },
      { method: 'card', enabled: true, opensDrawer: false },
      { method: 'credit', enabled: true, opensDrawer: false },
      { method: 'qr', enabled: true, opensDrawer: false },
      { method: 'bank', enabled: true, opensDrawer: false },
      { method: 'gift_card', enabled: true, opensDrawer: false },
      { method: 'store_credit', enabled: true, opensDrawer: false },
      { method: 'loyalty', enabled: false, opensDrawer: false },
    ]),
  receipt: z
    .object({
      showLogo: z.boolean().default(true),
      showBarcode: z.boolean().default(true),
      showSavings: z.boolean().default(true),
      header: z.string().default(''),
      printCreditSlip: z.boolean().default(true),
      requireSignature: z.boolean().default(true),
    })
    .default({}),
});

export type Settings = z.infer<typeof SettingsSchema>;

/** PATCH body: any subset, deep-merged onto current settings and re-validated. */
export const SettingsPatch = z.record(z.any()).openapi('SettingsPatch');
