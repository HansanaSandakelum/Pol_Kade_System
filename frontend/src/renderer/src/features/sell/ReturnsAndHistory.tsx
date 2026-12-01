import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Printer, ScanLine, Undo2, XCircle } from 'lucide-react';
import { Badge, Button, Checkbox, ConfirmDialog, EmptyState, Field, Input, Modal, NumberInput, Select, Spinner, StatusPill } from '@renderer/components/ui';
import { salesApi } from '@renderer/api/sales';
import { errorMessage } from '@renderer/api/client';
import { formatMoney } from '@renderer/lib/money';
import { fmtDateTime, fmtQty, fmtTime } from '@renderer/lib/format';
import { useConfigStore } from '@renderer/stores/configStore';
import { toast } from '@renderer/stores/toastStore';
import { useCurrentSession, useSettingsData } from '@renderer/hooks/useAppData';
import type { Sale } from '@renderer/types/api';
import { saleReceiptHtml } from '../receipts/templates';
import { openDrawer, previewReceipt, printReceiptHtml } from '../receipts/print';
import { useSellUi } from './sellStore';

export function ReturnsDialog() {
  const { dialog, close, returnReceipt } = useSellUi();
  const [sale, setSale] = useState<Sale | null>(null);
  const [receipt, setReceipt] = useState('');
  const [looking, setLooking] = useState(false);
  useEffect(() => {
    if (dialog === 'returns') {
      setSale(null);
      setReceipt(returnReceipt ?? '');
      if (returnReceipt) void salesApi.byReceipt(returnReceipt).then(setSale).catch(() => undefined);
    }
  }, [dialog, returnReceipt]);
  if (dialog !== 'returns') return null;
  const find = async () => {
    if (!receipt.trim()) return;
    setLooking(true);
    try {
      setSale(await salesApi.byReceipt(receipt.trim()));
    } catch (e) {
      toast.error('Receipt not found', errorMessage(e));
    } finally {
      setLooking(false);
    }
  };
  return (
    <Modal open onClose={close} title="Return / refund" description="Scan the barcode on the receipt or type the receipt number. Returns without a receipt need a manager." size="xl">
      {!sale ? (
        <div className="flex gap-2">
          <div className="flex-1">
            <Input autoFocus leading={<ScanLine className="h-4 w-4" />} value={receipt} onChange={(e) => setReceipt(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void find()} placeholder="MAIN-TILL-1-20261119-0001" />
          </div>
          <Button loading={looking} onClick={() => void find()}>
            Find
          </Button>
        </div>
      ) : (
        <ReturnForm sale={sale} onDone={close} />
      )}
    </Modal>
  );
}

function ReturnForm({ sale, onDone }: { sale: Sale; onDone: () => void }) {
  const qc = useQueryClient();
  const session = useCurrentSession();
  const settings = useSettingsData();
  const cfg = useConfigStore((s) => s.config);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [reason, setReason] = useState('');
  const [restock, setRestock] = useState(true);
  const hasCredit = !!sale.creditBill;
  const [method, setMethod] = useState<string>(hasCredit ? 'credit_account' : 'cash');
  const [key] = useState(() => crypto.randomUUID());
  const lines = Object.entries(qty)
    .filter(([, q]) => q > 0)
    .map(([saleLineId, q]) => ({ saleLineId, qty: q }));
  const estimate = lines.reduce((a, l) => {
    const sl = sale.lines.find((x) => x.id === l.saleLineId)!;
    return a + Math.round((sl.lineTotal * l.qty) / sl.qty);
  }, 0);

  const m = useMutation({
    mutationFn: () => salesApi.createReturn(sale.id, { lines, reason, restock, refundMethod: method, sessionId: session.data?.id }, key),
    onSuccess: (r) => {
      const cashBack = r.return.refundBreakdown?.filter((b) => b.method === 'cash').reduce((a, b) => a + b.amount, 0) ?? 0;
      if (cashBack > 0) void openDrawer();
      toast.success(`Refund ${formatMoney(r.return.refundTotal)}`, r.return.receiptNo);
      if (settings) void printReceiptHtml(saleReceiptHtml(r.sale, settings, cfg.receiptWidthMm));
      void qc.invalidateQueries({ queryKey: ['session'] });
      void qc.invalidateQueries({ queryKey: ['shift-sales'] });
      onDone();
    },
    onError: (e) => toast.error('Return not saved', errorMessage(e)),
  });

  if (sale.status === 'voided') return <EmptyState title="This sale was voided" description="Nothing can be returned." />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="font-semibold">{sale.receiptNo}</span>
        <span className="text-muted">{fmtDateTime(sale.createdAt)}</span>
        <StatusPill status={sale.status} />
        {sale.customer && !sale.customer.isWalkInDefault && <Badge tone="olive">{sale.customer.name}</Badge>}
        {hasCredit && <Badge tone="amber">Credit sale — refund reduces the credit bill first</Badge>}
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-label text-muted">
            <th className="py-2 text-left">Item</th>
            <th className="text-right">Sold</th>
            <th className="text-right">Returned</th>
            <th className="text-right">Line total</th>
            <th className="w-32 text-right">Return qty</th>
          </tr>
        </thead>
        <tbody>
          {sale.lines.map((l) => {
            const left = Math.round((l.qty - l.returnedQty) * 1000) / 1000;
            return (
              <tr key={l.id} className="border-b border-line/60">
                <td className="py-2">{l.nameSnapshot}</td>
                <td className="text-right tabular-nums">{fmtQty(l.qty)}</td>
                <td className="text-right tabular-nums">{fmtQty(l.returnedQty)}</td>
                <td className="text-right tabular-nums">{formatMoney(l.lineTotal)}</td>
                <td className="py-1.5 pl-4">
                  {left > 0 ? (
                    <div className="flex items-center gap-1">
                      <NumberInput value={qty[l.id] ?? null} decimals={3} min={0} onChange={(v) => setQty({ ...qty, [l.id]: Math.min(left, v ?? 0) })} />
                      <button className="text-[11px] text-accent" onClick={() => setQty({ ...qty, [l.id]: left })}>
                        all
                      </button>
                    </div>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="grid grid-cols-3 gap-4">
        <Field label="Reason" required>
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && lines.length && reason.trim().length >= 3 && !m.isPending) {
                e.preventDefault();
                m.mutate();
              }
            }}
            placeholder="Damaged, expired, wrong item… (Enter refunds)"
          />
        </Field>
        <Field label="Refund to">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="cash">Cash</option>
            <option value="card">Card</option>
            {(hasCredit || sale.customer?.credit) && <option value="credit_account">Customer credit account</option>}
          </Select>
        </Field>
        <div className="flex items-end pb-2">
          <Checkbox checked={restock} onChange={setRestock} label="Put items back in stock (uncheck if damaged)" />
        </div>
      </div>
      <div className="flex items-center justify-between rounded-xl bg-zebra p-4">
        <span className="text-sm text-muted">Estimated refund</span>
        <span className="text-2xl font-bold tabular-nums">{formatMoney(estimate)}</span>
      </div>
      <div className="flex justify-end">
        <Button size="lg" icon={<Undo2 className="h-5 w-5" />} disabled={!lines.length || reason.trim().length < 3} loading={m.isPending} onClick={() => m.mutate()}>
          Refund
        </Button>
      </div>
    </div>
  );
}

/** Sales of the current shift: view, reprint, void, return. */
export function ShiftSalesDialog() {
  const { dialog, close, open } = useSellUi();
  const session = useCurrentSession();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['shift-sales', session.data?.id, search],
    queryFn: () => salesApi.list({ sessionId: session.data!.id, search, pageSize: 100 }),
    enabled: dialog === 'history' && !!session.data,
  });
  if (dialog !== 'history') return null;
  return (
    <Modal open onClose={close} title="Sales this shift" size="xl">
      {selected ? (
        <SaleDetail id={selected} onBack={() => setSelected(null)} onReturn={(no) => open('returns', { returnReceipt: no })} />
      ) : (
        <>
          <Input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Receipt no., customer name or phone" />
          {list.isLoading ? (
            <Spinner />
          ) : !list.data?.items.length ? (
            <EmptyState title="No sales yet this shift" />
          ) : (
            <div className="mt-3 divide-y divide-line">
              {list.data.items.map((s) => (
                <button key={s.id} onClick={() => setSelected(s.id)} className="flex w-full items-center gap-4 px-2 py-2.5 text-left hover:bg-zebra">
                  <span className="w-14 text-sm text-muted">{fmtTime(s.createdAt)}</span>
                  <span className="flex-1">
                    <span className="block text-sm font-medium">{s.receiptNo}</span>
                    <span className="block text-[12px] text-muted">
                      {s.customer?.name ?? 'Walk-in'} · {s.payments.map((p) => p.method).join(' + ')}
                    </span>
                  </span>
                  <StatusPill status={s.status} />
                  <span className="w-28 text-right font-semibold tabular-nums">{formatMoney(s.total)}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

/** One sale: lines, payments, View receipt, Reprint, Return (when given), Void. Also used by the Sales history page. */
export function SaleDetail({ id, onBack, onReturn }: { id: string; onBack?: () => void; onReturn?: (receiptNo: string) => void }) {
  const qc = useQueryClient();
  const settings = useSettingsData();
  const cfg = useConfigStore((s) => s.config);
  const sale = useQuery({ queryKey: ['sale', id], queryFn: () => salesApi.get(id) });
  const [voiding, setVoiding] = useState(false);
  const voidM = useMutation({
    mutationFn: (reason: string) => salesApi.void(id, reason),
    onSuccess: () => {
      toast.success('Sale voided');
      setVoiding(false);
      void qc.invalidateQueries({ queryKey: ['sale', id] });
      void qc.invalidateQueries({ queryKey: ['shift-sales'] });
      void qc.invalidateQueries({ queryKey: ['session'] });
    },
    onError: (e) => toast.error('Not voided', errorMessage(e)),
  });
  if (!sale.data) return <Spinner />;
  const s = sale.data;
  return (
    <div>
      {onBack && (
        <button onClick={onBack} className="mb-3 text-sm text-accent">
          ← All sales
        </button>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-semibold">{s.receiptNo}</h3>
        <StatusPill status={s.status} />
        <span className="text-sm text-muted">{fmtDateTime(s.createdAt)}</span>
        <div className="flex-1" />
        <Button variant="secondary" icon={<Eye className="h-4 w-4" />} onClick={() => settings && previewReceipt(saleReceiptHtml(s, settings, cfg.receiptWidthMm), `Receipt ${s.receiptNo}`)}>
          View receipt
        </Button>
        <Button variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={() => settings && void printReceiptHtml(saleReceiptHtml(s, settings, cfg.receiptWidthMm))}>
          Reprint
        </Button>
        {onReturn && s.status !== 'voided' && (
          <Button variant="secondary" icon={<Undo2 className="h-4 w-4" />} onClick={() => onReturn(s.receiptNo)}>
            Return
          </Button>
        )}
        {s.status === 'completed' && (
          <Button variant="danger" icon={<XCircle className="h-4 w-4" />} onClick={() => setVoiding(true)}>
            Void
          </Button>
        )}
      </div>
      <table className="mt-4 w-full text-sm">
        <tbody>
          {s.lines.map((l) => (
            <tr key={l.id} className="border-b border-line/60">
              <td className="py-1.5">{l.nameSnapshot}</td>
              <td className="text-right tabular-nums text-muted">
                {fmtQty(l.qty)} × {formatMoney(l.unitPrice)}
              </td>
              <td className="w-28 text-right tabular-nums">{formatMoney(l.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex justify-between text-sm">
        <span className="text-muted">{s.payments.map((p) => `${p.method} ${formatMoney(p.amount - p.change)}`).join(' · ')}</span>
        <span className="text-lg font-bold tabular-nums">{formatMoney(s.total)}</span>
      </div>
      <ConfirmDialog open={voiding} onClose={() => setVoiding(false)} title={`Void ${s.receiptNo}?`} message="Stock, credit and loyalty are reversed. Only possible in the same open shift." confirmLabel="Void sale" danger requireReason loading={voidM.isPending} onConfirm={(r) => voidM.mutate(r)} />
    </div>
  );
}
