import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Pencil, Plus, Search, Upload, Wallet } from 'lucide-react';
import { Page } from '@renderer/components/layout/AppShell';
import { Badge, Button, DataTable, Drawer, Field, FilterBar, FilterItem, Input, KpiStat, Modal, MoneyInput, PageHeader, Select, Spinner, StatusPill, Tabs, Textarea, type ColumnDef } from '@renderer/components/ui';
import { customersApi } from '@renderer/api/customers';
import { customerGroupsApi } from '@renderer/api/catalog';
import { errorMessage } from '@renderer/api/client';
import { useServerList } from '@renderer/hooks/useList';
import { formatMoney } from '@renderer/lib/money';
import { fmtDate, fmtDateTime } from '@renderer/lib/format';
import { useCan } from '@renderer/stores/authStore';
import { useSettingsData } from '@renderer/hooks/useAppData';
import { toast } from '@renderer/stores/toastStore';
import type { Customer } from '@renderer/types/api';
import { CreditAccountDrawer } from '../credit/CreditAccountDrawer';
import { QuickCreditForm } from '../sell/CustomerDialogs';
import { ImportDialog, exportFile } from '../catalog/ImportExport';

export function CustomersPage() {
  const canManage = useCan('customers.manage');
  const [groupId, setGroupId] = useState('');
  const [edit, setEdit] = useState<Customer | 'new' | null>(null);
  const [view, setView] = useState<string | null>(null);
  const [quickCredit, setQuickCredit] = useState(false);
  const [importing, setImporting] = useState(false);
  const groups = useQuery({ queryKey: ['customer-groups'], queryFn: customerGroupsApi.all });
  const list = useServerList('customers', customersApi.list, { groupId: groupId || undefined });

  const columns: ColumnDef<Customer, unknown>[] = [
    {
      id: 'name',
      header: 'Customer',
      accessorKey: 'name',
      cell: ({ row }) => (
        <div>
          <p className="font-medium">{row.original.name}</p>
          <p className="text-[12px] text-muted">{row.original.phone ?? 'No phone'}</p>
        </div>
      ),
    },
    { id: 'group', header: 'Group', enableSorting: false, cell: ({ row }) => row.original.group?.name ?? '—' },
    { id: 'loyaltyPoints', header: 'Points', accessorKey: 'loyaltyPoints', meta: { align: 'right' } },
    {
      id: 'credit',
      header: 'Credit',
      enableSorting: false,
      meta: { align: 'right' },
      cell: ({ row }) => {
        const ca = row.original.creditAccount;
        if (!ca) return <span className="text-muted">—</span>;
        return (
          <span className="inline-flex items-center gap-2">
            {formatMoney(ca.balance)} / {formatMoney(ca.creditLimit)}
            <StatusPill status={ca.blocked ? 'blocked' : ca.status} />
          </span>
        );
      },
    },
    {
      id: 'overdue',
      header: 'Overdue',
      enableSorting: false,
      meta: { align: 'right' },
      cell: ({ row }) => {
        const amount = row.original.creditAccount?.overdueAmount ?? 0;
        return amount > 0 ? <span className="font-medium text-danger">{formatMoney(amount)}</span> : '—';
      },
    },
    { id: 'createdAt', header: 'Since', accessorKey: 'createdAt', cell: ({ getValue }) => fmtDate(getValue() as string) },
  ];

  return (
    <Page>
      <PageHeader
        title="Customers"
        actions={
          <>
            {canManage && (
              <>
                <Button variant="secondary" icon={<Upload className="h-4 w-4" />} onClick={() => setImporting(true)}>
                  Import
                </Button>
                <Button variant="secondary" icon={<Download className="h-4 w-4" />} onClick={() => void exportFile(() => customersApi.exportFile('xlsx'), 'customers.xlsx')}>
                  Export
                </Button>
              </>
            )}
            <Button variant="soft" icon={<Wallet className="h-4 w-4" />} onClick={() => setQuickCredit(true)}>
              Quick credit
            </Button>
            {canManage && (
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
                New customer
              </Button>
            )}
          </>
        }
      />
      <FilterBar>
        <FilterItem label="Search">
          <Input leading={<Search className="h-4 w-4" />} value={list.search} onChange={(e) => list.setSearch(e.target.value)} placeholder="Name, phone or NIC" />
        </FilterItem>
        <FilterItem label="Group">
          <Select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            <option value="">All groups</option>
            {groups.data?.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </FilterItem>
      </FilterBar>
      <DataTable className="mt-4" data={list.items} columns={columns} loading={list.query.isLoading} sorting={list.sorting} onSortingChange={list.setSorting} page={list.pageProps} onRowClick={(c) => setView(c.id)} />
      {edit && <CustomerForm customer={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {view && <CustomerProfile id={view} onClose={() => setView(null)} onEdit={(c) => setEdit(c)} />}
      {quickCredit && (
        <Modal open onClose={() => setQuickCredit(false)} title="Register a customer for credit" size="lg">
          <QuickCreditForm
            onDone={(c) => {
              setQuickCredit(false);
              void list.query.refetch();
              setView(c.id);
            }}
          />
        </Modal>
      )}
      {importing && (
        <ImportDialog
          title="Import customers"
          columns="name, phone (required), email, nic, address, notes"
          onClose={() => setImporting(false)}
          run={(file, name, dry) => customersApi.importFile(file, name, dry)}
          onDone={() => void list.query.refetch()}
        />
      )}
    </Page>
  );
}

const CustomerSchema = z.object({
  name: z.string().min(2, 'Name is required'),
  phone: z.string().trim().min(1, 'Mobile number is required').regex(/^0\d{9}$/, '10 digits, e.g. 0771234567'),
  email: z.string().email('Invalid email').or(z.literal('')),
  nic: z.string().max(20),
  address: z.string().max(300),
  groupId: z.string(),
  birthday: z.string(),
  notes: z.string().max(1000),
});
type CustomerForm = z.infer<typeof CustomerSchema>;

function CustomerForm({ customer, onClose }: { customer: Customer | null; onClose: () => void }) {
  const qc = useQueryClient();
  const settings = useSettingsData();
  const [creditLimit, setCreditLimit] = useState<number | null>(null); // null = shop default
  const groups = useQuery({ queryKey: ['customer-groups'], queryFn: customerGroupsApi.all });
  const { register, handleSubmit, formState } = useForm<CustomerForm>({
    resolver: zodResolver(CustomerSchema),
    defaultValues: {
      name: customer?.name ?? '',
      phone: customer?.phone ?? '',
      email: customer?.email ?? '',
      nic: customer?.nic ?? '',
      address: customer?.address ?? '',
      groupId: customer?.groupId ?? '',
      birthday: customer?.birthday?.slice(0, 10) ?? '',
      notes: customer?.notes ?? '',
    },
  });
  const save = useMutation({
    mutationFn: (v: CustomerForm) => {
      const body = { name: v.name, phone: v.phone.trim(), email: v.email || null, nic: v.nic || null, address: v.address || null, groupId: v.groupId || null, birthday: v.birthday || null, notes: v.notes || null };
      return customer ? customersApi.update(customer.id, body) : customersApi.create({ ...body, creditLimit: creditLimit ?? undefined });
    },
    onSuccess: () => {
      toast.success('Customer saved');
      void qc.invalidateQueries({ queryKey: ['customers'] });
      void qc.invalidateQueries({ queryKey: ['customer'] });
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={customer ? `Edit ${customer.name}` : 'New customer'}
      size="lg"
      footer={
        <Button loading={save.isPending} onClick={handleSubmit((v) => save.mutate(v))}>
          Save
        </Button>
      }
    >
      {!customer && (
        <p className="mb-4 rounded-lg bg-accent-tint px-3 py-2 text-sm text-accent-dark">
          Every customer gets a credit account ({settings?.credit.termDays ?? 14}-day terms). Leave the credit limit empty to use the default {formatMoney(settings?.credit.defaultLimit)}. You can change it later in their Credit book.
        </p>
      )}
      <div className="grid grid-cols-2 gap-4">
        <Field label="Name" required error={formState.errors.name?.message}>
          <Input autoFocus {...register('name')} />
        </Field>
        <Field label="Mobile" required error={formState.errors.phone?.message}>
          <Input inputMode="tel" {...register('phone')} placeholder="07XXXXXXXX" />
        </Field>
        {!customer && (
          <Field label="Credit limit" hint={`Empty = default ${formatMoney(settings?.credit.defaultLimit)}`} className="col-span-2">
            <MoneyInput value={creditLimit} onChange={setCreditLimit} placeholder={formatMoney(settings?.credit.defaultLimit)} />
          </Field>
        )}
        <Field label="Email" error={formState.errors.email?.message}>
          <Input {...register('email')} />
        </Field>
        <Field label="NIC">
          <Input {...register('nic')} />
        </Field>
        <Field label="Group" hint="Wholesale group gets wholesale prices automatically">
          <Select {...register('groupId')}>
            <option value="">Retail (default)</option>
            {groups.data?.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Birthday">
          <Input type="date" {...register('birthday')} />
        </Field>
        <Field label="Address" className="col-span-2">
          <Input {...register('address')} />
        </Field>
        <Field label="Notes" className="col-span-2">
          <Textarea {...register('notes')} />
        </Field>
      </div>
    </Modal>
  );
}

function CustomerProfile({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (c: Customer) => void }) {
  const [tab, setTab] = useState<'overview' | 'sales' | 'loyalty'>('overview');
  const [creditOpen, setCreditOpen] = useState(false);
  const c = useQuery({ queryKey: ['customer', id], queryFn: () => customersApi.get(id) });
  const sales = useQuery({ queryKey: ['customer', id, 'sales'], queryFn: () => customersApi.sales(id, { pageSize: 200 }) });
  const loyalty = useQuery({ queryKey: ['customer', id, 'loyalty'], queryFn: () => customersApi.loyalty(id), enabled: tab === 'loyalty' });
  const canManage = useCan('customers.manage');
  if (!c.data) return null;
  const s = sales.data?.items ?? [];
  const valid = s.filter((x) => x.status !== 'voided');
  const spend = valid.reduce((a, x) => a + x.total, 0);
  const returns = s.filter((x) => x.status === 'returned' || x.status === 'partially_returned').length;
  return (
    <Drawer open onClose={onClose} title={c.data.name} width={760}>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted">
        <span>{c.data.phone}</span>
        {c.data.email && <span>· {c.data.email}</span>}
        {c.data.group && <Badge tone="olive">{c.data.group.name}</Badge>}
        <div className="flex-1" />
        {canManage && (
          <Button size="sm" variant="secondary" icon={<Pencil className="h-4 w-4" />} onClick={() => onEdit(c.data!)}>
            Edit
          </Button>
        )}
        {c.data.credit && (
          <Button size="sm" variant="soft" icon={<Wallet className="h-4 w-4" />} onClick={() => setCreditOpen(true)}>
            Credit book
          </Button>
        )}
      </div>
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'overview', label: 'Overview' },
          { value: 'sales', label: 'Purchases', badge: s.length || null },
          { value: 'loyalty', label: 'Loyalty' },
        ]}
      />
      {tab === 'overview' && (
        <div className="grid grid-cols-2 gap-3">
          <KpiStat label="Total spend" value={formatMoney(spend)} delta={`${valid.length} visits`} />
          <KpiStat label="Average basket" value={formatMoney(valid.length ? Math.round(spend / valid.length) : 0)} />
          <KpiStat label="Last visit" value={valid[0] ? fmtDate(valid[0].createdAt) : '—'} delta={`${returns} sales with returns`} />
          <KpiStat
            label="Credit owed"
            value={c.data.credit ? formatMoney(c.data.credit.balance) : 'No credit'}
            delta={c.data.credit ? `Limit ${formatMoney(c.data.credit.creditLimit)} · Overdue ${formatMoney(c.data.credit.overdueAmount)}${c.data.credit.oldestOverdueDays ? ` · ${c.data.credit.oldestOverdueDays} days` : ''}` : undefined}
          />
          {c.data.notes && <p className="col-span-2 rounded-xl bg-card p-4 text-sm">{c.data.notes}</p>}
        </div>
      )}
      {tab === 'sales' &&
        (sales.isLoading ? (
          <Spinner />
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {s.map((x) => (
                <tr key={x.id} className="border-b border-line/60">
                  <td className="py-2">{x.receiptNo}</td>
                  <td className="text-muted">{fmtDateTime(x.createdAt)}</td>
                  <td>
                    <StatusPill status={x.status} />
                  </td>
                  <td className="text-right font-medium tabular-nums">{formatMoney(x.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      {tab === 'loyalty' && (
        <div>
          <KpiStat label="Points balance" value={loyalty.data?.loyaltyPoints ?? c.data.loyaltyPoints} />
          <table className="mt-4 w-full text-sm">
            <tbody>
              {(loyalty.data?.history ?? []).map((h) => (
                <tr key={h.id} className="border-b border-line/60">
                  <td className="py-2 text-muted">{fmtDateTime(h.at)}</td>
                  <td className="capitalize">{h.type}</td>
                  <td className={`text-right font-medium tabular-nums ${h.points < 0 ? 'text-danger' : 'text-success'}`}>{h.points > 0 ? `+${h.points}` : h.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creditOpen && <CreditAccountDrawer customerId={id} onClose={() => setCreditOpen(false)} />}
    </Drawer>
  );
}
