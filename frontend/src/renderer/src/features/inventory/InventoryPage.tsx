import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, ClipboardCheck, PackageMinus, Plus, Search, Trash2 } from 'lucide-react';
import { Page } from '@renderer/components/layout/AppShell';
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  EmptyState,
  Field,
  FilterBar,
  FilterItem,
  Input,
  KpiStat,
  Modal,
  NumberInput,
  PageHeader,
  SegmentedControl,
  Select,
  Spinner,
  StatusPill,
  Tabs,
  type ColumnDef,
} from '@renderer/components/ui';
import { ProductPicker } from '@renderer/components/ProductPicker';
import { inventoryApi } from '@renderer/api/backoffice';
import { categoriesApi, outletsApi } from '@renderer/api/catalog';
import { errorMessage } from '@renderer/api/client';
import { useProductIndex } from '@renderer/api/productIndex';
import { useServerList } from '@renderer/hooks/useList';
import { formatMoney } from '@renderer/lib/money';
import { fmtDateTime, fmtDay, fmtQty } from '@renderer/lib/format';
import { useCan } from '@renderer/stores/authStore';
import { toast } from '@renderer/stores/toastStore';
import type { StockBatch, StockMovement, StockRow, StockTake } from '@renderer/types/api';

type TabKey = 'stock' | 'expiry' | 'adjustments' | 'takes' | 'transfers' | 'movements';

export function InventoryPage() {
  const [tab, setTab] = useState<TabKey>('stock');
  return (
    <Page>
      <PageHeader title="Inventory" subtitle="Stock on hand, expiry, adjustments, counts and transfers." />
      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'stock', label: 'Stock on hand' },
          { value: 'expiry', label: 'Batches & expiry' },
          { value: 'adjustments', label: 'Adjustments' },
          { value: 'takes', label: 'Stock take' },
          { value: 'transfers', label: 'Transfers' },
          { value: 'movements', label: 'Movements' },
        ]}
      />
      {tab === 'stock' && <StockTab />}
      {tab === 'expiry' && <ExpiryTab />}
      {tab === 'adjustments' && <AdjustmentsTab />}
      {tab === 'takes' && <StockTakesTab />}
      {tab === 'transfers' && <TransfersTab />}
      {tab === 'movements' && <MovementsTab />}
    </Page>
  );
}

function StockTab() {
  const [categoryId, setCategoryId] = useState('');
  const [low, setLow] = useState(false);
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all });
  const list = useServerList('inventory-stock', inventoryApi.stock, { categoryId: categoryId || undefined, lowStock: low || undefined });
  const columns: ColumnDef<StockRow, unknown>[] = [
    { id: 'name', header: 'Product', cell: ({ row }) => (<div><p className="font-medium">{row.original.name}</p><p className="text-[12px] text-muted">{row.original.sku}</p></div>) },
    { id: 'category', header: 'Category', accessorKey: 'category', cell: ({ getValue }) => (getValue() as string) ?? '—' },
    {
      id: 'qty',
      header: 'On hand',
      meta: { align: 'right' },
      cell: ({ row: { original: r } }) => <span className={r.qty < 0 ? 'font-semibold text-danger' : r.lowStock ? 'font-semibold text-warning' : ''}>{fmtQty(r.qty, r.unit)}</span>,
    },
    { id: 'reorderLevel', header: 'Reorder at', accessorKey: 'reorderLevel', meta: { align: 'right' }, cell: ({ getValue }) => fmtQty(getValue() as number) },
    { id: 'valueAtCost', header: 'Cost value', accessorKey: 'valueAtCost', meta: { align: 'right' }, cell: ({ getValue }) => formatMoney(getValue() as number) },
    { id: 'valueAtRetail', header: 'Retail value', accessorKey: 'valueAtRetail', meta: { align: 'right' }, cell: ({ getValue }) => formatMoney(getValue() as number) },
    { id: 'status', header: 'Status', cell: ({ row: { original: r } }) => (r.qty < 0 ? <Badge tone="red">Negative</Badge> : r.qty === 0 ? <Badge tone="red">Out</Badge> : r.lowStock ? <Badge tone="amber">Low</Badge> : <Badge tone="green">OK</Badge>) },
  ];
  return (
    <>
      <FilterBar>
        <FilterItem label="Search">
          <Input leading={<Search className="h-4 w-4" />} value={list.search} onChange={(e) => list.setSearch(e.target.value)} placeholder="Name or SKU" />
        </FilterItem>
        <FilterItem label="Category">
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">All</option>
            {categories.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </FilterItem>
        <FilterItem label="Show">
          <Select value={low ? 'low' : ''} onChange={(e) => setLow(e.target.value === 'low')}>
            <option value="">All stock</option>
            <option value="low">Low / out / negative</option>
          </Select>
        </FilterItem>
      </FilterBar>
      <DataTable className="mt-4" data={list.items} columns={columns} loading={list.query.isLoading} page={list.pageProps} />
    </>
  );
}

function ExpiryTab() {
  const [days, setDays] = useState<'7' | '30' | '60'>('30');
  const [writeOff, setWriteOff] = useState<StockBatch | null>(null);
  const canAdjust = useCan('inventory.adjust');
  const list = useServerList('inventory-batches', inventoryApi.batches, { expiringWithinDays: Number(days) }, { pageSize: 100 });
  const qc = useQueryClient();
  const today = new Date().toISOString().slice(0, 10);
  const columns: ColumnDef<StockBatch, unknown>[] = [
    { id: 'product', header: 'Product', cell: ({ row }) => <span className="font-medium">{row.original.product?.name}</span> },
    { id: 'batchNo', header: 'Batch', accessorKey: 'batchNo', cell: ({ getValue }) => (getValue() as string) ?? '—' },
    {
      id: 'expiryDate',
      header: 'Expiry',
      cell: ({ row }) => {
        const d = row.original.expiryDate?.slice(0, 10) ?? '';
        return <span className={d < today ? 'font-semibold text-danger' : 'text-warning'}>{fmtDay(d)}{d < today && ' (expired)'}</span>;
      },
    },
    { id: 'qtyRemaining', header: 'Remaining', accessorKey: 'qtyRemaining', meta: { align: 'right' }, cell: ({ getValue }) => fmtQty(getValue() as number) },
    { id: 'value', header: 'Cost value', meta: { align: 'right' }, cell: ({ row }) => formatMoney(Math.round(row.original.qtyRemaining * row.original.unitCost)) },
    {
      id: 'actions',
      header: '',
      cell: ({ row }) =>
        canAdjust && (
          <Button size="sm" variant="secondary" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={(e) => (e.stopPropagation(), setWriteOff(row.original))}>
            Write off
          </Button>
        ),
    },
  ];
  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <span className="text-sm text-muted">Expiring within</span>
        <SegmentedControl
          value={days}
          onChange={setDays}
          items={[
            { value: '7', label: '7 days' },
            { value: '30', label: '30 days' },
            { value: '60', label: '60 days' },
          ]}
        />
      </div>
      <DataTable data={list.items} columns={columns} loading={list.query.isLoading} page={list.pageProps} empty={<EmptyState title="Nothing expiring in this period" />} />
      <ConfirmDialog
        open={!!writeOff}
        onClose={() => setWriteOff(null)}
        title="Write off this batch as expired?"
        message={writeOff && `${fmtQty(writeOff.qtyRemaining)} × ${writeOff.product?.name} (batch ${writeOff.batchNo ?? '—'}) will be removed from stock.`}
        danger
        confirmLabel="Write off"
        onConfirm={async () => {
          try {
            await inventoryApi.adjust({ reason: 'expired', note: `Batch ${writeOff!.batchNo ?? ''} expired`, lines: [{ productId: writeOff!.productId, qty: -writeOff!.qtyRemaining, batchId: writeOff!.id }] });
            toast.success('Written off');
            void qc.invalidateQueries({ queryKey: ['inventory-batches'] });
          } catch (e) {
            toast.error('Not written off', errorMessage(e));
          }
          setWriteOff(null);
        }}
      />
    </>
  );
}

function AdjustmentsTab() {
  const [creating, setCreating] = useState(false);
  const list = useServerList('inventory-adjustments', inventoryApi.adjustments, {});
  const byId = useProductIndex((s) => s.byId);
  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
          New adjustment
        </Button>
      </div>
      <DataTable
        data={list.items}
        loading={list.query.isLoading}
        page={list.pageProps}
        columns={[
          { id: 'createdAt', header: 'Date', cell: ({ row }) => fmtDateTime(row.original.createdAt) },
          { id: 'reason', header: 'Reason', cell: ({ row }) => <Badge tone="olive">{row.original.reason.replace('_', ' ')}</Badge> },
          { id: 'lines', header: 'Items', cell: ({ row }) => row.original.lines.map((l) => `${byId.get(l.productId)?.name ?? 'Product'} ${l.qty > 0 ? '+' : ''}${fmtQty(l.qty)}`).join(', ') },
          { id: 'note', header: 'Note', cell: ({ row }) => row.original.note ?? '' },
          { id: 'value', header: 'Value', meta: { align: 'right' }, cell: ({ row }) => <span className={row.original.valueTotal < 0 ? 'text-danger' : 'text-success'}>{formatMoney(row.original.valueTotal)}</span> },
        ]}
      />
      {creating && <AdjustmentDialog onClose={() => setCreating(false)} onDone={() => void list.query.refetch()} />}
    </>
  );
}

function AdjustmentDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('damaged');
  const [note, setNote] = useState('');
  const [direction, setDirection] = useState<'remove' | 'add'>('remove');
  const [lines, setLines] = useState<{ productId: string; name: string; unit: string | null; qty: number | null }[]>([]);
  const m = useMutation({
    mutationFn: () => inventoryApi.adjust({ reason, note: note || undefined, lines: lines.filter((l) => l.qty).map((l) => ({ productId: l.productId, qty: (direction === 'remove' ? -1 : 1) * (l.qty ?? 0) })) }),
    onSuccess: (r) => {
      toast.success('Stock adjusted', formatMoney(r.valueTotal));
      void useProductIndex.getState().refresh(true);
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} title="Stock adjustment" description="Manager permission (or PIN). Recorded in the audit log." size="lg" footer={<Button loading={m.isPending} disabled={!lines.some((l) => l.qty)} onClick={() => m.mutate()}>Save adjustment</Button>}>
      <div className="grid grid-cols-3 gap-4">
        <Field label="Direction">
          <SegmentedControl
            value={direction}
            onChange={setDirection}
            items={[
              { value: 'remove', label: 'Remove stock' },
              { value: 'add', label: 'Add stock' },
            ]}
          />
        </Field>
        <Field label="Reason">
          <Select value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="damaged">Damaged</option>
            <option value="expired">Expired</option>
            <option value="theft">Theft / missing</option>
            <option value="own_use">Own use</option>
            <option value="correction">Correction</option>
          </Select>
        </Field>
        <Field label="Note">
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="mt-4">
        <ProductPicker autoFocus onPick={(p) => setLines((ls) => (ls.some((l) => l.productId === p.id) ? ls : [...ls, { productId: p.id, name: p.name, unit: p.unit, qty: 1 }]))} />
      </div>
      <LinesQtyTable lines={lines} setLines={setLines} />
    </Modal>
  );
}

function LinesQtyTable<T extends { productId: string; name: string; unit: string | null; qty: number | null }>({ lines, setLines }: { lines: T[]; setLines: (fn: (l: T[]) => T[]) => void }) {
  if (!lines.length) return <p className="mt-4 text-sm text-muted">No items yet.</p>;
  return (
    <table className="mt-4 w-full text-sm">
      <tbody>
        {lines.map((l) => (
          <tr key={l.productId} className="border-b border-line/60">
            <td className="py-2">{l.name}</td>
            <td className="w-36">
              <NumberInput value={l.qty} decimals={3} min={0} onChange={(v) => setLines((ls) => ls.map((x) => (x.productId === l.productId ? { ...x, qty: v } : x)))} />
            </td>
            <td className="w-12 pl-2 text-muted">{l.unit}</td>
            <td className="w-8">
              <button onClick={() => setLines((ls) => ls.filter((x) => x.productId !== l.productId))} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-danger-tint hover:text-danger" aria-label="Remove">
                <Trash2 className="h-4 w-4" />
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StockTakesTab() {
  const qc = useQueryClient();
  const takes = useQuery({ queryKey: ['stock-takes'], queryFn: inventoryApi.takes });
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all });
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [catIds, setCatIds] = useState<string[]>([]);
  const start = useMutation({
    mutationFn: () => inventoryApi.startTake({ categoryIds: catIds.length ? catIds : undefined }),
    onSuccess: (t) => {
      setCreating(false);
      void qc.invalidateQueries({ queryKey: ['stock-takes'] });
      setOpen(t.id);
    },
    onError: (e) => toast.error('Not started', errorMessage(e)),
  });
  if (open) return <StockTakeCount id={open} onBack={() => setOpen(null)} />;
  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => setCreating(true)}>
          Start stock take
        </Button>
      </div>
      <DataTable
        data={takes.data ?? []}
        loading={takes.isLoading}
        onRowClick={(t) => setOpen(t.id)}
        columns={[
          { id: 'createdAt', header: 'Started', cell: ({ row }) => fmtDateTime(row.original.createdAt) },
          { id: 'lines', header: 'Products', cell: ({ row }) => row.original._count?.lines ?? row.original.lines?.length ?? 0 },
          { id: 'status', header: 'Status', cell: ({ row }) => <StatusPill status={row.original.status} /> },
          { id: 'approvedAt', header: 'Approved', cell: ({ row }) => fmtDateTime(row.original.approvedAt) },
        ]}
      />
      {creating && (
        <Modal open onClose={() => setCreating(false)} title="Start a stock take" description="The system quantity is recorded now. Sales during counting are taken into account at approval." size="md" footer={<Button loading={start.isPending} onClick={() => start.mutate()}>Start counting</Button>}>
          <p className="mb-2 text-sm">Count everything, or pick categories:</p>
          <div className="grid max-h-72 grid-cols-2 gap-1 overflow-y-auto">
            {categories.data?.map((c) => (
              <label key={c.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={catIds.includes(c.id)} onChange={(e) => setCatIds(e.target.checked ? [...catIds, c.id] : catIds.filter((x) => x !== c.id))} />
                {c.name}
              </label>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}

function StockTakeCount({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient();
  const canApprove = useCan('inventory.stocktake_approve');
  const take = useQuery({ queryKey: ['stock-take', id], queryFn: () => inventoryApi.take(id) });
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const [filter, setFilter] = useState('');
  const [approve, setApprove] = useState(false);
  const save = useMutation({
    mutationFn: (opts: { submit?: boolean; cancel?: boolean }) => inventoryApi.count(id, { counts: Object.entries(counts).map(([productId, countedQty]) => ({ productId, countedQty })), ...opts }),
    onSuccess: () => {
      toast.success('Counts saved');
      setCounts({});
      void take.refetch();
      void qc.invalidateQueries({ queryKey: ['stock-takes'] });
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  const approveM = useMutation({
    mutationFn: () => inventoryApi.approveTake(id),
    onSuccess: (r) => {
      toast.success('Stock take approved', `Variance value ${formatMoney(r.varianceValue)}`);
      void useProductIndex.getState().refresh(true);
      void take.refetch();
      setApprove(false);
    },
    onError: (e) => toast.error('Not approved', errorMessage(e)),
  });
  if (!take.data) return <Spinner />;
  const t: StockTake = take.data;
  const editable = t.status === 'counting' || t.status === 'submitted';
  const value = (l: StockTake['lines'][number]) => (counts[l.productId] !== undefined ? counts[l.productId] : l.countedQty);
  const lines = t.lines.filter((l) => !filter || l.product?.name.toLowerCase().includes(filter.toLowerCase()) || l.product?.sku.toLowerCase() === filter.toLowerCase());
  const counted = t.lines.filter((l) => value(l) !== null).length;
  const varianceValue = t.lines.reduce((a, l) => {
    const v = value(l);
    return v === null || v === undefined ? a : a + Math.round((v - l.systemQty) * (l.product?.costPrice ?? 0));
  }, 0);
  return (
    <div>
      <button onClick={onBack} className="mb-3 text-sm text-accent">
        ← All stock takes
      </button>
      <div className="mb-4 grid grid-cols-3 gap-4">
        <KpiStat label="Status" value={<StatusPill status={t.status} />} delta={fmtDateTime(t.createdAt)} />
        <KpiStat label="Counted" value={`${counted} / ${t.lines.length}`} />
        <KpiStat label="Variance value (est.)" value={formatMoney(varianceValue)} tone={varianceValue < 0 ? 'down' : 'neutral'} />
      </div>
      <div className="mb-3 flex gap-2">
        <div className="flex-1">
          <ProductPicker
            placeholder="Scan an item to count it (+1)"
            onPick={(p, pack) => {
              const line = t.lines.find((l) => l.productId === p.id);
              if (!line) return toast.warning(`${p.name} is not part of this stock take`);
              setCounts((c) => ({ ...c, [p.id]: Math.round(((c[p.id] ?? line.countedQty ?? 0) + pack) * 1000) / 1000 }));
            }}
          />
        </div>
        <Input className="w-64" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter list" />
      </div>
      <div className="overflow-hidden rounded-card border border-line bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-label uppercase text-muted">
              <th className="px-4 py-2 text-left">Product</th>
              <th className="text-right">System qty</th>
              <th className="w-40 text-right">Counted</th>
              <th className="px-4 text-right">Variance</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const v = value(l);
              const variance = v === null || v === undefined ? null : Math.round((v - l.systemQty) * 1000) / 1000;
              return (
                <tr key={l.id} className="border-b border-line/60">
                  <td className="px-4 py-1.5">
                    {l.product?.name} <span className="text-[12px] text-muted">{l.product?.sku}</span>
                  </td>
                  <td className="text-right tabular-nums">{fmtQty(l.systemQty)}</td>
                  <td className="py-1 pl-6">{editable ? <NumberInput value={v ?? null} decimals={3} min={0} onChange={(x) => setCounts({ ...counts, [l.productId]: x })} /> : fmtQty(v)}</td>
                  <td className={`px-4 text-right tabular-nums ${variance === null ? 'text-muted' : variance < 0 ? 'text-danger' : variance > 0 ? 'text-success' : ''}`}>{variance === null ? '—' : variance > 0 ? `+${fmtQty(variance)}` : fmtQty(variance)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editable && (
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => save.mutate({ cancel: true })}>
            Cancel stock take
          </Button>
          <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate({})}>
            Save counts
          </Button>
          <Button variant="secondary" onClick={() => save.mutate({ submit: true })}>
            Submit for approval
          </Button>
          {canApprove && (
            <Button onClick={() => setApprove(true)} disabled={Object.keys(counts).length > 0}>
              Approve & adjust stock
            </Button>
          )}
        </div>
      )}
      <ConfirmDialog open={approve} onClose={() => setApprove(false)} title="Approve this stock take?" message="Stock is adjusted by (counted − system qty at start). Sales made while counting are kept." confirmLabel="Approve" loading={approveM.isPending} onConfirm={() => approveM.mutate()} />
    </div>
  );
}

function TransfersTab() {
  const qc = useQueryClient();
  const outlets = useQuery({ queryKey: ['outlets', 'all'], queryFn: outletsApi.all });
  const transfers = useQuery({ queryKey: ['transfers'], queryFn: () => inventoryApi.transfers() });
  const byId = useProductIndex((s) => s.byId);
  const [creating, setCreating] = useState(false);
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
      void qc.invalidateQueries({ queryKey: ['transfers'] });
      void useProductIndex.getState().refresh(true);
    } catch (e) {
      toast.error('Failed', errorMessage(e));
    }
  };
  const outletName = (id: string) => outlets.data?.find((o) => o.id === id)?.name ?? '—';
  if ((outlets.data?.length ?? 0) < 2) return <EmptyState icon={<ArrowRightLeft className="h-6 w-6" />} title="Only one outlet" description="Transfers become available when a second outlet or warehouse is added in Setup." />;
  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
          New transfer
        </Button>
      </div>
      <DataTable
        data={transfers.data ?? []}
        loading={transfers.isLoading}
        columns={[
          { id: 'no', header: 'Transfer', cell: ({ row }) => <span className="font-medium">{row.original.transferNo}</span> },
          { id: 'route', header: 'From → To', cell: ({ row }) => `${outletName(row.original.fromOutletId)} → ${outletName(row.original.toOutletId)}` },
          { id: 'items', header: 'Items', cell: ({ row }) => row.original.lines.map((l) => `${byId.get(l.productId)?.name ?? 'Product'} × ${fmtQty(l.qty)}`).join(', ') },
          { id: 'status', header: 'Status', cell: ({ row }) => <StatusPill status={row.original.status} /> },
          {
            id: 'act',
            header: '',
            cell: ({ row: { original: t } }) =>
              t.status === 'draft' ? (
                <Button size="sm" onClick={() => void act(() => inventoryApi.dispatch(t.id), 'Dispatched')}>
                  Dispatch
                </Button>
              ) : t.status === 'dispatched' ? (
                <Button size="sm" onClick={() => void act(() => inventoryApi.receive(t.id), 'Received')}>
                  Receive
                </Button>
              ) : null,
          },
        ]}
      />
      {creating && <TransferDialog outlets={outlets.data ?? []} onClose={() => setCreating(false)} onDone={() => void qc.invalidateQueries({ queryKey: ['transfers'] })} />}
    </>
  );
}

function TransferDialog({ outlets, onClose, onDone }: { outlets: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<{ productId: string; name: string; unit: string | null; qty: number | null }[]>([]);
  const m = useMutation({
    mutationFn: () => inventoryApi.createTransfer({ toOutletId: to, note: note || undefined, lines: lines.filter((l) => l.qty).map((l) => ({ productId: l.productId, qty: l.qty! })) }),
    onSuccess: () => {
      toast.success('Transfer created (draft)');
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not created', errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} title="New stock transfer" size="lg" footer={<Button loading={m.isPending} disabled={!to || !lines.length} onClick={() => m.mutate()}>Create draft</Button>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="To outlet">
          <Select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose…</option>
            {outlets.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Note">
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="mt-4">
        <ProductPicker onPick={(p) => setLines((ls) => (ls.some((l) => l.productId === p.id) ? ls : [...ls, { productId: p.id, name: p.name, unit: p.unit, qty: 1 }]))} />
      </div>
      <LinesQtyTable lines={lines} setLines={setLines} />
    </Modal>
  );
}

function MovementsTab() {
  const [productId, setProductId] = useState<string | null>(null);
  const [type, setType] = useState('');
  const product = useProductIndex((s) => (productId ? s.byId.get(productId) : undefined));
  const list = useServerList('inventory-movements', inventoryApi.movements, { productId: productId ?? undefined, type: type || undefined }, { pageSize: 50 });
  const columns: ColumnDef<StockMovement, unknown>[] = [
    { id: 'at', header: 'Date', cell: ({ row }) => fmtDateTime(row.original.at) },
    { id: 'product', header: 'Product', cell: ({ row }) => row.original.product?.name },
    { id: 'type', header: 'Type', cell: ({ row }) => <Badge tone="olive">{row.original.type.replace('_', ' ')}</Badge> },
    { id: 'qty', header: 'Qty', meta: { align: 'right' }, cell: ({ row }) => <span className={row.original.qty < 0 ? 'text-danger' : 'text-success'}>{row.original.qty > 0 ? '+' : ''}{fmtQty(row.original.qty)}</span> },
    { id: 'unitCost', header: 'Unit cost', meta: { align: 'right' }, cell: ({ row }) => formatMoney(row.original.unitCost) },
    { id: 'balanceAfter', header: 'Balance', meta: { align: 'right' }, cell: ({ row }) => <b>{fmtQty(row.original.balanceAfter)}</b> },
  ];
  return (
    <>
      <FilterBar>
        <FilterItem label="Product" className="min-w-[320px]">
          {product ? (
            <div className="flex items-center gap-2">
              <Badge tone="olive">{product.name}</Badge>
              <button className="text-sm text-accent" onClick={() => setProductId(null)}>
                change
              </button>
            </div>
          ) : (
            <ProductPicker placeholder="All products — pick one to filter" onPick={(p) => setProductId(p.id)} />
          )}
        </FilterItem>
        <FilterItem label="Type">
          <Select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All</option>
            {['sale', 'return', 'grn', 'adjustment', 'stock_take', 'transfer_out', 'transfer_in', 'supplier_return', 'void'].map((t) => (
              <option key={t} value={t}>
                {t.replace('_', ' ')}
              </option>
            ))}
          </Select>
        </FilterItem>
      </FilterBar>
      <DataTable className="mt-4" data={list.items} columns={columns} loading={list.query.isLoading} page={list.pageProps} empty={<EmptyState icon={<PackageMinus className="h-6 w-6" />} title="No movements" />} />
    </>
  );
}
