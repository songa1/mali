import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Download, Loader2, Mail, PiggyBank } from 'lucide-react';
import {
  Bar,
  BarChart,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeBusinessPosition,
  computeSavingsGoalProgress,
  computeTransactionChargesSummary,
  formatMoney,
  formatMonthLabel,
  getMonthKey,
  isChargeTransaction,
  isSavingsTransaction,
  shiftMonth,
  truncateTo2Decimals,
} from '@shared/finance';
import { CompactAiInsights } from '../components/CompactAiInsights';
import { useMaliUser } from '../hooks/useMaliUser';
import { auth } from '../lib/firebase';
import { syncReportScheduleWithWorker } from '../lib/workerSync';
import { useUiStore } from '../store/uiStore';

const PIE_COLORS = ['#0D7A5F', '#0284C7', '#D97706', '#7C3AED', '#DC2626', '#64748B'];

export const ReportsPage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const {
    profile,
    accounts,
    transactions,
    budgetItems,
    incomeStreams,
    debts,
    businesses,
    tasks,
    savingsGoals,
    transactionGroups,
  } = data;

  const activeMonth = useUiStore((s) => s.activeMonth);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const pushToast = useUiStore((s) => s.pushToast);
  const currency = profile?.currency || 'RWF';
  const hasMultipleCurrencies = useMemo(
    () => new Set(accounts.map((a) => a.currency || currency)).size > 1,
    [accounts, currency],
  );

  const [scope, setScope] = useState<'month' | 'year'>('month');
  const [sendingReport, setSendingReport] = useState(false);

  const selectedYear = activeMonth.slice(0, 4);
  const prevMonth = shiftMonth(activeMonth, -1);

  const periodTxs = useMemo(() => {
    return transactions.filter((t) =>
      scope === 'month' ? t.month === activeMonth : t.month.startsWith(selectedYear),
    );
  }, [transactions, scope, activeMonth, selectedYear]);

  const prevPeriodTxs = useMemo(() => {
    const prevYear = String(Number(selectedYear) - 1);
    return transactions.filter((t) =>
      scope === 'month' ? t.month === prevMonth : t.month.startsWith(prevYear),
    );
  }, [transactions, scope, prevMonth, selectedYear]);

  const headlines = useMemo(() => {
    const calc = (list: typeof transactions) => {
      const earned = truncateTo2Decimals(
        list
          .filter((t) => t.type === 'income' || (t.type === 'business_draw' && t.businessDrawKind === 'income'))
          .reduce((a, t) => a + t.amount, 0),
      );
      const spent = truncateTo2Decimals(
        list
          .filter((t) => t.type === 'expense' || t.type === 'business_investment')
          .reduce((a, t) => a + t.amount, 0),
      );
      return { earned, spent, net: truncateTo2Decimals(earned - spent) };
    };
    const curr = calc(periodTxs);
    const prev = calc(prevPeriodTxs);
    return {
      curr,
      deltaEarned: truncateTo2Decimals(curr.earned - prev.earned),
      deltaSpent: truncateTo2Decimals(curr.spent - prev.spent),
      deltaNet: truncateTo2Decimals(curr.net - prev.net),
    };
  }, [periodTxs, prevPeriodTxs]);

  const incomeChart = useMemo(() => {
    const mult = scope === 'year' ? 12 : 1;
    return incomeStreams.map((s) => {
      const actual = periodTxs
        .filter((t) => t.type === 'income' && t.incomeStreamId === s.id)
        .reduce((a, t) => a + t.amount, 0);
      return {
        name: s.name,
        planned: s.expectedAmount * mult,
        actual,
        shortfall: Math.max(0, s.expectedAmount * mult - actual),
      };
    });
  }, [incomeStreams, periodTxs, scope]);

  const categoryBreakdown = useMemo(() => {
    const map = new Map<string, number>();
    for (const tx of periodTxs) {
      if (tx.type !== 'expense' && tx.type !== 'business_investment') continue;
      const bi = budgetItems.find((b) => b.id === tx.budgetItemId);
      const label = isChargeTransaction(tx)
        ? 'charges'
        : bi
          ? bi.category
          : tx.type === 'business_investment'
            ? 'investments'
            : 'other';
      map.set(label, (map.get(label) || 0) + tx.amount);
    }
    return Array.from(map.entries()).map(([name, value]) => ({ name, value }));
  }, [periodTxs, budgetItems]);

  const chargesSummary = useMemo(
    () => computeTransactionChargesSummary(periodTxs, transactions),
    [periodTxs, transactions],
  );
  const prevChargesSummary = useMemo(
    () => computeTransactionChargesSummary(prevPeriodTxs, transactions),
    [prevPeriodTxs, transactions],
  );
  const chargesDelta = truncateTo2Decimals(chargesSummary.totalCharged - prevChargesSummary.totalCharged);
  const chargesPctOfSpent =
    headlines.curr.spent > 0
      ? truncateTo2Decimals((chargesSummary.totalCharged / headlines.curr.spent) * 100)
      : 0;

  const cashFlowTrend = useMemo(() => {
    const months = [-4, -3, -2, -1, 0].map((d) => shiftMonth(getMonthKey(), d));
    return months.map((m) => {
      const mTxs = transactions.filter((t) => t.month === m);
      const inAmt = mTxs.filter((t) => t.type === 'income').reduce((a, t) => a + t.amount, 0);
      const outAmt = mTxs
        .filter((t) => t.type === 'expense' || t.type === 'business_investment')
        .reduce((a, t) => a + t.amount, 0);
      return { month: formatMonthLabel(m), earned: inAmt, spent: outAmt };
    });
  }, [transactions]);

  const debtSummary = useMemo(() => {
    const iOwe = debts.filter((d) => d.direction === 'iOwe').reduce((a, d) => a + d.remainingBalance, 0);
    const theyOwe = debts.filter((d) => d.direction === 'theyOwe').reduce((a, d) => a + d.remainingBalance, 0);
    const paid = periodTxs.filter((t) => t.type === 'debt_payment').reduce((a, t) => a + t.amount, 0);
    return { iOwe, theyOwe, paid };
  }, [debts, periodTxs]);

  const savingsReport = useMemo(() => {
    const activeGoals = savingsGoals.filter((g) => g.status !== 'archived');
    const totalSaved = truncateTo2Decimals(activeGoals.reduce((a, g) => a + g.savedAmount, 0));
    const totalTarget = truncateTo2Decimals(activeGoals.reduce((a, g) => a + g.targetAmount, 0));
    const progress = computeSavingsGoalProgress(totalSaved, totalTarget);
    const periodSavingsTxs = periodTxs.filter(
      (t) => t.type !== 'income' && isSavingsTransaction(t, budgetItems),
    );
    const periodSavedSpent = truncateTo2Decimals(
      periodSavingsTxs.reduce((a, t) => a + t.amount, 0),
    );
    return {
      goals: activeGoals,
      totalSaved,
      totalTarget,
      pct: progress.pct,
      periodSavedSpent,
      periodCount: periodSavingsTxs.length,
    };
  }, [savingsGoals, periodTxs, budgetItems]);

  const exportCsv = () => {
    const header = 'date,type,amount,accountId,note,businessId,taskId\n';
    const rows = periodTxs
      .map((t) =>
        [t.date, t.type, t.amount, t.accountId, JSON.stringify(t.note || ''), t.businessId || '', t.taskId || ''].join(','),
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mali-${scope === 'month' ? activeMonth : selectedYear}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSendEmailReport = async () => {
    const workerUrl = import.meta.env.VITE_WORKER_URL;
    setSendingReport(true);
    try {
      if (!workerUrl) {
        pushToast({
          message: 'Worker URL not configured — downloaded CSV instead',
          tone: 'neutral',
        });
        exportCsv();
        return;
      }
      const token = await auth.currentUser?.getIdToken();
      const overBudgetItems = budgetItems
        .map((b) => ({ title: b.title, overBy: Math.max(0, b.spentAmount - b.plannedAmount) }))
        .filter((b) => b.overBy > 0)
        .map((b) => ({ title: b.title, overBy: formatMoney(b.overBy, currency, { withSymbol: true }) }));

      const missedIncome = incomeChart
        .filter((i) => i.shortfall > 0)
        .map((i) => ({ streamName: i.name, expected: formatMoney(i.shortfall, currency, { withSymbol: true }) }));

      const outstandingDebts = debts
        .filter((d) => d.status === 'open' && d.direction === 'iOwe')
        .slice(0, 10)
        .map((d) => ({ personName: d.personName, remaining: formatMoney(d.remainingBalance, currency, { withSymbol: true }) }));

      const res = await fetch(`${workerUrl}/api/reports/send-now`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          month: activeMonth,
          name: profile?.name,
          currency,
          earned: formatMoney(headlines.curr.earned, currency, { withSymbol: true }),
          spent: formatMoney(headlines.curr.spent, currency, { withSymbol: true }),
          net: formatMoney(headlines.curr.net, currency, { withSymbol: true, signed: true }),
          overBudgetItems,
          missedIncome,
          outstandingDebts,
        }),
      });
      if (!res.ok) throw new Error('Failed to queue email report');
      if (profile && profile.reportFrequency !== 'off') {
        void syncReportScheduleWithWorker({
          frequency: profile.reportFrequency,
          profile,
          transactions,
          budgetItems,
          incomeStreams,
          debts,
        });
      }
      pushToast({ message: 'Report email queued', tone: 'success' });
    } catch {
      pushToast({ message: 'Could not reach report worker', tone: 'error' });
    } finally {
      setSendingReport(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Reports</h1>
          <p className="text-xs text-slate-500">
            {scope === 'month' ? formatMonthLabel(activeMonth) : selectedYear}
            {hasMultipleCurrencies ? ` · Charts grouped in ${currency}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="inline-flex rounded-xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-1">
            {(['month', 'year'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setScope(s)}
                className={`min-h-[34px] px-3 rounded-lg text-xs font-medium capitalize ${
                  scope === s ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-500'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 flex-1 sm:flex-initial">
            <button
              type="button"
              onClick={exportCsv}
              className="flex-1 sm:flex-initial min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> CSV
            </button>
            <button
              type="button"
              disabled={sendingReport}
              onClick={() => void handleSendEmailReport()}
              className="flex-1 sm:flex-initial min-h-[40px] px-3 rounded-xl bg-[#0D7A5F] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {sendingReport ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
              {sendingReport ? 'Sending...' : 'Email me'}
            </button>
          </div>
        </div>
      </div>

      {/* Three Headline Numbers */}
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: 'Earned', val: headlines.curr.earned, delta: headlines.deltaEarned, goodUp: true },
          { label: 'Spent', val: headlines.curr.spent, delta: headlines.deltaSpent, goodUp: false },
          { label: 'Net', val: headlines.curr.net, delta: headlines.deltaNet, goodUp: true },
        ].map((h) => {
          const isGood = h.goodUp ? h.delta >= 0 : h.delta <= 0;
          return (
            <div
              key={h.label}
              className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4"
            >
              <div className="text-xs text-slate-500">{h.label}</div>
              <div className="mt-1 font-money text-lg md:text-2xl font-bold text-slate-900 dark:text-slate-100">
                {formatMoney(h.val, currency, { compact: true })}
              </div>
              <div
                className={`mt-1 inline-flex items-center gap-0.5 text-[11px] font-money ${
                  isGood ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                }`}
              >
                {h.delta >= 0 ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
                {formatMoney(Math.abs(h.delta), currency, { compact: true })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Compact AI Spending & Budget Insights */}
      <CompactAiInsights data={data} activeMonth={activeMonth} source="reports" />

      {/* Income Planned vs Actual + Category Donut */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Income: planned vs actual</h2>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={incomeChart}>
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} width={48} />
                <Tooltip formatter={(v) => formatMoney(Number(v ?? 0), currency)} />
                <Bar dataKey="planned" fill="#CBD5E1" radius={[4, 4, 0, 0]} />
                <Bar dataKey="actual" fill="#0D7A5F" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          {incomeChart.some((i) => i.shortfall > 0) && (
            <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1 text-xs">
              {incomeChart
                .filter((i) => i.shortfall > 0)
                .map((i) => (
                  <div key={i.name} className="flex justify-between text-red-600 dark:text-red-400">
                    <span>{i.name} shortfall</span>
                    <span className="font-money font-semibold">{formatMoney(i.shortfall, currency)}</span>
                  </div>
                ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Spending by category</h2>
          {categoryBreakdown.length === 0 ? (
            <div className="h-52 flex items-center justify-center text-xs text-slate-400">No spending yet.</div>
          ) : (
            <div className="grid grid-cols-2 items-center gap-3">
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={categoryBreakdown} dataKey="value" nameKey="name" innerRadius={42} outerRadius={72}>
                      {categoryBreakdown.map((_, idx) => (
                        <Cell key={idx} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v) => formatMoney(Number(v ?? 0), currency)} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-2 text-xs">
                {categoryBreakdown.map((c, idx) => (
                  <div key={c.name} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 capitalize truncate">
                      <span
                        className="w-2.5 h-2.5 rounded-sm shrink-0"
                        style={{ backgroundColor: PIE_COLORS[idx % PIE_COLORS.length] }}
                      />
                      {c.name === 'charges' ? 'Item charges' : c.name}
                    </span>
                    <span className="font-money font-medium">{formatMoney(c.value, currency, { compact: true })}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Cash Flow Trend */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
        <h2 className="text-sm font-semibold mb-3">Cash flow trend</h2>
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={cashFlowTrend}>
              <XAxis dataKey="month" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} width={48} />
              <Tooltip formatter={(v) => formatMoney(Number(v ?? 0), currency)} />
              <Line type="monotone" dataKey="earned" stroke="#0D7A5F" strokeWidth={2} dot={{ r: 3 }} />
              <Line type="monotone" dataKey="spent" stroke="#DC2626" strokeWidth={2} dot={{ r: 3 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Transfer & Withdrawal Charges Report */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Transfer &amp; withdrawal charges
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {chargesSummary.count === 0
                ? 'No item charges recorded in this period.'
                : `${chargesSummary.count} fee ${chargesSummary.count === 1 ? 'entry' : 'entries'} · ${chargesPctOfSpent}% of spending`}
            </p>
          </div>
          <div className="text-right">
            <div className="font-money text-lg font-bold text-slate-900 dark:text-slate-100">
              {formatMoney(chargesSummary.totalCharged, currency, { withSymbol: true })}
            </div>
            {(chargesSummary.totalCharged > 0 || prevChargesSummary.totalCharged > 0) && (
              <div
                className={`inline-flex items-center gap-0.5 text-[11px] font-money ${
                  chargesDelta <= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                }`}
              >
                {chargesDelta >= 0 ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
                {formatMoney(Math.abs(chargesDelta), currency, { compact: true })} vs prev
              </div>
            )}
          </div>
        </div>

        {chargesSummary.count > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="space-y-1.5 text-xs">
              <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                By source &amp; wallet
              </div>
              {Object.entries(chargesSummary.byParentType).map(([pType, amt]) => (
                <div key={pType} className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-300 capitalize">
                    {pType === 'transfer'
                      ? 'Transfers'
                      : pType === 'other'
                        ? 'Direct / Other'
                        : pType.replace(/_/g, ' ')}
                  </span>
                  <span className="font-money font-semibold">{formatMoney(amt, currency)}</span>
                </div>
              ))}
              {Object.entries(chargesSummary.byAccount).map(([accId, amt]) => {
                const accName = accounts.find((a) => a.id === accId)?.name || 'Wallet';
                return (
                  <div key={accId} className="flex justify-between text-slate-500">
                    <span>{accName}</span>
                    <span className="font-money">{formatMoney(amt, currency)}</span>
                  </div>
                );
              })}
            </div>

            <div className="space-y-1 text-xs">
              <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                Linked charge entries
              </div>
              {chargesSummary.entries.slice(0, 5).map(({ chargeTx, parentTx }) => (
                <button
                  key={chargeTx.id}
                  type="button"
                  onClick={() => openEditTransaction(chargeTx)}
                  className="w-full text-left flex items-center justify-between gap-2 py-1 px-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40"
                >
                  <span className="truncate text-slate-600 dark:text-slate-300">
                    {chargeTx.date} ·{' '}
                    {parentTx
                      ? `${parentTx.note || parentTx.type.replace(/_/g, ' ')} (${formatMoney(parentTx.amount, currency, { compact: true })})`
                      : chargeTx.note || 'Item charges'}
                  </span>
                  <span className="font-money font-semibold text-amber-700 dark:text-amber-400 shrink-0">
                    {formatMoney(chargeTx.amount, currency)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Savings Goals & Contributions Report */}
      {(savingsReport.goals.length > 0 || savingsReport.periodCount > 0) && (
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <PiggyBank className="w-4 h-4 text-[#0D7A5F]" />
                Savings goals &amp; contributions
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {savingsReport.periodCount} savings {savingsReport.periodCount === 1 ? 'entry' : 'entries'} this period (
                <span className="font-money font-semibold">
                  {formatMoney(savingsReport.periodSavedSpent, currency, { withSymbol: true })}
                </span>
                )
              </p>
            </div>
            <Link
              to="/budget?tab=savings"
              className="text-xs font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
            >
              Savings tracker <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {savingsReport.goals.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              {savingsReport.goals.map((g) => {
                const gp = computeSavingsGoalProgress(g.savedAmount, g.targetAmount, g.allocatedFromBudget);
                const biz = g.businessId ? businesses.find((b) => b.id === g.businessId) : undefined;
                return (
                  <div key={g.id} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {g.title}
                        {biz ? ` · ${biz.name}` : ''}
                      </span>
                      <span className="font-money font-semibold text-slate-700 dark:text-slate-300 shrink-0">
                        {formatMoney(gp.saved, currency, { compact: true })} / {formatMoney(gp.target, currency, { compact: true })} ({gp.rawPct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${gp.completed ? 'bg-emerald-600' : 'bg-[#0D7A5F]'}`}
                        style={{ width: `${gp.pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Debts, Businesses & Task Costs */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Debts</h2>
            <span
              className={`font-money text-xs font-semibold ${
                debtSummary.theyOwe - debtSummary.iOwe < 0
                  ? 'text-red-600 dark:text-red-400'
                  : debtSummary.theyOwe - debtSummary.iOwe > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-500'
              }`}
            >
              {formatMoney(debtSummary.theyOwe - debtSummary.iOwe, currency, { signed: true })}
            </span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-slate-500">I owe</span>
            <span className="font-money font-semibold text-red-600 dark:text-red-400">
              {debtSummary.iOwe > 0 ? `-${formatMoney(debtSummary.iOwe, currency)}` : formatMoney(0, currency)}
            </span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-slate-500">Owed to me</span>
            <span className="font-money font-semibold text-emerald-600 dark:text-emerald-400">
              {debtSummary.theyOwe > 0 ? `+${formatMoney(debtSummary.theyOwe, currency)}` : formatMoney(0, currency)}
            </span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-slate-500">Paid this period</span>
            <span className="font-money font-semibold">{formatMoney(debtSummary.paid, currency)}</span>
          </div>
        </section>

        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-2">
          <h2 className="text-sm font-semibold">Businesses</h2>
          {businesses.length === 0 ? (
            <p className="text-xs text-slate-400">No businesses yet.</p>
          ) : (
            businesses.map((b) => {
              const pos = computeBusinessPosition(b.id, transactions, debts);
              return (
                <Link key={b.id} to={`/business/${b.id}`} className="flex justify-between text-xs hover:underline">
                  <span className="font-medium">{b.name}</span>
                  <span className={`font-money font-semibold ${pos.inProfit ? 'text-emerald-600' : 'text-slate-600 dark:text-slate-300'}`}>
                    {formatMoney(pos.netPosition, currency, { compact: true, signed: true })}
                  </span>
                </Link>
              );
            })
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-2">
          <h2 className="text-sm font-semibold">Task & group spend</h2>
          {transactionGroups.slice(0, 4).map((g) => (
            <div key={g.id} className="flex justify-between text-xs">
              <span className="truncate">{g.name}</span>
              <span className="font-money font-semibold">{formatMoney(g.totalAmount, currency, { compact: true })}</span>
            </div>
          ))}
          {tasks
            .filter((t) => t.totalSpent > 0)
            .slice(0, 3)
            .map((t) => (
              <div key={t.id} className="flex justify-between text-xs text-slate-500">
                <span className="truncate">{t.title}</span>
                <span className="font-money">{formatMoney(t.totalSpent, currency, { compact: true })}</span>
              </div>
            ))}
        </section>
      </div>
    </div>
  );
};
