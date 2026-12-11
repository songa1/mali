import React, { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AddTransactionSheet } from './components/AddTransactionSheet';
import { AppShell } from './components/AppShell';
import { AuthGate } from './components/AuthGate';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NotificationsSheet } from './components/NotificationsSheet';
import { SetupWizard } from './components/SetupWizard';
import { useMaliUser } from './hooks/useMaliUser';
import { AccountDetailPage } from './pages/AccountDetailPage';
import { BudgetPage } from './pages/BudgetPage';
import { BusinessDetailPage } from './pages/BusinessDetailPage';
import { HomePage } from './pages/HomePage';
import { MePage } from './pages/MePage';
import { PersonDetailPage } from './pages/PersonDetailPage';
import { ReportsPage } from './pages/ReportsPage';
import { ResetConfirmPage } from './pages/ResetConfirmPage';
import { RestorePage } from './pages/RestorePage';
import { TasksPage } from './pages/TasksPage';
import { applyThemeToDocument, useUiStore } from './store/uiStore';

const queryClient = new QueryClient();

const ReferralCapture: React.FC = () => {
  const { code } = useParams<{ code: string }>();
  const setCapturedReferral = useUiStore((s) => s.setCapturedReferral);

  useEffect(() => {
    if (code) setCapturedReferral(code.slice(0, 32));
  }, [code, setCapturedReferral]);

  return <Navigate to="/" replace />;
};

const MaliAppContent: React.FC = () => {
  const data = useMaliUser();
  const theme = useUiStore((s) => s.theme);
  const capturedReferral = useUiStore((s) => s.capturedReferral);
  const [notifOpen, setNotifOpen] = useState(false);

  useEffect(() => {
    applyThemeToDocument(theme);
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onSysChange = () => {
      if (useUiStore.getState().theme === 'system') applyThemeToDocument('system');
    };
    mq?.addEventListener('change', onSysChange);
    return () => mq?.removeEventListener('change', onSysChange);
  }, [theme]);

  if (!data.authReady || data.profileLoading) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] dark:bg-[#0B0F14] flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-3 animate-pulse">
          <div className="h-24 rounded-2xl bg-slate-200 dark:bg-slate-800" />
          <div className="h-36 rounded-2xl bg-slate-200 dark:bg-slate-800" />
        </div>
      </div>
    );
  }

  if (!data.user) {
    return (
      <Routes>
        <Route path="/r/:code" element={<ReferralCapture />} />
        <Route path="*" element={<AuthGate referralCode={capturedReferral} />} />
      </Routes>
    );
  }

  if (data.profile && !data.profile.onboardingDone) {
    return (
      <Routes>
        <Route path="/restore" element={<RestorePage data={data} />} />
        <Route path="/reset-confirm" element={<ResetConfirmPage data={data} />} />
        <Route path="*" element={<SetupWizard uid={data.user.uid} profile={data.profile} />} />
      </Routes>
    );
  }

  const unreadCount = data.notifications.filter((n) => !n.read).length;

  return (
    <>
      <Routes>
        <Route path="/reset-confirm" element={<ResetConfirmPage data={data} />} />
        <Route path="/restore" element={<RestorePage data={data} />} />
        <Route
          path="*"
          element={
            <AppShell unreadCount={unreadCount} onOpenNotifications={() => setNotifOpen(true)}>
              <Routes>
                <Route path="/r/:code" element={<ReferralCapture />} />
                <Route path="/" element={<HomePage data={data} />} />
                <Route path="/budget" element={<BudgetPage data={data} />} />
                <Route path="/tasks" element={<TasksPage data={data} />} />
                <Route path="/me" element={<MePage data={data} />} />
                <Route path="/reports" element={<ReportsPage data={data} />} />
                <Route path="/business/:id" element={<BusinessDetailPage data={data} />} />
                <Route path="/person/:id" element={<PersonDetailPage data={data} />} />
                <Route path="/account/:id" element={<AccountDetailPage data={data} />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </AppShell>
          }
        />
      </Routes>

      <AddTransactionSheet data={data} />
      <NotificationsSheet
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        uid={data.user.uid}
        notifications={data.notifications}
      />
    </>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <MaliAppContent />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
