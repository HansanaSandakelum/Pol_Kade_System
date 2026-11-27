import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { ArrowDownToLine, Plus, Trash2 } from 'lucide-react';
import { Page } from '@renderer/components/layout/AppShell';
import { Badge, Button, Checkbox, ConfirmDialog, DataTable, DateRangePicker, Field, FilterBar, FilterItem, Input, KpiStat, Modal, MoneyInput, PageHeader, Select, type ColumnDef } from '@renderer/components/ui';
import { expensesApi } from '@renderer/api/backoffice';
import { expenseCategoriesApi } from '@renderer/api/catalog';
import { errorMessage } from '@renderer/api/client';
import { useServerList } from '@renderer/hooks/useList';
import { useCurrentSession } from '@renderer/hooks/useAppData';
import { formatMoney } from '@renderer/lib/money';
import { fmtDay, ymd } from '@renderer/lib/format';
import { useCan } from '@renderer/stores/authStore';
import { toast } from '@renderer/stores/toastStore';
import type { Expense } from '@renderer/types/api';
import { CashMovementDialog } from '../session/SessionPages';

export function ExpensesPage() {
  const canManage = useCan('expenses.manage');
  const session = useCurrentSession();
  const [range, setRange] = useState({ from: ymd(dayjs().startOf('month')), to: ymd() });
  const [categoryId, setCategoryId] = useState('');
  const [creating, setCreating] = useState(false);
  const [cashOut, setCashOut] = useState(false);
  const [del, setDel] = useState<Expense | null>(null);
  const cats = useQuery({ queryKey: ['expense-categories'], queryFn: expenseCategoriesApi.all });
  const list = useServerList('expenses', expensesApi.list, { ...range, categoryId: categoryId || undefined }, { pageSize: 50 });
  const sum = Number(list.meta?.sumAmount ?? 0);
  const byCat = new Map<string, number>();
  for (const e of list.items) byCat.set(e.category.name, (byCat.get(e.category.name) ?? 0) + e.amount);

  const columns: ColumnDef<Expense, unknown>[] = [
    { id: 'businessDate', header: 'Date', cell: ({ row }) => fmtDay(row.original.businessDate) },
    { id: 'category', header: 'Category', cell: ({ row }) => <Badge tone="olive">{row.original.category.name}</Badge> },
    { id: 'note', header: 'Note', cell: ({ row }) => row.original.note ?? '' },
    { id: 'method', header: 'Paid by', cell: ({ row }) => `${row.original.method}${row.original.paidFromSessionId ? ' (drawer)' : ''}` },
    { id: 'amount', header: 'Amount', meta: { align: 'right' }, cell: ({ row }) => <b>{formatMoney(row.original.amount)}</b> },
    {
      id: 'del',
      header: '',
      cell: ({ row }) =>
        canManage && (
          <button onClick={(e) => (e.stopPropagation(), setDel(row.original))} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-danger-tint hover:text-danger" aria-label="Delete expense">
            <Trash2 className="h-4 w-4" />
          </button>
        ),
    },
  ];
  return (
    <Page>
      <PageHeader
        title="Expenses"
        subtitle="Shop expenses and petty cash."
        actions={
          <>
            {session.data && (
              <Button variant="secondary" icon={<ArrowDownToLine className="h-4 w-4" />} onClick={() => setCashOut(true)}>
                Cash in / out
              </Button>
            )}
            {canManage && (
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
                Record expense
              </Button>
            )}
          </>
        }
      />
      <FilterBar>
        <FilterItem label="Date range" className="min-w-[340px]">
          <DateRangePicker from={range.from} to={range.to} onChange={setRange} />
        </FilterItem>
        <FilterItem label="Category">
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">All categories</option>
            {cats.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </FilterItem>
      </FilterBar>
      <div className="my-4 grid grid-cols-2 gap-4 xl:grid-cols-4">
        <KpiStat label="Total expenses" value={formatMoney(sum)} delta={`${list.total} entries`} />
        {[...byCat.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([k, v]) => (
            <KpiStat key={k} label={k} value={formatMoney(v)} />
          ))}
      </div>
      <DataTable data={list.items} columns={columns} loading={list.query.isLoading} page={list.pageProps} />
      {creating && <ExpenseDialog sessionId={session.data?.id ?? null} onClose={() => setCreating(false)} onDone={() => void list.query.refetch()} />}
      {cashOut && session.data && <CashMovementDialog open onClose={() => setCashOut(false)} sessionId={session.data.id} defaultType="out" />}
      <ConfirmDialog
        open={!!del}
        onClose={() => setDel(null)}
        title="Delete this expense?"
        message={del?.paidFromSessionId ? 'The cash goes back into the drawer total of its shift (only while that shift is open).' : undefined}
        danger
        confirmLabel="Delete"
        onConfirm={async () => {
          try {
            await expensesApi.remove(del!.id);
            toast.success('Expense deleted');
            void list.query.refetch();
          } catch (e) {
            toast.error('Not deleted', errorMessage(e));
          }
          setDel(null);
        }}
      />
    </Page>
  );
}

function ExpenseDialog({ sessionId, onClose, onDone }: { sessionId: string | null; onClose: () => void; onDone: () => void }) {
  const cats = useQuery({ queryKey: ['expense-categories'], queryFn: expenseCategoriesApi.all });
  const [categoryId, setCategoryId] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [method, setMethod] = useState('cash');
  const [fromDrawer, setFromDrawer] = useState(!!sessionId);
  const [note, setNote] = useState('');
  const [date, setDate] = useState(ymd());
  const m = useMutation({
    mutationFn: () => expensesApi.create({ categoryId, amount: amount!, method, paidFromSessionId: method === 'cash' && fromDrawer ? sessionId : null, note: note || undefined, businessDate: date }),
    onSuccess: () => {
      toast.success('Expense recorded');
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} title="Record expense" size="md" footer={<Button loading={m.isPending} disabled={!categoryId || !amount} onClick={() => m.mutate()}>Save</Button>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Category" required>
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Choose…</option>
            {cats.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Amount" required>
          <MoneyInput value={amount} onChange={setAmount} autoFocus />
        </Field>
        <Field label="Paid by">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="cash">Cash</option>
            <option value="bank">Bank</option>
            <option value="card">Card</option>
            <option value="qr">QR</option>
          </Select>
        </Field>
        <Field label="Date">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Note" className="col-span-2">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Electricity bill October" />
        </Field>
      </div>
      {method === 'cash' && (
        <div className="mt-4">
          <Checkbox checked={fromDrawer} disabled={!sessionId} onChange={setFromDrawer} label={sessionId ? 'Paid from the till drawer (counts in this shift; needs cash-out permission)' : 'Paid from the till drawer — no register open'} />
        </div>
      )}
    </Modal>
  );
}
