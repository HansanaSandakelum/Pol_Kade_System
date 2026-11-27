import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Plus, Trash2, Wand2 } from 'lucide-react';
import { Button, Checkbox, Drawer, Field, Input, MoneyInput, NumberInput, ProductThumb, Select, Spinner } from '@renderer/components/ui';
import { productsApi, type ProductInput } from '@renderer/api/products';
import { brandsApi, categoriesApi, taxClassesApi, unitsApi } from '@renderer/api/catalog';
import { purchasesApi } from '@renderer/api/backoffice';
import { errorMessage } from '@renderer/api/client';
import { useProductIndex } from '@renderer/api/productIndex';
import { internalEan13 } from '@renderer/lib/barcode';
import { formatMoney } from '@renderer/lib/money';
import { fmtDay, fmtQty } from '@renderer/lib/format';
import { toast } from '@renderer/stores/toastStore';

const schema = z.object({
  name: z.string().min(2, 'Name is required'),
  nameSi: z.string(),
  nameTa: z.string(),
  sku: z.string(),
  categoryId: z.string(),
  brandId: z.string(),
  unitId: z.string(),
  taxClassId: z.string(),
  soldByWeight: z.boolean(),
  pluCode: z.string().regex(/^\d{0,6}$/, 'Up to 6 digits'),
  trackStock: z.boolean(),
  trackBatches: z.boolean(),
  creditAllowed: z.boolean(),
  isFavourite: z.boolean(),
  active: z.boolean(),
});
type Form = z.infer<typeof schema>;

export function ProductEditor({ productId, onClose }: { productId: string | 'new'; onClose: () => void }) {
  const qc = useQueryClient();
  const isNew = productId === 'new';
  const product = useQuery({ queryKey: ['product', productId], queryFn: () => productsApi.get(productId), enabled: !isNew });
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all });
  const brands = useQuery({ queryKey: ['brands', 'all'], queryFn: brandsApi.all });
  const units = useQuery({ queryKey: ['units', 'all'], queryFn: unitsApi.all });
  const taxes = useQuery({ queryKey: ['tax-classes', 'all'], queryFn: taxClassesApi.all });
  const suppliers = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => purchasesApi.suppliers({ pageSize: 200 }) });
  const [prices, setPrices] = useState<{ cost: number | null; sell: number | null; mrp: number | null; wholesale: number | null }>({ cost: 0, sell: null, mrp: null, wholesale: null });
  const [reorder, setReorder] = useState<{ level: number | null; qty: number | null }>({ level: 0, qty: 0 });
  const [barcodes, setBarcodes] = useState<{ code: string; packQty: number }[]>([]);
  const [supplierIds, setSupplierIds] = useState<string[]>([]);
  const { register, handleSubmit, reset, watch, formState } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', nameSi: '', nameTa: '', sku: '', categoryId: '', brandId: '', unitId: '', taxClassId: '', soldByWeight: false, pluCode: '', trackStock: true, trackBatches: false, creditAllowed: true, isFavourite: false, active: true },
  });

  useEffect(() => {
    const p = product.data;
    if (!p) return;
    reset({
      name: p.name,
      nameSi: p.nameSi ?? '',
      nameTa: p.nameTa ?? '',
      sku: p.sku,
      categoryId: p.categoryId ?? '',
      brandId: p.brandId ?? '',
      unitId: p.unitId ?? '',
      taxClassId: p.taxClassId ?? '',
      soldByWeight: p.soldByWeight,
      pluCode: p.pluCode ?? '',
      trackStock: p.trackStock,
      trackBatches: p.trackBatches,
      creditAllowed: p.creditAllowed,
      isFavourite: p.isFavourite,
      active: p.active,
    });
    setPrices({ cost: p.costPrice, sell: p.sellingPrice, mrp: p.mrp, wholesale: p.wholesalePrice });
    setReorder({ level: p.reorderLevel, qty: p.reorderQty });
    setBarcodes(p.barcodes.map((b) => ({ code: b.code, packQty: b.packQty })));
    setSupplierIds((p.suppliers ?? []).map((s) => s.supplierId));
  }, [product.data, reset]);

  const save = useMutation({
    mutationFn: (v: Form) => {
      if (prices.sell === null) throw new Error('Selling price is required');
      const body: ProductInput = {
        name: v.name,
        nameSi: v.nameSi || null,
        nameTa: v.nameTa || null,
        sku: v.sku || undefined,
        categoryId: v.categoryId || null,
        brandId: v.brandId || null,
        unitId: v.unitId || null,
        taxClassId: v.taxClassId || null,
        soldByWeight: v.soldByWeight,
        pluCode: v.pluCode || null,
        trackStock: v.trackStock,
        trackBatches: v.trackBatches,
        creditAllowed: v.creditAllowed,
        isFavourite: v.isFavourite,
        active: v.active,
        costPrice: prices.cost ?? 0,
        sellingPrice: prices.sell,
        mrp: prices.mrp,
        wholesalePrice: prices.wholesale,
        reorderLevel: reorder.level ?? 0,
        reorderQty: reorder.qty ?? 0,
        barcodes: barcodes.filter((b) => b.code.trim()).map((b) => ({ code: b.code.trim(), packQty: b.packQty || 1 })),
        supplierIds,
      };
      return isNew ? productsApi.create(body) : productsApi.update(productId, body);
    },
    onSuccess: () => {
      toast.success('Product saved');
      void qc.invalidateQueries({ queryKey: ['products'] });
      void qc.invalidateQueries({ queryKey: ['product'] });
      void useProductIndex.getState().refresh();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });

  const uploadImage = async () => {
    if (isNew) return toast.info('Save the product first, then add a photo.');
    const f = window.pos ? await window.pos.files.openFile([{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]) : null;
    if (!f) return;
    try {
      await productsApi.uploadImage(productId, new Blob([new Uint8Array(f.data)], { type: 'image/' + (f.name.split('.').pop() === 'png' ? 'png' : 'jpeg') }), f.name);
      void product.refetch();
      void useProductIndex.getState().refresh();
      toast.success('Photo updated');
    } catch (e) {
      toast.error('Photo not uploaded', errorMessage(e));
    }
  };

  const margin = prices.sell && prices.cost ? ((prices.sell - prices.cost) / prices.sell) * 100 : null;
  const soldByWeight = watch('soldByWeight');
  if (!isNew && !product.data) return <Drawer open onClose={onClose} title="Product"><Spinner /></Drawer>;
  const p = product.data;

  return (
    <Drawer
      open
      onClose={onClose}
      title={isNew ? 'New product' : p!.name}
      width={860}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={handleSubmit((v) => save.mutate(v))}>
            Save product
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <section className="flex gap-5">
          <button onClick={() => void uploadImage()} className="group relative" title="Change photo">
            <ProductThumb url={p?.imageUrl} size={96} />
            <span className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
              <ImagePlus className="h-6 w-6 text-white" />
            </span>
          </button>
          <div className="grid flex-1 grid-cols-2 gap-4">
            <Field label="Name" required error={formState.errors.name?.message} className="col-span-2">
              <Input autoFocus={isNew} {...register('name')} />
            </Field>
            <Field label="Name (Sinhala, for receipts)">
              <Input {...register('nameSi')} />
            </Field>
            <Field label="Name (Tamil, for receipts)">
              <Input {...register('nameTa')} />
            </Field>
          </div>
        </section>

        <section className="grid grid-cols-3 gap-4">
          <Field label="SKU" hint={isNew ? 'Leave empty to generate' : undefined}>
            <Input {...register('sku')} />
          </Field>
          <Field label="Category">
            <Select {...register('categoryId')}>
              <option value="">—</option>
              {categories.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Brand">
            <Select {...register('brandId')}>
              <option value="">—</option>
              {brands.data?.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Unit">
            <Select {...register('unitId')}>
              <option value="">—</option>
              {units.data?.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.code})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Tax class">
            <Select {...register('taxClassId')}>
              <option value="">No tax</option>
              {taxes.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Scale PLU" error={formState.errors.pluCode?.message} hint="For scale barcodes">
            <Input {...register('pluCode')} disabled={!soldByWeight} />
          </Field>
        </section>

        <section>
          <h4 className="mb-3 text-label font-semibold uppercase text-muted">Prices</h4>
          <div className="grid grid-cols-4 gap-4">
            <Field label="Cost price" hint="Updated by GRNs (average)">
              <MoneyInput value={prices.cost} onChange={(v) => setPrices({ ...prices, cost: v })} />
            </Field>
            <Field label="Selling price" required hint={margin !== null ? `Margin ${margin.toFixed(1)}%` : undefined}>
              <MoneyInput value={prices.sell} onChange={(v) => setPrices({ ...prices, sell: v })} />
            </Field>
            <Field label="MRP">
              <MoneyInput value={prices.mrp} onChange={(v) => setPrices({ ...prices, mrp: v })} />
            </Field>
            <Field label="Wholesale price">
              <MoneyInput value={prices.wholesale} onChange={(v) => setPrices({ ...prices, wholesale: v })} />
            </Field>
          </div>
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-label font-semibold uppercase text-muted">Barcodes & packs</h4>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" icon={<Wand2 className="h-4 w-4" />} onClick={() => setBarcodes([...barcodes, { code: internalEan13(Date.now() % 1_000_000_000), packQty: 1 }])}>
                Generate EAN-13
              </Button>
              <Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setBarcodes([...barcodes, { code: '', packQty: 1 }])}>
                Add barcode
              </Button>
            </div>
          </div>
          {barcodes.length === 0 && <p className="text-sm text-muted">No barcodes — the product can still be found by name or SKU.</p>}
          <div className="space-y-2">
            {barcodes.map((b, i) => (
              <div key={i} className="flex items-center gap-3">
                <Input value={b.code} onChange={(e) => setBarcodes(barcodes.map((x, j) => (j === i ? { ...x, code: e.target.value.trim() } : x)))} placeholder="Scan or type" />
                <span className="shrink-0 text-sm text-muted">sells</span>
                <div className="w-24">
                  <NumberInput value={b.packQty} decimals={3} min={0.001} onChange={(v) => setBarcodes(barcodes.map((x, j) => (j === i ? { ...x, packQty: v ?? 1 } : x)))} />
                </div>
                <span className="shrink-0 text-sm text-muted">units</span>
                <button onClick={() => setBarcodes(barcodes.filter((_, j) => j !== i))} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-danger-tint hover:text-danger" aria-label="Remove barcode">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted">Pack barcode: e.g. a carton of 24 → "sells 24 units"; scanning it adds 24 pieces.</p>
        </section>

        <section className="grid grid-cols-2 gap-6">
          <div className="space-y-3">
            <h4 className="text-label font-semibold uppercase text-muted">Options</h4>
            <Checkbox checked={watch('soldByWeight')} onChange={(v) => reset({ ...watch(), soldByWeight: v })} label="Sold by weight (loose item)" />
            <Checkbox checked={watch('trackStock')} onChange={(v) => reset({ ...watch(), trackStock: v })} label="Track stock" />
            <Checkbox checked={watch('trackBatches')} onChange={(v) => reset({ ...watch(), trackBatches: v })} label="Track batches & expiry (FEFO)" />
            <Checkbox checked={watch('creditAllowed')} onChange={(v) => reset({ ...watch(), creditAllowed: v })} label="Can be sold on credit" />
            <Checkbox checked={watch('isFavourite')} onChange={(v) => reset({ ...watch(), isFavourite: v })} label="Quick key on the Sell screen" />
            <Checkbox checked={watch('active')} onChange={(v) => reset({ ...watch(), active: v })} label="Active" />
          </div>
          <div className="space-y-3">
            <h4 className="text-label font-semibold uppercase text-muted">Reorder & suppliers</h4>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Reorder level">
                <NumberInput value={reorder.level} decimals={3} min={0} onChange={(v) => setReorder({ ...reorder, level: v })} />
              </Field>
              <Field label="Reorder qty">
                <NumberInput value={reorder.qty} decimals={3} min={0} onChange={(v) => setReorder({ ...reorder, qty: v })} />
              </Field>
            </div>
            <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-line bg-card p-2">
              {(suppliers.data?.items ?? []).map((s) => (
                <Checkbox key={s.id} checked={supplierIds.includes(s.id)} onChange={(v) => setSupplierIds(v ? [...supplierIds, s.id] : supplierIds.filter((x) => x !== s.id))} label={s.name} />
              ))}
            </div>
          </div>
        </section>

        {p && (
          <section>
            <h4 className="mb-2 text-label font-semibold uppercase text-muted">
              Stock: {fmtQty(p.stockOnHand, p.unit?.code)} {p.lowStock && <span className="text-warning">(low)</span>}
            </h4>
            {(p.batches ?? []).length > 0 && (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-label uppercase text-muted">
                    <th className="text-left">Batch</th>
                    <th className="text-left">Expiry</th>
                    <th className="text-right">Remaining</th>
                    <th className="text-right">Unit cost</th>
                  </tr>
                </thead>
                <tbody>
                  {p.batches!.map((b) => (
                    <tr key={b.id} className="border-t border-line/60">
                      <td className="py-1.5">{b.batchNo ?? '—'}</td>
                      <td>{fmtDay(b.expiryDate)}</td>
                      <td className="text-right tabular-nums">{fmtQty(b.qtyRemaining)}</td>
                      <td className="text-right tabular-nums">{formatMoney(b.unitCost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}
      </div>
    </Drawer>
  );
}
