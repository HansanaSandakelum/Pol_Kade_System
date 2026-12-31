import { Navigate, Route, Routes } from 'react-router-dom';
import type { ReactElement } from 'react';
import { AppShell } from './components/layout/AppShell';
import { EmptyState } from './components/ui';
import { useAuthStore } from './stores/authStore';
import { HomePage } from './features/dashboard/HomePage';
import { SellPage } from './features/sell/SellPage';
import { SalesHistoryPage } from './features/sales/SalesHistoryPage';
import { CloseRegisterPage, XReportPage } from './features/session/SessionPages';
import { CreditPage } from './features/credit/CreditPage';
import { CreditAccountPage } from './features/credit/CreditAccountPage';
import { CustomersPage } from './features/customers/CustomersPage';
import { CatalogPage } from './features/catalog/CatalogPage';
import { InventoryPage } from './features/inventory/InventoryPage';
import { PurchasesPage } from './features/purchases/PurchasesPage';
import { ExpensesPage } from './features/expenses/ExpensesPage';
import { ReportsPage } from './features/reports/ReportsPage';
import { SetupPage } from './features/setup/SetupPage';
import { ShortcutsOverlay } from './features/sell/ShortcutsOverlay';

/** Route guard: renders when the user holds any of the permissions. */
function Guard({ any, children }: { any: string[]; children: ReactElement }) {
  const perms = useAuthStore((s) => s.permissions);
  if (!any.some((p) => perms.has(p))) return <EmptyState title="Not available for your role" description="Ask a manager or the owner." />;
  return children;
}

export function AppRoutes() {
  return (
    <>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="sell" element={<Guard any={['sale.create']}><SellPage /></Guard>} />
          <Route path="register/close" element={<Guard any={['session.open_close']}><CloseRegisterPage /></Guard>} />
          <Route path="register/x-report" element={<Guard any={['session.open_close']}><XReportPage /></Guard>} />
          <Route path="sales" element={<Guard any={['sale.reprint', 'reports.view_all', 'reports.view_own']}><SalesHistoryPage /></Guard>} />
          <Route path="credit" element={<Guard any={['credit.give', 'credit.receive_payment']}><CreditPage /></Guard>} />
          <Route path="credit/:customerId" element={<Guard any={['credit.give', 'credit.receive_payment']}><CreditAccountPage /></Guard>} />
          <Route path="customers" element={<Guard any={['customers.manage', 'credit.give']}><CustomersPage /></Guard>} />
          <Route path="catalog" element={<Guard any={['catalog.manage']}><CatalogPage /></Guard>} />
          <Route path="inventory" element={<Guard any={['inventory.adjust', 'inventory.stocktake_approve']}><InventoryPage /></Guard>} />
          <Route path="purchases" element={<Guard any={['purchases.manage']}><PurchasesPage /></Guard>} />
          <Route path="expenses" element={<Guard any={['expenses.manage', 'expenses.cash_out']}><ExpensesPage /></Guard>} />
          <Route path="reports" element={<Guard any={['reports.view_all', 'reports.view_own']}><ReportsPage /></Guard>} />
          <Route path="setup" element={<SetupPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      <ShortcutsOverlay />
    </>
  );
}
