import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input } from '@renderer/components/ui';
import { authApi } from '@renderer/api/auth';
import { errorMessage } from '@renderer/api/client';
import { useAuthStore } from '@renderer/stores/authStore';
import { toast } from '@renderer/stores/toastStore';

const schema = z
  .object({ currentPassword: z.string().min(1, 'Required'), newPassword: z.string().min(8, 'At least 8 characters'), repeat: z.string() })
  .refine((v) => v.newPassword === v.repeat, { path: ['repeat'], message: 'Passwords do not match' })
  .refine((v) => v.newPassword !== v.currentPassword, { path: ['newPassword'], message: 'Choose a different password' });

export function ChangePasswordPage() {
  const { t } = useTranslation();
  const { setMustChangePassword, logout } = useAuthStore();
  const { register, handleSubmit, formState } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
  return (
    <div className="flex h-screen items-center justify-center bg-sidebar p-8">
      <form
        className="w-full max-w-md rounded-panel bg-panel p-8"
        onSubmit={handleSubmit(async (v) => {
          try {
            await authApi.changePassword(v.currentPassword, v.newPassword);
            setMustChangePassword(false);
            toast.success('Password changed');
          } catch (e) {
            toast.error('Could not change password', errorMessage(e));
          }
        })}
      >
        <h1 className="text-2xl font-bold tracking-tight">{t('auth.changePassword')}</h1>
        <p className="mt-1 text-sm text-muted">{t('auth.changePasswordHint')}</p>
        <div className="mt-6 space-y-4">
          <Field label={t('auth.currentPassword')} error={formState.errors.currentPassword?.message}>
            <Input type="password" autoFocus {...register('currentPassword')} />
          </Field>
          <Field label={t('auth.newPassword')} error={formState.errors.newPassword?.message}>
            <Input type="password" {...register('newPassword')} />
          </Field>
          <Field label={t('auth.repeatPassword')} error={formState.errors.repeat?.message}>
            <Input type="password" {...register('repeat')} />
          </Field>
        </div>
        <div className="mt-6 flex gap-2">
          <Button variant="secondary" onClick={() => logout('manual')}>
            {t('nav.logout')}
          </Button>
          <Button type="submit" className="flex-1" loading={formState.isSubmitting}>
            {t('auth.save')}
          </Button>
        </div>
      </form>
    </div>
  );
}
