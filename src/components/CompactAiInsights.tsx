import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { formatMoney } from '@shared/finance';
import { strings } from '@shared/i18n';
import { useMaliUser } from '../hooks/useMaliUser';
import {
  buildAiInsightsPayload,
  fetchAiInsights,
  getCachedAiInsights,
  type AiBudgetAdjustment,
  type AiInsightsResult,
} from '../lib/aiInsights';
import { saveBudgetItem, updateCategoryLimit } from '../lib/maliData';
import { useUiStore } from '../store/uiStore';

interface CompactAiInsightsProps {
  data: ReturnType<typeof useMaliUser>;
  activeMonth: string;
}

export const CompactAiInsights: React.FC<CompactAiInsightsProps> = ({
  data,
  activeMonth,
}) => {
  const { user, profile, activeMonthDoc, budgetItems, transactions, debts } = data;
  const pushToast = useUiStore((s) => s.pushToast);
  const currency = profile?.currency || 'RWF';

  const payload = useMemo(
    () =>
      buildAiInsightsPayload({
        month: activeMonth,
        currency,
        transactions,
        budgetItems,
        categoryLimits: activeMonthDoc?.categoryLimits,
        debts,
      }),
    [activeMonth, currency, transactions, budgetItems, activeMonthDoc?.categoryLimits, debts],
  );

  const [result, setResult] = useState<AiInsightsResult | null>(() =>
    user ? getCachedAiInsights(user.uid, payload) : null,
  );
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appliedKeys, setAppliedKeys] = useState<Record<string, boolean>>({});
  const [applyingKey, setApplyingKey] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    const cached = getCachedAiInsights(user.uid, payload);
    setResult(cached);
    setError(null);
    setAppliedKeys({});
  }, [user, payload]);

  const runAnalysis = async (forceRefresh = false) => {
    if (!user) return;
    setLoading(true);
    setError(null);
    setExpanded(true);
    try {
      const next = await fetchAiInsights(user.uid, payload, { forceRefresh });
      setResult(next);
      setAppliedKeys({});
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

  const handleApplyAdjustment = async (adj: AiBudgetAdjustment, idx: number) => {
    if (!user || typeof adj.suggestedAmount !== 'number') return;
    const key = `${idx}_${adj.targetId || adj.category || adj.title}`;
    setApplyingKey(key);
    try {
      if (adj.targetType === 'budget_item' && adj.targetId) {
        const item = budgetItems.find((b) => b.id === adj.targetId);
        if (!item) return;
        await saveBudgetItem(user.uid, {
          id: item.id,
          month: item.month,
          category: item.category,
          title: item.title,
          plannedAmount: adj.suggestedAmount,
          spentAmount: item.spentAmount,
          personId: item.personId,
          businessId: item.businessId,
          debtId: item.debtId,
          carriedFromMonth: item.carriedFromMonth,
          sortOrder: item.sortOrder,
        });
        setAppliedKeys((prev) => ({ ...prev, [key]: true }));
        pushToast({
          message: `Updated ${item.title} to ${formatMoney(adj.suggestedAmount, currency)}`,
          tone: 'success',
        });
      } else if (adj.targetType === 'category_limit' && adj.category) {
        await updateCategoryLimit(user.uid, activeMonth, adj.category, adj.suggestedAmount);
        setAppliedKeys((prev) => ({ ...prev, [key]: true }));
        pushToast({
          message: `Set ${strings.budget.categories[adj.category]} cap to ${formatMoney(adj.suggestedAmount, currency)}`,
          tone: 'success',
        });
      }
    } finally {
      setApplyingKey(null);
    }
  };

  return (
    <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
      {/* Compact single-strip header */}
      <div className="flex items-center justify-between gap-2.5">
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
          {result && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void runAnalysis(true)}
              aria-label="Refresh AI insights"
              className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
          {!result ? (
            <button
              type="button"
              disabled={loading}
              onClick={() => void runAnalysis(false)}
              className="min-h-[30px] px-2.5 rounded-lg bg-[#0D7A5F] hover:bg-[#0A634D] text-white text-[11px] font-semibold disabled:opacity-50 inline-flex items-center gap-1"
            >
              {loading && <Loader2 className="w-3 h-3 animate-spin" />}
              {loading ? 'Analyzing...' : 'Analyze'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-label={expanded ? 'Collapse insights' : 'Expand insights'}
              className="min-h-[30px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1"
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
                    <div key={i} className="flex items-start gap-2 text-xs">
                      <span
                        className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${
                          h.tone === 'good'
                            ? 'bg-emerald-500'
                            : h.tone === 'warn'
                              ? 'bg-amber-500'
                              : 'bg-sky-500'
                        }`}
                      />
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {h.title}:{' '}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">{h.detail}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {result.adjustments.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {result.adjustments.map((adj, idx) => {
                    const key = `${idx}_${adj.targetId || adj.category || adj.title}`;
                    const applied = Boolean(appliedKeys[key]);
                    const applicable = canApplyAdjustment(adj);

                    return (
                      <div
                        key={key}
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
                                  ? `${formatMoney(adj.currentAmount, currency, { compact: true })} → `
                                  : '→ '}
                                {formatMoney(adj.suggestedAmount, currency, { compact: true })}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {adj.reason}
                          </div>
                        </div>

                        {applicable && (
                          <button
                            type="button"
                            disabled={applied || applyingKey === key}
                            onClick={() => void handleApplyAdjustment(adj, idx)}
                            className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-semibold shrink-0 inline-flex items-center gap-1 ${
                              applied
                                ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                : 'bg-[#0D7A5F] text-white hover:bg-[#0A634D]'
                            }`}
                          >
                            {applied ? (
                              <>
                                <Check className="w-3 h-3" /> Applied
                              </>
                            ) : applyingKey === key ? (
                              <>
                                <Loader2 className="w-3 h-3 animate-spin" /> Applying...
                              </>
                            ) : (
                              'Apply'
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
};
