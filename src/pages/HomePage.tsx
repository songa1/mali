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
  Loader2,
  PieChart,
  PiggyBank,
  Plus,
  Repeat,
  Search,
  TrendingUp,
  X,
} from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import {
  computeBudgetProgress,
  computeNetSummary,
  computeSavingsGoalProgress,
  formatMoney,
  getDateKey,
  getMonthKey,
  getUpcomingRecurringReminders,
  isChargeTransaction,
  isSavingsTransaction,
  isSpendTransactionType,
  parseDecimalInput,
  truncateTo2Decimals,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type { ExpectedIncomeEvent, RecurringTransaction, Transaction, TransactionType } from '@shared/schemas';
import { useMaliUser } from '../hooks/useMaliUser';
import { createTransactionGroup, resolveExpectedIncomeEvent } from '../lib/maliData';
import { useBudgetStore } from '../store/budgetStore';
import { useUiStore } from '../store/uiStore';
import { BottomSheet } from '../components/BottomSheet';

export const HomePage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const {
    user,
    profile,
    accounts,
    people,
    businesses,
    budgetItems,
    debts,
    incomeStreams,
    incomeSources,
    transactions,
    recurringTransactions,
    tasks,
    savingsGoals,
    expectedIncomeEvents,
  } = data;

  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const pushToast = useUiStore((s) => s.pushToast);
  const busyRecurringId = useBudgetStore((s) => s.busyRecurringId);
  const busyRecurringAction = useBudgetStore((s) => s.busyRecurringAction);
  const postScheduleNow = useBudgetStore((s) => s.postScheduleNow);
  const skipScheduleNext = useBudgetStore((s) => s.skipScheduleNext);

  const currency = profile?.currency || 'RWF';
  const currentMonth = getMonthKey();

  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [groupName, setGroupName] = useState('');
  const [grouping, setGrouping] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [txSearch, setTxSearch] = useState('');
  const [txTypeFilter, setTxTypeFilter] = useState<'all' | TransactionType>('all');
  const [txAccountFilter, setTxAccountFilter] = useState<string>('all');
  const [txDateFrom, setTxDateFrom] = useState('');
  const [txDateTo, setTxDateTo] = useState('');
  const [incomeModalEvent, setIncomeModalEvent] = useState<ExpectedIncomeEvent | null>(null);
  const [incomeAmountStr, setIncomeAmountStr] = useState('');
  const [incomeAccountId, setIncomeAccountId] = useState('');
  const [incomeSourceId, setIncomeSourceId] = useState('');
  const [resolvingOutcome, setResolvingOutcome] = useState<'received' | 'partial' | 'missed' | null>(null);

  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived), [accounts]);
  const netSummary = useMemo(() => computeNetSummary(accounts, debts, currency), [accounts, debts, currency]);
  const openIOwe = useMemo(
    () => debts.filter((d) => d.direction === 'iOwe' && d.status === 'open' && d.remainingBalance > 0),
    [debts],
  );
  const openTheyOwe = useMemo(
    () => debts.filter((d) => d.direction === 'theyOwe' && d.status === 'open' && d.remainingBalance > 0),
    [debts],
  );
  const homeSavingsSummary = useMemo(() => {
    const active = savingsGoals.filter((g) => g.status !== 'archived');
    const totalSaved = truncateTo2Decimals(active.reduce((acc, g) => acc + g.savedAmount, 0));
    const totalTarget = truncateTo2Decimals(active.reduce((acc, g) => acc + g.targetAmount, 0));
    const prog = computeSavingsGoalProgress(totalSaved, totalTarget);
    return { goals: active, totalSaved, totalTarget, pct: prog.pct };
  }, [savingsGoals]);

  const monthStats = useMemo(() => {
    const monthTxs = transactions.filter((t) => t.month === currentMonth);
    const earned = truncateTo2Decimals(
      monthTxs
        .filter((t) => t.type === 'income' || (t.type === 'business_draw' && t.businessDrawKind !== 'loan'))
        .reduce((acc, t) => acc + t.amount, 0),
    );
    const spent = truncateTo2Decimals(
      monthTxs
        .filter((t) => t.type === 'expense' || t.type === 'business_investment')
        .reduce((acc, t) => acc + t.amount, 0),
    );
    const charges = truncateTo2Decimals(
      monthTxs
        .filter((t) => isChargeTransaction(t))
        .reduce((acc, t) => acc + t.amount, 0),
    );
    const plannedIncome = truncateTo2Decimals(
      incomeStreams
        .filter((s) => s.active)
        .reduce((acc, s) => acc + s.expectedAmount, 0),
    );
    const plannedBudget = truncateTo2Decimals(budgetItems.reduce((acc, b) => acc + b.plannedAmount, 0));
    const leftToSpend = truncateTo2Decimals(Math.max(0, plannedBudget - spent));
    const budgetPct = plannedBudget > 0 ? Math.min(100, truncateTo2Decimals((spent / plannedBudget) * 100)) : 0;

    return { earned, spent, charges, plannedIncome, plannedBudget, leftToSpend, budgetPct };
  }, [transactions, currentMonth, incomeStreams, budgetItems]);

  // Actionable alerts (income due, scheduled recurring due, debt due dates, overspend, carried debts)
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
    const d3 = new Date();
    d3.setDate(d3.getDate() + 3);
    const in3Days = getDateKey(d3);

    for (const ev of expectedIncomeEvents.filter((e) => e.status === 'pending')) {
      list.push({
        id: ev.id,
        title: `Did ${ev.streamName} arrive?`,
        detail: `${formatMoney(ev.expectedAmount, currency)} expected ${ev.dueDate}`,
        kind: 'income',
        event: ev,
      });
    }
    for (const rem of getUpcomingRecurringReminders(recurringTransactions, today, 2)) {
      const rec = rem.recurring;
      const prefix =
        rem.urgency === 'overdue'
          ? 'Overdue'
          : rem.urgency === 'due_today'
            ? 'Due today'
            : `In ${rem.daysUntilDue}d`;
      list.push({
        id: `rec_${rec.id}`,
        title: `${prefix}: ${rec.title}`,
        detail: `${formatMoney(rec.amount, currency)} · ${rec.frequency} (${rec.nextDueDate})${rec.autoPost ? ' · Auto' : ''}`,
        kind: rem.urgency === 'overdue' ? 'over' : 'recurring',
        recurring: rec,
      });
    }

    const seenDebtIds = new Set<string>();
    for (const d of debts.filter(
      (x) => x.status === 'open' && x.remainingBalance > 0 && Boolean(x.dueDate && x.dueDate <= in3Days),
    )) {
      seenDebtIds.add(d.id);
      const isOverdue = Boolean(d.dueDate && d.dueDate < today);
      list.push({
        id: `due_${d.id}`,
        title: `${isOverdue ? 'Overdue' : 'Due soon'}: ${d.direction === 'iOwe' ? 'Pay' : 'Collect'} ${d.personName}`,
        detail: `${formatMoney(d.remainingBalance, currency)} · due ${d.dueDate}`,
        kind: isOverdue ? 'over' : 'debt',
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
    for (const d of debts.filter((x) => x.status === 'open' && x.carriedFromMonth && !seenDebtIds.has(x.id))) {
      list.push({
        id: `debt_${d.id}`,
        title: `${d.direction === 'iOwe' ? 'Pay' : 'Collect'} ${d.personName}`,
        detail: `${formatMoney(d.remainingBalance, currency)} left`,
        kind: 'debt',
      });
    }
    return list.slice(0, 6);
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

  const hasActiveFilters = Boolean(
    txSearch.trim() || txTypeFilter !== 'all' || txAccountFilter !== 'all' || txDateFrom || txDateTo,
  );

  const visibleTxs = useMemo(() => {
    if (!hasActiveFilters) {
      return transactions.slice(0, 12);
    }
    const q = txSearch.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (txTypeFilter !== 'all' && tx.type !== txTypeFilter) return false;
      if (txAccountFilter !== 'all' && tx.accountId !== txAccountFilter && tx.toAccountId !== txAccountFilter) {
        return false;
      }
      if (txDateFrom && tx.date < txDateFrom) return false;
      if (txDateTo && tx.date > txDateTo) return false;
      if (q) {
        const budgetTitle = budgetItems.find((b) => b.id === tx.budgetItemId)?.title || '';
        const personName = people.find((p) => p.id === tx.personId)?.name || '';
        const bizName = businesses.find((b) => b.id === tx.businessId)?.name || '';
        const accName = accounts.find((a) => a.id === tx.accountId)?.name || '';
        const toAccName = tx.toAccountId ? accounts.find((a) => a.id === tx.toAccountId)?.name || '' : '';
        const haystack = [
          tx.note || '',
          budgetTitle,
          personName,
          bizName,
          accName,
          toAccName,
          isChargeTransaction(tx) ? 'item charges fee' : '',
          tx.chargeAmount ? 'fee charges' : '',
          strings.add.types[tx.type],
          String(tx.amount),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    hasActiveFilters,
    transactions,
    txSearch,
    txTypeFilter,
    txAccountFilter,
    txDateFrom,
    txDateTo,
    budgetItems,
    people,
    businesses,
    accounts,
  ]);

  const handleGroupSelected = async () => {
    if (!user || grouping || selectedIds.length < 2 || !groupName.trim()) return;
    setGrouping(true);
    try {
      const picked = transactions.filter((t) => selectedIds.includes(t.id));
      await createTransactionGroup(user.uid, { name: groupName.trim(), transactions: picked });
      setSelecting(false);
      setSelectedIds([]);
      setGroupName('');
      pushToast({ message: `Grouped ${picked.length} entries`, tone: 'success' });
    } finally {
      setGrouping(false);
    }
  };

  const openIncomePrompt = (ev: ExpectedIncomeEvent) => {
    setIncomeModalEvent(ev);
    setIncomeAmountStr(String(ev.expectedAmount));
    setIncomeAccountId(activeAccounts[0]?.id || accounts[0]?.id || '');
    const firstSource = incomeSources.find((s) => s.streamId === ev.streamId);
    setIncomeSourceId(firstSource?.id || '');
  };

  const handleResolveIncome = async (outcome: 'received' | 'partial' | 'missed') => {
    if (!user || !incomeModalEvent || resolvingOutcome) return;
    setResolvingOutcome(outcome);
    try {
      const stream = incomeStreams.find((s) => s.id === incomeModalEvent.streamId);
      const src = incomeSources.find((s) => s.id === incomeSourceId);
      const streamName = incomeModalEvent.streamName;
      await resolveExpectedIncomeEvent(user.uid, incomeModalEvent, stream, {
        outcome,
        actualAmount: outcome === 'missed' ? 0 : parseDecimalInput(incomeAmountStr),
        accountId: incomeAccountId || activeAccounts[0]?.id || accounts[0]?.id,
        sourceId: incomeSourceId || undefined,
        businessId: src?.businessId,
      });
      setIncomeModalEvent(null);
      setIncomeAmountStr('');
      setIncomeAccountId('');
      setIncomeSourceId('');
      pushToast({
        message: outcome === 'missed' ? `${streamName} marked missed` : 'Income recorded',
        tone: outcome === 'missed' ? 'neutral' : 'success',
      });
    } finally {
      setResolvingOutcome(null);
    }
  };

  const getEntryDisplay = (tx: Transaction) => {
    const txCurrency = accounts.find((a) => a.id === tx.accountId)?.currency || currency;
    const isSaving = isSavingsTransaction(tx, budgetItems);
    const linkedBi = tx.budgetItemId ? budgetItems.find((b) => b.id === tx.budgetItemId) : undefined;
    const goalId = tx.savingsGoalId || linkedBi?.savingsGoalId;
    const linkedGoal = goalId ? savingsGoals.find((g) => g.id === goalId) : undefined;
    const savingTag = linkedGoal ? `Saving · ${linkedGoal.title}` : 'Saving';

    switch (tx.type) {
      case 'income':
        return {
          text: formatMoney(tx.amount, txCurrency, { signed: true }),
          cls: 'text-emerald-600 dark:text-emerald-400',
          tag: 'Earned',
        };
      case 'business_draw':
        if (tx.businessDrawKind === 'loan') {
          return {
            text: formatMoney(tx.amount, txCurrency, { signed: true }),
            cls: 'text-amber-700 dark:text-amber-400',
            tag: 'Biz loan · I owe',
          };
        }
        return {
          text: formatMoney(tx.amount, txCurrency, { signed: true }),
          cls: 'text-emerald-600 dark:text-emerald-400',
          tag: 'Biz profit',
        };
      case 'debt_borrowed':
        return {
          text: formatMoney(tx.amount, txCurrency, { signed: true }),
          cls: 'text-amber-700 dark:text-amber-400',
          tag: 'Borrowed · I owe',
        };
      case 'debt_payment':
        return {
          text: formatMoney(-tx.amount, txCurrency, { signed: true }),
          cls: 'text-red-600 dark:text-red-400',
          tag: 'Paid debt',
        };
      case 'lent':
        return {
          text: formatMoney(-tx.amount, txCurrency, { signed: true }),
          cls: 'text-sky-700 dark:text-sky-400',
          tag: 'Lent · owed to me',
        };
      case 'lent_repayment':
        return {
          text: formatMoney(tx.amount, txCurrency, { signed: true }),
          cls: 'text-emerald-600 dark:text-emerald-400',
          tag: 'Repaid to me',
        };
      case 'transfer':
        return {
          text: formatMoney(tx.amount, txCurrency),
          cls: 'text-slate-600 dark:text-slate-300',
          tag: isSaving ? savingTag : 'Transfer',
        };
      case 'business_investment':
        return {
          text: formatMoney(-tx.amount, txCurrency, { signed: true }),
          cls: 'text-slate-900 dark:text-slate-100',
          tag: isSaving ? savingTag : 'Biz in',
        };
      default:
        return {
          text: formatMoney(-tx.amount, txCurrency, { signed: true }),
          cls: 'text-slate-900 dark:text-slate-100',
          tag: isChargeTransaction(tx) ? 'Item charges' : isSaving ? savingTag : null,
        };
    }
  };

  return (
    <div className="space-y-5">
      {/* Top 2-Column Desktop Grid: Net Position & Wallets + This Month */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Net position
              </span>
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                Wallets − I owe + Owed
              </span>
            </div>
            <div
              className={`mt-1 font-money text-3xl md:text-4xl font-bold tracking-tight ${
                netSummary.netPosition < 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {formatMoney(netSummary.netPosition, currency, {
                withSymbol: true,
                signed: netSummary.netPosition < 0,
              })}
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-xs">
              <span className="text-slate-500 dark:text-slate-400">After debts:</span>
              <span
                className={`font-money font-semibold ${
                  netSummary.netAfterDebts < 0
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {formatMoney(netSummary.netAfterDebts, currency, {
                  withSymbol: true,
                  signed: netSummary.netAfterDebts < 0,
                })}
              </span>
            </div>

            {/* Clean 3-column summary: Wallets vs What I owe vs Owed to me */}
            <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-3 gap-2">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {netSummary.hasMultipleCurrencies ? `Wallets (${currency})` : 'Wallets'}
                </div>
                <div
                  className={`mt-0.5 font-money text-sm font-bold ${
                    netSummary.accountsTotal < 0
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {formatMoney(netSummary.accountsTotal, currency, {
                    compact: true,
                    signed: netSummary.accountsTotal < 0,
                  })}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">What I owe</div>
                <div
                  className={`mt-0.5 font-money text-sm font-bold ${
                    netSummary.totalIOwe > 0
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {netSummary.totalIOwe > 0
                    ? formatMoney(-netSummary.totalIOwe, currency, { compact: true, signed: true })
                    : formatMoney(0, currency, { compact: true })}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Owed to me</div>
                <div
                  className={`mt-0.5 font-money text-sm font-bold ${
                    netSummary.totalTheyOwe > 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {netSummary.totalTheyOwe > 0
                    ? formatMoney(netSummary.totalTheyOwe, currency, { compact: true, signed: true })
                    : formatMoney(0, currency, { compact: true })}
                </div>
              </div>
            </div>

            {netSummary.hasMultipleCurrencies && (
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 font-money">
                <span>By currency:</span>
                {netSummary.currencyTotals.map((ct) => (
                  <span key={ct.currency} className="font-semibold text-slate-700 dark:text-slate-200">
                    {ct.currency}{' '}
                    {formatMoney(ct.total, ct.currency, {
                      compact: true,
                      withSymbol: true,
                      signed: ct.total < 0,
                    })}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-x-4 gap-y-2">
            {activeAccounts.map((acc) => {
              const accCur = acc.currency || currency;
              return (
                <Link
                  key={acc.id}
                  to={`/account/${acc.id}`}
                  className="text-xs hover:underline inline-flex items-center gap-1.5"
                >
                  <span className="text-slate-500 dark:text-slate-400">{acc.name}</span>
                  <span
                    className={`font-money font-semibold ${
                      acc.currentBalance < 0
                        ? 'text-red-600 dark:text-red-400'
                        : acc.currentBalance > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-400'
                    }`}
                  >
                    {formatMoney(acc.currentBalance, accCur, {
                      compact: true,
                      withSymbol: accCur !== currency,
                      signed: acc.currentBalance < 0,
                    })}
                  </span>
                </Link>
              );
            })}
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
              {monthStats.charges > 0 && (
                <div className="text-[10px] text-amber-700 dark:text-amber-400 font-money mt-0.5">
                  Incl. {formatMoney(monthStats.charges, currency, { compact: true })} charges
                </div>
              )}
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

      {/* Clear Debt & Receivables Summary */}
      {(openIOwe.length > 0 || openTheyOwe.length > 0) && (
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                What I owe &amp; owed to me
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Debt difference:{' '}
                <span
                  className={`font-money font-semibold ${
                    netSummary.debtNet < 0
                      ? 'text-red-600 dark:text-red-400'
                      : netSummary.debtNet > 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {formatMoney(netSummary.debtNet, currency, { withSymbol: true, signed: true })}
                </span>
              </p>
            </div>
            <Link
              to="/budget"
              className="text-xs font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
            >
              Manage <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* What I owe */}
            <div className="rounded-xl bg-red-50/50 dark:bg-red-950/15 border border-red-100 dark:border-red-900/40 p-3.5">
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-xs font-semibold text-red-700 dark:text-red-400">
                  What I owe ({openIOwe.length})
                </span>
                <span className="font-money text-sm font-bold text-red-600 dark:text-red-400">
                  {netSummary.totalIOwe > 0
                    ? formatMoney(-netSummary.totalIOwe, currency, { withSymbol: true, signed: true })
                    : formatMoney(0, currency, { withSymbol: true })}
                </span>
              </div>
              {openIOwe.length === 0 ? (
                <p className="text-xs text-slate-400">No open debts.</p>
              ) : (
                <div className="space-y-2">
                  {openIOwe.slice(0, 4).map((d) => (
                    <div key={d.id} className="flex items-center justify-between gap-2 text-xs">
                      {d.personId ? (
                        <Link
                          to={`/person/${d.personId}`}
                          className="font-medium text-slate-800 dark:text-slate-200 hover:underline truncate"
                        >
                          {d.personName}
                        </Link>
                      ) : d.businessId ? (
                        <Link
                          to={`/business/${d.businessId}`}
                          className="font-medium text-slate-800 dark:text-slate-200 hover:underline truncate"
                        >
                          {d.personName}
                        </Link>
                      ) : (
                        <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{d.personName}</span>
                      )}
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-money font-semibold text-red-600 dark:text-red-400">
                          {formatMoney(-d.remainingBalance, currency, { compact: true, signed: true })}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            openAddSheet({
                              type: 'debt_payment',
                              personId: d.personId,
                              businessId: d.businessId,
                            })
                          }
                          className="min-h-[28px] px-2.5 rounded-lg bg-red-600 text-white text-[11px] font-medium"
                        >
                          Pay
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Owed to me */}
            <div className="rounded-xl bg-emerald-50/50 dark:bg-emerald-950/15 border border-emerald-100 dark:border-emerald-900/40 p-3.5">
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                  Owed to me ({openTheyOwe.length})
                </span>
                <span className="font-money text-sm font-bold text-emerald-600 dark:text-emerald-400">
                  {netSummary.totalTheyOwe > 0
                    ? formatMoney(netSummary.totalTheyOwe, currency, { withSymbol: true, signed: true })
                    : formatMoney(0, currency, { withSymbol: true })}
                </span>
              </div>
              {openTheyOwe.length === 0 ? (
                <p className="text-xs text-slate-400">Nobody owes you.</p>
              ) : (
                <div className="space-y-2">
                  {openTheyOwe.slice(0, 4).map((d) => (
                    <div key={d.id} className="flex items-center justify-between gap-2 text-xs">
                      {d.personId ? (
                        <Link
                          to={`/person/${d.personId}`}
                          className="font-medium text-slate-800 dark:text-slate-200 hover:underline truncate"
                        >
                          {d.personName}
                        </Link>
                      ) : (
                        <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{d.personName}</span>
                      )}
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-money font-semibold text-emerald-600 dark:text-emerald-400">
                          {formatMoney(d.remainingBalance, currency, { compact: true, signed: true })}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            openAddSheet({
                              type: 'lent_repayment',
                              personId: d.personId,
                            })
                          }
                          className="min-h-[28px] px-2.5 rounded-lg bg-[#0D7A5F] text-white text-[11px] font-medium"
                        >
                          Repaid
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Savings Goals Snapshot */}
      {homeSavingsSummary.goals.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <PiggyBank className="w-4 h-4 text-[#0D7A5F] shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Savings goals
                </h2>
                <p className="text-xs font-money text-slate-500 dark:text-slate-400">
                  {formatMoney(homeSavingsSummary.totalSaved, currency)} /{' '}
                  {formatMoney(homeSavingsSummary.totalTarget, currency, { withSymbol: true })} ({homeSavingsSummary.pct}%)
                </p>
              </div>
            </div>
            <Link
              to="/budget?tab=savings"
              className="text-xs font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline inline-flex items-center gap-1 shrink-0"
            >
              Manage <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {homeSavingsSummary.goals.slice(0, 4).map((g) => {
              const gp = computeSavingsGoalProgress(g.savedAmount, g.targetAmount, g.allocatedFromBudget);
              const linkedBiz = g.businessId ? businesses.find((b) => b.id === g.businessId) : undefined;
              return (
                <div
                  key={g.id}
                  className="rounded-xl border border-slate-100 dark:border-slate-800 p-3 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {g.title}
                      </div>
                      {linkedBiz && (
                        <Link
                          to={`/business/${linkedBiz.id}`}
                          className="text-[11px] font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                        >
                          <Briefcase className="w-3 h-3" />
                          {linkedBiz.name}
                        </Link>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        openAddSheet({
                          type: 'expense',
                          savingsGoalId: g.id,
                          budgetItemId: g.budgetItemId,
                          businessId: g.businessId,
                          note: g.title,
                        })
                      }
                      aria-label={`Contribute to ${g.title}`}
                      className="min-h-[30px] px-2.5 rounded-lg bg-[#0D7A5F] text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0"
                    >
                      <Plus className="w-3 h-3" />
                      Save
                    </button>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${gp.completed ? 'bg-emerald-600' : 'bg-[#0D7A5F]'}`}
                      style={{ width: `${gp.pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-money text-slate-500 dark:text-slate-400">
                    <span>
                      {formatMoney(gp.saved, currency, { compact: true })} /{' '}
                      {formatMoney(gp.target, currency, { compact: true })}
                    </span>
                    <span>{gp.rawPct}%</span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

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
                    <div className="grid grid-cols-2 gap-1.5 shrink-0 min-w-[132px]">
                      <button
                        type="button"
                        disabled={busyRecurringId === a.recurring.id}
                        onClick={async () => {
                          if (!user || !a.recurring) return;
                          await postScheduleNow(user.uid, a.recurring, debts, tasks, currency);
                          pushToast({ message: `Posted ${a.recurring.title}`, tone: 'success' });
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[#0D7A5F] text-white text-xs font-medium inline-flex items-center justify-center gap-1 disabled:opacity-50"
                      >
                        {busyRecurringId === a.recurring.id && busyRecurringAction === 'post' && (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        )}
                        {busyRecurringId === a.recurring.id && busyRecurringAction === 'post' ? 'Posting...' : 'Post'}
                      </button>
                      <button
                        type="button"
                        disabled={busyRecurringId === a.recurring.id}
                        onClick={async () => {
                          if (!user || !a.recurring) return;
                          const nextDue = await skipScheduleNext(user.uid, a.recurring);
                          if (nextDue) {
                            pushToast({ message: `Skipped to ${nextDue}`, tone: 'neutral' });
                          }
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1 disabled:opacity-50"
                      >
                        {busyRecurringId === a.recurring.id && busyRecurringAction === 'skip' && (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        )}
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

      {/* Recent Activity with Search/Filters, Multi-Select Grouping & Tap-to-Edit */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
        <div className="flex items-center justify-between gap-3 mb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {hasActiveFilters ? 'Filtered entries' : 'Recent entries'}
            </h2>
            {hasActiveFilters && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Showing {visibleTxs.length} matching {visibleTxs.length === 1 ? 'entry' : 'entries'}
              </p>
            )}
          </div>
          {transactions.length > 0 && (
            <div className={`grid gap-2 shrink-0 ${transactions.length >= 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              <button
                type="button"
                onClick={() => setSearchOpen((v) => !v)}
                className={`min-h-[36px] px-3 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1.5 ${
                  searchOpen || hasActiveFilters
                    ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                <Search className="w-3.5 h-3.5" />
                Search
              </button>
              {transactions.length >= 2 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelecting(!selecting);
                    setSelectedIds([]);
                  }}
                  className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1.5 text-slate-700 dark:text-slate-300"
                >
                  <Layers className="w-3.5 h-3.5" />
                  {selecting ? 'Cancel' : 'Group'}
                </button>
              )}
            </div>
          )}
        </div>

        {(searchOpen || hasActiveFilters) && (
          <div className="mb-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 p-3 space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={txSearch}
                onChange={(e) => setTxSearch(e.target.value)}
                placeholder="Search note, person, business, wallet, or amount..."
                className="w-full min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] pl-8 pr-3 text-xs"
              />
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              <select
                aria-label="Filter by type"
                value={txTypeFilter}
                onChange={(e) => setTxTypeFilter(e.target.value as 'all' | TransactionType)}
                className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="all">All types</option>
                {(Object.keys(strings.add.types) as TransactionType[]).map((tKey) => (
                  <option key={tKey} value={tKey}>
                    {strings.add.types[tKey]}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter by wallet"
                value={txAccountFilter}
                onChange={(e) => setTxAccountFilter(e.target.value)}
                className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="all">All wallets</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <input
                type="date"
                aria-label="From date"
                value={txDateFrom}
                onChange={(e) => setTxDateFrom(e.target.value)}
                className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
              />
              <input
                type="date"
                aria-label="To date"
                value={txDateTo}
                onChange={(e) => setTxDateTo(e.target.value)}
                className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
              />
            </div>
            {hasActiveFilters && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setTxSearch('');
                    setTxTypeFilter('all');
                    setTxAccountFilter('all');
                    setTxDateFrom('');
                    setTxDateTo('');
                  }}
                  className="text-xs font-medium text-[#0D7A5F] dark:text-emerald-400 inline-flex items-center gap-1 hover:underline"
                >
                  <X className="w-3.5 h-3.5" /> Clear filters
                </button>
              </div>
            )}
          </div>
        )}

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
              disabled={grouping || !groupName.trim()}
              onClick={handleGroupSelected}
              className="min-h-[40px] px-4 rounded-lg bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {grouping && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {grouping ? 'Creating...' : `Create (${selectedIds.length})`}
            </button>
          </div>
        )}

        {visibleTxs.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {hasActiveFilters ? 'No entries match these filters.' : strings.home.emptyTransactions}
            </p>
            {!hasActiveFilters && (
              <button
                type="button"
                onClick={() => openAddSheet()}
                className="mt-3 min-h-[44px] px-5 rounded-xl bg-[#0D7A5F] text-white text-sm font-medium"
              >
                {strings.home.addFirst}
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {visibleTxs.map((tx) => {
              const display = getEntryDisplay(tx);
              const checked = selectedIds.includes(tx.id);
              const budgetTitle = budgetItems.find((b) => b.id === tx.budgetItemId)?.title;
              const accountObj = accounts.find((a) => a.id === tx.accountId);
              const accountName = accountObj?.name || '';
              const txCurrency = accountObj?.currency || currency;
              const toAccountName = tx.toAccountId ? accounts.find((a) => a.id === tx.toAccountId)?.name : '';

              return (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => {
                    if (selecting) {
                      setSelectedIds((prev) =>
                        prev.includes(tx.id) ? prev.filter((id) => id !== tx.id) : [...prev, tx.id],
                      );
                    } else {
                      openEditTransaction(tx);
                    }
                  }}
                  className="w-full text-left py-3 px-1 -mx-1 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40 flex items-center justify-between gap-3 transition-colors"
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
                        <span>
                          {tx.type === 'transfer' && toAccountName
                            ? `${accountName} → ${toAccountName}`
                            : accountName}
                        </span>
                        {display.tag && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span
                              className={
                                tx.type === 'debt_borrowed' || (tx.type === 'business_draw' && tx.businessDrawKind === 'loan')
                                  ? 'text-amber-700 dark:text-amber-400 font-medium'
                                  : isSavingsTransaction(tx, budgetItems)
                                    ? 'text-[#0D7A5F] dark:text-emerald-400 font-medium'
                                    : ''
                              }
                            >
                              {display.tag}
                            </span>
                          </>
                        )}
                        {tx.businessId && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{businesses.find((b) => b.id === tx.businessId)?.name || 'Business'}</span>
                          </>
                        )}
                        {tx.taskId && (
                          <>
                            <span aria-hidden="true">·</span>
                            <CheckSquare className="w-3 h-3 inline" />
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className={`font-money text-sm font-semibold ${display.cls}`}>
                      {display.text}
                    </div>
                    {tx.chargeAmount && tx.chargeAmount > 0 && (
                      <div className="font-money text-[10px] text-amber-700 dark:text-amber-400">
                        + {formatMoney(tx.chargeAmount, txCurrency, { compact: true })} fee
                      </div>
                    )}
                  </div>
                </button>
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
                inputMode="decimal"
                min={0}
                step="0.01"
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
                  {(activeAccounts.length > 0 ? activeAccounts : accounts).map((a) => (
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
                disabled={resolvingOutcome !== null}
                onClick={() => void handleResolveIncome('received')}
                className="min-h-[44px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {resolvingOutcome === 'received' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {resolvingOutcome === 'received' ? 'Saving...' : 'Received'}
              </button>
              <button
                type="button"
                disabled={resolvingOutcome !== null}
                onClick={() => void handleResolveIncome('partial')}
                className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {resolvingOutcome === 'partial' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {resolvingOutcome === 'partial' ? 'Saving...' : 'Partial'}
              </button>
              <button
                type="button"
                disabled={resolvingOutcome !== null}
                onClick={() => void handleResolveIncome('missed')}
                className="min-h-[44px] rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {resolvingOutcome === 'missed' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {resolvingOutcome === 'missed' ? 'Saving...' : "Didn't come"}
              </button>
            </div>
          </div>
        )}
      </BottomSheet>
    </div>
  );
};
