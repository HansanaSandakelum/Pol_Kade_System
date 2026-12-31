import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Banknote, CreditCard, FileText, Landmark, Plus, Trash2, type LucideIcon } from 'lucide-react';
import { Button, Checkbox, Field, Input, Modal, MoneyInput, SegmentedControl, Select } from '@renderer/components/ui';
import { creditApi, type CreditTender } from '@renderer/api/customers';
import { errorMessage } from '@renderer/api/client';
import { formatMoney } from '@renderer/lib/money';
import { fmtDay } from '@renderer/lib/format';
import { cn } from '@renderer/lib/cn';
import { useAuthStore } from '@renderer/stores/authStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { toast } from '@renderer/stores/toastStore';
import { useCurrentSession, useSettingsData } from '@renderer/hooks/useAppData';
import { paymentReceiptHtml } from '../receipts/templates';
import { openDrawer, printReceiptHtml } from '../receipts/print';

type Method = CreditTender['method'];
type CardType = Extract<CreditTender, { method: 'card' }>['card']['cardType'];

const METHODS: { value: Method; label: string; icon: LucideIcon }[] = [
  { value: 'cash', label: 'Cash', icon: Banknote },
  { value: 'cheque', label: 'Cheque', icon: FileText },
  { value: 'card', label: 'Card', icon: CreditCard },
  { value: 'bank', label: 'Bank transfer', icon: Landmark },
];
const CARD_TYPES: { value: CardType; label: string }[] = [
  { value: 'visa', label: 'Visa' },
  { value: 'mastercard', label: 'Mastercard' },
  { value: 'amex', label: 'Amex' },
  { value: 'other', label: 'Other' },
];
/** Suggestions only — any bank name can be typed. */
const BANKS = ['Bank of Ceylon', "People's Bank", 'Commercial Bank', 'Hatton National Bank', 'Sampath Bank', 'Seylan Bank', 'National Savings Bank', 'NDB Bank', 'DFCC Bank', 'Nations Trust Bank', 'Pan Asia Bank', 'Union Bank', 'Cargills Bank', 'Amana Bank', 'HSBC', 'Standard Chartered'];

interface Draft {
  key: string;
  method: Method;
  amount: number | null;
  // cheque + bank transfer
  bank: string;
  date: string;
  // cheque
  chequeNo: string;
  branch: string;
  drawer: string;
  // card
  cardType: CardType;
  last4: string;
  holderName: string;
  // bank transfer
  reference: string;
  fromAccount: string;
}

const todayYmd = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
const newDraft = (method: Method, amount: number | null): Draft => ({
  key: crypto.randomUUID(),
  method,
  amount,
  bank: '',
  date: todayYmd(),
  chequeNo: '',
  branch: '',
  drawer: '',
  cardType: 'visa',
  last4: '',
  holderName: '',
  reference: '',
  fromAccount: '',
});

function draftError(t: Draft): string | null {
  if (!t.amount || t.amount <= 0) return 'Enter the amount';
  if (t.method === 'cheque') {
    if (!/^\d{4,12}$/.test(t.chequeNo.trim())) return 'Cheque number must be 4–12 digits';
    if (!t.bank.trim()) return 'Enter the cheque bank';
    if (!t.date) return 'Enter the cheque date';
  }
  if (t.method === 'card') {
    if (!/^\d{4}$/.test(t.last4)) return 'Enter the last 4 digits of the card';
    if (!t.holderName.trim()) return 'Enter the card holder name';
  }
  if (t.method === 'bank') {
    if (!t.bank.trim()) return 'Enter the bank the money came to';
    if (!t.reference.trim()) return 'Enter the bank transfer reference';
    if (!t.date) return 'Enter the transfer date';
  }
  return null;
}

function toTender(t: Draft): CreditTender {
  const amount = t.amount!;
  const opt = (s: string) => s.trim() || undefined;
  switch (t.method) {
    case 'cash':
      return { method: 'cash', amount };
    case 'cheque':
      return { method: 'cheque', amount, cheque: { number: t.chequeNo.trim(), bank: t.bank.trim(), branch: opt(t.branch), chequeDate: t.date, drawer: opt(t.drawer) } };
    case 'card':
      return { method: 'card', amount, card: { cardType: t.cardType, last4: t.last4, holderName: t.holderName.trim() } };
    case 'bank':
      return { method: 'bank', amount, bankTransfer: { bank: t.bank.trim(), reference: t.reference.trim(), transferDate: t.date, fromAccount: opt(t.fromAccount) } };
  }
}

/** Line printed on the payment receipt. */
function receiptLabel(t: Draft): string {
  switch (t.method) {
    case 'cash':
      return 'Cash';
    case 'cheque':
      return `Cheque #${t.chequeNo.trim()} ${t.bank.trim()}${t.branch.trim() ? ` (${t.branch.trim()})` : ''} dated ${fmtDay(t.date)}`;
    case 'card':
      return `${CARD_TYPES.find((c) => c.value === t.cardType)?.label ?? 'Card'} ****${t.last4} ${t.holderName.trim()}`;
    case 'bank':
      return `Bank transfer ${t.bank.trim()} Ref ${t.reference.trim()}`;
  }
}

export function ReceivePaymentDialog({ customerId, customerName, phone, balance, onClose, onDone }: { customerId: string; customerName: string; phone: string | null; balance: number; onClose: () => void; onDone: () => void }) {
  const session = useCurrentSession();
  const settings = useSettingsData();
  const width = useConfigStore((s) => s.config.receiptWidthMm);
  const user = useAuthStore((s) => s.user);
  const bills = useQuery({ queryKey: ['credit', 'bills', customerId], queryFn: () => creditApi.openBills(customerId) });
  const [drafts, setDrafts] = useState<Draft[]>(() => [newDraft('cash', balance > 0 ? balance : null)]);
  const [manual, setManual] = useState(false);
  const [alloc, setAlloc] = useState<Record<string, number | null>>({});
  const [printIt, setPrintIt] = useState(true);
  const [showErrors, setShowErrors] = useState(false);
  const [key] = useState(() => crypto.randomUUID());

  const total = drafts.reduce((a, t) => a + (t.amount ?? 0), 0);
  const left = balance - total;
  const allowAdvance = settings?.credit.allowAdvance ?? false;
  const hasCash = drafts.some((t) => t.method === 'cash');
  const allocSum = Object.values(alloc).reduce<number>((a, v) => a + (v ?? 0), 0);
  const rowErrors = drafts.map(draftError);
  const formError =
    rowErrors.find(Boolean) ??
    (total <= 0
      ? 'Enter the amount'
      : !allowAdvance && total > balance
        ? `Total is more than the ${formatMoney(balance)} owed`
        : manual && allocSum > total
          ? 'The bills you chose add up to more than the payment'
          : null);

  const update = (k: string, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d) => (d.key === k ? { ...d, ...patch } : d)));
  const remove = (k: string) => setDrafts((ds) => ds.filter((d) => d.key !== k));
  const add = () =>
    setDrafts((ds) => {
      const rest = balance - ds.reduce((a, d) => a + (d.amount ?? 0), 0);
      return [...ds, newDraft(ds.some((d) => d.method === 'cash') ? 'cheque' : 'cash', rest > 0 ? rest : null)];
    });

  const m = useMutation({
    mutationFn: () =>
      creditApi.pay(
        customerId,
        {
          tenders: drafts.map(toTender),
          sessionId: session.data?.id,
          allocations: manual ? Object.entries(alloc).filter(([, v]) => v && v > 0).map(([billId, v]) => ({ billId, amount: v! })) : undefined,
        },
        key,
      ),
    onSuccess: (r) => {
      toast.success(`Payment ${formatMoney(total)} received`, `New balance ${formatMoney(r.balance)}`);
      if (hasCash) void openDrawer();
      if (printIt && settings) {
        const labels = new Map((bills.data ?? []).map((b) => [b.id, b.sale?.receiptNo ?? b.receiptNo ?? 'Adjustment']));
        void printReceiptHtml(
          paymentReceiptHtml(
            {
              customerName,
              phone,
              amount: total,
              tenders: drafts.map((d) => ({ label: receiptLabel(d), amount: d.amount! })),
              newBalance: r.balance,
              cashier: user?.name ?? '',
              allocations: r.payment.allocations.map((a) => ({ label: labels.get(a.creditBillId) ?? 'Bill', amount: a.amount })),
            },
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

  const save = () => {
    if (formError) {
      setShowErrors(true);
      return toast.warning('Check the payment', formError);
    }
    m.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Receive payment — ${customerName}`}
      description={`Outstanding ${formatMoney(balance)}`}
      size="xl"
      footer={
        <>
          <Checkbox checked={printIt} onChange={setPrintIt} label="Print receipt" />
          <div className="flex-1" />
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={m.isPending} disabled={total <= 0} onClick={save}>
            Save payment {total > 0 ? formatMoney(total) : ''}
          </Button>
        </>
      }
    >
      <datalist id="lk-banks">
        {BANKS.map((b) => (
          <option key={b} value={b} />
        ))}
      </datalist>

      <div className="space-y-3">
        {drafts.map((d, i) => (
          <div key={d.key} className={cn('rounded-xl border bg-card p-3', showErrors && rowErrors[i] ? 'border-danger' : 'border-line')}>
            <div className="flex items-end gap-3">
              <div className="flex flex-1 flex-wrap gap-1.5">
                {METHODS.map((mt) => (
                  <button
                    key={mt.value}
                    type="button"
                    onClick={() => update(d.key, { method: mt.value })}
                    className={cn(
                      'flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm',
                      d.method === mt.value ? 'border-accent bg-accent-tint font-medium text-accent-dark' : 'border-line text-muted hover:bg-raised',
                    )}
                  >
                    <mt.icon className="h-4 w-4" />
                    {mt.label}
                  </button>
                ))}
              </div>
              <Field label="Amount" className="w-44">
                <MoneyInput value={d.amount} onChange={(v) => update(d.key, { amount: v })} autoFocus={i === 0} />
              </Field>
              {drafts.length > 1 && (
                <Button variant="ghost" size="sm" icon={<Trash2 className="h-4 w-4" />} onClick={() => remove(d.key)} aria-label="Remove this payment" className="mb-1" />
              )}
            </div>

            {d.method === 'cheque' && (
              <div className="mt-3 grid grid-cols-3 gap-3">
                <Field label="Cheque number" required>
                  <Input inputMode="numeric" value={d.chequeNo} onChange={(e) => update(d.key, { chequeNo: e.target.value.replace(/\D/g, '') })} placeholder="123456" />
                </Field>
                <Field label="Bank" required>
                  <Input list="lk-banks" value={d.bank} onChange={(e) => update(d.key, { bank: e.target.value })} />
                </Field>
                <Field label="Branch">
                  <Input value={d.branch} onChange={(e) => update(d.key, { branch: e.target.value })} />
                </Field>
                <Field label="Cheque date" required hint={d.date > todayYmd() ? 'Post-dated cheque' : undefined}>
                  <Input type="date" value={d.date} onChange={(e) => update(d.key, { date: e.target.value })} />
                </Field>
                <Field label="Account holder (drawer)" className="col-span-2">
                  <Input value={d.drawer} onChange={(e) => update(d.key, { drawer: e.target.value })} placeholder={customerName} />
                </Field>
              </div>
            )}

            {d.method === 'card' && (
              <div className="mt-3 grid grid-cols-4 gap-3">
                <Field label="Card type" required>
                  <Select value={d.cardType} onChange={(e) => update(d.key, { cardType: e.target.value as CardType })}>
                    {CARD_TYPES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Last 4 digits" required>
                  <Input inputMode="numeric" maxLength={4} value={d.last4} onChange={(e) => update(d.key, { last4: e.target.value.replace(/\D/g, '').slice(0, 4) })} placeholder="1234" />
                </Field>
                <Field label="Card holder name" required className="col-span-2">
                  <Input value={d.holderName} onChange={(e) => update(d.key, { holderName: e.target.value })} placeholder={customerName} />
                </Field>
                <p className="col-span-4 text-xs text-muted">Never type the full card number — only the last 4 digits from the card slip.</p>
              </div>
            )}

            {d.method === 'bank' && (
              <div className="mt-3 grid grid-cols-4 gap-3">
                <Field label="Received to bank" required>
                  <Input list="lk-banks" value={d.bank} onChange={(e) => update(d.key, { bank: e.target.value })} />
                </Field>
                <Field label="Transfer reference" required>
                  <Input value={d.reference} onChange={(e) => update(d.key, { reference: e.target.value })} />
                </Field>
                <Field label="Transfer date" required>
                  <Input type="date" value={d.date} onChange={(e) => update(d.key, { date: e.target.value })} />
                </Field>
                <Field label="From account">
                  <Input value={d.fromAccount} onChange={(e) => update(d.key, { fromAccount: e.target.value })} placeholder="Optional" />
                </Field>
              </div>
            )}

            {showErrors && rowErrors[i] && <p className="mt-2 text-xs text-danger">{rowErrors[i]}</p>}
          </div>
        ))}

        <div className="flex items-center gap-3">
          <Button variant="soft" size="sm" icon={<Plus className="h-4 w-4" />} onClick={add} disabled={drafts.length >= 10}>
            Add another payment method
          </Button>
          <div className="flex-1" />
          <div className="grid grid-cols-3 gap-6 text-right text-sm">
            <span>
              <span className="block text-xs text-muted">Owes</span>
              <span className="tabular-nums">{formatMoney(balance)}</span>
            </span>
            <span>
              <span className="block text-xs text-muted">Paying now</span>
              <span className="font-semibold tabular-nums">{formatMoney(total)}</span>
            </span>
            <span>
              <span className="block text-xs text-muted">{left >= 0 ? 'Still owes' : 'Advance'}</span>
              <span className={cn('font-semibold tabular-nums', left < 0 && (allowAdvance ? 'text-success' : 'text-danger'))}>{formatMoney(Math.abs(left))}</span>
            </span>
          </div>
        </div>
      </div>

      {hasCash && !session.data && <p className="mt-3 text-xs text-warning">No register is open — the cash part will not show in a Z-report.</p>}
      {showErrors && formError && !rowErrors.some(Boolean) && <p className="mt-3 text-sm text-danger">{formError}</p>}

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
                  {b.sale?.receiptNo ?? b.receiptNo ?? 'Adjustment'} <span className="text-muted">· due {fmtDay(b.dueDate)}</span>
                </span>
                <span className="w-28 text-right text-muted tabular-nums">{formatMoney(b.outstanding)}</span>
                <div className="w-36">
                  <MoneyInput value={alloc[b.id] ?? null} onChange={(v) => setAlloc({ ...alloc, [b.id]: v === null ? null : Math.min(v, b.outstanding) })} />
                </div>
              </div>
            ))}
            <p className={`px-3 py-2 text-right text-sm ${allocSum > total ? 'text-danger' : 'text-muted'}`}>
              Allocated {formatMoney(allocSum)} of {formatMoney(total)}
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}
