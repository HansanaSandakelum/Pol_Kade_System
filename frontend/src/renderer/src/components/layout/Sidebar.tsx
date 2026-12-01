import { useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import dayjs from 'dayjs';
import {
  BarChart3,
  BookOpen,
  Cloud,
  CloudOff,
  Home,
  Landmark,
  LogOut,
  Lock,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  Settings,
  ShoppingBasket,
  ShoppingCart,
  Sun,
  Tags,
  Truck,
  UserRoundCog,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { initials } from '@renderer/lib/format';
import { useAuthStore } from '@renderer/stores/authStore';
import { useConnectionStore } from '@renderer/stores/connectionStore';
import { useUiStore } from '@renderer/stores/uiStore';
import { creditApi } from '@renderer/api/customers';
import { useSettingsData, useSyncStatus } from '@renderer/hooks/useAppData';
import { describeSync, type SyncTone } from '@renderer/lib/sync';

interface NavDef {
  to: string;
  key: string;
  icon: LucideIcon;
  any?: string[];
  badge?: number;
}

/** Floating dark menu: brand tile, navigation block, and a footer block (clock, status, theme, user). */
export function Sidebar() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggle = useUiStore((s) => s.toggleSidebar);
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const { user, role, permissions, logout, lock } = useAuthStore();
  const conn = useConnectionStore();
  const settings = useSettingsData();
  const can = (any?: string[]) => !any || any.some((p) => permissions.has(p));
  const credit = useQuery({ queryKey: ['credit', 'summary'], queryFn: creditApi.summary, enabled: can(['credit.give', 'credit.receive_payment']), refetchInterval: 120_000 });
  const online = conn.status === 'online';

  const items: NavDef[] = [
    { to: '/', key: 'home', icon: Home },
    { to: '/sell', key: 'sell', icon: ShoppingCart, any: ['sale.create'] },
    { to: '/sales', key: 'sales', icon: Receipt, any: ['sale.reprint', 'reports.view_all', 'reports.view_own'] },
    { to: '/credit', key: 'credit', icon: BookOpen, any: ['credit.give', 'credit.receive_payment'], badge: credit.data?.overdueCount },
    { to: '/reports', key: 'reporting', icon: BarChart3, any: ['reports.view_all', 'reports.view_own'] },
    { to: '/catalog', key: 'catalog', icon: Tags, any: ['catalog.manage'] },
    { to: '/inventory', key: 'inventory', icon: Package, any: ['inventory.adjust', 'inventory.stocktake_approve'] },
    { to: '/purchases', key: 'purchases', icon: Truck, any: ['purchases.manage'] },
    { to: '/customers', key: 'customers', icon: Users, any: ['customers.manage', 'credit.give'] },
    { to: '/expenses', key: 'expenses', icon: Wallet, any: ['expenses.manage', 'expenses.cash_out'] },
    { to: '/setup', key: 'setup', icon: Settings, any: ['settings.manage', 'users.manage', 'backup.manage'] },
  ];

  return (
    <aside className={cn('flex h-full shrink-0 flex-col gap-3 text-sidebar-text transition-[width] duration-200', collapsed ? 'w-16' : 'w-[224px]')}>
      {/* Brand */}
      <div className={cn('flex shrink-0 items-center gap-3 rounded-panel bg-sidebar', collapsed ? 'h-16 justify-center' : 'p-3')} title={settings?.shop.name}>
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-ink">
          <ShoppingBasket className="h-5 w-5" />
        </div>
        {!collapsed && (
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-[13.5px] font-medium leading-tight text-sidebar-text">{settings?.shop.name || 'GrocerEase POS'}</p>
            <p className="mt-0.5 text-[11px] text-sidebar-muted">Point of sale</p>
          </div>
        )}
      </div>

      {/* Navigation */}
      <nav className={cn('no-scrollbar min-h-0 flex-1 space-y-1.5 overflow-y-auto rounded-panel bg-sidebar py-3', collapsed ? 'px-3' : 'px-2.5')}>
        {items
          .filter((i) => can(i.any))
          .map((i) => (
            <NavLink
              key={i.to}
              to={i.to}
              end={i.to === '/'}
              title={collapsed ? t(`nav.${i.key}`) : undefined}
              className={({ isActive }) =>
                cn(
                  'relative flex h-10 items-center gap-3 rounded-xl text-[13.5px] font-medium transition-colors',
                  collapsed ? 'w-10 justify-center' : 'px-3',
                  isActive ? 'bg-sidebar-text text-sidebar' : collapsed ? 'bg-sidebar-active text-sidebar-text/80 hover:text-sidebar-text' : 'text-sidebar-text/75 hover:bg-sidebar-active hover:text-sidebar-text',
                )
              }
            >
              <i.icon className="h-[18px] w-[18px] shrink-0" />
              {!collapsed && <span className="flex-1 truncate">{t(`nav.${i.key}`)}</span>}
              {!!i.badge && (
                <span
                  className={cn(
                    'min-w-[18px] rounded-full bg-accent px-1.5 text-center text-[10px] font-semibold leading-[18px] text-accent-ink',
                    collapsed && 'absolute -right-1.5 -top-1.5 px-1',
                  )}
                >
                  {i.badge}
                </span>
              )}
            </NavLink>
          ))}
      </nav>

      {/* Footer: clock, status, theme, user */}
      <div className={cn('shrink-0 space-y-2 rounded-panel bg-sidebar', collapsed ? 'flex flex-col items-center px-2 py-3' : 'p-2.5')}>
        {!collapsed && (
          <div className="[@media(max-height:820px)]:hidden">
            <Clock />
          </div>
        )}
        <div className={cn('flex items-center gap-1 px-1', collapsed && 'flex-col')}>
          <span className={cn('flex flex-1 items-center gap-2 text-[12px] text-sidebar-muted', collapsed && 'justify-center py-1')} title={online ? t('nav.online') : t('nav.offline')}>
            <span className={cn('h-2 w-2 shrink-0 rounded-full', online ? 'bg-success shadow-[0_0_0_3px_rgb(var(--c-success)/0.25)]' : 'animate-pulse bg-danger')} />
            {!collapsed && (online ? t('nav.online') : t('nav.offline'))}
          </span>
          <SideIcon label={theme === 'dark' ? 'Light theme' : 'Dark theme'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </SideIcon>
          <SideIcon label={collapsed ? 'Expand menu' : 'Collapse menu'} onClick={toggle}>
            {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </SideIcon>
        </div>
        <CloudStatus collapsed={collapsed} canOpen={permissions.has('settings.manage')} onOpen={() => navigate('/setup?section=cloud')} />
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              className={cn(
                'flex w-full items-center gap-3 rounded-2xl p-1.5 text-left hover:bg-sidebar-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                collapsed ? 'justify-center' : 'bg-sidebar-active/70',
              )}
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[12px] font-semibold text-accent-dark">{initials(user?.name ?? '?')}</span>
              {!collapsed && (
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-sidebar-text">{user?.name}</span>
                  <span className="block truncate text-[11.5px] text-sidebar-muted">{role?.name}</span>
                </span>
              )}
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content side="top" align="start" sideOffset={8} className="z-50 min-w-[210px] rounded-[20px] border border-line/60 bg-card p-1.5 shadow-pop">
              <MenuItem icon={UserRoundCog} label={t('nav.switchUser')} onSelect={() => logout('manual')} />
              <MenuItem icon={Lock} label={t('nav.lock')} onSelect={() => lock()} />
              {permissions.has('session.open_close') && <MenuItem icon={Landmark} label={t('nav.closeShift')} onSelect={() => navigate('/register/close')} />}
              {permissions.has('session.open_close') && <MenuItem icon={Receipt} label="X-report" onSelect={() => navigate('/register/x-report')} />}
              <DropdownMenu.Separator className="my-1 h-px bg-line" />
              <MenuItem icon={LogOut} label={t('nav.logout')} onSelect={() => logout('manual')} />
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </aside>
  );
}

const TONE_DOT: Record<SyncTone, string> = {
  ok: 'bg-success',
  busy: 'animate-pulse bg-accent',
  warn: 'bg-warning',
  bad: 'animate-pulse bg-danger',
  off: 'bg-sidebar-muted',
};

/** Cloud sync state (only once this PC is connected to a cloud). Opens Setup → Cloud sync for admins. */
function CloudStatus({ collapsed, canOpen, onOpen }: { collapsed: boolean; canOpen: boolean; onOpen: () => void }) {
  const sync = useSyncStatus();
  if (!sync.data?.paired) return null;
  const d = describeSync(sync.data);
  const Icon = d.tone === 'warn' || d.tone === 'bad' ? CloudOff : Cloud;
  return (
    <button
      type="button"
      onClick={() => canOpen && onOpen()}
      title={`${d.label}\n${d.detail}`}
      aria-label={`${d.label}. ${d.detail}`}
      className={cn(
        'flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-[12px] text-sidebar-muted transition-colors',
        canOpen ? 'hover:bg-sidebar-active hover:text-sidebar-text' : 'cursor-default',
        collapsed && 'justify-center px-0',
      )}
    >
      <span className="relative shrink-0">
        <Icon className="h-4 w-4" />
        <span className={cn('absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-sidebar', TONE_DOT[d.tone])} />
      </span>
      {!collapsed && <span className="min-w-0 flex-1 truncate">{d.label}</span>}
    </button>
  );
}

function SideIcon({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className="rounded-full p-2 text-sidebar-muted transition-colors hover:bg-sidebar-active hover:text-sidebar-text" title={label} aria-label={label}>
      {children}
    </button>
  );
}

function Clock() {
  const [now, setNow] = useState(() => dayjs());
  useEffect(() => {
    const id = setInterval(() => setNow(dayjs()), 10_000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="rounded-2xl bg-sidebar-active/70 px-3 py-2.5">
      <p className="text-[20px] font-normal leading-none tabular-nums text-sidebar-text">{now.format('hh:mm A')}</p>
      <p className="mt-1 text-[12px] text-sidebar-muted">{now.format('ddd, D MMM YYYY')}</p>
    </div>
  );
}

function MenuItem({ icon: Icon, label, onSelect }: { icon: LucideIcon; label: string; onSelect: () => void }) {
  return (
    <DropdownMenu.Item onSelect={onSelect} className="flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink outline-none data-[highlighted]:bg-accent-tint">
      <Icon className="h-4 w-4 text-muted" />
      {label}
    </DropdownMenu.Item>
  );
}
