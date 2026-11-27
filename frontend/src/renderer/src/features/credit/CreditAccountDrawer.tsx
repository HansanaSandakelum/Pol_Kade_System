import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Copy, FileDown, HandCoins, Printer, Scale, ShieldCheck } from 'lucide-react';
import {
  Badge,
  Button,
  Checkbox,
  DateRangePicker,
  Drawer,
  Field,
  Input,
  KpiStat,
  Modal,
  MoneyInput,
  NumberInput,
  SegmentedControl,
  Select,
  Spinner,
  StatusPill,
  Tabs,
} from '@renderer/components/ui';
import { creditApi, customersApi } from '@renderer/api/customers';
import { errorMessage } from '@renderer/api/client';
import { formatMoney } from '@renderer/lib/money';
import { fmtDateTime, fmtDay } from '@renderer/lib/format';
import { useAuthStore, useCan } from '@renderer/stores/authStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { toast } from '@renderer/stores/toastStore';
import { useCurrentSession, useSettingsData } from '@renderer/hooks/useAppData';
import { paymentReceiptHtml, statementHtml } from '../receipts/templates';
import { openDrawer, printDocument, printReceiptHtml, saveAsPdf } from '../receipts/print';

export function CreditAccountDrawer({ customerId, onClose }: { customerId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'ledger' | 'bills'>('bills');
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [dialog, setDialog] = useState<null | 'pay' | 'adjust' | 'limits' | 'reminder'>(null);
  const settings = useSettingsData();
  const customer = useQuery({ queryKey: ['customer', customerId], queryFn: () => customersApi.get(customerId) });
  const bills = useQuery({ queryKey: ['credit', 'bills', customerId], queryFn: () => creditApi.openBills(customerId) });
  const ledger = useQuery({ queryKey: ['credit', 'ledger', customerId, range], queryFn: () => creditApi.ledger(customerId, range.from || undefined, range.to || undefined), enabled: tab === 'ledger' });
  const canPay = useCan('credit.receive_payment');
  const canAdjust = useCan('credit.adjust');
  const canLimit = useCan('credit.limit_change');
  const c = customer.data;
  const cr = c?.credit;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['customer', customerId] });
    void qc.invalidateQueries({ queryKey: ['credit'] });
    void qc.invalidateQueries({ queryKey: ['credit-accounts'] });
  };

  return (
    <Drawer open onClose={onClose} title={c?.name ?? 'Credit account'} width={820}>
      {!c ? (
        <Spinner />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
            <span>{c.phone}</span>
            {c.nic && <span>· NIC {c.nic}</span>}
            {cr && <StatusPill status={cr.status} />}
            {cr?.blocked && <Badge tone="dark">Blocked: {cr.blockedReason ?? 'no reason'}</Badge>}
          </div>
          {!cr ? (
            <p className="text-sm text-muted">This customer has no credit account.</p>
          ) : (
            <>
              <div className="grid grid-cols-4 gap-3">
                <KpiStat label="Outstanding" value={formatMoney(cr.balance)} />
                <KpiStat label="Available" value={formatMoney(cr.available)} tone={cr.available < 0 ? 'down' : 'neutral'} />
                <KpiStat label="Limit" value={formatMoney(cr.creditLimit)} delta={`${cr.termDays}-day terms`} />
                <KpiStat label="Overdue" value={formatMoney(cr.overdueAmount)} tone={cr.overdueAmount > 0 ? 'down' : 'neutral'} delta={cr.oldestOverdueDays ? `${cr.oldestOverdueDays} days late` : undefined} />
              </div>
              <div className="flex flex-wrap gap-2">
                {canPay && (
                  <Button icon={<HandCoins className="h-4 w-4" />} onClick={() => setDialog('pay')} disabled={cr.balance <= 0}>
                    Receive payment
                  </Button>
                )}
                <Button variant="secondary" icon={<Copy className="h-4 w-4" />} onClick={() => setDialog('reminder')}>
                  Reminder message
                </Button>
                {canLimit && (
                  <Button variant="secondary" icon={<ShieldCheck className="h-4 w-4" />} onClick={() => setDialog('limits')}>
                    Limit / block
                  </Button>
                )}
                {canAdjust && (
                  <Button variant="secondary" icon={<Scale className="h-4 w-4" />} onClick={() => setDialog('adjust')}>
                    Adjust / write off
                  </Button>
                )}
              </div>
            </>
          )}

          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { value: 'bills', label: 'Open bills', badge: bills.data?.length || null },
              { value: 'ledger', label: 'Statement' },
            ]}
          />
          {tab === 'bills' ? (
            bills.isLoading ? (
              <Spinner />
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-label uppercase text-muted">
                    <th className="py-2 text-left">Bill</th>
                    <th className="text-left">Due</th>
                    <th className="text-right">Amount</th>
                    <th className="text-right">Paid / returned</th>
                    <th className="text-right">Outstanding</th>
                    <th className="text-right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(bills.data ?? []).map((b) => (
                    <tr key={b.id} className="border-b border-line/60">
                      <td className="py-2">
                        {b.sale?.receiptNo ?? 'Adjustment'}
                        <div className="text-[12px] text-muted">{fmtDay(b.sale?.businessDate ?? b.createdAt)}</div>
                      </td>
                      <td className={b.overdue ? 'font-medium text-danger' : ''}>
                        {fmtDay(b.dueDate)}
                        {b.overdue && <div className="text-[12px]">{b.daysPastDue} days late</div>}
                      </td>
                      <td className="text-right tabular-nums">{formatMoney(b.amount)}</td>
                      <td className="text-right tabular-nums">{formatMoney(b.paidAmount + b.returnedAmount + b.writtenOff)}</td>
                      <td className="text-right font-semibold tabular-nums">{formatMoney(b.outstanding)}</td>
                      <td className="text-right">
                        <StatusPill status={b.status} />
                      </td>
                    </tr>
                  ))}
                  {!bills.data?.length && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-muted">
                        No open bills — all paid.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )
          ) : (
            <div>
              <div className="mb-3 flex items-center justify-between gap-2">
                <DateRangePicker from={range.from} to={range.to} onChange={setRange} />
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" icon={<Printer className="h-4 w-4" />} disabled={!ledger.data || !settings} onClick={() => void printDocument(statementHtml(ledger.data!, settings!, range))}>
                    Print
                  </Button>
                  <Button variant="secondary" size="sm" icon={<FileDown className="h-4 w-4" />} disabled={!ledger.data || !settings} onClick={() => void saveAsPdf(statementHtml(ledger.data!, settings!, range), `Statement ${c.name}`)}>
                    PDF
                  </Button>
                </div>
              </div>
              {ledger.isLoading ? (
                <Spinner />
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-label uppercase text-muted">
                      <th className="py-2 text-left">Date</th>
                      <th className="text-left">Type</th>
                      <th className="text-left">Reference</th>
                      <th className="text-right">Debit</th>
                      <th className="text-right">Credit</th>
                      <th className="text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-line/60 text-muted">
                      <td className="py-2" colSpan={5}>
                        Opening balance
                      </td>
                      <td className="text-right tabular-nums">{formatMoney(ledger.data?.openingBalance)}</td>
                    </tr>
                    {(ledger.data?.entries ?? []).map((e) => (
                      <tr key={e.id} className="border-b border-line/60">
                        <td className="py-2">{fmtDateTime(e.at)}</td>
                        <td className="capitalize">{e.type.replace('_', ' ')}</td>
                        <td className="text-muted">{e.referenceNo ?? e.note ?? ''}</td>
                        <td className="text-right tabular-nums">{e.debit ? formatMoney(e.debit) : ''}</td>
                        <td className="text-right tabular-nums text-success">{e.credit ? formatMoney(e.credit) : ''}</td>
                        <td className="text-right font-medium tabular-nums">{formatMoney(e.balanceAfter)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}
      {dialog === 'pay' && c && cr && (
        <ReceivePaymentDialog customerId={customerId} customerName={c.name} phone={c.phone} balance={cr.balance} onClose={() => setDialog(null)} onDone={refresh} />
      )}
      {dialog === 'adjust' && <AdjustDialog customerId={customerId} onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog === 'limits' && cr && <LimitsDialog customerId={customerId} current={cr} onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog === 'reminder' && <ReminderDialog customerId={customerId} onClose={() => setDialog(null)} />}
    </Drawer>
  );
}

function ReceivePaymentDialog({ customerId, customerName, phone, balance, onClose, onDone }: { customerId: string; customerName: string; phone: string | null; balance: number; onClose: () => void; onDone: () => void }) {
  const session = useCurrentSession();
  const settings = useSettingsData();
  const width = useConfigStore((s) => s.config.receiptWidthMm);
  const user = useAuthStore((s) => s.user);
  const bills = useQuery({ queryKey: ['credit', 'bills', customerId], queryFn: () => creditApi.openBills(customerId) });
  const [amount, setAmount] = useState<number | null>(balance);
  const [method, setMethod] = useState('cash');
  const [reference, setReference] = useState('');
  const [manual, setManual] = useState(false);
  const [alloc, setAlloc] = useState<Record<string, number | null>>({});
  const [printIt, setPrintIt] = useState(true);
  const [key] = useState(() => crypto.randomUUID());
  const allocSum = Object.values(alloc).reduce<number>((a, v) => a + (v ?? 0), 0);
  const m = useMutation({
    mutationFn: () =>
      creditApi.pay(
        customerId,
        {
          amount: amount!,
          method,
          reference: reference || undefined,
          sessionId: method === 'cash' ? session.data?.id : undefined,
          allocations: manual ? Object.entries(alloc).filter(([, v]) => v && v > 0).map(([billId, v]) => ({ billId, amount: v! })) : undefined,
        },
        key,
      ),
    onSuccess: (r) => {
      toast.success(`Payment ${formatMoney(amount)} received`, `New balance ${formatMoney(r.balance)}`);
      if (method === 'cash') void openDrawer();
      if (printIt && settings) {
        const labels = new Map((bills.data ?? []).map((b) => [b.id, b.sale?.receiptNo ?? 'Adjustment']));
        void printReceiptHtml(
          paymentReceiptHtml(
            { customerName, phone, amount: amount!, method, reference, newBalance: r.balance, cashier: user?.name ?? '', allocations: r.payment.allocations.map((a) => ({ label: labels.get(a.creditBillId) ?? 'Bill', amount: a.amount })) },
            settings,
            width,
          ),
        );
      }
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Payment not saved', errorMessage(e)),
  });
  const invalid = !amount || amount <= 0 || (manual && allocSum > (amount ?? 0));
  return (
    <Modal
      open
      onClose={onClose}
      title={`Receive payment — ${customerName}`}
      description={`Outstanding ${formatMoney(balance)}`}
      size="lg"
      footer={
        <>
          <Checkbox checked={printIt} onChange={setPrintIt} label="Print receipt" />
          <div className="flex-1" />
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={m.isPending} disabled={invalid} onClick={() => m.mutate()}>
            Save payment
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-3 gap-4">
        <Field label="Amount">
          <MoneyInput value={amount} onChange={setAmount} autoFocus />
        </Field>
        <Field label="Method">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="cash">Cash</option>
            <option value="card">Card</option>
            <option value="qr">QR</option>
            <option value="bank">Bank transfer</option>
          </Select>
        </Field>
        <Field label="Reference">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
      {method === 'cash' && !session.data && <p className="mt-2 text-xs text-warning">No register is open — this cash will not show in a Z-report.</p>}
      <div className="mt-5">
        <SegmentedControl
          value={manual ? 'manual' : 'fifo'}
          onChange={(v) => setManual(v === 'manual')}
          items={[
            { value: 'fifo', label: 'Oldest bills first (FIFO)' },
            { value: 'manual', label: 'Choose bills' },
          ]}
        />
        {manual && (
          <div className="mt-3 divide-y divide-line rounded-xl border border-line bg-card">
            {(bills.data ?? []).map((b) => (
              <div key={b.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="flex-1">
                  {b.sale?.receiptNo ?? 'Adjustment'} <span className="text-muted">· due {fmtDay(b.dueDate)}</span>
                </span>
                <span className="w-28 text-right text-muted tabular-nums">{formatMoney(b.outstanding)}</span>
                <div className="w-36">
                  <MoneyInput value={alloc[b.id] ?? null} onChange={(v) => setAlloc({ ...alloc, [b.id]: v === null ? null : Math.min(v, b.outstanding) })} />
                </div>
              </div>
            ))}
            <p className={`px-3 py-2 text-right text-sm ${allocSum > (amount ?? 0) ? 'text-danger' : 'text-muted'}`}>
              Allocated {formatMoney(allocSum)} of {formatMoney(amount)}
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}

function AdjustDialog({ customerId, onClose, onDone }: { customerId: string; onClose: () => void; onDone: () => void }) {
  const [type, setType] = useState<'debit' | 'credit' | 'write_off'>('write_off');
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => creditApi.adjust(customerId, { type, amount: amount!, reason }),
    onSuccess: (r) => {
      toast.success('Adjustment saved', `Balance ${formatMoney(r.credit.balance)}`);
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Credit adjustment"
      description="Recorded in the ledger and the audit log."
      size="sm"
      footer={
        <Button variant="danger" loading={m.isPending} disabled={!amount || reason.trim().length < 3} onClick={() => m.mutate()}>
          Save
        </Button>
      }
    >
      <Field label="Type">
        <Select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
          <option value="write_off">Write off (bad debt)</option>
          <option value="credit">Reduce balance (correction)</option>
          <option value="debit">Increase balance (old debt)</option>
        </Select>
      </Field>
      <Field label="Amount" className="mt-4">
        <MoneyInput value={amount} onChange={setAmount} />
      </Field>
      <Field label="Reason" required className="mt-4">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Modal>
  );
}

function LimitsDialog({ customerId, current, onClose, onDone }: { customerId: string; current: { creditLimit: number; termDays: number; blocked: boolean; blockedReason: string | null }; onClose: () => void; onDone: () => void }) {
  const [limit, setLimit] = useState<number | null>(current.creditLimit);
  const [term, setTerm] = useState<number | null>(current.termDays);
  const [blocked, setBlocked] = useState(current.blocked);
  const [reason, setReason] = useState(current.blockedReason ?? '');
  const m = useMutation({
    mutationFn: () => creditApi.update(customerId, { creditLimit: limit ?? undefined, termDays: term ?? undefined, blocked, blockedReason: blocked ? reason : null }),
    onSuccess: () => {
      toast.success('Credit account updated');
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} title="Credit limit & status" size="sm" footer={<Button loading={m.isPending} onClick={() => m.mutate()}>Save</Button>}>
      <div className="space-y-4">
        <Field label="Credit limit">
          <MoneyInput value={limit} onChange={setLimit} />
        </Field>
        <Field label="Payment term (days)">
          <NumberInput value={term} onChange={setTerm} min={0} />
        </Field>
        <Checkbox checked={blocked} onChange={setBlocked} label={<span className="flex items-center gap-1"><Ban className="h-4 w-4" /> Block credit for this customer</span>} />
        {blocked && (
          <Field label="Reason">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        )}
      </div>
    </Modal>
  );
}

function ReminderDialog({ customerId, onClose }: { customerId: string; onClose: () => void }) {
  const r = useQuery({ queryKey: ['credit', 'reminder', customerId], queryFn: () => creditApi.reminder(customerId) });
  return (
    <Modal
      open
      onClose={onClose}
      title="Reminder message"
      description="Copy and send by WhatsApp or SMS."
      size="md"
      footer={
        <Button
          icon={<Copy className="h-4 w-4" />}
          disabled={!r.data}
          onClick={async () => {
            await navigator.clipboard.writeText(r.data!.text);
            toast.success('Copied to clipboard');
          }}
        >
          Copy message
        </Button>
      }
    >
      {r.data ? (
        <>
          <p className="whitespace-pre-wrap rounded-xl bg-card p-4 text-[15px] leading-relaxed">{r.data.text}</p>
          <p className="mt-2 text-xs text-muted">To: {r.data.phone ?? 'no phone'} · Edit the template in Setup → Credit.</p>
        </>
      ) : (
        <Spinner />
      )}
    </Modal>
  );
}
