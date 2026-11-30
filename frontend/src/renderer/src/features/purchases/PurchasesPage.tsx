import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileDown, HandCoins, PackageCheck, Plus, Search, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { Page } from '@renderer/components/layout/AppShell';
import {
  Button,
  DataTable,
  Drawer,
  Field,
  FilterBar,
  FilterItem,
  Input,
  KpiStat,
  Modal,
  MoneyInput,
  NumberInput,
  PageHeader,
  Select,
  Spinner,
  StatusPill,
  Tabs,
  type ColumnDef,
} from '@renderer/components/ui';
import { ProductPicker } from '@renderer/components/ProductPicker';
import { purchasesApi } from '@renderer/api/backoffice';
import { errorMessage } from '@renderer/api/client';
import { useProductIndex } from '@renderer/api/productIndex';
import { useServerList } from '@renderer/hooks/useList';
import { useCurrentSession, useSettingsData } from '@renderer/hooks/useAppData';
import { formatMoney, lineAmount } from '@renderer/lib/money';
import { fmtDate, fmtDateTime, fmtDay, fmtQty } from '@renderer/lib/format';
import { toast } from '@renderer/stores/toastStore';
import type { Grn, PurchaseOrder, Supplier } from '@renderer/types/api';
import { tableDocHtml } from '../receipts/templates';
import { printDocument, saveAsPdf } from '../receipts/print';

type TabKey = 'suppliers' | 'pos' | 'grns' | 'returns';

export function PurchasesPage() {
  const [tab, setTab] = useState<TabKey>('pos');
  const [grnFor, setGrnFor] = useState<PurchaseOrder | 'direct' | null>(null);
  return (
    <Page>
      <PageHeader
        title="Purchases"
        subtitle="Suppliers, purchase orders and goods received."
        actions={
          <Button icon={<PackageCheck className="h-4 w-4" />} onClick={() => setGrnFor('direct')}>
            Receive goods (GRN)
          </Button>
        }
      />
      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'pos', label: 'Purchase orders' },
          { value: 'grns', label: 'Goods received' },
          { value: 'suppliers', label: 'Suppliers' },
          { value: 'returns', label: 'Supplier returns' },
        ]}
      />
      {tab === 'suppliers' && <SuppliersTab />}
      {tab === 'pos' && <PosTab onReceive={setGrnFor} />}
      {tab === 'grns' && <GrnsTab />}
      {tab === 'returns' && <ReturnsTab />}
      {grnFor && <GrnDialog po={grnFor === 'direct' ? null : grnFor} onClose={() => setGrnFor(null)} />}
    </Page>
  );
}

// ───────── Suppliers ─────────
function SuppliersTab() {
  const list = useServerList('suppliers', purchasesApi.suppliers, {});
  const [edit, setEdit] = useState<Supplier | 'new' | null>(null);
  const [view, setView] = useState<string | null>(null);
  const columns: ColumnDef<Supplier, unknown>[] = [
    { id: 'name', header: 'Supplier', accessorKey: 'name', cell: ({ row }) => (<div><p className="font-medium">{row.original.name}</p><p className="text-[12px] text-muted">{row.original.contactPerson}</p></div>) },
    { id: 'phone', header: 'Phone', accessorKey: 'phone', enableSorting: false },
    { id: 'paymentTermDays', header: 'Terms', accessorKey: 'paymentTermDays', enableSorting: false, cell: ({ getValue }) => `${getValue()} days` },
    { id: 'balance', header: 'We owe', accessorKey: 'balance', meta: { align: 'right' }, cell: ({ getValue }) => <b>{formatMoney(getValue() as number)}</b> },
  ];
  return (
    <>
      <div className="mb-4 flex gap-3">
        <div className="flex-1">
          <Input leading={<Search className="h-4 w-4" />} value={list.search} onChange={(e) => list.setSearch(e.target.value)} placeholder="Search suppliers" />
        </div>
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
          New supplier
        </Button>
      </div>
      <DataTable data={list.items} columns={columns} loading={list.query.isLoading} sorting={list.sorting} onSortingChange={list.setSorting} page={list.pageProps} onRowClick={(s) => setView(s.id)} />
      {edit && <SupplierForm supplier={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={() => void list.query.refetch()} />}
      {view && <SupplierDrawer id={view} onClose={() => setView(null)} onEdit={setEdit} />}
    </>
  );
}

function SupplierForm({ supplier, onClose, onDone }: { supplier: Supplier | null; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ name: supplier?.name ?? '', contactPerson: supplier?.contactPerson ?? '', phone: supplier?.phone ?? '', email: supplier?.email ?? '', address: supplier?.address ?? '', paymentTermDays: supplier?.paymentTermDays ?? 30 });
  const m = useMutation({
    mutationFn: () => {
      const body = { ...v, contactPerson: v.contactPerson || null, phone: v.phone || null, email: v.email || null, address: v.address || null };
      return supplier ? purchasesApi.updateSupplier(supplier.id, body) : purchasesApi.createSupplier(body);
    },
    onSuccess: () => {
      toast.success('Supplier saved');
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <Modal open onClose={onClose} title={supplier ? 'Edit supplier' : 'New supplier'} size="md" footer={<Button loading={m.isPending} disabled={!v.name.trim()} onClick={() => m.mutate()}>Save</Button>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Name" required className="col-span-2">
          <Input autoFocus value={v.name} onChange={set('name')} />
        </Field>
        <Field label="Contact person">
          <Input value={v.contactPerson} onChange={set('contactPerson')} />
        </Field>
        <Field label="Phone">
          <Input value={v.phone} onChange={set('phone')} />
        </Field>
        <Field label="Email">
          <Input value={v.email} onChange={set('email')} />
        </Field>
        <Field label="Payment terms (days)">
          <NumberInput value={v.paymentTermDays} min={0} onChange={(x) => setV({ ...v, paymentTermDays: x ?? 0 })} />
        </Field>
        <Field label="Address" className="col-span-2">
          <Input value={v.address} onChange={set('address')} />
        </Field>
      </div>
    </Modal>
  );
}

function SupplierDrawer({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (s: Supplier) => void }) {
  const ledger = useQuery({ queryKey: ['supplier-ledger', id], queryFn: () => purchasesApi.supplierLedger(id) });
  const [paying, setPaying] = useState(false);
  const d = ledger.data;
  return (
    <Drawer open onClose={onClose} title={d?.supplier.name ?? 'Supplier'} width={760}>
      {!d ? (
        <Spinner />
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3">
            <KpiStat label="We owe" value={formatMoney(d.balance)} />
            <KpiStat label="Unpaid GRNs" value={d.openGrns.length} delta={`${d.supplier.paymentTermDays}-day terms`} />
          </div>
          <div className="flex gap-2">
            <Button icon={<HandCoins className="h-4 w-4" />} disabled={d.balance <= 0} onClick={() => setPaying(true)}>
              Pay supplier
            </Button>
            <Button variant="secondary" onClick={() => onEdit(d.supplier)}>
              Edit details
            </Button>
          </div>
          <div>
            <h4 className="mb-2 text-label font-semibold text-muted">Unpaid GRNs</h4>
            <table className="w-full text-sm">
              <tbody>
                {d.openGrns.map((g) => (
                  <tr key={g.id} className="border-b border-line/60">
                    <td className="py-1.5">
                      {g.grnNo} <span className="text-muted">{g.invoiceNo}</span>
                    </td>
                    <td>due {fmtDay(g.dueDate)}</td>
                    <td className="text-right tabular-nums">{formatMoney(g.outstanding)}</td>
                    <td className="text-right">
                      <StatusPill status={g.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <h4 className="mb-2 text-label font-semibold text-muted">Ledger</h4>
            <table className="w-full text-sm">
              <tbody>
                {d.entries
                  .slice()
                  .reverse()
                  .map((e) => (
                    <tr key={e.id} className="border-b border-line/60">
                      <td className="py-1.5 text-muted">{fmtDateTime(e.at)}</td>
                      <td className="capitalize">{e.type}</td>
                      <td>{e.referenceNo}</td>
                      <td className="text-right tabular-nums">{e.credit ? `+${formatMoney(e.credit)}` : `−${formatMoney(e.debit)}`}</td>
                      <td className="text-right font-medium tabular-nums">{formatMoney(e.balanceAfter)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {paying && d && <PaySupplierDialog supplierId={id} balance={d.balance} onClose={() => setPaying(false)} onDone={() => void ledger.refetch()} />}
    </Drawer>
  );
}

function PaySupplierDialog({ supplierId, balance, onClose, onDone }: { supplierId: string; balance: number; onClose: () => void; onDone: () => void }) {
  const session = useCurrentSession();
  const [amount, setAmount] = useState<number | null>(balance);
  const [method, setMethod] = useState('bank');
  const [reference, setReference] = useState('');
  const [key] = useState(() => crypto.randomUUID());
  const m = useMutation({
    mutationFn: () => purchasesApi.paySupplier(supplierId, { amount: amount!, method, reference: reference || undefined, sessionId: method === 'cash' ? session.data?.id : undefined }, key),
    onSuccess: () => {
      toast.success('Supplier paid', formatMoney(amount));
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} title="Pay supplier" description={`Outstanding ${formatMoney(balance)} — allocated to the oldest GRNs first.`} size="sm" footer={<Button loading={m.isPending} disabled={!amount} onClick={() => m.mutate()}>Save payment</Button>}>
      <div className="space-y-4">
        <Field label="Amount">
          <MoneyInput value={amount} onChange={setAmount} autoFocus />
        </Field>
        <Field label="Method" hint={method === 'cash' ? 'Cash from the drawer is recorded as cash out in the current shift' : undefined}>
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="bank">Bank transfer</option>
            <option value="cash">Cash</option>
            <option value="card">Card</option>
            <option value="qr">QR</option>
          </Select>
        </Field>
        <Field label="Reference">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Cheque / transfer no." />
        </Field>
      </div>
    </Modal>
  );
}

// ───────── Purchase orders ─────────
function PosTab({ onReceive }: { onReceive: (po: PurchaseOrder) => void }) {
  const [status, setStatus] = useState('');
  const list = useServerList('pos', purchasesApi.pos, { status: status || undefined });
  const [edit, setEdit] = useState<'new' | null>(null);
  const [view, setView] = useState<string | null>(null);
  const columns: ColumnDef<PurchaseOrder, unknown>[] = [
    { id: 'poNo', header: 'PO', cell: ({ row }) => <span className="font-medium">{row.original.poNo}</span> },
    { id: 'supplier', header: 'Supplier', cell: ({ row }) => row.original.supplier?.name },
    { id: 'createdAt', header: 'Created', cell: ({ row }) => fmtDate(row.original.createdAt) },
    { id: 'expectedDate', header: 'Expected', cell: ({ row }) => fmtDay(row.original.expectedDate) },
    { id: 'total', header: 'Total', meta: { align: 'right' }, cell: ({ row }) => formatMoney(row.original.total) },
    { id: 'status', header: 'Status', cell: ({ row }) => <StatusPill status={row.original.status} /> },
  ];
  return (
    <>
      <FilterBar>
        <FilterItem label="Search">
          <Input leading={<Search className="h-4 w-4" />} value={list.search} onChange={(e) => list.setSearch(e.target.value)} placeholder="PO number" />
        </FilterItem>
        <FilterItem label="Status">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {['draft', 'ordered', 'dispatched', 'partially_received', 'received', 'cancelled'].map((s) => (
              <option key={s} value={s}>
                {s.replace('_', ' ')}
              </option>
            ))}
          </Select>
        </FilterItem>
        <div className="flex items-end">
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
            New purchase order
          </Button>
        </div>
      </FilterBar>
      <DataTable className="mt-4" data={list.items} columns={columns} loading={list.query.isLoading} page={list.pageProps} onRowClick={(p) => setView(p.id)} />
      {edit && <PoForm onClose={() => setEdit(null)} onDone={() => void list.query.refetch()} />}
      {view && <PoDrawer id={view} onClose={() => setView(null)} onReceive={onReceive} onChanged={() => void list.query.refetch()} />}
    </>
  );
}

type PoLine = { productId: string; name: string; unit: string | null; qty: number | null; cost: number | null };

function PoForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const suppliers = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => purchasesApi.suppliers({ pageSize: 200 }) });
  const [supplierId, setSupplierId] = useState('');
  const [expected, setExpected] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<PoLine[]>([]);
  const suggest = useMutation({
    mutationFn: purchasesApi.suggest,
    onSuccess: (r) => {
      const group = r.groups.find((g) => g.supplierId === supplierId) ?? (supplierId ? null : r.groups[0]);
      if (!group) return toast.info('No items below reorder level for this supplier');
      if (!supplierId && group.supplierId) setSupplierId(group.supplierId);
      setLines(group.items.map((i) => ({ productId: i.productId, name: i.name, unit: null, qty: i.suggestedQty, cost: i.unitCost })));
    },
  });
  const m = useMutation({
    mutationFn: () => purchasesApi.createPo({ supplierId, expectedDate: expected || undefined, notes: notes || undefined, lines: lines.filter((l) => l.qty).map((l) => ({ productId: l.productId, qtyOrdered: l.qty!, unitCost: l.cost ?? 0 })) }),
    onSuccess: (po) => {
      toast.success('Purchase order created', po.poNo);
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not created', errorMessage(e)),
  });
  const total = lines.reduce((a, l) => a + lineAmount(l.cost ?? 0, l.qty ?? 0), 0);
  return (
    <Modal open onClose={onClose} title="New purchase order" size="xl" footer={<><span className="mr-auto font-semibold">Total {formatMoney(total)}</span><Button loading={m.isPending} disabled={!supplierId || !lines.length} onClick={() => m.mutate()}>Create (draft)</Button></>}>
      <div className="grid grid-cols-3 gap-4">
        <Field label="Supplier" required>
          <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">Choose…</option>
            {suppliers.data?.items.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Expected delivery">
          <Input type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
        </Field>
        <Field label="Notes">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
      <div className="mt-4 flex gap-2">
        <div className="flex-1">
          <ProductPicker onPick={(p) => setLines((ls) => (ls.some((l) => l.productId === p.id) ? ls : [...ls, { productId: p.id, name: p.name, unit: p.unit, qty: 1, cost: null }]))} />
        </div>
        <Button variant="soft" icon={<Sparkles className="h-4 w-4" />} loading={suggest.isPending} onClick={() => suggest.mutate()}>
          Suggest (below reorder level)
        </Button>
      </div>
      <LinesEditor lines={lines} setLines={setLines} />
    </Modal>
  );
}

function LinesEditor({ lines, setLines }: { lines: PoLine[]; setLines: (fn: (l: PoLine[]) => PoLine[]) => void }) {
  const upd = (id: string, patch: Partial<PoLine>) => setLines((ls) => ls.map((l) => (l.productId === id ? { ...l, ...patch } : l)));
  return (
    <table className="mt-4 w-full text-sm">
      <thead>
        <tr className="text-label text-muted">
          <th className="py-2 text-left">Product</th>
          <th className="w-32 text-right">Qty</th>
          <th className="w-40 text-right">Unit cost</th>
          <th className="w-32 text-right">Line</th>
          <th className="w-8" />
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.productId} className="border-t border-line/60">
            <td className="py-1.5">{l.name}</td>
            <td className="pl-2">
              <NumberInput value={l.qty} decimals={3} min={0} onChange={(v) => upd(l.productId, { qty: v })} />
            </td>
            <td className="pl-2">
              <MoneyInput value={l.cost} onChange={(v) => upd(l.productId, { cost: v })} />
            </td>
            <td className="text-right tabular-nums">{formatMoney(lineAmount(l.cost ?? 0, l.qty ?? 0))}</td>
            <td className="pl-2">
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

function PoDrawer({ id, onClose, onReceive, onChanged }: { id: string; onClose: () => void; onReceive: (po: PurchaseOrder) => void; onChanged: () => void }) {
  const po = useQuery({ queryKey: ['po', id], queryFn: () => purchasesApi.po(id) });
  const settings = useSettingsData();
  const status = async (s: string) => {
    try {
      await purchasesApi.poStatus(id, s);
      toast.success(`Order ${s}`);
      void po.refetch();
      onChanged();
    } catch (e) {
      toast.error('Not changed', errorMessage(e));
    }
  };
  const p = po.data;
  const doc = () =>
    tableDocHtml(
      `${settings?.shop.name ?? ''} — Purchase order ${p!.poNo}`,
      `Supplier: ${p!.supplier?.name ?? ''} · ${fmtDate(p!.createdAt)}${p!.expectedDate ? ` · expected ${fmtDay(p!.expectedDate)}` : ''}`,
      ['Product', 'SKU', 'Qty', 'Unit cost', 'Line'],
      [...p!.lines.map((l) => [l.product?.name ?? '', l.product?.sku ?? '', l.qtyOrdered, (l.unitCost / 100).toFixed(2), (lineAmount(l.unitCost, l.qtyOrdered) / 100).toFixed(2)]), ['', '', '', 'Total', (p!.total / 100).toFixed(2)]],
    );
  return (
    <Drawer open onClose={onClose} title={p ? `Purchase order ${p.poNo}` : 'Purchase order'} width={760}>
      {!p ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={p.status} />
            <span className="text-sm text-muted">{p.supplier?.name}</span>
            <div className="flex-1" />
            <Button size="sm" variant="secondary" icon={<FileDown className="h-4 w-4" />} onClick={() => void saveAsPdf(doc(), p.poNo)}>
              PDF
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void printDocument(doc())}>
              Print
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {p.status === 'draft' && <Button size="sm" onClick={() => void status('ordered')}>Mark as ordered</Button>}
            {p.status === 'ordered' && <Button size="sm" variant="secondary" onClick={() => void status('dispatched')}>Mark dispatched</Button>}
            {['ordered', 'dispatched', 'partially_received'].includes(p.status) && (
              <Button size="sm" icon={<PackageCheck className="h-4 w-4" />} onClick={() => (onReceive(p), onClose())}>
                Receive goods
              </Button>
            )}
            {['draft', 'ordered', 'dispatched'].includes(p.status) && <Button size="sm" variant="ghost" className="text-danger" onClick={() => void status('cancelled')}>Cancel order</Button>}
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-label text-muted">
                <th className="py-2 text-left">Product</th>
                <th className="text-right">Ordered</th>
                <th className="text-right">Received</th>
                <th className="text-right">Unit cost</th>
              </tr>
            </thead>
            <tbody>
              {p.lines.map((l) => (
                <tr key={l.id} className="border-t border-line/60">
                  <td className="py-1.5">{l.product?.name}</td>
                  <td className="text-right tabular-nums">{fmtQty(l.qtyOrdered)}</td>
                  <td className="text-right tabular-nums">{fmtQty(l.qtyReceived)}</td>
                  <td className="text-right tabular-nums">{formatMoney(l.unitCost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-right text-lg font-semibold">Total {formatMoney(p.total)}</p>
        </div>
      )}
    </Drawer>
  );
}

// ───────── GRN ─────────
type GrnLine = { productId: string; name: string; qty: number | null; free: number | null; cost: number | null; batchNo: string; expiry: string; newPrice: number | null };

function GrnDialog({ po, onClose }: { po: PurchaseOrder | null; onClose: () => void }) {
  const qc = useQueryClient();
  const session = useCurrentSession();
  const suppliers = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => purchasesApi.suppliers({ pageSize: 200 }) });
  const full = useQuery({ queryKey: ['po', po?.id], queryFn: () => purchasesApi.po(po!.id), enabled: !!po });
  const byId = useProductIndex((s) => s.byId);
  const [supplierId, setSupplierId] = useState(po?.supplierId ?? '');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [discount, setDiscount] = useState<number | null>(0);
  const [cashPaid, setCashPaid] = useState<number | null>(0);
  const [cardPaid, setCardPaid] = useState<number | null>(0);
  const [chequePaid, setChequePaid] = useState<number | null>(0);
  const [step, setStep] = useState<'details' | 'payment'>('details');
  const [lines, setLines] = useState<GrnLine[] | null>(po ? null : []);
  const [key] = useState(() => crypto.randomUUID());
  if (po && lines === null && full.data) {
    setLines(
      full.data.lines
        .filter((l) => l.qtyOrdered > l.qtyReceived)
        .map((l) => ({ productId: l.productId, name: l.product?.name ?? byId.get(l.productId)?.name ?? 'Product', qty: Math.round((l.qtyOrdered - l.qtyReceived) * 1000) / 1000, free: 0, cost: l.unitCost, batchNo: '', expiry: '', newPrice: null })),
    );
  }
  const ls = lines ?? [];
  const receivedLines = ls.filter((l) => (l.qty ?? 0) + (l.free ?? 0) > 0);
  const subtotal = ls.reduce((a, l) => a + lineAmount(l.cost ?? 0, l.qty ?? 0), 0);
  const total = subtotal - (discount ?? 0);
  const paidTotal = (cashPaid ?? 0) + (cardPaid ?? 0) + (chequePaid ?? 0);
  const payments = [
    ...(cashPaid && cashPaid > 0 ? [{ amount: cashPaid, method: 'cash' as const }] : []),
    ...(cardPaid && cardPaid > 0 ? [{ amount: cardPaid, method: 'card' as const }] : []),
    ...(chequePaid && chequePaid > 0 ? [{ amount: chequePaid, method: 'cheque' as const }] : []),
  ];
  const invalidPayment = [cashPaid, cardPaid, chequePaid].some((amount) => amount != null && amount < 0) || paidTotal > total;
  const upd = (id: string, patch: Partial<GrnLine>) => setLines((x) => (x ?? []).map((l) => (l.productId === id ? { ...l, ...patch } : l)));
  const m = useMutation({
    mutationFn: () =>
      purchasesApi.createGrn(
        {
          supplierId,
          poId: po?.id,
          invoiceNo: invoiceNo || undefined,
          invoiceDate: invoiceDate || undefined,
          discount: discount ?? 0,
          payments,
          sessionId: cashPaid && cashPaid > 0 ? session.data?.id : undefined,
          lines: receivedLines.map((l) => ({ productId: l.productId, qty: l.qty ?? 0, freeQty: l.free ?? 0, unitCost: l.cost ?? 0, batchNo: l.batchNo || undefined, expiryDate: l.expiry || undefined, newSellingPrice: l.newPrice ?? undefined })),
        },
        key,
      ),
    onSuccess: (g: Grn) => {
      toast.success('Goods received', `${g.grnNo} · ${formatMoney(g.total)}`);
      void qc.invalidateQueries({ queryKey: ['grns'] });
      void qc.invalidateQueries({ queryKey: ['pos'] });
      void useProductIndex.getState().refresh(true);
      onClose();
    },
    onError: (e) => toast.error('GRN not saved', errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={po ? `Receive goods — ${po.poNo}` : 'Receive goods (GRN)'}
      description={
        step === 'details'
          ? 'Enter the received goods and invoice details. Stock updates when you save the GRN.'
          : 'Optionally record a payment now, then save the GRN.'
      }
      size="full"
      footer={
        <>
          <span className="mr-auto text-sm">
            Subtotal {formatMoney(subtotal)} · Discount {formatMoney(discount)} · <b className="text-base">Total {formatMoney(total)}</b>
            {step === 'payment' && <> · Due {formatMoney(Math.max(total - paidTotal, 0))}</>}
          </span>
          {step === 'details' ? (
            <Button disabled={!supplierId || !receivedLines.length || total < 0} onClick={() => setStep('payment')}>
              Next
            </Button>
          ) : (
            <>
              <Button variant="secondary" disabled={m.isPending} onClick={() => setStep('details')}>
                Back
              </Button>
              <Button loading={m.isPending} disabled={invalidPayment} onClick={() => m.mutate()}>
                Save GRN
              </Button>
            </>
          )}
        </>
      }
    >
      {step === 'details' ? (
        <>
          <div className="grid grid-cols-5 gap-4">
            <Field label="Supplier" required className="col-span-2">
              <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={!!po}>
                <option value="">Choose…</option>
                {suppliers.data?.items.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Invoice no.">
              <Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
            </Field>
            <Field label="Invoice date">
              <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
            </Field>
            <Field label="Discount (Rs.)">
              <MoneyInput value={discount} onChange={setDiscount} />
            </Field>
          </div>
          {!po && (
            <div className="mt-4">
              <ProductPicker onPick={(p) => setLines((x) => ((x ?? []).some((l) => l.productId === p.id) ? x : [...(x ?? []), { productId: p.id, name: p.name, qty: 1, free: 0, cost: null, batchNo: '', expiry: '', newPrice: null }]))} />
            </div>
          )}
          {po && !lines ? (
            <Spinner />
          ) : (
            <table className="mt-4 w-full text-sm">
              <thead>
                <tr className="text-label text-muted">
                  <th className="py-2 text-left">Product</th>
                  <th className="w-24 text-right">Qty</th>
                  <th className="w-20 text-right">Free</th>
                  <th className="w-32 text-right">Unit cost</th>
                  <th className="w-28">Batch</th>
                  <th className="w-36">Expiry</th>
                  <th className="w-32 text-right">New price</th>
                  <th className="w-28 text-right">Line</th>
                  <th className="w-6" />
                </tr>
              </thead>
              <tbody>
                {ls.map((l) => (
                  <tr key={l.productId} className="border-t border-line/60">
                    <td className="py-1.5">
                      {l.name}
                      <div className="text-[11px] text-muted">now sells at {formatMoney(byId.get(l.productId)?.price)}</div>
                    </td>
                    <td className="pl-1"><NumberInput value={l.qty} decimals={3} min={0} onChange={(v) => upd(l.productId, { qty: v })} /></td>
                    <td className="pl-1"><NumberInput value={l.free} decimals={3} min={0} onChange={(v) => upd(l.productId, { free: v })} /></td>
                    <td className="pl-1"><MoneyInput value={l.cost} onChange={(v) => upd(l.productId, { cost: v })} /></td>
                    <td className="pl-1"><Input value={l.batchNo} onChange={(e) => upd(l.productId, { batchNo: e.target.value })} /></td>
                    <td className="pl-1"><Input type="date" value={l.expiry} onChange={(e) => upd(l.productId, { expiry: e.target.value })} /></td>
                    <td className="pl-1"><MoneyInput value={l.newPrice} onChange={(v) => upd(l.productId, { newPrice: v })} placeholder="keep" /></td>
                    <td className="text-right tabular-nums">{formatMoney(lineAmount(l.cost ?? 0, l.qty ?? 0))}</td>
                    <td className="pl-1">
                      <button onClick={() => setLines((x) => (x ?? []).filter((y) => y.productId !== l.productId))} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-danger-tint hover:text-danger" aria-label="Remove">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      ) : (
        <div className="max-w-xl space-y-4">
          <div className="rounded-lg border border-line/60 p-4">
            <div className="flex justify-between"><span>GRN total</span><span className="font-semibold">{formatMoney(total)}</span></div>
            <div className="mt-1 flex justify-between text-muted"><span>Paid now</span><span>{formatMoney(paidTotal)}</span></div>
            <div className="mt-1 flex justify-between text-muted"><span>Balance due after payment</span><span>{formatMoney(Math.max(total - paidTotal, 0))}</span></div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Cash">
              <MoneyInput value={cashPaid} onChange={setCashPaid} />
            </Field>
            <Field label="Card">
              <MoneyInput value={cardPaid} onChange={setCardPaid} />
            </Field>
            <Field label="Cheque">
              <MoneyInput value={chequePaid} onChange={setChequePaid} />
            </Field>
          </div>
          {invalidPayment && <p className="text-sm text-danger">Payment amounts cannot exceed the GRN total.</p>}
        </div>
      )}
    </Modal>
  );
}

function GrnsTab() {
  const qc = useQueryClient();
  const list = useServerList('grns', purchasesApi.grns, {});
  const [view, setView] = useState<string | null>(null);
  const grn = useQuery({ queryKey: ['grn', view], queryFn: () => purchasesApi.grn(view!), enabled: !!view });
  return (
    <>
      <div className="mb-4">
        <Input leading={<Search className="h-4 w-4" />} value={list.search} onChange={(e) => list.setSearch(e.target.value)} placeholder="GRN, PO or invoice number" />
      </div>
      <DataTable
        data={list.items}
        loading={list.query.isLoading}
        page={list.pageProps}
        onRowClick={(g) => setView(g.id)}
        columns={[
          { id: 'grnNo', header: 'GRN', cell: ({ row }) => <span className="font-medium">{row.original.grnNo}</span> },
          { id: 'poNo', header: 'PO', cell: ({ row }) => row.original.poNo ?? '—' },
          { id: 'supplier', header: 'Supplier', cell: ({ row }) => row.original.supplier?.name },
          { id: 'invoiceNo', header: 'Invoice', cell: ({ row }) => row.original.invoiceNo ?? '—' },
          { id: 'createdAt', header: 'Received', cell: ({ row }) => fmtDateTime(row.original.createdAt) },
          { id: 'total', header: 'Total', meta: { align: 'right' }, cell: ({ row }) => formatMoney(row.original.total) },
          {
            id: 'outstanding',
            header: 'Outstanding',
            meta: { align: 'right' },
            cell: ({ row }) => formatMoney(Math.max(row.original.total - row.original.paidAmount - row.original.returnedAmount, 0)),
          },
          { id: 'status', header: 'Payment', cell: ({ row }) => <StatusPill status={row.original.status} /> },
        ]}
      />
      {view && (
        <Drawer open onClose={() => setView(null)} title={grn.data?.grnNo ?? 'GRN'} width={760}>
          {!grn.data ? (
            <Spinner />
          ) : (
            <GrnDetailsPanel
              grn={grn.data}
              onPaid={() => {
                void grn.refetch();
                void qc.invalidateQueries({ queryKey: ['grns'] });
              }}
            />
          )}
        </Drawer>
      )}
    </>
  );
}

function GrnDetailsPanel({ grn, onPaid }: { grn: Grn; onPaid: () => void }) {
  const session = useCurrentSession();
  const [cash, setCash] = useState<number | null>(0);
  const [card, setCard] = useState<number | null>(0);
  const [cheque, setCheque] = useState<number | null>(0);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const outstanding = Math.max(grn.total - grn.paidAmount - grn.returnedAmount, 0);
  const paidNow = (cash ?? 0) + (card ?? 0) + (cheque ?? 0);
  const payments = [
    ...(cash && cash > 0 ? [{ amount: cash, method: 'cash' as const }] : []),
    ...(card && card > 0 ? [{ amount: card, method: 'card' as const }] : []),
    ...(cheque && cheque > 0 ? [{ amount: cheque, method: 'cheque' as const }] : []),
  ];
  const invalidPayment = [cash, card, cheque].some((amount) => amount != null && amount < 0) || paidNow <= 0 || paidNow > outstanding;
  const payment = useMutation({
    mutationFn: () =>
      purchasesApi.payGrn(
        grn.id,
        { payments, sessionId: cash && cash > 0 ? session.data?.id : undefined },
        key,
      ),
    onSuccess: () => {
      toast.success('Payment recorded');
      setCash(0);
      setCard(0);
      setCheque(0);
      setKey(crypto.randomUUID());
      onPaid();
    },
    onError: (e) => toast.error('Payment not saved', errorMessage(e)),
  });

  return (
    <div className="space-y-5">
      <table className="w-full text-sm">
        <tbody>
          {grn.lines?.map((l) => (
            <tr key={l.id} className="border-b border-line/60">
              <td className="py-1.5">{l.product?.name}</td>
              <td className="text-right tabular-nums">
                {fmtQty(l.qty)}
                {l.freeQty > 0 && ` + ${fmtQty(l.freeQty)} free`}
              </td>
              <td className="text-right tabular-nums">{formatMoney(l.unitCost)}</td>
              <td className="text-muted">{l.batchNo ?? ''}</td>
              <td className="text-muted">{fmtDay(l.expiryDate)}</td>
              <td className="text-right tabular-nums">{formatMoney(l.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <section className="rounded-lg border border-line/60 p-4">
        <div className="flex justify-between"><span>GRN total</span><span>{formatMoney(grn.total)}</span></div>
        <div className="mt-1 flex justify-between text-muted"><span>Paid</span><span>{formatMoney(grn.paidAmount)}</span></div>
        <div className="mt-1 flex justify-between font-semibold"><span>Outstanding</span><span>{formatMoney(outstanding)}</span></div>
        {outstanding > 0 && (
          <div className="mt-4 space-y-3 border-t border-line/60 pt-4">
            <h4 className="font-semibold">Pay now</h4>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Cash">
                <MoneyInput value={cash} onChange={setCash} />
              </Field>
              <Field label="Card">
                <MoneyInput value={card} onChange={setCard} />
              </Field>
              <Field label="Cheque">
                <MoneyInput value={cheque} onChange={setCheque} />
              </Field>
            </div>
            <div className="flex justify-between text-sm text-muted">
              <span>Paying now</span><span>{formatMoney(paidNow)}</span>
            </div>
            {paidNow > outstanding && <p className="text-sm text-danger">Payment cannot exceed the outstanding balance.</p>}
            <div className="flex justify-end">
              <Button loading={payment.isPending} disabled={invalidPayment} onClick={() => payment.mutate()}>
                Pay now
              </Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function ReturnsTab() {
  const list = useServerList('supplier-returns', purchasesApi.supplierReturns, {});
  const suppliers = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => purchasesApi.suppliers({ pageSize: 200 }) });
  const [creating, setCreating] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<PoLine[]>([]);
  const m = useMutation({
    mutationFn: () => purchasesApi.supplierReturn({ supplierId, reason, lines: lines.filter((l) => l.qty).map((l) => ({ productId: l.productId, qty: l.qty!, unitCost: l.cost ?? undefined })) }),
    onSuccess: () => {
      toast.success('Returned to supplier');
      setCreating(false);
      setLines([]);
      setReason('');
      void list.query.refetch();
      void useProductIndex.getState().refresh(true);
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  const name = (id: string) => suppliers.data?.items.find((s) => s.id === id)?.name ?? '';
  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button icon={<Undo2 className="h-4 w-4" />} onClick={() => setCreating(true)}>
          Return to supplier
        </Button>
      </div>
      <DataTable
        data={list.items}
        loading={list.query.isLoading}
        page={list.pageProps}
        columns={[
          { id: 'returnNo', header: 'Return', cell: ({ row }) => <span className="font-medium">{row.original.returnNo}</span> },
          { id: 'supplier', header: 'Supplier', cell: ({ row }) => name(row.original.supplierId) },
          { id: 'reason', header: 'Reason', cell: ({ row }) => row.original.reason },
          { id: 'createdAt', header: 'Date', cell: ({ row }) => fmtDate(row.original.createdAt) },
          { id: 'total', header: 'Value', meta: { align: 'right' }, cell: ({ row }) => formatMoney(row.original.total) },
        ]}
      />
      {creating && (
        <Modal open onClose={() => setCreating(false)} title="Return goods to a supplier" description="Stock goes out; what we owe the supplier goes down." size="xl" footer={<Button loading={m.isPending} disabled={!supplierId || reason.length < 3 || !lines.length} onClick={() => m.mutate()}>Save return</Button>}>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Supplier">
              <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">Choose…</option>
                {suppliers.data?.items.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Reason">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Damaged / expired" />
            </Field>
          </div>
          <div className="mt-4">
            <ProductPicker onPick={(p) => setLines((ls) => (ls.some((l) => l.productId === p.id) ? ls : [...ls, { productId: p.id, name: p.name, unit: p.unit, qty: 1, cost: null }]))} />
          </div>
          <LinesEditor lines={lines} setLines={setLines} />
          <p className="mt-2 text-xs text-muted">Leave unit cost empty to use the batch cost.</p>
        </Modal>
      )}
    </>
  );
}
