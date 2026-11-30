import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, ShoppingCart } from 'lucide-react';
import { useConnectionStore } from '@renderer/stores/connectionStore';
import { Page } from '@renderer/components/layout/AppShell';
import { AreaLineChart, Badge, Button, Card, EmptyState, KpiStat, PageHeader, SegmentedControl, Spinner } from '@renderer/components/ui';
import { reportsApi, type Period } from '@renderer/api/reports';
import { sessionsApi } from '@renderer/api/sessions';
import { useCurrentSession, useSettingsData } from '@renderer/hooks/useAppData';
import { useAuthStore, useCan } from '@renderer/stores/authStore';
import { formatMoney } from '@renderer/lib/money';
import { fmtDay, fmtQty } from '@renderer/lib/format';
import dayjs from 'dayjs';

export function HomePage() {
  const viewAll = useCan('reports.view_all');
  return viewAll ? <OwnerDashboard /> : <CashierHome />;
}

const PERIOD_WORD: Record<Period, string> = { today: 'Today', week: 'This week', month: 'This month' };

const WARNING_TEXT: Record<string, { title: string; text: string; action?: { label: string; to: string } }> = {
  BACKUP_STALE: {
    title: 'No backup in the last 36 hours',
    text: 'If this PC fails, sales since the last backup are lost. Make a backup now.',
    action: { label: 'Back up now', to: '/setup' },
  },
  SYNC_STALE: {
    title: 'Nothing reached the cloud for over 24 hours',
    text: 'Sales are safe on this PC, but the cloud copy is behind. Check the internet connection, then press Sync now.',
    action: { label: 'Open cloud sync', to: '/setup?section=cloud' },
  },
};

/** Health warnings from the server (e.g. backup is stale), explained in plain words. */
function SystemWarnings() {
  const warnings = useConnectionStore((s) => s.health?.warnings ?? []);
  if (!warnings.length) return null;
  return (
    <div className="mb-5 space-y-2">
      {warnings.map((w) => {
        const info = WARNING_TEXT[w] ?? { title: w.replace(/_/g, ' ').toLowerCase(), text: 'Check Setup.' };
        return (
          <div key={w} className="flex items-center gap-3 rounded-card bg-warning-tint px-4 py-3 text-sm">
            <AlertTriangle className="h-5 w-5 shrink-0 text-warning" />
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink">{info.title}</p>
              <p className="text-muted">{info.text}</p>
            </div>
            {info.action && (
              <Link to={info.action.to} className="shrink-0 rounded-full bg-card px-3.5 py-1.5 text-[13px] font-medium text-ink hover:bg-raised">
                {info.action.label}
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}

function OwnerDashboard() {
  const [period, setPeriod] = useState<Period>('month');
  const settings = useSettingsData();
  const d = useQuery({ queryKey: ['dashboard', period], queryFn: () => reportsApi.dashboard(period), refetchInterval: 60_000 });
  const data = d.data;
  const up = (data?.deltaAmount ?? 0) >= 0;
  return (
    <Page>
      <PageHeader
        title="Hi, here's what's happening in your stores"
        actions={
          <SegmentedControl
            value={period}
            onChange={setPeriod}
            items={[
              { value: 'today', label: 'Today' },
              { value: 'week', label: 'This Week' },
              { value: 'month', label: 'This Month' },
            ]}
          />
        }
      />
      <SystemWarnings />
      {!data ? (
        <Spinner />
      ) : (
        <div className="space-y-5">
          <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
            <Card>
              <p className="text-[15px] text-muted">{PERIOD_WORD[period]} your stores have sold</p>
              <p className="mt-1 break-words text-[clamp(30px,3.4vw,44px)] font-bold leading-none tracking-tight tabular-nums">{formatMoney(data.totalSales)}</p>
              <p className={`mt-2 text-sm ${up ? 'text-success' : 'text-danger'}`}>
                That's {formatMoney(Math.abs(data.deltaAmount))} {up ? 'more' : 'less'} than the previous {period === 'today' ? 'day' : period} ({data.comparePrevious.deltaPct >= 0 ? '+' : ''}
                {data.comparePrevious.deltaPct}%)
              </p>
              <div className="mt-5">
                <AreaLineChart data={data.salesSeries.map((s) => ({ label: dayjs(s.date).format(period === 'month' ? 'D MMM' : 'ddd D'), value: s.total }))} height={230} />
              </div>
            </Card>
            <div className="grid grid-cols-2 gap-4">
              <KpiStat label="Average sale value" value={formatMoney(data.avgSaleValue)} />
              <KpiStat label="Average items per sale" value={fmtQty(data.avgItemsPerSale)} />
              <KpiStat label="Transactions" value={data.transactions.toLocaleString()} />
              <KpiStat label="Gross profit" value={formatMoney(data.grossProfit)} delta={data.totalSales ? `${((data.grossProfit / data.totalSales) * 100).toFixed(1)}% margin` : undefined} />
              <div className="col-span-2 min-w-0 rounded-panel bg-card p-5">
                <div className="flex items-center justify-between">
                  <p className="text-[13px] text-muted">Sales target</p>
                  <Link to="/setup" className="text-[12px] font-medium text-accent">
                    {data.targets.target ? 'Change target' : 'Set a target'}
                  </Link>
                </div>
                {data.targets.target ? (
                  <>
                    <p className="mt-2 text-[28px] font-semibold tabular-nums">{data.targets.pct.toFixed(0)}%</p>
                    <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-ink/10">
                      <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, data.targets.pct)}%` }} />
                    </div>
                    <p className="mt-2 text-[13px] text-muted">
                      {formatMoney(data.targets.achieved)} of {formatMoney(data.targets.target)}
                    </p>
                  </>
                ) : (
                  <p className="mt-2 text-sm text-muted">No target set for {settings?.shop.name ?? 'the shop'} yet.</p>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-5 md:grid-cols-2 2xl:grid-cols-4">
            <Card title="Low stock" actions={<Link to="/inventory" className="whitespace-nowrap text-label font-semibold text-accent hover:underline">View stock</Link>}>
              {data.lowStock.length === 0 ? (
                <p className="text-sm text-muted">Everything is above its reorder level.</p>
              ) : (
                data.lowStock.slice(0, 5).map((p) => (
                  <div key={p.id} className="flex justify-between border-b border-line/60 py-1.5 text-sm last:border-0">
                    <span className="truncate pr-2">{p.name}</span>
                    <span className={p.qty <= 0 ? 'font-medium text-danger' : 'text-warning'}>{fmtQty(p.qty)}</span>
                  </div>
                ))
              )}
            </Card>
            <Card title="Expiring soon" actions={<Link to="/inventory" className="whitespace-nowrap text-label font-semibold text-accent hover:underline">View</Link>}>
              {data.expiringSoon.length === 0 ? (
                <p className="text-sm text-muted">Nothing expiring soon.</p>
              ) : (
                data.expiringSoon.slice(0, 5).map((b) => (
                  <div key={b.id} className="flex justify-between border-b border-line/60 py-1.5 text-sm last:border-0">
                    <span className="truncate pr-2">{b.name}</span>
                    {b.expiryDate.slice(0, 10) < dayjs().format('YYYY-MM-DD') ? (
                      <span className="shrink-0 font-medium text-danger">Expired {fmtDay(b.expiryDate)}</span>
                    ) : (
                      <span className="shrink-0 text-warning">{fmtDay(b.expiryDate)}</span>
                    )}
                  </div>
                ))
              )}
            </Card>
            <Card title="Credit outstanding" actions={<Link to="/credit" className="whitespace-nowrap text-label font-semibold text-accent hover:underline">View credit book</Link>}>
              <p className="break-words text-[clamp(22px,2vw,28px)] font-semibold tabular-nums">{formatMoney(data.credit.outstanding)}</p>
              <p className="mt-1 text-sm">
                {data.credit.overdueCount > 0 ? (
                  <Badge tone="red">
                    {data.credit.overdueCount} overdue · {formatMoney(data.credit.overdueAmount)}
                  </Badge>
                ) : (
                  <span className="text-success">No overdue accounts</span>
                )}
              </p>
            </Card>
            <Card title={`Top selling — ${PERIOD_WORD[period].toLowerCase()}`}>
              {data.topProducts.slice(0, 5).map((p, i) => (
                <div key={p.productId} className="flex justify-between border-b border-line/60 py-1.5 text-sm last:border-0">
                  <span className="truncate pr-2">
                    <span className="mr-2 text-muted">{i + 1}</span>
                    {p.name}
                  </span>
                  <span className="shrink-0 tabular-nums">{formatMoney(p.revenue)}</span>
                </div>
              ))}
              {data.topProducts.length === 0 && <p className="text-sm text-muted">No sales yet.</p>}
            </Card>
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="Transfer" subtitle="Stock waiting to be received" actions={<Link to="/inventory" className="whitespace-nowrap text-label font-semibold text-accent hover:underline">View transfer</Link>}>
              {data.pendingTransfers.length === 0 ? (
                <p className="text-sm text-muted">No transfers on the way.</p>
              ) : (
                data.pendingTransfers.map((t) => (
                  <div key={t.id} className="flex justify-between py-1.5 text-sm">
                    <span>{t.transferNo}</span>
                    <span className="text-muted">{fmtDay(t.dispatchedAt)}</span>
                  </div>
                ))
              )}
            </Card>
            <Card title="Purchase orders" subtitle="Ordered or dispatched, not yet received" actions={<Link to="/purchases" className="whitespace-nowrap text-label font-semibold text-accent hover:underline">View dispatched orders</Link>}>
              {data.dispatchedPOs.length === 0 ? (
                <p className="text-sm text-muted">No open purchase orders.</p>
              ) : (
                data.dispatchedPOs.slice(0, 5).map((p) => (
                  <div key={p.id} className="flex items-center justify-between border-b border-line/60 py-1.5 text-sm last:border-0">
                    <span>{p.poNo}</span>
                    <Badge tone={p.status === 'dispatched' ? 'lime' : 'olive'}>{p.status.replace('_', ' ')}</Badge>
                    <span className="tabular-nums">{formatMoney(p.total)}</span>
                  </div>
                ))
              )}
            </Card>
          </div>
        </div>
      )}
    </Page>
  );
}

function CashierHome() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const session = useCurrentSession();
  const report = useQuery({ queryKey: ['x-report', session.data?.id], queryFn: () => sessionsApi.xReport(session.data!.id), enabled: !!session.data, refetchInterval: 30_000 });
  const mine = report.data?.perCashier.find((c) => c.userId === user?.id);
  return (
    <Page>
      <PageHeader
        title={`Hi ${user?.name.split(' ')[0] ?? ''}`}
        subtitle={session.data ? 'Your shift so far' : 'The register is closed'}
        actions={
          <Button size="lg" icon={<ShoppingCart className="h-5 w-5" />} onClick={() => navigate('/sell')}>
            Go to Sell <ArrowRight className="h-4 w-4" />
          </Button>
        }
      />
      {!session.data ? (
        <EmptyState title="No open shift" description="Open the register from the Sell screen." />
      ) : (
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <KpiStat label="My sales" value={formatMoney(mine?.total ?? 0)} delta={`${mine?.count ?? 0} receipts`} />
          <KpiStat label="Shift sales (all)" value={formatMoney(report.data?.sales.total ?? 0)} />
          <KpiStat label="Items sold" value={fmtQty(report.data?.sales.itemsSold ?? 0)} />
          <KpiStat label="Credit given" value={formatMoney(report.data?.creditSales ?? 0)} />
        </div>
      )}
    </Page>
  );
}
