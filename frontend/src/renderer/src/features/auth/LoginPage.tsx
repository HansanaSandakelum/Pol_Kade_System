import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, KeyRound, ShoppingBasket } from 'lucide-react';
import { Button, Input, Label, Numpad, Spinner } from '@renderer/components/ui';
import { authApi } from '@renderer/api/auth';
import { ApiError, errorMessage } from '@renderer/api/client';
import { useAuthStore } from '@renderer/stores/authStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { initials } from '@renderer/lib/format';
import type { LoginTile } from '@renderer/types/api';

export function LoginPage() {
  const { t } = useTranslation();
  const registerCode = useConfigStore((s) => s.config.registerCode);
  const reason = useAuthStore((s) => s.logoutReason);
  const tiles = useQuery({ queryKey: ['login-tiles'], queryFn: authApi.usersForLogin });
  const [selected, setSelected] = useState<LoginTile | null>(null);
  const [mode, setMode] = useState<'pin' | 'password'>('pin');

  return (
    <div className="flex h-screen w-screen gap-4 bg-canvas p-4">
      <div className="flex w-[400px] shrink-0 flex-col justify-between rounded-panel bg-sidebar p-10 text-sidebar-text">
        <div>
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent text-accent-ink">
            <ShoppingBasket className="h-6 w-6" />
          </div>
          <h1 className="mt-8 text-[32px] font-normal leading-tight tracking-tight text-sidebar-text">GrocerEase POS</h1>
          <p className="mt-2 text-sidebar-muted">Register {registerCode}</p>
        </div>
        <p className="text-[12px] text-sidebar-muted">Offline · all data stays on this PC</p>
      </div>
      <div className="flex flex-1 items-center justify-center overflow-y-auto rounded-panel bg-card p-10">
        <div className="w-full max-w-[560px]">
          {reason === 'expired' && <p className="mb-4 rounded-xl bg-warning-tint px-4 py-2 text-sm text-warning">{t('auth.expired')}</p>}
          {mode === 'password' ? (
            <PasswordForm registerCode={registerCode} onBack={() => setMode('pin')} />
          ) : selected ? (
            <PinForm tile={selected} registerCode={registerCode} onBack={() => setSelected(null)} />
          ) : (
            <>
              <h2 className="text-[28px] font-normal tracking-tight text-ink">{t('auth.whoIsSelling')}</h2>
              <p className="mt-1 text-sm text-muted">Tap your name, then enter your PIN.</p>
              {tiles.isLoading ? (
                <Spinner />
              ) : tiles.isError ? (
                <p className="mt-6 rounded-xl bg-danger-tint px-4 py-3 text-sm text-danger">Could not load the users: {errorMessage(tiles.error)}</p>
              ) : (tiles.data ?? []).length === 0 ? (
                <p className="mt-6 rounded-xl bg-raised px-4 py-3 text-sm text-muted">No user has a PIN yet. Log in with your username and password below, then add PINs in Setup → Users.</p>
              ) : (
                <div className="mt-6 grid grid-cols-3 gap-3">
                  {(tiles.data ?? []).map((u) => (
                    <button
                      key={u.id}
                      onClick={() => setSelected(u)}
                      className="flex flex-col items-start gap-6 rounded-[20px] bg-raised p-4 text-left text-ink transition-[transform,background-color] hover:-translate-y-0.5 hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-lg font-semibold text-accent-dark">{u.initials || initials(u.name)}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-[15px] font-medium">{u.name}</span>
                        <span className="block text-[12px] text-muted">{u.role}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <button onClick={() => setMode('password')} className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-accent hover:text-accent-dark">
                <KeyRound className="h-4 w-4" /> {t('auth.usePassword')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function PinForm({
  tile,
  registerCode,
  onBack,
  onSuccess,
  escapeToBack = true,
}: {
  tile: { id: string; name: string };
  registerCode: string;
  onBack?: () => void;
  onSuccess?: () => void;
  /** Escape goes back (login screen); off on the lock screen so a stray Escape doesn't log out */
  escapeToBack?: boolean;
}) {
  const { t } = useTranslation();
  const login = useAuthStore((s) => s.login);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (p = pin) => {
    if (p.length < 4 || busy) return;
    setBusy(true);
    setError(null);
    try {
      login(await authApi.loginPin(tile.id, p, registerCode));
      onSuccess?.();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'UNAUTHORIZED' ? t('auth.wrongPin') : errorMessage(e));
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) setPin((p) => (p + e.key).slice(0, 8));
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
      else if (e.key === 'Enter') {
        // stops Enter from also "clicking" the numpad key that has focus
        e.preventDefault();
        void submit();
      }
      else if (e.key === 'Escape' && escapeToBack) onBack?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="mx-auto max-w-[340px]">
      {onBack && (
        <button onClick={onBack} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
          <ArrowLeft className="h-4 w-4" /> {t('auth.otherUser')}
        </button>
      )}
      <div className="flex flex-col items-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-accent-soft text-xl font-semibold text-accent-dark">{initials(tile.name)}</span>
        <p className="mt-3 text-lg font-medium text-ink">{tile.name}</p>
        <p className="text-sm text-muted">{t('auth.enterPin')}</p>
      </div>
      <div className="my-6 flex justify-center gap-3">
        {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
          <span key={i} className={`h-4 w-4 rounded-full transition-colors ${i < pin.length ? 'bg-accent' : 'border-2 border-line'}`} />
        ))}
      </div>
      {error && <p className="mb-3 text-center text-sm font-medium text-danger">{error}</p>}
      <Numpad value={pin} decimals={0} onChange={(v) => setPin(v.slice(0, 8))} />
      <Button className="mt-3 w-full" size="lg" loading={busy} disabled={pin.length < 4} onClick={() => void submit()}>
        {t('auth.login')}
      </Button>
    </div>
  );
}

export function PasswordForm({ registerCode, onBack, defaultUsername = '' }: { registerCode: string; onBack: () => void; defaultUsername?: string }) {
  const { t } = useTranslation();
  const login = useAuthStore((s) => s.login);
  const [username, setUsername] = useState(defaultUsername);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="mx-auto max-w-[380px]"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          login(await authApi.loginPassword(username.trim(), password, registerCode));
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> {t('auth.usePin')}
      </button>
      <h2 className="mb-6 text-[28px] font-normal tracking-tight text-ink">{t('auth.login')}</h2>
      <Label htmlFor="u">{t('auth.username')}</Label>
      <Input id="u" autoFocus={!defaultUsername} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
      <Label htmlFor="p" className="mt-4">
        {t('auth.password')}
      </Label>
      <Input id="p" type="password" autoFocus={!!defaultUsername} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
      {error && <p className="mt-3 text-sm text-danger">{error}</p>}
      <Button type="submit" size="lg" className="mt-6 w-full" loading={busy} disabled={!username || !password}>
        {t('auth.login')}
      </Button>
    </form>
  );
}
