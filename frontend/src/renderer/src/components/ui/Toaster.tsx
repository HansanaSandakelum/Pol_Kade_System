import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { useToastStore } from '@renderer/stores/toastStore';

const icons = { success: CheckCircle2, error: XCircle, info: Info, warning: AlertTriangle };
const tones = { success: 'text-success', error: 'text-danger', info: 'text-info', warning: 'text-warning' };

export function Toaster() {
  const { toasts, dismiss } = useToastStore();
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-[100] flex w-[380px] flex-col gap-2" role="status" aria-live="polite">
      {toasts.map((t) => {
        const Icon = icons[t.kind];
        return (
          <div key={t.id} className="pointer-events-auto flex items-start gap-3 rounded-[20px] border border-line/60 bg-card p-4 shadow-pop">
            <Icon className={cn('mt-0.5 h-5 w-5 shrink-0', tones[t.kind])} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-ink">{t.title}</p>
              {t.description && <p className="mt-0.5 break-words text-[13px] text-muted">{t.description}</p>}
            </div>
            <button onClick={() => dismiss(t.id)} className="rounded-full p-1 text-muted hover:bg-ink/10 hover:text-ink" aria-label="Dismiss">
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
