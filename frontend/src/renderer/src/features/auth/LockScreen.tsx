import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { useAuthStore } from '@renderer/stores/authStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { PinForm } from './LoginPage';

/** Shown over everything after the idle timeout; the cart stays as it was. */
export function LockScreen() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const registerCode = useConfigStore((s) => s.config.registerCode);
  if (!user) return null;
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-sidebar/95 backdrop-blur-sm">
      <div className="w-[420px] rounded-panel bg-panel p-8">
        <div className="mb-4 flex items-center justify-center gap-2 text-muted">
          <Lock className="h-4 w-4" /> {t('auth.locked')}
        </div>
        <PinForm tile={{ id: user.id, name: user.name }} registerCode={registerCode} onBack={() => logout('manual')} />
      </div>
    </div>
  );
}
