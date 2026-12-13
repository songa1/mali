import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Archive, ArchiveRestore, ArrowLeft, Loader2, Pencil, Repeat, Trash2 } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import {
  computeAccountSummary,
  formatMoney,
  formatMonthLabel,
  getAccountDeltas,
  parseDecimalInput,
  truncateTo2Decimals,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import { CURRENCY_META, type AccountType, type CurrencyCode } from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { useMaliUser } from '../hooks/useMaliUser';
import { archiveAccount, createOrUpdateAccount, deleteAccount } from '../lib/maliData';
import { useUiStore } from '../store/uiStore';

const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  mobile_money: 'Mobile Money',
  bank: 'Bank',
  cash: 'Cash',
  other: 'Other',
};

export const AccountDetailPage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, profile, accounts, transactions, recurringTransactions } = data;
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const pushToast = useUiStore((s) => s.pushToast);
  const currency = profile?.currency || 'RWF';

  const account = accounts.find((a) => a.id === id);

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<AccountType>('mobile_money');
  const [editCurrency, setEditCurrency] = useState<CurrencyCode>(currency);
  const [editOpening, setEditOpening] = useState('');
  const [editCurrent, setEditCurrent] = useState('');
  const [busyAction, setBusyAction] = useState<'save' | 'archive' | 'delete' | null>(null);

  const summary = useMemo(
    () => (account ? computeAccountSummary(account, transactions) : null),
    [account, transactions],
  );

  const accountTxs = useMemo(() => {
    if (!id) return [];
    return transactions.filter((tx) => {
      const deltas = getAccountDeltas(tx);
      return deltas[id] !== undefined;
    });
  }, [transactions, id]);

  const linkedRecurring = useMemo(
    () => recurringTransactions.filter((r) => r.accountId === id || r.toAccountId === id),
    [recurringTransactions, id],
  );

  const timeline = useMemo(() => {
    if (!id) return [];
    const months = Array.from(new Set(accountTxs.map((t) => t.month))).sort();
    return months.map((m) => {
      const mTxs = accountTxs.filter((t) => t.month === m);
      let inflow = 0;
      let outflow = 0;
      for (const tx of mTxs) {
        const delta = getAccountDeltas(tx)[id] ?? 0;
        if (delta >= 0) inflow += delta;
        else outflow += Math.abs(delta);
      }
      return {
        month: formatMonthLabel(m),
        inflow: truncateTo2Decimals(inflow),
        outflow: truncateTo2Decimals(outflow),
      };
    });
  }, [accountTxs, id]);

  if (!account || !summary) {
    return (
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
        <p className="text-sm text-slate-500">Wallet not found.</p>
        <Link to="/me" className="mt-3 inline-block text-sm font-medium text-[#0D7A5F]">
          Back to settings
        </Link>
      </div>
    );
  }

  const walletCurrency = account.currency || currency;
  const refCount = accountTxs.length + linkedRecurring.length;

  const openEdit = () => {
    setEditName(account.name);
    setEditType(account.type);
    setEditCurrency(walletCurrency);
    setEditOpening(String(account.openingBalance));
    setEditCurrent(String(account.currentBalance));
    setEditOpen(true);
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !editName.trim() || busyAction) return;
    setBusyAction('save');
    try {
      await createOrUpdateAccount(user.uid, {
        id: account.id,
        name: editName.trim(),
        type: editType,
        currency: editCurrency === currency ? undefined : editCurrency,
        openingBalance: parseDecimalInput(editOpening, { allowNegative: true }),
        currentBalance: parseDecimalInput(editCurrent, { allowNegative: true }),
      });
      setEditName('');
      setEditOpening('');
      setEditCurrent('');
      setEditOpen(false);
      pushToast({ message: 'Wallet updated', tone: 'success' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleArchive = async () => {
    if (!user || busyAction) return;
    setBusyAction('archive');
    try {
      const next = !account.archived;
      await archiveAccount(user.uid, account.id, next);
      setEditOpen(false);
      pushToast({ message: next ? 'Wallet archived' : 'Wallet restored', tone: next ? 'neutral' : 'success' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteAccount = async () => {
    if (!user || busyAction) return;
    setBusyAction('delete');
    try {
      await deleteAccount(user.uid, account.id);
      setEditOpen(false);
      pushToast({ message: 'Wallet deleted (logged)', tone: 'neutral' });
      navigate('/me');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Link
            to="/"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate">
                {account.name}
              </h1>
              {account.archived && (
                <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  Archived
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              {ACCOUNT_TYPE_LABELS[account.type]} · {walletCurrency}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={openEdit}
          className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <Pencil className="w-3.5 h-3.5" />
          Edit
        </button>
      </div>

      {/* Evenly arranged quick actions */}
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => openAddSheet({ type: 'expense' })}
          className="min-h-[42px] px-3 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
        >
          + Expense
        </button>
        <button
          type="button"
          onClick={() => openAddSheet({ type: 'income' })}
          className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-semibold"
        >
          + Income
        </button>
        <button
          type="button"
          onClick={() => openAddSheet({ type: 'transfer' })}
          className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-semibold"
        >
          Transfer
        </button>
      </div>

      {/* 4-Metric Summary Card */}
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-500">Wallet summary</span>
          <span
            className={`text-xs font-semibold font-money ${
              summary.netChange >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
            }`}
          >
            {formatMoney(summary.netChange, walletCurrency, { compact: true, signed: true })} vs opening
          </span>
        </div>

        <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <div className="text-xs text-slate-500">Current</div>
            <div
              className={`font-money text-lg font-bold ${
                summary.currentBalance < 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {formatMoney(summary.currentBalance, walletCurrency, {
                compact: true,
                signed: summary.currentBalance < 0,
              })}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Opening</div>
            <div className="font-money text-lg font-bold text-slate-700 dark:text-slate-300">
              {formatMoney(summary.openingBalance, walletCurrency, {
                compact: true,
                signed: summary.openingBalance < 0,
              })}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Total in</div>
            <div className="font-money text-lg font-bold text-emerald-600 dark:text-emerald-400">
              {formatMoney(summary.totalIn, walletCurrency, { compact: true, signed: summary.totalIn > 0 })}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Total out</div>
            <div className="font-money text-lg font-bold text-red-600 dark:text-red-400">
              {summary.totalOut > 0
                ? formatMoney(-summary.totalOut, walletCurrency, { compact: true, signed: true })
                : formatMoney(0, walletCurrency, { compact: true })}
            </div>
          </div>
        </div>
      </div>

      {/* Monthly Cashflow Chart */}
      {timeline.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Inflow vs outflow</h2>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={timeline}>
                <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v) => formatMoney(Number(v ?? 0), walletCurrency)} />
                <Bar dataKey="inflow" name="Inflow" fill="#0D7A5F" radius={[4, 4, 0, 0]} />
                <Bar dataKey="outflow" name="Outflow" fill="#DC2626" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {/* Scheduled Recurring & Clickable Transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Scheduled entries</h2>
          {linkedRecurring.length === 0 ? (
            <p className="text-xs text-slate-400">No recurring schedules on this wallet.</p>
          ) : (
            <div className="space-y-2">
              {linkedRecurring.map((r) => (
                <div key={r.id} className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 truncate">
                    <Repeat className="w-3.5 h-3.5 text-[#0D7A5F] shrink-0" />
                    {r.title} · {r.frequency}
                  </span>
                  <span className="font-money font-semibold shrink-0">{formatMoney(r.amount, walletCurrency)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Transactions ({summary.txCount})</h2>
          {accountTxs.length === 0 ? (
            <p className="text-xs text-slate-400">No entries yet.</p>
          ) : (
            <div className="space-y-1">
              {accountTxs.slice(0, 20).map((tx) => {
                const delta = getAccountDeltas(tx)[account.id] ?? 0;
                const isDebtBorrow = tx.type === 'debt_borrowed' || (tx.type === 'business_draw' && tx.businessDrawKind === 'loan');
                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => openEditTransaction(tx)}
                    className="w-full text-left flex items-center justify-between gap-2 py-2 px-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40 text-xs transition-colors"
                  >
                    <span className="text-slate-600 dark:text-slate-400 truncate">
                      {tx.date} · {tx.note || strings.add.types[tx.type]}
                    </span>
                    <span
                      className={`font-money font-semibold shrink-0 ${
                        isDebtBorrow
                          ? 'text-amber-700 dark:text-amber-400'
                          : delta > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {formatMoney(delta, walletCurrency, { signed: true })}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Edit Wallet Sheet */}
      <BottomSheet
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Edit wallet"
        footer={
          <div className="flex items-center gap-2">
            {refCount === 0 && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleDeleteAccount()}
                aria-label="Delete wallet"
                className="min-h-[46px] min-w-[46px] shrink-0 flex items-center justify-center rounded-xl border border-red-200 dark:border-red-900 text-red-600 disabled:opacity-50"
              >
                {busyAction === 'delete' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              </button>
            )}
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleToggleArchive()}
              className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {busyAction === 'archive' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : account.archived ? (
                <ArchiveRestore className="w-4 h-4" />
              ) : (
                <Archive className="w-4 h-4" />
              )}
              {busyAction === 'archive'
                ? account.archived
                  ? 'Restoring...'
                  : 'Archiving...'
                : account.archived
                  ? 'Restore'
                  : 'Archive'}
            </button>
            <button
              type="submit"
              form="edit-account-form"
              disabled={busyAction !== null || !editName.trim()}
              className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {busyAction === 'save' && <Loader2 className="w-4 h-4 animate-spin" />}
              {busyAction === 'save' ? 'Saving...' : 'Save'}
            </button>
          </div>
        }
      >
        <form id="edit-account-form" onSubmit={handleSaveAccount} className="space-y-4">
          <div className="grid grid-cols-12 gap-2">
            <div className="col-span-6">
              <label className="block text-xs font-medium text-slate-500 mb-1">Name</label>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
              />
            </div>
            <div className="col-span-3">
              <label className="block text-xs font-medium text-slate-500 mb-1">Type</label>
              <select
                value={editType}
                onChange={(e) => setEditType(e.target.value as AccountType)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
              >
                <option value="mobile_money">MoMo</option>
                <option value="bank">Bank</option>
                <option value="cash">Cash</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div className="col-span-3">
              <label className="block text-xs font-medium text-slate-500 mb-1">Currency</label>
              <select
                value={editCurrency}
                onChange={(e) => setEditCurrency(e.target.value as CurrencyCode)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs font-semibold"
              >
                {(Object.keys(CURRENCY_META) as CurrencyCode[]).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Opening balance ({editCurrency})</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                value={editOpening}
                onChange={(e) => setEditOpening(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Current balance ({editCurrency})</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                value={editCurrent}
                onChange={(e) => setEditCurrent(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
              />
            </div>
          </div>
          {refCount > 0 && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Linked to {refCount} historical {refCount === 1 ? 'record' : 'records'}. Archive hides it from new entries while preserving history.
            </p>
          )}
        </form>
      </BottomSheet>
    </div>
  );
};
