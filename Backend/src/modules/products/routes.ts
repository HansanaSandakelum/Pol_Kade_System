import { Router } from 'express';
import { validation } from '../../lib/errors';
import { route, SENT } from '../../lib/http';
import { ListResult } from '../../lib/pagination';
import { parseUpload, sendTable } from '../../lib/tabular';
import { uploadSingle } from '../../lib/upload';
import { PaginationQuery, z, zBoolQ, zCentsNonNeg, zId } from '../../lib/zod';
import * as svc from './service';

export const productsRouter = Router();
const base = '/products';
const tags = ['Products'];

export const ProductBody = z
  .object({
    sku: z.string().min(1).max(64).optional(),
    name: z.string().min(1).max(200),
    nameSi: z.string().max(200).nullable().optional(),
    nameTa: z.string().max(200).nullable().optional(),
    categoryId: zId.nullable().optional(),
    brandId: zId.nullable().optional(),
    unitId: zId.nullable().optional(),
    soldByWeight: z.boolean().optional(),
    pluCode: z.string().regex(/^\d{1,6}$/).nullable().optional(),
    costPrice: zCentsNonNeg.optional(),
    sellingPrice: zCentsNonNeg,
    mrp: zCentsNonNeg.nullable().optional(),
    wholesalePrice: zCentsNonNeg.nullable().optional(),
    taxClassId: zId.nullable().optional(),
    reorderLevel: z.number().min(0).optional(),
    reorderQty: z.number().min(0).optional(),
    trackStock: z.boolean().optional(),
    trackBatches: z.boolean().optional(),
    creditAllowed: z.boolean().optional(),
    isFavourite: z.boolean().optional(),
    active: z.boolean().optional(),
    barcodes: z.array(z.object({ code: z.string().min(1).max(64), packQty: z.number().positive().optional() })).optional(),
    supplierIds: z.array(zId).optional(),
  })
  .openapi('ProductBody');

route(productsRouter, base, {
  method: 'get',
  path: '/lookup',
  summary: 'Barcode lookup (barcode → scale barcode → SKU)',
  tags,
  query: z.object({ barcode: z.string().min(1).max(64) }),
  handler: ({ query, actor }) => svc.lookupBarcode(actor.outletId, query.barcode.trim()),
});

route(productsRouter, base, {
  method: 'get',
  path: '/lookup-index',
  summary: 'Lightweight catalogue for the POS cache (delta with ?since=)',
  tags,
  query: z.object({ since: z.string().datetime({ offset: true }).optional() }),
  handler: async ({ query, actor }) => svc.lookupIndex(actor.outletId, query.since ? new Date(query.since) : undefined),
});

route(productsRouter, base, {
  method: 'get',
  path: '/export',
  summary: 'Export products (prices in rupees)',
  tags,
  permission: 'catalog.manage',
  query: z.object({ format: z.enum(['csv', 'xlsx']).default('csv') }),
  handler: async ({ query, actor, res }) => {
    await sendTable(res, query.format, 'products', svc.PRODUCT_COLUMNS, await svc.exportRows(actor.outletId));
    return SENT;
  },
});

route(productsRouter, base, {
  method: 'get',
  path: '/labels',
  summary: 'Shelf / barcode label data',
  tags,
  query: z.object({ ids: z.string().min(1) }),
  handler: ({ query }) => svc.labels(query.ids.split(',').map((s) => s.trim()).filter(Boolean)),
});

route(productsRouter, base, {
  method: 'post',
  path: '/bulk-price-update',
  summary: 'Bulk price update (preview=true returns changes without saving)',
  tags,
  permission: 'catalog.manage',
  body: z.object({
    productIds: z.array(zId).optional(),
    categoryId: zId.optional(),
    brandId: zId.optional(),
    field: z.enum(['sellingPrice', 'wholesalePrice', 'mrp']).default('sellingPrice'),
    mode: z.enum(['percent', 'amount', 'set', 'margin_on_cost']),
    value: z.number(),
    roundToCents: z.number().int().min(1).optional(),
    preview: z.boolean().default(true),
  }),
  handler: ({ body, actor }) => svc.bulkPriceUpdate(actor, body),
});

route(productsRouter, base, {
  method: 'post',
  path: '/import',
  summary: 'Import products from CSV/XLSX (field "file"; ?dryRun=true to validate only)',
  tags,
  permission: 'catalog.manage',
  upload: uploadSingle('file'),
  query: z.object({ dryRun: zBoolQ.default('true') }),
  handler: async ({ req, query, actor }) => {
    const file = (req as any).file;
    if (!file) throw validation('Upload a CSV or XLSX file in field "file"');
    return svc.importProducts(actor, await parseUpload(file), query.dryRun);
  },
});

route(productsRouter, base, {
  method: 'get',
  path: '/',
  summary: 'List products',
  tags,
  query: PaginationQuery.extend({
    categoryId: zId.optional(),
    brandId: zId.optional(),
    active: zBoolQ.optional(),
    favourite: zBoolQ.optional(),
    lowStock: zBoolQ.optional(),
    soldByWeight: zBoolQ.optional(),
  }),
  handler: async ({ query, actor }) => {
    const r = await svc.listProducts(actor.outletId, query);
    return new ListResult(r.items, { page: query.page, pageSize: query.pageSize, total: r.total });
  },
});

route(productsRouter, base, {
  method: 'get',
  path: '/:id',
  summary: 'Get product (with batches and stock)',
  tags,
  params: z.object({ id: zId }),
  handler: ({ params, actor }) => svc.getProduct(actor.outletId, params.id),
});

route(productsRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Create product',
  tags,
  permission: 'catalog.manage',
  status: 201,
  body: ProductBody,
  handler: ({ body, actor }) => svc.createProduct(actor, body),
});

route(productsRouter, base, {
  method: 'patch',
  path: '/:id',
  summary: 'Update product (price changes are audited)',
  tags,
  permission: 'catalog.manage',
  params: z.object({ id: zId }),
  body: ProductBody.partial(),
  handler: ({ params, body, actor }) => svc.updateProduct(actor, params.id, body),
});

route(productsRouter, base, {
  method: 'delete',
  path: '/:id',
  summary: 'Soft-delete product',
  tags,
  permission: 'catalog.manage',
  params: z.object({ id: zId }),
  handler: ({ params, actor }) => svc.deleteProduct(actor, params.id),
});

route(productsRouter, base, {
  method: 'post',
  path: '/:id/image',
  summary: 'Upload product image (resized to 400px, field "file")',
  tags,
  permission: 'catalog.manage',
  params: z.object({ id: zId }),
  upload: uploadSingle('file'),
  handler: async ({ req, params, actor }) => {
    const file = (req as any).file;
    if (!file) throw validation('Upload an image in field "file"');
    if (!/^image\//.test(file.mimetype)) throw validation('File must be an image');
    return svc.saveImage(actor, params.id, file);
  },
});
