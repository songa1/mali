import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Briefcase,
  Check,
  CheckSquare,
  Layers,
  PieChart,
  Repeat,
  TrendingUp,
} from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import {
  advanceDueDate,
  computeBudgetProgress,
  formatMoney,
  getDateKey,
  getDueRecurringTransactions,
  getMonthKey,
  isSpendTransactionType,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type { ExpectedIncomeEvent, RecurringTransaction } from '@shared/schemas';
import { useMaliUser } from '../hooks/useMaliUser';
import {
  createTransactionGroup,
  executeRecurringTransaction,
  resolveExpectedIncomeEvent,
  updateRecurringTransaction,
} from '../lib/maliData';
import { useUiStore } from '../store/uiStore';
import { BottomSheet } from '../components/BottomSheet';

export const HomePage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const {
    user,
    profile,
    accounts,
    businesses,
    budgetItems,
    debts,
    incomeStreams,
    incomeSources,
    transactions,
    recurringTransactions,
    tasks,
    expectedIncomeEvents,
  } = data;

  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const pushToast = useUiStore((s) => s.pushToast);
  const currency = profile?.currency || 'RWF';
  const currentMonth = getMonthKey();

  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [groupName, setGroupName] = useState('');
  const [incomeModalEvent, setIncomeModalEvent] = useState<ExpectedIncomeEvent | null>(null);
  const [incomeAmountStr, setIncomeAmountStr] = useState('');
  const [incomeAccountId, setIncomeAccountId] = useState('');
  const [incomeSourceId, setIncomeSourceId] = useState('');

  const totalBalance = useMemo(
    () => accounts.reduce((acc, a) => acc + a.currentBalance, 0),
    [accounts],
  );

  const monthStats = useMemo(() => {
    const monthTxs = transactions.filter((t) => t.month === currentMonth);
    const earned = monthTxs
      .filter((t) => t.type === 'income' || (t.type === 'business_draw' && t.businessDrawKind === 'income'))
      .reduce((acc, t) => acc + t.amount, 0);
    const spent = monthTxs
      .filter((t) => t.type === 'expense' || t.type === 'business_investment')
      .reduce((acc, t) => acc + t.amount, 0);
    const plannedIncome = incomeStreams
      .filter((s) => s.active)
      .reduce((acc, s) => acc + s.expectedAmount, 0);
    const plannedBudget = budgetItems.reduce((acc, b) => acc + b.plannedAmount, 0);
    const leftToSpend = Math.max(0, plannedBudget - spent);
    const budgetPct = plannedBudget > 0 ? Math.min(100, Math.round((spent / plannedBudget) * 100)) : 0;

    return { earned, spent, plannedIncome, plannedBudget, leftToSpend, budgetPct };
  }, [transactions, currentMonth, incomeStreams, budgetItems]);

  // Actionable alerts (income due, scheduled recurring due, overspend, carried debts)
  const alerts = useMemo(() => {
    const list: Array<{
      id: string;
      title: string;
      detail: string;
      kind: 'income' | 'recurring' | 'over' | 'debt';
      event?: ExpectedIncomeEvent;
      recurring?: RecurringTransaction;
    }> = [];
    const today = getDateKey();
    for (const ev of expectedIncomeEvents.filter((e) => e.status === 'pending')) {
      list.push({
        id: ev.id,
        title: `Did ${ev.streamName} arrive?`,
        detail: `${formatMoney(ev.expectedAmount, currency)} expected ${ev.dueDate}`,
        kind: 'income',
        event: ev,
      });
    }
    for (const rec of getDueRecurringTransactions(recurringTransactions, today, { manualOnly: true })) {
      list.push({
        id: `rec_${rec.id}`,
        title: `Due: ${rec.title}`,
        detail: `${formatMoney(rec.amount, currency)} · ${rec.frequency} (${rec.nextDueDate})`,
        kind: 'recurring',
        recurring: rec,
      });
    }
    for (const b of budgetItems) {
      const prog = computeBudgetProgress(b.plannedAmount, b.spentAmount);
      if (prog.overBy > 0) {
        list.push({
          id: `over_${b.id}`,
          title: `${b.title} over budget`,
          detail: `${formatMoney(prog.overBy, currency)} over`,
          kind: 'over',
        });
      }
    }
    for (const d of debts.filter((x) => x.status === 'open' && x.carriedFromMonth)) {
      list.push({
        id: `debt_${d.id}`,
        title: `${d.direction === 'iOwe' ? 'Pay' : 'Collect'} ${d.personName}`,
        detail: `${formatMoney(d.remainingBalance, currency)} left`,
        kind: 'debt',
      });
    }
    return list.slice(0, 5);
  }, [expectedIncomeEvents, recurringTransactions, budgetItems, debts, currency]);

  // 7-day spending chart data
  const last7Days = useMemo(() => {
    const days: Array<{ day: string; date: string; spent: number }> = [];
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const key = getDateKey(d);
      const dayLabel = d.toLocaleDateString('en-US', { weekday: 'short' }).slice(0, 2);
      const spent = transactions
        .filter((t) => t.date === key && isSpendTransactionType(t.type))
        .reduce((acc, t) => acc + t.amount, 0);
      days.push({ day: dayLabel, date: key, spent });
    }
    return days;
  }, [transactions]);

  const recentTxs = useMemo(() => transactions.slice(0, 12), [transactions]);

  const handleGroupSelected = async () => {
    if (!user || selectedIds.length < 2 || !groupName.trim()) return;
    const picked = transactions.filter((t) => selectedIds.includes(t.id));
    await createTransactionGroup(user.uid, { name: groupName.trim(), transactions: picked });
    setSelecting(false);
    setSelectedIds([]);
    setGroupName('');
    pushToast({ message: `Grouped ${picked.length} entries`, tone: 'success' });
  };

  const openIncomePrompt = (ev: ExpectedIncomeEvent) => {
    setIncomeModalEvent(ev);
    setIncomeAmountStr(String(ev.expectedAmount));
    setIncomeAccountId(accounts[0]?.id || '');
    const firstSource = incomeSources.find((s) => s.streamId === ev.streamId);
    setIncomeSourceId(firstSource?.id || '');
  };

  const handleResolveIncome = async (outcome: 'received' | 'partial' | 'missed') => {
    if (!user || !incomeModalEvent) return;
    const stream = incomeStreams.find((s) => s.id === incomeModalEvent.streamId);
    const src = incomeSources.find((s) => s.id === incomeSourceId);
    await resolveExpectedIncomeEvent(user.uid, incomeModalEvent, stream, {
      outcome,
      actualAmount: outcome === 'missed' ? 0 : parseInt(incomeAmountStr || '0', 10) || 0,
      accountId: incomeAccountId || accounts[0]?.id,
      sourceId: incomeSourceId || undefined,
      businessId: src?.businessId,
    });
    setIncomeModalEvent(null);
    pushToast({
      message: outcome === 'missed' ? `${incomeModalEvent.streamName} marked missed` : 'Income recorded',
      tone: outcome === 'missed' ? 'neutral' : 'success',
    });
  };

  return (
    <div className="space-y-5">
      {/* Top 2-Column Desktop Grid: Total Balance + This Month */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between">
          <div>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {strings.home.totalBalance}
            </div>
            <div className="mt-1 font-money text-3xl md:text-4xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {formatMoney(totalBalance, currency, { withSymbol: true })}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-x-5 gap-y-2">
            {accounts.map((acc) => (
              <div key={acc.id} className="text-xs">
                <span className="text-slate-500 dark:text-slate-400">{acc.name}</span>
                <span className="ml-1.5 font-money font-semibold text-slate-800 dark:text-slate-200">
                  {formatMoney(acc.currentBalance, currency, { compact: true })}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {strings.home.thisMonth}
            </h2>
            <Link
              to="/reports"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline"
            >
              <PieChart className="w-3.5 h-3.5" />
              {strings.home.reports}
            </Link>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <ArrowDownRight className="w-3.5 h-3.5 text-emerald-600" />
                {strings.home.incomeLabel}
              </div>
              <div className="mt-1 font-money text-lg font-bold text-emerald-600 dark:text-emerald-400">
                {formatMoney(monthStats.earned, currency, { compact: true })}
              </div>
              <div className="text-[11px] text-slate-400 font-money">
                / {formatMoney(monthStats.plannedIncome, currency, { compact: true })}
              </div>
            </div>

            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <ArrowUpRight className="w-3.5 h-3.5 text-red-600" />
                {strings.home.spentLabel}
              </div>
              <div className="mt-1 font-money text-lg font-bold text-slate-900 dark:text-slate-100">
                {formatMoney(monthStats.spent, currency, { compact: true })}
              </div>
              <div className="text-[11px] text-slate-400 font-money">
                / {formatMoney(monthStats.plannedBudget, currency, { compact: true })}
              </div>
            </div>

            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">{strings.home.leftToSpend}</div>
              <div className="mt-1 font-money text-lg font-bold text-slate-900 dark:text-slate-100">
                {formatMoney(monthStats.leftToSpend, currency, { compact: true })}
              </div>
              <div className="text-[11px] text-slate-400 font-money">{monthStats.budgetPct}% used</div>
            </div>
          </div>

          <div className="mt-4 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${
                monthStats.budgetPct >= 100 ? 'bg-red-600' : 'bg-[#0D7A5F]'
              }`}
              style={{ width: `${monthStats.budgetPct}%` }}
            />
          </div>
        </section>
      </div>

      {/* Alerts + 7-Day Spending */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-6 rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{strings.home.alerts}</h2>
            <span className="text-xs text-slate-400 tabular-nums">{alerts.length}</span>
          </div>

          {alerts.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              All clear for today.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {alerts.map((a) => (
                <div key={a.id} className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {a.kind === 'over' ? (
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                    ) : a.kind === 'income' ? (
                      <TrendingUp className="w-4 h-4 text-[#0D7A5F] shrink-0" />
                    ) : a.kind === 'recurring' ? (
                      <Repeat className="w-4 h-4 text-[#0D7A5F] shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {a.title}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{a.detail}</div>
                    </div>
                  </div>
                  {a.event ? (
                    <button
                      type="button"
                      onClick={() => openIncomePrompt(a.event!)}
                      className="min-h-[36px] px-3 rounded-lg bg-[#0D7A5F] text-white text-xs font-medium shrink-0"
                    >
                      Confirm
                    </button>
                  ) : a.recurring ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          if (!user || !a.recurring) return;
                          await executeRecurringTransaction(user.uid, a.recurring, debts, tasks, { currency });
                          pushToast({ message: `Posted ${a.recurring.title}`, tone: 'success' });
                        }}
                        className="min-h-[36px] px-3 rounded-lg bg-[#0D7A5F] text-white text-xs font-medium"
                      >
                        Post
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!user || !a.recurring) return;
                          const nextDue = advanceDueDate(a.recurring.nextDueDate, a.recurring.frequency);
                          if (nextDue) {
                            await updateRecurringTransaction(user.uid, a.recurring.id, { nextDueDate: nextDue });
                            pushToast({ message: `Skipped to ${nextDue}`, tone: 'neutral' });
                          }
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
                      >
                        Skip
                      </button>
                    </div>
                  ) : (
                    <Link
                      to="/budget"
                      className="min-h-[36px] px-2.5 inline-flex items-center text-xs font-medium text-slate-600 dark:text-slate-300 shrink-0"
                    >
                      Review <ArrowRight className="w-3.5 h-3.5 ml-1" />
                    </Link>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-6 rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {strings.home.last7Days}
            </h2>
            {businesses.length > 0 && (
              <Link
                to={`/business/${businesses[0].id}`}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-[#0D7A5F]"
              >
                <Briefcase className="w-3.5 h-3.5" />
                {businesses[0].name}
              </Link>
            )}
          </div>
          <div className="h-36 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={last7Days}>
                <XAxis dataKey="day" axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                <Tooltip
                  formatter={(v) => [formatMoney(Number(v ?? 0), currency, { withSymbol: true }), 'Spent']}
                  contentStyle={{
                    borderRadius: '10px',
                    border: '1px solid #E2E8F0',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="spent" fill="#0D7A5F" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      {/* Recent Activity with Multi-Select Grouping */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Recent entries</h2>
          {recentTxs.length >= 2 && (
            <button
              type="button"
              onClick={() => {
                setSelecting(!selecting);
                setSelectedIds([]);
              }}
              className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300"
            >
              <Layers className="w-3.5 h-3.5" />
              {selecting ? 'Cancel' : 'Group'}
            </button>
          )}
        </div>

        {selecting && selectedIds.length >= 2 && (
          <div className="mb-4 flex items-center gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
            <input
              type="text"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="Group name (e.g. Event)"
              className="flex-1 min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-3 text-xs"
            />
            <button
              type="button"
              onClick={handleGroupSelected}
              className="min-h-[40px] px-4 rounded-lg bg-[#0D7A5F] text-white text-xs font-semibold"
            >
              Create ({selectedIds.length})
            </button>
          </div>
        )}

        {recentTxs.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm text-slate-500 dark:text-slate-400">{strings.home.emptyTransactions}</p>
            <button
              type="button"
              onClick={() => openAddSheet()}
              className="mt-3 min-h-[44px] px-5 rounded-xl bg-[#0D7A5F] text-white text-sm font-medium"
            >
              {strings.home.addFirst}
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {recentTxs.map((tx) => {
              const isPositive =
                tx.type === 'income' ||
                tx.type === 'debt_borrowed' ||
                tx.type === 'lent_repayment' ||
                tx.type === 'business_draw';
              const checked = selectedIds.includes(tx.id);
              const budgetTitle = budgetItems.find((b) => b.id === tx.budgetItemId)?.title;
              const accountName = accounts.find((a) => a.id === tx.accountId)?.name || '';

              return (
                <div
                  key={tx.id}
                  onClick={() => {
                    if (!selecting) return;
                    setSelectedIds((prev) =>
                      prev.includes(tx.id) ? prev.filter((id) => id !== tx.id) : [...prev, tx.id],
                    );
                  }}
                  className={`py-3 flex items-center justify-between gap-3 ${selecting ? 'cursor-pointer' : ''}`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {selecting && (
                      <span
                        className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                          checked
                            ? 'bg-[#0D7A5F] border-[#0D7A5F] text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {checked && <Check className="w-3.5 h-3.5" />}
                      </span>
                    )}
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {tx.note || budgetTitle || strings.add.types[tx.type]}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate">
                        <span>{tx.date}</span>
                        <span aria-hidden="true">·</span>
                        <span>{accountName}</span>
                        {tx.taskId && (
                          <>
                            <span aria-hidden="true">·</span>
                            <CheckSquare className="w-3 h-3 inline" />
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div
                    className={`font-money text-sm font-semibold shrink-0 ${
                      isPositive
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {formatMoney(isPositive ? tx.amount : -tx.amount, currency, { signed: true })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Expected Income Confirmation Sheet */}
      <BottomSheet
        open={!!incomeModalEvent}
        onClose={() => setIncomeModalEvent(null)}
        title={incomeModalEvent ? `Did ${incomeModalEvent.streamName} arrive?` : ''}
      >
        {incomeModalEvent && (
          <div className="space-y-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Expected {formatMoney(incomeModalEvent.expectedAmount, currency, { withSymbol: true })} on{' '}
              {incomeModalEvent.dueDate}.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Actual amount</label>
              <input
                type="number"
                inputMode="numeric"
                value={incomeAmountStr}
                onChange={(e) => setIncomeAmountStr(e.target.value)}
                className="w-full min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 font-money text-lg font-semibold"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Wallet</label>
                <select
                  value={incomeAccountId}
                  onChange={(e) => setIncomeAccountId(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Source</label>
                <select
                  value={incomeSourceId}
                  onChange={(e) => setIncomeSourceId(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                >
                  <option value="">General</option>
                  {incomeSources
                    .filter((s) => s.streamId === incomeModalEvent.streamId)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 pt-2">
              <button
                type="button"
                onClick={() => void handleResolveIncome('received')}
                className="min-h-[44px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
              >
                Received
              </button>
              <button
                type="button"
                onClick={() => void handleResolveIncome('partial')}
                className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                Partial
              </button>
              <button
                type="button"
                onClick={() => void handleResolveIncome('missed')}
                className="min-h-[44px] rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-semibold"
              >
                Didn&apos;t come
              </button>
            </div>
          </div>
        )}
      </BottomSheet>
    </div>
  );
};
