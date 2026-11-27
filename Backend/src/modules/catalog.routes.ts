/** Simple master-data CRUD: outlets, registers, categories, brands, units, tax classes, customer groups, expense categories. */
import { crudRouter } from '../lib/crud';
import { z, zId } from '../lib/zod';

export const outletsRouter = crudRouter('/outlets', {
  model: 'outlet',
  entity: 'outlet',
  tag: 'Outlets',
  writePermission: 'settings.manage',
  searchFields: ['name', 'code'],
  createSchema: z.object({
    code: z.string().min(1).max(10).regex(/^[A-Z0-9-]+$/),
    name: z.string().min(1).max(100),
    address: z.string().max(300).nullable().optional(),
    phone: z.string().max(30).nullable().optional(),
    timezone: z.string().default('Asia/Colombo'),
  }),
});

export const registersRouter = crudRouter('/registers', {
  model: 'register',
  entity: 'register',
  tag: 'Registers',
  writePermission: 'settings.manage',
  searchFields: ['name', 'code'],
  defaultSort: { code: 'asc' },
  sortFields: ['code', 'name'],
  createSchema: z.object({
    outletId: zId,
    code: z.string().min(1).max(10).regex(/^[A-Z0-9-]+$/),
    name: z.string().min(1).max(100),
    receiptPrinterHint: z.string().max(200).nullable().optional(),
    active: z.boolean().optional(),
  }),
});

export const categoriesRouter = crudRouter('/categories', {
  model: 'category',
  entity: 'category',
  tag: 'Categories',
  writePermission: 'catalog.manage',
  softDelete: true,
  searchFields: ['name'],
  defaultSort: { sort: 'asc' },
  sortFields: ['name', 'sort'],
  include: { _count: { select: { products: true } } },
  createSchema: z.object({
    parentId: zId.nullable().optional(),
    name: z.string().min(1).max(100),
    nameSi: z.string().max(100).nullable().optional(),
    nameTa: z.string().max(100).nullable().optional(),
    sort: z.number().int().optional(),
    creditAllowed: z.boolean().optional(),
  }),
});

export const brandsRouter = crudRouter('/brands', {
  model: 'brand',
  entity: 'brand',
  tag: 'Brands',
  writePermission: 'catalog.manage',
  softDelete: true,
  searchFields: ['name'],
  createSchema: z.object({ name: z.string().min(1).max(100) }),
});

export const unitsRouter = crudRouter('/units', {
  model: 'unit',
  entity: 'unit',
  tag: 'Units',
  writePermission: 'catalog.manage',
  searchFields: ['code', 'name'],
  defaultSort: { code: 'asc' },
  sortFields: ['code', 'name'],
  createSchema: z.object({ code: z.string().min(1).max(10), name: z.string().min(1).max(50), decimals: z.number().int().min(0).max(3).default(0) }),
});

export const taxClassesRouter = crudRouter('/tax-classes', {
  model: 'taxClass',
  entity: 'tax_class',
  tag: 'Tax classes',
  writePermission: 'settings.manage',
  searchFields: ['name'],
  createSchema: z.object({ name: z.string().min(1).max(50), rateBp: z.number().int().min(0).max(10000) }),
});

export const customerGroupsRouter = crudRouter('/customer-groups', {
  model: 'customerGroup',
  entity: 'customer_group',
  tag: 'Customer groups',
  writePermission: 'customers.manage',
  searchFields: ['name'],
  createSchema: z.object({
    name: z.string().min(1).max(50),
    priceType: z.enum(['retail', 'wholesale']).default('retail'),
    discountBp: z.number().int().min(0).max(10000).default(0),
  }),
});

export const expenseCategoriesRouter = crudRouter('/expense-categories', {
  model: 'expenseCategory',
  entity: 'expense_category',
  tag: 'Expenses',
  writePermission: 'expenses.manage',
  searchFields: ['name'],
  createSchema: z.object({ name: z.string().min(1).max(100) }),
});
