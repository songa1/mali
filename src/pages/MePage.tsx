import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  Archive,
  ArchiveRestore,
  Bell,
  Briefcase,
  ChevronRight,
  Copy,
  Download,
  History,
  LogOut,
  Mail,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  Share2,
  SkipForward,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Wallet,
} from 'lucide-react';
import { advanceDueDate, formatMoney, getDateKey } from '@shared/finance';
import { strings } from '@shared/i18n';
import { CURRENCY_META, type AccountType, type CurrencyCode, type IncomeFrequency } from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { useMaliUser } from '../hooks/useMaliUser';
import { auth, db } from '../lib/firebase';
import {
  archiveAccount,
  archiveBusiness,
  archivePerson,
  createOrUpdateAccount,
  deleteAccount,
  deleteBusiness,
  deletePerson,
  deleteRecurringTransaction,
  executeRecurringTransaction,
  exportUserSnapshot,
  loadDemoData,
  makeId,
  saveBusiness,
  saveIncomeSource,
  saveIncomeStream,
  savePerson,
  updateRecurringTransaction,
  updateUserProfile,
  wipeUserDataForReset,
} from '../lib/maliData';
import {
  registerPushSubscriptionWithWorker,
  syncReportScheduleWithWorker,
  urlBase64ToUint8Array,
} from '../lib/workerSync';
import { useUiStore } from '../store/uiStore';

type ManageSheet = 'accounts' | 'people' | 'businesses' | 'streams' | 'scheduled' | 'logs' | 'reset' | null;

function formatLogTimestamp(ts: unknown): string {
  if (!ts) return 'Just now';
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return (ts as { toDate: () => Date }).toDate().toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
    return new Date(Number((ts as { seconds: number }).seconds) * 1000).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return 'Recent';
}

export const MePage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const {
    user,
    profile,
    accounts,
    people,
    businesses,
    incomeStreams,
    incomeSources,
    budgetItems,
    recurringTransactions,
    debts,
    tasks,
    transactions,
    activityLogs,
    referralCount,
  } = data;
  const pushToast = useUiStore((s) => s.pushToast);
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const currency = profile?.currency || 'RWF';

  const [sheet, setSheet] = useState<ManageSheet>(null);
  const [resetInput, setResetInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [pendingRefAction, setPendingRefAction] = useState<{
    kind: 'account' | 'person' | 'business';
    id: string;
    name: string;
    refs: number;
  } | null>(null);

  // Quick add / edit states
  const [editingAccId, setEditingAccId] = useState<string | null>(null);
  const [accName, setAccName] = useState('');
  const [accType, setAccType] = useState<AccountType>('mobile_money');
  const [accCurrency, setAccCurrency] = useState<CurrencyCode>(currency);
  const [accOpening, setAccOpening] = useState('');
  const [accBal, setAccBal] = useState('');

  const [editingPersonId, setEditingPersonId] = useState<string | null>(null);
  const [personName, setPersonName] = useState('');
  const [personPhone, setPersonPhone] = useState('');
  const [personNote, setPersonNote] = useState('');

  const [editingBizId, setEditingBizId] = useState<string | null>(null);
  const [bizName, setBizName] = useState('');
  const [bizNote, setBizNote] = useState('');

  const [streamName, setStreamName] = useState('');
  const [streamAmt, setStreamAmt] = useState('');
  const [streamFreq, setStreamFreq] = useState<IncomeFrequency>('monthly');
  const [sourceStreamId, setSourceStreamId] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [sourceBizId, setSourceBizId] = useState('');

  if (!user || !profile) return null;

  const activeAccounts = accounts.filter((a) => !a.archived);
  const archivedAccounts = accounts.filter((a) => a.archived);
  const activePeople = people.filter((p) => !p.archived);
  const archivedPeople = people.filter((p) => p.archived);
  const activeBusinesses = businesses.filter((b) => !b.archived);
  const archivedBusinesses = businesses.filter((b) => b.archived);

  const referralUrl = `${window.location.origin}/r/${profile.referralCode}`;

  const copyReferral = async () => {
    await navigator.clipboard.writeText(referralUrl);
    pushToast({ message: 'Referral link copied', tone: 'success' });
  };

  const shareReferral = async () => {
    if (navigator.share) {
      await navigator.share({ title: 'Mali', url: referralUrl });
    } else {
      await copyReferral();
    }
  };

  const enableWebPush = async () => {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      pushToast({ message: 'Push not supported on this browser', tone: 'warning' });
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      pushToast({ message: 'Notification permission denied', tone: 'warning' });
      return;
    }
    const vapidKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;
    let workerSynced = false;
    if (vapidKey) {
      try {
        const reg = await navigator.serviceWorker.ready;
        const existing = await reg.pushManager.getSubscription();
        const sub =
          existing ||
          (await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(vapidKey),
          }));
        const json = sub.toJSON();
        const subId = makeId('sub');
        await setDoc(doc(db, 'users', user.uid, 'pushSubscriptions', subId), {
          id: subId,
          ownerId: user.uid,
          endpoint: json.endpoint || '',
          p256dh: json.keys?.p256dh || '',
          auth: json.keys?.auth || '',
          createdAt: serverTimestamp(),
        });
        workerSynced = await registerPushSubscriptionWithWorker(json);
      } catch {
        // fallback toggle still saves locally
      }
    }
    await updateUserProfile(user.uid, {
      notificationPrefs: { ...profile.notificationPrefs, pushEnabled: true },
    });
    pushToast({
      message: workerSynced ? 'Push alerts enabled and synced' : 'Push alerts enabled',
      tone: 'success',
    });
  };

  const handleReportFrequencyChange = async (frequency: 'off' | 'weekly' | 'monthly') => {
    await updateUserProfile(user.uid, { reportFrequency: frequency });
    const synced = await syncReportScheduleWithWorker({
      frequency,
      profile,
      transactions,
      budgetItems,
      incomeStreams,
      debts,
    });
    pushToast({
      message:
        frequency === 'off'
          ? 'Scheduled email digests paused'
          : synced
            ? `${frequency === 'weekly' ? 'Weekly' : 'Monthly'} digest scheduled`
            : `Digest preference saved (${frequency})`,
      tone: 'success',
    });
  };

  const exportCsv = () => {
    const header = 'date,type,amount,accountId,note,businessId,taskId\n';
    const rows = transactions
      .map((t) =>
        [t.date, t.type, t.amount, t.accountId, JSON.stringify(t.note || ''), t.businessId || '', t.taskId || ''].join(','),
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mali-transactions-${getDateKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportJsonBackup = async () => {
    setBusy(true);
    try {
      const snapshot = await exportUserSnapshot(user.uid);
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `mali-backup-${getDateKey()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast({ message: 'Full JSON backup downloaded', tone: 'success' });
    } catch {
      pushToast({ message: 'Could not export backup', tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handleResetAccount = async () => {
    if (resetInput.trim() !== 'RESET') return;
    setBusy(true);
    try {
      const workerUrl = import.meta.env.VITE_WORKER_URL;
      if (workerUrl) {
        const token = await auth.currentUser?.getIdToken();
        const res = await fetch(`${workerUrl}/api/account/reset-request`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          setSheet(null);
          setResetInput('');
          pushToast({ message: 'Confirmation link emailed (expires in 30 min)', tone: 'success' });
          return;
        }
      }
      // Local reset path when Worker email confirmation is not configured
      await setDoc(doc(db, 'users', user.uid, 'resetRequests', makeId('rst')), {
        id: makeId('rst'),
        ownerId: user.uid,
        action: 'confirmed',
        createdAt: serverTimestamp(),
      });
      await wipeUserDataForReset(user.uid);
      setSheet(null);
      setResetInput('');
      pushToast({ message: 'Account reset complete', tone: 'neutral' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Profile Card */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">{profile.name}</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {profile.email} · {profile.timezone}
          </p>
        </div>
        <select
          aria-label="Currency"
          value={currency}
          onChange={(e) => void updateUserProfile(user.uid, { currency: e.target.value as CurrencyCode })}
          className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-3 text-xs font-semibold"
        >
          {(Object.keys(CURRENCY_META) as CurrencyCode[]).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </section>

      {/* Manage Lists */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
        {[
          { key: 'accounts' as const, label: strings.me.accounts, count: activeAccounts.length, icon: Wallet },
          { key: 'people' as const, label: strings.me.people, count: activePeople.length, icon: Users },
          { key: 'businesses' as const, label: strings.me.businesses, count: activeBusinesses.length, icon: Briefcase },
          { key: 'streams' as const, label: strings.me.incomeStreams, count: incomeStreams.length, icon: Plus },
          { key: 'scheduled' as const, label: strings.me.scheduled, count: recurringTransactions.length, icon: Repeat },
          { key: 'logs' as const, label: strings.me.logs, count: activityLogs.length, icon: History },
        ].map((row) => {
          const Icon = row.icon;
          return (
            <button
              key={row.key}
              type="button"
              onClick={() => {
                setPendingRefAction(null);
                setShowArchived(false);
                setSheet(row.key);
              }}
              className="w-full min-h-[54px] px-5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
            >
              <span className="flex items-center gap-3 text-sm font-medium">
                <Icon className="w-4 h-4 text-slate-500" />
                {row.label}
              </span>
              <span className="flex items-center gap-2 text-xs text-slate-400 font-money">
                {row.count}
                <ChevronRight className="w-4 h-4" />
              </span>
            </button>
          );
        })}
      </section>

      {/* Reports & Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Mail className="w-4 h-4 text-[#0D7A5F]" /> {strings.me.reports}
            </h2>
            <Link to="/reports" className="text-xs font-medium text-[#0D7A5F] hover:underline">
              Open reports
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={profile.reportFrequency}
              onChange={(e) =>
                void handleReportFrequencyChange(e.target.value as 'off' | 'weekly' | 'monthly')
              }
              className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-3 text-xs"
            >
              <option value="off">Off</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
            <button
              type="button"
              onClick={exportCsv}
              className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> {strings.me.exportCsv}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void exportJsonBackup()}
              className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Backup JSON
            </button>
            <Link
              to="/restore"
              className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5" /> Restore backup
            </Link>
          </div>
        </section>

        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#0D7A5F]" /> {strings.me.notifications}
            </h2>
            <button
              type="button"
              onClick={() => void enableWebPush()}
              className="min-h-[34px] px-3 rounded-lg bg-[#0D7A5F] text-white text-xs font-medium"
            >
              {profile.notificationPrefs.pushEnabled ? 'Push active' : 'Enable push'}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {(
              [
                ['overspend', 'Overspend'],
                ['nearLimit', '80% limit'],
                ['notEarning', 'Not earning'],
                ['incomeDue', 'Income due'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 cursor-pointer">
                <span>{label}</span>
                <input
                  type="checkbox"
                  checked={profile.notificationPrefs[key]}
                  onChange={(e) =>
                    void updateUserProfile(user.uid, {
                      notificationPrefs: {
                        ...profile.notificationPrefs,
                        [key]: e.target.checked,
                      },
                    })
                  }
                  className="accent-[#0D7A5F]"
                />
              </label>
            ))}
          </div>
        </section>
      </div>

      {/* Referral & Install */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">{strings.me.referral}</h2>
            <span className="text-xs font-money text-slate-500">{referralCount} joined</span>
          </div>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={referralUrl}
              className="flex-1 min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 text-xs font-mono truncate"
            />
            <button
              type="button"
              onClick={() => void copyReferral()}
              aria-label="Copy referral link"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700"
            >
              <Copy className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void shareReferral()}
              aria-label="Share referral link"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#0D7A5F] text-white"
            >
              <Share2 className="w-4 h-4" />
            </button>
          </div>
        </section>

        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h2 className="text-sm font-semibold">App & sample data</h2>
          <PWAInstallButton />
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await loadDemoData(user.uid);
                pushToast({ message: 'Rwanda demo data loaded', tone: 'success' });
              } finally {
                setBusy(false);
              }
            }}
            className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-2"
          >
            <Sparkles className="w-4 h-4 text-[#0D7A5F]" />
            {strings.me.loadDemo}
          </button>
        </section>
      </div>

      {/* Danger Zone & Sign Out */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => setSheet('reset')}
          className="min-h-[44px] px-4 rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-semibold"
        >
          {strings.me.resetAccount}
        </button>
        <button
          type="button"
          onClick={() => void signOut(auth)}
          className="min-h-[44px] px-4 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-2"
        >
          <LogOut className="w-4 h-4" />
          {strings.auth.signOut}
        </button>
      </section>

      {/* Manage Accounts Sheet */}
      <BottomSheet
        open={sheet === 'accounts'}
        onClose={() => {
          setSheet(null);
          setEditingAccId(null);
          setPendingRefAction(null);
        }}
        title="Accounts"
      >
        <div className="space-y-4">
          {pendingRefAction?.kind === 'account' && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
              <p className="text-xs text-amber-800 dark:text-amber-300">
                <span className="font-semibold">{pendingRefAction.name}</span> is used in {pendingRefAction.refs} record
                {pendingRefAction.refs === 1 ? '' : 's'}. Archive it to keep history intact, or delete permanently.
              </p>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setPendingRefAction(null)}
                  className="min-h-[36px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await archiveAccount(user.uid, pendingRefAction.id, true);
                    setPendingRefAction(null);
                    pushToast({ message: 'Wallet archived', tone: 'neutral' });
                  }}
                  className="min-h-[36px] rounded-lg bg-[#0D7A5F] text-white text-xs font-semibold"
                >
                  Archive
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteAccount(user.uid, pendingRefAction.id);
                    setPendingRefAction(null);
                    pushToast({ message: 'Wallet deleted (logged)', tone: 'neutral' });
                  }}
                  className="min-h-[36px] rounded-lg bg-red-600 text-white text-xs font-semibold"
                >
                  Delete
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {activeAccounts.map((a) => {
              const accCur = a.currency || currency;
              const refs =
                transactions.filter((t) => t.accountId === a.id || t.toAccountId === a.id).length +
                recurringTransactions.filter((r) => r.accountId === a.id || r.toAccountId === a.id).length;
              return (
                <div key={a.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                  <Link to={`/account/${a.id}`} onClick={() => setSheet(null)} className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-medium text-[#0D7A5F] hover:underline truncate">{a.name}</span>
                      {accCur !== currency && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {accCur}
                        </span>
                      )}
                    </div>
                    <div
                      className={`text-xs font-money ${
                        a.currentBalance < 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-500'
                      }`}
                    >
                      {formatMoney(a.currentBalance, accCur, {
                        withSymbol: true,
                        signed: a.currentBalance < 0,
                      })}
                    </div>
                  </Link>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label={`Edit ${a.name}`}
                      onClick={() => {
                        setEditingAccId(a.id);
                        setAccName(a.name);
                        setAccType(a.type);
                        setAccCurrency(a.currency || currency);
                        setAccOpening(String(a.openingBalance));
                        setAccBal(String(a.currentBalance));
                      }}
                      className="p-2 text-slate-400 hover:text-[#0D7A5F]"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Archive ${a.name}`}
                      onClick={async () => {
                        await archiveAccount(user.uid, a.id, true);
                        pushToast({ message: 'Wallet archived', tone: 'neutral' });
                      }}
                      className="p-2 text-slate-400 hover:text-amber-600"
                    >
                      <Archive className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${a.name}`}
                      onClick={async () => {
                        if (refs > 0) {
                          setPendingRefAction({ kind: 'account', id: a.id, name: a.name, refs });
                        } else {
                          await deleteAccount(user.uid, a.id);
                          pushToast({ message: 'Wallet deleted (logged)', tone: 'neutral' });
                        }
                      }}
                      className="p-2 text-slate-400 hover:text-red-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {archivedAccounts.length > 0 && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className="text-xs font-medium text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
              >
                {showArchived ? 'Hide archived' : `Archived wallets (${archivedAccounts.length})`}
              </button>
              {showArchived && (
                <div className="mt-2 space-y-2">
                  {archivedAccounts.map((a) => (
                    <div key={a.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/70 dark:border-slate-800/70 px-3.5 py-2 opacity-75">
                      <Link to={`/account/${a.id}`} onClick={() => setSheet(null)} className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate">{a.name}</div>
                        <div className="text-[11px] font-money text-slate-500">
                          {formatMoney(a.currentBalance, a.currency || currency, { withSymbol: true })}
                        </div>
                      </Link>
                      <button
                        type="button"
                        onClick={async () => {
                          await archiveAccount(user.uid, a.id, false);
                          pushToast({ message: 'Wallet restored', tone: 'success' });
                        }}
                        className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1"
                      >
                        <ArchiveRestore className="w-3.5 h-3.5" /> Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <div className="text-xs font-semibold text-slate-500">
              {editingAccId ? 'Edit wallet' : 'New wallet'}
            </div>
            <div className="grid grid-cols-12 gap-2">
              <input
                type="text"
                value={accName}
                onChange={(e) => setAccName(e.target.value)}
                placeholder="Name"
                className="col-span-6 min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
              />
              <select
                value={accType}
                onChange={(e) => setAccType(e.target.value as AccountType)}
                className="col-span-3 min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
              >
                <option value="mobile_money">MoMo</option>
                <option value="bank">Bank</option>
                <option value="cash">Cash</option>
                <option value="other">Other</option>
              </select>
              <select
                aria-label="Wallet currency"
                value={accCurrency}
                onChange={(e) => setAccCurrency(e.target.value as CurrencyCode)}
                className="col-span-3 min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs font-semibold"
              >
                {(Object.keys(CURRENCY_META) as CurrencyCode[]).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <input
                type="number"
                inputMode="numeric"
                value={accBal}
                onChange={(e) => setAccBal(e.target.value)}
                placeholder={editingAccId ? 'Current balance' : 'Balance'}
                className={`${editingAccId ? 'col-span-6' : 'col-span-12'} min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs font-money`}
              />
              {editingAccId && (
                <input
                  type="number"
                  inputMode="numeric"
                  value={accOpening}
                  onChange={(e) => setAccOpening(e.target.value)}
                  placeholder="Opening balance"
                  className="col-span-6 min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs font-money"
                />
              )}
            </div>
            <div className={`grid gap-2 ${editingAccId ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {editingAccId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingAccId(null);
                    setAccName('');
                    setAccCurrency(currency);
                    setAccOpening('');
                    setAccBal('');
                  }}
                  className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  if (!accName.trim()) return;
                  const bal = parseInt(accBal || '0', 10) || 0;
                  const openBal = editingAccId ? parseInt(accOpening || '0', 10) || 0 : bal;
                  await createOrUpdateAccount(user.uid, {
                    id: editingAccId || undefined,
                    name: accName.trim(),
                    type: accType,
                    currency: accCurrency === currency ? undefined : accCurrency,
                    openingBalance: openBal,
                    currentBalance: bal,
                  });
                  pushToast({ message: editingAccId ? 'Wallet updated' : 'Wallet added', tone: 'success' });
                  setEditingAccId(null);
                  setAccName('');
                  setAccCurrency(currency);
                  setAccOpening('');
                  setAccBal('');
                }}
                className="min-h-[42px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
              >
                {editingAccId ? 'Save wallet' : 'Add wallet'}
              </button>
            </div>
          </div>
        </div>
      </BottomSheet>

      {/* Manage People Sheet */}
      <BottomSheet
        open={sheet === 'people'}
        onClose={() => {
          setSheet(null);
          setEditingPersonId(null);
          setPendingRefAction(null);
        }}
        title="People"
      >
        <div className="space-y-4">
          {pendingRefAction?.kind === 'person' && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
              <p className="text-xs text-amber-800 dark:text-amber-300">
                <span className="font-semibold">{pendingRefAction.name}</span> is linked to {pendingRefAction.refs} record
                {pendingRefAction.refs === 1 ? '' : 's'}. Archive to hide from new pickers while keeping history, or delete permanently.
              </p>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setPendingRefAction(null)}
                  className="min-h-[36px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await archivePerson(user.uid, pendingRefAction.id, true);
                    setPendingRefAction(null);
                    pushToast({ message: 'Person archived', tone: 'neutral' });
                  }}
                  className="min-h-[36px] rounded-lg bg-[#0D7A5F] text-white text-xs font-semibold"
                >
                  Archive
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await deletePerson(user.uid, pendingRefAction.id);
                    setPendingRefAction(null);
                    pushToast({ message: 'Person deleted (logged)', tone: 'neutral' });
                  }}
                  className="min-h-[36px] rounded-lg bg-red-600 text-white text-xs font-semibold"
                >
                  Delete
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {activePeople.map((p) => {
              const refs =
                transactions.filter((t) => t.personId === p.id).length +
                debts.filter((d) => d.personId === p.id).length +
                tasks.filter((t) => (t.associationType === 'person' && t.associationId === p.id) || t.collaborators?.includes(p.id)).length;
              return (
                <div key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                  <Link to={`/person/${p.id}`} onClick={() => setSheet(null)} className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-[#0D7A5F] hover:underline truncate">{p.name}</div>
                    {(p.phone || p.note) && (
                      <div className="text-xs text-slate-500 truncate">
                        {[p.phone, p.note].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </Link>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label={`Edit ${p.name}`}
                      onClick={() => {
                        setEditingPersonId(p.id);
                        setPersonName(p.name);
                        setPersonPhone(p.phone || '');
                        setPersonNote(p.note || '');
                      }}
                      className="p-2 text-slate-400 hover:text-[#0D7A5F]"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Archive ${p.name}`}
                      onClick={async () => {
                        await archivePerson(user.uid, p.id, true);
                        pushToast({ message: 'Person archived', tone: 'neutral' });
                      }}
                      className="p-2 text-slate-400 hover:text-amber-600"
                    >
                      <Archive className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${p.name}`}
                      onClick={async () => {
                        if (refs > 0) {
                          setPendingRefAction({ kind: 'person', id: p.id, name: p.name, refs });
                        } else {
                          await deletePerson(user.uid, p.id);
                          pushToast({ message: 'Person deleted (logged)', tone: 'neutral' });
                        }
                      }}
                      className="p-2 text-slate-400 hover:text-red-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {archivedPeople.length > 0 && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className="text-xs font-medium text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
              >
                {showArchived ? 'Hide archived' : `Archived people (${archivedPeople.length})`}
              </button>
              {showArchived && (
                <div className="mt-2 space-y-2">
                  {archivedPeople.map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/70 dark:border-slate-800/70 px-3.5 py-2 opacity-75">
                      <Link to={`/person/${p.id}`} onClick={() => setSheet(null)} className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate">{p.name}</div>
                        {p.phone && <div className="text-[11px] text-slate-500 truncate">{p.phone}</div>}
                      </Link>
                      <button
                        type="button"
                        onClick={async () => {
                          await archivePerson(user.uid, p.id, false);
                          pushToast({ message: 'Person restored', tone: 'success' });
                        }}
                        className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1"
                      >
                        <ArchiveRestore className="w-3.5 h-3.5" /> Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <div className="text-xs font-semibold text-slate-500">
              {editingPersonId ? 'Edit person' : 'New person'}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={personName}
                onChange={(e) => setPersonName(e.target.value)}
                placeholder="Name"
                className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
              />
              <input
                type="text"
                value={personPhone}
                onChange={(e) => setPersonPhone(e.target.value)}
                placeholder="Phone (optional)"
                className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
              />
            </div>
            <input
              type="text"
              value={personNote}
              onChange={(e) => setPersonNote(e.target.value)}
              placeholder="Note (optional)"
              className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
            />
            <div className={`grid gap-2 ${editingPersonId ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {editingPersonId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingPersonId(null);
                    setPersonName('');
                    setPersonPhone('');
                    setPersonNote('');
                  }}
                  className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  if (!personName.trim()) return;
                  await savePerson(user.uid, {
                    id: editingPersonId || undefined,
                    name: personName.trim(),
                    phone: personPhone.trim() || undefined,
                    note: personNote.trim() || undefined,
                  });
                  pushToast({ message: editingPersonId ? 'Person updated' : 'Person added', tone: 'success' });
                  setEditingPersonId(null);
                  setPersonName('');
                  setPersonPhone('');
                  setPersonNote('');
                }}
                className="min-h-[42px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
              >
                {editingPersonId ? 'Save person' : 'Add person'}
              </button>
            </div>
          </div>
        </div>
      </BottomSheet>

      {/* Manage Businesses Sheet */}
      <BottomSheet
        open={sheet === 'businesses'}
        onClose={() => {
          setSheet(null);
          setEditingBizId(null);
          setPendingRefAction(null);
        }}
        title="Businesses"
      >
        <div className="space-y-4">
          {pendingRefAction?.kind === 'business' && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
              <p className="text-xs text-amber-800 dark:text-amber-300">
                <span className="font-semibold">{pendingRefAction.name}</span> is linked to {pendingRefAction.refs} record
                {pendingRefAction.refs === 1 ? '' : 's'}. Archive to preserve reports, or delete permanently.
              </p>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setPendingRefAction(null)}
                  className="min-h-[36px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await archiveBusiness(user.uid, pendingRefAction.id, true);
                    setPendingRefAction(null);
                    pushToast({ message: 'Business archived', tone: 'neutral' });
                  }}
                  className="min-h-[36px] rounded-lg bg-[#0D7A5F] text-white text-xs font-semibold"
                >
                  Archive
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteBusiness(user.uid, pendingRefAction.id);
                    setPendingRefAction(null);
                    pushToast({ message: 'Business deleted (logged)', tone: 'neutral' });
                  }}
                  className="min-h-[36px] rounded-lg bg-red-600 text-white text-xs font-semibold"
                >
                  Delete
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {activeBusinesses.map((b) => {
              const refs =
                transactions.filter((t) => t.businessId === b.id).length +
                debts.filter((d) => d.businessId === b.id).length +
                tasks.filter((t) => t.associationType === 'business' && t.associationId === b.id).length +
                incomeSources.filter((s) => s.businessId === b.id).length +
                recurringTransactions.filter((r) => r.businessId === b.id).length;
              return (
                <div key={b.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                  <Link to={`/business/${b.id}`} onClick={() => setSheet(null)} className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-[#0D7A5F] hover:underline truncate">{b.name}</div>
                    {b.note && <div className="text-xs text-slate-500 truncate">{b.note}</div>}
                  </Link>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label={`Edit ${b.name}`}
                      onClick={() => {
                        setEditingBizId(b.id);
                        setBizName(b.name);
                        setBizNote(b.note || '');
                      }}
                      className="p-2 text-slate-400 hover:text-[#0D7A5F]"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Archive ${b.name}`}
                      onClick={async () => {
                        await archiveBusiness(user.uid, b.id, true);
                        pushToast({ message: 'Business archived', tone: 'neutral' });
                      }}
                      className="p-2 text-slate-400 hover:text-amber-600"
                    >
                      <Archive className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${b.name}`}
                      onClick={async () => {
                        if (refs > 0) {
                          setPendingRefAction({ kind: 'business', id: b.id, name: b.name, refs });
                        } else {
                          await deleteBusiness(user.uid, b.id);
                          pushToast({ message: 'Business deleted (logged)', tone: 'neutral' });
                        }
                      }}
                      className="p-2 text-slate-400 hover:text-red-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {archivedBusinesses.length > 0 && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className="text-xs font-medium text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
              >
                {showArchived ? 'Hide archived' : `Archived businesses (${archivedBusinesses.length})`}
              </button>
              {showArchived && (
                <div className="mt-2 space-y-2">
                  {archivedBusinesses.map((b) => (
                    <div key={b.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/70 dark:border-slate-800/70 px-3.5 py-2 opacity-75">
                      <Link to={`/business/${b.id}`} onClick={() => setSheet(null)} className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate">{b.name}</div>
                        {b.note && <div className="text-[11px] text-slate-500 truncate">{b.note}</div>}
                      </Link>
                      <button
                        type="button"
                        onClick={async () => {
                          await archiveBusiness(user.uid, b.id, false);
                          pushToast({ message: 'Business restored', tone: 'success' });
                        }}
                        className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1"
                      >
                        <ArchiveRestore className="w-3.5 h-3.5" /> Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <div className="text-xs font-semibold text-slate-500">
              {editingBizId ? 'Edit business' : 'New business'}
            </div>
            <input
              type="text"
              value={bizName}
              onChange={(e) => setBizName(e.target.value)}
              placeholder="Business name"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
            />
            <input
              type="text"
              value={bizNote}
              onChange={(e) => setBizNote(e.target.value)}
              placeholder="Note (optional)"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
            />
            <div className={`grid gap-2 ${editingBizId ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {editingBizId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingBizId(null);
                    setBizName('');
                    setBizNote('');
                  }}
                  className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  if (!bizName.trim()) return;
                  await saveBusiness(user.uid, {
                    id: editingBizId || undefined,
                    name: bizName.trim(),
                    note: bizNote.trim() || undefined,
                  });
                  pushToast({ message: editingBizId ? 'Business updated' : 'Business added', tone: 'success' });
                  setEditingBizId(null);
                  setBizName('');
                  setBizNote('');
                }}
                className="min-h-[42px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
              >
                {editingBizId ? 'Save business' : 'Add business'}
              </button>
            </div>
          </div>
        </div>
      </BottomSheet>

      {/* Manage Income Streams & Sources */}
      <BottomSheet open={sheet === 'streams'} onClose={() => setSheet(null)} title="Income streams & sources">
        <div className="space-y-4">
          <div className="space-y-2">
            {incomeStreams.map((s) => (
              <div key={s.id} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 text-xs">
                <div className="flex justify-between font-semibold">
                  <span>{s.name}</span>
                  <span className="font-money">{formatMoney(s.expectedAmount, currency)} · {s.frequency}</span>
                </div>
                <div className="mt-1 text-slate-500">
                  Sources: {incomeSources.filter((src) => src.streamId === s.id).map((src) => src.name).join(', ') || 'None'}
                </div>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <div className="text-xs font-semibold">New stream</div>
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                value={streamName}
                onChange={(e) => setStreamName(e.target.value)}
                placeholder="Stream name"
                className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
              />
              <input
                type="number"
                inputMode="numeric"
                value={streamAmt}
                onChange={(e) => setStreamAmt(e.target.value)}
                placeholder="Expected"
                className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs font-money"
              />
              <select
                value={streamFreq}
                onChange={(e) => setStreamFreq(e.target.value as IncomeFrequency)}
                className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
              >
                <option value="weekly">Weekly</option>
                <option value="biweekly">2 weeks</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
                <option value="one_off">One-off</option>
              </select>
            </div>
            <button
              type="button"
              onClick={async () => {
                if (!streamName.trim()) return;
                await saveIncomeStream(user.uid, {
                  name: streamName.trim(),
                  expectedAmount: parseInt(streamAmt || '0', 10) || 0,
                  frequency: streamFreq,
                  nextDueDate: getDateKey(),
                });
                setStreamName('');
                setStreamAmt('');
              }}
              className="w-full min-h-[40px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold"
            >
              Add stream
            </button>
          </div>

          {incomeStreams.length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="text-xs font-semibold">Add source to stream</div>
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={sourceStreamId || incomeStreams[0]?.id}
                  onChange={(e) => setSourceStreamId(e.target.value)}
                  className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
                >
                  {incomeStreams.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={sourceName}
                  onChange={(e) => setSourceName(e.target.value)}
                  placeholder="Source name"
                  className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
                />
                <select
                  value={sourceBizId}
                  onChange={(e) => setSourceBizId(e.target.value)}
                  className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
                >
                  <option value="">No biz</option>
                  {activeBusinesses.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={async () => {
                  const sid = sourceStreamId || incomeStreams[0]?.id;
                  if (!sid || !sourceName.trim()) return;
                  await saveIncomeSource(user.uid, {
                    streamId: sid,
                    name: sourceName.trim(),
                    businessId: sourceBizId || undefined,
                  });
                  setSourceName('');
                }}
                className="w-full min-h-[40px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
              >
                Add source
              </button>
            </div>
          )}
        </div>
      </BottomSheet>

      {/* Manage Scheduled Recurring Transactions */}
      <BottomSheet
        open={sheet === 'scheduled'}
        onClose={() => setSheet(null)}
        title={strings.me.scheduled}
        footer={
          <button
            type="button"
            onClick={() => {
              setSheet(null);
              openAddSheet({ repeat: true });
            }}
            className="w-full min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
          >
            <Plus className="w-4 h-4" /> Schedule recurring entry
          </button>
        }
      >
        {recurringTransactions.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No scheduled transactions yet. Toggle Repeat when adding rent or subscriptions.
          </div>
        ) : (
          <div className="space-y-2.5">
            {recurringTransactions.map((rec) => {
              const accName = accounts.find((a) => a.id === rec.accountId)?.name || '';
              return (
                <div
                  key={rec.id}
                  className={`rounded-xl border p-3.5 space-y-2.5 ${
                    rec.active
                      ? 'border-slate-200 dark:border-slate-800'
                      : 'border-slate-200/60 dark:border-slate-800/60 opacity-65'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {rec.title}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 font-money mt-0.5">
                        {formatMoney(rec.amount, currency, { withSymbol: true })} · {rec.frequency} · Next {rec.nextDueDate}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {strings.add.types[rec.type]} {accName ? `· ${accName}` : ''} · {rec.autoPost ? 'Auto-post' : 'Prompt'}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete ${rec.title}`}
                      onClick={() => void deleteRecurringTransaction(user.uid, rec.id)}
                      className="text-slate-400 hover:text-red-500 p-1"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={async () => {
                        await executeRecurringTransaction(user.uid, rec, debts, tasks, { currency });
                        pushToast({ message: `Posted ${rec.title}`, tone: 'success' });
                      }}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#0D7A5F] text-white text-xs font-medium"
                    >
                      Post now
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const nextDue = advanceDueDate(rec.nextDueDate, rec.frequency);
                        if (nextDue) {
                          await updateRecurringTransaction(user.uid, rec.id, { nextDueDate: nextDue });
                          pushToast({ message: `Skipped to ${nextDue}`, tone: 'neutral' });
                        }
                      }}
                      className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1"
                    >
                      <SkipForward className="w-3.5 h-3.5" /> Skip
                    </button>
                    <button
                      type="button"
                      onClick={() => void updateRecurringTransaction(user.uid, rec.id, { autoPost: !rec.autoPost })}
                      className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
                    >
                      {rec.autoPost ? 'Auto' : 'Prompt'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void updateRecurringTransaction(user.uid, rec.id, { active: !rec.active })}
                      className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1"
                    >
                      {rec.active ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      {rec.active ? 'Pause' : 'Resume'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </BottomSheet>

      {/* Immutable System Activity Log Sheet */}
      <BottomSheet open={sheet === 'logs'} onClose={() => setSheet(null)} title={strings.me.logs}>
        {activityLogs.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No edits or deletions recorded yet. Changes to entries, budgets, tasks, people, and wallets are logged here.
          </div>
        ) : (
          <div className="space-y-2.5">
            {activityLogs.map((log) => (
              <div
                key={log.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded ${
                        log.action === 'deleted'
                          ? 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-400'
                          : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {log.action}
                    </span>
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {log.title}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400 shrink-0">
                    {formatLogTimestamp(log.createdAt)}
                  </span>
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-300">{log.summary}</div>
                {(log.before || log.after) && (
                  <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5 font-mono">
                    {log.before && <div className="truncate">Before: {log.before}</div>}
                    {log.after && <div className="truncate text-[#0D7A5F] dark:text-emerald-400">After: {log.after}</div>}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </BottomSheet>

      {/* Account Reset Sheet */}
      <BottomSheet open={sheet === 'reset'} onClose={() => setSheet(null)} title="Reset account">
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            This clears your live financial records and returns you to setup. When the Cloudflare Worker is connected, a 30-day R2 recovery snapshot is emailed to you before wiping.
          </p>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Type RESET to confirm</label>
            <input
              type="text"
              value={resetInput}
              onChange={(e) => setResetInput(e.target.value)}
              placeholder="RESET"
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-mono"
            />
          </div>
          <button
            type="button"
            disabled={busy || resetInput.trim() !== 'RESET'}
            onClick={() => void handleResetAccount()}
            className="w-full min-h-[46px] rounded-xl bg-red-600 disabled:opacity-40 text-white text-sm font-semibold"
          >
            {busy ? 'Processing...' : 'Confirm reset'}
          </button>
        </div>
      </BottomSheet>
    </div>
  );
};
