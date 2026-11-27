import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { Page } from '@renderer/components/layout/AppShell';
import { Badge, DataTable, FilterBar, FilterItem, Input, KpiStat, PageHeader, Select, StatusPill, Tabs, type ColumnDef } from '@renderer/components/ui';
import { creditApi } from '@renderer/api/customers';
import { useServerList } from '@renderer/hooks/useList';
import { formatMoney } from '@renderer/lib/money';
import { fmtDay } from '@renderer/lib/format';
import type { Aging, CreditAccountRow } from '@renderer/types/api';
import { CreditAccountDrawer } from './CreditAccountDrawer';

export function CreditPage() {
  const [tab, setTab] = useState<'accounts' | 'aging'>('accounts');
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const summary = useQuery({ queryKey: ['credit', 'summary'], queryFn: creditApi.summary });
  const list = useServerList('credit-accounts', creditApi.accounts, { status: status || undefined }, { defaultSort: [{ id: 'balance', desc: true }] });
  const aging = useQuery({ queryKey: ['credit', 'aging'], queryFn: creditApi.aging, enabled: tab === 'aging' });
  const s = summary.data;

  const columns: ColumnDef<CreditAccountRow, unknown>[] = [
    {
      id: 'name',
      header: 'Customer',
      accessorKey: 'name',
      cell: ({ row }) => (
        <div>
          <p className="font-medium">{row.original.name}</p>
          <p className="text-[12px] text-muted">{row.original.phone}</p>
        </div>
      ),
    },
    { id: 'creditLimit', header: 'Limit', accessorKey: 'creditLimit', meta: { align: 'right' }, cell: ({ getValue }) => formatMoney(getValue() as number) },
    { id: 'balance', header: 'Outstanding', accessorKey: 'balance', meta: { align: 'right' }, cell: ({ getValue }) => <b>{formatMoney(getValue() as number)}</b> },
    {
      id: 'available',
      header: 'Available',
      accessorKey: 'available',
      meta: { align: 'right' },
      cell: ({ row }) => <span className={row.original.available < 0 ? 'text-danger' : ''}>{formatMoney(row.original.available)}</span>,
    },
    { id: 'nextDueDate', header: 'Oldest due', accessorKey: 'nextDueDate', cell: ({ getValue }) => fmtDay(getValue() as string | null) },
    { id: 'overdueAmount', header: 'Overdue', accessorKey: 'overdueAmount', meta: { align: 'right' }, cell: ({ getValue }) => ((getValue() as number) > 0 ? <span className="text-danger">{formatMoney(getValue() as number)}</span> : '—') },
    { id: 'status', header: 'Status', accessorKey: 'status', cell: ({ getValue }) => <StatusPill status={getValue() as string} /> },
  ];

  return (
    <Page>
      <PageHeader title="Credit book" subtitle="Customers who buy now and pay later." />
      <div className="mb-5 grid grid-cols-2 gap-4 xl:grid-cols-4">
        <KpiStat label="Total outstanding" value={formatMoney(s?.outstanding)} delta={`${s?.withBalance ?? 0} of ${s?.accounts ?? 0} accounts owe money`} />
        <KpiStat label="Overdue" value={formatMoney(s?.overdueAmount)} tone={(s?.overdueCount ?? 0) > 0 ? 'down' : 'neutral'} delta={`${s?.overdueCount ?? 0} accounts overdue · ${s?.blockedCount ?? 0} blocked`} />
        <KpiStat label="Collected today" value={formatMoney(s?.collectionsToday.amount)} delta={`${s?.collectionsToday.count ?? 0} payments`} />
        <KpiStat label="New credit today" value={formatMoney(s?.newCreditToday.amount)} delta={`${s?.dueSoonCount ?? 0} due soon · ${s?.nearLimitCount ?? 0} near limit`} />
      </div>
      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'accounts', label: 'Accounts', badge: s?.overdueCount || null },
          { value: 'aging', label: 'Aging' },
        ]}
      />
      {tab === 'accounts' ? (
        <>
          <FilterBar>
            <FilterItem label="Search">
              <Input leading={<Search className="h-4 w-4" />} value={list.search} onChange={(e) => list.setSearch(e.target.value)} placeholder="Name or phone" />
            </FilterItem>
            <FilterItem label="Status">
              <Select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All</option>
                <option value="ok">OK</option>
                <option value="due_soon">Due soon</option>
                <option value="overdue">Overdue</option>
                <option value="blocked">Blocked</option>
              </Select>
            </FilterItem>
          </FilterBar>
          <DataTable
            className="mt-4"
            data={list.items}
            columns={columns}
            loading={list.query.isLoading}
            sorting={list.sorting}
            onSortingChange={list.setSorting}
            page={list.pageProps}
            onRowClick={(r) => setOpen(r.customerId)}
          />
        </>
      ) : (
        <AgingTable data={aging.data} loading={aging.isLoading} onOpen={setOpen} />
      )}
      {open && <CreditAccountDrawer customerId={open} onClose={() => setOpen(null)} />}
    </Page>
  );
}

function AgingTable({ data, loading, onOpen }: { data?: Aging; loading: boolean; onOpen: (id: string) => void }) {
  type Row = Aging['rows'][number];
  const m = (k: keyof Row) => ({ id: k as string, header: '', accessorKey: k, meta: { align: 'right' as const }, cell: ({ getValue }: { getValue: () => unknown }) => ((getValue() as number) ? formatMoney(getValue() as number) : '—') });
  const columns: ColumnDef<Row, unknown>[] = [
    { id: 'name', header: 'Customer', accessorKey: 'name', cell: ({ row }) => <span className="font-medium">{row.original.name}</span> },
    { ...m('current'), header: 'Current' },
    { ...m('d1_30'), header: '1–30 days' },
    { ...m('d31_60'), header: '31–60' },
    { ...m('d61_90'), header: '61–90' },
    { ...m('d90plus'), header: '90+' },
    { ...m('total'), header: 'Total', cell: ({ getValue }) => <b>{formatMoney(getValue() as number)}</b> },
  ];
  const t = data?.totals;
  return (
    <>
      {data && (
        <p className="mb-3 text-sm text-muted">
          As of {fmtDay(data.asOf)} · <Badge tone="red">90+ days: {formatMoney(t?.d90plus)}</Badge>
        </p>
      )}
      <DataTable
        data={data?.rows ?? []}
        columns={columns}
        loading={loading}
        onRowClick={(r) => onOpen(r.customerId)}
        footer={
          t && (
            <tr>
              <td className="px-4 py-3">Total</td>
              {[t.current, t.d1_30, t.d31_60, t.d61_90, t.d90plus, t.total].map((v, i) => (
                <td key={i} className="px-4 py-3 text-right tabular-nums">
                  {formatMoney(v)}
                </td>
              ))}
            </tr>
          )
        }
      />
    </>
  );
}
