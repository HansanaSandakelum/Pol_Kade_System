import { useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { Button } from './Button';
import { Textarea } from './Inputs';

export function Modal({ open, onClose, title, description, children, footer, size = 'md', className }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full' | 'screen';
  className?: string;
}) {
  const w = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl', full: 'max-w-[1200px] h-[92vh]', screen: 'max-w-none h-[calc(100vh-32px)] max-h-[calc(100vh-32px)]' }[size];
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[rgb(20_18_30/0.45)] backdrop-blur-[3px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cn('fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[28px] bg-card shadow-pop focus:outline-none', w, className)}
        >
          <div className="flex items-start justify-between gap-4 px-6 pb-3 pt-5">
            <div>
              <Dialog.Title className="text-lg font-medium text-ink">{title}</Dialog.Title>
              {description && <Dialog.Description className="mt-0.5 text-sm text-muted">{description}</Dialog.Description>}
            </div>
            <Dialog.Close className="rounded-full bg-raised p-2 text-muted hover:bg-ink/10 hover:text-ink" aria-label="Close">
              <X className="h-5 w-5" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-2">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-line/60 px-6 py-4">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Drawer({ open, onClose, title, children, footer, width = 520, fullScreen = false }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; width?: number; fullScreen?: boolean }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[rgb(20_18_30/0.4)] backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className={fullScreen ? 'fixed inset-0 z-50 flex flex-col bg-card shadow-pop focus:outline-none' : 'fixed inset-y-0 right-0 z-50 flex max-w-[95vw] flex-col rounded-l-[28px] bg-card shadow-pop focus:outline-none'}
          style={fullScreen ? undefined : { width }}
        >
          <div className="flex items-center justify-between px-6 pb-3 pt-5">
            <Dialog.Title className="text-lg font-medium text-ink">{title}</Dialog.Title>
            <Dialog.Close className="rounded-full bg-raised p-2 text-muted hover:bg-ink/10 hover:text-ink" aria-label="Close">
              <X className="h-5 w-5" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-2">{children}</div>
          {footer && <div className="flex justify-end gap-2 border-t border-line/60 px-6 py-4">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Confirmation with optional required reason. */
export function ConfirmDialog({ open, onClose, onConfirm, title, message, confirmLabel = 'Confirm', danger, requireReason, loading }: {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  requireReason?: boolean;
  loading?: boolean;
}) {
  const [reason, setReason] = useState('');
  const ok = !requireReason || reason.trim().length >= 3;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button autoFocus={!requireReason} variant={danger ? 'danger' : 'primary'} disabled={!ok} loading={loading} onClick={() => onConfirm(reason.trim())}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {message && <div className="text-sm text-ink">{message}</div>}
      {requireReason && (
        <div className="mt-4">
          <label className="mb-1.5 block text-label font-medium text-muted">Reason (required) — Enter to confirm</label>
          <Textarea
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              // Enter confirms, Shift+Enter makes a new line
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (ok && !loading) onConfirm(reason.trim());
              }
            }}
            placeholder="Why?"
          />
        </div>
      )}
    </Modal>
  );
}
