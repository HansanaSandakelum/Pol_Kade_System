import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as Dialog from '@radix-ui/react-dialog';
import { KeyRound, Lock, LogOut } from 'lucide-react';
import { useAuthStore } from '@renderer/stores/authStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { PasswordForm, PinForm } from './LoginPage';

/**
 * Shown over everything after the idle timeout (or Lock); the cart and any open popup stay as they were.
 * It is a Radix dialog so it stacks above other open dialogs (they block clicks outside themselves)
 * and traps focus — keys typed here never reach the page underneath.
 */
export function LockScreen() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const registerCode = useConfigStore((s) => s.config.registerCode);
  const [mode, setMode] = useState<'pin' | 'password'>('pin');

  // Take focus out of the page (e.g. the scan box) so typed digits can't land there.
  useEffect(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
  }, []);

  if (!user) return null;
  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90] bg-sidebar/95 backdrop-blur-sm" />
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          className="fixed left-1/2 top-1/2 z-[91] w-[420px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-panel bg-panel p-8 focus:outline-none"
        >
          <Dialog.Title className="mb-4 flex items-center justify-center gap-2 text-sm font-normal text-muted">
            <Lock className="h-4 w-4" /> {t('auth.locked')}
          </Dialog.Title>
          {mode === 'pin' ? (
            <PinForm tile={{ id: user.id, name: user.name }} registerCode={registerCode} escapeToBack={false} />
          ) : (
            <PasswordForm registerCode={registerCode} defaultUsername={user.username} onBack={() => setMode('pin')} />
          )}
          <div className="mt-5 flex items-center justify-between border-t border-line/70 pt-4 text-sm">
            {mode === 'pin' ? (
              <button type="button" onClick={() => setMode('password')} className="inline-flex items-center gap-1.5 font-medium text-accent hover:text-accent-dark">
                <KeyRound className="h-4 w-4" /> {t('auth.usePassword')}
              </button>
            ) : (
              <span />
            )}
            <button type="button" onClick={() => logout('manual')} className="inline-flex items-center gap-1.5 text-muted hover:text-ink">
              <LogOut className="h-4 w-4" /> {t('auth.otherUser')}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
