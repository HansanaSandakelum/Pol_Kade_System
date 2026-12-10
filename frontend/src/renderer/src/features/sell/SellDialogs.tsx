import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ScanLine } from 'lucide-react';
import { Button, ConfirmDialog, EmptyState, Field, Input, Modal, Numpad, ProductThumb, SegmentedControl, Spinner } from '@renderer/components/ui';
import { formatMoney, lineAmount, parseMoney, toRupees } from '@renderer/lib/money';
import { fmtQty, fmtTime } from '@renderer/lib/format';
import { cn } from '@renderer/lib/cn';
import { round3, useCartStore, type CartLine } from '@renderer/stores/cartStore';
import { isLocked, useAuthStore } from '@renderer/stores/authStore';
import { requestOverride } from '@renderer/stores/overrideStore';
import { toast } from '@renderer/stores/toastStore';
import { useProductIndex } from '@renderer/api/productIndex';
import { productsApi } from '@renderer/api/products';
import { heldBillsApi } from '@renderer/api/sales';
import { errorMessage } from '@renderer/api/client';
import { useSettingsData } from '@renderer/hooks/useAppData';
import type { Discount, LookupResult } from '@renderer/types/api';
import { useSellUi } from './sellStore';
import { useAddToCart } from './useAddToCart';
import { displayName, lineName, useNameLang, useProductsById } from '@renderer/lib/productNames';

// ───────── Line editor (F2 qty, F4 discount) ─────────
export function LineEditDialog() {
  const { dialog, lineFocus, close } = useSellUi();
  const lang = useNameLang();
  const byId = useProductsById();
  const { lines, selectedLineId, updateLine, removeLine } = useCartStore();
  const line = lines.find((l) => l.lineId === selectedLineId);
  const [tab, setTab] = useState<'qty' | 'price' | 'discount' | 'note'>(lineFocus);
  const [qty, setQty] = useState('');
  const [price, setPrice] = useState('');
  const [discType, setDiscType] = useState<'percent' | 'amount'>('percent');
  const [disc, setDisc] = useState('');
  const [note, setNote] = useState('');
  const canPrice = useAuthStore((s) => s.permissions.has('sale.price_override'));

  useEffect(() => {
    if (dialog !== 'line' || !line) return;
    setTab(lineFocus);
    setQty(String(line.qty));
    setPrice(line.priceOverride !== null ? String(toRupees(line.priceOverride)) : '');
    setDiscType(line.discount?.type ?? 'percent');
    setDisc(line.discount ? String(line.discount.type === 'percent' ? line.discount.value : toRupees(line.discount.value)) : '');
    setNote(line.note ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialog, selectedLineId]);

  if (dialog !== 'line' || !line) return null;
  const decimals = line.soldByWeight ? 3 : 0;
  const apply = () => {
    const q = Number(qty);
    if (!(q > 0)) return toast.error('Quantity must be more than 0');
    const patch: Partial<CartLine> = { qty: line.linePrice !== null ? line.qty : round3(q), note: note.trim() || null };
    const p = price === '' ? null : parseMoney(price);
    patch.priceOverride = p === null || p === line.listPrice ? null : p;
    const dv = Number(disc);
    patch.discount = disc === '' || !(dv > 0) ? null : discType === 'percent' ? { type: 'percent', value: Math.min(100, dv) } : { type: 'amount', value: parseMoney(disc) ?? 0 };
    updateLine(line.lineId, patch);
    close();
  };
  const value = tab === 'qty' ? qty : tab === 'price' ? price : disc;
  const setValue = tab === 'qty' ? setQty : tab === 'price' ? setPrice : setDisc;
  const TABS = ['qty', 'price', 'discount', 'note'] as const;
  /** Enter apply · Ctrl+← → switch tab · % toggles % / Rs. on the discount tab */
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      apply();
    } else if (e.ctrlKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const i = TABS.indexOf(tab);
      setTab(TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]);
    } else if (e.key === '%' && tab === 'discount') {
      e.preventDefault();
      setDiscType((t) => (t === 'percent' ? 'amount' : 'percent'));
    }
  };

  return (
    <Modal
      open
      onClose={close}
      title={lineName(byId, line.productId, line.name, lang).main}
      description={`${formatMoney(line.listPrice)}${line.soldByWeight ? ` / ${line.unit}` : ''}`}
      size="md"
      footer={
        <>
          <Button variant="danger" onClick={() => (removeLine(line.lineId), close())}>
            Remove line
          </Button>
          <div className="flex-1" />
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button onClick={apply}>Apply</Button>
        </>
      }
    >
      <SegmentedControl
        value={tab}
        onChange={setTab}
        items={[
          { value: 'qty', label: 'Quantity (F4)' },
          { value: 'price', label: 'Price' },
          { value: 'discount', label: 'Discount (F5)' },
          { value: 'note', label: 'Note' },
        ]}
      />
      <p className="mt-2 text-[11px] text-muted">
        Ctrl+← → switch tab · Enter apply{tab === 'discount' ? ' · % toggles % / Rs.' : ''} · Esc cancel
      </p>
      <div className="mt-3 grid grid-cols-[1fr_260px] gap-5">
        <div>
          {tab === 'note' ? (
            <Field label="Note for this line">
              <Input key="note" autoFocus value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={keys} />
            </Field>
          ) : (
            <>
              {tab === 'discount' && (
                <div className="mb-3">
                  <SegmentedControl
                    value={discType}
                    onChange={setDiscType}
                    items={[
                      { value: 'percent', label: '%' },
                      { value: 'amount', label: 'Rs.' },
                    ]}
                  />
                </div>
              )}
              <Field label={tab === 'qty' ? `Quantity${line.soldByWeight ? ` (${line.unit})` : ''}` : tab === 'price' ? 'New unit price (Rs.)' : discType === 'percent' ? 'Discount %' : 'Discount (Rs.)'}>
                <Input
                  key={tab}
                  autoFocus
                  className="h-14 text-right text-2xl font-semibold tabular-nums"
                  value={value}
                  disabled={tab === 'qty' && line.linePrice !== null}
                  onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ''))}
                  onKeyDown={keys}
                  onFocus={(e) => e.target.select()}
                />
              </Field>
              {tab === 'price' && !canPrice && <p className="mt-2 text-xs text-warning">Changing a price needs a manager PIN when you pay.</p>}
              {tab === 'qty' && line.linePrice !== null && <p className="mt-2 text-xs text-muted">Price-embedded scale label — quantity is fixed.</p>}
              <p className="mt-3 text-sm text-muted">
                Line before discounts: <b className="text-ink">{formatMoney(line.linePrice ?? lineAmount(parseMoney(price) ?? line.listPrice, Number(qty) || 0))}</b>
              </p>
            </>
          )}
        </div>
        {tab !== 'note' && <Numpad value={value} onChange={setValue} decimals={tab === 'qty' ? decimals : 2} />}
      </div>
    </Modal>
  );
}

// ───────── Weight entry for loose items ─────────
export function WeightDialog() {
  const { dialog, weightProductId, close } = useSellUi();
  const lang = useNameLang();
  const product = useProductIndex((s) => (weightProductId ? s.byId.get(weightProductId) : undefined));
  const { addProduct } = useAddToCart();
  const [unit, setUnit] = useState<'kg' | 'g'>('kg');
  const [val, setVal] = useState('');
  useEffect(() => {
    setVal('');
    setUnit('kg');
  }, [weightProductId]);
  if (dialog !== 'weight' || !product) return null;
  const qty = unit === 'kg' ? Number(val) : Number(val) / 1000;
  const ok = qty > 0;
  const add = () => {
    if (!ok) return;
    addProduct(product, { qty: round3(qty) });
    close();
  };
  return (
    <Modal open onClose={close} title={`Weigh: ${displayName(product, lang).main}`} description={`${formatMoney(product.price)} per ${product.unit ?? 'kg'}`} size="sm">
      <SegmentedControl
        size="lg"
        value={unit}
        onChange={(u) => (setUnit(u), setVal(''))}
        items={[
          { value: 'kg', label: 'kg' },
          { value: 'g', label: 'grams' },
        ]}
      />
      <Input
        autoFocus
        className="mt-4 h-14 text-right text-2xl font-semibold tabular-nums"
        value={val}
        onChange={(e) => setVal(e.target.value.replace(/[^0-9.]/g, ''))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') add();
          else if (e.key.toLowerCase() === 'g' || e.key.toLowerCase() === 'k') {
            // G = grams, K = kg
            e.preventDefault();
            setUnit(e.key.toLowerCase() === 'g' ? 'g' : 'kg');
            setVal('');
          }
        }}
        placeholder={unit === 'kg' ? '0.000 kg  (G = grams)' : '0 g  (K = kg)'}
      />
      <p className="my-3 text-center text-lg font-semibold tabular-nums">{ok ? formatMoney(lineAmount(product.price, round3(qty))) : '—'}</p>
      <Numpad value={val} onChange={setVal} decimals={unit === 'kg' ? 3 : 0} onEnter={add} />
    </Modal>
  );
}

// ───────── Cart discount (F9) ─────────
export function CartDiscountDialog() {
  const { dialog, close } = useSellUi();
  const { cartDiscount, setCartDiscount } = useCartStore();
  const settings = useSettingsData();
  const [type, setType] = useState<'percent' | 'amount'>('percent');
  const [val, setVal] = useState('');
  useEffect(() => {
    if (dialog === 'cartDiscount') {
      setType(cartDiscount?.type ?? 'percent');
      setVal(cartDiscount ? String(cartDiscount.type === 'percent' ? cartDiscount.value : toRupees(cartDiscount.value)) : '');
    }
  }, [dialog, cartDiscount]);
  if (dialog !== 'cartDiscount') return null;
  const apply = () => {
    const v = Number(val);
    const d: Discount | null = !(v > 0) ? null : type === 'percent' ? { type: 'percent', value: Math.min(100, v) } : { type: 'amount', value: parseMoney(val) ?? 0 };
    setCartDiscount(d);
    close();
  };
  return (
    <Modal
      open
      onClose={close}
      title="Cart discount"
      description={`Cashiers can give up to ${settings?.discounts.cashierMaxPercent ?? 5}% — more needs a manager PIN.`}
      size="sm"
      footer={
        <>
          {cartDiscount && (
            <Button variant="ghost" onClick={() => (setCartDiscount(null), close())}>
              Remove discount
            </Button>
          )}
          <Button onClick={apply}>Apply</Button>
        </>
      }
    >
      <SegmentedControl
        size="lg"
        value={type}
        onChange={setType}
        items={[
          { value: 'percent', label: 'Percent %' },
          { value: 'amount', label: 'Amount Rs.' },
        ]}
      />
      <Input
        autoFocus
        className="my-4 h-14 text-right text-2xl font-semibold"
        value={val}
        onChange={(e) => setVal(e.target.value.replace(/[^0-9.]/g, ''))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply();
          else if (e.key === '%') {
            e.preventDefault();
            setType((t) => (t === 'percent' ? 'amount' : 'percent'));
          }
        }}
        placeholder="Enter apply · % toggles % / Rs. · empty removes"
      />
      <Numpad value={val} onChange={setVal} decimals={2} />
    </Modal>
  );
}

// ───────── Miscellaneous item ─────────
export function MiscItemDialog() {
  const { dialog, close } = useSellUi();
  const addLine = useCartStore((s) => s.addLine);
  const [name, setName] = useState('Miscellaneous item');
  const [price, setPrice] = useState('');
  if (dialog !== 'misc') return null;
  const cents = parseMoney(price);
  const add = () => {
    if (!cents || cents <= 0) return;
    addLine({ productId: null, name: name.trim() || 'Miscellaneous item', sku: null, unit: null, soldByWeight: false, qty: 1, listPrice: cents, mrp: null, linePrice: null, barcode: null, misc: true, creditAllowed: true, imageUrl: null });
    setPrice('');
    close();
  };
  return (
    <Modal open onClose={close} title="Miscellaneous item" description="Needs the misc-item permission (or a manager PIN at payment)." size="sm">
      <Field label="Description">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Price (Rs.)" className="mt-4">
        <Input autoFocus className="h-14 text-right text-2xl font-semibold" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ''))} onKeyDown={(e) => e.key === 'Enter' && add()} />
      </Field>
      <Numpad className="mt-4" value={price} onChange={setPrice} decimals={2} onEnter={add} />
    </Modal>
  );
}

// ───────── Price check (F7) ─────────
export function PriceCheckDialog() {
  const { dialog, close } = useSellUi();
  const [code, setCode] = useState('');
  const [result, setResult] = useState<LookupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (dialog === 'priceCheck') {
      setCode('');
      setResult(null);
      setError(null);
    }
  }, [dialog]);
  if (dialog !== 'priceCheck') return null;
  const check = async () => {
    if (!code.trim()) return;
    setError(null);
    try {
      setResult(await productsApi.lookup(code.trim()));
    } catch (e) {
      setResult(null);
      setError(errorMessage(e));
    }
    setCode('');
  };
  const p = result?.product;
  return (
    <Modal open onClose={close} title="Price check" description="Scan an item — nothing is added to the bill." size="md">
      <Input autoFocus leading={<ScanLine className="h-4 w-4" />} value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void check()} placeholder="Scan or type barcode / SKU" />
      {error && <p className="mt-4 text-sm text-danger">{error}</p>}
      {p && (
        <div className="mt-5 flex gap-4 rounded-panel bg-card p-4">
          <ProductThumb url={p.imageUrl} size={72} />
          <div className="flex-1">
            <p className="text-lg font-semibold">{p.name}</p>
            <p className="text-sm text-muted">
              {p.sku} · {p.category?.name ?? 'No category'}
            </p>
            <p className="mt-2 text-[28px] font-bold tabular-nums">
              {formatMoney(p.sellingPrice)}
              {p.soldByWeight && <span className="text-base font-normal text-muted"> / {p.unit?.code}</span>}
            </p>
            {p.mrp && p.mrp > p.sellingPrice && <p className="text-sm text-muted line-through">MRP {formatMoney(p.mrp)}</p>}
            {result.qty !== 1 && <p className="text-sm">Scanned quantity: {fmtQty(result.qty)}</p>}
            <p className={cn('mt-1 text-sm', p.lowStock ? 'text-warning' : 'text-success')}>{p.trackStock ? `${fmtQty(p.stockOnHand, p.unit?.code)} in stock` : 'Stock not tracked'}</p>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───────── Hold (F5) / Recall (F6) ─────────
export function HoldDialog() {
  const { dialog, close } = useSellUi();
  const cart = useCartStore();
  const qc = useQueryClient();
  const [label, setLabel] = useState('');
  const hold = useMutation({
    mutationFn: () => heldBillsApi.create({ label: label.trim() || undefined, customerId: cart.customer?.isWalkIn ? null : (cart.customer?.id ?? null), payload: { lines: cart.lines, customer: cart.customer, cartDiscount: cart.cartDiscount } }),
    onSuccess: () => {
      cart.clear();
      setLabel('');
      void qc.invalidateQueries({ queryKey: ['held-bills'] });
      toast.success('Bill held');
      close();
    },
    onError: (e) => toast.error('Could not hold the bill', errorMessage(e)),
  });
  if (dialog !== 'hold') return null;
  return (
    <Modal
      open
      onClose={close}
      title="Hold bill"
      size="sm"
      footer={
        <Button loading={hold.isPending} onClick={() => hold.mutate()}>
          Hold
        </Button>
      }
    >
      <Field label="Label (who / why)">
        <Input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Lady in blue, forgot milk" onKeyDown={(e) => e.key === 'Enter' && hold.mutate()} />
      </Field>
    </Modal>
  );
}

export function RecallDialog() {
  const { dialog, close } = useSellUi();
  const cart = useCartStore();
  const qc = useQueryClient();
  const held = useQuery({ queryKey: ['held-bills'], queryFn: heldBillsApi.list, enabled: dialog === 'recall' });
  const [confirmReplace, setConfirmReplace] = useState<string | null>(null);
  const [hi, setHi] = useState(0);
  const bills = held.data ?? [];
  const pickBill = (id: string) => (cart.lines.length ? setConfirmReplace(id) : void recall(id));

  // Keyboard: ↑ ↓ choose, Enter recall, 1–9 recall that bill.
  useEffect(() => {
    if (dialog !== 'recall' || confirmReplace) return;
    const onKey = (e: KeyboardEvent) => {
      if (isLocked() || !bills.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setHi((h) => Math.max(0, Math.min(bills.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (bills[hi]) pickBill(bills[hi].id);
      } else if (/^[1-9]$/.test(e.key) && bills[Number(e.key) - 1]) {
        e.preventDefault();
        pickBill(bills[Number(e.key) - 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    if (dialog === 'recall') setHi(0);
  }, [dialog]);

  if (dialog !== 'recall') return null;
  const recall = async (id: string) => {
    const bill = held.data?.find((b) => b.id === id);
    if (!bill) return;
    const p = bill.payload as { lines?: CartLine[]; customer?: typeof cart.customer; cartDiscount?: Discount | null };
    cart.load({ lines: p.lines ?? [], customer: p.customer ?? null, cartDiscount: p.cartDiscount ?? null });
    try {
      await heldBillsApi.remove(id);
    } catch {
      /* already recalled elsewhere */
    }
    void qc.invalidateQueries({ queryKey: ['held-bills'] });
    close();
  };
  return (
    <Modal open onClose={close} title="Held bills" description="↑ ↓ choose · Enter recall · 1–9 quick pick" size="md">
      {held.isLoading ? (
        <Spinner />
      ) : !bills.length ? (
        <EmptyState title="No held bills" />
      ) : (
        <div className="divide-y divide-line">
          {bills.map((b, i) => {
            const lines = ((b.payload as { lines?: CartLine[] }).lines ?? []) as CartLine[];
            return (
              <button
                key={b.id}
                tabIndex={-1}
                onMouseEnter={() => setHi(i)}
                onClick={() => pickBill(b.id)}
                className={cn('flex w-full items-center gap-4 rounded-lg px-2 py-3 text-left hover:bg-zebra', i === hi && 'bg-accent-tint ring-1 ring-inset ring-accent/50')}
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-line font-mono text-[11px] text-muted">{i < 9 ? i + 1 : ''}</span>
                <div className="flex-1">
                  <p className="font-medium">{b.label || 'Held bill'}</p>
                  <p className="text-[12px] text-muted">
                    {lines.length} lines · {fmtTime(b.createdAt)}
                  </p>
                </div>
                <span className="font-semibold tabular-nums">{formatMoney(lines.reduce((a, l) => a + (l.linePrice ?? lineAmount(l.priceOverride ?? l.listPrice, l.qty)), 0))}</span>
              </button>
            );
          })}
        </div>
      )}
      <ConfirmDialog
        open={!!confirmReplace}
        onClose={() => setConfirmReplace(null)}
        title="Replace the current bill?"
        message="The bill on screen will be discarded. Hold it first if you need it."
        confirmLabel="Replace"
        danger
        onConfirm={() => {
          const id = confirmReplace!;
          setConfirmReplace(null);
          void recall(id);
        }}
      />
    </Modal>
  );
}

// ───────── Void current bill (Ctrl+Del) ─────────
export function VoidCartDialog() {
  const { dialog, close } = useSellUi();
  const clear = useCartStore((s) => s.clear);
  const can = useAuthStore((s) => s.permissions.has('sale.void'));
  if (dialog !== 'void') return null;
  return (
    <ConfirmDialog
      open
      onClose={close}
      title="Void this bill?"
      message="All items are removed from the screen. Nothing has been charged yet."
      confirmLabel="Void bill"
      danger
      requireReason
      onConfirm={async (reason) => {
        if (!can) {
          const token = await requestOverride({ permission: 'sale.void', reason: `Void open bill: ${reason}`, code: 'OVERRIDE_REQUIRED' });
          if (!token) return;
        }
        window.pos?.app.logError(`bill voided before payment: ${reason}`);
        clear();
        close();
        toast.info('Bill voided');
      }}
    />
  );
}
