import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import sharp from 'sharp';
import { env } from '../../config/env';
import { prisma, type Db } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { parseScaleBarcode, pluVariants } from '../../lib/barcode';
import { dec, q3 } from '../../lib/decimal';
import { AppError, conflict, notFound, validation } from '../../lib/errors';
import { applyBp, divRoundHalfUp, roundToNearest } from '../../lib/money';
import { rupeesToCents } from '../../lib/tabular';
import type { Pagination } from '../../lib/zod';
import type { Actor } from '../../middleware/auth';
import { getSettings } from '../settings/service';

export const productInclude = {
  barcodes: { select: { id: true, code: true, packQty: true } },
  category: { select: { id: true, name: true, creditAllowed: true } },
  brand: { select: { id: true, name: true } },
  unit: { select: { id: true, code: true, name: true, decimals: true } },
  taxClass: { select: { id: true, name: true, rateBp: true } },
} satisfies Prisma.ProductInclude;

type ProductRow = Prisma.ProductGetPayload<{ include: typeof productInclude }>;

async function stockMap(db: Db, outletId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, number>();
  const rows = await db.stockLevel.findMany({ where: { outletId, productId: { in: ids } } });
  return new Map(rows.map((r) => [r.productId, r.qty.toNumber()]));
}

export function shapeProduct(p: ProductRow, stockOnHand: number | null) {
  return {
    ...p,
    imageUrl: p.imagePath ? `/uploads/${p.imagePath}` : null,
    taxRateBp: p.taxClass?.rateBp ?? 0,
    effectiveCreditAllowed: p.creditAllowed && (p.category?.creditAllowed ?? true),
    stockOnHand,
    lowStock: p.trackStock && stockOnHand !== null && stockOnHand <= p.reorderLevel.toNumber(),
  };
}

export interface ProductListQuery extends Pagination {
  categoryId?: string;
  brandId?: string;
  active?: boolean;
  favourite?: boolean;
  lowStock?: boolean;
  soldByWeight?: boolean;
}

export async function listProducts(outletId: string, q: ProductListQuery) {
  const where: Prisma.ProductWhereInput = { deletedAt: null };
  if (q.search) {
    where.OR = [
      { name: { contains: q.search, mode: 'insensitive' } },
      { nameSi: { contains: q.search } },
      { nameTa: { contains: q.search } },
      { sku: { contains: q.search, mode: 'insensitive' } },
      { pluCode: q.search },
      { barcodes: { some: { code: q.search } } },
    ];
  }
  if (q.categoryId) where.categoryId = q.categoryId;
  if (q.brandId) where.brandId = q.brandId;
  if (q.active !== undefined) where.active = q.active;
  if (q.favourite !== undefined) where.isFavourite = q.favourite;
  if (q.soldByWeight !== undefined) where.soldByWeight = q.soldByWeight;
  if (q.lowStock) {
    const ids = await prisma.$queryRaw<{ id: string }[]>`
      SELECT p.id FROM products p LEFT JOIN stock_levels s ON s.product_id = p.id AND s.outlet_id = ${outletId}::uuid
      WHERE p.deleted_at IS NULL AND p.track_stock AND coalesce(s.qty,0) <= p.reorder_level`;
    where.id = { in: ids.map((r) => r.id) };
  }
  const [field, dir] = (q.sort ?? 'name:asc').split(':') as [string, 'asc' | 'desc'];
  const orderBy = ['name', 'sku', 'sellingPrice', 'createdAt', 'updatedAt'].includes(field) ? { [field]: dir } : { name: 'asc' as const };
  const [rows, total] = await Promise.all([
    prisma.product.findMany({ where, include: productInclude, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.product.count({ where }),
  ]);
  const stock = await stockMap(prisma, outletId, rows.map((r) => r.id));
  return { items: rows.map((r) => shapeProduct(r, stock.get(r.id) ?? 0)), total };
}

export async function getProduct(outletId: string, id: string, db: Db = prisma) {
  const p = await db.product.findFirst({ where: { id, deletedAt: null }, include: { ...productInclude, suppliers: { include: { supplier: { select: { id: true, name: true } } } } } });
  if (!p) throw notFound('Product');
  const stock = await stockMap(db, outletId, [id]);
  const batches = await db.stockBatch.findMany({
    where: { productId: id, outletId, qtyRemaining: { gt: 0 } },
    orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
  });
  return { ...shapeProduct(p, stock.get(id) ?? 0), batches };
}

export interface ProductInput {
  sku?: string;
  name: string;
  nameSi?: string | null;
  nameTa?: string | null;
  categoryId?: string | null;
  brandId?: string | null;
  unitId?: string | null;
  soldByWeight?: boolean;
  pluCode?: string | null;
  costPrice?: number;
  sellingPrice: number;
  mrp?: number | null;
  wholesalePrice?: number | null;
  taxClassId?: string | null;
  reorderLevel?: number;
  reorderQty?: number;
  trackStock?: boolean;
  trackBatches?: boolean;
  creditAllowed?: boolean;
  isFavourite?: boolean;
  active?: boolean;
  barcodes?: { code: string; packQty?: number }[];
  supplierIds?: string[];
}

function toData(i: Partial<ProductInput>) {
  const d: Record<string, unknown> = {};
  const copy = ['sku', 'name', 'nameSi', 'nameTa', 'categoryId', 'brandId', 'unitId', 'soldByWeight', 'pluCode', 'taxClassId', 'trackStock', 'trackBatches', 'creditAllowed', 'isFavourite', 'active'] as const;
  for (const k of copy) if (i[k] !== undefined) d[k] = i[k];
  for (const k of ['costPrice', 'sellingPrice'] as const) if (i[k] !== undefined) d[k] = BigInt(i[k]!);
  for (const k of ['mrp', 'wholesalePrice'] as const) if (i[k] !== undefined) d[k] = i[k] === null ? null : BigInt(i[k]!);
  for (const k of ['reorderLevel', 'reorderQty'] as const) if (i[k] !== undefined) d[k] = q3(i[k]!).toFixed(3);
  return d;
}

async function autoSku(db: Db) {
  const rows = await db.$queryRaw<{ n: bigint }[]>`
    INSERT INTO doc_sequences (key, last_seq) VALUES ('SKU', 1)
    ON CONFLICT (key) DO UPDATE SET last_seq = doc_sequences.last_seq + 1 RETURNING last_seq AS n`;
  return `P${String(rows[0].n).padStart(6, '0')}`;
}

export async function createProduct(actor: Actor, input: ProductInput) {
  return prisma.$transaction(async (tx) => {
    const data = toData(input) as Prisma.ProductUncheckedCreateInput;
    if (!data.sku) data.sku = await autoSku(tx);
    const p = await tx.product.create({
      data: {
        ...data,
        barcodes: input.barcodes?.length ? { create: input.barcodes.map((b) => ({ code: b.code, packQty: q3(b.packQty ?? 1).toFixed(3) })) } : undefined,
        suppliers: input.supplierIds?.length ? { create: input.supplierIds.map((supplierId) => ({ supplierId })) } : undefined,
      },
      include: productInclude,
    });
    await audit(tx, actor, { action: 'product.create', entity: 'product', entityId: p.id, after: p });
    return shapeProduct(p, 0);
  });
}

export async function updateProduct(actor: Actor, id: string, input: Partial<ProductInput>) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.product.findFirst({ where: { id, deletedAt: null }, include: productInclude });
    if (!before) throw notFound('Product');
    const p = await tx.product.update({ where: { id }, data: toData(input), include: productInclude });
    if (input.barcodes) {
      await tx.productBarcode.deleteMany({ where: { productId: id } });
      if (input.barcodes.length) {
        await tx.productBarcode.createMany({ data: input.barcodes.map((b) => ({ productId: id, code: b.code, packQty: q3(b.packQty ?? 1).toFixed(3) })) });
      }
    }
    if (input.supplierIds) {
      await tx.productSupplier.deleteMany({ where: { productId: id, supplierId: { notIn: input.supplierIds } } });
      for (const supplierId of input.supplierIds) {
        await tx.productSupplier.upsert({ where: { productId_supplierId: { productId: id, supplierId } }, create: { productId: id, supplierId }, update: {} });
      }
    }
    const priceChanged = (['sellingPrice', 'costPrice', 'wholesalePrice', 'mrp'] as const).some((k) => input[k] !== undefined && String(before[k]) !== String(p[k]));
    await audit(tx, actor, {
      action: priceChanged ? 'product.price_change' : 'product.update',
      entity: 'product',
      entityId: id,
      before: { sellingPrice: before.sellingPrice, costPrice: before.costPrice, wholesalePrice: before.wholesalePrice, mrp: before.mrp, name: before.name },
      after: { sellingPrice: p.sellingPrice, costPrice: p.costPrice, wholesalePrice: p.wholesalePrice, mrp: p.mrp, name: p.name },
    });
    const full = await tx.product.findUniqueOrThrow({ where: { id }, include: productInclude });
    const stock = await stockMap(tx, actor.outletId, [id]);
    return shapeProduct(full, stock.get(id) ?? 0);
  });
}

export async function deleteProduct(actor: Actor, id: string) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.product.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw notFound('Product');
    // Free unique keys so they can be reused; history keeps the product id.
    await tx.productBarcode.deleteMany({ where: { productId: id } });
    await tx.product.update({ where: { id }, data: { deletedAt: new Date(), active: false, pluCode: null, sku: `${before.sku}#del-${Date.now()}` } });
    await audit(tx, actor, { action: 'product.delete', entity: 'product', entityId: id, before });
    return { id, deleted: true };
  });
}

/** 7.1 Barcode lookup: exact barcode → scale barcode → SKU. */
export async function lookupBarcode(outletId: string, code: string) {
  const bc = await prisma.productBarcode.findUnique({ where: { code }, include: { product: { include: productInclude } } });
  const finish = async (p: ProductRow, qty: number, extra: Record<string, unknown> = {}) => {
    if (p.deletedAt || !p.active) throw notFound('Product');
    const stock = await stockMap(prisma, outletId, [p.id]);
    return { product: shapeProduct(p, stock.get(p.id) ?? 0), qty, barcode: code, ...extra };
  };
  if (bc) return finish(bc.product, bc.packQty.toNumber(), { source: 'barcode' });

  const settings = await getSettings();
  const scale = parseScaleBarcode(code, settings.scaleBarcode);
  if (scale) {
    const p = await prisma.product.findFirst({ where: { pluCode: { in: pluVariants(scale.plu) }, deletedAt: null }, include: productInclude });
    if (p) {
      if (scale.valueType === 'weight') return finish(p, q3(scale.weight!).toNumber(), { source: 'scale', valueType: 'weight' });
      const linePrice = scale.priceCents!;
      const qty = p.sellingPrice > 0n ? q3(dec(linePrice).div(p.sellingPrice.toString())).toNumber() : 1;
      return finish(p, qty, { linePrice, source: 'scale', valueType: 'price' });
    }
  }
  const bySku = await prisma.product.findFirst({ where: { sku: code, deletedAt: null }, include: productInclude });
  if (bySku) return finish(bySku, 1, { source: 'sku' });
  throw new AppError('NOT_FOUND', `No product for barcode ${code}`, { barcode: code });
}

/** Lightweight catalogue for the POS cache. `since` → only rows changed after it (incl. deletions). */
export async function lookupIndex(outletId: string, since?: Date) {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT p.id, p.name, p.name_si AS "nameSi", p.name_ta AS "nameTa", p.sku, p.plu_code AS "pluCode",
           p.selling_price AS price, p.wholesale_price AS "wholesalePrice", p.mrp, u.code AS unit,
           p.sold_by_weight AS "soldByWeight", p.category_id AS "categoryId", p.is_favourite AS "isFavourite",
           p.track_stock AS "trackStock", (p.credit_allowed AND coalesce(c.credit_allowed, true)) AS "creditAllowed",
           coalesce(t.rate_bp, 0) AS "taxRateBp", p.image_path AS "imagePath",
           coalesce(s.qty, 0) AS "stockOnHand", greatest(p.updated_at, coalesce(c.updated_at, p.updated_at)) AS "updatedAt",
           (p.active AND p.deleted_at IS NULL) AS active,
           coalesce((SELECT json_agg(json_build_object('code', b.code, 'packQty', b.pack_qty)) FROM product_barcodes b WHERE b.product_id = p.id), '[]') AS barcodes
    FROM products p
    LEFT JOIN units u ON u.id = p.unit_id
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN tax_classes t ON t.id = p.tax_class_id
    LEFT JOIN stock_levels s ON s.product_id = p.id AND s.outlet_id = ${outletId}::uuid
    WHERE (${since ?? null}::timestamptz IS NULL AND p.deleted_at IS NULL)
       OR (${since ?? null}::timestamptz IS NOT NULL AND (p.updated_at > ${since ?? null}::timestamptz OR c.updated_at > ${since ?? null}::timestamptz))
    ORDER BY p.name`;
  return {
    items: rows.map((r) => ({
      ...r,
      price: Number(r.price),
      wholesalePrice: r.wholesalePrice === null ? null : Number(r.wholesalePrice),
      mrp: r.mrp === null ? null : Number(r.mrp),
      stockOnHand: Number(r.stockOnHand),
      imageUrl: r.imagePath ? `/uploads/${r.imagePath}` : null,
      barcodes: (r.barcodes as any[]).map((b) => ({ code: b.code, packQty: Number(b.packQty) })),
    })),
    serverTime: new Date().toISOString(),
  };
}

export interface BulkPriceInput {
  productIds?: string[];
  categoryId?: string;
  brandId?: string;
  field: 'sellingPrice' | 'wholesalePrice' | 'mrp';
  mode: 'percent' | 'amount' | 'set' | 'margin_on_cost';
  value: number;
  roundToCents?: number;
  preview: boolean;
}

export async function bulkPriceUpdate(actor: Actor, i: BulkPriceInput) {
  if (!i.productIds?.length && !i.categoryId && !i.brandId) throw validation('Select products, a category or a brand');
  const where: Prisma.ProductWhereInput = { deletedAt: null };
  if (i.productIds?.length) where.id = { in: i.productIds };
  if (i.categoryId) where.categoryId = i.categoryId;
  if (i.brandId) where.brandId = i.brandId;
  const products = await prisma.product.findMany({ where, orderBy: { name: 'asc' } });
  const changes = products
    .map((p) => {
      const old = (p[i.field] as bigint | null) ?? p.sellingPrice;
      let next: bigint;
      switch (i.mode) {
        case 'percent':
          next = old + applyBp(old, Math.round(i.value * 100));
          break;
        case 'amount':
          next = old + BigInt(Math.round(i.value));
          break;
        case 'set':
          next = BigInt(Math.round(i.value));
          break;
        case 'margin_on_cost':
          next = p.costPrice + divRoundHalfUp(p.costPrice * BigInt(Math.round(i.value * 100)), 10000n);
          break;
      }
      if (i.roundToCents && i.roundToCents > 1) next = roundToNearest(next, BigInt(i.roundToCents));
      if (next < 0n) next = 0n;
      return { productId: p.id, sku: p.sku, name: p.name, field: i.field, oldPrice: (p[i.field] as bigint | null) ?? null, newPrice: next };
    })
    .filter((c) => c.oldPrice !== c.newPrice);
  if (i.preview) return { preview: true, count: changes.length, changes };
  await prisma.$transaction(async (tx) => {
    for (const c of changes) await tx.product.update({ where: { id: c.productId }, data: { [i.field]: c.newPrice } });
    await audit(tx, actor, { action: 'product.bulk_price_update', entity: 'product', after: { rule: i, changes } });
  });
  return { preview: false, count: changes.length, changes };
}

export const PRODUCT_COLUMNS = [
  { key: 'sku', header: 'sku' },
  { key: 'name', header: 'name' },
  { key: 'nameSi', header: 'name_si' },
  { key: 'nameTa', header: 'name_ta' },
  { key: 'category', header: 'category' },
  { key: 'brand', header: 'brand' },
  { key: 'unit', header: 'unit' },
  { key: 'barcodes', header: 'barcodes' },
  { key: 'pluCode', header: 'plu_code' },
  { key: 'soldByWeight', header: 'sold_by_weight' },
  { key: 'costPrice', header: 'cost_price', type: 'money' as const },
  { key: 'sellingPrice', header: 'selling_price', type: 'money' as const },
  { key: 'wholesalePrice', header: 'wholesale_price', type: 'money' as const },
  { key: 'mrp', header: 'mrp', type: 'money' as const },
  { key: 'taxClass', header: 'tax_class' },
  { key: 'reorderLevel', header: 'reorder_level' },
  { key: 'reorderQty', header: 'reorder_qty' },
  { key: 'trackStock', header: 'track_stock' },
  { key: 'trackBatches', header: 'track_batches' },
  { key: 'creditAllowed', header: 'credit_allowed' },
  { key: 'active', header: 'active' },
  { key: 'stockOnHand', header: 'stock_on_hand' },
];

export async function exportRows(outletId: string) {
  const rows = await prisma.product.findMany({ where: { deletedAt: null }, include: productInclude, orderBy: { name: 'asc' } });
  const stock = await stockMap(prisma, outletId, rows.map((r) => r.id));
  return rows.map((p) => ({
    ...p,
    category: p.category?.name ?? '',
    brand: p.brand?.name ?? '',
    unit: p.unit?.code ?? '',
    taxClass: p.taxClass?.name ?? '',
    barcodes: p.barcodes.map((b) => (b.packQty.eq(1) ? b.code : `${b.code}*${b.packQty.toNumber()}`)).join('|'),
    soldByWeight: p.soldByWeight ? 'yes' : 'no',
    trackStock: p.trackStock ? 'yes' : 'no',
    trackBatches: p.trackBatches ? 'yes' : 'no',
    creditAllowed: p.creditAllowed ? 'yes' : 'no',
    active: p.active ? 'yes' : 'no',
    stockOnHand: stock.get(p.id) ?? 0,
  }));
}

const yes = (v: string | undefined, dflt: boolean) => (v === undefined || v === '' ? dflt : /^(1|y|yes|true)$/i.test(v));

/** Import products from CSV/XLSX rows. Upserts by SKU; creates categories/brands on the fly. */
export async function importProducts(actor: Actor, rows: Record<string, string>[], dryRun: boolean) {
  const errors: { row: number; message: string }[] = [];
  const parsed: { row: number; sku: string; data: any; barcodes: { code: string; packQty: number }[]; category?: string; brand?: string; unit?: string; taxClass?: string }[] = [];
  const units = new Map((await prisma.unit.findMany()).map((u) => [u.code.toLowerCase(), u.id]));
  const taxes = new Map((await prisma.taxClass.findMany()).map((t) => [t.name.toLowerCase(), t.id]));
  rows.forEach((r, idx) => {
    const rowNo = idx + 2;
    try {
      if (!r.name) throw new Error('name is required');
      const sellingPrice = rupeesToCents(r.selling_price);
      if (sellingPrice === null) throw new Error('selling_price is required');
      if (r.unit && !units.has(r.unit.toLowerCase())) throw new Error(`unknown unit "${r.unit}"`);
      if (r.tax_class && !taxes.has(r.tax_class.toLowerCase())) throw new Error(`unknown tax class "${r.tax_class}"`);
      const barcodes = (r.barcodes ?? '')
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const [code, pack] = s.split('*');
          return { code, packQty: pack ? Number(pack) : 1 };
        });
      parsed.push({
        row: rowNo,
        sku: r.sku,
        barcodes,
        category: r.category || undefined,
        brand: r.brand || undefined,
        unit: r.unit || undefined,
        taxClass: r.tax_class || undefined,
        data: {
          name: r.name,
          nameSi: r.name_si || null,
          nameTa: r.name_ta || null,
          pluCode: r.plu_code || null,
          soldByWeight: yes(r.sold_by_weight, false),
          costPrice: rupeesToCents(r.cost_price) ?? 0n,
          sellingPrice,
          wholesalePrice: rupeesToCents(r.wholesale_price),
          mrp: rupeesToCents(r.mrp),
          reorderLevel: q3(Number(r.reorder_level || 0)).toFixed(3),
          reorderQty: q3(Number(r.reorder_qty || 0)).toFixed(3),
          trackStock: yes(r.track_stock, true),
          trackBatches: yes(r.track_batches, false),
          creditAllowed: yes(r.credit_allowed, true),
          active: yes(r.active, true),
        },
      });
    } catch (e) {
      errors.push({ row: rowNo, message: (e as Error).message });
    }
  });
  const existing = new Set((await prisma.product.findMany({ where: { sku: { in: parsed.map((p) => p.sku).filter(Boolean) } }, select: { sku: true } })).map((p) => p.sku));
  const summary = { total: rows.length, valid: parsed.length, create: parsed.filter((p) => !p.sku || !existing.has(p.sku)).length, update: parsed.filter((p) => p.sku && existing.has(p.sku)).length, errors };
  if (dryRun || errors.length) return { dryRun: true, ...summary, applied: false };

  await prisma.$transaction(
    async (tx) => {
      const catCache = new Map<string, string>();
      const brandCache = new Map<string, string>();
      for (const p of parsed) {
        let categoryId: string | null = null;
        if (p.category) {
          categoryId = catCache.get(p.category) ?? (await tx.category.findFirst({ where: { name: p.category, deletedAt: null } }))?.id ?? (await tx.category.create({ data: { name: p.category } })).id;
          catCache.set(p.category, categoryId);
        }
        let brandId: string | null = null;
        if (p.brand) {
          brandId = brandCache.get(p.brand) ?? (await tx.brand.upsert({ where: { name: p.brand }, create: { name: p.brand }, update: {} })).id;
          brandCache.set(p.brand, brandId);
        }
        const data = {
          ...p.data,
          categoryId,
          brandId,
          unitId: p.unit ? units.get(p.unit.toLowerCase()) : null,
          taxClassId: p.taxClass ? taxes.get(p.taxClass.toLowerCase()) : null,
        };
        const sku = p.sku || (await autoSku(tx));
        const prod = await tx.product.upsert({ where: { sku }, create: { sku, ...data }, update: data });
        if (p.barcodes.length) {
          await tx.productBarcode.deleteMany({ where: { productId: prod.id } });
          for (const b of p.barcodes) {
            const clash = await tx.productBarcode.findUnique({ where: { code: b.code } });
            if (clash && clash.productId !== prod.id) throw conflict(`Barcode ${b.code} already belongs to another product`, { row: p.row });
            await tx.productBarcode.create({ data: { productId: prod.id, code: b.code, packQty: q3(b.packQty).toFixed(3) } });
          }
        }
      }
      await audit(tx, actor, { action: 'product.import', entity: 'product', after: { created: summary.create, updated: summary.update } });
    },
    { timeout: 120_000 },
  );
  return { dryRun: false, ...summary, applied: true };
}

export async function saveImage(actor: Actor, id: string, file: { buffer: Buffer }) {
  const p = await prisma.product.findFirst({ where: { id, deletedAt: null } });
  if (!p) throw notFound('Product');
  const name = `products/${id}-${crypto.randomBytes(4).toString('hex')}.webp`;
  const full = path.join(env.UPLOAD_DIR, name);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await sharp(file.buffer).rotate().resize(400, 400, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toFile(full);
  if (p.imagePath) await fs.rm(path.join(env.UPLOAD_DIR, p.imagePath), { force: true });
  await prisma.product.update({ where: { id }, data: { imagePath: name } });
  await audit(prisma, actor, { action: 'product.image', entity: 'product', entityId: id });
  return { imagePath: name, imageUrl: `/uploads/${name}` };
}

export async function labels(ids: string[]) {
  const settings = await getSettings();
  const rows = await prisma.product.findMany({ where: { id: { in: ids }, deletedAt: null }, include: productInclude });
  return rows.map((p) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    nameSi: p.nameSi,
    nameTa: p.nameTa,
    barcode: p.barcodes[0]?.code ?? p.sku,
    price: p.sellingPrice,
    mrp: p.mrp,
    unit: p.unit?.code ?? null,
    shopName: settings.shop.name,
    currencySymbol: settings.locale.symbol,
  }));
}
