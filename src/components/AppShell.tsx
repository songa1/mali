import React from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  CheckSquare,
  Home,
  Moon,
  PieChart,
  Plus,
  Sun,
  User,
  Wallet,
  WifiOff,
} from 'lucide-react';
import { strings } from '@shared/i18n';
import { useOnlineStatus } from '../hooks/usePWAInstall';
import { useUiStore } from '../store/uiStore';
import { Logo } from './Logo';

interface AppShellProps {
  unreadCount: number;
  onOpenNotifications: () => void;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  unreadCount,
  onOpenNotifications,
  children,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const isOnline = useOnlineStatus();
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);

  const cycleTheme = () => {
    const order = ['system', 'light', 'dark'] as const;
    const next = order[(order.indexOf(theme) + 1) % order.length];
    setTheme(next);
  };

  const navItems = [
    { to: '/', label: strings.nav.home, icon: Home, exact: true },
    { to: '/budget', label: strings.nav.budget, icon: Wallet },
    { to: '/tasks', label: strings.nav.tasks, icon: CheckSquare },
    { to: '/me', label: strings.nav.me, icon: User },
  ];

  const isActivePath = (to: string, exact?: boolean) => {
    if (exact) return location.pathname === '/';
    return location.pathname.startsWith(to);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F8FA] dark:bg-[#0B0F14] text-slate-900 dark:text-slate-100">
      {/* Compact Sticky Header (56px, respects 15% mobile sticky cap alongside 64px bottom bar) */}
      <header className="sticky top-0 z-30 h-14 pt-safe bg-white/90 dark:bg-[#131922]/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-5xl mx-auto h-full px-4 md:px-6 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 min-h-[44px]"
          >
            <Logo size={28} />
            <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {strings.appName}
            </span>
          </button>

          {/* Desktop Center Navigation */}
          <nav aria-label="Primary" className="hidden md:flex items-center gap-6">
            {navItems.map((item) => {
              const active = isActivePath(item.to, item.exact);
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={`text-sm font-medium whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                    active
                      ? 'border-[#0D7A5F] text-[#0D7A5F] dark:text-emerald-400 dark:border-emerald-400'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {item.label}
                </NavLink>
              );
            })}
            <NavLink
              to="/reports"
              className={`text-sm font-medium whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors inline-flex items-center gap-1.5 ${
                isActivePath('/reports')
                  ? 'border-[#0D7A5F] text-[#0D7A5F] dark:text-emerald-400 dark:border-emerald-400'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <PieChart className="w-3.5 h-3.5" />
              Reports
            </NavLink>
          </nav>

          {/* Right Actions */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={cycleTheme}
              aria-label={`Theme: ${theme}`}
              title={`Theme: ${theme}`}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {theme === 'dark' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onOpenNotifications}
              aria-label={`Alerts (${unreadCount} unread)`}
              className="relative min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <Bell className="w-5 h-5" />
              {unreadCount > 0 && (
                <span className="absolute top-2 right-2 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[10px] font-semibold flex items-center justify-center tabular-nums">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => openAddSheet()}
              className="hidden md:inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 ml-1"
            >
              <Plus className="w-4 h-4" />
              {strings.nav.add}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 md:px-6 pt-5 pb-24 md:pb-12">
        {!isOnline && (
          <div className="mb-4 flex items-center gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-3.5 py-2 text-xs font-medium text-amber-800 dark:text-amber-200">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>Offline mode — entries are saved locally and will sync automatically.</span>
          </div>
        )}
        {children}
      </main>

      {/* Toasts & Undo Bar */}
      {toasts.length > 0 && (
        <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-2rem)] max-w-md space-y-2 pointer-events-none">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="pointer-events-auto flex items-center justify-between gap-3 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-3 shadow-lg text-sm"
            >
              <span className="truncate">{toast.message}</span>
              <div className="flex items-center gap-2 shrink-0">
                {toast.onUndo && (
                  <button
                    type="button"
                    onClick={() => {
                      void toast.onUndo?.();
                      dismissToast(toast.id);
                    }}
                    className="font-semibold text-emerald-400 dark:text-[#0D7A5F] px-2 py-1"
                  >
                    {toast.undoLabel || 'Undo'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Mobile Bottom Sticky Navigation (5 slots: Home · Budget · (+) Add · Tasks · Me) */}
      <nav
        aria-label="Bottom Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#131922]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe"
      >
        <div className="grid grid-cols-5 items-center h-16 px-1">
          <NavLink
            to="/"
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              isActivePath('/', true)
                ? 'text-[#0D7A5F] dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Home className="w-5 h-5" />
            <span>{strings.nav.home}</span>
          </NavLink>

          <NavLink
            to="/budget"
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              isActivePath('/budget')
                ? 'text-[#0D7A5F] dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Wallet className="w-5 h-5" />
            <span>{strings.nav.budget}</span>
          </NavLink>

          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => openAddSheet()}
              aria-label="Add transaction"
              className="w-12 h-12 rounded-2xl bg-[#0D7A5F] hover:bg-[#0A634D] active:scale-95 text-white flex items-center justify-center shadow-md shadow-[#0D7A5F]/25 transition-transform"
            >
              <Plus className="w-6 h-6" />
            </button>
          </div>

          <NavLink
            to="/tasks"
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              isActivePath('/tasks')
                ? 'text-[#0D7A5F] dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <CheckSquare className="w-5 h-5" />
            <span>{strings.nav.tasks}</span>
          </NavLink>

          <NavLink
            to="/me"
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              isActivePath('/me')
                ? 'text-[#0D7A5F] dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <User className="w-5 h-5" />
            <span>{strings.nav.me}</span>
          </NavLink>
        </div>
      </nav>
    </div>
  );
};
