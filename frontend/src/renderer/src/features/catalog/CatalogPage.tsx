import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Percent, Plus, Search, Tag, Trash2, Upload } from 'lucide-react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Page } from '@renderer/components/layout/AppShell';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  DataTable,
  Field,
  FilterBar,
  FilterItem,
  Input,
  Modal,
  MoneyInput,
  NumberInput,
  PageHeader,
  ProductThumb,
  Select,
  Tabs,
  type ColumnDef,
} from '@renderer/components/ui';
import { productsApi } from '@renderer/api/products';
import { brandsApi, categoriesApi, customerGroupsApi, promotionsApi, taxClassesApi, unitsApi } from '@renderer/api/catalog';
import { errorMessage } from '@renderer/api/client';
import { useProductIndex } from '@renderer/api/productIndex';
import { useServerList } from '@renderer/hooks/useList';
import { formatMoney } from '@renderer/lib/money';
import { fmtDate, fmtQty } from '@renderer/lib/format';
import { toast } from '@renderer/stores/toastStore';
import type { Product, Promotion } from '@renderer/types/api';
import { ProductEditor } from './ProductEditor';
import { ImportDialog, exportFile } from './ImportExport';
import { SimpleCrud } from './SimpleCrud';
import { Code128 } from '../receipts/code128';
import { printDocument } from '../receipts/print';

type TabKey = 'products' | 'categories' | 'brands' | 'units' | 'tax' | 'groups' | 'promotions';

export function CatalogPage() {
  const [tab, setTab] = useState<TabKey>('products');
  return (
    <Page>
      <PageHeader title="Catalog" subtitle="Products, prices, barcodes and promotions." />
      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'products', label: 'Products' },
          { value: 'categories', label: 'Categories' },
          { value: 'brands', label: 'Brands' },
          { value: 'units', label: 'Units' },
          { value: 'tax', label: 'Tax classes' },
          { value: 'groups', label: 'Customer groups' },
          { value: 'promotions', label: 'Promotions' },
        ]}
      />
      {tab === 'products' && <ProductsTab />}
      {tab === 'categories' && (
        <SimpleCrud
          queryKey="categories"
          api={categoriesApi}
          title="Category"
          fields={[
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'nameSi', label: 'Sinhala name', type: 'text' },
            { key: 'nameTa', label: 'Tamil name', type: 'text' },
            { key: 'sort', label: 'Sort order', type: 'number' },
            { key: 'creditAllowed', label: 'Can be sold on credit', type: 'bool', default: true },
          ]}
          columns={[
            { key: 'name', label: 'Name' },
            { key: '_count', label: 'Products', render: (r) => String((r._count as { products: number } | undefined)?.products ?? 0) },
            { key: 'creditAllowed', label: 'Credit', render: (r) => (r.creditAllowed ? 'Allowed' : 'Not allowed') },
          ]}
        />
      )}
      {tab === 'brands' && <SimpleCrud queryKey="brands" api={brandsApi} title="Brand" fields={[{ key: 'name', label: 'Name', type: 'text', required: true }]} columns={[{ key: 'name', label: 'Name' }]} />}
      {tab === 'units' && (
        <SimpleCrud
          queryKey="units"
          api={unitsApi}
          title="Unit"
          fields={[
            { key: 'code', label: 'Code', type: 'text', required: true },
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'decimals', label: 'Decimals allowed (0–3)', type: 'number' },
          ]}
          columns={[
            { key: 'code', label: 'Code' },
            { key: 'name', label: 'Name' },
            { key: 'decimals', label: 'Decimals' },
          ]}
        />
      )}
      {tab === 'tax' && (
        <SimpleCrud
          queryKey="tax-classes"
          api={taxClassesApi}
          title="Tax class"
          fields={[
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'rateBp', label: 'Rate (%)', type: 'percentBp' },
          ]}
          columns={[
            { key: 'name', label: 'Name' },
            { key: 'rateBp', label: 'Rate', render: (r) => `${Number(r.rateBp) / 100}%` },
          ]}
        />
      )}
      {tab === 'groups' && (
        <SimpleCrud
          queryKey="customer-groups"
          api={customerGroupsApi}
          title="Customer group"
          fields={[
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'priceType', label: 'Price list', type: 'select', options: [{ value: 'retail', label: 'Retail prices' }, { value: 'wholesale', label: 'Wholesale prices' }] },
            { key: 'discountBp', label: 'Automatic discount (%)', type: 'percentBp' },
          ]}
          columns={[
            { key: 'name', label: 'Name' },
            { key: 'priceType', label: 'Prices' },
            { key: 'discountBp', label: 'Discount', render: (r) => `${Number(r.discountBp) / 100}%` },
          ]}
        />
      )}
      {tab === 'promotions' && <PromotionsTab />}
    </Page>
  );
}

function ProductsTab() {
  const [categoryId, setCategoryId] = useState('');
  const [flags, setFlags] = useState<'' | 'lowStock' | 'favourite' | 'inactive'>('');
  const [edit, setEdit] = useState<string | 'new' | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<null | 'bulk' | 'labels' | 'import' | 'delete'>(null);
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all });
  const list = useServerList('products', productsApi.list, {
    categoryId: categoryId || undefined,
    lowStock: flags === 'lowStock' ? true : undefined,
    favourite: flags === 'favourite' ? true : undefined,
    active: flags === 'inactive' ? false : undefined,
  });
  const toggle = (id: string) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  const columns: ColumnDef<Product, unknown>[] = [
    {
      id: 'select',
      header: () => <Checkbox checked={list.items.length > 0 && list.items.every((p) => selected.has(p.id))} onChange={(v) => setSelected(v ? new Set([...selected, ...list.items.map((p) => p.id)]) : new Set())} />,
      enableSorting: false,
      meta: { width: 40 },
      cell: ({ row }) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={selected.has(row.original.id)} onChange={() => toggle(row.original.id)} />
        </span>
      ),
    },
    {
      id: 'name',
      header: 'Product',
      accessorKey: 'name',
      cell: ({ row }) => (
        <div className="flex items-center gap-3">
          <ProductThumb url={row.original.imageUrl} />
          <div>
            <p className="font-medium">
              {row.original.name} {!row.original.active && <Badge>inactive</Badge>}
            </p>
            <p className="text-[12px] text-muted">{row.original.sku}</p>
          </div>
        </div>
      ),
    },
    { id: 'category', header: 'Category', enableSorting: false, cell: ({ row }) => row.original.category?.name ?? '—' },
    { id: 'costPrice', header: 'Cost', accessorKey: 'costPrice', enableSorting: false, meta: { align: 'right' }, cell: ({ getValue }) => formatMoney(getValue() as number) },
    { id: 'sellingPrice', header: 'Price', accessorKey: 'sellingPrice', meta: { align: 'right' }, cell: ({ row }) => <b>{formatMoney(row.original.sellingPrice)}{row.original.soldByWeight ? `/${row.original.unit?.code}` : ''}</b> },
    {
      id: 'stock',
      header: 'Stock',
      enableSorting: false,
      meta: { align: 'right' },
      cell: ({ row }) =>
        row.original.trackStock ? <span className={row.original.lowStock ? 'font-medium text-warning' : ''}>{fmtQty(row.original.stockOnHand, row.original.unit?.code)}</span> : <span className="text-muted">—</span>,
    },
  ];

  return (
    <>
      <FilterBar>
        <FilterItem label="Search">
          <Input leading={<Search className="h-4 w-4" />} value={list.search} onChange={(e) => list.setSearch(e.target.value)} placeholder="Name, SKU or barcode" />
        </FilterItem>
        <FilterItem label="Category">
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">All categories</option>
            {categories.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </FilterItem>
        <FilterItem label="Show">
          <Select value={flags} onChange={(e) => setFlags(e.target.value as typeof flags)}>
            <option value="">All products</option>
            <option value="lowStock">Low stock</option>
            <option value="favourite">Quick keys</option>
            <option value="inactive">Inactive</option>
          </Select>
        </FilterItem>
      </FilterBar>
      <div className="my-4 flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted">{selected.size ? `${selected.size} selected` : `${list.total} products`}</span>
        <div className="flex-1" />
        <Button variant="secondary" size="sm" icon={<Tag className="h-4 w-4" />} disabled={!selected.size} onClick={() => setDialog('labels')}>
          Print labels
        </Button>
        <Button variant="secondary" size="sm" icon={<Percent className="h-4 w-4" />} onClick={() => setDialog('bulk')}>
          Bulk price edit
        </Button>
        <Button variant="secondary" size="sm" icon={<Trash2 className="h-4 w-4" />} disabled={!selected.size} onClick={() => setDialog('delete')}>
          Delete
        </Button>
        <Button variant="secondary" size="sm" icon={<Upload className="h-4 w-4" />} onClick={() => setDialog('import')}>
          Import
        </Button>
        <Button variant="secondary" size="sm" icon={<Download className="h-4 w-4" />} onClick={() => void exportFile(() => productsApi.exportFile('xlsx'), 'products.xlsx')}>
          Export
        </Button>
        <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
          New product
        </Button>
      </div>
      <DataTable data={list.items} columns={columns} loading={list.query.isLoading} sorting={list.sorting} onSortingChange={list.setSorting} page={list.pageProps} onRowClick={(p) => setEdit(p.id)} />
      {edit && <ProductEditor productId={edit} onClose={() => setEdit(null)} />}
      {dialog === 'bulk' && <BulkPriceDialog productIds={[...selected]} onClose={() => setDialog(null)} onDone={() => void list.query.refetch()} />}
      {dialog === 'labels' && <LabelsDialog ids={[...selected]} onClose={() => setDialog(null)} />}
      {dialog === 'import' && (
        <ImportDialog
          title="Import products"
          columns="sku, name, name_si, name_ta, category, brand, unit, barcodes, plu_code, sold_by_weight, cost_price, selling_price, wholesale_price, mrp, tax_class, reorder_level, reorder_qty, track_stock, track_batches, credit_allowed, active"
          onClose={() => setDialog(null)}
          run={(f, n, dry) => productsApi.importFile(f, n, dry)}
          onDone={() => {
            void list.query.refetch();
            void useProductIndex.getState().refresh(true);
          }}
        />
      )}
      <ConfirmDialog
        open={dialog === 'delete'}
        onClose={() => setDialog(null)}
        title={`Delete ${selected.size} products?`}
        message="They disappear from the till and lists. Sales history keeps them."
        danger
        confirmLabel="Delete"
        onConfirm={async () => {
          for (const id of selected) {
            try {
              await productsApi.remove(id);
            } catch (e) {
              toast.error('Not deleted', errorMessage(e));
            }
          }
          setSelected(new Set());
          setDialog(null);
          void list.query.refetch();
          void useProductIndex.getState().refresh(true);
        }}
      />
    </>
  );
}

function BulkPriceDialog({ productIds, onClose, onDone }: { productIds: string[]; onClose: () => void; onDone: () => void }) {
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all });
  const brands = useQuery({ queryKey: ['brands', 'all'], queryFn: brandsApi.all });
  const [scope, setScope] = useState(productIds.length ? 'selected' : 'category');
  const [scopeId, setScopeId] = useState('');
  const [field, setField] = useState('sellingPrice');
  const [mode, setMode] = useState('percent');
  const [value, setValue] = useState<number | null>(5);
  const [round, setRound] = useState('100');
  const body = (preview: boolean) => ({
    productIds: scope === 'selected' ? productIds : undefined,
    categoryId: scope === 'category' ? scopeId : undefined,
    brandId: scope === 'brand' ? scopeId : undefined,
    field,
    mode,
    value: mode === 'amount' || mode === 'set' ? Math.round((value ?? 0) * 100) : (value ?? 0),
    roundToCents: Number(round) || undefined,
    preview,
  });
  const preview = useMutation({ mutationFn: () => productsApi.bulkPrice(body(true)), onError: (e) => toast.error('Preview failed', errorMessage(e)) });
  const apply = useMutation({
    mutationFn: () => productsApi.bulkPrice(body(false)),
    onSuccess: (r) => {
      toast.success(`${r.count} prices updated`);
      void useProductIndex.getState().refresh();
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not applied', errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Bulk price edit"
      size="lg"
      footer={
        <>
          <Button variant="secondary" loading={preview.isPending} onClick={() => preview.mutate()}>
            Preview
          </Button>
          <Button disabled={!preview.data?.count} loading={apply.isPending} onClick={() => apply.mutate()}>
            Apply {preview.data?.count ?? ''} changes
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-3 gap-4">
        <Field label="Apply to">
          <Select value={scope} onChange={(e) => (setScope(e.target.value), setScopeId(''))}>
            {productIds.length > 0 && <option value="selected">{productIds.length} selected products</option>}
            <option value="category">A category</option>
            <option value="brand">A brand</option>
          </Select>
        </Field>
        {scope !== 'selected' && (
          <Field label={scope === 'category' ? 'Category' : 'Brand'}>
            <Select value={scopeId} onChange={(e) => setScopeId(e.target.value)}>
              <option value="">Choose…</option>
              {(scope === 'category' ? categories.data : brands.data)?.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Price">
          <Select value={field} onChange={(e) => setField(e.target.value)}>
            <option value="sellingPrice">Selling price</option>
            <option value="wholesalePrice">Wholesale price</option>
            <option value="mrp">MRP</option>
          </Select>
        </Field>
        <Field label="Change">
          <Select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="percent">Increase by % (negative = decrease)</option>
            <option value="amount">Increase by Rs.</option>
            <option value="set">Set to Rs.</option>
            <option value="margin_on_cost">Cost + margin %</option>
          </Select>
        </Field>
        <Field label="Value">
          <NumberInput value={value} decimals={2} onChange={setValue} />
        </Field>
        <Field label="Round to">
          <Select value={round} onChange={(e) => setRound(e.target.value)}>
            <option value="">No rounding</option>
            <option value="100">Rs. 1</option>
            <option value="500">Rs. 5</option>
            <option value="1000">Rs. 10</option>
          </Select>
        </Field>
      </div>
      {preview.data && (
        <div className="mt-5 max-h-72 overflow-y-auto rounded-xl border border-line bg-card">
          <table className="w-full text-sm">
            <tbody>
              {preview.data.changes.map((c) => (
                <tr key={c.productId} className="border-b border-line/60">
                  <td className="px-3 py-1.5">
                    {c.name} <span className="text-muted">{c.sku}</span>
                  </td>
                  <td className="text-right tabular-nums text-muted line-through">{formatMoney(c.oldPrice)}</td>
                  <td className="px-3 text-right font-semibold tabular-nums">{formatMoney(c.newPrice)}</td>
                </tr>
              ))}
              {!preview.data.changes.length && (
                <tr>
                  <td className="p-4 text-center text-muted">No prices would change.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

function LabelsDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const labels = useQuery({ queryKey: ['labels', ids], queryFn: () => productsApi.labels(ids) });
  const [copies, setCopies] = useState<number | null>(1);
  const print = () => {
    const items = (labels.data ?? []).flatMap((l) => Array.from({ length: copies ?? 1 }, () => l));
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      @page { size: A4; margin: 8mm; } body { font-family: Arial; margin: 0; }
      .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm; }
      .l { border: 1px dashed #bbb; height: 34mm; padding: 2mm; display: flex; flex-direction: column; align-items: center; justify-content: space-between; overflow: hidden; }
      .n { font-size: 10pt; font-weight: 600; text-align: center; } .p { font-size: 14pt; font-weight: 700; } .s { font-size: 7pt; color: #555; }
    </style></head><body><div class="grid">${items
      .map(
        (l) =>
          `<div class="l"><div class="s">${l.shopName}</div><div class="n">${l.name}</div>${renderToStaticMarkup(<Code128 value={l.barcode} height={30} moduleWidth={1} />)}<div class="s">${l.barcode}</div><div class="p">${l.currencySymbol}${(l.price / 100).toFixed(2)}${l.unit === 'kg' ? '/kg' : ''}</div></div>`,
      )
      .join('')}</div></body></html>`;
    void printDocument(html);
  };
  return (
    <Modal open onClose={onClose} title={`Print labels (${ids.length} products)`} size="sm" footer={<Button onClick={print} disabled={!labels.data}>Print</Button>}>
      <Field label="Copies of each label">
        <NumberInput value={copies} min={1} onChange={setCopies} />
      </Field>
      <p className="mt-3 text-sm text-muted">A4 sticker sheet, 3 labels per row: shop name, product, barcode and price.</p>
    </Modal>
  );
}

function PromotionsTab() {
  const qc = useQueryClient();
  const promos = useQuery({ queryKey: ['promotions'], queryFn: promotionsApi.list });
  const [edit, setEdit] = useState<Promotion | 'new' | null>(null);
  const columns: ColumnDef<Promotion, unknown>[] = [
    { id: 'name', header: 'Promotion', accessorKey: 'name', cell: ({ row }) => <span className="font-medium">{row.original.name}</span> },
    {
      id: 'rule',
      header: 'Rule',
      enableSorting: false,
      cell: ({ row: { original: p } }) =>
        p.type === 'percent' ? `${p.valuePercent}% off` : p.type === 'amount' ? `${formatMoney(p.value)} off each` : p.type === 'buy_x_get_y' ? `Buy ${p.buyQty} get ${p.getQty} free` : `${p.bundleQty} for ${formatMoney(p.bundlePrice)}`,
    },
    { id: 'targets', header: 'Applies to', enableSorting: false, cell: ({ row }) => `${row.original.productIds.length} products, ${row.original.categoryIds.length} categories` },
    { id: 'dates', header: 'Dates', enableSorting: false, cell: ({ row }) => `${fmtDate(row.original.startsAt)} – ${row.original.endsAt ? fmtDate(row.original.endsAt) : 'open'}` },
    { id: 'active', header: 'Status', accessorKey: 'active', cell: ({ getValue }) => <Badge tone={getValue() ? 'green' : 'grey'}>{getValue() ? 'Active' : 'Off'}</Badge> },
  ];
  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
          New promotion
        </Button>
      </div>
      <DataTable data={promos.data ?? []} columns={columns} loading={promos.isLoading} onRowClick={setEdit} />
      {edit && <PromotionEditor promo={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={() => void qc.invalidateQueries({ queryKey: ['promotions'] })} />}
    </>
  );
}

function PromotionEditor({ promo, onClose, onDone }: { promo: Promotion | null; onClose: () => void; onDone: () => void }) {
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all });
  const products = useProductIndex((s) => s.list);
  const [name, setName] = useState(promo?.name ?? '');
  const [type, setType] = useState<Promotion['type']>(promo?.type ?? 'percent');
  const [pct, setPct] = useState<number | null>(promo?.valuePercent ?? 10);
  const [amount, setAmount] = useState<number | null>(promo?.type === 'amount' ? promo.value : null);
  const [buyQty, setBuyQty] = useState<number | null>(promo?.buyQty ?? 2);
  const [getQty, setGetQty] = useState<number | null>(promo?.getQty ?? 1);
  const [bundleQty, setBundleQty] = useState<number | null>(promo?.bundleQty ?? 3);
  const [bundlePrice, setBundlePrice] = useState<number | null>(promo?.bundlePrice ?? null);
  const [startsAt, setStartsAt] = useState(promo?.startsAt?.slice(0, 10) ?? '');
  const [endsAt, setEndsAt] = useState(promo?.endsAt?.slice(0, 10) ?? '');
  const [active, setActive] = useState(promo?.active ?? true);
  const [priority, setPriority] = useState<number | null>(promo?.priority ?? 0);
  const [catIds, setCatIds] = useState<string[]>(promo?.categoryIds ?? []);
  const [prodIds, setProdIds] = useState<string[]>(promo?.productIds ?? []);
  const [q, setQ] = useState('');
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        value: type === 'percent' ? (pct ?? 0) : type === 'amount' ? (amount ?? 0) : 0,
        buyQty,
        getQty,
        bundleQty,
        bundlePrice,
        startsAt: startsAt ? new Date(`${startsAt}T00:00:00`).toISOString() : null,
        endsAt: endsAt ? new Date(`${endsAt}T23:59:59`).toISOString() : null,
        active,
        priority: priority ?? 0,
        productIds: prodIds,
        categoryIds: catIds,
      };
      return promo ? promotionsApi.update(promo.id, body) : promotionsApi.create({ ...body, type });
    },
    onSuccess: () => {
      toast.success('Promotion saved');
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  const remove = useMutation({ mutationFn: () => promotionsApi.remove(promo!.id), onSuccess: () => (onDone(), onClose()) });
  const matches = q.length > 1 ? products.filter((p) => p.name.toLowerCase().includes(q.toLowerCase())).slice(0, 8) : [];
  return (
    <Modal
      open
      onClose={onClose}
      title={promo ? 'Edit promotion' : 'New promotion'}
      size="lg"
      footer={
        <>
          {promo && (
            <Button variant="danger" onClick={() => remove.mutate()}>
              Delete
            </Button>
          )}
          <div className="flex-1" />
          <Button loading={save.isPending} disabled={!name || (!catIds.length && !prodIds.length)} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-3 gap-4">
        <Field label="Name" className="col-span-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Avurudu tea offer" />
        </Field>
        <Field label="Type">
          <Select value={type} onChange={(e) => setType(e.target.value as Promotion['type'])} disabled={!!promo}>
            <option value="percent">% off</option>
            <option value="amount">Rs. off each</option>
            <option value="buy_x_get_y">Buy X get Y free</option>
            <option value="multi_buy">Multi-buy (3 for Rs.500)</option>
          </Select>
        </Field>
        {type === 'percent' && (
          <Field label="Percent off">
            <NumberInput value={pct} decimals={2} onChange={setPct} />
          </Field>
        )}
        {type === 'amount' && (
          <Field label="Amount off each">
            <MoneyInput value={amount} onChange={setAmount} />
          </Field>
        )}
        {type === 'buy_x_get_y' && (
          <>
            <Field label="Buy">
              <NumberInput value={buyQty} onChange={setBuyQty} min={1} />
            </Field>
            <Field label="Get free">
              <NumberInput value={getQty} onChange={setGetQty} min={1} />
            </Field>
          </>
        )}
        {type === 'multi_buy' && (
          <>
            <Field label="Quantity">
              <NumberInput value={bundleQty} onChange={setBundleQty} min={2} />
            </Field>
            <Field label="Bundle price">
              <MoneyInput value={bundlePrice} onChange={setBundlePrice} />
            </Field>
          </>
        )}
        <Field label="Starts">
          <Input type="date" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
        </Field>
        <Field label="Ends">
          <Input type="date" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
        </Field>
        <Field label="Priority" hint="Higher wins when several apply">
          <NumberInput value={priority} onChange={setPriority} />
        </Field>
      </div>
      <div className="mt-4">
        <Checkbox checked={active} onChange={setActive} label="Active" />
      </div>
      <div className="mt-5 grid grid-cols-2 gap-4">
        <Field label="Categories">
          <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line bg-card p-2">
            {categories.data?.map((c) => (
              <Checkbox key={c.id} checked={catIds.includes(c.id)} onChange={(v) => setCatIds(v ? [...catIds, c.id] : catIds.filter((x) => x !== c.id))} label={c.name} />
            ))}
          </div>
        </Field>
        <Field label="Products">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search to add" />
          {matches.map((p) => (
            <button key={p.id} className="block w-full px-2 py-1 text-left text-sm hover:bg-zebra" onClick={() => (setProdIds([...new Set([...prodIds, p.id])]), setQ(''))}>
              + {p.name}
            </button>
          ))}
          <div className="mt-2 flex flex-wrap gap-1">
            {prodIds.map((id) => (
              <Badge key={id} tone="olive">
                {useProductIndex.getState().byId.get(id)?.name ?? 'Product'}
                <button className="ml-1" onClick={() => setProdIds(prodIds.filter((x) => x !== id))}>
                  ×
                </button>
              </Badge>
            ))}
          </div>
        </Field>
      </div>
    </Modal>
  );
}
