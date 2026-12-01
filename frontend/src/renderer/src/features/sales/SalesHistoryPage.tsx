import { useState } from 'react';
import { Search } from 'lucide-react';
import dayjs from 'dayjs';
import { Page } from '@renderer/components/layout/AppShell';
import { DataTable, DateRangePicker, Drawer, FilterBar, FilterItem, Input, PageHeader, Select, StatusPill, type ColumnDef } from '@renderer/components/ui';
import { salesApi } from '@renderer/api/sales';
import { useServerList } from '@renderer/hooks/useList';
import { formatMoney } from '@renderer/lib/money';
import { fmtDateTime, ymd } from '@renderer/lib/format';
import type { SaleListRow } from '@renderer/types/api';
import { SaleDetail } from '../sell/ReturnsAndHistory';

const METHOD: Record<string, string> = { cash: 'Cash', card: 'Card', credit: 'Credit', qr: 'QR', bank: 'Bank', gift_card: 'Gift card', store_credit: 'Store credit', loyalty: 'Points' };

/**
 * Every sale, not only this shift: find by date, receipt number or customer → view the receipt, reprint,
 * void. (Returns are made at the till: Sell → Returns.) Cashiers with "own reports" see their own sales.
 */
export function SalesHistoryPage() {
  const [range, setRange] = useState({ from: ymd(dayjs().subtract(6, 'day')), to: ymd() });
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const list = useServerList('sales-history', salesApi.list, { from: range.from || undefined, to: range.to || undefined, status: status || undefined });

  const columns: ColumnDef<SaleListRow, unknown>[] = [
    { id: 'createdAt', header: 'Date & time', accessorKey: 'createdAt', cell: ({ getValue }) => fmtDateTime(getValue() as string) },
    { id: 'receiptNo', header: 'Receipt', accessorKey: 'receiptNo', cell: ({ getValue }) => <span className="font-medium">{getValue() as string}</span> },
    { id: 'customer', header: 'Customer', enableSorting: false, cell: ({ row }) => row.original.customer?.name ?? <span className="text-muted">Walk-in</span> },
    { id: 'items', header: 'Items', enableSorting: false, meta: { align: 'right' }, cell: ({ row }) => row.original.itemCount },
    {
      id: 'payments',
      header: 'Paid by',
      enableSorting: false,
      cell: ({ row }) => [...new Set(row.original.payments.map((p) => METHOD[p.method] ?? p.method))].join(' + '),
    },
    { id: 'status', header: 'Status', enableSorting: false, cell: ({ row }) => <StatusPill status={row.original.status} /> },
    { id: 'total', header: 'Total', accessorKey: 'total', meta: { align: 'right' }, cell: ({ getValue }) => <span className="font-semibold tabular-nums">{formatMoney(getValue() as number)}</span> },
  ];

  return (
    <Page>
      <PageHeader title="Sales history" subtitle="Find any sale — view its receipt, print it again, or void it." />
      <FilterBar>
        <FilterItem label="Search">
          <Input leading={<Search className="h-4 w-4" />} value={list.search} onChange={(e) => list.setSearch(e.target.value)} placeholder="Receipt no., customer name or phone" />
        </FilterItem>
        <FilterItem label="Dates">
          <DateRangePicker from={range.from} to={range.to} onChange={setRange} />
        </FilterItem>
        <FilterItem label="Status">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            <option value="completed">Completed</option>
            <option value="partially_returned">Partly returned</option>
            <option value="returned">Returned</option>
            <option value="voided">Voided</option>
          </Select>
        </FilterItem>
      </FilterBar>
      <DataTable className="mt-4" data={list.items} columns={columns} loading={list.query.isLoading} sorting={list.sorting} onSortingChange={list.setSorting} page={list.pageProps} onRowClick={(s) => setOpen(s.id)} />
      {open && (
        <Drawer open onClose={() => setOpen(null)} title="Sale" width={720}>
          <SaleDetail id={open} />
        </Drawer>
      )}
    </Page>
  );
}
