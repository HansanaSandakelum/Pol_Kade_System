import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';

/** Floating dark menu on the pale app ground; pages lay their white cards straight on the ground. */
export function AppShell() {
  return (
    <div className="flex h-screen w-screen gap-4 overflow-hidden bg-canvas p-4">
      <Sidebar />
      <main className="h-full min-w-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>
    </div>
  );
}

/** Standard page padding wrapper. */
export function Page({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1600px] px-1 pb-6 pt-1 ${className}`}>{children}</div>;
}
