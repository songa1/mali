import React, { useMemo, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  History,
  Loader2,
  MessageSquarePlus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  convertAmountWithFx,
  formatMoney,
  formatMonthLabel,
  truncateTo2Decimals,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type {
  AiAnalysisAdjustment,
  AiAnalysisLog,
  BudgetItem,
  CurrencyCode,
} from '@shared/schemas';
import { useMaliUser } from '../hooks/useMaliUser';
import { db } from '../lib/firebase';
import { fetchFrankfurterRatesToBase, readStoredFx, useDisplayFx } from '../lib/fxRates';
import {
  deleteAiAnalysisLog,
  recordAiAnalysisAction,
  saveBudgetItem,
  updateCategoryLimit,
} from '../lib/maliData';
import { useUiStore } from '../store/uiStore';
import { BottomSheet } from './BottomSheet';

interface AiAnalysisHistorySheetProps {
  open: boolean;
  onClose: () => void;
  data: ReturnType<typeof useMaliUser>;
  activeMonth?: string;
  initialAnalysisId?: string | null;
}

type HistoryFilter = 'all' | 'month' | 'pending' | 'reviewed';

function formatLogTimestamp(raw: unknown): string {
  if (!raw) return 'Just now';
  let ms = 0;
  if (typeof raw === 'string') {
    ms = Date.parse(raw);
  } else if (
    typeof raw === 'object' &&
    raw !== null &&
    'toMillis' in raw &&
    typeof (raw as { toMillis: () => number }).toMillis === 'function'
  ) {
    ms = (raw as { toMillis: () => number }).toMillis();
  } else if (typeof raw === 'object' && raw !== null && 'seconds' in raw) {
    ms = Number((raw as { seconds: number }).seconds) * 1000;
  }
  if (!ms || Number.isNaN(ms)) return 'Just now';
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function actionLabel(action: AiAnalysisLog['actionsTaken'][number]['action']): string {
  switch (action) {
    case 'applied_adjustment':
      return 'Applied';
    case 'dismissed_adjustment':
      return 'Dismissed';
    case 'reviewed':
      return 'Reviewed';
    case 'note_added':
      return 'Note';
  }
}

export const AiAnalysisHistorySheet: React.FC<AiAnalysisHistorySheetProps> = ({
  open,
  onClose,
  data,
  activeMonth,
  initialAnalysisId = null,
}) => {
  const { user, aiAnalyses, budgetItems, profile, accounts, transactions } = data;
  const pushToast = useUiStore((s) => s.pushToast);
  const currency = profile?.currency || 'RWF';
  const displayFx = useDisplayFx(currency, accounts, transactions);

  const formatLogMoney = (amount: number, logCurrency: CurrencyCode) => {
    if (logCurrency === currency) {
      return formatMoney(amount, currency, { compact: true });
    }
    if (displayFx.fx.snapshot.rates[logCurrency]) {
      return formatMoney(displayFx.convertValue(amount, logCurrency), currency, { compact: true });
    }
    return formatMoney(amount, logCurrency, { compact: true, withSymbol: true });
  };

  const [filter, setFilter] = useState<HistoryFilter>(activeMonth ? 'month' : 'all');
  const [selectedId, setSelectedId] = useState<string | null>(initialAnalysisId);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [noteInput, setNoteInput] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const effectiveSelectedId = selectedId ?? initialAnalysisId ?? null;
  const selectedLog = useMemo(
    () => (effectiveSelectedId ? aiAnalyses.find((a) => a.id === effectiveSelectedId) ?? null : null),
    [aiAnalyses, effectiveSelectedId],
  );

  const filteredLogs = useMemo(() => {
    return aiAnalyses.filter((log) => {
      if (filter === 'month' && activeMonth) return log.month === activeMonth;
      if (filter === 'pending') {
        const hasPendingAdj = log.adjustments.some((a) => a.status === 'pending');
        return !log.reviewed || hasPendingAdj;
      }
      if (filter === 'reviewed') return log.reviewed;
      return true;
    });
  }, [aiAnalyses, filter, activeMonth]);

  const handleClose = () => {
    setSelectedId(null);
    setNoteInput('');
    setConfirmDeleteId(null);
    onClose();
  };

  const canApplyAdjustment = (adj: AiAnalysisAdjustment): boolean => {
    if (adj.status !== 'pending') return false;
    if (typeof adj.suggestedAmount !== 'number' || adj.suggestedAmount < 0) return false;
    if (adj.targetType === 'budget_item' && adj.targetId) return true;
    if (adj.targetType === 'category_limit' && adj.category) {
      return Boolean(strings.budget.categories[adj.category]);
    }
    return false;
  };

  const handleApply = async (log: AiAnalysisLog, adj: AiAnalysisAdjustment) => {
    if (!user || typeof adj.suggestedAmount !== 'number') return;
    const key = `apply_${adj.id}`;
    const logCurrency: CurrencyCode = log.currency || 'RWF';
    setBusyKey(key);
    try {
      let rwfRate = 1;
      if (logCurrency !== 'RWF') {
        const storedRate =
          (logCurrency === currency ? displayFx.fx.snapshot.rates.RWF : undefined) ||
          readStoredFx(logCurrency).rates.RWF;
        if (storedRate && Number.isFinite(storedRate) && storedRate > 0) {
          rwfRate = storedRate;
        } else {
          const fetched = await fetchFrankfurterRatesToBase(logCurrency);
          if (!fetched.rates.RWF || !Number.isFinite(fetched.rates.RWF) || fetched.rates.RWF <= 0) {
            pushToast({
              message: `Could not fetch live ${logCurrency} to RWF rate. Try again.`,
              tone: 'error',
            });
            return;
          }
          rwfRate = fetched.rates.RWF;
        }
      }

      const rwfSuggestedAmount =
        logCurrency === 'RWF'
          ? truncateTo2Decimals(adj.suggestedAmount)
          : truncateTo2Decimals(adj.suggestedAmount / rwfRate);

      let actionDetail = '';
      if (adj.targetType === 'budget_item' && adj.targetId) {
        let item =
          log.month === activeMonth
            ? budgetItems.find((b) => b.id === adj.targetId)
            : undefined;
        if (!item) {
          const snap = await getDoc(
            doc(db, 'users', user.uid, 'months', log.month, 'budgetItems', adj.targetId),
          );
          if (snap.exists()) {
            item = snap.data() as BudgetItem;
          }
        }
        if (!item) {
          pushToast({
            message: `Budget item for ${formatMonthLabel(log.month)} no longer exists.`,
            tone: 'error',
          });
          return;
        }
        const prevAmountRwf = item.plannedAmount;
        const prevDisplay =
          logCurrency === 'RWF'
            ? prevAmountRwf
            : convertAmountWithFx(prevAmountRwf, 'RWF', logCurrency, { RWF: rwfRate }).converted;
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
        actionDetail = `${item.title}: ${formatMoney(prevDisplay, logCurrency)} → ${formatMoney(adj.suggestedAmount, logCurrency)}`;
      } else if (adj.targetType === 'category_limit' && adj.category) {
        await updateCategoryLimit(user.uid, log.month, adj.category, rwfSuggestedAmount);
        actionDetail = `${strings.budget.categories[adj.category]} limit (${formatMonthLabel(log.month)}): ${formatMoney(adj.suggestedAmount, logCurrency)}`;
      } else {
        return;
      }

      await recordAiAnalysisAction(user.uid, log.id, {
        action: 'applied_adjustment',
        adjustmentId: adj.id,
        adjustmentStatus: 'applied',
        summary: `Applied ${adj.title}`,
        detail: actionDetail,
        actionNote: actionDetail,
      });
      pushToast({ message: `Applied: ${adj.title}`, tone: 'success' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not apply adjustment',
        tone: 'error',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismiss = async (log: AiAnalysisLog, adj: AiAnalysisAdjustment) => {
    if (!user) return;
    const key = `dismiss_${adj.id}`;
    setBusyKey(key);
    try {
      await recordAiAnalysisAction(user.uid, log.id, {
        action: 'dismissed_adjustment',
        adjustmentId: adj.id,
        adjustmentStatus: 'dismissed',
        summary: `Dismissed ${adj.title}`,
        detail: adj.reason,
        actionNote: 'Dismissed suggestion',
      });
      pushToast({ message: `Dismissed: ${adj.title}`, tone: 'neutral' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleMarkReviewed = async (log: AiAnalysisLog) => {
    if (!user) return;
    setBusyKey('review');
    try {
      await recordAiAnalysisAction(user.uid, log.id, {
        action: 'reviewed',
        summary: 'Marked analysis as reviewed',
      });
      pushToast({ message: 'Analysis marked reviewed', tone: 'success' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddNote = async (e: React.FormEvent, log: AiAnalysisLog) => {
    e.preventDefault();
    const clean = noteInput.trim();
    if (!user || !clean || busyKey === 'note') return;
    setBusyKey('note');
    try {
      await recordAiAnalysisAction(user.uid, log.id, {
        action: 'note_added',
        summary: 'Logged decision note',
        detail: clean,
      });
      setNoteInput('');
      pushToast({ message: 'Action note logged', tone: 'success' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (logId: string) => {
    if (!user) return;
    setBusyKey('delete');
    try {
      await deleteAiAnalysisLog(user.uid, logId);
      setConfirmDeleteId(null);
      setSelectedId(null);
      pushToast({ message: 'AI analysis removed from history', tone: 'neutral' });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={handleClose}
      title={selectedLog ? 'AI Analysis Review' : 'AI Analysis History'}
    >
      {selectedLog ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedId(null);
                setConfirmDeleteId(null);
                setNoteInput('');
              }}
              className="min-h-[38px] px-2.5 -ml-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <ArrowLeft className="w-4 h-4" /> All analyses
            </button>

            <div className="flex items-center gap-2">
              {!selectedLog.reviewed && (
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleMarkReviewed(selectedLog)}
                  className="min-h-[36px] px-3 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {busyKey === 'review' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  Mark reviewed
                </button>
              )}
              <button
                type="button"
                aria-label="Delete AI analysis"
                disabled={busyKey !== null}
                onClick={() =>
                  confirmDeleteId === selectedLog.id
                    ? void handleDelete(selectedLog.id)
                    : setConfirmDeleteId(selectedLog.id)
                }
                className={`min-h-[36px] min-w-[36px] px-2 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1 disabled:opacity-50 ${
                  confirmDeleteId === selectedLog.id
                    ? 'border-red-600 bg-red-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600'
                }`}
              >
                {busyKey === 'delete' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                {confirmDeleteId === selectedLog.id && <span>Confirm</span>}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <span>{formatMonthLabel(selectedLog.month)}</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">{selectedLog.source}</span>
              <span aria-hidden="true">·</span>
              <span>{formatLogTimestamp(selectedLog.createdAt)}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  selectedLog.reviewed
                    ? 'font-medium text-emerald-600 dark:text-emerald-400'
                    : 'font-medium text-amber-600 dark:text-amber-400'
                }
              >
                {selectedLog.reviewed ? 'Reviewed' : 'Needs review'}
              </span>
              {(selectedLog.currency || 'RWF') !== currency && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Logged in {selectedLog.currency || 'RWF'}</span>
                </>
              )}
            </div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {selectedLog.headline}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {selectedLog.summary}
            </p>
          </div>

          {/* Snapshot at analysis time */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 p-3">
            <div>
              <div className="text-[11px] text-slate-500">Earned</div>
              <div className="font-money text-xs font-semibold text-slate-900 dark:text-slate-100">
                {formatLogMoney(selectedLog.snapshot.earned, selectedLog.currency || 'RWF')}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Spent</div>
              <div className="font-money text-xs font-semibold text-slate-900 dark:text-slate-100">
                {formatLogMoney(selectedLog.snapshot.spent, selectedLog.currency || 'RWF')}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Charges</div>
              <div className="font-money text-xs font-semibold text-slate-900 dark:text-slate-100">
                {formatLogMoney(selectedLog.snapshot.totalCharges, selectedLog.currency || 'RWF')}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Savings rate</div>
              <div className="font-money text-xs font-semibold text-slate-900 dark:text-slate-100">
                {selectedLog.snapshot.savingsRatePct}%
              </div>
            </div>
          </div>

          {/* Habits */}
          {selectedLog.habits.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Spending habits observed
              </div>
              <div className="space-y-1.5">
                {selectedLog.habits.map((h, i) => (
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
                    <span className="text-slate-600 dark:text-slate-300">{h.detail}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Suggested Adjustments */}
          {selectedLog.adjustments.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Suggested adjustments
              </div>
              <div className="space-y-2">
                {selectedLog.adjustments.map((adj) => {
                  const applicable = canApplyAdjustment(adj);
                  const isApplied = adj.status === 'applied';
                  const isDismissed = adj.status === 'dismissed';

                  return (
                    <div
                      key={adj.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap text-xs">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {adj.title}
                            </span>
                            {typeof adj.suggestedAmount === 'number' && (
                              <span className="font-money text-[11px] font-semibold text-[#0D7A5F] dark:text-emerald-400">
                                {typeof adj.currentAmount === 'number'
                                  ? `${formatLogMoney(adj.currentAmount, selectedLog.currency || 'RWF')} → `
                                  : '→ '}
                                {formatLogMoney(adj.suggestedAmount, selectedLog.currency || 'RWF')}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            {adj.reason}
                          </p>
                        </div>

                        <span
                          className={`text-[11px] font-semibold shrink-0 ${
                            isApplied
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : isDismissed
                                ? 'text-slate-400'
                                : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {isApplied ? 'Applied' : isDismissed ? 'Dismissed' : 'Pending'}
                        </span>
                      </div>

                      {adj.actionNote && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {adj.actionNote}
                          {adj.actedAt ? ` · ${formatLogTimestamp(adj.actedAt)}` : ''}
                        </div>
                      )}

                      {adj.status === 'pending' && (
                        <div className="grid grid-cols-2 gap-2 pt-1">
                          {applicable ? (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleApply(selectedLog, adj)}
                              className="min-h-[38px] rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                            >
                              {busyKey === `apply_${adj.id}` ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              {busyKey === `apply_${adj.id}` ? 'Applying...' : 'Apply'}
                            </button>
                          ) : (
                            <div className="min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-800 text-[11px] text-slate-400 inline-flex items-center justify-center">
                              Advice only
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => void handleDismiss(selectedLog, adj)}
                            className="min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                          >
                            {busyKey === `dismiss_${adj.id}` ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <X className="w-3.5 h-3.5" />
                            )}
                            {busyKey === `dismiss_${adj.id}` ? 'Saving...' : 'Dismiss'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Add Action / Follow-up Note */}
          <form
            onSubmit={(e) => void handleAddNote(e, selectedLog)}
            className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2"
          >
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
              Log decision or follow-up action
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={280}
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={`e.g. Moving ${displayFx.format(15000, 'RWF', { withSymbol: true })} from dining to savings`}
                className="flex-1 min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
              />
              <button
                type="submit"
                disabled={busyKey !== null || !noteInput.trim()}
                className="min-h-[42px] px-3.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-40"
              >
                {busyKey === 'note' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                )}
                {busyKey === 'note' ? 'Saving...' : 'Log'}
              </button>
            </div>
          </form>

          {/* Chronological Actions Taken Log */}
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200">
              <span>Actions taken</span>
              <span className="font-money text-slate-400">
                {selectedLog.actionsTaken.length}
              </span>
            </div>
            {selectedLog.actionsTaken.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No actions logged on this analysis yet. Apply or dismiss a suggestion, mark reviewed, or log a decision above.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                {[...selectedLog.actionsTaken].reverse().map((act) => (
                  <div key={act.id} className="p-3 space-y-0.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {actionLabel(act.action)} · {act.summary}
                      </span>
                      <span className="text-[11px] text-slate-400 shrink-0 inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatLogTimestamp(act.timestamp)}
                      </span>
                    </div>
                    {act.detail && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {act.detail}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Filter segmented control */}
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/70 rounded-xl overflow-x-auto no-scrollbar">
            {(
              [
                ...(activeMonth ? [{ key: 'month' as const, label: formatMonthLabel(activeMonth) }] : []),
                { key: 'all' as const, label: 'All' },
                { key: 'pending' as const, label: 'Needs action' },
                { key: 'reviewed' as const, label: 'Reviewed' },
              ] as Array<{ key: HistoryFilter; label: string }>
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setFilter(opt.key)}
                className={`flex-1 min-h-[36px] px-3 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  filter === opt.key
                    ? 'bg-white dark:bg-[#131922] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {filteredLogs.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <History className="w-7 h-7 text-slate-300 dark:text-slate-700 mx-auto" />
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
                {aiAnalyses.length === 0
                  ? 'No AI analyses logged yet. Tap Analyze in AI Insights on Budget or Reports to save your first analysis.'
                  : 'No logged analyses match this filter.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800">
              {filteredLogs.map((log) => {
                const appliedCount = log.adjustments.filter((a) => a.status === 'applied').length;
                const pendingCount = log.adjustments.filter((a) => a.status === 'pending').length;
                const actionsCount = log.actionsTaken.length;

                return (
                  <button
                    key={log.id}
                    type="button"
                    onClick={() => setSelectedId(log.id)}
                    className="w-full text-left p-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <Sparkles className="w-3 h-3 text-[#0D7A5F] shrink-0" />
                        <span>{formatMonthLabel(log.month)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{log.source}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatLogTimestamp(log.createdAt)}</span>
                      </span>
                      <span
                        className={`font-semibold shrink-0 ${
                          log.reviewed
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {log.reviewed ? 'Reviewed' : 'Pending'}
                      </span>
                    </div>

                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 line-clamp-1">
                      {log.headline}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-money">
                      <span>Spent {formatLogMoney(log.snapshot.spent, log.currency || 'RWF')}</span>
                      <span aria-hidden="true">·</span>
                      <span>{appliedCount} applied</span>
                      <span aria-hidden="true">·</span>
                      <span>{pendingCount} pending</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {actionsCount} {actionsCount === 1 ? 'action' : 'actions'} logged
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </BottomSheet>
  );
};
