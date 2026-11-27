import { useEffect, useState } from 'react';
import { HashRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18n from './i18n';
import { ErrorBoundary } from './components/layout/ErrorBoundary';
import { ConnectionGate } from './components/layout/ConnectionGate';
import { Spinner, Toaster } from './components/ui';
import { LoginPage } from './features/auth/LoginPage';
import { LockScreen } from './features/auth/LockScreen';
import { ChangePasswordPage } from './features/auth/ChangePasswordPage';
import { ManagerOverrideDialog } from './features/auth/ManagerOverrideDialog';
import { CustomerDisplayPage } from './features/sell/CustomerDisplayPage';
import { AppRoutes } from './routes';
import { setBaseUrl } from './api/client';
import { useConfigStore } from './stores/configStore';
import { useAuthStore } from './stores/authStore';
import { useIdleLock, useSettings } from './hooks/useAppData';
import { useProductIndex } from './api/productIndex';
import { setDateFormat } from './lib/format';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 20_000 },
    mutations: { retry: 0 },
  },
});

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <HashRouter>
          <Root />
        </HashRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

function Root() {
  const location = useLocation();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void useConfigStore
      .getState()
      .load()
      .then((cfg) => {
        setBaseUrl(cfg.backendUrl);
        void i18n.changeLanguage(cfg.language);
        setDateFormat('DD MMM YYYY');
        setReady(true);
      });
  }, []);

  if (!ready) return <Spinner className="h-screen" />;
  // The customer-facing second screen is a separate window with its own route and no login.
  if (location.pathname === '/display') return <CustomerDisplayPage />;
  return (
    <ConnectionGate>
      <Authed />
      <Toaster />
    </ConnectionGate>
  );
}

function Authed() {
  const { token, locked, mustChangePassword } = useAuthStore();
  const settings = useSettings();
  useIdleLock(settings.data?.security.idleLockMinutes);
  const refreshIndex = useProductIndex((s) => s.refresh);

  // Product cache for instant scanning: full load at login, deltas every 2 min, full refresh every 15 min.
  useEffect(() => {
    if (!token) return;
    void refreshIndex(true);
    let n = 0;
    const iv = setInterval(() => void refreshIndex(++n % 8 === 0), 120_000);
    return () => clearInterval(iv);
  }, [token, refreshIndex]);

  if (!token) return <LoginPage />;
  if (mustChangePassword) return <ChangePasswordPage />;
  return (
    <>
      <AppRoutes />
      <ManagerOverrideDialog />
      {locked && <LockScreen />}
    </>
  );
}
