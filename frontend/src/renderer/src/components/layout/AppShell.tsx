import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';

/** Sidebar on the app background + one rounded working panel. */
export function AppShell() {
  return (
    <div className="flex h-screen w-screen overflow-hidden bg-sidebar">
      <Sidebar />
      <div className="min-w-0 flex-1 py-2 pr-2">
        <main className="h-full overflow-y-auto rounded-panel border border-line/70 bg-panel">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** Standard page padding wrapper. */
export function Page({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1600px] p-6 ${className}`}>{children}</div>;
}
