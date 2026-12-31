export const PERMISSIONS = [
  'sale.create',
  'sale.hold',
  'sale.reprint',
  'sale.discount.basic',
  'sale.discount.high',
  'sale.price_override',
  'sale.misc_item',
  'sale.void',
  'sale.return',
  'sale.return_no_receipt',
  'credit.give',
  'credit.override',
  'credit.receive_payment',
  'credit.adjust',
  'credit.limit_change',
  'credit.statement_manage',
  'session.open_close',
  'session.close_with_variance',
  'reports.view_all',
  'reports.view_own',
  'catalog.manage',
  'inventory.adjust',
  'inventory.stocktake_approve',
  'purchases.manage',
  'expenses.manage',
  'expenses.cash_out',
  'customers.manage',
  'users.manage',
  'settings.manage',
  'backup.manage',
  'data.reset',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Permissions a manager can grant on the spot with their PIN. */
export const OVERRIDABLE = new Set<string>([
  'sale.discount.basic',
  'sale.discount.high',
  'sale.price_override',
  'sale.misc_item',
  'sale.void',
  'sale.return',
  'sale.return_no_receipt',
  'credit.give',
  'credit.override',
  'credit.adjust',
  'credit.limit_change',
  'session.close_with_variance',
  'expenses.cash_out',
  'inventory.adjust',
]);

export const ROLE_MATRIX: Record<'Admin' | 'Manager' | 'Cashier', readonly string[]> = {
  Admin: PERMISSIONS,
  Manager: PERMISSIONS.filter((p) => !['users.manage', 'settings.manage', 'data.reset'].includes(p)),
  Cashier: [
    'sale.create',
    'sale.hold',
    'sale.reprint',
    'sale.discount.basic',
    'credit.give',
    'credit.receive_payment',
    'session.open_close',
    'reports.view_own',
  ],
};

/**
 * Stored role permissions plus the built-in matrix for the system roles, so permissions added in
 * a new version (e.g. data.reset) reach existing installs without re-seeding.
 */
export function effectivePermissions(role: { name: string; permissions: readonly string[] }): string[] {
  const set = new Set<string>(role.permissions);
  const matrix = ROLE_MATRIX[role.name as keyof typeof ROLE_MATRIX];
  if (matrix) for (const p of matrix) set.add(p);
  return [...set];
}
