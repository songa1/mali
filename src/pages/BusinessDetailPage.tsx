import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Archive, ArchiveRestore, ArrowLeft, ArrowRight, CheckCircle2, Loader2, Pencil, PiggyBank, Plus, Trash2, TrendingDown, TrendingUp } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import { computeBusinessPosition, computeSavingsGoalProgress, formatMoney, formatMonthLabel, truncateTo2Decimals } from '@shared/finance';
import { strings } from '@shared/i18n';
import type { CurrencyCode } from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { useMaliUser } from '../hooks/useMaliUser';
import { useDisplayFx } from '../lib/fxRates';
import { archiveBusiness, deleteBusiness, saveBusiness } from '../lib/maliData';
import { useUiStore } from '../store/uiStore';

export const BusinessDetailPage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, profile, accounts, businesses, transactions, debts, tasks, savingsGoals } = data;
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const pushToast = useUiStore((s) => s.pushToast);
  const currency = (profile?.currency || 'RWF') as CurrencyCode;
  const displayFx = useDisplayFx(currency, accounts, transactions);

  const biz = businesses.find((b) => b.id === id);

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editNote, setEditNote] = useState('');
  const [busyAction, setBusyAction] = useState<'save' | 'archive' | 'delete' | null>(null);

  const displayTxs = useMemo(
    () => transactions.map((tx) => displayFx.convertTx(tx)),
    [transactions, displayFx],
  );
  const displayDebts = useMemo(
    () =>
      debts.map((d) => ({
        ...d,
        principalTotal: displayFx.convertValue(d.principalTotal, 'RWF'),
        paidTotal: displayFx.convertValue(d.paidTotal, 'RWF'),
        remainingBalance: displayFx.convertValue(d.remainingBalance, 'RWF'),
      })),
    [debts, displayFx],
  );

  const pos = useMemo(
    () => (id ? computeBusinessPosition(id, displayTxs, displayDebts) : null),
    [id, displayTxs, displayDebts],
  );

  const bizTxs = useMemo(() => transactions.filter((t) => t.businessId === id), [transactions, id]);
  const displayBizTxs = useMemo(() => displayTxs.filter((t) => t.businessId === id), [displayTxs, id]);
  const bizTasks = useMemo(
    () => tasks.filter((t) => t.associationType === 'business' && t.associationId === id),
    [tasks, id],
  );
  const bizSavingsGoals = useMemo(
    () => savingsGoals.filter((g) => g.businessId === id && g.status !== 'archived'),
    [savingsGoals, id],
  );

  const timeline = useMemo(() => {
    const months = Array.from(new Set(displayBizTxs.map((t) => t.month))).sort();
    return months.map((m) => {
      const mTxs = displayBizTxs.filter((t) => t.month === m);
      const invested = truncateTo2Decimals(
        mTxs
          .filter((t) => t.type === 'business_investment' || t.type === 'expense')
          .reduce((a, t) => a + t.amount, 0),
      );
      const returned = truncateTo2Decimals(
        mTxs.filter((t) => t.type === 'business_draw').reduce((a, t) => a + t.amount, 0),
      );
      return { month: formatMonthLabel(m), invested, returned };
    });
  }, [displayBizTxs]);

  if (!biz || !pos) {
    return (
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
        <p className="text-sm text-slate-500">Business not found.</p>
        <Link to="/me" className="mt-3 inline-block text-sm font-medium text-[#0D7A5F]">
          Back to settings
        </Link>
      </div>
    );
  }

  const refCount = bizTxs.length + bizTasks.length;

  const openEdit = () => {
    setEditName(biz.name);
    setEditNote(biz.note || '');
    setEditOpen(true);
  };

  const handleSaveBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !editName.trim() || busyAction) return;
    setBusyAction('save');
    try {
      await saveBusiness(user.uid, {
        id: biz.id,
        name: editName.trim(),
        note: editNote.trim() || undefined,
      });
      setEditName('');
      setEditNote('');
      setEditOpen(false);
      pushToast({ message: 'Business updated', tone: 'success' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleArchive = async () => {
    if (!user || busyAction) return;
    setBusyAction('archive');
    try {
      const next = !biz.archived;
      await archiveBusiness(user.uid, biz.id, next);
      setEditOpen(false);
      pushToast({ message: next ? 'Business archived' : 'Business restored', tone: next ? 'neutral' : 'success' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteBusiness = async () => {
    if (!user || busyAction) return;
    setBusyAction('delete');
    try {
      await deleteBusiness(user.uid, biz.id);
      setEditOpen(false);
      pushToast({ message: 'Business deleted (logged)', tone: 'neutral' });
      navigate('/me');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Link to="/" className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0">
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate">{biz.name}</h1>
              {biz.archived && (
                <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  Archived
                </span>
              )}
            </div>
            {biz.note && <p className="text-xs text-slate-500 truncate">{biz.note}</p>}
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
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => openAddSheet({ type: 'business_investment', businessId: biz.id })}
          className="min-h-[42px] px-3.5 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
        >
          Invest
        </button>
        <button
          type="button"
          onClick={() => openAddSheet({ type: 'business_draw', businessId: biz.id })}
          className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-semibold"
        >
          Draw
        </button>
      </div>

      {/* Profit Indicator + 4 Metrics */}
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-500">Am I in profit?</span>
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
              pos.inProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
            }`}
          >
            {pos.inProfit ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
            {pos.inProfit ? 'In profit' : 'Recovering investment'}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <div className="text-xs text-slate-500">Invested</div>
            <div className="font-money text-lg font-bold">{formatMoney(pos.invested, currency, { compact: true })}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Taken out</div>
            <div className="font-money text-lg font-bold">{formatMoney(pos.totalTakenOut, currency, { compact: true })}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Outstanding loan</div>
            <div className="font-money text-lg font-bold text-red-600 dark:text-red-400">
              {pos.outstandingLoan > 0
                ? formatMoney(-pos.outstandingLoan, currency, { compact: true, signed: true })
                : formatMoney(0, currency, { compact: true })}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Net position</div>
            <div className={`font-money text-lg font-bold ${pos.netPosition >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
              {formatMoney(pos.netPosition, currency, { compact: true, signed: true })}
            </div>
          </div>
        </div>
      </div>

      {timeline.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Invested vs taken out</h2>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={timeline}>
                <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v) => formatMoney(Number(v ?? 0), currency)} />
                <Bar dataKey="invested" fill="#64748B" radius={[4, 4, 0, 0]} />
                <Bar dataKey="returned" fill="#0D7A5F" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {bizSavingsGoals.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <PiggyBank className="w-4 h-4 text-[#0D7A5F]" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Linked savings goals ({bizSavingsGoals.length})
              </h2>
            </div>
            <Link
              to="/budget?tab=savings"
              className="text-xs font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
            >
              Manage <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {bizSavingsGoals.map((g) => {
              const gp = computeSavingsGoalProgress(
                displayFx.convertValue(g.savedAmount, 'RWF'),
                displayFx.convertValue(g.targetAmount, 'RWF'),
                typeof g.allocatedFromBudget === 'number'
                  ? displayFx.convertValue(g.allocatedFromBudget, 'RWF')
                  : undefined,
              );
              const goalTxCount = transactions.filter(
                (t) =>
                  t.type !== 'income' &&
                  (t.savingsGoalId === g.id || (g.budgetItemId && t.budgetItemId === g.budgetItemId)),
              ).length;
              return (
                <div
                  key={g.id}
                  className="rounded-xl border border-slate-100 dark:border-slate-800 p-3.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {g.title}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {gp.rawPct}% reached · {goalTxCount} {goalTxCount === 1 ? 'contribution' : 'contributions'}
                        {gp.allocated > 0 ? ` · ${formatMoney(gp.allocated, currency, { compact: true })} budgeted` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        openAddSheet({
                          type: 'expense',
                          savingsGoalId: g.id,
                          budgetItemId: g.budgetItemId,
                          businessId: biz.id,
                          note: g.title,
                        })
                      }
                      className="min-h-[32px] px-2.5 rounded-lg bg-[#0D7A5F] text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0"
                    >
                      <Plus className="w-3 h-3" />
                      Contribute
                    </button>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${gp.completed ? 'bg-emerald-600' : 'bg-[#0D7A5F]'}`}
                      style={{ width: `${gp.pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-money text-slate-600 dark:text-slate-300">
                    <span>
                      {formatMoney(gp.saved, currency)} / {formatMoney(gp.target, currency, { withSymbol: true })}
                    </span>
                    <span>
                      {gp.remaining > 0 ? `${formatMoney(gp.remaining, currency, { compact: true })} left` : 'Completed'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Linked tasks</h2>
          {bizTasks.length === 0 ? (
            <p className="text-xs text-slate-400">No tasks linked.</p>
          ) : (
            <div className="space-y-2">
              {bizTasks.map((t) => (
                <div key={t.id} className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className={`w-3.5 h-3.5 ${t.status === 'done' ? 'text-emerald-600' : 'text-slate-400'}`} />
                    {t.title}
                  </span>
                  <span className="font-money font-semibold">{displayFx.format(t.totalSpent, 'RWF')}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Transactions</h2>
          {bizTxs.length === 0 ? (
            <p className="text-xs text-slate-400">No entries yet.</p>
          ) : (
            <div className="space-y-1">
              {bizTxs.slice(0, 20).map((tx) => {
                const isLoan = tx.type === 'business_draw' && tx.businessDrawKind === 'loan';
                const isProfit = tx.type === 'business_draw' && tx.businessDrawKind !== 'loan';
                const txCur = displayFx.getTxCurrency(tx);
                const signedAmt = isProfit || isLoan ? tx.amount : -tx.amount;
                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => openEditTransaction(tx)}
                    className="w-full text-left flex items-center justify-between gap-2 py-2 px-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40 text-xs transition-colors"
                  >
                    <span className="text-slate-600 dark:text-slate-400 truncate">
                      {tx.date} · {tx.note || strings.add.types[tx.type]}
                      {isLoan ? ' · Loan (I owe)' : ''}
                    </span>
                    <div className="text-right shrink-0">
                      <span
                        className={`font-money font-semibold block ${
                          isLoan
                            ? 'text-amber-700 dark:text-amber-400'
                            : isProfit
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {displayFx.format(signedAmt, txCur, { signed: true })}
                      </span>
                      {txCur !== currency && (
                        <span className="font-money text-[10px] text-slate-400 block">
                          {formatMoney(tx.amount, txCur, { withSymbol: true })}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Edit Business Sheet */}
      <BottomSheet
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Edit business"
        footer={
          <div className="flex items-center gap-2">
            {refCount === 0 && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleDeleteBusiness()}
                aria-label="Delete business"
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
              ) : biz.archived ? (
                <ArchiveRestore className="w-4 h-4" />
              ) : (
                <Archive className="w-4 h-4" />
              )}
              {busyAction === 'archive'
                ? biz.archived
                  ? 'Restoring...'
                  : 'Archiving...'
                : biz.archived
                  ? 'Restore'
                  : 'Archive'}
            </button>
            <button
              type="submit"
              form="edit-biz-form"
              disabled={busyAction !== null || !editName.trim()}
              className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {busyAction === 'save' && <Loader2 className="w-4 h-4 animate-spin" />}
              {busyAction === 'save' ? 'Saving...' : 'Save'}
            </button>
          </div>
        }
      >
        <form id="edit-biz-form" onSubmit={handleSaveBusiness} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Business name</label>
            <input
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Note (optional)</label>
            <textarea
              rows={2}
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent p-3 text-sm"
            />
          </div>
          {refCount > 0 && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Linked to {refCount} {refCount === 1 ? 'record' : 'records'}. Archive hides it from active pickers while preserving history.
            </p>
          )}
        </form>
      </BottomSheet>
    </div>
  );
};
