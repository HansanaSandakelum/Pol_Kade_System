import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useUiStore } from '@renderer/stores/uiStore';
import { cn } from '@renderer/lib/cn';
import { Sidebar } from './Sidebar';
import { ReceiptPreviewDialog } from '@renderer/features/receipts/ReceiptPreviewDialog';

/** Turn the window's full screen on/off: Electron window when running as the app, the browser API otherwise. */
export function setWindowFullscreen(on: boolean) {
  if (window.pos?.app.setFullscreen) return window.pos.app.setFullscreen(on);
  try {
    if (on && !document.fullscreenElement) void document.documentElement.requestFullscreen();
    if (!on && document.fullscreenElement) void document.exitFullscreen();
  } catch {
    /* not allowed here — the sidebar is still hidden */
  }
}

/** Floating dark menu on the pale app ground; pages lay their white cards straight on the ground. */
export function AppShell() {
  const { pathname } = useLocation();
  const sellFocus = useUiStore((s) => s.sellFocus);
  // Till mode applies only on the Sell page; anywhere else the normal layout comes back.
  const focus = sellFocus && pathname === '/sell';

  useEffect(() => {
    setWindowFullscreen(focus);
  }, [focus]);

  return (
    <div className={cn('flex h-screen w-screen overflow-hidden bg-canvas', focus ? 'p-3' : 'gap-4 p-4')}>
      {!focus && <Sidebar />}
      <main className="h-full min-w-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>
      <ReceiptPreviewDialog />
    </div>
  );
}

/** Standard page padding wrapper. */
export function Page({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1600px] px-1 pb-6 pt-1 ${className}`}>{children}</div>;
}
