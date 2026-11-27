import { del, download, get, getList, patch, post, upload } from './client';
import type { IndexProduct, ListQuery, LookupResult, Product } from '@renderer/types/api';

export type ProductInput = Partial<{
  sku: string;
  name: string;
  nameSi: string | null;
  nameTa: string | null;
  categoryId: string | null;
  brandId: string | null;
  unitId: string | null;
  soldByWeight: boolean;
  pluCode: string | null;
  costPrice: number;
  sellingPrice: number;
  mrp: number | null;
  wholesalePrice: number | null;
  taxClassId: string | null;
  reorderLevel: number;
  reorderQty: number;
  trackStock: boolean;
  trackBatches: boolean;
  creditAllowed: boolean;
  isFavourite: boolean;
  active: boolean;
  barcodes: { code: string; packQty?: number }[];
  supplierIds: string[];
}>;

export const productsApi = {
  list: (q: ListQuery & { categoryId?: string; lowStock?: boolean; favourite?: boolean; active?: boolean }) => getList<Product>('/products', q),
  get: (id: string) => get<Product>(`/products/${id}`),
  create: (b: ProductInput) => post<Product>('/products', b),
  update: (id: string, b: ProductInput) => patch<Product>(`/products/${id}`, b),
  remove: (id: string) => del(`/products/${id}`),
  lookup: (barcode: string) => get<LookupResult>('/products/lookup', { barcode }),
  index: (since?: string) => get<{ items: IndexProduct[]; serverTime: string }>('/products/lookup-index', { since }),
  bulkPrice: (b: { productIds?: string[]; categoryId?: string; brandId?: string; field: string; mode: string; value: number; roundToCents?: number; preview: boolean }) =>
    post<{ preview: boolean; count: number; changes: { productId: string; sku: string; name: string; oldPrice: number | null; newPrice: number }[] }>('/products/bulk-price-update', b),
  importFile: (file: Blob, name: string, dryRun: boolean) =>
    upload<{ dryRun: boolean; total: number; valid: number; create?: number; update?: number; errors: { row: number; message: string }[]; applied: boolean }>('/products/import', file, name, { dryRun }),
  exportFile: (format: 'csv' | 'xlsx') => download('/products/export', { format }),
  uploadImage: (id: string, file: Blob, name: string) => upload<{ imageUrl: string }>(`/products/${id}/image`, file, name),
  labels: (ids: string[]) => get<{ id: string; sku: string; name: string; barcode: string; price: number; mrp: number | null; unit: string | null; shopName: string; currencySymbol: string }[]>('/products/labels', { ids: ids.join(',') }),
};
