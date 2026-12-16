import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { convertAmountWithFx, formatMoney, truncateTo2Decimals } from '@shared/finance';
import { strings } from '@shared/i18n';
import type { AiAnalysisLog, BudgetCategory, CategoryLimits, CurrencyCode } from '@shared/schemas';
import { useMaliUser } from '../hooks/useMaliUser';
import {
  buildAiInsightsPayload,
  fetchAiInsights,
  getCachedAiInsights,
  type AiBudgetAdjustment,
  type AiInsightsResult,
} from '../lib/aiInsights';
import { fetchFrankfurterRatesToBase, readStoredFx, useDisplayFx } from '../lib/fxRates';
import { recordAiAnalysisAction, saveBudgetItem, updateCategoryLimit } from '../lib/maliData';
import { useUiStore } from '../store/uiStore';
import { AiAnalysisHistorySheet } from './AiAnalysisHistorySheet';

interface CompactAiInsightsProps {
  data: ReturnType<typeof useMaliUser>;
  activeMonth: string;
  source?: 'budget' | 'reports';
}

export const CompactAiInsights: React.FC<CompactAiInsightsProps> = ({
  data,
  activeMonth,
  source = 'budget',
}) => {
  const { user, profile, accounts, activeMonthDoc, budgetItems, transactions, debts, aiAnalyses } = data;
  const pushToast = useUiStore((s) => s.pushToast);
  const currency = profile?.currency || 'RWF';
  const displayFx = useDisplayFx(currency, accounts, transactions);

  const displayTransactions = useMemo(
    () => transactions.map((tx) => displayFx.convertTx(tx)),
    [transactions, displayFx],
  );

  const displayBudgetItems = useMemo(
    () =>
      budgetItems.map((b) => ({
        ...b,
        plannedAmount: displayFx.convertValue(b.plannedAmount, 'RWF'),
        spentAmount: displayFx.convertValue(b.spentAmount, 'RWF'),
      })),
    [budgetItems, displayFx],
  );

  const displayCategoryLimits = useMemo<CategoryLimits | undefined>(() => {
    if (!activeMonthDoc?.categoryLimits) return undefined;
    const out: CategoryLimits = {};
    for (const [k, v] of Object.entries(activeMonthDoc.categoryLimits)) {
      if (typeof v === 'number') {
        out[k as BudgetCategory] = displayFx.convertValue(v, 'RWF');
      }
    }
    return out;
  }, [activeMonthDoc?.categoryLimits, displayFx]);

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

  const payload = useMemo(
    () =>
      buildAiInsightsPayload({
        month: activeMonth,
        currency,
        transactions: displayTransactions,
        budgetItems: displayBudgetItems,
        categoryLimits: displayCategoryLimits,
        debts: displayDebts,
      }),
    [activeMonth, currency, displayTransactions, displayBudgetItems, displayCategoryLimits, displayDebts],
  );

  const latestSavedForMonth = useMemo<AiAnalysisLog | null>(
    () => aiAnalyses.find((a) => a.month === activeMonth) ?? null,
    [aiAnalyses, activeMonth],
  );

  const [result, setResult] = useState<AiInsightsResult | null>(() =>
    user ? getCachedAiInsights(user.uid, payload) : null,
  );
  const [expanded, setExpanded] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyInitialId, setHistoryInitialId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localStatuses, setLocalStatuses] = useState<Record<string, 'applied' | 'dismissed'>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const plannedSum = useMemo(
    () => payload.budgetItems.reduce((a, b) => a + b.plannedAmount, 0),
    [payload.budgetItems],
  );

  const syncKey = `${user?.uid ?? ''}|${payload.month}|${payload.currency}|${payload.earned}|${payload.spent}|${payload.totalCharges}|${plannedSum}|${payload.budgetItems.length}|${latestSavedForMonth?.id ?? ''}|${latestSavedForMonth?.reviewedAt ?? ''}`;

  useEffect(() => {
    if (!user) return;
    const cached = getCachedAiInsights(user.uid, payload);
    if (cached) {
      setResult(cached);
    } else if (latestSavedForMonth) {
      setResult({
        analysisId: latestSavedForMonth.id,
        currency: latestSavedForMonth.currency || 'RWF',
        headline: latestSavedForMonth.headline,
        summary: latestSavedForMonth.summary,
        habits: latestSavedForMonth.habits,
        adjustments: latestSavedForMonth.adjustments,
        generatedAt: latestSavedForMonth.reviewedAt || '',
      });
    } else {
      setResult((prev) => (prev === null ? prev : null));
    }
    setError((prev) => (prev === null ? prev : null));
    setLocalStatuses((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey]);

  const activeLog = useMemo<AiAnalysisLog | null>(() => {
    if (result?.analysisId) {
      const byId = aiAnalyses.find((a) => a.id === result.analysisId);
      if (byId) return byId;
    }
    if (result) {
      const byMatch = aiAnalyses.find(
        (a) => a.month === activeMonth && a.headline === result.headline,
      );
      if (byMatch) return byMatch;
    }
    return latestSavedForMonth;
  }, [aiAnalyses, result, activeMonth, latestSavedForMonth]);

  const runAnalysis = async (forceRefresh = false) => {
    if (!user) return;
    setLoading(true);
    setError(null);
    setExpanded(true);
    try {
      const next = await fetchAiInsights(user.uid, payload, { forceRefresh, source });
      setResult(next);
      setLocalStatuses({});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not analyze spending.');
    } finally {
      setLoading(false);
    }
  };

  const canApplyAdjustment = (adj: AiBudgetAdjustment): boolean => {
    if (typeof adj.suggestedAmount !== 'number' || adj.suggestedAmount < 0) return false;
    if (adj.targetType === 'budget_item' && adj.targetId) {
      return budgetItems.some((b) => b.id === adj.targetId);
    }
    if (adj.targetType === 'category_limit' && adj.category) {
      return Boolean(strings.budget.categories[adj.category]);
    }
    return false;
  };

  const getAdjustmentStatus = (adj: AiBudgetAdjustment, idx: number) => {
    const adjId = adj.id || `adj_${idx}`;
    const savedAdj = activeLog?.adjustments.find((a) => a.id === adjId);
    if (savedAdj && savedAdj.status !== 'pending') return savedAdj.status;
    return localStatuses[adjId] ?? 'pending';
  };

  const resultCurrency: CurrencyCode =
    result?.currency ||
    (result?.analysisId && activeLog?.id === result.analysisId ? activeLog.currency : undefined) ||
    currency;

  const handleApplyAdjustment = async (adj: AiBudgetAdjustment, idx: number) => {
    if (!user || typeof adj.suggestedAmount !== 'number') return;
    const adjId = adj.id || `adj_${idx}`;
    setBusyKey(`apply_${adjId}`);
    try {
      let rwfRate = 1;
      if (resultCurrency !== 'RWF') {
        const fromCurrent =
          resultCurrency === currency ? displayFx.fx.snapshot.rates.RWF : undefined;
        const storedRate = fromCurrent || readStoredFx(resultCurrency).rates.RWF;
        if (storedRate && Number.isFinite(storedRate) && storedRate > 0) {
          rwfRate = storedRate;
        } else {
          const fetched = await fetchFrankfurterRatesToBase(resultCurrency);
          if (!fetched.rates.RWF || !Number.isFinite(fetched.rates.RWF) || fetched.rates.RWF <= 0) {
            pushToast({
              message: `Could not fetch live ${resultCurrency} to RWF rate. Refresh FX rates and retry.`,
              tone: 'error',
            });
            return;
          }
          rwfRate = fetched.rates.RWF;
        }
      }

      const rwfSuggestedAmount =
        resultCurrency === 'RWF'
          ? truncateTo2Decimals(adj.suggestedAmount)
          : truncateTo2Decimals(adj.suggestedAmount / rwfRate);

      let actionDetail = '';
      if (adj.targetType === 'budget_item' && adj.targetId) {
        const item = budgetItems.find((b) => b.id === adj.targetId);
        if (!item) return;
        const prevAmountRwf = item.plannedAmount;
        const prevDisplay =
          resultCurrency === 'RWF'
            ? prevAmountRwf
            : convertAmountWithFx(prevAmountRwf, 'RWF', resultCurrency, { RWF: rwfRate }).converted;
        await saveBudgetItem(user.uid, {
          id: item.id,
          month: item.month,
          category: item.category,
          title: item.title,
          plannedAmount: rwfSuggestedAmount,
          spentAmount: item.spentAmount,
          personId: item.personId,
          businessId: item.businessId,
          debtId: item.debtId,
          savingsGoalId: item.savingsGoalId,
          status: item.status === 'carried' ? 'carried' : undefined,
          carriedFromMonth: item.carriedFromMonth,
          sortOrder: item.sortOrder,
        });
        actionDetail = `${item.title}: ${formatMoney(prevDisplay, resultCurrency)} → ${formatMoney(adj.suggestedAmount, resultCurrency)}`;
        pushToast({
          message: `Updated ${item.title} to ${formatMoney(adj.suggestedAmount, resultCurrency)}`,
          tone: 'success',
        });
      } else if (adj.targetType === 'category_limit' && adj.category) {
        await updateCategoryLimit(user.uid, activeMonth, adj.category, rwfSuggestedAmount);
        actionDetail = `${strings.budget.categories[adj.category]} limit: ${formatMoney(adj.suggestedAmount, resultCurrency)}`;
        pushToast({
          message: `Set ${strings.budget.categories[adj.category]} cap to ${formatMoney(adj.suggestedAmount, resultCurrency)}`,
          tone: 'success',
        });
      } else {
        return;
      }

      setLocalStatuses((prev) => ({ ...prev, [adjId]: 'applied' }));
      if (activeLog) {
        await recordAiAnalysisAction(user.uid, activeLog.id, {
          action: 'applied_adjustment',
          adjustmentId: adjId,
          adjustmentStatus: 'applied',
          summary: `Applied ${adj.title}`,
          detail: actionDetail,
          actionNote: actionDetail,
        });
      }
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not apply suggestion',
        tone: 'error',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismissAdjustment = async (adj: AiBudgetAdjustment, idx: number) => {
    if (!user) return;
    const adjId = adj.id || `adj_${idx}`;
    setBusyKey(`dismiss_${adjId}`);
    try {
      setLocalStatuses((prev) => ({ ...prev, [adjId]: 'dismissed' }));
      if (activeLog) {
        await recordAiAnalysisAction(user.uid, activeLog.id, {
          action: 'dismissed_adjustment',
          adjustmentId: adjId,
          adjustmentStatus: 'dismissed',
          summary: `Dismissed ${adj.title}`,
          detail: adj.reason,
          actionNote: 'Dismissed suggestion',
        });
      }
      pushToast({ message: `Dismissed: ${adj.title}`, tone: 'neutral' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not dismiss suggestion',
        tone: 'error',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleMarkReviewed = async () => {
    if (!user || !activeLog || activeLog.reviewed) return;
    setBusyKey('review');
    try {
      await recordAiAnalysisAction(user.uid, activeLog.id, {
        action: 'reviewed',
        summary: 'Marked analysis as reviewed',
      });
      pushToast({ message: 'Analysis marked reviewed', tone: 'success' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not mark reviewed',
        tone: 'error',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const openHistory = (analysisId: string | null = null) => {
    setHistoryInitialId(analysisId);
    setHistoryOpen(true);
  };

  return (
    <>
      <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
        {/* Compact single-strip header */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              if (!result && !loading && !error) {
                void runAnalysis(false);
              } else {
                setExpanded((v) => !v);
              }
            }}
            className="flex items-center gap-2 min-w-0 flex-1 text-left"
          >
            <Sparkles className="w-4 h-4 text-[#0D7A5F] shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                  AI Insights
                </span>
                <span className="text-slate-300 dark:text-slate-700 shrink-0">·</span>
                <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {loading
                    ? 'Analyzing spending habits...'
                    : result
                      ? result.headline
                      : 'Get budget tweaks from your spending'}
                </span>
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            {aiAnalyses.length > 0 && (
              <button
                type="button"
                onClick={() => openHistory(null)}
                aria-label="AI analysis history"
                title="AI analysis history"
                className="min-h-[32px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1"
              >
                <History className="w-3.5 h-3.5" />
                <span className="font-money">{aiAnalyses.length}</span>
              </button>
            )}
            {result && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void runAnalysis(true)}
                aria-label="Refresh AI insights"
                title="Run fresh AI analysis"
                className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
            {!result ? (
              <button
                type="button"
                disabled={loading}
                onClick={() => void runAnalysis(false)}
                className="min-h-[32px] px-2.5 rounded-lg bg-[#0D7A5F] hover:bg-[#0A634D] text-white text-[11px] font-semibold disabled:opacity-50 inline-flex items-center gap-1"
              >
                {loading && <Loader2 className="w-3 h-3 animate-spin" />}
                {loading ? 'Analyzing...' : 'Analyze'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                aria-label={expanded ? 'Collapse insights' : 'Expand insights'}
                className="min-h-[32px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1"
              >
                {expanded ? (
                  <>
                    Hide <ChevronUp className="w-3.5 h-3.5" />
                  </>
                ) : (
                  <>
                    View <ChevronDown className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Expanded compact drawer */}
        {expanded && (
          <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            {error && (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                <span className="truncate">{error}</span>
                <button
                  type="button"
                  onClick={() => void runAnalysis(true)}
                  className="text-[11px] font-semibold underline shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            {loading && !result && (
              <div className="py-2 text-xs text-slate-500 dark:text-slate-400">
                Reviewing categories, fees, and budget pace...
              </div>
            )}

            {result && (
              <>
                {result.summary && (
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {result.summary}
                  </p>
                )}

                {result.habits.length > 0 && (
                  <div className="space-y-1.5">
                    {result.habits.map((h, i) => (
                      <div key={i} className="text-xs leading-relaxed">
                        <span
                          className={`font-semibold ${
                            h.tone === 'good'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : h.tone === 'warn'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-sky-700 dark:text-sky-400'
                          }`}
                        >
                          {h.title}:{' '}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">{h.detail}</span>
                      </div>
                    ))}
                  </div>
                )}

                {result.adjustments.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {result.adjustments.map((adj, idx) => {
                      const adjId = adj.id || `adj_${idx}`;
                      const status = getAdjustmentStatus(adj, idx);
                      const applicable = canApplyAdjustment(adj);

                      return (
                        <div
                          key={adjId}
                          className="flex items-center justify-between gap-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 px-3 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap text-xs">
                              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {adj.title}
                              </span>
                              {typeof adj.suggestedAmount === 'number' && (
                                <span className="font-money text-[11px] font-semibold text-[#0D7A5F] dark:text-emerald-400">
                                  {typeof adj.currentAmount === 'number'
                                    ? `${formatMoney(adj.currentAmount, resultCurrency, {
                                        compact: resultCurrency === currency,
                                        withSymbol: resultCurrency !== currency,
                                      })} → `
                                    : '→ '}
                                  {formatMoney(adj.suggestedAmount, resultCurrency, {
                                    compact: resultCurrency === currency,
                                    withSymbol: resultCurrency !== currency,
                                  })}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {adj.reason}
                            </div>
                          </div>

                          {status === 'applied' ? (
                            <span className="min-h-[30px] px-2 rounded-lg bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold shrink-0 inline-flex items-center gap-1">
                              <Check className="w-3 h-3" /> Applied
                            </span>
                          ) : status === 'dismissed' ? (
                            <span className="text-[11px] font-medium text-slate-400 shrink-0">
                              Dismissed
                            </span>
                          ) : (
                            <div className="flex items-center gap-1 shrink-0">
                              {applicable && (
                                <button
                                  type="button"
                                  disabled={busyKey !== null}
                                  onClick={() => void handleApplyAdjustment(adj, idx)}
                                  className="min-h-[30px] px-2.5 rounded-lg bg-[#0D7A5F] text-white text-[11px] font-semibold inline-flex items-center gap-1 hover:bg-[#0A634D] disabled:opacity-50"
                                >
                                  {busyKey === `apply_${adjId}` ? (
                                    <>
                                      <Loader2 className="w-3 h-3 animate-spin" /> Applying...
                                    </>
                                  ) : (
                                    'Apply'
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={`Dismiss ${adj.title}`}
                                disabled={busyKey !== null}
                                onClick={() => void handleDismissAdjustment(adj, idx)}
                                className="min-h-[30px] min-w-[30px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 inline-flex items-center justify-center disabled:opacity-50"
                              >
                                {busyKey === `dismiss_${adjId}` ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <X className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {activeLog && (
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800 text-[11px]">
                    <button
                      type="button"
                      onClick={() => openHistory(activeLog.id)}
                      className="font-semibold text-[#0D7A5F] dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                    >
                      <History className="w-3.5 h-3.5" />
                      {activeLog.actionsTaken.length > 0
                        ? `Actions logged (${activeLog.actionsTaken.length})`
                        : 'Review & log action'}
                    </button>

                    {activeLog.reviewed ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Reviewed
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleMarkReviewed()}
                        className="font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        {busyKey === 'review' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        )}
                        Mark reviewed
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      <AiAnalysisHistorySheet
        open={historyOpen}
        onClose={() => {
          setHistoryOpen(false);
          setHistoryInitialId(null);
        }}
        data={data}
        activeMonth={activeMonth}
        initialAnalysisId={historyInitialId}
      />
    </>
  );
};
