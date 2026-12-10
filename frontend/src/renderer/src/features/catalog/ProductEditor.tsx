import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Barcode, Check, ImagePlus, Package, Plus, Search, Tag, Trash2, Truck, Wand2, X } from 'lucide-react';
import { Badge, Button, Drawer, Field, Input, Modal, MoneyInput, NumberInput, Select, Spinner, Switch } from '@renderer/components/ui';
import { productsApi, type ProductInput } from '@renderer/api/products';
import { brandsApi, categoriesApi, taxClassesApi, unitsApi } from '@renderer/api/catalog';
import { purchasesApi } from '@renderer/api/backoffice';
import { errorMessage, getBackendUrl } from '@renderer/api/client';
import { useProductIndex } from '@renderer/api/productIndex';
import { internalEan13 } from '@renderer/lib/barcode';
import { cn } from '@renderer/lib/cn';
import { formatMoney } from '@renderer/lib/money';
import { fmtDay, fmtQty } from '@renderer/lib/format';
import { toast } from '@renderer/stores/toastStore';
import type { Brand, Category, Product, Unit } from '@renderer/types/api';

const schema = z.object({
  name: z.string().trim().min(2, 'Enter the product name (at least 2 letters)'),
  nameSi: z.string(),
  nameTa: z.string(),
  sku: z.string(),
  categoryId: z.string(),
  brandId: z.string(),
  unitId: z.string(),
  taxClassId: z.string(),
  soldByWeight: z.boolean(),
  pluCode: z.string().regex(/^\d{0,6}$/, 'Numbers only, up to 6 digits'),
  trackStock: z.boolean(),
  trackBatches: z.boolean(),
  creditAllowed: z.boolean(),
  isFavourite: z.boolean(),
  active: z.boolean(),
});
type Form = z.infer<typeof schema>;
type Flag = 'soldByWeight' | 'trackStock' | 'trackBatches' | 'creditAllowed' | 'isFavourite' | 'active';

function unitCodeFor(name: string, usedCodes: string[] = []) {
  const normalized = name.trim().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 10);
  let hash = 0;
  for (const character of name.trim()) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  const base = normalized || `U${hash.toString(36).toUpperCase()}`;
  let code = base.slice(0, 10);
  let suffix = 1;
  while (usedCodes.some((used) => used.toLowerCase() === code.toLowerCase())) {
    const tail = suffix.toString(36).toUpperCase();
    code = `${base.slice(0, 10 - tail.length)}${tail}`;
    suffix += 1;
  }
  return code;
}

function isProductSubmitTarget(target: EventTarget | null) {
  return target instanceof Element && !!target.closest('[data-product-submit]');
}

/** A photo chosen before the product exists: uploaded right after the first save. */
interface PendingPhoto {
  blob: Blob;
  name: string;
  url: string;
}

export function ProductEditor({
  productId,
  onClose,
  onCreated,
  defaultSupplierId,
}: {
  productId: string | 'new';
  onClose: () => void;
  onCreated?: (product: Product) => void;
  defaultSupplierId?: string;
}) {
  const qc = useQueryClient();
  const isNew = productId === 'new';
  const product = useQuery({ queryKey: ['product', productId], queryFn: () => productsApi.get(productId), enabled: !isNew });
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all });
  const brands = useQuery({ queryKey: ['brands', 'all'], queryFn: brandsApi.all });
  const units = useQuery({ queryKey: ['units', 'all'], queryFn: unitsApi.all });
  const taxes = useQuery({ queryKey: ['tax-classes', 'all'], queryFn: taxClassesApi.all });
  const suppliers = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => purchasesApi.suppliers({ pageSize: 200 }) });
  const [prices, setPrices] = useState<{ cost: number | null; sell: number | null; mrp: number | null; wholesale: number | null }>({ cost: null, sell: null, mrp: null, wholesale: null });
  const [sellError, setSellError] = useState(false);
  const [reorder, setReorder] = useState<{ level: number | null; qty: number | null }>({ level: null, qty: null });
  const [barcodes, setBarcodes] = useState<{ code: string; packQty: number }[]>([]);
  const [supplierIds, setSupplierIds] = useState<string[]>(() => defaultSupplierId ? [defaultSupplierId] : []);
  const [categorySearch, setCategorySearch] = useState('');
  const [brandSearch, setBrandSearch] = useState('');
  const [unitSearch, setUnitSearch] = useState('');
  const [unitCodeDraft, setUnitCodeDraft] = useState('');
  const [unitDecimals, setUnitDecimals] = useState(0);
  const [photo, setPhoto] = useState<PendingPhoto | null>(null);
  const [langOpen, setLangOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const { register, handleSubmit, reset, watch, setValue, formState } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', nameSi: '', nameTa: '', sku: '', categoryId: '', brandId: '', unitId: '', taxClassId: '', soldByWeight: false, pluCode: '', trackStock: true, trackBatches: false, creditAllowed: true, isFavourite: false, active: true },
  });
  const flag = (k: Flag) => watch(k);
  const setFlag = (k: Flag, v: boolean) => setValue(k, v, { shouldDirty: true });
  const categoryMatch = categories.data?.find((item) => item.name.toLowerCase() === categorySearch.trim().toLowerCase());
  const brandMatch = brands.data?.find((item) => item.name.toLowerCase() === brandSearch.trim().toLowerCase());
  const unitMatch = units.data?.find((item) => item.name.toLowerCase() === unitSearch.trim().toLowerCase() || item.code.toLowerCase() === unitSearch.trim().toLowerCase());
  const categorySelected = categories.data?.find((item) => item.id === watch('categoryId'));
  const brandSelected = brands.data?.find((item) => item.id === watch('brandId'));
  const unitSelected = units.data?.find((item) => item.id === watch('unitId'));
  const categoryInputValue = categorySearch || categorySelected?.name || '';
  const brandInputValue = brandSearch || brandSelected?.name || '';
  const unitInputValue = unitSearch || unitSelected?.name || '';

  const createCategory = useMutation({
    mutationFn: (name: string) => categoriesApi.create({ name }),
    onSuccess: (created) => {
      qc.setQueryData<Category[]>(['categories', 'all'], (old) => [...(old ?? []).filter((item) => item.id !== created.id), created]);
      void qc.invalidateQueries({ queryKey: ['categories'] });
      setValue('categoryId', created.id, { shouldDirty: true });
      setCategorySearch(created.name);
      toast.success('Category added');
    },
    onError: (e) => toast.error('Category not added', errorMessage(e)),
  });
  const createBrand = useMutation({
    mutationFn: (name: string) => brandsApi.create({ name }),
    onSuccess: (created) => {
      qc.setQueryData<Brand[]>(['brands', 'all'], (old) => [...(old ?? []).filter((item) => item.id !== created.id), created]);
      void qc.invalidateQueries({ queryKey: ['brands'] });
      setValue('brandId', created.id, { shouldDirty: true });
      setBrandSearch(created.name);
      toast.success('Brand added');
    },
    onError: (e) => toast.error('Brand not added', errorMessage(e)),
  });
  const createUnit = useMutation({
    mutationFn: (body: { name: string; code: string; decimals: number }) => unitsApi.create(body),
    onSuccess: (created) => {
      qc.setQueryData<Unit[]>(['units', 'all'], (old) => [...(old ?? []).filter((item) => item.id !== created.id), created]);
      void qc.invalidateQueries({ queryKey: ['units'] });
      setValue('unitId', created.id, { shouldDirty: true });
      setUnitSearch(created.name);
      setUnitCodeDraft(created.code);
      setUnitDecimals(created.decimals);
      toast.success('Unit added');
    },
    onError: (e) => toast.error('Unit not added', errorMessage(e)),
  });
  const catalogEntryPending = createCategory.isPending || createBrand.isPending || createUnit.isPending;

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
    if (p.nameSi || p.nameTa) setLangOpen(true);
  }, [product.data, reset]);

  // Free the preview URL of a picked photo.
  useEffect(() => () => (photo ? URL.revokeObjectURL(photo.url) : undefined), [photo]);

  const uploadPhoto = async (id: string, ph: PendingPhoto) => {
    await productsApi.uploadImage(id, ph.blob, ph.name);
    void useProductIndex.getState().refresh();
  };

  const save = useMutation({
    mutationFn: async (v: Form) => {
      const body: ProductInput = {
        name: v.name.trim(),
        nameSi: v.nameSi.trim() || null,
        nameTa: v.nameTa.trim() || null,
        sku: v.sku.trim() || undefined,
        categoryId: v.categoryId || null,
        brandId: v.brandId || null,
        unitId: v.unitId || null,
        taxClassId: v.taxClassId || null,
        soldByWeight: v.soldByWeight,
        pluCode: v.soldByWeight ? v.pluCode || null : null,
        trackStock: v.trackStock,
        trackBatches: v.trackStock && v.trackBatches,
        creditAllowed: v.creditAllowed,
        isFavourite: v.isFavourite,
        active: v.active,
        costPrice: prices.cost ?? 0,
        sellingPrice: prices.sell!,
        mrp: prices.mrp,
        wholesalePrice: prices.wholesale,
        reorderLevel: reorder.level ?? 0,
        reorderQty: reorder.qty ?? 0,
        barcodes: barcodes.filter((b) => b.code.trim()).map((b) => ({ code: b.code.trim(), packQty: b.packQty || 1 })),
        supplierIds,
      };
      const saved = isNew ? await productsApi.create(body) : await productsApi.update(productId, body);
      if (photo) {
        try {
          await uploadPhoto(saved.id, photo);
        } catch (e) {
          toast.warning('Product saved, but the photo was not uploaded', errorMessage(e));
        }
      }
      return saved;
    },
    onSuccess: (saved) => {
      toast.success(isNew ? 'Product added' : 'Product saved');
      void qc.invalidateQueries({ queryKey: ['products'] });
      void qc.invalidateQueries({ queryKey: ['product'] });
      void useProductIndex.getState().refresh();
      if (isNew) onCreated?.(saved);
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });

  const submit = handleSubmit(
    async (v) => {
      if (prices.sell === null || prices.sell <= 0) {
        setSellError(true);
        return toast.warning('Enter the selling price');
      }
      let categoryId = v.categoryId;
      const categoryName = categorySearch.trim();
      if (categoryName) {
        const existing = categories.data?.find((item) => item.name.toLowerCase() === categoryName.toLowerCase());
        if (existing) categoryId = existing.id;
        else if (!categoryId) {
          const created = await createCategory.mutateAsync(categoryName).catch(() => undefined);
          if (!created) return;
          categoryId = created.id;
        }
      }

      let brandId = v.brandId;
      const brandName = brandSearch.trim();
      if (brandName) {
        const existing = brands.data?.find((item) => item.name.toLowerCase() === brandName.toLowerCase());
        if (existing) brandId = existing.id;
        else if (!brandId) {
          const created = await createBrand.mutateAsync(brandName).catch(() => undefined);
          if (!created) return;
          brandId = created.id;
        }
      }

      let unitId = v.unitId;
      const unitName = unitSearch.trim();
      if (unitName) {
        const existing = units.data?.find((item) => item.name.toLowerCase() === unitName.toLowerCase() || item.code.toLowerCase() === unitName.toLowerCase());
        if (existing) unitId = existing.id;
        else if (!unitId) {
          const code = unitCodeDraft.trim() || unitCodeFor(unitName, units.data?.map((item) => item.code));
          if (!code) return toast.warning('Unit not added', 'Enter a unit code.');
          const created = await createUnit.mutateAsync({ name: unitName, code, decimals: unitDecimals }).catch(() => undefined);
          if (!created) return;
          unitId = created.id;
        }
      }

      save.mutate({ ...v, categoryId, brandId, unitId });
    },
    () => prices.sell === null && setSellError(true),
  );

  const pickPhoto = async () => {
    if (window.pos) {
      const f = await window.pos.files.openFile([{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]);
      if (!f) return;
      const ext = f.name.split('.').pop()?.toLowerCase();
      const blob = new Blob([new Uint8Array(f.data)], { type: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' });
      setPhoto({ blob, name: f.name, url: URL.createObjectURL(blob) });
    } else fileRef.current?.click();
  };

  const soldByWeight = flag('soldByWeight');
  const trackStock = flag('trackStock');
  const kg = useMemo(() => units.data?.find((u) => u.code.toLowerCase() === 'kg'), [units.data]);
  const unitCode = units.data?.find((u) => u.id === watch('unitId'))?.code;

  // Weighed items default to kilograms.
  const toggleWeight = (v: boolean) => {
    setFlag('soldByWeight', v);
    if (v && !watch('unitId') && kg) setValue('unitId', kg.id);
  };

  if (!isNew && !product.data)
    return (
      <Drawer open onClose={onClose} title="Product">
        <Spinner />
      </Drawer>
    );
  const p = product.data;
  const photoUrl = photo?.url ?? (p?.imageUrl ? (p.imageUrl.startsWith('http') ? p.imageUrl : `${getBackendUrl()}${p.imageUrl}`) : null);

  return (
    <Drawer
      open
      onClose={onClose}
      title={
        <span className="flex items-center gap-2">
          {isNew ? 'New product' : p!.name}
          {!isNew && !flag('active') && <Badge>Inactive</Badge>}
        </span>
      }
      width={1120}
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <Switch checked={flag('active')} onChange={(v) => setFlag('active', v)} label={<span className="text-muted">{flag('active') ? 'Active — shown at the till' : 'Inactive — hidden at the till'}</span>} />
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button data-product-submit loading={save.isPending || catalogEntryPending} onClick={() => void submit()}>
              {isNew ? 'Add product' : 'Save changes'}
            </Button>
          </div>
        </div>
      }
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) setPhoto({ blob: f, name: f.name, url: URL.createObjectURL(f) });
          e.target.value = '';
        }}
      />
      {/* Two columns: what the product is (left) and how it is stocked/sold (right) — little scrolling. */}
      <div className="grid grid-cols-[minmax(0,1fr)_340px] items-start gap-4">
        <div className="space-y-4">
          {/* Basic details */}
          <Section icon={<Package className="h-4 w-4" />} title="Basic details">
            <div className="flex gap-4">
              <div className="flex shrink-0 flex-col items-center gap-1.5">
                <button type="button" onClick={() => void pickPhoto()} className="group relative h-[100px] w-[100px] overflow-hidden rounded-2xl border border-dashed border-line bg-raised" title="Choose a photo">
                  {photoUrl ? (
                    <img src={photoUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted">
                      <ImagePlus className="h-6 w-6" />
                      <span className="text-[12px]">Add photo</span>
                    </span>
                  )}
                  {photoUrl && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                      <ImagePlus className="h-6 w-6 text-white" />
                    </span>
                  )}
                </button>
                {photo && (
                  <button type="button" onClick={() => setPhoto(null)} className="text-[12px] text-muted hover:text-danger">
                    Remove
                  </button>
                )}
              </div>
              <div className="grid min-w-0 flex-1 grid-cols-2 gap-x-3 gap-y-3">
                <Field label="Product name" required error={formState.errors.name?.message} className="col-span-2">
                  <Input autoFocus={isNew} placeholder="e.g. Anchor full cream milk powder 400g" invalid={!!formState.errors.name} {...register('name')} />
                </Field>
                <Field label="Category">
                  <input type="hidden" {...register('categoryId')} />
                  <Input
                    list="product-categories"
                    value={categoryInputValue}
                    placeholder="Type or choose a category"
                    disabled={categories.isLoading || createCategory.isPending}
                    onChange={(e) => {
                      const value = e.target.value;
                      const match = categories.data?.find((item) => item.name.toLowerCase() === value.trim().toLowerCase());
                      setCategorySearch(value);
                      setValue('categoryId', match?.id ?? '', { shouldDirty: true });
                    }}
                    onBlur={(e) => {
                      if (isProductSubmitTarget(e.relatedTarget)) return;
                      const name = e.currentTarget.value.trim();
                      if (!name || categories.isLoading || categories.data?.some((item) => item.name.toLowerCase() === name.toLowerCase()) || createCategory.isPending) return;
                      createCategory.mutate(name);
                    }}
                  />
                  <datalist id="product-categories">
                    {categories.data?.map((c) => <option key={c.id} value={c.name} />)}
                  </datalist>
                  {categorySearch.trim() && !categoryMatch && <span className="text-xs text-muted">{createCategory.isPending ? 'Adding category to catalog…' : createCategory.isError ? 'Could not add category. Leave the field again to retry.' : 'Added to catalog when you leave this field.'}</span>}
                </Field>
                <Field label="Brand">
                  <input type="hidden" {...register('brandId')} />
                  <Input
                    list="product-brands"
                    value={brandInputValue}
                    placeholder="Type or choose a brand"
                    disabled={brands.isLoading || createBrand.isPending}
                    onChange={(e) => {
                      const value = e.target.value;
                      const match = brands.data?.find((item) => item.name.toLowerCase() === value.trim().toLowerCase());
                      setBrandSearch(value);
                      setValue('brandId', match?.id ?? '', { shouldDirty: true });
                    }}
                    onBlur={(e) => {
                      if (isProductSubmitTarget(e.relatedTarget)) return;
                      const name = e.currentTarget.value.trim();
                      if (!name || brands.isLoading || brands.data?.some((item) => item.name.toLowerCase() === name.toLowerCase()) || createBrand.isPending) return;
                      createBrand.mutate(name);
                    }}
                  />
                  <datalist id="product-brands">
                    {brands.data?.map((b) => <option key={b.id} value={b.name} />)}
                  </datalist>
                  {brandSearch.trim() && !brandMatch && <span className="text-xs text-muted">{createBrand.isPending ? 'Adding brand to catalog…' : createBrand.isError ? 'Could not add brand. Leave the field again to retry.' : 'Added to catalog when you leave this field.'}</span>}
                </Field>
                <Field label="Unit">
                  <input type="hidden" {...register('unitId')} />
                  <div
                    className="space-y-2"
                    onBlurCapture={(e) => {
                      const target = e.relatedTarget;
                      if (target instanceof Node && e.currentTarget.contains(target)) return;
                      if (isProductSubmitTarget(target)) return;
                      const name = unitSearch.trim();
                      if (!name || units.isLoading || units.data?.some((item) => item.name.toLowerCase() === name.toLowerCase() || item.code.toLowerCase() === name.toLowerCase()) || createUnit.isPending) return;
                      const code = unitCodeDraft.trim() || unitCodeFor(name, units.data?.map((item) => item.code));
                      if (!code) return toast.warning('Unit not added', 'Enter a unit code.');
                      createUnit.mutate({ name, code, decimals: unitDecimals });
                    }}
                  >
                    <Input
                      list="product-units"
                      value={unitInputValue}
                      placeholder="Type or choose a unit"
                      disabled={units.isLoading || createUnit.isPending}
                      onChange={(e) => {
                        const value = e.target.value;
                        const match = units.data?.find((item) => item.name.toLowerCase() === value.trim().toLowerCase() || item.code.toLowerCase() === value.trim().toLowerCase());
                        setUnitSearch(value);
                        setUnitCodeDraft(unitCodeFor(value, units.data?.map((item) => item.code)));
                        setValue('unitId', match?.id ?? '', { shouldDirty: true });
                      }}
                    />
                    <datalist id="product-units">
                      {units.data?.map((u) => <option key={u.id} value={u.name} />)}
                    </datalist>
                    {unitSearch.trim() && !unitMatch && (
                      <>
                        <div className="grid grid-cols-2 gap-2">
                          <Field label="Unit code" required>
                            <Input maxLength={10} value={unitCodeDraft} disabled={createUnit.isPending} onChange={(e) => setUnitCodeDraft(e.target.value.toUpperCase())} placeholder="e.g. KG" />
                          </Field>
                          <Field label="Quantity decimals">
                            <Select value={unitDecimals} disabled={createUnit.isPending} onChange={(e) => setUnitDecimals(Number(e.target.value))}>
                              <option value={0}>0</option>
                              <option value={1}>1</option>
                              <option value={2}>2</option>
                              <option value={3}>3</option>
                            </Select>
                          </Field>
                        </div>
                        <span className="text-xs text-muted">{createUnit.isPending ? 'Adding unit to catalog…' : createUnit.isError ? 'Could not add unit. Leave these fields again to retry.' : 'Added to catalog when you leave these fields.'}</span>
                      </>
                    )}
                  </div>
                </Field>
                <Field label="SKU / item code">
                  <Input placeholder={isNew ? 'Auto-generated if empty' : undefined} {...register('sku')} />
                </Field>
              </div>
            </div>
            {langOpen ? (
              <div className="mt-3 grid grid-cols-2 gap-3 border-t border-line/70 pt-3">
                <Field label="Name in Sinhala (receipts)">
                  <Input placeholder="සිංහල නම" {...register('nameSi')} />
                </Field>
                <Field label="Name in Tamil (receipts)">
                  <Input placeholder="தமிழ் பெயர்" {...register('nameTa')} />
                </Field>
              </div>
            ) : (
              <button type="button" onClick={() => setLangOpen(true)} className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent hover:underline">
                <Plus className="h-3.5 w-3.5" /> Add Sinhala / Tamil name for receipts
              </button>
            )}
          </Section>

          {/* Prices */}
          <Section icon={<Tag className="h-4 w-4" />} title="Prices" description={unitCode ? `per ${unitCode}` : undefined}>
            <div className="grid grid-cols-5 gap-3">
              <Field label="Selling price" required error={sellError ? 'Required' : undefined}>
                <MoneyInput
                  value={prices.sell}
                  placeholder="0.00"
                  onChange={(v) => {
                    setPrices({ ...prices, sell: v });
                    if (v) setSellError(false);
                  }}
                  className={cn('font-semibold', sellError && 'border-danger')}
                />
              </Field>
              <Field label={isNew ? 'Cost price' : 'Cost (avg.)'}>
                <MoneyInput value={prices.cost} placeholder="0.00" onChange={(v) => setPrices({ ...prices, cost: v })} />
              </Field>
              <Field label="MRP">
                <MoneyInput value={prices.mrp} placeholder="0.00" onChange={(v) => setPrices({ ...prices, mrp: v })} />
              </Field>
              <Field label="Wholesale">
                <MoneyInput value={prices.wholesale} placeholder="0.00" onChange={(v) => setPrices({ ...prices, wholesale: v })} />
              </Field>
              <Field label="Tax">
                <Select {...register('taxClassId')}>
                  <option value="">No tax</option>
                  {taxes.data?.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <PriceCheck sell={prices.sell} cost={prices.cost} mrp={prices.mrp} />
          </Section>

          {/* Barcodes */}
          <Section
            icon={<Barcode className="h-4 w-4" />}
            title="Barcodes"
            actions={
              <>
                <Button size="sm" variant="ghost" icon={<Wand2 className="h-4 w-4" />} onClick={() => setBarcodes([...barcodes, { code: internalEan13(Date.now() % 1_000_000_000), packQty: 1 }])}>
                  Create one
                </Button>
                <Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setBarcodes([...barcodes, { code: '', packQty: 1 }])}>
                  Add barcode
                </Button>
              </>
            }
          >
            {barcodes.length === 0 ? (
              <p className="text-[13px] text-muted">No barcode — the product can still be found by name or SKU. A carton barcode can sell e.g. 24 pieces per scan.</p>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-[1fr_150px_36px] gap-3 px-1 text-label text-muted">
                  <span>Barcode</span>
                  <span>Pieces per scan</span>
                  <span />
                </div>
                {barcodes.map((b, i) => (
                  <div key={i} className="grid grid-cols-[1fr_150px_36px] items-center gap-3">
                    <Input
                      autoFocus={!b.code}
                      value={b.code}
                      onChange={(e) => setBarcodes(barcodes.map((x, j) => (j === i ? { ...x, code: e.target.value.trim() } : x)))}
                      onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
                      placeholder="Scan or type the barcode"
                      className="font-mono tracking-wide"
                    />
                    <NumberInput value={b.packQty} decimals={3} min={0.001} onChange={(v) => setBarcodes(barcodes.map((x, j) => (j === i ? { ...x, packQty: v ?? 1 } : x)))} />
                    <button onClick={() => setBarcodes(barcodes.filter((_, j) => j !== i))} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-danger-tint hover:text-danger" aria-label="Remove barcode">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
                <p className="px-1 text-[12px] text-muted">Single item = 1 · carton of 24 = 24.</p>
              </div>
            )}
          </Section>

          {/* Existing product: stock on hand and batches */}
          {p && (
            <Section icon={<Package className="h-4 w-4" />} title={`In stock: ${fmtQty(p.stockOnHand, p.unit?.code)}`} actions={p.lowStock ? <Badge tone="amber">Low stock</Badge> : undefined}>
              {(p.batches ?? []).length === 0 ? (
                <p className="text-sm text-muted">No batches yet — stock arrives with a GRN.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-label text-muted">
                      <th className="pb-1 text-left font-normal">Batch</th>
                      <th className="pb-1 text-left font-normal">Expiry</th>
                      <th className="pb-1 text-right font-normal">Remaining</th>
                      <th className="pb-1 text-right font-normal">Unit cost</th>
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
            </Section>
          )}
        </div>

        <div className="space-y-4">
          {/* Options */}
          <Section icon={<Check className="h-4 w-4" />} title="Selling & stock">
            <div className="-my-1 divide-y divide-line/70">
              <OptionRow title="Track stock" description="Count stock with sales and GRNs" checked={trackStock} onChange={(v) => setFlag('trackStock', v)} />
              <OptionRow
                title="Batches & expiry"
                description={trackStock ? 'Sell oldest expiry first' : 'Needs “Track stock”'}
                checked={trackStock && flag('trackBatches')}
                disabled={!trackStock}
                onChange={(v) => setFlag('trackBatches', v)}
              />
              <OptionRow title="Sold by weight" description="Loose item, weighed" checked={soldByWeight} onChange={toggleWeight}>
                {soldByWeight && (
                  <Field label="Scale PLU code" error={formState.errors.pluCode?.message} className="mt-2">
                    <Input inputMode="numeric" placeholder="Item no. on the scale" {...register('pluCode')} />
                  </Field>
                )}
              </OptionRow>
              <OptionRow title="Sell on credit" description="Allowed on customer accounts" checked={flag('creditAllowed')} onChange={(v) => setFlag('creditAllowed', v)} />
              <OptionRow title="Quick key" description="One-tap button on the Sell screen" checked={flag('isFavourite')} onChange={(v) => setFlag('isFavourite', v)} />
            </div>
          </Section>

          {/* Reorder & suppliers */}
          <Section icon={<Truck className="h-4 w-4" />} title="Reorder & suppliers">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Reorder at" hint="0 = off">
                <NumberInput value={reorder.level} decimals={3} min={0} onChange={(v) => setReorder({ ...reorder, level: v })} />
              </Field>
              <Field label="Order qty" hint={unitCode ? `in ${unitCode}` : undefined}>
                <NumberInput value={reorder.qty} decimals={3} min={0} onChange={(v) => setReorder({ ...reorder, qty: v })} />
              </Field>
            </div>
            <SupplierPicker all={suppliers.data?.items ?? []} selected={supplierIds} onChange={setSupplierIds} />
          </Section>
        </div>
      </div>
    </Drawer>
  );
}

function Section({ icon, title, description, actions, children }: { icon: ReactNode; title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-[20px] border border-line p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-tint text-accent-dark">{icon}</span>
          <h4 className="text-[14px] font-medium text-ink">{title}</h4>
          {description && <span className="text-[12px] text-muted">{description}</span>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** One option row: title, short description and a switch; may reveal extra fields. */
function OptionRow({ title, description, checked, onChange, disabled, children }: { title: string; description: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; children?: ReactNode }) {
  return (
    <div className={cn('py-2.5', disabled && 'opacity-55')}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium text-ink">{title}</p>
          <p className="text-[12px] leading-snug text-muted">{description}</p>
        </div>
        <Switch checked={checked} onChange={onChange} disabled={disabled} />
      </div>
      {children}
    </div>
  );
}

/** Profit per unit and margin, with warnings for selling below cost or above MRP. */
function PriceCheck({ sell, cost, mrp }: { sell: number | null; cost: number | null; mrp: number | null }) {
  if (!sell) return null;
  const warnings: string[] = [];
  if (cost && sell < cost) warnings.push('Below cost — you lose money on each sale.');
  if (mrp && sell > mrp) warnings.push('Above the MRP.');
  const profit = cost ? sell - cost : null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-xl bg-raised px-3.5 py-2 text-[13px]">
      {profit !== null ? (
        <>
          <span className="text-muted">
            Profit per unit <span className={cn('font-semibold tabular-nums', profit < 0 ? 'text-danger' : 'text-success')}>{formatMoney(profit)}</span>
          </span>
          <span className="text-muted">
            Margin <span className={cn('font-semibold tabular-nums', profit < 0 ? 'text-danger' : 'text-ink')}>{((profit / sell) * 100).toFixed(1)}%</span>
          </span>
        </>
      ) : (
        <span className="text-muted">Add the cost price to see the profit and margin.</span>
      )}
      {warnings.map((w) => (
        <span key={w} className="flex items-center gap-1.5 font-medium text-warning">
          <AlertTriangle className="h-4 w-4" /> {w}
        </span>
      ))}
    </div>
  );
}

/** Chosen suppliers as small chips; "Add supplier" opens a searchable popup to pick more. */
function SupplierPicker({ all, selected, onChange }: { all: { id: string; name: string }[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const names = new Map(all.map((s) => [s.id, s.name]));
  return (
    <div className="mt-3 border-t border-line/70 pt-3">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-label text-muted">Supplied by</p>
        <Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setOpen(true)}>
          {selected.length ? 'Change' : 'Add supplier'}
        </Button>
      </div>
      {selected.length === 0 ? (
        <p className="text-[12.5px] text-muted">None yet — added automatically by the first GRN.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((id) => (
            <span key={id} className="inline-flex h-7 items-center gap-1 rounded-full bg-accent-tint pl-3 pr-1 text-[12.5px] font-medium text-accent-dark">
              {names.get(id) ?? 'Supplier'}
              <button type="button" onClick={() => onChange(selected.filter((x) => x !== id))} className="rounded-full p-1 hover:bg-accent-soft" aria-label={`Remove ${names.get(id) ?? 'supplier'}`}>
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {open && <SupplierDialog all={all} initial={selected} onClose={() => setOpen(false)} onDone={(ids) => (onChange(ids), setOpen(false))} />}
    </div>
  );
}

function SupplierDialog({ all, initial, onClose, onDone }: { all: { id: string; name: string }[]; initial: string[]; onClose: () => void; onDone: (ids: string[]) => void }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>(initial);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all.filter((x) => !s || x.name.toLowerCase().includes(s)).sort((a, b) => a.name.localeCompare(b.name));
  }, [all, q]);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <Modal
      open
      onClose={onClose}
      title="Who supplies this product?"
      description="Used to group reorder suggestions by supplier."
      size="sm"
      footer={
        <>
          <span className="mr-auto text-sm text-muted">{picked.length} selected</span>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onDone(picked)}>Done</Button>
        </>
      }
    >
      <Input autoFocus leading={<Search className="h-4 w-4" />} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find supplier" />
      <div className="mt-3 max-h-[50vh] overflow-y-auto rounded-xl border border-line">
        {all.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted">No suppliers yet — add them on the Purchases screen.</p>
        ) : shown.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted">No supplier matches “{q}”.</p>
        ) : (
          shown.map((s) => {
            const on = picked.includes(s.id);
            return (
              <button key={s.id} type="button" onClick={() => toggle(s.id)} className={cn('flex w-full items-center gap-3 border-b border-line/60 px-3.5 py-2.5 text-left text-sm last:border-b-0', on ? 'bg-accent-tint' : 'hover:bg-raised')}>
                <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded border', on ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-card')}>{on && <Check className="h-3 w-3" />}</span>
                <span className="font-medium text-ink">{s.name}</span>
              </button>
            );
          })
        )}
      </div>
    </Modal>
  );
}
