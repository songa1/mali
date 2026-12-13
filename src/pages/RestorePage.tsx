import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Download, Loader2, RotateCcw, Upload } from 'lucide-react';
import { getDateKey } from '@shared/finance';
import type { MaliUserData } from '../hooks/useMaliUser';
import { restoreUserDataFromSnapshot, type MaliUserSnapshot } from '../lib/maliData';
import { useUiStore } from '../store/uiStore';

interface ArchiveEnvelope {
  uid?: string;
  exportedAt?: string;
  snapshot?: Partial<MaliUserSnapshot>;
}

export const RestorePage: React.FC<{ data: MaliUserData }> = ({ data }) => {
  const { user } = data;
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const pushToast = useUiStore((s) => s.pushToast);

  const workerUrl = (import.meta.env.VITE_WORKER_URL || '').replace(/\/$/, '');

  const [loading, setLoading] = useState(Boolean(token && workerUrl));
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState('');
  const [snapshot, setSnapshot] = useState<Partial<MaliUserSnapshot> | null>(null);
  const [exportedAt, setExportedAt] = useState<string>('');
  const [restoredDone, setRestoredDone] = useState(false);

  useEffect(() => {
    if (!token || !workerUrl) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetch(`${workerUrl}/api/account/restore?token=${encodeURIComponent(token)}`)
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || 'Restore link expired or not found');
        }
        return (await res.json()) as { ok: boolean; archive: ArchiveEnvelope };
      })
      .then((payload) => {
        if (cancelled) return;
        const rawSnap = payload.archive?.snapshot ?? (payload.archive as unknown as Partial<MaliUserSnapshot>);
        setSnapshot(rawSnap || null);
        setExportedAt(payload.archive?.exportedAt || rawSnap?.exportedAt || '');
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not fetch archive');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, workerUrl]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as ArchiveEnvelope | Partial<MaliUserSnapshot>;
      const rawSnap = 'snapshot' in parsed && parsed.snapshot ? parsed.snapshot : (parsed as Partial<MaliUserSnapshot>);
      if (!rawSnap || typeof rawSnap !== 'object') {
        throw new Error('Invalid Mali backup JSON');
      }
      setSnapshot(rawSnap);
      setExportedAt(('exportedAt' in parsed && parsed.exportedAt) || rawSnap.exportedAt || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read JSON file');
    }
  };

  const handleDownloadJson = () => {
    if (!snapshot) return;
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mali-restore-${getDateKey()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRestoreNow = async () => {
    if (!user || !snapshot) return;
    setRestoring(true);
    setError('');
    try {
      const { restoredCount } = await restoreUserDataFromSnapshot(user.uid, snapshot as Record<string, unknown>);
      setRestoredDone(true);
      pushToast({ message: `Restored ${restoredCount} records`, tone: 'success' });
      setTimeout(() => navigate('/'), 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setRestoring(false);
    }
  };

  if (!user) return null;

  const counts = snapshot
    ? [
        { label: 'Wallets', count: snapshot.accounts?.length || 0 },
        { label: 'Entries', count: snapshot.transactions?.length || 0 },
        { label: 'Debts', count: snapshot.debts?.length || 0 },
        { label: 'People', count: snapshot.people?.length || 0 },
        { label: 'Businesses', count: snapshot.businesses?.length || 0 },
        { label: 'Tasks', count: snapshot.tasks?.length || 0 },
      ]
    : [];

  return (
    <div className="min-h-screen bg-[#F7F8FA] dark:bg-[#0B0F14] flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
            <RotateCcw className="w-5 h-5 text-[#0D7A5F]" />
            Restore Mali backup
          </h1>
          <Link to="/" className="text-xs font-medium text-slate-500 hover:text-[#0D7A5F]">
            Home
          </Link>
        </div>

        {loading ? (
          <div className="py-8 text-center text-sm text-slate-500 flex flex-col items-center gap-2">
            <Loader2 className="w-5 h-5 animate-spin text-[#0D7A5F]" />
            <span>Loading 30-day archive...</span>
          </div>
        ) : restoredDone ? (
          <div className="space-y-4 py-4">
            <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-6 h-6" />
              <span className="text-sm font-semibold">Backup restored to your account</span>
            </div>
            <Link
              to="/"
              className="w-full min-h-[44px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold inline-flex items-center justify-center"
            >
              Open Mali
            </Link>
          </div>
        ) : (
          <>
            {error && (
              <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {snapshot ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Snapshot {exportedAt ? `from ${new Date(exportedAt).toLocaleString()}` : 'ready'}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {counts.map((c) => (
                      <div key={c.label} className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2 text-center">
                        <div className="font-money text-sm font-bold text-slate-900 dark:text-slate-100">{c.count}</div>
                        <div className="text-[11px] text-slate-500">{c.label}</div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-4 h-4" /> Save JSON
                  </button>
                  <button
                    type="button"
                    disabled={restoring}
                    onClick={() => void handleRestoreNow()}
                    className="min-h-[44px] rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    {restoring ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                    {restoring ? 'Restoring...' : 'Restore now'}
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Upload a Mali JSON backup file exported earlier, or open a 30-day restore link from your reset email.
              </p>
            )}

            <label className="w-full min-h-[44px] rounded-xl border border-dashed border-slate-300 dark:border-slate-700 hover:border-[#0D7A5F] text-xs font-medium text-slate-600 dark:text-slate-300 flex items-center justify-center gap-2 cursor-pointer">
              <Upload className="w-4 h-4 text-[#0D7A5F]" />
              <span>{snapshot ? 'Load a different JSON backup' : 'Upload Mali backup (.json)'}</span>
              <input type="file" accept=".json,application/json" onChange={handleFileUpload} className="hidden" />
            </label>
          </>
        )}
      </div>
    </div>
  );
};
