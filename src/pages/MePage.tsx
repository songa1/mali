import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  Bell,
  Briefcase,
  ChevronRight,
  Copy,
  Download,
  LogOut,
  Mail,
  Pause,
  Play,
  Plus,
  Repeat,
  Share2,
  SkipForward,
  Sparkles,
  Trash2,
  Users,
  Wallet,
} from 'lucide-react';
import { advanceDueDate, formatMoney, getDateKey } from '@shared/finance';
import { strings } from '@shared/i18n';
import { CURRENCY_META, type CurrencyCode, type IncomeFrequency } from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { useMaliUser } from '../hooks/useMaliUser';
import { auth, db } from '../lib/firebase';
import {
  createOrUpdateAccount,
  deleteAccount,
  deleteBusiness,
  deletePerson,
  deleteRecurringTransaction,
  executeRecurringTransaction,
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
import { useUiStore } from '../store/uiStore';

type ManageSheet = 'accounts' | 'people' | 'businesses' | 'streams' | 'scheduled' | 'reset' | null;

export const MePage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const {
    user,
    profile,
    accounts,
    people,
    businesses,
    incomeStreams,
    incomeSources,
    recurringTransactions,
    debts,
    tasks,
    transactions,
    referralCount,
  } = data;
  const pushToast = useUiStore((s) => s.pushToast);
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const currency = profile?.currency || 'RWF';

  const [sheet, setSheet] = useState<ManageSheet>(null);
  const [resetInput, setResetInput] = useState('');
  const [busy, setBusy] = useState(false);

  // Quick add states
  const [accName, setAccName] = useState('');
  const [accType, setAccType] = useState<'cash' | 'mobile_money' | 'bank' | 'other'>('mobile_money');
  const [accBal, setAccBal] = useState('');

  const [personName, setPersonName] = useState('');
  const [personPhone, setPersonPhone] = useState('');

  const [bizName, setBizName] = useState('');
  const [bizNote, setBizNote] = useState('');

  const [streamName, setStreamName] = useState('');
  const [streamAmt, setStreamAmt] = useState('');
  const [streamFreq, setStreamFreq] = useState<IncomeFrequency>('monthly');
  const [sourceStreamId, setSourceStreamId] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [sourceBizId, setSourceBizId] = useState('');

  if (!user || !profile) return null;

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
    if (vapidKey) {
      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: vapidKey,
        });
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
      } catch {
        // fallback toggle still saves
      }
    }
    await updateUserProfile(user.uid, {
      notificationPrefs: { ...profile.notificationPrefs, pushEnabled: true },
    });
    pushToast({ message: 'Push alerts enabled', tone: 'success' });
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
          { key: 'accounts' as const, label: strings.me.accounts, count: accounts.length, icon: Wallet },
          { key: 'people' as const, label: strings.me.people, count: people.length, icon: Users },
          { key: 'businesses' as const, label: strings.me.businesses, count: businesses.length, icon: Briefcase },
          { key: 'streams' as const, label: strings.me.incomeStreams, count: incomeStreams.length, icon: Plus },
          { key: 'scheduled' as const, label: strings.me.scheduled, count: recurringTransactions.length, icon: Repeat },
        ].map((row) => {
          const Icon = row.icon;
          return (
            <button
              key={row.key}
              type="button"
              onClick={() => setSheet(row.key)}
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
                void updateUserProfile(user.uid, {
                  reportFrequency: e.target.value as 'off' | 'weekly' | 'monthly',
                })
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
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 flex flex-wrap items-center justify-between gap-3">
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
          className="min-h-[44px] px-4 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold inline-flex items-center gap-2"
        >
          <LogOut className="w-4 h-4" />
          {strings.auth.signOut}
        </button>
      </section>

      {/* Manage Accounts Sheet */}
      <BottomSheet open={sheet === 'accounts'} onClose={() => setSheet(null)} title="Accounts">
        <div className="space-y-4">
          <div className="space-y-2">
            {accounts.map((a) => (
              <div key={a.id} className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                <div>
                  <div className="text-sm font-medium">{a.name}</div>
                  <div className="text-xs text-slate-500 font-money">{formatMoney(a.currentBalance, currency, { withSymbol: true })}</div>
                </div>
                <button type="button" onClick={() => void deleteAccount(user.uid, a.id)} className="text-slate-400 hover:text-red-500">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-12 gap-2">
            <input
              type="text"
              value={accName}
              onChange={(e) => setAccName(e.target.value)}
              placeholder="Name"
              className="col-span-5 min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
            />
            <select
              value={accType}
              onChange={(e) => setAccType(e.target.value as typeof accType)}
              className="col-span-3 min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
            >
              <option value="mobile_money">MoMo</option>
              <option value="bank">Bank</option>
              <option value="cash">Cash</option>
            </select>
            <input
              type="number"
              inputMode="numeric"
              value={accBal}
              onChange={(e) => setAccBal(e.target.value)}
              placeholder="0"
              className="col-span-4 min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs font-money"
            />
            <button
              type="button"
              onClick={async () => {
                if (!accName.trim()) return;
                await createOrUpdateAccount(user.uid, {
                  name: accName.trim(),
                  type: accType,
                  openingBalance: parseInt(accBal || '0', 10) || 0,
                });
                setAccName('');
                setAccBal('');
              }}
              className="col-span-12 min-h-[42px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
            >
              Add wallet
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* Manage People Sheet */}
      <BottomSheet open={sheet === 'people'} onClose={() => setSheet(null)} title="People">
        <div className="space-y-4">
          <div className="space-y-2">
            {people.map((p) => (
              <div key={p.id} className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                <div>
                  <div className="text-sm font-medium">{p.name}</div>
                  {p.phone && <div className="text-xs text-slate-500">{p.phone}</div>}
                </div>
                <button type="button" onClick={() => void deletePerson(user.uid, p.id)} className="text-slate-400 hover:text-red-500">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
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
            <button
              type="button"
              onClick={async () => {
                if (!personName.trim()) return;
                await savePerson(user.uid, { name: personName.trim(), phone: personPhone.trim() || undefined });
                setPersonName('');
                setPersonPhone('');
              }}
              className="col-span-2 min-h-[42px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
            >
              Add person
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* Manage Businesses Sheet */}
      <BottomSheet open={sheet === 'businesses'} onClose={() => setSheet(null)} title="Businesses">
        <div className="space-y-4">
          <div className="space-y-2">
            {businesses.map((b) => (
              <div key={b.id} className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                <Link to={`/business/${b.id}`} onClick={() => setSheet(null)} className="text-sm font-medium text-[#0D7A5F] hover:underline">
                  {b.name}
                </Link>
                <button type="button" onClick={() => void deleteBusiness(user.uid, b.id)} className="text-slate-400 hover:text-red-500">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
          <div className="space-y-2">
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
            <button
              type="button"
              onClick={async () => {
                if (!bizName.trim()) return;
                await saveBusiness(user.uid, { name: bizName.trim(), note: bizNote.trim() || undefined });
                setBizName('');
                setBizNote('');
              }}
              className="w-full min-h-[42px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
            >
              Add business
            </button>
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
                  {businesses.map((b) => (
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

                  <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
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
                      className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1"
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
                      className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1"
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
