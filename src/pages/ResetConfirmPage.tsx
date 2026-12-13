import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Download, Loader2, ShieldAlert } from 'lucide-react';
import { getDateKey } from '@shared/finance';
import type { MaliUserData } from '../hooks/useMaliUser';
import { exportUserSnapshot, wipeUserDataForReset } from '../lib/maliData';
import { useUiStore } from '../store/uiStore';

export const ResetConfirmPage: React.FC<{ data: MaliUserData }> = ({ data }) => {
  const { user } = data;
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const pushToast = useUiStore((s) => s.pushToast);

  const [busyAction, setBusyAction] = useState<'backup' | 'reset' | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const workerUrl = (import.meta.env.VITE_WORKER_URL || '').replace(/\/$/, '');

  const handleDownloadBackup = async () => {
    if (!user || busyAction) return;
    setBusyAction('backup');
    try {
      const snap = await exportUserSnapshot(user.uid);
      const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `mali-backup-${getDateKey()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast({ message: 'Backup JSON downloaded', tone: 'success' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export backup');
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmReset = async () => {
    if (!user || !token || !workerUrl || busyAction) return;
    setBusyAction('reset');
    setError('');
    try {
      const snapshot = await exportUserSnapshot(user.uid);
      const res = await fetch(`${workerUrl}/api/account/reset-confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, snapshot }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Confirmation link is invalid or expired.');
      }
      await wipeUserDataForReset(user.uid);
      setDone(true);
      pushToast({ message: 'Account reset — 30-day restore link emailed', tone: 'success' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed');
    } finally {
      setBusyAction(null);
    }
  };

  if (!user) return null;

  return (
    <div className="min-h-screen bg-[#F7F8FA] dark:bg-[#0B0F14] flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        {done ? (
          <>
            <div className="flex items-center gap-3 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-7 h-7 shrink-0" />
              <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">Account reset complete</h1>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Your live records have been cleared and a 30-day restore link was emailed to you. You can either start fresh or restore later from that email.
            </p>
            <Link
              to="/"
              className="w-full min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold inline-flex items-center justify-center"
            >
              Start setup
            </Link>
          </>
        ) : !token || !workerUrl ? (
          <>
            <div className="flex items-center gap-3 text-amber-600">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">Invalid reset link</h1>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {!workerUrl
                ? 'Worker API URL is not configured in this build.'
                : 'This confirmation link is missing a valid reset token.'}
            </p>
            <Link
              to="/me"
              className="w-full min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold inline-flex items-center justify-center"
            >
              Back to settings
            </Link>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3 text-red-600 dark:text-red-400">
              <ShieldAlert className="w-6 h-6 shrink-0" />
              <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">Confirm account reset</h1>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Confirming will archive a snapshot of your Mali records for 30 days, email you a one-click restore link, and clear your active wallets, transactions, budgets, debts, and tasks.
            </p>

            {error && (
              <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleDownloadBackup()}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {busyAction === 'backup' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                {busyAction === 'backup' ? 'Exporting backup...' : 'Download local JSON backup first'}
              </button>
              <div className="grid grid-cols-2 gap-2">
                <Link
                  to="/me"
                  className="min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold inline-flex items-center justify-center"
                >
                  Cancel
                </Link>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleConfirmReset()}
                  className="min-h-[46px] rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  {busyAction === 'reset' && <Loader2 className="w-4 h-4 animate-spin" />}
                  {busyAction === 'reset' ? 'Archiving...' : 'Archive & Reset'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
