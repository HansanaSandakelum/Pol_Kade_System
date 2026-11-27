import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { ChevronDown, FileDown, Printer, SlidersHorizontal } from 'lucide-react';
import * as Popover from '@radix-ui/react-popover';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Page } from '@renderer/components/layout/AppShell';
import { Badge, Button, Checkbox, DataTable, DateRangePicker, EmptyState, FilterBar, FilterItem, KpiStat, ProductThumb, Select, SegmentedControl, Spinner, Tabs, type ColumnDef } from '@renderer/components/ui';
import { reportsApi, type SalesReport } from '@renderer/api/reports';
import { brandsApi, categoriesApi } from '@renderer/api/catalog';
import { purchasesApi, usersApi } from '@renderer/api/backoffice';
import { errorMessage } from '@renderer/api/client';
import { useConnectionStore } from '@renderer/stores/connectionStore';
import { useCan } from '@renderer/stores/authStore';
import { toast } from '@renderer/stores/toastStore';
import { formatMoney } from '@renderer/lib/money';
import { fmtDateTime, fmtPct, ymd } from '@renderer/lib/format';
import { tableDocHtml } from '../receipts/templates';
import { printDocument, saveAsPdf, saveFile } from '../receipts/print';
import { HomePage } from '../dashboard/HomePage';

type TabKey = 'dashboard' | 'sales' | 'inventory' | 'payments' | 'credit' | 'register-closures' | 'gift-cards' | 'tax' | 'profit-loss' | 'audit-log';

const PRESETS = {
  today: () => ({ from: ymd(), to: ymd() }),
  week: () => ({ from: ymd(dayjs().subtract(6, 'day')), to: ymd() }),
  month: () => ({ from: ymd(dayjs().startOf('month')), to: ymd() }),
  last30: () => ({ from: ymd(dayjs().subtract(29, 'day')), to: ymd() }),
  lastMonth: () => ({ from: ymd(dayjs().subtract(1, 'month').startOf('month')), to: ymd(dayjs().subtract(1, 'month').endOf('month')) }),
};

export function ReportsPage() {
  const viewAll = useCan('reports.view_all');
  const warnings = useConnectionStore((s) => s.health?.warnings.length ?? 0);
  const [tab, setTab] = useState<TabKey>(viewAll ? 'dashboard' : 'sales');
  const all: { value: TabKey; label: string; badge?: number | null }[] = [
    { value: 'dashboard', label: 'Retail Dashboard', badge: warnings || null },
    { value: 'sales', label: 'Sales Report' },
    { value: 'inventory', label: 'Inventory Report' },
    { value: 'payments', label: 'Payment Report' },
    { value: 'credit', label: 'Credit Report' },
    { value: 'register-closures', label: 'Register Closures' },
    { value: 'gift-cards', label: 'Gift Card Report' },
    { value: 'tax', label: 'Tax Report' },
    { value: 'profit-loss', label: 'Profit & Loss' },
    { value: 'audit-log', label: 'Audit Log' },
  ];
  const items = viewAll ? all : all.filter((t) => t.value === 'sales');
  return (
    <div>
      <div className="px-6 pt-6">
        <h1 className="mb-5 text-[30px] font-bold tracking-tight">Reports</h1>
        <Tabs items={items} value={tab} onChange={setTab} />
      </div>
      {tab === 'dashboard' ? <HomePage /> : <Page>{tab === 'sales' ? <SalesReportView /> : <GenericReport name={tab} />}</Page>}
    </div>
  );
}

// ───────── Sales report ─────────
const MEASURES = { revenue: 'Revenue', qty: 'Qty sold', gross_profit: 'Gross profit', margin: 'Margin %', transactions: 'Transactions' } as const;
const TYPES = { product: 'Product', category: 'Category', brand: 'Brand', supplier: 'Supplier', cashier: 'Cashier', customer: 'Customer', hour: 'Hour of day', weekday: 'Day of week' } as const;

function SalesReportView() {
  const viewAll = useCan('reports.view_all');
  const [type, setType] = useState<keyof typeof TYPES>('product');
  const [measure, setMeasure] = useState<keyof typeof MEASURES>('revenue');
  const [range, setRange] = useState(PRESETS.month());
  const [compare, setCompare] = useState('none');
  const [groupBy, setGroupBy] = useState<'day' | 'week' | 'month'>('week');
  const [more, setMore] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState<Set<string>>(new Set(['tax']));
  const categories = useQuery({ queryKey: ['categories', 'all'], queryFn: categoriesApi.all, enabled: viewAll });
  const brands = useQuery({ queryKey: ['brands', 'all'], queryFn: brandsApi.all, enabled: viewAll });
  const suppliers = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => purchasesApi.suppliers({ pageSize: 200 }), enabled: viewAll });
  const users = useQuery({ queryKey: ['users', 'all'], queryFn: () => usersApi.list({ pageSize: 200 }), enabled: useCan('users.manage') });
  const params = { type, measure, from: range.from, to: range.to, compare, groupBy, ...Object.fromEntries(Object.entries(more).filter(([, v]) => v)) };
  const q = useQuery({ queryKey: ['report-sales', params], queryFn: () => reportsApi.sales(params) });
  const r = q.data;
  const fmtMeasure = (v: number) => (measure === 'qty' || measure === 'transactions' ? v.toLocaleString() : measure === 'margin' ? fmtPct(v) : formatMoney(v));

  const columns = useMemo<ColumnDef<SalesReport['rows'][number], unknown>[]>(() => {
    if (!r) return [];
    const cols: ColumnDef<SalesReport['rows'][number], unknown>[] = [
      {
        id: 'label',
        header: TYPES[type],
        accessorKey: 'label',
        cell: ({ row }) =>
          type === 'product' ? (
            <div className="flex items-center gap-3">
              <ProductThumb url={row.original.imageUrl} />
              <div>
                <p className="font-medium">{row.original.label}</p>
                <p className="text-[12px] text-muted">{row.original.sku}</p>
              </div>
            </div>
          ) : (
            <span className="font-medium">{row.original.label}</span>
          ),
      },
      ...r.columns.map<ColumnDef<SalesReport['rows'][number], unknown>>((c) => ({ id: `b:${c}`, header: groupBy === 'month' ? dayjs(`${c}-01`).format('MMM YYYY') : dayjs(c).format('D MMM'), accessorFn: (row) => row.buckets[c] ?? 0, meta: { align: 'right' }, cell: ({ getValue }) => fmtMeasure(getValue() as number) })),
      { id: 'revenue', header: 'Revenue', accessorKey: 'revenue', meta: { align: 'right' }, cell: ({ getValue }) => <b>{formatMoney(getValue() as number)}</b> },
      { id: 'cogs', header: 'Cost of goods sold', accessorKey: 'cogs', meta: { align: 'right' }, cell: ({ getValue }) => formatMoney(getValue() as number) },
      { id: 'grossProfit', header: 'Gross profit', accessorKey: 'grossProfit', meta: { align: 'right' }, cell: ({ getValue }) => formatMoney(getValue() as number) },
      { id: 'marginPct', header: 'Margin', accessorKey: 'marginPct', meta: { align: 'right' }, cell: ({ getValue }) => fmtPct(getValue() as number) },
      { id: 'qty', header: 'Qty', accessorKey: 'qty', meta: { align: 'right' }, cell: ({ getValue }) => (getValue() as number).toLocaleString() },
      { id: 'tax', header: 'Tax', accessorKey: 'tax', meta: { align: 'right' }, cell: ({ getValue }) => formatMoney(getValue() as number) },
    ];
    return cols;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r, type, groupBy, measure]);
  const visibility = Object.fromEntries([...hidden].map((k) => [k, false]));
  const t = r?.totals;
  const c = r?.compareTotals;
  const delta = (a?: number, b?: number) => (a === undefined || b === undefined || b === 0 ? undefined : `${a >= b ? '▲' : '▼'} ${Math.abs(((a - b) / b) * 100).toFixed(1)}% vs ${compare === 'last_year' ? 'last year' : 'previous period'}`);

  const exportDoc = () =>
    tableDocHtml(
      `Sales report by ${TYPES[type].toLowerCase()}`,
      `${range.from} – ${range.to} · ${MEASURES[measure]}`,
      [TYPES[type], 'Revenue', 'COGS', 'Gross profit', 'Margin %', 'Qty'],
      [...(r?.rows ?? []).map((x) => [x.label, (x.revenue / 100).toFixed(2), (x.cogs / 100).toFixed(2), (x.grossProfit / 100).toFixed(2), x.marginPct.toFixed(1), x.qty]), ['TOTAL', ((t?.revenue ?? 0) / 100).toFixed(2), ((t?.cogs ?? 0) / 100).toFixed(2), ((t?.grossProfit ?? 0) / 100).toFixed(2), (t?.marginPct ?? 0).toFixed(1), t?.qty ?? 0]],
    );

  return (
    <div className="space-y-4">
      <FilterBar
        more={
          viewAll && (
            <>
              <FilterItem label="Category">
                <Select value={more.categoryId ?? ''} onChange={(e) => setMore({ ...more, categoryId: e.target.value })}>
                  <option value="">All</option>
                  {categories.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
              </FilterItem>
              <FilterItem label="Brand">
                <Select value={more.brandId ?? ''} onChange={(e) => setMore({ ...more, brandId: e.target.value })}>
                  <option value="">All</option>
                  {brands.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
              </FilterItem>
              <FilterItem label="Supplier">
                <Select value={more.supplierId ?? ''} onChange={(e) => setMore({ ...more, supplierId: e.target.value })}>
                  <option value="">All</option>
                  {suppliers.data?.items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
              </FilterItem>
              {users.data && (
                <FilterItem label="Cashier">
                  <Select value={more.cashierId ?? ''} onChange={(e) => setMore({ ...more, cashierId: e.target.value })}>
                    <option value="">All</option>
                    {users.data.items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </Select>
                </FilterItem>
              )}
            </>
          )
        }
      >
        <FilterItem label="Report type">
          <Select value={type} onChange={(e) => setType(e.target.value as keyof typeof TYPES)}>
            {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </FilterItem>
        <FilterItem label="Measure">
          <Select value={measure} onChange={(e) => setMeasure(e.target.value as keyof typeof MEASURES)}>
            {Object.entries(MEASURES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </FilterItem>
        <FilterItem label="Date range" className="min-w-[330px]">
          <DateRangePicker from={range.from} to={range.to} onChange={setRange} />
        </FilterItem>
        <FilterItem label="Comparison">
          <Select value={compare} onChange={(e) => setCompare(e.target.value)}>
            <option value="none">No comparison</option>
            <option value="previous_period">Previous period</option>
            <option value="last_year">Same period last year</option>
          </Select>
        </FilterItem>
      </FilterBar>

      <div className="flex flex-wrap items-center gap-2">
        {Object.entries({ today: 'Today', week: 'Last 7 days', month: 'This month', last30: 'Last 30 days', lastMonth: 'Last month' }).map(([k, label]) => (
          <button key={k} onClick={() => setRange(PRESETS[k as keyof typeof PRESETS]())} className="rounded-full border border-line bg-card px-3 py-1 text-[12px] text-muted hover:text-ink">
            {label}
          </button>
        ))}
        <div className="flex-1" />
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button variant="ghost" size="sm" icon={<SlidersHorizontal className="h-4 w-4" />} className="uppercase tracking-wide text-[12px]">
              Format results
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={6} className="z-50 w-64 rounded-xl border border-line bg-card p-4 shadow-xl">
              <p className="mb-2 text-label uppercase text-muted">Group columns by</p>
              <SegmentedControl value={groupBy} onChange={setGroupBy} items={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]} />
              <p className="mb-2 mt-4 text-label uppercase text-muted">Columns</p>
              {[['cogs', 'Cost of goods sold'], ['grossProfit', 'Gross profit'], ['marginPct', 'Margin'], ['qty', 'Qty'], ['tax', 'Tax'], ['buckets', 'Date columns']].map(([k, label]) => (
                <div key={k} className="py-0.5">
                  <Checkbox
                    checked={k === 'buckets' ? !(r?.columns ?? []).some((x) => hidden.has(`b:${x}`)) : !hidden.has(k)}
                    onChange={(v) => {
                      const keys = k === 'buckets' ? (r?.columns ?? []).map((x) => `b:${x}`) : [k];
                      const next = new Set(hidden);
                      keys.forEach((x) => (v ? next.delete(x) : next.add(x)));
                      setHidden(next);
                    }}
                    label={label}
                  />
                </div>
              ))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <ExportMenu name="sales" params={params} onPdf={() => void saveAsPdf(exportDoc(), `Sales report ${range.from}`)} onPrint={() => void printDocument(exportDoc())} />
      </div>

      {t && (
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <KpiStat label="Revenue (net of tax & returns)" value={formatMoney(t.revenue)} delta={delta(t.revenue, c?.revenue)} tone={c ? (t.revenue >= c.revenue ? 'up' : 'down') : undefined} />
          <KpiStat label="Gross profit" value={formatMoney(t.grossProfit)} delta={delta(t.grossProfit, c?.grossProfit)} tone={c ? (t.grossProfit >= c.grossProfit ? 'up' : 'down') : undefined} />
          <KpiStat label="Margin" value={fmtPct(t.marginPct)} />
          <KpiStat label="Transactions" value={t.transactions.toLocaleString()} delta={delta(t.transactions, c?.transactions)} />
        </div>
      )}
      {q.isError && <p className="text-sm text-danger">{errorMessage(q.error)}</p>}
      <DataTable
        data={r?.rows ?? []}
        columns={columns}
        loading={q.isLoading}
        columnVisibility={visibility}
        empty={<EmptyState title="No sales in this period" />}
        footer={
          t && (
            <tr>
              <td className="px-4 py-3">Total</td>
              {(r?.columns ?? []).filter((x) => !hidden.has(`b:${x}`)).map((x) => <td key={x} className="px-4 py-3 text-right tabular-nums">{fmtMeasure(r!.rows.reduce((a, row) => a + (row.buckets[x] ?? 0), 0))}</td>)}
              <td className="px-4 py-3 text-right tabular-nums">{formatMoney(t.revenue)}</td>
              {!hidden.has('cogs') && <td className="px-4 py-3 text-right tabular-nums">{formatMoney(t.cogs)}</td>}
              {!hidden.has('grossProfit') && <td className="px-4 py-3 text-right tabular-nums">{formatMoney(t.grossProfit)}</td>}
              {!hidden.has('marginPct') && <td className="px-4 py-3 text-right tabular-nums">{fmtPct(t.marginPct)}</td>}
              {!hidden.has('qty') && <td className="px-4 py-3 text-right tabular-nums">{t.qty.toLocaleString()}</td>}
              {!hidden.has('tax') && <td className="px-4 py-3 text-right tabular-nums">{formatMoney(t.tax)}</td>}
            </tr>
          )
        }
      />
    </div>
  );
}

function ExportMenu({ name, params, onPdf, onPrint }: { name: string; params: Record<string, string | number | undefined>; onPdf: () => void; onPrint: () => void }) {
  const doExport = async (format: 'csv' | 'xlsx') => {
    try {
      const f = await reportsApi.export(name, params, format);
      await saveFile(f.data, f.fileName, [{ name: format.toUpperCase(), extensions: [format] }]);
    } catch (e) {
      toast.error('Export failed', errorMessage(e));
    }
  };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="sm" icon={<FileDown className="h-4 w-4" />} className="uppercase tracking-wide text-[12px]">
          Export report <ChevronDown className="h-3 w-3" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-[160px] rounded-xl border border-line bg-card p-1.5 shadow-xl">
          {[['Excel (.xlsx)', () => void doExport('xlsx')], ['CSV', () => void doExport('csv')], ['PDF', onPdf], ['Print', onPrint]].map(([label, fn]) => (
            <DropdownMenu.Item key={label as string} onSelect={fn as () => void} className="cursor-pointer rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-accent-tint">
              {label as string}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

// ───────── All other reports ─────────
const MONEY_KEY = /(amount|total|revenue|cogs|profit|tax|taxable|value|price|cost|variance|cash|float|balance|limit|outstanding|refund|sales|returns|discount|available|liability|current|d1_30|d31_60|d61_90|d90plus|expenses)/i;
const NOT_MONEY = /(count|qty|pct|bp|days|transactions|products|movements|items|openCards|percent)$/i;

function renderValue(k: string, v: unknown) {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') return MONEY_KEY.test(k) && !NOT_MONEY.test(k) ? formatMoney(v) : /pct$/i.test(k) ? fmtPct(v) : v.toLocaleString();
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return fmtDateTime(v);
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 80);
  return String(v);
}
const label = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').replace(/^d(\d)/, '$1').replace(/^./, (c) => c.toUpperCase());

function ObjectTable({ rows }: { rows: Record<string, unknown>[] }) {
  const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r)))).filter((k) => !/id$/i.test(k) || k === 'grnId');
  const columns: ColumnDef<Record<string, unknown>, unknown>[] = keys.map((k) => ({
    id: k,
    header: label(k),
    accessorFn: (r) => r[k],
    meta: { align: typeof rows.find((r) => r[k] !== null)?.[k] === 'number' ? 'right' : 'left' },
    cell: ({ getValue }) => renderValue(k, getValue()),
  }));
  return <DataTable data={rows} columns={columns} empty={<EmptyState title="Nothing to show" />} />;
}

const REPORT_TITLES: Record<string, string> = {
  inventory: 'Inventory report',
  payments: 'Payment report',
  credit: 'Credit report',
  'register-closures': 'Register closures',
  'gift-cards': 'Gift card report',
  tax: 'Tax report',
  'profit-loss': 'Profit & loss',
  'audit-log': 'Audit log',
};

function GenericReport({ name }: { name: string }) {
  const [range, setRange] = useState(PRESETS.month());
  const [action, setAction] = useState('');
  const params: Record<string, string | number | undefined> = { from: range.from, to: range.to, ...(name === 'audit-log' ? { action: action || undefined, pageSize: 200 } : {}) };
  const q = useQuery({ queryKey: ['report', name, params], queryFn: () => reportsApi.generic<Record<string, unknown>>(name, params) });
  const data = q.data;
  const sections: [string, Record<string, unknown>[]][] = [];
  const scalars: [string, unknown][] = [];
  if (data) {
    const walk = (obj: Record<string, unknown>, prefix = '') => {
      for (const [k, v] of Object.entries(obj)) {
        if (['from', 'to'].includes(k)) continue;
        if (Array.isArray(v)) {
          if (v.length && typeof v[0] === 'object') sections.push([prefix + k, v as Record<string, unknown>[]]);
        } else if (v && typeof v === 'object') walk(v as Record<string, unknown>, `${prefix}${k} · `);
        else scalars.push([prefix + k, v]);
      }
    };
    walk(Array.isArray(data) ? { items: data } : data);
  }
  const doc = () =>
    sections.length
      ? tableDocHtml(REPORT_TITLES[name], `${range.from} – ${range.to}`, Object.keys(sections[0][1][0] ?? {}).map(label), sections[0][1].map((r) => Object.entries(r).map(([k, v]) => renderValue(k, v))))
      : tableDocHtml(REPORT_TITLES[name], `${range.from} – ${range.to}`, ['Item', 'Value'], scalars.map(([k, v]) => [label(k), renderValue(k, v)]));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <p className="mb-1.5 text-label uppercase text-muted">Date range</p>
          <DateRangePicker from={range.from} to={range.to} onChange={setRange} />
        </div>
        {name === 'audit-log' && (
          <div>
            <p className="mb-1.5 text-label uppercase text-muted">Action</p>
            <Select value={action} onChange={(e) => setAction(e.target.value)} className="w-56">
              <option value="">All actions</option>
              {['sale.void', 'sale.return', 'sale.override', 'sale.discount_high', 'credit', 'product.price_change', 'inventory', 'session', 'settings', 'user', 'backup', 'auth'].map((a) => <option key={a} value={a}>{a}</option>)}
            </Select>
          </div>
        )}
        <div className="flex-1" />
        <Button variant="ghost" size="sm" icon={<Printer className="h-4 w-4" />} onClick={() => void printDocument(doc())} disabled={!data}>
          Print
        </Button>
        <ExportMenu name={name} params={params} onPdf={() => void saveAsPdf(doc(), REPORT_TITLES[name])} onPrint={() => void printDocument(doc())} />
      </div>
      {q.isLoading ? (
        <Spinner />
      ) : q.isError ? (
        <p className="text-sm text-danger">{errorMessage(q.error)}</p>
      ) : (
        <>
          {scalars.length > 0 && (
            <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
              {scalars.slice(0, 12).map(([k, v]) => (
                <KpiStat key={k} label={label(k)} value={renderValue(k, v)} />
              ))}
            </div>
          )}
          {sections.map(([k, rows]) => (
            <div key={k}>
              <h3 className="mb-2 mt-4 flex items-center gap-2 text-[15px] font-semibold">
                {label(k)} <Badge>{rows.length}</Badge>
              </h3>
              <ObjectTable rows={rows} />
            </div>
          ))}
        </>
      )}
    </div>
  );
}
