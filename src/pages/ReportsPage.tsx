import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Copy,
  Download,
  FileText,
  Globe,
  Loader2,
  Mail,
  PiggyBank,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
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
  classifySpendCategory,
  computeBusinessPosition,
  computeMonthIncomeBreakdown,
  computeMonthlyCategorySpendingTrends,
  computeSavingsGoalProgress,
  computeTransactionChargesSummary,
  formatMoney,
  formatMonthLabel,
  getDateKey,
  getMonthKey,
  getTransactionBaseAndBonus,
  isChargeTransaction,
  isEarnedIncomeTransaction,
  isSavingsTransaction,
  shiftMonth,
  SPENDING_CATEGORY_ORDER,
  truncateTo2Decimals,
  type MonthlyCategoryTrendPoint,
  type SpendingCategoryKey,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type { BudgetItem, CurrencyCode, Transaction } from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { CompactAiInsights } from '../components/CompactAiInsights';
import { FxRatesSheet } from '../components/FxRatesSheet';
import { useMaliUser } from '../hooks/useMaliUser';
import { auth, db } from '../lib/firebase';
import { useDisplayFx } from '../lib/fxRates';
import { generateMaliPdfStatement } from '../lib/pdfStatement';
import { syncReportScheduleWithWorker } from '../lib/workerSync';
import { useUiStore } from '../store/uiStore';

const SPEND_CATEGORY_META: Record<SpendingCategoryKey, { label: string; color: string }> = {
  necessities: { label: strings.budget.categories.necessities, color: '#0D7A5F' },
  purchases: { label: strings.budget.categories.purchases, color: '#0284C7' },
  savings: { label: strings.budget.categories.savings, color: '#10B981' },
  investments: { label: strings.budget.categories.investments, color: '#7C3AED' },
  debts: { label: strings.budget.categories.debts, color: '#DC2626' },
  receivables: { label: strings.budget.categories.receivables, color: '#0891B2' },
  charges: { label: 'Item charges', color: '#D97706' },
  other: { label: 'Other', color: '#64748B' },
};

export const ReportsPage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const {
    user,
    profile,
    accounts,
    transactions: rawTransactions,
    hasMoreTransactions,
    loadingOlderTransactions,
    loadOlderTransactions,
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
  const openDuplicateTransaction = useUiStore((s) => s.openDuplicateTransaction);
  const pushToast = useUiStore((s) => s.pushToast);
  const currency = (profile?.currency || 'RWF') as CurrencyCode;
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived), [accounts]);
  const activeCurrencies = useMemo(
    () => Array.from(new Set(activeAccounts.map((a) => (a.currency || 'RWF') as CurrencyCode))),
    [activeAccounts],
  );
  const displayFx = useDisplayFx(currency, accounts, rawTransactions);
  const fx = displayFx.fx;
  const fxActive = displayFx.needsFx && fx.consolidated;
  const ledgerCurrency: CurrencyCode = fxActive ? currency : 'RWF';

  const originalTxById = useMemo(() => {
    const map = new Map<string, Transaction>();
    for (const tx of rawTransactions) map.set(tx.id, tx);
    return map;
  }, [rawTransactions]);

  const transactions = useMemo(() => {
    if (!fxActive) return rawTransactions;
    return rawTransactions.map((tx) => displayFx.convertTx(tx));
  }, [rawTransactions, fxActive, displayFx]);

  const convertedDebts = useMemo(() => {
    if (!fxActive) return debts;
    return debts.map((d) => ({
      ...d,
      principalTotal: displayFx.convertValue(d.principalTotal, 'RWF'),
      paidTotal: displayFx.convertValue(d.paidTotal, 'RWF'),
      remainingBalance: displayFx.convertValue(d.remainingBalance, 'RWF'),
    }));
  }, [debts, fxActive, displayFx]);

  const [scope, setScope] = useState<'month' | 'year'>('month');
  const [trendMode, setTrendMode] = useState<'stacked' | 'lines'>('stacked');
  const [focusedCategory, setFocusedCategory] = useState<SpendingCategoryKey | null>(null);
  const [historicalBudgetItems, setHistoricalBudgetItems] = useState<Record<string, BudgetItem[]>>({});
  const [loadingTrendCategories, setLoadingTrendCategories] = useState(false);
  const [sendingReport, setSendingReport] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [fxSheetOpen, setFxSheetOpen] = useState(false);
  const [drilldown, setDrilldown] = useState<{
    title: string;
    subtitle: string;
    txIds: string[];
  } | null>(null);

  const selectedYear = activeMonth.slice(0, 4);
  const prevMonth = shiftMonth(activeMonth, -1);

  const trendMonths = useMemo(
    () =>
      scope === 'month'
        ? [-5, -4, -3, -2, -1, 0].map((d) => shiftMonth(activeMonth, d))
        : Array.from({ length: 12 }, (_, idx) => `${selectedYear}-${String(idx + 1).padStart(2, '0')}`),
    [scope, activeMonth, selectedYear],
  );

  const uid = user?.uid;

  useEffect(() => {
    setHistoricalBudgetItems({});
  }, [uid]);

  const monthsToFetchKey = useMemo(() => {
    if (!uid) return '';
    const currentCalendarMonth = getMonthKey();
    return trendMonths
      .filter((m) => {
        if (m === activeMonth || m in historicalBudgetItems) return false;
        if (scope === 'year' && m <= currentCalendarMonth) return true;
        return transactions.some(
          (t) =>
            t.month === m &&
            (t.type === 'expense' || t.type === 'business_investment') &&
            Boolean(t.budgetItemId),
        );
      })
      .join(',');
  }, [uid, trendMonths, activeMonth, historicalBudgetItems, transactions, scope]);

  useEffect(() => {
    if (!uid || !monthsToFetchKey) {
      setLoadingTrendCategories(false);
      return;
    }
    const targetMonths = monthsToFetchKey.split(',').filter(Boolean);
    if (targetMonths.length === 0) return;

    let cancelled = false;
    setLoadingTrendCategories(true);

    Promise.all(
      targetMonths.map(async (m) => {
        try {
          const snap = await getDocs(
            query(
              collection(db, 'users', uid, 'months', m, 'budgetItems'),
              where('ownerId', '==', uid),
              limit(150),
            ),
          );
          return [m, snap.docs.map((d) => d.data() as BudgetItem)] as const;
        } catch {
          return [m, [] as BudgetItem[]] as const;
        }
      }),
    )
      .then((entries) => {
        if (cancelled) return;
        setHistoricalBudgetItems((prev) => {
          const next = { ...prev };
          for (const [m, items] of entries) {
            next[m] = items;
          }
          return next;
        });
      })
      .finally(() => {
        if (!cancelled) setLoadingTrendCategories(false);
      });

    return () => {
      cancelled = true;
    };
  }, [uid, monthsToFetchKey]);

  const budgetItemsMap = useMemo(() => {
    const map = new Map<string, BudgetItem>();
    for (const list of Object.values(historicalBudgetItems)) {
      for (const item of list) map.set(item.id, item);
    }
    for (const item of budgetItems) {
      map.set(item.id, item);
    }
    return map;
  }, [historicalBudgetItems, budgetItems]);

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
    const calcSpent = (list: typeof transactions) =>
      truncateTo2Decimals(
        list
          .filter((t) => t.type === 'expense' || t.type === 'business_investment')
          .reduce((a, t) => a + t.amount, 0),
      );
    const calcEarned = (list: typeof transactions, monthKey: string) =>
      scope === 'month'
        ? computeMonthIncomeBreakdown(monthKey, transactions).recognizedForMonth
        : truncateTo2Decimals(
            list.filter((t) => isEarnedIncomeTransaction(t)).reduce((a, t) => a + t.amount, 0),
          );

    const currEarned = calcEarned(periodTxs, activeMonth);
    const currSpent = calcSpent(periodTxs);
    const curr = {
      earned: currEarned,
      spent: currSpent,
      net: truncateTo2Decimals(currEarned - currSpent),
    };

    const prevEarned = calcEarned(prevPeriodTxs, prevMonth);
    const prevSpent = calcSpent(prevPeriodTxs);
    const prev = {
      earned: prevEarned,
      spent: prevSpent,
      net: truncateTo2Decimals(prevEarned - prevSpent),
    };

    return {
      curr,
      deltaEarned: truncateTo2Decimals(curr.earned - prev.earned),
      deltaSpent: truncateTo2Decimals(curr.spent - prev.spent),
      deltaNet: truncateTo2Decimals(curr.net - prev.net),
    };
  }, [periodTxs, prevPeriodTxs, scope, activeMonth, prevMonth, transactions]);

  const monthIncomeBreakdown = useMemo(
    () => (scope === 'month' ? computeMonthIncomeBreakdown(activeMonth, transactions) : null),
    [scope, activeMonth, transactions],
  );

  const incomeExtras = useMemo(() => {
    const earnedTxs = periodTxs.filter((t) => isEarnedIncomeTransaction(t));
    let bonusTotal = 0;
    let baseTotal = 0;
    let salaryCollectedTotal = 0;
    let advanceCount = 0;
    for (const tx of earnedTxs) {
      const { base, bonus } = getTransactionBaseAndBonus(tx);
      baseTotal = truncateTo2Decimals(baseTotal + base);
      bonusTotal = truncateTo2Decimals(bonusTotal + bonus);
      if (tx.type === 'lent_repayment') {
        salaryCollectedTotal = truncateTo2Decimals(salaryCollectedTotal + tx.amount);
      }
      if ((tx.advanceMonths && tx.advanceMonths > 1) || (tx.coveredMonths && tx.coveredMonths.length > 1)) {
        advanceCount++;
      }
    }
    return {
      baseTotal,
      bonusTotal,
      salaryCollectedTotal,
      advanceCount,
      carriedIn: monthIncomeBreakdown?.advanceCarriedIn ?? 0,
      carriedOut: monthIncomeBreakdown?.advanceCarriedOut ?? 0,
    };
  }, [periodTxs, monthIncomeBreakdown]);

  const incomeChart = useMemo(() => {
    const mult = scope === 'year' ? 12 : 1;
    return incomeStreams.map((s) => {
      const planned = fxActive
        ? displayFx.convertValue(s.expectedAmount * mult, 'RWF')
        : s.expectedAmount * mult;
      const actual =
        scope === 'month'
          ? computeMonthIncomeBreakdown(activeMonth, transactions, { streamId: s.id }).recognizedForMonth
          : truncateTo2Decimals(
              periodTxs
                .filter((t) => isEarnedIncomeTransaction(t) && t.incomeStreamId === s.id)
                .reduce((a, t) => a + t.amount, 0),
            );
      return {
        name: s.name,
        planned,
        actual,
        shortfall: Math.max(0, truncateTo2Decimals(planned - actual)),
      };
    });
  }, [incomeStreams, periodTxs, scope, activeMonth, transactions, fxActive, displayFx]);

  const categoryBreakdown = useMemo(() => {
    const map = new Map<SpendingCategoryKey, number>();
    for (const tx of periodTxs) {
      if (tx.type !== 'expense' && tx.type !== 'business_investment') continue;
      const cat = classifySpendCategory(tx, budgetItemsMap);
      map.set(cat, truncateTo2Decimals((map.get(cat) || 0) + tx.amount));
    }
    return Array.from(map.entries())
      .map(([key, value]) => ({
        key,
        name: SPEND_CATEGORY_META[key].label,
        color: SPEND_CATEGORY_META[key].color,
        value,
      }))
      .sort((a, b) => b.value - a.value);
  }, [periodTxs, budgetItemsMap]);

  const plannedVsActual = useMemo(() => {
    const plannedMap = new Map<SpendingCategoryKey, number>();
    const itemsInScope =
      scope === 'month'
        ? budgetItems
        : Array.from(budgetItemsMap.values()).filter((bi) => bi.month.startsWith(selectedYear));

    for (const bi of itemsInScope) {
      const plannedVal = fxActive ? displayFx.convertValue(bi.plannedAmount, 'RWF') : bi.plannedAmount;
      plannedMap.set(bi.category, truncateTo2Decimals((plannedMap.get(bi.category) || 0) + plannedVal));
    }

    const actualMap = new Map<SpendingCategoryKey, number>();
    for (const tx of periodTxs) {
      if (tx.type !== 'expense' && tx.type !== 'business_investment') continue;
      const cat = classifySpendCategory(tx, budgetItemsMap);
      actualMap.set(cat, truncateTo2Decimals((actualMap.get(cat) || 0) + tx.amount));
    }

    return SPENDING_CATEGORY_ORDER.filter((cat) => {
      const planned = plannedMap.get(cat) || 0;
      const actual = actualMap.get(cat) || 0;
      return planned > 0 || actual > 0;
    }).map((cat) => {
      const planned = plannedMap.get(cat) || 0;
      const actual = actualMap.get(cat) || 0;
      const over = planned > 0 && actual > planned;
      const sharePct =
        headlines.curr.spent > 0 ? truncateTo2Decimals((actual / headlines.curr.spent) * 100) : 0;
      return {
        key: cat,
        name: SPEND_CATEGORY_META[cat].label,
        color: SPEND_CATEGORY_META[cat].color,
        planned,
        actual,
        over,
        sharePct,
      };
    });
  }, [scope, budgetItems, budgetItemsMap, selectedYear, periodTxs, headlines.curr.spent, fxActive, displayFx]);

  const categoryTrends = useMemo(
    () =>
      computeMonthlyCategorySpendingTrends(trendMonths, transactions, budgetItemsMap, {
        shortMonthLabel: true,
      }),
    [trendMonths, transactions, budgetItemsMap],
  );

  const visibleTrendCategories = useMemo(
    () =>
      focusedCategory && categoryTrends.activeCategories.includes(focusedCategory)
        ? [focusedCategory]
        : categoryTrends.activeCategories,
    [focusedCategory, categoryTrends.activeCategories],
  );

  const openCategoryDrilldown = (cat: SpendingCategoryKey, monthOverride?: string) => {
    const sourceTxs = monthOverride ? transactions.filter((t) => t.month === monthOverride) : periodTxs;
    const matching = sourceTxs
      .filter(
        (t) =>
          (t.type === 'expense' || t.type === 'business_investment') &&
          classifySpendCategory(t, budgetItemsMap) === cat,
      )
      .sort((a, b) => b.date.localeCompare(a.date));

    const label = SPEND_CATEGORY_META[cat].label;
    const periodText = monthOverride
      ? formatMonthLabel(monthOverride)
      : scope === 'month'
        ? formatMonthLabel(activeMonth)
        : selectedYear;

    setDrilldown({
      title: label,
      subtitle: `${periodText} · ${matching.length} ${matching.length === 1 ? 'entry' : 'entries'}`,
      txIds: matching.map((m) => m.id),
    });
  };

  const openMonthDrilldown = (monthKey: string) => {
    const matching = transactions
      .filter(
        (t) =>
          t.month === monthKey &&
          (t.type === 'expense' || t.type === 'business_investment') &&
          (!focusedCategory || classifySpendCategory(t, budgetItemsMap) === focusedCategory),
      )
      .sort((a, b) => b.date.localeCompare(a.date));

    setDrilldown({
      title: focusedCategory ? `${SPEND_CATEGORY_META[focusedCategory].label} · ${formatMonthLabel(monthKey)}` : `${formatMonthLabel(monthKey)} spending`,
      subtitle: `${matching.length} ${matching.length === 1 ? 'entry' : 'entries'}`,
      txIds: matching.map((m) => m.id),
    });
  };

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
      const inAmt = computeMonthIncomeBreakdown(m, transactions).recognizedForMonth;
      const outAmt = truncateTo2Decimals(
        mTxs
          .filter((t) => t.type === 'expense' || t.type === 'business_investment')
          .reduce((a, t) => a + t.amount, 0),
      );
      return { month: formatMonthLabel(m), earned: inAmt, spent: outAmt };
    });
  }, [transactions]);

  const debtSummary = useMemo(() => {
    const iOwe = truncateTo2Decimals(
      convertedDebts
        .filter((d) => d.direction === 'iOwe' && d.status === 'open' && d.remainingBalance > 0)
        .reduce((a, d) => a + d.remainingBalance, 0),
    );
    const theyOwe = truncateTo2Decimals(
      convertedDebts
        .filter((d) => d.direction === 'theyOwe' && d.status === 'open' && d.remainingBalance > 0)
        .reduce((a, d) => a + d.remainingBalance, 0),
    );
    const unpaidSalary = truncateTo2Decimals(
      convertedDebts
        .filter(
          (d) =>
            d.direction === 'theyOwe' &&
            d.status === 'open' &&
            d.remainingBalance > 0 &&
            (d.kind === 'salary' || Boolean(d.incomeStreamId || d.incomeSourceId)),
        )
        .reduce((a, d) => a + d.remainingBalance, 0),
    );
    const uncollectible = truncateTo2Decimals(
      convertedDebts
        .filter((d) => d.status === 'uncollectible')
        .reduce((a, d) => a + Math.max(0, d.principalTotal - d.paidTotal), 0),
    );
    const paid = truncateTo2Decimals(
      periodTxs.filter((t) => t.type === 'debt_payment').reduce((a, t) => a + t.amount, 0),
    );
    return { iOwe, theyOwe, unpaidSalary, uncollectible, paid };
  }, [convertedDebts, periodTxs]);

  const savingsReport = useMemo(() => {
    const activeGoals = savingsGoals
      .filter((g) => g.status !== 'archived')
      .map((g) =>
        fxActive
          ? {
              ...g,
              savedAmount: displayFx.convertValue(g.savedAmount, 'RWF'),
              targetAmount: displayFx.convertValue(g.targetAmount, 'RWF'),
              allocatedFromBudget:
                typeof g.allocatedFromBudget === 'number'
                  ? displayFx.convertValue(g.allocatedFromBudget, 'RWF')
                  : undefined,
            }
          : g,
      );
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
  }, [savingsGoals, periodTxs, budgetItems, fxActive, displayFx]);

  const exportCsv = () => {
    const header = `date,type,amount_${currency},native_amount,native_currency,accountId,note,businessId,taskId\n`;
    const rows = periodTxs
      .map((t) => {
        const rawTx = originalTxById.get(t.id) || t;
        const nativeCur = displayFx.getTxCurrency(rawTx);
        return [
          t.date,
          t.type,
          t.amount,
          rawTx.amount,
          nativeCur,
          t.accountId,
          JSON.stringify(t.note || ''),
          t.businessId || '',
          t.taskId || '',
        ].join(',');
      })
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mali-${scope === 'month' ? activeMonth : selectedYear}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPdf = () => {
    setDownloadingPdf(true);
    try {
      const periodLabel = scope === 'month' ? formatMonthLabel(activeMonth) : selectedYear;
      const periodSlug = scope === 'month' ? activeMonth : selectedYear;
      const sortedPeriodTxs = [...periodTxs].sort((a, b) => b.date.localeCompare(a.date));

      generateMaliPdfStatement({
        userName: profile?.name || user?.displayName || 'Mali User',
        scope,
        periodLabel,
        periodSlug,
        currency: fxActive ? currency : 'RWF',
        generatedDate: getDateKey(),
        fxNote: fxActive
          ? `Converted to ${currency} via Frankfurter FX${fx.snapshot.rateDate ? ` (${fx.snapshot.rateDate})` : ''}`
          : displayFx.needsFx
            ? `Native currency view`
            : undefined,
        headlines: {
          earned: headlines.curr.earned,
          spent: headlines.curr.spent,
          net: headlines.curr.net,
          charges: chargesSummary.totalCharged,
          deltaEarned: headlines.deltaEarned,
          deltaSpent: headlines.deltaSpent,
          deltaNet: headlines.deltaNet,
          chargesCount: chargesSummary.count,
          chargesPctOfSpent,
        },
        incomeExtras: {
          bonusTotal: incomeExtras.bonusTotal,
          salaryCollectedTotal: incomeExtras.salaryCollectedTotal,
          carriedIn: incomeExtras.carriedIn,
          carriedOut: incomeExtras.carriedOut,
        },
        incomeStreams: incomeChart,
        categories: plannedVsActual.map((c) => ({
          key: c.key,
          label: c.name,
          color: c.color,
          planned: c.planned,
          actual: c.actual,
          sharePct: c.sharePct,
        })),
        totalSpent: headlines.curr.spent,
        monthlyTrends: {
          points: categoryTrends.points,
          activeCategories: categoryTrends.activeCategories,
          categoryLabels: Object.fromEntries(
            SPENDING_CATEGORY_ORDER.map((k) => [k, SPEND_CATEGORY_META[k].label]),
          ) as Record<SpendingCategoryKey, string>,
          categoryColors: Object.fromEntries(
            SPENDING_CATEGORY_ORDER.map((k) => [k, SPEND_CATEGORY_META[k].color]),
          ) as Record<SpendingCategoryKey, string>,
          grandTotal: categoryTrends.grandTotal,
        },
        wallets: activeAccounts.map((a) => {
          const wCur = (a.currency || 'RWF') as CurrencyCode;
          const convertedBalance =
            wCur === currency
              ? a.currentBalance
              : displayFx.convertValue(a.currentBalance, wCur);
          return {
            name: a.name,
            typeLabel: a.type.replace(/_/g, ' '),
            currency: wCur,
            nativeBalance: a.currentBalance,
            convertedBalance,
          };
        }),
        debtSummary: {
          iOwe: debtSummary.iOwe,
          theyOwe: debtSummary.theyOwe,
          unpaidSalary: debtSummary.unpaidSalary,
          paid: debtSummary.paid,
        },
        savingsGoals: savingsReport.goals.map((g) => {
          const gp = computeSavingsGoalProgress(g.savedAmount, g.targetAmount, g.allocatedFromBudget);
          const biz = g.businessId ? businesses.find((b) => b.id === g.businessId) : undefined;
          return {
            title: g.title,
            businessName: biz?.name,
            saved: gp.saved,
            target: gp.target,
            pct: gp.rawPct,
            completed: gp.completed,
          };
        }),
        periodSavedSpent: savingsReport.periodSavedSpent,
        businesses: businesses.map((b) => {
          const pos = computeBusinessPosition(b.id, transactions, convertedDebts);
          return {
            name: b.name,
            invested: pos.invested,
            profitTaken: pos.profitTaken,
            netPosition: pos.netPosition,
            inProfit: pos.inProfit,
          };
        }),
        ledgerRows: sortedPeriodTxs.slice(0, 60).map((t) => {
          const rawTx = originalTxById.get(t.id) || t;
          const acc = accounts.find((a) => a.id === t.accountId);
          const wCur = displayFx.getTxCurrency(rawTx);
          const isPositive =
            t.type === 'income' ||
            t.type === 'debt_borrowed' ||
            t.type === 'lent_repayment' ||
            t.type === 'business_draw';
          const isNeutral = t.type === 'transfer';
          const nativeLabel =
            fxActive && wCur !== currency ? formatMoney(rawTx.amount, wCur, { withSymbol: true }) : undefined;
          return {
            date: t.date,
            description: t.note || t.freeCategory || t.type.replace(/_/g, ' '),
            wallet: acc?.name || 'Wallet',
            typeLabel: t.type.replace(/_/g, ' '),
            amount: t.amount,
            isPositive,
            isNeutral,
            nativeLabel,
          };
        }),
        totalLedgerCount: sortedPeriodTxs.length,
      });

      pushToast({ message: 'PDF statement downloaded', tone: 'success' });
    } catch {
      pushToast({ message: 'Could not generate PDF statement', tone: 'error' });
    } finally {
      setDownloadingPdf(false);
    }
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
        .map((b) => ({ title: b.title, overBy: displayFx.format(b.overBy, 'RWF', { withSymbol: true }) }));

      const missedIncome = incomeChart
        .filter((i) => i.shortfall > 0)
        .map((i) => ({ streamName: i.name, expected: formatMoney(i.shortfall, currency, { withSymbol: true }) }));

      const outstandingDebts = debts
        .filter((d) => d.status === 'open' && d.direction === 'iOwe')
        .slice(0, 10)
        .map((d) => ({ personName: d.personName, remaining: displayFx.format(d.remainingBalance, 'RWF', { withSymbol: true }) }));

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
            {displayFx.needsFx
              ? fxActive
                ? ` · Display in ${currency}${fx.snapshot.rateDate ? ` (FX ${fx.snapshot.rateDate})` : ''}`
                : ` · Native amounts shown`
              : ''}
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
          {displayFx.needsFx && (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => fx.setConsolidated(!fx.consolidated)}
                className={`min-h-[40px] px-2.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 ${
                  fx.consolidated
                    ? 'border-[#0D7A5F] bg-emerald-50/70 dark:bg-emerald-950/30 text-[#0D7A5F] dark:text-emerald-300'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-slate-600 dark:text-slate-300'
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
                {fx.consolidated ? `All in ${currency}` : 'Native'}
              </button>
              <button
                type="button"
                onClick={() => setFxSheetOpen(true)}
                className="min-h-[40px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                FX
              </button>
            </div>
          )}
          <div className="flex items-center gap-2 flex-1 sm:flex-initial">
            <button
              type="button"
              disabled={downloadingPdf}
              onClick={handleDownloadPdf}
              className="flex-1 sm:flex-initial min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {downloadingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5 text-[#0D7A5F]" />}
              PDF
            </button>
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

      {hasMoreTransactions && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131922] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-slate-600 dark:text-slate-300">
            Showing latest <span className="font-money font-semibold">{rawTransactions.length}</span> entries — load older history for full-year totals.
          </span>
          <button
            type="button"
            disabled={loadingOlderTransactions}
            onClick={() => void loadOlderTransactions()}
            className="min-h-[34px] px-3 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {loadingOlderTransactions && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {loadingOlderTransactions ? 'Loading...' : 'Load older entries'}
          </button>
        </div>
      )}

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
          {(incomeExtras.bonusTotal > 0 ||
            incomeExtras.salaryCollectedTotal > 0 ||
            incomeExtras.carriedIn > 0 ||
            incomeExtras.carriedOut > 0) && (
            <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1 text-xs">
              {incomeExtras.bonusTotal > 0 && (
                <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                  <span>Salary bonuses received</span>
                  <span className="font-money font-semibold">+{formatMoney(incomeExtras.bonusTotal, currency)}</span>
                </div>
              )}
              {incomeExtras.salaryCollectedTotal > 0 && (
                <div className="flex justify-between text-slate-600 dark:text-slate-300">
                  <span>Owed salary collected</span>
                  <span className="font-money font-semibold">{formatMoney(incomeExtras.salaryCollectedTotal, currency)}</span>
                </div>
              )}
              {incomeExtras.carriedIn > 0 && (
                <div className="flex justify-between text-slate-500">
                  <span>Advance recognized from prior pay</span>
                  <span className="font-money">{formatMoney(incomeExtras.carriedIn, currency)}</span>
                </div>
              )}
              {incomeExtras.carriedOut > 0 && (
                <div className="flex justify-between text-slate-500">
                  <span>Advance allocated to future months</span>
                  <span className="font-money">{formatMoney(incomeExtras.carriedOut, currency)}</span>
                </div>
              )}
            </div>
          )}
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
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold">Spending by category</h2>
            {categoryBreakdown.length > 0 && (
              <span className="text-[11px] text-slate-400">Tap a category to drill down</span>
            )}
          </div>
          {categoryBreakdown.length === 0 ? (
            <div className="h-52 flex items-center justify-center text-xs text-slate-400">No spending yet.</div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 items-center gap-3">
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={categoryBreakdown}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={42}
                      outerRadius={72}
                      onClick={(_, index) => {
                        const item = categoryBreakdown[index];
                        if (item) openCategoryDrilldown(item.key);
                      }}
                      className="cursor-pointer"
                    >
                      {categoryBreakdown.map((c) => (
                        <Cell key={c.key} fill={c.color} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v) => formatMoney(Number(v ?? 0), currency)} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-1 text-xs">
                {categoryBreakdown.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => openCategoryDrilldown(c.key)}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/50 text-left transition-colors"
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      <span
                        className="w-2.5 h-2.5 rounded-sm shrink-0"
                        style={{ backgroundColor: c.color }}
                      />
                      <span className="truncate">{c.name}</span>
                    </span>
                    <span className="font-money font-medium shrink-0">{formatMoney(c.value, currency, { compact: true })}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Budget: Planned vs Actual by Category */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Budget: planned vs actual by category
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {scope === 'month' ? formatMonthLabel(activeMonth) : `${selectedYear} full year`} · Red bars indicate categories above plan
            </p>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-slate-300 dark:bg-slate-600" /> Planned
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#0D7A5F]" /> On/under plan
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-red-600" /> Over plan
            </span>
          </div>
        </div>

        {plannedVsActual.length === 0 ? (
          <div className="h-48 flex items-center justify-center text-xs text-slate-400">
            No budget items or spending recorded in this period yet.
          </div>
        ) : (
          <>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={plannedVsActual}
                  margin={{ top: 6, right: 6, left: -6, bottom: 0 }}
                  onClick={(state) => {
                    const key = (state as { activePayload?: Array<{ payload?: { key?: SpendingCategoryKey } }> })
                      ?.activePayload?.[0]?.payload?.key;
                    if (key) openCategoryDrilldown(key);
                  }}
                >
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#94A3B8" strokeOpacity={0.2} />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis
                    tick={{ fontSize: 11 }}
                    width={52}
                    tickFormatter={(v) => formatMoney(Number(v ?? 0), currency, { compact: true })}
                  />
                  <Tooltip formatter={(v) => formatMoney(Number(v ?? 0), currency)} />
                  <Bar dataKey="planned" name="Planned" fill="#CBD5E1" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="actual" name="Actual" radius={[4, 4, 0, 0]} className="cursor-pointer">
                    {plannedVsActual.map((entry) => (
                      <Cell key={entry.key} fill={entry.over ? '#DC2626' : '#0D7A5F'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
              {plannedVsActual.map((row) => {
                const diff = truncateTo2Decimals(row.actual - row.planned);
                return (
                  <button
                    key={row.key}
                    type="button"
                    onClick={() => openCategoryDrilldown(row.key)}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40 text-left transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-200 truncate">{row.name}</div>
                      <div className="text-[11px] text-slate-400 font-money">
                        Plan {formatMoney(row.planned, currency, { compact: true })}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-money font-semibold text-slate-900 dark:text-slate-100">
                        {formatMoney(row.actual, currency, { compact: true })}
                      </div>
                      <div
                        className={`text-[11px] font-money ${
                          row.planned === 0
                            ? 'text-slate-400'
                            : diff > 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {row.planned === 0
                          ? `${row.sharePct}% of spend`
                          : diff > 0
                            ? `+${formatMoney(diff, currency, { compact: true })} over`
                            : `${formatMoney(Math.abs(diff), currency, { compact: true })} left`}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Monthly Spending Trends by Category */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Monthly spending trends by category
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {scope === 'month'
                ? `6 months ending ${formatMonthLabel(activeMonth)}`
                : `Jan – Dec ${selectedYear}`}
              {categoryTrends.grandTotal > 0
                ? ` · Total ${formatMoney(categoryTrends.grandTotal, currency, { withSymbol: true })}`
                : ''}
              {loadingTrendCategories ? ' · Updating categories...' : ''}
            </p>
          </div>

          <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800/70 p-1">
            {(
              [
                { id: 'stacked', label: 'Stacked bars' },
                { id: 'lines', label: 'Trend lines' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setTrendMode(m.id)}
                className={`min-h-[32px] px-2.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  trendMode === m.id
                    ? 'bg-white dark:bg-[#131922] text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {categoryTrends.activeCategories.length === 0 ? (
          <div className="h-56 flex items-center justify-center text-xs text-slate-400">
            No categorized spending entries in this period yet.
          </div>
        ) : (
          <>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                {(() => {
                  const renderTrendTooltip = ({
                    active,
                    payload,
                  }: {
                    active?: boolean;
                    payload?: ReadonlyArray<{ payload?: MonthlyCategoryTrendPoint }>;
                  }) => {
                    if (!active || !payload?.length) return null;
                    const pt = payload[0]?.payload;
                    if (!pt) return null;
                    const rows = visibleTrendCategories
                      .map((cat) => ({
                        cat,
                        val: pt[cat],
                        meta: SPEND_CATEGORY_META[cat],
                      }))
                      .filter((r) => r.val > 0)
                      .sort((a, b) => b.val - a.val);
                    const displayedTotal = truncateTo2Decimals(rows.reduce((sum, r) => sum + r.val, 0));
                    return (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-3 py-2 shadow-lg text-xs space-y-1 min-w-[175px]">
                        <div className="flex items-center justify-between gap-3 font-semibold text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-1">
                          <span>{pt.fullMonth}</span>
                          <span className="font-money">
                            {formatMoney(displayedTotal, currency, { compact: true })}
                          </span>
                        </div>
                        {rows.length === 0 ? (
                          <div className="text-slate-400">No spending</div>
                        ) : (
                          rows.map((r) => (
                            <div key={r.cat} className="flex items-center justify-between gap-3">
                              <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                                <span
                                  className="w-2 h-2 rounded-sm shrink-0"
                                  style={{ backgroundColor: r.meta.color }}
                                />
                                {r.meta.label}
                              </span>
                              <span className="font-money font-medium text-slate-900 dark:text-slate-100">
                                {formatMoney(r.val, currency)}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    );
                  };

                  return trendMode === 'stacked' ? (
                    <BarChart
                      data={categoryTrends.points}
                      margin={{ top: 6, right: 6, left: -6, bottom: 0 }}
                      onClick={(state) => {
                        const mKey = (state as { activePayload?: Array<{ payload?: MonthlyCategoryTrendPoint }> })
                          ?.activePayload?.[0]?.payload?.monthKey;
                        if (mKey) openMonthDrilldown(mKey);
                      }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#94A3B8" strokeOpacity={0.2} />
                      <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                      <YAxis
                        tick={{ fontSize: 11 }}
                        width={52}
                        tickFormatter={(v) => formatMoney(Number(v ?? 0), currency, { compact: true })}
                      />
                      <Tooltip content={renderTrendTooltip} />
                      {visibleTrendCategories.map((cat, idx) => {
                        const isTop = idx === visibleTrendCategories.length - 1;
                        return (
                          <Bar
                            key={cat}
                            dataKey={cat}
                            name={SPEND_CATEGORY_META[cat].label}
                            stackId="spend"
                            fill={SPEND_CATEGORY_META[cat].color}
                            radius={isTop ? [4, 4, 0, 0] : [0, 0, 0, 0]}
                            className="cursor-pointer"
                          />
                        );
                      })}
                    </BarChart>
                  ) : (
                    <LineChart
                      data={categoryTrends.points}
                      margin={{ top: 6, right: 6, left: -6, bottom: 0 }}
                      onClick={(state) => {
                        const mKey = (state as { activePayload?: Array<{ payload?: MonthlyCategoryTrendPoint }> })
                          ?.activePayload?.[0]?.payload?.monthKey;
                        if (mKey) openMonthDrilldown(mKey);
                      }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#94A3B8" strokeOpacity={0.2} />
                      <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                      <YAxis
                        tick={{ fontSize: 11 }}
                        width={52}
                        tickFormatter={(v) => formatMoney(Number(v ?? 0), currency, { compact: true })}
                      />
                      <Tooltip content={renderTrendTooltip} />
                      {visibleTrendCategories.map((cat) => (
                        <Line
                          key={cat}
                          type="monotone"
                          dataKey={cat}
                          name={SPEND_CATEGORY_META[cat].label}
                          stroke={SPEND_CATEGORY_META[cat].color}
                          strokeWidth={2}
                          dot={{ r: 3 }}
                          activeDot={{ r: 5 }}
                        />
                      ))}
                    </LineChart>
                  );
                })()}
              </ResponsiveContainer>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                {categoryTrends.activeCategories.map((cat) => {
                  const meta = SPEND_CATEGORY_META[cat];
                  const isFocused = focusedCategory === cat;
                  const isDimmed = focusedCategory !== null && !isFocused;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setFocusedCategory((prev) => (prev === cat ? null : cat))}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                        isFocused
                          ? 'border-slate-400 dark:border-slate-500 bg-slate-50 dark:bg-slate-800/60'
                          : 'border-slate-100 dark:border-slate-800/80 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      } ${isDimmed ? 'opacity-45' : ''}`}
                      title={isFocused ? 'Show all categories' : `Focus ${meta.label}`}
                    >
                      <span className="flex items-center gap-1.5 truncate text-slate-700 dark:text-slate-300">
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ backgroundColor: meta.color }}
                        />
                        <span className="truncate">{meta.label}</span>
                      </span>
                      <span className="font-money font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                        {formatMoney(categoryTrends.categoryTotals[cat], currency, { compact: true })}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Tap a month column to inspect entries · Tap a category above to isolate</span>
                {focusedCategory && (
                  <button
                    type="button"
                    onClick={() => openCategoryDrilldown(focusedCategory)}
                    className="font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline"
                  >
                    View {SPEND_CATEGORY_META[focusedCategory].label} entries
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      {/* Cash Flow Trend */}
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
        <h2 className="text-sm font-semibold mb-3">Cash flow trend</h2>
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={cashFlowTrend}>
              <XAxis dataKey="month" tick={{ fontSize: 11 }} />
              <YAxis
                tick={{ fontSize: 11 }}
                width={52}
                tickFormatter={(v) => formatMoney(Number(v ?? 0), currency, { compact: true })}
              />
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
          {debtSummary.unpaidSalary > 0 && (
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Unpaid salary owed</span>
              <span className="font-money font-semibold text-amber-700 dark:text-amber-400">
                {formatMoney(debtSummary.unpaidSalary, currency)}
              </span>
            </div>
          )}
          {debtSummary.uncollectible > 0 && (
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Will never come (excluded)</span>
              <span className="font-money text-slate-500">
                {formatMoney(debtSummary.uncollectible, currency)}
              </span>
            </div>
          )}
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
              const pos = computeBusinessPosition(b.id, transactions, convertedDebts);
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
          <h2 className="text-sm font-semibold">Task &amp; group spend</h2>
          {transactionGroups.slice(0, 4).map((g) => (
            <div key={g.id} className="flex justify-between text-xs">
              <span className="truncate">{g.name}</span>
              <span className="font-money font-semibold">
                {formatMoney(
                  fxActive ? displayFx.convertValue(g.totalAmount, 'RWF') : g.totalAmount,
                  ledgerCurrency,
                  { compact: true },
                )}
              </span>
            </div>
          ))}
          {tasks
            .filter((t) => t.totalSpent > 0)
            .slice(0, 3)
            .map((t) => (
              <div key={t.id} className="flex justify-between text-xs text-slate-500">
                <span className="truncate">{t.title}</span>
                <span className="font-money">
                  {formatMoney(
                    fxActive ? displayFx.convertValue(t.totalSpent, 'RWF') : t.totalSpent,
                    ledgerCurrency,
                    { compact: true },
                  )}
                </span>
              </div>
            ))}
        </section>
      </div>

      {/* Category / Month Drilldown Sheet */}
      <BottomSheet
        open={Boolean(drilldown)}
        onClose={() => setDrilldown(null)}
        title={drilldown?.title || 'Entries'}
        footer={
          drilldown && (
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500">{drilldown.subtitle}</span>
              <span className="font-money font-bold text-slate-900 dark:text-slate-100">
                {formatMoney(
                  truncateTo2Decimals(
                    drilldown.txIds.reduce((sum, id) => {
                      const tx = transactions.find((t) => t.id === id);
                      return sum + (tx?.amount || 0);
                    }, 0),
                  ),
                  currency,
                  { withSymbol: true },
                )}
              </span>
            </div>
          )
        }
      >
        {drilldown && (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {drilldown.txIds.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">No matching entries.</p>
            ) : (
              drilldown.txIds.map((id) => {
                const displayTx = transactions.find((t) => t.id === id);
                const realTx = originalTxById.get(id) || displayTx;
                if (!displayTx || !realTx) return null;
                const acc = accounts.find((a) => a.id === displayTx.accountId);
                const wCur = displayFx.getTxCurrency(realTx);
                const showNative = fxActive && wCur !== currency;
                return (
                  <div key={id} className="py-2.5 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDrilldown(null);
                        openEditTransaction(realTx);
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                        {displayTx.note || displayTx.freeCategory || displayTx.type.replace(/_/g, ' ')}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {displayTx.date} · {acc?.name || 'Wallet'}
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="text-right">
                        <div className="font-money text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {formatMoney(displayTx.amount, currency)}
                        </div>
                        {showNative && (
                          <div className="font-money text-[10px] text-slate-400">
                            {formatMoney(realTx.amount, wCur, { withSymbol: true })}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setDrilldown(null);
                          openDuplicateTransaction(realTx);
                        }}
                        aria-label="Duplicate entry"
                        title="Duplicate entry"
                        className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </BottomSheet>

      <FxRatesSheet
        open={fxSheetOpen}
        onClose={() => setFxSheetOpen(false)}
        baseCurrency={currency}
        activeCurrencies={activeCurrencies}
        snapshot={fx.snapshot}
        loading={fx.loading}
        error={fx.error}
        onRefresh={fx.refreshLiveRates}
        onSetCustomRate={fx.setCustomRate}
      />
    </div>
  );
};
