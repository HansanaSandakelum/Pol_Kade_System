import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { Search, UserPlus, Wallet } from 'lucide-react';
import { Badge, Button, Field, Input, Modal, MoneyInput, Spinner } from '@renderer/components/ui';
import { customersApi } from '@renderer/api/customers';
import { errorMessage } from '@renderer/api/client';
import { useCartStore } from '@renderer/stores/cartStore';
import { toast } from '@renderer/stores/toastStore';
import { useSettingsData } from '@renderer/hooks/useAppData';
import { formatMoney } from '@renderer/lib/money';
import { cn } from '@renderer/lib/cn';
import type { Customer } from '@renderer/types/api';
import { useSellUi } from './sellStore';

const phoneRe = /^0\d{9}$/;

export function CustomerDialog() {
  const { dialog, close } = useSellUi();
  const setCustomer = useCartStore((s) => s.setCustomer);
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<'search' | 'new' | 'credit'>('search');
  const list = useQuery({
    queryKey: ['customers', 'pick', q],
    queryFn: () => customersApi.list({ search: q, pageSize: 20 }),
    enabled: dialog === 'customer' && mode === 'search',
  });
  // row 0 is walk-in, then the search results
  const [hi, setHi] = useState(0);
  const results = list.data?.items ?? [];
  if (dialog !== 'customer') return null;

  const choose = (c: Pick<Customer, 'id' | 'name' | 'phone' | 'isWalkInDefault'>) => {
    setCustomer({ id: c.id, name: c.name, phone: c.phone, isWalkIn: c.isWalkInDefault });
    setQ('');
    setMode('search');
    close();
  };

  return (
    <Modal open onClose={() => (setMode('search'), close())} title={mode === 'search' ? 'Customer' : mode === 'new' ? 'New customer' : 'Register for credit'} size="lg">
      {mode === 'search' && (
        <>
          <div className="flex gap-2">
            <div className="flex-1">
              <Input
                autoFocus
                leading={<Search className="h-4 w-4" />}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setHi(e.target.value ? 1 : 0);
                }}
                onKeyDown={(e) => {
                  const last = results.length;
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    setHi((h) => Math.max(0, Math.min(last, h + (e.key === 'ArrowDown' ? 1 : -1))));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    if (hi === 0) {
                      setCustomer(null);
                      close();
                    } else if (results[hi - 1]) choose(results[hi - 1]);
                  } else if (e.ctrlKey && e.key.toLowerCase() === 'n') {
                    e.preventDefault();
                    setMode('new');
                  } else if (e.ctrlKey && e.key.toLowerCase() === 'k') {
                    e.preventDefault();
                    setMode('credit');
                  }
                }}
                placeholder="Phone number or name — ↑ ↓ choose · Enter select"
              />
            </div>
            <Button variant="secondary" icon={<UserPlus className="h-4 w-4" />} onClick={() => setMode('new')} kbd="Ctrl+N">
              New customer
            </Button>
            <Button variant="soft" icon={<Wallet className="h-4 w-4" />} onClick={() => setMode('credit')} kbd="Ctrl+K">
              Quick credit
            </Button>
          </div>
          <div className="mt-4 divide-y divide-line rounded-panel bg-card">
            <button onMouseEnter={() => setHi(0)} onClick={() => (setCustomer(null), close())} className={cn('flex w-full items-center px-4 py-3 text-left hover:bg-zebra', hi === 0 && 'bg-accent-tint')}>
              <span className="font-medium">Walk-in Customer</span>
            </button>
            {list.isLoading ? (
              <Spinner />
            ) : (
              results.map((c, i) => (
                <button key={c.id} onMouseEnter={() => setHi(i + 1)} onClick={() => choose(c)} className={cn('flex w-full items-center gap-4 px-4 py-3 text-left hover:bg-zebra', hi === i + 1 && 'bg-accent-tint')}>
                  <span className="flex-1">
                    <span className="block font-medium">{c.name}</span>
                    <span className="block text-[12px] text-muted">
                      {c.phone ?? 'No phone'}
                      {c.group ? ` · ${c.group.name}` : ''}
                    </span>
                  </span>
                  {c.creditAccount && (
                    <span className="text-right text-[12px]">
                      <Badge tone={c.creditAccount.blocked ? 'dark' : c.creditAccount.status === 'overdue' ? 'red' : 'green'}>Credit</Badge>
                      <span className="mt-0.5 block text-muted">Owes {formatMoney(c.creditAccount.balance)}</span>
                    </span>
                  )}
                </button>
              ))
            )}
          </div>
        </>
      )}
      {mode === 'new' && <NewCustomerForm onDone={choose} onCancel={() => setMode('search')} />}
      {mode === 'credit' && <QuickCreditForm onDone={(c) => choose(c)} onCancel={() => setMode('search')} />}
    </Modal>
  );
}

function NewCustomerForm({ onDone, onCancel }: { onDone: (c: Customer) => void; onCancel: () => void }) {
  const settings = useSettingsData();
  const [creditLimit, setCreditLimit] = useState<number | null>(null);
  const schema = z.object({ name: z.string().min(2, 'Name is required'), phone: z.string().trim().min(1, 'Mobile number is required').regex(phoneRe, '10 digits, e.g. 0771234567'), email: z.string().email().or(z.literal('')) });
  const { register, handleSubmit, formState } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { name: '', phone: '', email: '' } });
  return (
    <form
      className="space-y-4"
      onSubmit={handleSubmit(async (v) => {
        try {
          const c = await customersApi.create({ name: v.name, phone: v.phone.trim(), email: v.email || null, creditLimit: creditLimit ?? undefined });
          toast.success('Customer added');
          onDone(c);
        } catch (e) {
          toast.error('Not saved', errorMessage(e));
        }
      })}
    >
      <p className="rounded-lg bg-accent-tint px-3 py-2 text-sm text-accent-dark">
        Every customer gets a credit account. Leave the limit empty to use the default {formatMoney(settings?.credit.defaultLimit)}.
      </p>
      <Field label="Name" required error={formState.errors.name?.message}>
        <Input autoFocus {...register('name')} />
      </Field>
      <Field label="Mobile" required error={formState.errors.phone?.message}>
        <Input inputMode="tel" {...register('phone')} placeholder="07XXXXXXXX" />
      </Field>
      <Field label="Email" error={formState.errors.email?.message}>
        <Input {...register('email')} />
      </Field>
      <Field label="Credit limit" hint={`Empty = default ${formatMoney(settings?.credit.defaultLimit)}`}>
        <MoneyInput value={creditLimit} onChange={setCreditLimit} placeholder={formatMoney(settings?.credit.defaultLimit)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Back
        </Button>
        <Button type="submit" loading={formState.isSubmitting}>
          Save & select
        </Button>
      </div>
    </form>
  );
}

/** Quick credit registration (walk-in → named credit customer). Name + mobile are enough. */
export function QuickCreditForm({ onDone, onCancel, defaultName = '' }: { onDone: (c: Customer) => void; onCancel?: () => void; defaultName?: string }) {
  const settings = useSettingsData();
  const requireNic = settings?.credit.requireNic ?? false;
  const schema = z.object({
    name: z.string().min(2, 'Name is required'),
    phone: z.string().regex(phoneRe, '10 digits, e.g. 0771234567'),
    nic: requireNic ? z.string().regex(/^(\d{9}[VvXx]|\d{12})$/, 'NIC like 912345678V or 199123456789') : z.string().optional(),
    address: z.string().optional(),
  });
  const [limit, setLimit] = useState<number | null>(settings?.credit.defaultLimit ?? 500000);
  const { register, handleSubmit, formState } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { name: defaultName, phone: '', nic: '', address: '' } });
  return (
    <form
      className="space-y-4"
      onSubmit={handleSubmit(async (v) => {
        try {
          const r = await customersApi.quickCredit({ name: v.name.trim(), phone: v.phone, nic: v.nic || undefined, address: v.address || undefined, limit: limit ?? undefined });
          toast.success(r.existing ? 'Existing credit customer selected' : 'Credit account created', `${r.customer.name} · limit ${formatMoney(r.customer.credit?.creditLimit)}`);
          onDone(r.customer);
        } catch (e) {
          toast.error('Could not register for credit', errorMessage(e));
        }
      })}
    >
      <p className="rounded-lg bg-accent-tint px-3 py-2 text-sm text-accent-dark">Credit is never anonymous — takes about 10 seconds. The sale continues straight away.</p>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Name" required error={formState.errors.name?.message}>
          <Input autoFocus {...register('name')} />
        </Field>
        <Field label="Mobile" required error={formState.errors.phone?.message}>
          <Input inputMode="tel" {...register('phone')} placeholder="07XXXXXXXX" />
        </Field>
        <Field label="NIC" required={requireNic} error={formState.errors.nic?.message}>
          <Input {...register('nic')} />
        </Field>
        <Field label="Credit limit" hint={`Default ${formatMoney(settings?.credit.defaultLimit)} · higher needs a manager`}>
          <MoneyInput value={limit} onChange={setLimit} />
        </Field>
      </div>
      <Field label="Address">
        <Input {...register('address')} />
      </Field>
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            Back
          </Button>
        )}
        <Button type="submit" loading={formState.isSubmitting}>
          Register & continue
        </Button>
      </div>
    </form>
  );
}
