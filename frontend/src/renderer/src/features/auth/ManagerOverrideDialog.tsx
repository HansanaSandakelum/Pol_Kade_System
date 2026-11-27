import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import { Button, Modal, Numpad } from '@renderer/components/ui';
import { authApi } from '@renderer/api/auth';
import { errorMessage } from '@renderer/api/client';
import { useOverrideStore } from '@renderer/stores/overrideStore';

const LABELS: Record<string, string> = {
  'sale.discount.basic': 'Give a discount',
  'sale.discount.high': 'Discount above the cashier limit',
  'sale.price_override': 'Change a price',
  'sale.misc_item': 'Sell a miscellaneous item',
  'sale.void': 'Void a sale',
  'sale.return': 'Return / refund',
  'sale.return_no_receipt': 'Return without receipt',
  'credit.give': 'Sell on credit',
  'credit.override': 'Credit over limit / overdue / blocked',
  'credit.adjust': 'Credit adjustment',
  'credit.limit_change': 'Change credit limit',
  'session.close_with_variance': 'Close register with a cash difference',
  'expenses.cash_out': 'Take cash out of the drawer',
  'inventory.adjust': 'Adjust stock',
};

/** Global manager-PIN prompt, opened automatically when the API answers OVERRIDE_REQUIRED (or a credit rule). */
export function ManagerOverrideDialog() {
  const { t } = useTranslation();
  const { pending, finish } = useOverrideStore();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPin('');
    setError(null);
  }, [pending]);

  if (!pending) return null;
  const submit = async () => {
    if (pin.length < 4) return;
    setBusy(true);
    setError(null);
    try {
      const r = await authApi.verifyPin(pin, pending.permission);
      finish(r.overrideToken);
    } catch (e) {
      setError(errorMessage(e));
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={() => finish(null)} title={t('override.title')} size="sm">
      <div className="flex items-start gap-3 rounded-xl bg-warning-tint p-3">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
        <div className="text-sm">
          <p className="font-semibold text-ink">{pending.reason}</p>
          <p className="mt-0.5 text-muted">{t('override.permission', { permission: LABELS[pending.permission] ?? pending.permission })}</p>
        </div>
      </div>
      <p className="mt-4 text-center text-sm text-muted">{t('override.hint')}</p>
      <div className="my-4 flex justify-center gap-3" aria-label="PIN">
        {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
          <span key={i} className={`h-4 w-4 rounded-full ${i < pin.length ? 'bg-ink' : 'border-2 border-line'}`} />
        ))}
      </div>
      {error && <p className="mb-3 text-center text-sm text-danger">{error}</p>}
      <input
        autoFocus
        type="password"
        inputMode="numeric"
        aria-label="Manager PIN"
        className="sr-only"
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
        onKeyDown={(e) => e.key === 'Enter' && void submit()}
      />
      <Numpad value={pin} decimals={0} onChange={(v) => setPin(v.replace(/\D/g, '').slice(0, 8))} />
      <div className="mt-4 flex gap-2">
        <Button variant="secondary" className="flex-1" size="lg" onClick={() => finish(null)}>
          {t('common.cancel')}
        </Button>
        <Button className="flex-1" size="lg" loading={busy} disabled={pin.length < 4} onClick={() => void submit()}>
          {t('override.approve')}
        </Button>
      </div>
    </Modal>
  );
}
