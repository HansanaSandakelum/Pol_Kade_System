import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowDown, ArrowUp, CloudDownload, CloudOff, CloudUpload, Database, Download, HardDrive, Plus, Printer, RefreshCw, RotateCcw, Upload } from 'lucide-react';
import { Page } from '@renderer/components/layout/AppShell';
import { Badge, Button, Card, Checkbox, ConfirmDialog, DataTable, Field, Input, KpiStat, Modal, MoneyInput, NumberInput, PageHeader, SegmentedControl, Select, Spinner, StatusPill, Switch, Textarea, type ColumnDef } from '@renderer/components/ui';
import { authApi } from '@renderer/api/auth';
import { backupApi, settingsApi, usersApi } from '@renderer/api/backoffice';
import { outletsApi, registersApi } from '@renderer/api/catalog';
import { ApiError, errorMessage, getBackendUrl, setBaseUrl } from '@renderer/api/client';
import { useConnectionStore } from '@renderer/stores/connectionStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { useUiStore, type Theme } from '@renderer/stores/uiStore';
import { useCan } from '@renderer/stores/authStore';
import { toast } from '@renderer/stores/toastStore';
import { useSettingsData, useSyncStatus } from '@renderer/hooks/useAppData';
import { syncApi } from '@renderer/api/sync';
import { describeSync, type SyncTone } from '@renderer/lib/sync';
import { cn } from '@renderer/lib/cn';
import { formatMoney } from '@renderer/lib/money';
import { fmtDateTime, fromNow } from '@renderer/lib/format';
import { PERMISSION_GROUPS } from '@renderer/lib/permissions';
import { HIDDEN_METHODS, SOON_METHODS } from '@renderer/lib/payments';
import type { PaymentMethod, Role, Settings, User } from '@renderer/types/api';
import { ResetDataSection } from './ResetDataSection';
import { printReceiptHtml, openDrawer, saveFile } from '../receipts/print';
import i18n from '@renderer/i18n';
import { DEFAULT_CONFIG, type PrinterInfo } from '@shared/types/ipc';

type Section = 'shop' | 'users' | 'tax' | 'payments' | 'receipt' | 'hardware' | 'credit' | 'stock' | 'backup' | 'cloud' | 'connection' | 'language' | 'outlets' | 'reset' | 'about';

export function SetupPage() {
  const canSettings = useCan('settings.manage');
  const canUsers = useCan('users.manage');
  const canBackup = useCan('backup.manage');
  const canReset = useCan('data.reset');
  const sections: { key: Section; label: string; show: boolean }[] = [
    { key: 'shop', label: 'Shop profile', show: canSettings },
    { key: 'users', label: 'Users & roles', show: canUsers },
    { key: 'tax', label: 'Taxes & rounding', show: canSettings },
    { key: 'payments', label: 'Payment methods', show: canSettings },
    { key: 'receipt', label: 'Receipt', show: canSettings },
    { key: 'hardware', label: 'Hardware', show: true },
    { key: 'credit', label: 'Credit & loyalty', show: canSettings },
    { key: 'stock', label: 'Stock, discounts & security', show: canSettings },
    { key: 'backup', label: 'Backup & restore', show: canBackup },
    { key: 'cloud', label: 'Cloud sync', show: canSettings },
    { key: 'connection', label: 'Connection', show: true },
    { key: 'language', label: 'Appearance & language', show: true },
    { key: 'outlets', label: 'Outlets & registers', show: canSettings },
    { key: 'reset', label: 'Reset data', show: canReset },
    { key: 'about', label: 'About', show: true },
  ];
  const visible = sections.filter((s) => s.show);
  // /setup?section=cloud opens a section directly (e.g. from the sidebar cloud indicator).
  const [params] = useSearchParams();
  const wanted = params.get('section') as Section | null;
  const pick = (k: Section | null) => (k && visible.some((v) => v.key === k) ? k : visible[0].key);
  const [sec, setSec] = useState<Section>(() => pick(wanted));
  useEffect(() => {
    if (wanted) setSec(pick(wanted));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  return (
    <Page>
      <PageHeader title="Setup" />
      <div className="grid grid-cols-[220px_1fr] gap-6">
        <nav className="space-y-0.5">
          {visible.map((s) => (
            <button key={s.key} onClick={() => setSec(s.key)} className={cn('block w-full rounded-xl px-3 py-2.5 text-left text-sm', sec === s.key ? 'bg-accent font-semibold text-accent-ink' : 'text-ink hover:bg-ink/[0.06]')}>
              {s.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 max-w-4xl">
          {sec === 'shop' && <ShopSection />}
          {sec === 'users' && <UsersSection />}
          {sec === 'tax' && <TaxSection />}
          {sec === 'payments' && <PaymentsSection />}
          {sec === 'receipt' && <ReceiptSection />}
          {sec === 'hardware' && <HardwareSection />}
          {sec === 'credit' && <CreditSection />}
          {sec === 'stock' && <StockSection />}
          {sec === 'backup' && <BackupSection />}
          {sec === 'cloud' && <CloudSyncSection />}
          {sec === 'connection' && <ConnectionSection />}
          {sec === 'language' && <LanguageSection />}
          {sec === 'outlets' && <OutletsSection />}
          {sec === 'reset' && <ResetDataSection />}
          {sec === 'about' && <AboutSection />}
        </div>
      </div>
    </Page>
  );
}

/** Edit a copy of server settings and PATCH the changed slice. */
function useSettingsForm() {
  const qc = useQueryClient();
  const settings = useSettingsData();
  const [draft, setDraft] = useState<Settings | null>(null);
  useEffect(() => {
    if (settings) setDraft(structuredClone(settings));
  }, [settings]);
  const save = useMutation({
    mutationFn: (keys: (keyof Settings)[]) => settingsApi.update(Object.fromEntries(keys.map((k) => [k, draft![k]]))),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s);
      toast.success('Settings saved');
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  const set = <K extends keyof Settings>(k: K, patch: Partial<Settings[K]>) => setDraft((d) => (d ? { ...d, [k]: { ...(d[k] as object), ...patch } } : d));
  return { draft, set, setDraft, save };
}

function Section({ title, subtitle, children, onSave, saving }: { title: string; subtitle?: string; children: ReactNode; onSave?: () => void; saving?: boolean }) {
  return (
    <Card title={title} subtitle={subtitle} actions={onSave && <Button size="sm" loading={saving} onClick={onSave}>Save</Button>}>
      <div className="space-y-4 pt-2">{children}</div>
    </Card>
  );
}

function ShopSection() {
  const { draft, set, save } = useSettingsForm();
  if (!draft) return <Spinner />;
  const s = draft.shop;
  return (
    <div className="space-y-5">
      <Section title="Shop profile" subtitle="Printed on receipts and reports." onSave={() => save.mutate(['shop', 'targets'])} saving={save.isPending}>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Shop name"><Input value={s.name} onChange={(e) => set('shop', { name: e.target.value })} /></Field>
          <Field label="Phone"><Input value={s.phone} onChange={(e) => set('shop', { phone: e.target.value })} /></Field>
          <Field label="Address" className="col-span-2"><Input value={s.address} onChange={(e) => set('shop', { address: e.target.value })} /></Field>
          <Field label="Business registration / VAT no."><Input value={s.regNo} onChange={(e) => set('shop', { regNo: e.target.value })} /></Field>
          <Field label="Receipt footer"><Input value={s.receiptFooter} onChange={(e) => set('shop', { receiptFooter: e.target.value })} /></Field>
          <Field label="Daily sales target"><MoneyInput value={draft.targets.dailySales} onChange={(v) => set('targets', { dailySales: v ?? 0 })} /></Field>
          <Field label="Monthly sales target"><MoneyInput value={draft.targets.monthlySales} onChange={(v) => set('targets', { monthlySales: v ?? 0 })} /></Field>
        </div>
      </Section>
    </div>
  );
}

function TaxSection() {
  const { draft, set, save } = useSettingsForm();
  if (!draft) return <Spinner />;
  return (
    <Section title="Taxes & rounding" subtitle="Tax rates per product are set with tax classes (Catalog → Tax classes)." onSave={() => save.mutate(['tax', 'rounding'])} saving={save.isPending}>
      <Switch checked={draft.tax.enabled} onChange={(v) => set('tax', { enabled: v })} label="Charge tax (VAT) — when off, tax lines are hidden on screens and receipts" />
      <Switch checked={draft.tax.pricesIncludeTax} disabled={!draft.tax.enabled} onChange={(v) => set('tax', { pricesIncludeTax: v })} label="Selling prices already include tax" />
      <hr className="border-line" />
      <Switch checked={draft.rounding.enabled} onChange={(v) => set('rounding', { enabled: v })} label="Round bill totals (shown as a Rounding line)" />
      <div className="grid grid-cols-2 gap-4">
        <Field label="Round to nearest">
          <Select value={String(draft.rounding.nearestCents)} disabled={!draft.rounding.enabled} onChange={(e) => set('rounding', { nearestCents: Number(e.target.value) })}>
            <option value="100">Rs. 1</option>
            <option value="500">Rs. 5</option>
            <option value="1000">Rs. 10</option>
          </Select>
        </Field>
        <div className="flex items-end pb-2">
          <Checkbox checked={draft.rounding.cashOnly} disabled={!draft.rounding.enabled} onChange={(v) => set('rounding', { cashOnly: v })} label="Only when paying with cash" />
        </div>
      </div>
    </Section>
  );
}

const PM_LABEL: Record<PaymentMethod, string> = { cash: 'Cash', card: 'Card', credit: 'Credit (On Account)', qr: 'QR / LankaQR', bank: 'Bank transfer', gift_card: 'Gift card / voucher', store_credit: 'Store credit', loyalty: 'Loyalty points' };

function PaymentsSection() {
  const { draft, setDraft, save } = useSettingsForm();
  if (!draft) return <Spinner />;
  const list = draft.paymentMethods;
  const update = (next: Settings['paymentMethods']) => setDraft({ ...draft, paymentMethods: next });
  const move = (i: number, d: -1 | 1) => {
    const n = [...list];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    update(n);
  };
  return (
    <Section title="Payment methods" subtitle="Shown on the payment screen in this order." onSave={() => save.mutate(['paymentMethods'])} saving={save.isPending}>
      <div className="divide-y divide-line rounded-xl border border-line">
        {list.map((m, i) =>
          HIDDEN_METHODS.includes(m.method) ? null : SOON_METHODS.includes(m.method) ? (
            <div key={m.method} className="flex items-center gap-4 px-4 py-2.5 opacity-60">
              <div className="w-3.5" />
              <span className="flex-1 text-sm font-medium">{PM_LABEL[m.method]}</span>
              <Badge>Coming soon</Badge>
            </div>
          ) : (
            <div key={m.method} className="flex items-center gap-4 px-4 py-2.5">
              <div className="flex flex-col">
                <button disabled={i === 0} onClick={() => move(i, -1)} className="text-muted disabled:opacity-20" aria-label="Move up"><ArrowUp className="h-3.5 w-3.5" /></button>
                <button disabled={i === list.length - 1} onClick={() => move(i, 1)} className="text-muted disabled:opacity-20" aria-label="Move down"><ArrowDown className="h-3.5 w-3.5" /></button>
              </div>
              <span className="flex-1 text-sm font-medium">{PM_LABEL[m.method]}</span>
              <Checkbox checked={m.opensDrawer} onChange={(v) => update(list.map((x) => (x.method === m.method ? { ...x, opensDrawer: v } : x)))} label="Opens drawer" />
              <Switch checked={m.enabled} onChange={(v) => update(list.map((x) => (x.method === m.method ? { ...x, enabled: v } : x)))} />
            </div>
          ),
        )}
      </div>
    </Section>
  );
}

function ReceiptSection() {
  const { draft, set, save } = useSettingsForm();
  const cfg = useConfigStore();
  if (!draft) return <Spinner />;
  return (
    <Section title="Receipt" onSave={() => save.mutate(['receipt', 'shop'])} saving={save.isPending}>
      <Field label="Paper width (this PC)">
        <Select value={String(cfg.config.receiptWidthMm)} onChange={(e) => void cfg.set('receiptWidthMm', Number(e.target.value) as 58 | 80)}>
          <option value="80">80 mm</option>
          <option value="58">58 mm</option>
        </Select>
      </Field>
      <Checkbox checked={draft.receipt.showBarcode} onChange={(v) => set('receipt', { showBarcode: v })} label="Print a barcode of the receipt number (for returns)" />
      <Checkbox checked={draft.receipt.showSavings} onChange={(v) => set('receipt', { showSavings: v })} label="Show 'You saved' line" />
      <Checkbox checked={draft.receipt.printCreditSlip} onChange={(v) => set('receipt', { printCreditSlip: v })} label="Print a credit slip (customer + shop copy) for credit sales" />
      <Checkbox checked={draft.receipt.requireSignature} onChange={(v) => set('receipt', { requireSignature: v })} label="Signature line on credit slips" />
      <Field label="Footer message">
        <Textarea value={draft.shop.receiptFooter} onChange={(e) => set('shop', { receiptFooter: e.target.value })} />
      </Field>
    </Section>
  );
}

function HardwareSection() {
  const canSettings = useCan('settings.manage');
  const cfg = useConfigStore();
  const settings = useSettingsData();
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [displays, setDisplays] = useState<{ id: number; label: string }[]>([]);
  const { draft, set, save } = useSettingsForm();
  useEffect(() => {
    void window.pos?.printer.list().then(setPrinters);
    void window.pos?.app.displays().then(setDisplays);
  }, []);
  const c = cfg.config;
  const testPrint = () =>
    void printReceiptHtml(
      `<!doctype html><html><body style="font-family:Arial;width:${c.receiptWidthMm === 58 ? 48 : 72}mm;margin:0 auto;text-align:center"><h3>${settings?.shop.name ?? 'GrocerEase'}</h3><p>Test print OK</p><p>${new Date().toLocaleString()}</p><p>────────────</p></body></html>`,
    );
  return (
    <div className="space-y-5">
      <Section title="Printers (this PC)">
        {!window.pos && <p className="text-sm text-warning">Printer selection is only available in the desktop app.</p>}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Receipt printer">
            <Select value={c.receiptPrinter} onChange={(e) => void cfg.set('receiptPrinter', e.target.value)}>
              <option value="">Windows default printer</option>
              {printers.map((p) => <option key={p.name} value={p.name}>{p.displayName}{p.isDefault ? ' (default)' : ''}</option>)}
            </Select>
          </Field>
          <Field label="Label printer">
            <Select value={c.labelPrinter} onChange={(e) => void cfg.set('labelPrinter', e.target.value)}>
              <option value="">Ask when printing</option>
              {printers.map((p) => <option key={p.name} value={p.name}>{p.displayName}</option>)}
            </Select>
          </Field>
        </div>
        <Checkbox checked={c.openDrawerOnCash} onChange={(v) => void cfg.set('openDrawerOnCash', v)} label="Open the cash drawer after cash payments" />
        <div className="flex gap-2">
          <Button variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={testPrint}>Test print</Button>
          <Button variant="secondary" onClick={() => void openDrawer().then(() => toast.info('Drawer pulse sent'))} disabled={!c.receiptPrinter}>Test cash drawer</Button>
        </div>
      </Section>
      <Section title="Customer display (this PC)">
        <Switch checked={c.customerDisplay} onChange={(v) => void cfg.set('customerDisplay', v).then(() => (v ? window.pos?.display.open() : window.pos?.display.close()))} label="Show a customer-facing screen" />
        <Field label="Monitor">
          <Select value={String(c.customerDisplayMonitor)} onChange={(e) => void cfg.set('customerDisplayMonitor', Number(e.target.value))}>
            {displays.length === 0 && <option value={String(c.customerDisplayMonitor)}>Second screen (not connected)</option>}
            {displays.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </Select>
        </Field>
      </Section>
      {draft && canSettings && (
        <Section title="Scale barcodes (shop-wide)" subtitle="EAN-13 labels printed by the weighing scale. Positions are counted from 0." onSave={() => save.mutate(['scaleBarcode'])} saving={save.isPending}>
          <Switch checked={draft.scaleBarcode.enabled} onChange={(v) => set('scaleBarcode', { enabled: v })} label="Read scale barcodes" />
          <div className="grid grid-cols-3 gap-4">
            <Field label="Prefixes"><Input value={draft.scaleBarcode.prefixes.join(',')} onChange={(e) => set('scaleBarcode', { prefixes: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></Field>
            <Field label="Value type">
              <Select value={draft.scaleBarcode.valueType} onChange={(e) => set('scaleBarcode', { valueType: e.target.value as 'weight' | 'price' })}>
                <option value="weight">Weight embedded</option>
                <option value="price">Price embedded</option>
              </Select>
            </Field>
            <Field label={draft.scaleBarcode.valueType === 'weight' ? 'Weight divisor (1000 = grams→kg)' : 'Price divisor (100 = cents→Rs.)'}>
              <NumberInput value={draft.scaleBarcode.valueType === 'weight' ? draft.scaleBarcode.weightDivisor : draft.scaleBarcode.priceDivisor} onChange={(v) => set('scaleBarcode', draft.scaleBarcode.valueType === 'weight' ? { weightDivisor: v ?? 1000 } : { priceDivisor: v ?? 100 })} />
            </Field>
            <Field label="PLU start"><NumberInput value={draft.scaleBarcode.pluStart} onChange={(v) => set('scaleBarcode', { pluStart: v ?? 2 })} /></Field>
            <Field label="PLU length"><NumberInput value={draft.scaleBarcode.pluLength} onChange={(v) => set('scaleBarcode', { pluLength: v ?? 5 })} /></Field>
            <Field label="Value start / length">
              <div className="flex gap-2">
                <NumberInput value={draft.scaleBarcode.valueStart} onChange={(v) => set('scaleBarcode', { valueStart: v ?? 7 })} />
                <NumberInput value={draft.scaleBarcode.valueLength} onChange={(v) => set('scaleBarcode', { valueLength: v ?? 5 })} />
              </div>
            </Field>
          </div>
          <p className="text-xs text-muted">Default layout 2PPPPPVVVVVC: prefix 20–29, PLU at 2–6, value at 7–11, check digit.</p>
        </Section>
      )}
    </div>
  );
}

function CreditSection() {
  const { draft, set, save } = useSettingsForm();
  if (!draft) return <Spinner />;
  const c = draft.credit;
  return (
    <div className="space-y-5">
      <Section title="Credit rules" onSave={() => save.mutate(['credit'])} saving={save.isPending}>
        <Switch checked={c.enabled} onChange={(v) => set('credit', { enabled: v })} label="Allow credit sales" />
        <div className="grid grid-cols-3 gap-4">
          <Field label="Default credit limit"><MoneyInput value={c.defaultLimit} onChange={(v) => set('credit', { defaultLimit: v ?? 0 })} /></Field>
          <Field label="Payment term (days)"><NumberInput value={c.termDays} min={0} onChange={(v) => set('credit', { termDays: v ?? 14 })} /></Field>
          <Field label="'Due soon' warning (days)"><NumberInput value={c.dueSoonDays} min={0} onChange={(v) => set('credit', { dueSoonDays: v ?? 3 })} /></Field>
          <Field label="Grace days before blocking"><NumberInput value={c.overdueGraceDays} min={0} onChange={(v) => set('credit', { overdueGraceDays: v ?? 0 })} /></Field>
        </div>
        <Checkbox checked={c.blockWhenOverdue} onChange={(v) => set('credit', { blockWhenOverdue: v })} label="Block new credit when a bill is overdue (manager PIN can override)" />
        <Checkbox checked={c.requireNic} onChange={(v) => set('credit', { requireNic: v })} label="NIC is required for credit registration" />
        <Checkbox checked={c.allowAdvance} onChange={(v) => set('credit', { allowAdvance: v })} label="Accept payments larger than the balance (advance)" />
        <Field label="Reminder template" hint="Placeholders: {name} {shop} {balance} {overdue} {overdueText} {dueDate} {limit} {shopPhone}">
          <Textarea value={c.reminderTemplate} onChange={(e) => set('credit', { reminderTemplate: e.target.value })} />
        </Field>
        <p className="text-xs text-muted">Products or categories that can't be sold on credit are set on the product / category.</p>
      </Section>
      <Section title="Loyalty" onSave={() => save.mutate(['loyalty'])} saving={save.isPending}>
        <Switch checked={draft.loyalty.enabled} onChange={(v) => set('loyalty', { enabled: v })} label="Loyalty points" />
        <div className="grid grid-cols-3 gap-4">
          <Field label="Spend per point"><MoneyInput value={draft.loyalty.spendPerPoint} onChange={(v) => set('loyalty', { spendPerPoint: v ?? 10000 })} /></Field>
          <Field label="Value of 1 point"><MoneyInput value={draft.loyalty.pointValue} onChange={(v) => set('loyalty', { pointValue: v ?? 100 })} /></Field>
          <Field label="Points expire after (days)"><NumberInput value={draft.loyalty.expiryDays} onChange={(v) => set('loyalty', { expiryDays: v ?? 365 })} /></Field>
        </div>
      </Section>
    </div>
  );
}

function StockSection() {
  const { draft, set, setDraft, save } = useSettingsForm();
  if (!draft) return <Spinner />;
  return (
    <Section title="Stock, discounts & security" onSave={() => save.mutate(['stock', 'discounts', 'security', 'cashVarianceAlertCents'])} saving={save.isPending}>
      <Switch checked={draft.stock.allowNegativeStock} onChange={(v) => set('stock', { allowNegativeStock: v })} label="Allow selling items that show no stock (warns the cashier)" />
      <div className="grid grid-cols-2 gap-4">
        <Field label="'Expiring soon' window (days)"><NumberInput value={draft.stock.expiringSoonDays} onChange={(v) => set('stock', { expiringSoonDays: v ?? 30 })} /></Field>
        <Field label="Cashier discount limit (%)" hint="Above this a manager PIN is needed"><NumberInput value={draft.discounts.cashierMaxPercent} decimals={2} onChange={(v) => set('discounts', { cashierMaxPercent: v ?? 5 })} /></Field>
        <Field label="Cash difference alert at close" hint="Bigger differences need a manager"><MoneyInput value={draft.cashVarianceAlertCents} onChange={(v) => setDraft({ ...draft, cashVarianceAlertCents: v ?? 0 })} /></Field>
        <Field label="Lock screen after idle (minutes)"><NumberInput value={draft.security.idleLockMinutes} min={1} onChange={(v) => set('security', { idleLockMinutes: v ?? 5 })} /></Field>
      </div>
    </Section>
  );
}

function BackupSection() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['backups'], queryFn: backupApi.list });
  const { draft, set, save } = useSettingsForm();
  const [restore, setRestore] = useState<{ fileName?: string; upload?: { blob: Blob; name: string } } | null>(null);
  const [confirm2, setConfirm2] = useState(false);
  const run = useMutation({
    mutationFn: backupApi.run,
    onSuccess: (b) => {
      toast.success('Backup finished', b.fileName);
      void qc.invalidateQueries({ queryKey: ['backups'] });
    },
    onError: (e) => toast.error('Backup failed', errorMessage(e)),
  });
  const doRestore = useMutation({
    mutationFn: () => (restore?.upload ? backupApi.restoreUpload(restore.upload.blob, restore.upload.name) : backupApi.restoreFile(restore!.fileName!)),
    onSuccess: (r) => {
      toast.success('Restore finished', `Safety copy: ${r.preRestoreBackup}`);
      setRestore(null);
      setConfirm2(false);
      setTimeout(() => window.location.reload(), 1500);
    },
    onError: (e) => toast.error('Restore failed', errorMessage(e)),
  });
  const pickUpload = async () => {
    const f = await window.pos?.files.openFile([{ name: 'GrocerEase backup', extensions: ['dump'] }]);
    if (f) setRestore({ upload: { blob: new Blob([new Uint8Array(f.data)]), name: f.name } });
  };
  const columns: ColumnDef<{ fileName: string; sizeBytes: number; modifiedAt: string }, unknown>[] = [
    { id: 'fileName', header: 'File', cell: ({ row }) => <span className="font-mono text-[12px]">{row.original.fileName}</span> },
    { id: 'modifiedAt', header: 'Made', cell: ({ row }) => fmtDateTime(row.original.modifiedAt) },
    { id: 'size', header: 'Size', meta: { align: 'right' }, cell: ({ row }) => `${(row.original.sizeBytes / 1024 / 1024).toFixed(1)} MB` },
    {
      id: 'act',
      header: '',
      cell: ({ row }) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<Download className="h-3.5 w-3.5" />} onClick={async () => {
            try {
              const f = await backupApi.download(row.original.fileName);
              await saveFile(f.data, row.original.fileName, [{ name: 'Backup', extensions: ['dump'] }]);
            } catch (e) {
              toast.error('Download failed', errorMessage(e));
            }
          }}>Save copy</Button>
          <Button size="sm" variant="ghost" className="text-danger" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => setRestore({ fileName: row.original.fileName })}>Restore</Button>
        </div>
      ),
    },
  ];
  return (
    <div className="space-y-5">
      <Card title="Backups" subtitle={list.data?.lastSuccessAt ? `Last successful backup ${fromNow(list.data.lastSuccessAt)} (${fmtDateTime(list.data.lastSuccessAt)})` : 'No backup yet'} actions={
        <>
          <Button variant="secondary" size="sm" icon={<Upload className="h-4 w-4" />} onClick={() => void pickUpload()} disabled={!window.pos}>Restore from file…</Button>
          <Button size="sm" icon={<Database className="h-4 w-4" />} loading={run.isPending} onClick={() => run.mutate()}>Back up now</Button>
        </>
      }>
        {list.data && <p className="mb-3 text-xs text-muted">Folder on the server PC: {list.data.directory}</p>}
        <DataTable data={list.data?.files ?? []} columns={columns} loading={list.isLoading} />
        {list.data && list.data.logs.some((l) => l.status === 'failed') && (
          <p className="mt-3 text-sm text-danger">Last failure: {list.data.logs.find((l) => l.status === 'failed')?.error}</p>
        )}
      </Card>
      {draft && (
        <Section title="Automatic backups" onSave={() => save.mutate(['backup'])} saving={save.isPending}>
          <Switch checked={draft.backup.enabled} onChange={(v) => set('backup', { enabled: v })} label="Daily automatic backup" />
          <div className="grid grid-cols-3 gap-4">
            <Field label="Time (cron)" hint="0 22 * * * = every day 22:00"><Input value={draft.backup.cron} onChange={(e) => set('backup', { cron: e.target.value })} /></Field>
            <Field label="Keep last"><NumberInput value={draft.backup.keep} min={1} onChange={(v) => set('backup', { keep: v ?? 30 })} /></Field>
            <Field label="Second copy to (USB / other disk)" hint="e.g. E:\GrocerEaseBackups"><Input value={draft.backup.secondaryPath ?? ''} onChange={(e) => set('backup', { secondaryPath: e.target.value || null })} /></Field>
          </div>
          <Checkbox checked={draft.backup.afterLastSessionClose} onChange={(v) => set('backup', { afterLastSessionClose: v })} label="Also back up right after the register is closed for the day" />
          <p className="flex items-center gap-2 text-xs text-muted"><HardDrive className="h-4 w-4" /> One PC is one point of failure — always keep a second copy on a USB drive.</p>
        </Section>
      )}
      <ConfirmDialog
        open={!!restore && !confirm2}
        onClose={() => setRestore(null)}
        title="Restore this backup?"
        message={<>Everything entered after <b>{restore?.fileName ?? restore?.upload?.name}</b> was made will be lost. A safety copy of the current data is made first.</>}
        danger
        confirmLabel="Continue"
        onConfirm={() => setConfirm2(true)}
      />
      <ConfirmDialog
        open={confirm2}
        onClose={() => (setConfirm2(false), setRestore(null))}
        title="Are you absolutely sure?"
        message="All tills will show a maintenance screen for about a minute. Type a reason to confirm."
        danger
        requireReason
        confirmLabel="Restore now"
        loading={doRestore.isPending}
        onConfirm={() => doRestore.mutate()}
      />
    </div>
  );
}

const TONE_BANNER: Record<SyncTone, string> = {
  ok: 'bg-success-tint',
  busy: 'bg-accent-tint',
  warn: 'bg-warning-tint',
  bad: 'bg-danger-tint',
  off: 'bg-card',
};

/** Connect this PC to the cloud copy, see its state, sync now, disconnect (backend docs/SYNC.md). */
function CloudSyncSection() {
  const qc = useQueryClient();
  const status = useSyncStatus();
  const { draft, set, save } = useSettingsForm();
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [confirmOff, setConfirmOff] = useState(false);
  const canRestore = useCan('backup.manage');
  const [rUrl, setRUrl] = useState('');
  const [rCode, setRCode] = useState('');
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState<{ sales: number } | null>(null);
  const restore = useMutation({
    mutationFn: (replaceExisting: boolean) => syncApi.restore(rUrl.trim(), rCode.trim(), replaceExisting),
    onSuccess: (r) => {
      setConfirmRestore(false);
      setConfirmReplace(null);
      useConnectionStore.getState().setRestoreWatch(true); // the maintenance screen shows the progress
      toast.info('Restore started', `${r.rowsTotal.toLocaleString()} records are being downloaded.`);
    },
    onError: (e) => {
      setConfirmRestore(false);
      const d = e instanceof ApiError ? (e.details as { needsConfirm?: boolean; sales?: number } | undefined) : undefined;
      if (e instanceof ApiError && e.code === 'CONFLICT' && d?.needsConfirm) setConfirmReplace({ sales: d.sales ?? 0 });
      else {
        setConfirmReplace(null);
        toast.error('Restore not started', errorMessage(e));
      }
    },
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['sync'] });

  const pair = useMutation({
    mutationFn: () => syncApi.pair(url.trim(), code.trim()),
    onSuccess: (r) => {
      toast.success('Connected to the cloud', `${r.queued.toLocaleString()} records are being uploaded now.`);
      setCode('');
      refresh();
    },
    onError: (e) => toast.error('Not connected', errorMessage(e)),
  });
  const now = useMutation({
    mutationFn: syncApi.now,
    onSuccess: (r) => {
      if (r.done) toast.success('All data is in the cloud', r.pushedOps ? `${r.pushedOps.toLocaleString()} changes sent.` : 'Nothing new to send.');
      else toast.info('Still uploading', `${r.remaining.toLocaleString()} changes left — it continues in the background.`);
      refresh();
    },
    onError: (e) => {
      toast.warning('Sync did not finish', errorMessage(e));
      refresh();
    },
  });
  const unpair = useMutation({
    mutationFn: syncApi.unpair,
    onSuccess: () => {
      toast.success('Disconnected from the cloud');
      setConfirmOff(false);
      refresh();
    },
    onError: (e) => toast.error('Not disconnected', errorMessage(e)),
  });

  if (status.isLoading) return <Spinner />;
  const s = status.data;
  const d = describeSync(s);

  return (
    <div className="space-y-5">
      {s?.paired ? (
        <Card
          title="Cloud sync"
          subtitle={`Connected to ${s.cloudUrl}`}
          actions={
            <>
              <Button variant="secondary" size="sm" icon={<CloudOff className="h-4 w-4" />} onClick={() => setConfirmOff(true)}>
                Disconnect
              </Button>
              <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} loading={now.isPending} onClick={() => now.mutate()}>
                Sync now
              </Button>
            </>
          }
        >
          <div className={cn('mb-4 flex items-start gap-3 rounded-card px-4 py-3 text-sm', TONE_BANNER[d.tone])}>
            {d.tone === 'warn' || d.tone === 'bad' ? <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning" /> : <CloudUpload className="mt-0.5 h-5 w-5 shrink-0 text-success" />}
            <div className="min-w-0">
              <p className="font-medium text-ink">{d.label}</p>
              <p className="text-muted">{d.detail}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiStat label="Last synced" value={s.lastSuccessAt ? fromNow(s.lastSuccessAt) : 'Not yet'} delta={s.lastSuccessAt ? fmtDateTime(s.lastSuccessAt) : undefined} />
            <KpiStat label="Changes waiting" value={s.pending.toLocaleString()} />
            <KpiStat label="Sent in total" value={s.pushedTotal.toLocaleString()} />
            <KpiStat
              label="Next automatic sync"
              value={s.agent.nextRunAt ? fromNow(s.agent.nextRunAt) : '—'}
              delta={s.agent.consecutiveFailures > 0 ? `${s.agent.consecutiveFailures} failed ${s.agent.consecutiveFailures === 1 ? 'try' : 'tries'} — retrying` : undefined}
            />
          </div>
          {s.lastError && <p className="mt-3 text-xs text-muted">Last error: {s.lastError}</p>}
        </Card>
      ) : (
        <Card title="Connect to the cloud" subtitle="Keep a copy of all data on a cloud server — a backup that is always up to date.">
          <ul className="mb-4 list-disc space-y-1 pl-5 text-sm text-muted">
            <li>The shop keeps working with or without internet. Nothing changes at the till.</li>
            <li>New sales, payments and stock changes are sent every few minutes when there is internet, and right after the register is closed.</li>
            <li>Data only goes from this PC to the cloud — the cloud never changes anything here.</li>
          </ul>
          <div className="grid grid-cols-[1fr_200px] gap-4">
            <Field label="Cloud address" hint="Your cloud server, e.g. https://sync.yourshop.lk — the test server on this PC is http://127.0.0.1:5070">
              <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
            </Field>
            <Field label="Pairing code" hint="One-time, valid 30 minutes">
              <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ABCD-2345" className="font-mono tracking-wider" />
            </Field>
          </div>
          <div className="mt-4 flex items-center gap-3">
            <Button icon={<CloudUpload className="h-4 w-4" />} loading={pair.isPending} disabled={!url.trim() || code.trim().length < 4} onClick={() => pair.mutate()}>
              Connect
            </Button>
            <p className="text-xs text-muted">
              Get a code on the cloud server: <span className="font-mono">npm run cloud:pair-code</span>
            </p>
          </div>
        </Card>
      )}

      {!s?.paired && canRestore && (
        <Card title="Restore this PC from the cloud" subtitle="For a new or repaired PC: download the shop's data from the cloud and continue selling here.">
          <ul className="mb-4 list-disc space-y-1 pl-5 text-sm text-muted">
            <li>
              <b className="text-ink">Replaces all data on this PC</b> with the cloud copy. A safety backup of this PC is made first.
            </li>
            <li>Users and passwords come from the cloud — everyone logs in again with their usual accounts.</li>
            <li>The old PC is disconnected from the cloud. Product photos are not in the cloud; add them again if needed.</li>
          </ul>
          <div className="grid grid-cols-[1fr_200px] gap-4">
            <Field label="Cloud address">
              <Input value={rUrl} onChange={(e) => setRUrl(e.target.value)} placeholder="https://…" />
            </Field>
            <Field label="Pairing code" hint="A new one-time code">
              <Input value={rCode} onChange={(e) => setRCode(e.target.value.toUpperCase())} placeholder="ABCD-2345" className="font-mono tracking-wider" />
            </Field>
          </div>
          <div className="mt-4">
            <Button variant="danger" icon={<CloudDownload className="h-4 w-4" />} disabled={!rUrl.trim() || rCode.trim().length < 4} onClick={() => setConfirmRestore(true)}>
              Restore from the cloud…
            </Button>
          </div>
        </Card>
      )}

      {s?.paired && draft && (
        <Section title="Automatic sync" onSave={() => save.mutate(['sync'])} saving={save.isPending}>
          <Field label="Sync every (minutes)" hint="1–60. Without internet the PC waits a little longer between tries and catches up when the connection is back." className="max-w-xs">
            <NumberInput value={draft.sync?.intervalMinutes ?? 2} min={1} onChange={(v) => set('sync', { intervalMinutes: Math.min(60, Math.max(1, v ?? 2)) })} />
          </Field>
          <p className="flex items-center gap-2 text-xs text-muted">
            <HardDrive className="h-4 w-4" /> The cloud copy adds to the USB backup — keep both.
          </p>
        </Section>
      )}

      <ConfirmDialog
        open={confirmOff}
        onClose={() => setConfirmOff(false)}
        title="Disconnect from the cloud?"
        message="This PC stops sending data. What is already in the cloud stays there. To connect again you need a new pairing code, and a full copy is uploaded again."
        danger
        confirmLabel="Disconnect"
        loading={unpair.isPending}
        onConfirm={() => unpair.mutate()}
      />
      <ConfirmDialog
        open={confirmRestore}
        onClose={() => setConfirmRestore(false)}
        title="Replace all data on this PC with the cloud copy?"
        message="Selling stops for a few minutes while the data is downloaded. A safety backup of this PC is made first. Type a reason to confirm."
        danger
        requireReason
        confirmLabel="Restore now"
        loading={restore.isPending}
        onConfirm={() => restore.mutate(false)}
      />
      <ConfirmDialog
        open={!!confirmReplace}
        onClose={() => setConfirmReplace(null)}
        title={`This PC already has ${confirmReplace?.sales.toLocaleString() ?? ''} sales`}
        message="They will be replaced by the cloud copy. Anything that was never sent to the cloud is lost (it stays only in the safety backup). Continue only if this PC's data is not needed."
        danger
        confirmLabel="Replace this PC's data"
        loading={restore.isPending}
        onConfirm={() => restore.mutate(true)}
      />
    </div>
  );
}

function ConnectionSection() {
  const cfg = useConfigStore();
  const [url, setUrl] = useState(cfg.config.backendUrl);
  const [reg, setReg] = useState(cfg.config.registerCode);
  const [result, setResult] = useState<string | null>(null);
  const test = async () => {
    const prev = getBackendUrl();
    setBaseUrl(url);
    try {
      const h = await authApi.health();
      setResult(`Connected — API ${h.version}, database ${h.db}`);
    } catch (e) {
      setResult(`Not reachable: ${errorMessage(e)}`);
    } finally {
      setBaseUrl(prev);
    }
  };
  return (
    <Section title="Connection (this PC)" subtitle="The POS server normally runs on this same PC.">
      <Field label="Backend URL"><Input value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
      <Field label="Register code" hint="This PC sells as this register (default TILL-1). Log in again after changing."><Input value={reg} onChange={(e) => setReg(e.target.value.toUpperCase())} /></Field>
      {result && <p className="text-sm">{result}</p>}
      <div className="flex gap-2">
        <Button variant="secondary" onClick={() => void test()}>Test connection</Button>
        <Button onClick={async () => {
          await cfg.set('backendUrl', url.replace(/\/+$/, ''));
          await cfg.set('registerCode', reg);
          // "Reset to default" gives back the address the installer chose — read what the app now uses.
          const now = useConfigStore.getState().config.backendUrl;
          setBaseUrl(now);
          setUrl(now);
          toast.success('Saved for this PC');
        }}>Save</Button>
        <Button variant="ghost" onClick={() => setUrl(DEFAULT_CONFIG.backendUrl)} title="Back to the address the installer set up">Reset to default</Button>
      </div>
      <p className="text-xs text-muted">API mode: live. The app talks only to the local GrocerEase POS API service.</p>
    </Section>
  );
}

function LanguageSection() {
  const canSettings = useCan('settings.manage');
  const cfg = useConfigStore();
  const { draft, set, save } = useSettingsForm();
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  return (
    <div className="space-y-5">
      <Section title="Theme (this PC)">
        <SegmentedControl<Theme>
          size="lg"
          value={theme}
          onChange={setTheme}
          items={[
            { value: 'dark', label: 'Dark — easier on the eyes at the till' },
            { value: 'light', label: 'Light' },
          ]}
        />
      </Section>
      <Section title="Language (this PC)">
        <Select value={cfg.config.language} onChange={(e) => {
          const l = e.target.value as 'en' | 'si' | 'ta';
          void cfg.set('language', l);
          void i18n.changeLanguage(l);
        }}>
          <option value="en">English</option>
          <option value="si">සිංහල (Sinhala) — uses English until translated</option>
          <option value="ta">தமிழ் (Tamil) — uses English until translated</option>
        </Select>
      </Section>
      {draft && canSettings && (
        <Section title="Currency & time zone (shop-wide)" onSave={() => save.mutate(['locale'])} saving={save.isPending}>
          <div className="grid grid-cols-3 gap-4">
            <Field label="Currency"><Input value={draft.locale.currency} onChange={(e) => set('locale', { currency: e.target.value })} /></Field>
            <Field label="Symbol"><Input value={draft.locale.symbol} onChange={(e) => set('locale', { symbol: e.target.value })} /></Field>
            <Field label="Time zone"><Input value={draft.locale.timezone} onChange={(e) => set('locale', { timezone: e.target.value })} /></Field>
          </div>
          <p className="text-sm text-muted">Example: {formatMoney(125050)}</p>
        </Section>
      )}
    </div>
  );
}

function OutletsSection() {
  const qc = useQueryClient();
  const outlets = useQuery({ queryKey: ['outlets', 'all'], queryFn: outletsApi.all });
  const registers = useQuery({ queryKey: ['registers', 'all'], queryFn: registersApi.all });
  const [newReg, setNewReg] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [newOutlet, setNewOutlet] = useState(false);
  return (
    <div className="space-y-5">
      <Card title="Outlets" actions={<Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setNewOutlet(true)}>Add outlet</Button>}>
        {outlets.data?.map((o) => (
          <div key={o.id} className="flex justify-between border-b border-line/60 py-2 text-sm last:border-0">
            <span><b>{o.code}</b> · {o.name}</span>
            <span className="text-muted">{o.timezone}</span>
          </div>
        ))}
      </Card>
      <Card title="Registers" actions={<Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setNewReg(true)}>Add register</Button>}>
        {registers.data?.map((r) => (
          <div key={r.id} className="flex items-center justify-between border-b border-line/60 py-2 text-sm last:border-0">
            <span><b>{r.code}</b> · {r.name}</span>
            <Badge tone={r.active ? 'green' : 'grey'}>{r.active ? 'Active' : 'Inactive'}</Badge>
          </div>
        ))}
        <p className="mt-3 text-xs text-muted">Each PC chooses its register in Connection. A second till also needs HOST changed on the server (see the backend README).</p>
      </Card>
      {(newReg || newOutlet) && (
        <Modal open onClose={() => (setNewReg(false), setNewOutlet(false))} title={newReg ? 'New register' : 'New outlet'} size="sm" footer={
          <Button onClick={async () => {
            try {
              if (newReg) await registersApi.create({ code, name, outletId: outlets.data![0].id });
              else await outletsApi.create({ code, name });
              void qc.invalidateQueries({ queryKey: [newReg ? 'registers' : 'outlets'] });
              setNewReg(false);
              setNewOutlet(false);
              setCode('');
              setName('');
            } catch (e) {
              toast.error('Not saved', errorMessage(e));
            }
          }}>Save</Button>
        }>
          <Field label="Code (A–Z, 0–9, -)"><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>
          <Field label="Name" className="mt-4"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        </Modal>
      )}
    </div>
  );
}

function AboutSection() {
  const [version, setVersion] = useState('');
  const settings = useSettingsData();
  useEffect(() => void window.pos?.app.version().then(setVersion), []);
  return (
    <Section title="About GrocerEase POS">
      <p className="text-sm">App version {version || 'browser'} · {settings?.shop.name}</p>
      <p className="text-sm text-muted">Server {getBackendUrl()}</p>
      <Button variant="secondary" onClick={() => toast.info('You have the latest version', 'Updates are installed from a new installer file.')}>Check for updates</Button>
    </Section>
  );
}

// ───────── Users & roles ─────────
function UsersSection() {
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users', 'all'], queryFn: () => usersApi.list({ pageSize: 200 }) });
  const roles = useQuery({ queryKey: ['roles'], queryFn: usersApi.roles });
  const [editUser, setEditUser] = useState<User | 'new' | null>(null);
  const [editRole, setEditRole] = useState<Role | 'new' | null>(null);
  return (
    <div className="space-y-5">
      <Card title="Users" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setEditUser('new')}>Add user</Button>}>
        <DataTable
          data={users.data?.items ?? []}
          loading={users.isLoading}
          onRowClick={setEditUser}
          columns={[
            { id: 'name', header: 'Name', cell: ({ row }) => <span className="font-medium">{row.original.name}</span> },
            { id: 'username', header: 'Username', cell: ({ row }) => row.original.username },
            { id: 'role', header: 'Role', cell: ({ row }) => row.original.role?.name },
            { id: 'last', header: 'Last login', cell: ({ row }) => fmtDateTime(row.original.lastLoginAt) },
            { id: 'active', header: 'Status', cell: ({ row }) => <StatusPill status={row.original.active ? 'ok' : 'closed'} /> },
          ]}
        />
      </Card>
      <Card title="Roles & permissions" actions={<Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditRole('new')}>Custom role</Button>}>
        {roles.data?.map((r) => (
          <button key={r.id} onClick={() => setEditRole(r)} className="flex w-full items-center justify-between border-b border-line/60 py-2 text-left text-sm last:border-0 hover:bg-zebra">
            <span className="font-medium">{r.name} {r.isSystem && <Badge>system</Badge>}</span>
            <span className="text-muted">{r.permissions.length} permissions · {r._count?.users ?? 0} users</span>
          </button>
        ))}
      </Card>
      {editUser && <UserDialog user={editUser === 'new' ? null : editUser} roles={roles.data ?? []} onClose={() => setEditUser(null)} onDone={() => void qc.invalidateQueries({ queryKey: ['users'] })} />}
      {editRole && <RoleDialog role={editRole === 'new' ? null : editRole} onClose={() => setEditRole(null)} onDone={() => void qc.invalidateQueries({ queryKey: ['roles'] })} />}
    </div>
  );
}

function UserDialog({ user, roles, onClose, onDone }: { user: User | null; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ name: user?.name ?? '', username: user?.username ?? '', password: '', pin: '', roleId: user?.roleId ?? roles.find((r) => r.name === 'Cashier')?.id ?? '', active: user?.active ?? true });
  const m = useMutation({
    mutationFn: () => {
      const body = { name: v.name, username: v.username, roleId: v.roleId, active: v.active, ...(v.password ? { password: v.password } : {}), ...(v.pin ? { pin: v.pin } : {}) };
      return user ? usersApi.update(user.id, body) : usersApi.create({ ...body, password: v.password });
    },
    onSuccess: () => {
      toast.success('User saved');
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  const valid = v.name && v.username.length >= 3 && v.roleId && (user || v.password.length >= 8) && (!v.pin || /^\d{4,8}$/.test(v.pin));
  return (
    <Modal open onClose={onClose} title={user ? `Edit ${user.name}` : 'New user'} size="md" footer={<Button loading={m.isPending} disabled={!valid} onClick={() => m.mutate()}>Save</Button>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Name"><Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label="Username"><Input value={v.username} onChange={(e) => setV({ ...v, username: e.target.value.toLowerCase() })} /></Field>
        <Field label={user ? 'New password (leave empty to keep)' : 'Password (min 8)'}><Input type="password" value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} /></Field>
        <Field label={user ? 'New PIN (leave empty to keep)' : 'PIN (4–8 digits, unique)'}><Input inputMode="numeric" value={v.pin} onChange={(e) => setV({ ...v, pin: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Role">
          <Select value={v.roleId} onChange={(e) => setV({ ...v, roleId: e.target.value })}>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </Field>
        <div className="flex items-end pb-2"><Checkbox checked={v.active} onChange={(x) => setV({ ...v, active: x })} label="Active" /></div>
      </div>
    </Modal>
  );
}

function RoleDialog({ role, onClose, onDone }: { role: Role | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(role?.name ?? '');
  const [perms, setPerms] = useState<Set<string>>(new Set(role?.permissions ?? []));
  const m = useMutation({
    mutationFn: () => (role ? usersApi.updateRole(role.id, { name: role.isSystem ? undefined : name, permissions: [...perms] }) : usersApi.createRole({ name, permissions: [...perms] })),
    onSuccess: () => {
      toast.success('Role saved');
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} title={role ? `Role: ${role.name}` : 'New role'} size="lg" footer={<Button loading={m.isPending} disabled={!name} onClick={() => m.mutate()}>Save</Button>}>
      {!role?.isSystem && <Field label="Role name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>}
      <div className="mt-4 grid grid-cols-2 gap-5">
        {PERMISSION_GROUPS.map((g) => (
          <div key={g.title}>
            <p className="mb-2 text-label font-semibold text-muted">{g.title}</p>
            {g.items.map((p) => (
              <div key={p} className="py-0.5">
                <Checkbox checked={perms.has(p)} onChange={(v) => setPerms((s) => { const n = new Set(s); if (v) n.add(p); else n.delete(p); return n; })} label={<span className="font-mono text-[12px]">{p}</span>} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}
