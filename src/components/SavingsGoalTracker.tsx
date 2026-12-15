import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Briefcase,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  PiggyBank,
  Plus,
  Target,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  computeSavingsGoalProgress,
  formatMoney,
  formatMonthLabel,
  isSavingsTransaction,
  parseDecimalInput,
  sanitizeDecimalInput,
  truncateTo2Decimals,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type { CurrencyCode, SavingsGoal, SavingsGoalStatus, Transaction } from '@shared/schemas';
import { useMaliUser } from '../hooks/useMaliUser';
import { useDisplayFx } from '../lib/fxRates';
import {
  allocateBudgetToSavingsGoal,
  deleteSavingsGoal,
  saveSavingsGoal,
} from '../lib/maliData';
import { useUiStore } from '../store/uiStore';
import { BottomSheet } from './BottomSheet';

export const SavingsGoalTracker: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const { user, profile, accounts, savingsGoals, budgetItems, businesses, transactions } = data;
  const activeMonth = useUiStore((s) => s.activeMonth);
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const pushToast = useUiStore((s) => s.pushToast);

  const currency = (profile?.currency || 'RWF') as CurrencyCode;
  const displayFx = useDisplayFx(currency, accounts, transactions);

  const [showArchived, setShowArchived] = useState(false);
  const [expandedGoalId, setExpandedGoalId] = useState<string | null>(null);

  // Create / Edit Goal modal state
  const [goalSheetOpen, setGoalSheetOpen] = useState(false);
  const [editingGoal, setEditingGoal] = useState<SavingsGoal | null>(null);
  const [title, setTitle] = useState('');
  const [targetAmountStr, setTargetAmountStr] = useState('');
  const [savedAmountStr, setSavedAmountStr] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [businessId, setBusinessId] = useState('');
  const [goalStatus, setGoalStatus] = useState<SavingsGoalStatus>('active');
  const [note, setNote] = useState('');
  const [busyMode, setBusyMode] = useState<'save' | 'delete' | null>(null);

  // Budget allocation modal state
  const [allocGoal, setAllocGoal] = useState<SavingsGoal | null>(null);
  const [allocAmountStr, setAllocAmountStr] = useState('');
  const [allocBudgetItemId, setAllocBudgetItemId] = useState('');
  const [allocating, setAllocating] = useState(false);

  const savingsBudgetItems = useMemo(
    () => budgetItems.filter((b) => b.category === 'savings'),
    [budgetItems],
  );

  const goalBudgetIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const g of savingsGoals) {
      if (g.budgetItemId) s.add(g.budgetItemId);
    }
    for (const b of budgetItems) {
      if (b.savingsGoalId) s.add(b.id);
    }
    return s;
  }, [savingsGoals, budgetItems]);

  const goalTransactionsMap = useMemo(() => {
    const map = new Map<string, Transaction[]>();
    for (const g of savingsGoals) {
      map.set(g.id, []);
    }
    for (const tx of transactions) {
      if (tx.type === 'income') continue;
      if (tx.savingsGoalId && map.has(tx.savingsGoalId)) {
        map.get(tx.savingsGoalId)!.push(tx);
        continue;
      }
      if (tx.budgetItemId) {
        const bi = budgetItems.find((b) => b.id === tx.budgetItemId);
        const targetGoalId = bi?.savingsGoalId || savingsGoals.find((g) => g.budgetItemId === tx.budgetItemId)?.id;
        if (targetGoalId && map.has(targetGoalId)) {
          map.get(targetGoalId)!.push(tx);
        }
      }
    }
    return map;
  }, [savingsGoals, transactions, budgetItems]);

  const unlinkedSavingsTxs = useMemo(() => {
    return transactions.filter((tx) => {
      if (tx.type === 'income') return false;
      if (!isSavingsTransaction(tx, budgetItems)) return false;
      if (tx.savingsGoalId && savingsGoals.some((g) => g.id === tx.savingsGoalId)) return false;
      if (tx.budgetItemId && goalBudgetIdSet.has(tx.budgetItemId)) return false;
      return true;
    });
  }, [transactions, budgetItems, savingsGoals, goalBudgetIdSet]);

  const visibleGoals = useMemo(
    () =>
      savingsGoals.filter((g) => (showArchived ? g.status === 'archived' : g.status !== 'archived')),
    [savingsGoals, showArchived],
  );

  const archivedCount = useMemo(
    () => savingsGoals.filter((g) => g.status === 'archived').length,
    [savingsGoals],
  );

  const overallSummary = useMemo(() => {
    const nonArchived = savingsGoals.filter((g) => g.status !== 'archived');
    const totalSaved = truncateTo2Decimals(
      nonArchived.reduce((acc, g) => acc + displayFx.convertValue(g.savedAmount, 'RWF'), 0),
    );
    const totalTarget = truncateTo2Decimals(
      nonArchived.reduce((acc, g) => acc + displayFx.convertValue(g.targetAmount, 'RWF'), 0),
    );
    const totalAllocated = truncateTo2Decimals(
      nonArchived.reduce((acc, g) => acc + displayFx.convertValue(g.allocatedFromBudget ?? 0, 'RWF'), 0),
    );
    const completedCount = nonArchived.filter((g) => g.status === 'completed' || g.savedAmount >= g.targetAmount).length;
    const activeCount = nonArchived.length - completedCount;
    const progress = computeSavingsGoalProgress(totalSaved, totalTarget, totalAllocated);
    return {
      count: nonArchived.length,
      activeCount,
      completedCount,
      totalSaved,
      totalTarget,
      totalAllocated,
      pct: progress.pct,
    };
  }, [savingsGoals, displayFx]);

  const resetGoalForm = () => {
    setEditingGoal(null);
    setTitle('');
    setTargetAmountStr('');
    setSavedAmountStr('');
    setTargetDate('');
    setBusinessId('');
    setGoalStatus('active');
    setNote('');
  };

  const openCreateGoal = () => {
    resetGoalForm();
    setGoalSheetOpen(true);
  };

  const openEditGoal = (goal: SavingsGoal) => {
    setEditingGoal(goal);
    setTitle(goal.title);
    setTargetAmountStr(String(goal.targetAmount));
    setSavedAmountStr(String(goal.savedAmount));
    setTargetDate(goal.targetDate || '');
    setBusinessId(goal.businessId || '');
    setGoalStatus(goal.status);
    setNote(goal.note || '');
    setGoalSheetOpen(true);
  };

  const openAllocateModal = (goal: SavingsGoal) => {
    const matchedMonthBi = savingsBudgetItems.find(
      (b) => b.savingsGoalId === goal.id || b.id === goal.budgetItemId,
    );
    const remaining = Math.max(0, truncateTo2Decimals(goal.targetAmount - goal.savedAmount));
    setAllocGoal(goal);
    setAllocBudgetItemId(matchedMonthBi?.id || '');
    setAllocAmountStr(remaining > 0 ? String(remaining) : '');
  };

  const handleSaveGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || busyMode !== null || !title.trim()) return;
    const targetAmount = parseDecimalInput(targetAmountStr);
    if (targetAmount <= 0) return;
    const savedAmount = parseDecimalInput(savedAmountStr);

    setBusyMode('save');
    try {
      await saveSavingsGoal(user.uid, {
        id: editingGoal?.id,
        title: title.trim(),
        targetAmount,
        savedAmount,
        allocatedFromBudget: editingGoal?.allocatedFromBudget ?? 0,
        budgetItemId: editingGoal?.budgetItemId,
        businessId: businessId || undefined,
        targetDate: targetDate || undefined,
        note: note.trim() || undefined,
        status: editingGoal ? goalStatus : 'active',
      });
      const wasEdit = Boolean(editingGoal);
      resetGoalForm();
      setGoalSheetOpen(false);
      pushToast({
        message: wasEdit ? 'Savings goal updated' : 'Savings goal created',
        tone: 'success',
      });
    } finally {
      setBusyMode(null);
    }
  };

  const handleDeleteGoal = async () => {
    if (!user || !editingGoal || busyMode !== null) return;
    setBusyMode('delete');
    try {
      await deleteSavingsGoal(user.uid, editingGoal.id);
      resetGoalForm();
      setGoalSheetOpen(false);
      pushToast({ message: 'Savings goal deleted (logged)', tone: 'neutral' });
    } finally {
      setBusyMode(null);
    }
  };

  const handleAllocateBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !allocGoal || allocating) return;
    const amt = parseDecimalInput(allocAmountStr);
    if (amt <= 0) return;
    setAllocating(true);
    try {
      const existingBi = allocBudgetItemId
        ? savingsBudgetItems.find((b) => b.id === allocBudgetItemId)
        : undefined;
      await allocateBudgetToSavingsGoal(user.uid, {
        goal: allocGoal,
        month: activeMonth,
        amount: amt,
        existingBudgetItem: existingBi,
      });
      const goalTitle = allocGoal.title;
      setAllocAmountStr('');
      setAllocBudgetItemId('');
      setAllocGoal(null);
      pushToast({
        message: `Allocated ${displayFx.format(amt, 'RWF', { withSymbol: true })} to ${goalTitle}`,
        tone: 'success',
      });
    } finally {
      setAllocating(false);
    }
  };

  const selectableBusinesses = useMemo(
    () => businesses.filter((b) => !b.archived || b.id === businessId),
    [businesses, businessId],
  );

  return (
    <div className="space-y-3">
      {/* Savings Goals Summary Header */}
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <PiggyBank className="w-3.5 h-3.5 text-[#0D7A5F]" />
              Savings goals
            </div>
            <div className="mt-0.5 flex items-baseline gap-2 flex-wrap">
              <span className="font-money text-lg font-bold text-slate-900 dark:text-slate-100">
                {formatMoney(overallSummary.totalSaved, currency)}
              </span>
              <span className="font-money text-xs text-slate-500 dark:text-slate-400">
                / {formatMoney(overallSummary.totalTarget, currency, { withSymbol: true })}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              <span>{overallSummary.activeCount} active</span>
              {overallSummary.completedCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                    {overallSummary.completedCount} reached
                  </span>
                </>
              )}
              {overallSummary.totalAllocated > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-money">
                    Budgeted {formatMoney(overallSummary.totalAllocated, currency, { compact: true })}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {archivedCount > 0 && (
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className={`min-h-[40px] px-3 rounded-xl border text-xs font-medium ${
                  showArchived
                    ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {showArchived ? 'Active' : `Archived (${archivedCount})`}
              </button>
            )}
            <button
              type="button"
              onClick={openCreateGoal}
              className="min-h-[40px] px-3.5 rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              New goal
            </button>
          </div>
        </div>

        {overallSummary.count > 0 && (
          <div className="space-y-1">
            <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#0D7A5F] transition-all duration-300"
                style={{ width: `${overallSummary.pct}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-money text-slate-500 dark:text-slate-400">
              <span>{overallSummary.pct}% overall progress</span>
              <span>
                {formatMoney(Math.max(0, truncateTo2Decimals(overallSummary.totalTarget - overallSummary.totalSaved)), currency, { compact: true })} remaining
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Goal Cards */}
      {visibleGoals.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6 text-center">
          <Target className="w-6 h-6 mx-auto text-slate-400 mb-2" />
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {showArchived ? 'No archived savings goals.' : 'No savings goals yet. Set a target to track your progress.'}
          </p>
          {!showArchived && (
            <button
              type="button"
              onClick={openCreateGoal}
              className="mt-3 min-h-[44px] px-4 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Create savings goal
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleGoals.map((goal) => {
            const prog = computeSavingsGoalProgress(
              displayFx.convertValue(goal.savedAmount, 'RWF'),
              displayFx.convertValue(goal.targetAmount, 'RWF'),
              typeof goal.allocatedFromBudget === 'number'
                ? displayFx.convertValue(goal.allocatedFromBudget, 'RWF')
                : undefined,
            );
            const linkedBiz = goal.businessId
              ? businesses.find((b) => b.id === goal.businessId)
              : undefined;
            const matchedMonthBi = savingsBudgetItems.find(
              (b) => b.savingsGoalId === goal.id || b.id === goal.budgetItemId,
            );
            const linkedTxs = goalTransactionsMap.get(goal.id) || [];
            const isExpanded = expandedGoalId === goal.id;
            const totalSavingsSpent = truncateTo2Decimals(
              linkedTxs.reduce(
                (acc, tx) => acc + displayFx.convertValue(tx.amount, displayFx.getTxCurrency(tx)),
                0,
              ),
            );

            return (
              <div
                key={goal.id}
                className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {goal.title}
                      </h3>
                      {prog.completed && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Reached
                        </span>
                      )}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {linkedBiz && (
                        <Link
                          to={`/business/${linkedBiz.id}`}
                          className="inline-flex items-center gap-1 font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline"
                        >
                          <Briefcase className="w-3 h-3" />
                          {linkedBiz.name}
                        </Link>
                      )}
                      {goal.targetDate && (
                        <>
                          {linkedBiz && <span aria-hidden="true">·</span>}
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="w-3 h-3" />
                            {goal.targetDate}
                          </span>
                        </>
                      )}
                      {matchedMonthBi && (
                        <>
                          {(linkedBiz || goal.targetDate) && <span aria-hidden="true">·</span>}
                          <span>Budget: {matchedMonthBi.title}</span>
                        </>
                      )}
                    </div>

                    {goal.note && (
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{goal.note}</p>
                    )}
                  </div>

                  <div className="text-right shrink-0">
                    <div className="font-money text-sm font-bold text-slate-900 dark:text-slate-100">
                      {prog.rawPct}%
                    </div>
                    <div className="font-money text-[11px] text-slate-500 dark:text-slate-400">
                      {prog.remaining > 0
                        ? `${formatMoney(prog.remaining, currency, { compact: true })} left`
                        : 'Target met'}
                    </div>
                  </div>
                </div>

                {/* Progress Bar & Metrics */}
                <div className="space-y-1.5">
                  <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        prog.completed ? 'bg-emerald-600' : 'bg-[#0D7A5F]'
                      }`}
                      style={{ width: `${prog.pct}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-money">
                    <span className="text-slate-700 dark:text-slate-300 font-semibold">
                      {formatMoney(prog.saved, currency)} / {formatMoney(prog.target, currency, { withSymbol: true })}
                    </span>
                    {prog.allocated > 0 && (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        Allocated from budget: {formatMoney(prog.allocated, currency, { compact: true })}
                      </span>
                    )}
                  </div>
                </div>

                {/* Linked Savings Spending Drawer */}
                {linkedTxs.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setExpandedGoalId(isExpanded ? null : goal.id)}
                      className="w-full flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 py-1"
                    >
                      <span>
                        Savings spending ({linkedTxs.length}) ·{' '}
                        <span className="font-money font-semibold">
                          {formatMoney(totalSavingsSpent, currency, { compact: true })}
                        </span>
                      </span>
                      {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>

                    {isExpanded && (
                      <div className="mt-1.5 space-y-1 max-h-48 overflow-y-auto">
                        {linkedTxs.map((tx) => {
                          const txCur = displayFx.getTxCurrency(tx);
                          return (
                            <button
                              key={tx.id}
                              type="button"
                              onClick={() => openEditTransaction(tx)}
                              className="w-full text-left flex items-center justify-between gap-2 py-1.5 px-2 -mx-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/50 text-xs transition-colors"
                            >
                              <span className="text-slate-600 dark:text-slate-300 truncate">
                                {tx.date} · {tx.note || strings.add.types[tx.type]}
                              </span>
                              <span className="font-money font-semibold text-[#0D7A5F] dark:text-emerald-400 shrink-0">
                                {displayFx.format(tx.amount, txCur)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Action Buttons: Icon Edit + Evenly Arranged Allocate & Contribute */}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => openEditGoal(goal)}
                    aria-label={`Edit ${goal.title}`}
                    className="min-h-[42px] min-w-[42px] shrink-0 flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openAllocateModal(goal)}
                    className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/50"
                  >
                    <Wallet className="w-3.5 h-3.5 text-[#0D7A5F]" />
                    Allocate budget
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      openAddSheet({
                        type: 'expense',
                        savingsGoalId: goal.id,
                        budgetItemId: matchedMonthBi?.id,
                        businessId: goal.businessId,
                        note: goal.title,
                      })
                    }
                    className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Contribute
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Other Savings Spending (unlinked to a specific goal) */}
      {unlinkedSavingsTxs.length > 0 && (
        <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Other savings spending
            </h3>
            <span className="font-money text-xs font-semibold text-slate-500">
              {formatMoney(
                truncateTo2Decimals(
                  unlinkedSavingsTxs.reduce(
                    (acc, t) => acc + displayFx.convertValue(t.amount, displayFx.getTxCurrency(t)),
                    0,
                  ),
                ),
                currency,
                { withSymbol: true },
              )}
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {unlinkedSavingsTxs.slice(0, 8).map((tx) => {
              const biTitle = budgetItems.find((b) => b.id === tx.budgetItemId)?.title;
              const bizName = tx.businessId ? businesses.find((b) => b.id === tx.businessId)?.name : undefined;
              const txCur = displayFx.getTxCurrency(tx);
              return (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => openEditTransaction(tx)}
                  className="w-full text-left flex items-center justify-between gap-2 py-2 px-1 -mx-1 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40 text-xs transition-colors"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                      {tx.note || biTitle || strings.add.types[tx.type]}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {tx.date}
                      {biTitle ? ` · ${biTitle}` : ' · Saving'}
                      {bizName ? ` · ${bizName}` : ''}
                    </div>
                  </div>
                  <span className="font-money font-semibold text-[#0D7A5F] dark:text-emerald-400 shrink-0">
                    {displayFx.format(tx.amount, txCur)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Create / Edit Savings Goal Sheet */}
      <BottomSheet
        open={goalSheetOpen}
        onClose={() => {
          setGoalSheetOpen(false);
          resetGoalForm();
        }}
        title={editingGoal ? 'Edit savings goal' : 'New savings goal'}
        footer={
          <div className="flex items-center gap-2">
            {editingGoal && (
              <button
                type="button"
                disabled={busyMode !== null}
                onClick={() => void handleDeleteGoal()}
                aria-label="Delete savings goal"
                className="min-h-[46px] min-w-[46px] shrink-0 flex items-center justify-center rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 disabled:opacity-50"
              >
                {busyMode === 'delete' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              </button>
            )}
            <button
              type="button"
              disabled={busyMode !== null}
              onClick={() => {
                setGoalSheetOpen(false);
                resetGoalForm();
              }}
              className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="savings-goal-form"
              disabled={busyMode !== null || !title.trim() || parseDecimalInput(targetAmountStr) <= 0}
              className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {busyMode === 'save' && <Loader2 className="w-4 h-4 animate-spin" />}
              {busyMode === 'save' ? 'Saving...' : editingGoal ? 'Save changes' : 'Create goal'}
            </button>
          </div>
        }
      >
        <form id="savings-goal-form" onSubmit={handleSaveGoal} className="space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Goal name</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Emergency fund, New laptop"
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Target amount (RWF)</label>
              <input
                type="text"
                inputMode="decimal"
                required
                value={targetAmountStr}
                onChange={(e) => setTargetAmountStr(sanitizeDecimalInput(e.target.value))}
                placeholder="250000"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Already saved (RWF)</label>
              <input
                type="text"
                inputMode="decimal"
                value={savedAmountStr}
                onChange={(e) => setSavedAmountStr(sanitizeDecimalInput(e.target.value))}
                placeholder="0"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Target date (optional)</label>
              <input
                type="date"
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Connect business (optional)</label>
              <select
                value={businessId}
                onChange={(e) => setBusinessId(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="">Personal (no business)</option>
                {selectableBusinesses.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {editingGoal && (
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Status</label>
              <select
                value={goalStatus}
                onChange={(e) => setGoalStatus(e.target.value as SavingsGoalStatus)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="active">Active</option>
                <option value="completed">Completed</option>
                <option value="archived">Archived</option>
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Note (optional)</label>
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Purpose or milestone note..."
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent p-3 text-sm"
            />
          </div>
        </form>
      </BottomSheet>

      {/* Allocate Funds from Budget Sheet */}
      <BottomSheet
        open={!!allocGoal}
        onClose={() => {
          setAllocGoal(null);
          setAllocAmountStr('');
          setAllocBudgetItemId('');
        }}
        title={allocGoal ? `Allocate budget · ${allocGoal.title}` : 'Allocate budget'}
        footer={
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={allocating}
              onClick={() => {
                setAllocGoal(null);
                setAllocAmountStr('');
                setAllocBudgetItemId('');
              }}
              className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="allocate-budget-goal-form"
              disabled={allocating || parseDecimalInput(allocAmountStr) <= 0}
              className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {allocating && <Loader2 className="w-4 h-4 animate-spin" />}
              {allocating ? 'Allocating...' : 'Allocate'}
            </button>
          </div>
        }
      >
        {allocGoal && (
          <form id="allocate-budget-goal-form" onSubmit={handleAllocateBudget} className="space-y-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Adds planned funds in <strong>{formatMonthLabel(activeMonth)}</strong> savings budget toward{' '}
              <strong>{allocGoal.title}</strong>.
            </p>

            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">
                Budget line in {formatMonthLabel(activeMonth)}
              </label>
              <select
                value={allocBudgetItemId}
                onChange={(e) => setAllocBudgetItemId(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-3 text-xs"
              >
                <option value="">Create &ldquo;{allocGoal.title}&rdquo; in savings budget</option>
                {savingsBudgetItems.map((bi) => (
                  <option key={bi.id} value={bi.id}>
                    {bi.title} (planned {displayFx.format(bi.plannedAmount, 'RWF', { compact: true })})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">
                Allocation amount (RWF)
              </label>
              <input
                type="text"
                inputMode="decimal"
                required
                value={allocAmountStr}
                onChange={(e) => setAllocAmountStr(sanitizeDecimalInput(e.target.value))}
                placeholder="25000"
                className="w-full min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-base font-money"
              />
            </div>
          </form>
        )}
      </BottomSheet>
    </div>
  );
};
