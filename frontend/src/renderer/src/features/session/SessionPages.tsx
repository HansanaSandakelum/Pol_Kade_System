import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpFromLine, Landmark, Printer } from 'lucide-react';
import { Page } from '@renderer/components/layout/AppShell';
import { Button, Card, EmptyState, Field, Input, KpiStat, Modal, MoneyInput, PageHeader, SegmentedControl, Spinner } from '@renderer/components/ui';
import { sessionsApi } from '@renderer/api/sessions';
import { ApiError, errorMessage } from '@renderer/api/client';
import { syncApi } from '@renderer/api/sync';
import { useCurrentSession, useSettingsData } from '@renderer/hooks/useAppData';
import { useAuthStore, useCan } from '@renderer/stores/authStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { toast } from '@renderer/stores/toastStore';
import { formatMoney } from '@renderer/lib/money';
import { fmtDateTime } from '@renderer/lib/format';
import type { SessionReport } from '@renderer/types/api';
import { DenominationCounter, denomTotalCents } from './DenominationCounter';
import { sessionReportHtml } from '../receipts/templates';
import { openDrawer, printReceiptHtml } from '../receipts/print';

/** Shown in place of the Sell screen when no session is open. */
export function OpenRegisterPanel() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const can = useCan('session.open_close');
  const register = useAuthStore((s) => s.register);
  const [mode, setMode] = useState<'count' | 'amount'>('count');
  const [denoms, setDenoms] = useState<Record<string, number>>({});
  const [amount, setAmount] = useState<number | null>(0);
  const total = mode === 'count' ? denomTotalCents(denoms) : (amount ?? 0);
  const open = useMutation({
    mutationFn: () => sessionsApi.open(total, mode === 'count' ? denoms : null),
    onSuccess: () => {
      toast.success('Register opened', `Opening float ${formatMoney(total)}`);
      void qc.invalidateQueries({ queryKey: ['session'] });
    },
    onError: (e) => toast.error('Could not open the register', errorMessage(e)),
  });

  if (!register) return <EmptyState title="This PC is not linked to a register" description="Set the register code in Setup → Connection." />;
  if (!can) return <EmptyState icon={<Landmark className="h-6 w-6" />} title={t('session.noSession')} description="Ask a manager to open the register." />;

  return (
    <Page className="max-w-3xl">
      <PageHeader title={t('session.openTitle')} subtitle={`${register.name} (${register.code}) — ${t('session.openHint')}`} />
      <Card
        actions={
          <SegmentedControl
            value={mode}
            onChange={setMode}
            items={[
              { value: 'count', label: 'Count notes' },
              { value: 'amount', label: 'Enter amount' },
            ]}
          />
        }
        title={t('session.openingFloat')}
      >
        {mode === 'count' ? (
          <DenominationCounter value={denoms} onChange={setDenoms} />
        ) : (
          <div className="max-w-xs">
            <MoneyInput value={amount} onChange={setAmount} autoFocus onEnter={() => open.mutate()} />
          </div>
        )}
        <div className="mt-6 flex items-center justify-between border-t border-line pt-4">
          <div>
            <p className="text-label text-muted">{t('session.openingFloat')}</p>
            <p className="text-[28px] font-semibold tabular-nums">{formatMoney(total)}</p>
          </div>
          <Button size="lg" loading={open.isPending} onClick={() => open.mutate()} icon={<Landmark className="h-5 w-5" />}>
            {t('session.open')}
          </Button>
        </div>
      </Card>
    </Page>
  );
}

export function CashMovementDialog({ open, onClose, sessionId, defaultType = 'in' }: { open: boolean; onClose: () => void; sessionId: string; defaultType?: 'in' | 'out' }) {
  const qc = useQueryClient();
  const [type, setType] = useState<'in' | 'out'>(defaultType);
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => sessionsApi.cashMovement(sessionId, { type, amount: amount!, reason }),
    onSuccess: () => {
      toast.success(type === 'in' ? 'Cash in recorded' : 'Cash out recorded', formatMoney(amount));
      void openDrawer();
      void qc.invalidateQueries({ queryKey: ['session'] });
      setAmount(null);
      setReason('');
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Cash in / cash out"
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!amount || amount <= 0 || reason.trim().length < 2} loading={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <SegmentedControl
        size="lg"
        value={type}
        onChange={setType}
        items={[
          { value: 'in', label: 'Cash in' },
          { value: 'out', label: 'Cash out' },
        ]}
      />
      <div className="mt-4 space-y-4">
        <Field label="Amount">
          <MoneyInput value={amount} onChange={setAmount} autoFocus />
        </Field>
        <Field label="Reason">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={type === 'in' ? 'e.g. Change from bank' : 'e.g. Paid delivery'} />
        </Field>
        {type === 'out' && <p className="text-xs text-muted">Cash out needs the "cash out" permission or a manager PIN.</p>}
      </div>
    </Modal>
  );
}

export function ReportSummary({ r }: { r: SessionReport }) {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <KpiStat label="Sales" value={formatMoney(r.sales.total)} delta={`${r.sales.count} receipts · ${r.sales.itemsSold} items`} />
        <KpiStat label="Credit sales" value={formatMoney(r.creditSales)} />
        <KpiStat label="Returns" value={formatMoney(r.returns.amount)} delta={`${r.returns.count} returns · ${r.voids.count} voids`} />
        <KpiStat label="Expected cash" value={formatMoney(r.cash.expected)} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Payments">
          <Lines rows={r.payments.map((p) => [`${p.method} (${p.count})`, formatMoney(p.amount)])} empty="No payments" />
          <p className="mt-4 text-label text-muted">Credit collections</p>
          <Lines rows={r.creditCollections.map((c) => [`${c.method} (${c.count})`, formatMoney(c.amount)])} empty="None" />
        </Card>
        <Card title="Cash drawer">
          <Lines
            rows={[
              ['Opening float', formatMoney(r.cash.openingFloat)],
              ['+ Cash sales (tendered)', formatMoney(r.cash.cashSalePayments)],
              ['− Change given', formatMoney(r.cash.changeGiven)],
              ['+ Credit collections', formatMoney(r.cash.cashCreditCollections)],
              ['+ Cash in', formatMoney(r.cash.cashIn)],
              ['− Cash out', formatMoney(r.cash.cashOut)],
              ['− Refunds', formatMoney(r.cash.cashRefunds)],
              ['− Expenses', formatMoney(r.cash.cashExpenses)],
              ['Expected cash', formatMoney(r.cash.expected)],
            ]}
          />
        </Card>
        <Card title="Discounts & tax">
          <Lines
            rows={[
              ['Manual discounts', formatMoney(r.sales.manualDiscounts)],
              ['Promotions', formatMoney(r.sales.promoDiscounts)],
              ['Tax', formatMoney(r.sales.tax)],
              ['Rounding', formatMoney(r.sales.rounding)],
              ['Receipts', `${r.sales.firstReceiptNo ?? '—'} … ${r.sales.lastReceiptNo ?? '—'}`],
            ]}
          />
        </Card>
        <Card title="Per cashier">
          <Lines rows={r.perCashier.map((c) => [`${c.name} (${c.count})`, formatMoney(c.total)])} empty="No sales" />
        </Card>
      </div>
    </div>
  );
}

function Lines({ rows, empty }: { rows: [string, string][]; empty?: string }) {
  if (!rows.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <dl className="divide-y divide-line/70 text-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="flex justify-between py-1.5">
          <dt className="capitalize text-muted">{k.replace('_', ' ')}</dt>
          <dd className="font-medium tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function XReportPage() {
  const session = useCurrentSession();
  const settings = useSettingsData();
  const width = useConfigStore((s) => s.config.receiptWidthMm);
  const [cash, setCash] = useState<'in' | 'out' | null>(null);
  const report = useQuery({ queryKey: ['x-report', session.data?.id], queryFn: () => sessionsApi.xReport(session.data!.id), enabled: !!session.data, refetchInterval: 30_000 });
  if (session.isLoading) return <Spinner />;
  if (!session.data) return <EmptyState title="The register is closed" description="Open the register from the Sell screen." />;
  return (
    <Page>
      <PageHeader
        title="X-report"
        subtitle={`Shift opened ${fmtDateTime(session.data.openedAt)} — live totals, the register stays open`}
        actions={
          <>
            <Button variant="secondary" icon={<ArrowDownToLine className="h-4 w-4" />} onClick={() => setCash('in')}>
              Cash in
            </Button>
            <Button variant="secondary" icon={<ArrowUpFromLine className="h-4 w-4" />} onClick={() => setCash('out')}>
              Cash out
            </Button>
            <Button icon={<Printer className="h-4 w-4" />} disabled={!report.data || !settings} onClick={() => void printReceiptHtml(sessionReportHtml(report.data!, settings!, width, 'X'))}>
              Print X-report
            </Button>
          </>
        }
      />
      {report.data ? <ReportSummary r={report.data} /> : <Spinner />}
      {cash && <CashMovementDialog open onClose={() => setCash(null)} sessionId={session.data.id} defaultType={cash} />}
    </Page>
  );
}

/**
 * Day-end sync after the register is closed (when this PC is connected to a cloud): tells the cashier
 * whether today's data reached the cloud, or that it will be sent automatically when the internet is back.
 * The backend also starts this sync on its own, so nothing is lost if the app is closed meanwhile.
 */
async function sendDayToCloud() {
  try {
    const status = await syncApi.status();
    if (!status.paired) return;
    toast.info("Sending today's data to the cloud…");
    const r = await syncApi.now();
    if (r.done) toast.success("All of today's data is in the cloud");
    else toast.info('Still uploading to the cloud', `${r.remaining.toLocaleString()} changes left — it continues in the background.`);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'CLOUD_UNREACHABLE') {
      toast.warning('No internet right now', "Today's data is safe on this PC and is sent to the cloud automatically when the internet is back.");
    } else {
      toast.warning('Cloud sync did not finish', `${errorMessage(e)} Check Setup → Cloud sync.`);
    }
  }
}

export function CloseRegisterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const session = useCurrentSession();
  const settings = useSettingsData();
  const width = useConfigStore((s) => s.config.receiptWidthMm);
  const [denoms, setDenoms] = useState<Record<string, number>>({});
  const [note, setNote] = useState('');
  const report = useQuery({ queryKey: ['x-report', session.data?.id], queryFn: () => sessionsApi.xReport(session.data!.id), enabled: !!session.data });
  const counted = denomTotalCents(denoms);
  const close = useMutation({
    mutationFn: () => sessionsApi.close(session.data!.id, counted, denoms, note || undefined),
    onSuccess: (r) => {
      toast.success('Register closed', `Variance ${formatMoney(r.zReport.cash.variance)}`);
      if (settings) void printReceiptHtml(sessionReportHtml(r.zReport, settings, width, 'Z'));
      void qc.invalidateQueries({ queryKey: ['session'] });
      navigate('/');
      void sendDayToCloud().finally(() => void qc.invalidateQueries({ queryKey: ['sync'] }));
    },
    onError: (e) => toast.error('Register not closed', errorMessage(e)),
  });

  if (session.isLoading) return <Spinner />;
  if (!session.data) return <EmptyState title="The register is already closed" />;
  const expected = report.data?.cash.expected ?? 0;
  const variance = counted - expected;
  return (
    <Page>
      <PageHeader title={t('session.closeTitle')} subtitle={`Shift opened ${fmtDateTime(session.data.openedAt)}. Count the drawer, then close.`} />
      <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
        <Card title="Count the cash">
          <DenominationCounter value={denoms} onChange={setDenoms} />
        </Card>
        <div className="space-y-4">
          <KpiStat label={t('session.expected')} value={formatMoney(expected)} />
          <KpiStat label={t('session.counted')} value={formatMoney(counted)} />
          <KpiStat
            label={t('session.variance')}
            value={formatMoney(variance, { sign: true })}
            tone={variance === 0 ? 'neutral' : variance < 0 ? 'down' : 'up'}
            delta={Math.abs(variance) > (settings?.cashVarianceAlertCents ?? 50000) ? 'Above the alert limit — a manager must approve' : variance === 0 ? 'Drawer balances' : undefined}
          />
          <Field label="Note">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
          </Field>
          <Button size="lg" className="w-full" loading={close.isPending} onClick={() => close.mutate()} icon={<Printer className="h-5 w-5" />}>
            {t('session.close')}
          </Button>
        </div>
      </div>
      {report.data && (
        <div className="mt-6">
          <ReportSummary r={report.data} />
        </div>
      )}
    </Page>
  );
}
