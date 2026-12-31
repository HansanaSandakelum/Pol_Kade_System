import { useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Ban, Copy, Download, Edit2, FileDown, HandCoins, Minus, Plus, Printer, Scale, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { Page } from '@renderer/components/layout/AppShell';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  DateRangePicker,
  Field,
  Input,
  KpiStat,
  Modal,
  MoneyInput,
  NumberInput,
  PageHeader,
  Spinner,
  StatusPill,
  Tabs,
} from '@renderer/components/ui';
import { creditApi, customersApi } from '@renderer/api/customers';
import { errorMessage } from '@renderer/api/client';
import { formatMoney } from '@renderer/lib/money';
import { fmtDateTime, fmtDay, ledgerTypeLabel, ymd } from '@renderer/lib/format';
import { useAuthStore, useCan } from '@renderer/stores/authStore';
import { toast } from '@renderer/stores/toastStore';
import { useSettingsData } from '@renderer/hooks/useAppData';
import { statementHtml } from '../receipts/templates';
import { ReceivePaymentDialog } from './ReceivePaymentDialog';
import { printDocument, saveAsPdf, saveFile } from '../receipts/print';
import type { LedgerEntry } from '@renderer/types/api';

function statementEntriesCsv(entries: LedgerEntry[], openingBalance: number) {
  const escape = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const rows = [
    ['Date', 'Type', 'Reference', 'Debit', 'Credit', 'Balance'],
    ['Opening balance', '', '', '', '', formatMoney(openingBalance)],
    ...entries.map((entry) => [
      fmtDateTime(entry.at),
      ledgerTypeLabel(entry),
      entry.referenceNo ?? entry.note ?? '',
      entry.debit ? formatMoney(entry.debit) : '',
      entry.credit ? formatMoney(entry.credit) : '',
      formatMoney(entry.balanceAfter),
    ]),
  ];
  return `\uFEFF${rows.map((row) => row.map((value) => escape(String(value))).join(',')).join('\r\n')}`;
}

/** Credit account of one customer — a page inside the app shell, so the sidebar stays visible. */
export function CreditAccountPage() {
  const { customerId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const goBack = () => (location.key !== 'default' ? navigate(-1) : navigate('/credit'));
  const qc = useQueryClient();
  const [tab, setTab] = useState<'ledger' | 'bills'>('bills');
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [dialog, setDialog] = useState<null | 'pay' | 'adjust' | 'limits' | 'reminder'>(null);
  const [editEntry, setEditEntry] = useState<LedgerEntry | null>(null);
  const [deleteMode, setDeleteMode] = useState(false);
  const [selectedEntries, setSelectedEntries] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const settings = useSettingsData();
  const customer = useQuery({ queryKey: ['customer', customerId], queryFn: () => customersApi.get(customerId) });
  const bills = useQuery({ queryKey: ['credit', 'bills', customerId], queryFn: () => creditApi.openBills(customerId) });
  const ledger = useQuery({ queryKey: ['credit', 'ledger', customerId, range], queryFn: () => creditApi.ledger(customerId, range.from || undefined, range.to || undefined), enabled: tab === 'ledger' });
  const canPay = useCan('credit.receive_payment');
  const canAdjust = useCan('credit.adjust');
  const canLimit = useCan('credit.limit_change');
  const role = useAuthStore((s) => s.role);
  const canStatementManage = useCan('credit.statement_manage') || role?.name === 'Admin' || role?.name === 'Manager';
  const c = customer.data;
  const cr = c?.credit;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['customer', customerId] });
    void qc.invalidateQueries({ queryKey: ['credit'] });
    void qc.invalidateQueries({ queryKey: ['credit-accounts'] });
  };

  return (
    <Page>
      <button type="button" onClick={goBack} className="mb-2 inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-sm text-muted hover:bg-raised hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> Credit book
      </button>
      {customer.isError ? (
        <p className="py-10 text-center text-muted">Customer not found.</p>
      ) : !c ? (
        <Spinner />
      ) : (
        <div className="space-y-5">
          <PageHeader
            title={c.name}
            subtitle={
              <span className="flex flex-wrap items-center gap-2">
                <span>{c.phone}</span>
                {c.nic && <span>· NIC {c.nic}</span>}
                {cr && <StatusPill status={cr.status} />}
                {cr?.blocked && <Badge tone="dark">Blocked: {cr.blockedReason ?? 'no reason'}</Badge>}
              </span>
            }
            actions={
              cr && (
                <>
                {canPay && (
                  <Button icon={<HandCoins className="w-4 h-4" />} onClick={() => setDialog('pay')} disabled={cr.balance <= 0}>
                    Receive payment
                  </Button>
                )}
                <Button variant="secondary" icon={<Copy className="w-4 h-4" />} onClick={() => setDialog('reminder')}>
                  Reminder message
                </Button>
                {canLimit && (
                  <Button variant="secondary" icon={<ShieldCheck className="w-4 h-4" />} onClick={() => setDialog('limits')}>
                    Limit / block
                  </Button>
                )}
                {canAdjust && (
                  <Button variant="secondary" icon={<Scale className="w-4 h-4" />} onClick={() => setDialog('adjust')}>
                    Adjust balance
                  </Button>
                )}
                </>
              )
            }
          />
          {!cr ? (
            <p className="text-sm text-muted">This customer has no credit account.</p>
          ) : (
            <div className="grid grid-cols-4 gap-3">
              <KpiStat label="Outstanding" value={formatMoney(cr.balance)} />
              <KpiStat label="Available" value={formatMoney(cr.available)} tone={cr.available < 0 ? 'down' : 'neutral'} />
              <KpiStat label="Limit" value={formatMoney(cr.creditLimit)} delta={`${cr.termDays}-day terms`} />
              <KpiStat label="Overdue" value={formatMoney(cr.overdueAmount)} tone={cr.overdueAmount > 0 ? 'down' : 'neutral'} delta={cr.oldestOverdueDays ? `${cr.oldestOverdueDays} days late` : undefined} />
            </div>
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
                  <tr className="border-b border-line text-label text-muted">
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
                        {b.sale?.receiptNo ?? b.receiptNo ?? 'Adjustment'}
                        <div className="text-[12px] text-muted">{fmtDay(b.sale?.businessDate ?? b.createdAt)}</div>
                      </td>
                      <td className={b.overdue ? 'font-medium text-danger' : ''}>
                        {fmtDay(b.dueDate)}
                        {b.overdue && <div className="text-[12px]">{b.daysPastDue} days late</div>}
                      </td>
                      <td className="text-right tabular-nums">{formatMoney(b.amount)}</td>
                      <td className="text-right tabular-nums">{formatMoney(b.paidAmount + b.returnedAmount + b.writtenOff)}</td>
                      <td className="font-semibold text-right tabular-nums">{formatMoney(b.outstanding)}</td>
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
              <div className="flex items-center justify-between gap-2 mb-3">
                <DateRangePicker from={range.from} to={range.to} onChange={setRange} />
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" icon={<Printer className="w-4 h-4" />} disabled={!ledger.data || !settings} onClick={() => void printDocument(statementHtml(ledger.data!, settings!, range))}>
                    Print
                  </Button>
                  <Button variant="secondary" size="sm" icon={<FileDown className="w-4 h-4" />} disabled={!ledger.data || !settings} onClick={() => void saveAsPdf(statementHtml(ledger.data!, settings!, range), `Statement ${c.name}`)}>
                    PDF
                  </Button>
                  {canStatementManage && (
                    deleteMode ? (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<Download className="w-4 h-4" />}
                          disabled={!selectedEntries.size}
                          onClick={() => {
                            const entries = (ledger.data?.entries ?? []).filter((entry) => selectedEntries.has(entry.id));
                            const csv = statementEntriesCsv(entries, ledger.data?.openingBalance ?? 0);
                            // eslint-disable-next-line no-control-regex -- strip characters Windows forbids in file names
                            const safeName = c.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'Customer';
                            void saveFile(
                              new TextEncoder().encode(csv),
                              `Statement ${safeName} - before delete.csv`,
                              [{ name: 'CSV', extensions: ['csv'] }],
                            );
                          }}
                        >
                          Export
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          icon={<Trash2 className="w-4 h-4" />}
                          disabled={!selectedEntries.size}
                          onClick={() => setBulkDeleteOpen(true)}
                        >
                          Delete selected ({selectedEntries.size})
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => { setDeleteMode(false); setSelectedEntries(new Set()); }}>
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Trash2 className="w-4 h-4" />}
                        onClick={() => setDeleteMode(true)}
                        aria-label="Delete statement rows"
                        title="Delete statement rows"
                      />
                    )
                  )}
                </div>
              </div>
              {ledger.isLoading ? (
                <Spinner />
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-label text-muted">
                      {deleteMode && canStatementManage && (
                        <th className="w-10 py-2 text-left">
                          <Checkbox
                            checked={
                              (ledger.data?.entries ?? []).length > 0 &&
                              (ledger.data?.entries ?? []).every((e) => selectedEntries.has(e.id))
                            }
                            onChange={(checked) => {
                              const entries = ledger.data?.entries ?? [];
                              setSelectedEntries(checked ? new Set(entries.map((e) => e.id)) : new Set());
                            }}
                          />
                        </th>
                      )}
                      <th className="py-2 text-left">Date</th>
                      <th className="text-left">Type</th>
                      <th className="text-left">Reference</th>
                      <th className="text-right">Debit</th>
                      <th className="text-right">Credit</th>
                      <th className="text-right">Balance</th>
                      {canStatementManage && <th className="w-20 text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-line/60 text-muted">
                      {deleteMode && canStatementManage && <td />}
                      <td className="py-2" colSpan={deleteMode && canStatementManage ? 6 : 5}>
                        Opening balance
                      </td>
                      <td className="text-right tabular-nums">{formatMoney(ledger.data?.openingBalance)}</td>
                    </tr>
                    {(ledger.data?.entries ?? []).map((e) => (
                      <tr
                        key={e.id}
                        className={`border-b border-line/60 ${deleteMode ? 'cursor-pointer select-none hover:bg-raised/60' : ''}`}
                        onClick={deleteMode && canStatementManage ? () => {
                          setSelectedEntries((current) => {
                            const next = new Set(current);
                            if (next.has(e.id)) next.delete(e.id);
                            else next.add(e.id);
                            return next;
                          });
                        } : undefined}
                      >
                        {deleteMode && canStatementManage && (
                          <td className="py-2" onClick={(event) => event.stopPropagation()}>
                            <Checkbox
                              checked={selectedEntries.has(e.id)}
                              onChange={(checked) => {
                                setSelectedEntries((current) => {
                                  const next = new Set(current);
                                  if (checked) next.add(e.id);
                                  else next.delete(e.id);
                                  return next;
                                });
                              }}
                            />
                          </td>
                        )}
                        <td className="py-2">{fmtDateTime(e.at)}</td>
                        <td>{ledgerTypeLabel(e)}</td>
                        <td className="text-muted">{e.referenceNo ?? e.note ?? ''}</td>
                        <td className="text-right tabular-nums">{e.debit ? formatMoney(e.debit) : ''}</td>
                        <td className="text-right tabular-nums text-success">{e.credit ? formatMoney(e.credit) : ''}</td>
                        <td className="font-medium text-right tabular-nums">{formatMoney(e.balanceAfter)}</td>
                        {canStatementManage && (
                          <td className="text-right" onClick={(event) => event.stopPropagation()}>
                            <div className="flex justify-end gap-1">
                              <button type="button" className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-ink" onClick={() => setEditEntry(e)} aria-label="Edit statement row" title="Edit">
                                <Edit2 className="h-4 w-4" />
                              </button>
                            </div>
                          </td>
                        )}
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
      {dialog === 'adjust' && c && cr && <AdjustDialog customerId={customerId} customerName={c.name} balance={cr.balance} onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog === 'limits' && cr && <LimitsDialog customerId={customerId} current={cr} onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog === 'reminder' && <ReminderDialog customerId={customerId} onClose={() => setDialog(null)} />}
      {editEntry && (
        <StatementEntryDialog
          customerId={customerId}
          entry={editEntry}
          onClose={() => setEditEntry(null)}
          onDone={() => {
            refresh();
            void ledger.refetch();
          }}
        />
      )}
      <ConfirmDialog
        open={bulkDeleteOpen}
        onClose={() => setBulkDeleteOpen(false)}
        title={`Permanently delete ${selectedEntries.size} statement row${selectedEntries.size === 1 ? '' : 's'}?`}
        message="This permanently removes the selected statement rows and recalculates the customer's credit balance. This action cannot be undone."
        confirmLabel="Delete selected"
        danger
        requireReason
        loading={bulkDeleting}
        onConfirm={(reason) => {
          if (!selectedEntries.size) return;
          setBulkDeleting(true);
          void creditApi.removeLedgerEntries(customerId, Array.from(selectedEntries), reason)
            .then(() => {
              toast.success(`${selectedEntries.size} statement row${selectedEntries.size === 1 ? '' : 's'} deleted`);
              setBulkDeleteOpen(false);
              setDeleteMode(false);
              setSelectedEntries(new Set());
              refresh();
              void ledger.refetch();
            })
            .catch((e) => toast.error('Not deleted', errorMessage(e)))
            .finally(() => setBulkDeleting(false));
        }}
      />
    </Page>
  );
}

function StatementEntryDialog({ customerId, entry, onClose, onDone }: { customerId: string; entry: LedgerEntry; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState<number | null>(entry.debit || entry.credit);
  const [date, setDate] = useState(() => entry.at.slice(0, 10));
  const [note, setNote] = useState(entry.note ?? '');
  const canChangeAmount = true;
  const m = useMutation({
    mutationFn: () => creditApi.updateLedgerEntry(customerId, entry.id, { amount: canChangeAmount ? (amount ?? undefined) : undefined, date, note: note.trim() || undefined }),
    onSuccess: () => {
      toast.success('Statement row updated');
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not updated', errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Edit statement row"
      size="sm"
      footer={
        <Button loading={m.isPending} disabled={(canChangeAmount && !amount) || note.trim().length < 3} onClick={() => m.mutate()}>
          Save
        </Button>
      }
    >
      {canChangeAmount && (
        <Field label="Amount">
          <MoneyInput value={amount} onChange={setAmount} />
        </Field>
      )}
      <Field label="Date" className="mt-4">
        <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="Reason / note" required className="mt-4">
        <Input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </Modal>
  );
}

type AdjustKind = 'debit' | 'credit' | 'write_off';

const ADJUST_OPTIONS: { kind: AdjustKind; title: string; hint: string; icon: typeof Plus; tone: string; reasons: string[] }[] = [
  { kind: 'debit', title: 'Add old debt', hint: 'Customer owes more — e.g. a balance from the old credit book.', icon: Plus, tone: 'text-warning', reasons: ['Old credit book balance', 'Missed bill'] },
  { kind: 'credit', title: 'Reduce balance', hint: 'We charged too much, or a mistake in the book.', icon: Minus, tone: 'text-success', reasons: ['Wrong amount charged', 'Item returned without bill'] },
  { kind: 'write_off', title: 'Write off', hint: 'Customer will never pay. The money is lost.', icon: XCircle, tone: 'text-danger', reasons: ['Customer left the area', 'Cannot recover'] },
];

function AdjustDialog({ customerId, customerName, balance, onClose, onDone }: { customerId: string; customerName: string; balance: number; onClose: () => void; onDone: () => void }) {
  const today = ymd();
  const [kind, setKind] = useState<AdjustKind | null>(null);
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [confirmWriteOff, setConfirmWriteOff] = useState(false);
  const option = ADJUST_OPTIONS.find((o) => o.kind === kind);
  const reduces = kind === 'credit' || kind === 'write_off';
  const tooMuch = reduces && !!amount && amount > balance;
  const newBalance = amount ? balance + (reduces ? -amount : amount) : balance;
  const ready = !!kind && !!amount && amount > 0 && !tooMuch && reason.trim().length >= 3 && !!date && date <= today;
  const m = useMutation({
    mutationFn: () => creditApi.adjust(customerId, { type: kind!, amount: amount!, reason: reason.trim(), date }),
    onSuccess: (r) => {
      toast.success('Balance updated', `${customerName}: ${formatMoney(r.credit.balance)}`);
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  const save = () => (kind === 'write_off' ? setConfirmWriteOff(true) : m.mutate());
  const label = !kind || !amount
    ? 'Save'
    : kind === 'debit'
      ? `Add ${formatMoney(amount)} to ${customerName}'s balance`
      : kind === 'credit'
        ? `Reduce ${customerName}'s balance by ${formatMoney(amount)}`
        : `Write off ${formatMoney(amount)}`;

  return (
    <Modal
      open
      onClose={onClose}
      title="Adjust balance"
      description={`${customerName} owes ${formatMoney(balance)} now.`}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {kind && (
            <Button variant={kind === 'write_off' ? 'danger' : 'primary'} loading={m.isPending} disabled={!ready} onClick={save}>
              {label}
            </Button>
          )}
        </>
      }
    >
      {!option ? (
        <div className="space-y-2">
          <p className="mb-1 text-sm text-muted">What do you want to do?</p>
          {ADJUST_OPTIONS.map((o) => (
            <button
              key={o.kind}
              type="button"
              disabled={o.kind !== 'debit' && balance <= 0}
              onClick={() => {
                setKind(o.kind);
                setReason('');
              }}
              className="flex w-full items-start gap-3 rounded-2xl border border-line p-4 text-left transition hover:border-ink/40 hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40"
            >
              <o.icon className={`mt-0.5 h-6 w-6 shrink-0 ${o.tone}`} />
              <span>
                <span className="block text-[15px] font-medium text-ink">{o.title}</span>
                <span className="block text-sm text-muted">{o.hint}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-3 rounded-2xl bg-raised p-3">
            <option.icon className={`h-5 w-5 shrink-0 ${option.tone}`} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-ink">{option.title}</span>
              <span className="block text-[13px] text-muted">{option.hint}</span>
            </span>
            <button type="button" className="text-sm font-medium text-accent hover:underline" onClick={() => setKind(null)}>
              Change
            </button>
          </div>

          <Field label="Amount" required>
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <MoneyInput value={amount} onChange={setAmount} autoFocus />
              </div>
              {reduces && (
                <Button variant="secondary" size="sm" onClick={() => setAmount(balance)}>
                  Whole balance ({formatMoney(balance)})
                </Button>
              )}
            </div>
            {tooMuch && <p className="mt-1 text-[13px] text-danger">More than {customerName} owes ({formatMoney(balance)}).</p>}
          </Field>

          <Field label="Reason" required>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {option.reasons.map((r) => (
                <button key={r} type="button" onClick={() => setReason(r)} className={`rounded-full border px-3 py-1 text-[13px] ${reason === r ? 'border-ink bg-ink text-card' : 'border-line text-ink hover:bg-raised'}`}>
                  {r}
                </button>
              ))}
            </div>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Or type the reason" />
          </Field>

          <Field label="Date">
            <Input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
            <p className="mt-1 text-[12px] text-muted">Leave as today unless you are entering an old record.</p>
          </Field>

          <div className="flex items-center justify-between rounded-2xl border border-line p-4">
            <div>
              <p className="text-label text-muted">Now owes</p>
              <p className="text-lg tabular-nums text-ink">{formatMoney(balance)}</p>
            </div>
            <ArrowRight className="h-5 w-5 text-muted" />
            <div className="text-right">
              <p className="text-label text-muted">After this</p>
              <p className={`text-2xl font-semibold tabular-nums ${!amount ? 'text-ink' : reduces ? 'text-success' : 'text-warning'}`}>{formatMoney(newBalance)}</p>
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={confirmWriteOff}
        onClose={() => setConfirmWriteOff(false)}
        title={`Write off ${formatMoney(amount ?? 0)}?`}
        message={`${formatMoney(amount ?? 0)} of ${customerName}'s debt will be recorded as lost. Continue?`}
        confirmLabel="Yes, write off"
        danger
        loading={m.isPending}
        onConfirm={() => {
          setConfirmWriteOff(false);
          m.mutate();
        }}
      />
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
        <Checkbox checked={blocked} onChange={setBlocked} label={<span className="flex items-center gap-1"><Ban className="w-4 h-4" /> Block credit for this customer</span>} />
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
          icon={<Copy className="w-4 h-4" />}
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
