import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import {
  buildNextMonthBudgetDraft,
  computeBudgetProgress,
  computeCategoryLimitProgress,
  computeTransactionChargesSummary,
  formatMoney,
  formatMonthLabel,
  getDateKey,
  shiftMonth,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type { BudgetCategory, BudgetItem, Debt } from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { CompactAiInsights } from '../components/CompactAiInsights';
import { useMaliUser } from '../hooks/useMaliUser';
import { db } from '../lib/firebase';
import {
  commitMonthBudgetDraft,
  deleteBudgetItem,
  saveBudgetItem,
  updateCategoryLimit,
  updateDebtMeta,
} from '../lib/maliData';
import { useUiStore } from '../store/uiStore';

type TabKey = BudgetCategory | 'income';

const BUDGET_CATEGORIES: BudgetCategory[] = [
  'necessities',
  'debts',
  'receivables',
  'purchases',
  'investments',
  'savings',
];

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'necessities', label: strings.budget.categories.necessities },
  { key: 'debts', label: strings.budget.categories.debts },
  { key: 'receivables', label: strings.budget.categories.receivables },
  { key: 'purchases', label: strings.budget.categories.purchases },
  { key: 'investments', label: strings.budget.categories.investments },
  { key: 'savings', label: strings.budget.categories.savings },
  { key: 'income', label: strings.budget.categories.income },
];

export const BudgetPage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const {
    user,
    profile,
    activeMonthDoc,
    budgetItems,
    debts,
    transactions,
    incomeStreams,
    incomeSources,
    businesses,
  } = data;
  const activeMonth = useUiStore((s) => s.activeMonth);
  const setActiveMonth = useUiStore((s) => s.setActiveMonth);
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const pushToast = useUiStore((s) => s.pushToast);

  const currency = profile?.currency || 'RWF';
  const [tab, setTab] = useState<TabKey>('necessities');
  const [selectedItem, setSelectedItem] = useState<BudgetItem | null>(null);
  const [editingItem, setEditingItem] = useState(false);
  const [editItemTitle, setEditItemTitle] = useState('');
  const [editItemPlanned, setEditItemPlanned] = useState('');
  const [editItemBizId, setEditItemBizId] = useState('');
  const [savingItem, setSavingItem] = useState(false);
  const [expandedDebtId, setExpandedDebtId] = useState<string | null>(null);
  const [showAllLimits, setShowAllLimits] = useState(false);

  const [newItemOpen, setNewItemOpen] = useState(false);
  const [itemTitle, setItemTitle] = useState('');
  const [itemPlanned, setItemPlanned] = useState('');
  const [itemBizId, setItemBizId] = useState('');

  const [limitSheetCat, setLimitSheetCat] = useState<BudgetCategory | null>(null);
  const [limitInput, setLimitInput] = useState('');
  const [savingLimit, setSavingLimit] = useState(false);

  const [copySheetOpen, setCopySheetOpen] = useState(false);
  const [copyDraft, setCopyDraft] = useState<Array<Omit<BudgetItem, 'createdAt' | 'updatedAt'>>>([]);
  const [copying, setCopying] = useState(false);

  const filteredItems = useMemo(
    () => budgetItems.filter((b) => b.category === tab),
    [budgetItems, tab],
  );

  const categoryLimits = activeMonthDoc?.categoryLimits ?? {};

  const categoryStats = useMemo(() => {
    const monthTxs = transactions.filter((t) => t.month === activeMonth);

    return BUDGET_CATEGORIES.reduce(
      (acc, cat) => {
        const items = budgetItems.filter((b) => b.category === cat);
        const itemsSpent = items.reduce((sum, i) => sum + i.spentAmount, 0);
        const itemsPlanned = items.reduce((sum, i) => sum + i.plannedAmount, 0);

        let spent = itemsSpent;
        if (cat === 'debts') {
          const txPaid = monthTxs
            .filter((t) => t.type === 'debt_payment')
            .reduce((sum, t) => sum + t.amount, 0);
          spent = Math.max(itemsSpent, txPaid);
        } else if (cat === 'receivables') {
          const txLent = monthTxs
            .filter((t) => t.type === 'lent')
            .reduce((sum, t) => sum + t.amount, 0);
          spent = Math.max(itemsSpent, txLent);
        }

        const limitAmount = categoryLimits[cat];
        const progress = computeCategoryLimitProgress(spent, limitAmount);

        acc[cat] = {
          spent,
          planned: itemsPlanned,
          limit: limitAmount ?? 0,
          progress,
        };
        return acc;
      },
      {} as Record<
        BudgetCategory,
        {
          spent: number;
          planned: number;
          limit: number;
          progress: ReturnType<typeof computeCategoryLimitProgress>;
        }
      >,
    );
  }, [activeMonth, budgetItems, categoryLimits, transactions]);

  const activeCategoryStat = tab !== 'income' ? categoryStats[tab] : null;
  const categoriesWithWarningsCount = useMemo(
    () =>
      BUDGET_CATEGORIES.filter((cat) => {
        const lvl = categoryStats[cat].progress.level;
        return lvl === 'warning' || lvl === 'over';
      }).length,
    [categoryStats],
  );

  const monthChargesSummary = useMemo(
    () =>
      computeTransactionChargesSummary(
        transactions.filter((t) => t.month === activeMonth),
        transactions,
      ),
    [transactions, activeMonth],
  );

  const openLimitEditor = (cat: BudgetCategory) => {
    const existing = categoryLimits[cat];
    const planned = categoryStats[cat].planned;
    setLimitSheetCat(cat);
    setLimitInput(existing ? String(existing) : planned > 0 ? String(planned) : '');
  };

  const handleSaveCategoryLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !limitSheetCat) return;
    const parsed = parseInt(limitInput.trim() || '0', 10);
    setSavingLimit(true);
    try {
      await updateCategoryLimit(
        user.uid,
        activeMonth,
        limitSheetCat,
        !Number.isNaN(parsed) && parsed > 0 ? parsed : null,
      );
      pushToast({
        message:
          !Number.isNaN(parsed) && parsed > 0
            ? `${strings.budget.categories[limitSheetCat]} limit saved`
            : `${strings.budget.categories[limitSheetCat]} limit cleared`,
        tone: 'success',
      });
      setLimitSheetCat(null);
    } finally {
      setSavingLimit(false);
    }
  };

  const handleClearCategoryLimit = async () => {
    if (!user || !limitSheetCat) return;
    setSavingLimit(true);
    try {
      await updateCategoryLimit(user.uid, activeMonth, limitSheetCat, null);
      pushToast({
        message: `${strings.budget.categories[limitSheetCat]} limit cleared`,
        tone: 'neutral',
      });
      setLimitSheetCat(null);
    } finally {
      setSavingLimit(false);
    }
  };

  const openStartMonth = async () => {
    if (!user) return;
    const prevMonth = shiftMonth(activeMonth, -1);
    const prevSnap = await getDocs(
      query(
        collection(db, 'users', user.uid, 'months', prevMonth, 'budgetItems'),
        where('ownerId', '==', user.uid),
        limit(100),
      ),
    );
    const prevItems = prevSnap.docs.map((d) => d.data() as BudgetItem);
    const draft = buildNextMonthBudgetDraft({
      ownerId: user.uid,
      fromMonth: prevMonth,
      toMonth: activeMonth,
      previousItems: prevItems,
      openDebts: debts.filter((d) => d.status === 'open' && d.remainingBalance > 0),
      recurringTemplate: profile?.recurringTemplate,
    });
    setCopyDraft(draft);
    setCopySheetOpen(true);
  };

  const handleConfirmNewMonth = async () => {
    if (!user) return;
    setCopying(true);
    try {
      await commitMonthBudgetDraft(user.uid, activeMonth, copyDraft);
      setCopySheetOpen(false);
      pushToast({ message: `Created budget for ${formatMonthLabel(activeMonth)}`, tone: 'success' });
    } finally {
      setCopying(false);
    }
  };

  const handleCreateBudgetItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || tab === 'income' || !itemTitle.trim()) return;
    await saveBudgetItem(user.uid, {
      month: activeMonth,
      category: tab,
      title: itemTitle.trim(),
      plannedAmount: Math.max(0, parseInt(itemPlanned || '0', 10) || 0),
      businessId: tab === 'investments' && itemBizId ? itemBizId : undefined,
      sortOrder: budgetItems.length,
    });
    setItemTitle('');
    setItemPlanned('');
    setNewItemOpen(false);
    pushToast({ message: 'Budget item saved', tone: 'success' });
  };

  const openDetailItem = (item: BudgetItem) => {
    setSelectedItem(item);
    setEditingItem(false);
    setEditItemTitle(item.title);
    setEditItemPlanned(String(item.plannedAmount));
    setEditItemBizId(item.businessId || '');
  };

  const handleSaveSelectedItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selectedItem || !editItemTitle.trim()) return;
    setSavingItem(true);
    try {
      const updated = await saveBudgetItem(user.uid, {
        id: selectedItem.id,
        month: selectedItem.month,
        category: selectedItem.category,
        title: editItemTitle.trim(),
        plannedAmount: Math.max(0, parseInt(editItemPlanned || '0', 10) || 0),
        spentAmount: selectedItem.spentAmount,
        personId: selectedItem.personId,
        businessId: selectedItem.category === 'investments' && editItemBizId ? editItemBizId : undefined,
        debtId: selectedItem.debtId,
        carriedFromMonth: selectedItem.carriedFromMonth,
        sortOrder: selectedItem.sortOrder,
      });
      setSelectedItem(updated);
      setEditingItem(false);
      pushToast({ message: 'Budget item updated', tone: 'success' });
    } finally {
      setSavingItem(false);
    }
  };

  const renderCategoryLimitCard = () => {
    if (tab === 'income' || !activeCategoryStat) return null;
    const { spent, planned, progress } = activeCategoryStat;
    const hasLimit = progress.level !== 'none';

    const cardTone =
      progress.level === 'over'
        ? 'bg-red-50/70 dark:bg-red-950/25 border-red-200 dark:border-red-900/70'
        : progress.level === 'warning'
          ? 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900/70'
          : 'bg-white dark:bg-[#131922] border-slate-200 dark:border-slate-800';

    const barTone =
      progress.level === 'over'
        ? 'bg-red-600'
        : progress.level === 'warning'
          ? 'bg-amber-500'
          : 'bg-[#0D7A5F]';

    return (
      <div className={`rounded-2xl border p-4 transition-colors ${cardTone}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {strings.budget.categories[tab]} limit
            </div>
            {hasLimit ? (
              <div className="mt-0.5 flex items-baseline gap-2 flex-wrap">
                <span className="font-money text-lg font-bold text-slate-900 dark:text-slate-100">
                  {formatMoney(progress.spent, currency)}
                </span>
                <span className="font-money text-xs text-slate-500 dark:text-slate-400">
                  / {formatMoney(progress.limit, currency, { withSymbol: true })}
                </span>
              </div>
            ) : (
              <div className="mt-0.5 flex items-baseline gap-2 flex-wrap">
                <span className="font-money text-lg font-bold text-slate-900 dark:text-slate-100">
                  {formatMoney(spent, currency, { withSymbol: true })}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {planned > 0 ? `· ${formatMoney(planned, currency, { compact: true })} planned` : '· No limit'}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hasLimit && (
              <div className="text-right">
                {progress.level === 'over' ? (
                  <span className="inline-flex items-center gap-1 text-xs font-money font-semibold text-red-700 dark:text-red-400">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    {formatMoney(progress.overBy, currency)} over
                  </span>
                ) : progress.level === 'warning' ? (
                  <span className="inline-flex items-center gap-1 text-xs font-money font-semibold text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    {progress.rawPct >= 100 ? 'At limit' : `${progress.rawPct}% used`}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs font-money font-semibold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    {formatMoney(progress.remaining, currency)} left
                  </span>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={() => openLimitEditor(tab)}
              className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#0D7A5F]" />
              {hasLimit ? 'Edit' : 'Set limit'}
            </button>
          </div>
        </div>

        {hasLimit && (
          <div className="mt-3 space-y-1.5">
            <div className="relative h-2.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barTone}`}
                style={{ width: `${progress.pct}%` }}
              />
              {/* 80% warning threshold marker */}
              <div
                aria-hidden="true"
                className="absolute top-0 bottom-0 left-[80%] w-px bg-slate-400/70 dark:bg-slate-500/70"
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-money text-slate-500 dark:text-slate-400">
              <span>{progress.rawPct}% of limit</span>
              {planned > 0 && planned !== progress.limit ? (
                <span>Planned: {formatMoney(planned, currency, { compact: true })}</span>
              ) : (
                <span>Warn at 80%</span>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderAllLimitsOverview = () => {
    if (!showAllLimits) return null;
    return (
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Category limits · {formatMonthLabel(activeMonth)}
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">Tap to open</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {BUDGET_CATEGORIES.map((cat) => {
            const stat = categoryStats[cat];
            const prog = stat.progress;
            const hasLimit = prog.level !== 'none';
            const barTone =
              prog.level === 'over'
                ? 'bg-red-600'
                : prog.level === 'warning'
                  ? 'bg-amber-500'
                  : 'bg-[#0D7A5F]';

            return (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setTab(cat);
                  setShowAllLimits(false);
                }}
                className="text-left rounded-xl border border-slate-100 dark:border-slate-800 p-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {strings.budget.categories[cat]}
                  </span>
                  {prog.level === 'over' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-money font-semibold text-red-600 dark:text-red-400">
                      <AlertCircle className="w-3.5 h-3.5" />
                      {prog.rawPct}%
                    </span>
                  ) : prog.level === 'warning' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-money font-semibold text-amber-600 dark:text-amber-400">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {prog.rawPct}%
                    </span>
                  ) : hasLimit ? (
                    <span className="text-[11px] font-money font-semibold text-emerald-700 dark:text-emerald-400">
                      {prog.rawPct}%
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-400">No limit</span>
                  )}
                </div>

                {hasLimit ? (
                  <>
                    <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div className={`h-full rounded-full ${barTone}`} style={{ width: `${prog.pct}%` }} />
                    </div>
                    <div className="mt-1.5 text-[11px] font-money text-slate-500 dark:text-slate-400">
                      {formatMoney(prog.spent, currency, { compact: true })} /{' '}
                      {formatMoney(prog.limit, currency, { compact: true })}
                    </div>
                  </>
                ) : (
                  <div className="mt-2 text-[11px] font-money text-slate-500 dark:text-slate-400">
                    Spent {formatMoney(stat.spent, currency, { compact: true })}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderDebtSection = (direction: 'iOwe' | 'theyOwe') => {
    const list = debts.filter((d) => d.direction === direction);
    const today = getDateKey();
    const in3Days = (() => {
      const dt = new Date();
      dt.setDate(dt.getDate() + 3);
      return getDateKey(dt);
    })();
    if (list.length === 0) {
      return (
        <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {direction === 'iOwe' ? 'No debts recorded.' : 'Nobody owes you yet.'}
          </p>
          <button
            type="button"
            onClick={() => openAddSheet({ type: direction === 'iOwe' ? 'debt_borrowed' : 'lent' })}
            className="mt-3 min-h-[44px] px-5 rounded-xl bg-[#0D7A5F] text-white text-sm font-medium"
          >
            {direction === 'iOwe' ? 'Record borrowing' : 'Record loan given'}
          </button>
        </div>
      );
    }

    return (
      <div className="space-y-3">
        {list.map((d: Debt) => {
          const expanded = expandedDebtId === d.id;
          const history = transactions.filter((t) => t.debtId === d.id);
          const pct = d.principalTotal > 0 ? Math.min(100, Math.round((d.paidTotal / d.principalTotal) * 100)) : 100;
          const isOverdue = d.status === 'open' && Boolean(d.dueDate && d.dueDate < today);
          const isDueSoon = d.status === 'open' && !isOverdue && Boolean(d.dueDate && d.dueDate <= in3Days);

          return (
            <div
              key={d.id}
              className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setExpandedDebtId(expanded ? null : d.id)}
                  className="text-left flex-1 min-w-0"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    {d.personId ? (
                      <Link
                        to={`/person/${d.personId}`}
                        onClick={(e) => e.stopPropagation()}
                        className="font-semibold text-sm text-slate-900 dark:text-slate-100 hover:text-[#0D7A5F] hover:underline truncate"
                      >
                        {d.personName}
                      </Link>
                    ) : d.businessId ? (
                      <Link
                        to={`/business/${d.businessId}`}
                        onClick={(e) => e.stopPropagation()}
                        className="font-semibold text-sm text-slate-900 dark:text-slate-100 hover:text-[#0D7A5F] hover:underline truncate"
                      >
                        {d.personName}
                      </Link>
                    ) : (
                      <span className="font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
                        {d.personName}
                      </span>
                    )}
                    {d.carriedFromMonth && (
                      <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        · {strings.budget.carried} ({d.carriedFromMonth})
                      </span>
                    )}
                    {d.dueDate && d.status === 'open' && (
                      <span
                        className={`text-[11px] font-medium ${
                          isOverdue
                            ? 'text-red-600 dark:text-red-400'
                            : isDueSoon
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-500'
                        }`}
                      >
                        · {isOverdue ? `Overdue (${d.dueDate})` : `Due ${d.dueDate}`}
                      </span>
                    )}
                    {expanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                  </div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-money">
                    {formatMoney(d.principalTotal, currency, { compact: true })}, paid{' '}
                    {formatMoney(d.paidTotal, currency, { compact: true })},{' '}
                    <strong
                      className={
                        d.remainingBalance === 0
                          ? 'text-emerald-600'
                          : direction === 'iOwe'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                      }
                    >
                      {d.remainingBalance === 0
                        ? 'Settled'
                        : formatMoney(
                            direction === 'iOwe' ? -d.remainingBalance : d.remainingBalance,
                            currency,
                            { compact: true, signed: true },
                          )}{' '}
                      {d.remainingBalance > 0 ? 'left' : ''}
                    </strong>
                  </div>
                </button>

                <div className={`grid gap-1.5 shrink-0 ${d.status === 'open' ? 'grid-cols-2 min-w-[132px]' : 'grid-cols-1'}`}>
                  {d.status === 'open' && (
                    <button
                      type="button"
                      onClick={() =>
                        openAddSheet({
                          type: direction === 'iOwe' ? 'debt_payment' : 'lent_repayment',
                          personId: d.personId,
                          businessId: d.businessId,
                        })
                      }
                      className="min-h-[36px] px-3 rounded-lg bg-[#0D7A5F] text-white text-xs font-medium"
                    >
                      {direction === 'iOwe' ? 'Pay' : 'Repaid'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      openAddSheet({
                        type: direction === 'iOwe' ? 'debt_borrowed' : 'lent',
                        personId: d.personId,
                      })
                    }
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
                  >
                    +More
                  </button>
                </div>
              </div>

              <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div className="h-full bg-[#0D7A5F]" style={{ width: `${pct}%` }} />
              </div>

              {expanded && (
                <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  {d.status === 'open' && user && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800/70">
                      <label className="flex items-center gap-1.5 text-xs text-slate-500">
                        <span>Due date</span>
                        <input
                          type="date"
                          value={d.dueDate || ''}
                          onChange={async (e) => {
                            await updateDebtMeta(user.uid, d, { dueDate: e.target.value || null });
                            pushToast({ message: e.target.value ? 'Due date updated' : 'Due date cleared', tone: 'neutral' });
                          }}
                          className="min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 text-xs text-slate-700 dark:text-slate-200"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={async () => {
                          await updateDebtMeta(user.uid, d, {
                            settleNow: true,
                            actionLabel: direction === 'iOwe' ? 'Settled' : 'Written off',
                          });
                          pushToast({
                            message: direction === 'iOwe' ? 'Debt marked settled' : 'Receivable written off',
                            tone: 'success',
                          });
                        }}
                        className="min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        {direction === 'iOwe' ? 'Mark settled' : 'Write off'}
                      </button>
                    </div>
                  )}

                  {history.length === 0 ? (
                    <div className="text-xs text-slate-400">No recorded transactions yet.</div>
                  ) : (
                    <div className="space-y-1">
                      {history.map((h) => (
                        <button
                          key={h.id}
                          type="button"
                          onClick={() => openEditTransaction(h)}
                          className="w-full text-left flex items-center justify-between text-xs py-1.5 px-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                        >
                          <span className="text-slate-500">
                            {h.date} · {h.note || strings.add.types[h.type]}
                          </span>
                          <span className="font-money font-medium text-slate-800 dark:text-slate-200">
                            {formatMoney(h.amount, currency)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderIncomeTab = () => {
    const monthIncomes = transactions.filter((t) => t.month === activeMonth && t.type === 'income');
    return (
      <div className="space-y-3">
        {incomeStreams.length === 0 ? (
          <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
            <p className="text-sm text-slate-500">No income streams configured.</p>
          </div>
        ) : (
          incomeStreams.map((stream) => {
            const actual = monthIncomes
              .filter((t) => t.incomeStreamId === stream.id)
              .reduce((acc, t) => acc + t.amount, 0);
            const diff = actual - stream.expectedAmount;
            const pct =
              stream.expectedAmount > 0 ? Math.min(100, Math.round((actual / stream.expectedAmount) * 100)) : 0;
            const sources = incomeSources.filter((s) => s.streamId === stream.id);

            return (
              <div
                key={stream.id}
                className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{stream.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-money mt-0.5">
                      {formatMoney(actual, currency)} of {formatMoney(stream.expectedAmount, currency)}
                    </div>
                  </div>
                  <div
                    className={`text-xs font-money font-semibold ${
                      diff >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {diff >= 0
                      ? `+${formatMoney(diff, currency)}`
                      : `${formatMoney(Math.abs(diff), currency)} short`}
                  </div>
                </div>
                <div className="mt-2.5 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} />
                </div>
                {sources.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                    {sources.map((src) => {
                      const srcActual = monthIncomes
                        .filter((t) => t.incomeSourceId === src.id)
                        .reduce((acc, t) => acc + t.amount, 0);
                      return (
                        <div key={src.id} className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                          <span>{src.name}</span>
                          <span className="font-money">{formatMoney(srcActual, currency)}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Month Switcher & Actions */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="inline-flex items-center gap-1 rounded-xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-1">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => setActiveMonth(shiftMonth(activeMonth, -1))}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="px-3 text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
            {formatMonthLabel(activeMonth)}
          </span>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => setActiveMonth(shiftMonth(activeMonth, 1))}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className={`grid gap-2 flex-1 sm:flex-initial ${tab !== 'income' ? 'grid-cols-3' : 'grid-cols-2'}`}>
          <button
            type="button"
            onClick={() => setShowAllLimits((v) => !v)}
            className={`min-h-[42px] px-3 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
              showAllLimits
                ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-slate-700 dark:text-slate-200'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Limits
            {categoriesWithWarningsCount > 0 && (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
            )}
          </button>
          <button
            type="button"
            onClick={() => void openStartMonth()}
            className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <CalendarPlus className="w-4 h-4 text-[#0D7A5F]" />
            {strings.budget.startNewMonth}
          </button>
          {tab !== 'income' && (
            <button
              type="button"
              onClick={() => setNewItemOpen(true)}
              className="min-h-[42px] px-3.5 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {strings.budget.addItem}
            </button>
          )}
        </div>
      </div>

      {renderAllLimitsOverview()}

      <CompactAiInsights data={data} activeMonth={activeMonth} />

      {/* Category Segmented Tabs (borderless, no visible scrollbar) */}
      <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-1">
        {TABS.map((t) => {
          const stat = t.key !== 'income' ? categoryStats[t.key] : null;
          const level = stat?.progress.level;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 transition-colors ${
                tab === t.key
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                  : 'bg-slate-100/90 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <span>{t.label}</span>
              {level === 'over' && (
                <AlertCircle
                  aria-label="Over limit"
                  className={`w-3.5 h-3.5 ${tab === t.key ? 'text-red-400' : 'text-red-600 dark:text-red-400'}`}
                />
              )}
              {level === 'warning' && (
                <AlertTriangle
                  aria-label="Near limit"
                  className={`w-3.5 h-3.5 ${tab === t.key ? 'text-amber-300' : 'text-amber-500'}`}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Category Limit & Warning Progress Card */}
      {renderCategoryLimitCard()}

      {/* Content by Tab */}
      {tab === 'debts' ? (
        renderDebtSection('iOwe')
      ) : tab === 'receivables' ? (
        renderDebtSection('theyOwe')
      ) : tab === 'income' ? (
        renderIncomeTab()
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            No items in {strings.budget.categories[tab]} for {formatMonthLabel(activeMonth)}.
          </p>
          <div className="mt-4 grid grid-cols-2 gap-2 max-w-xs mx-auto">
            <button
              type="button"
              onClick={() => setNewItemOpen(true)}
              className="min-h-[44px] px-4 rounded-xl bg-[#0D7A5F] text-white text-sm font-medium"
            >
              {strings.budget.addItem}
            </button>
            <button
              type="button"
              onClick={() => void openStartMonth()}
              className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium"
            >
              Copy previous
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {filteredItems.map((item) => {
            const prog = computeBudgetProgress(item.plannedAmount, item.spentAmount, item.status === 'carried');
            const isOver = prog.overBy > 0;
            const isNear = !isOver && prog.pct >= 80 && item.plannedAmount > 0;
            const barColor = isOver ? 'bg-red-600' : isNear ? 'bg-amber-500' : 'bg-[#0D7A5F]';

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => openDetailItem(item)}
                className="w-full text-left p-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {item.title}
                  </span>
                  <div className="text-right shrink-0">
                    {isOver ? (
                      <span className="inline-flex items-center gap-1 text-xs font-money font-semibold text-red-600 dark:text-red-400">
                        <AlertCircle className="w-3.5 h-3.5" />
                        {formatMoney(prog.overBy, currency)} {strings.budget.over}
                      </span>
                    ) : isNear ? (
                      <span className="inline-flex items-center gap-1 text-xs font-money font-semibold text-amber-600 dark:text-amber-400">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        {prog.remaining === 0 ? 'Limit reached' : `${formatMoney(prog.remaining, currency)} ${strings.budget.left}`}
                      </span>
                    ) : (
                      <span className="text-xs font-money font-semibold text-slate-700 dark:text-slate-300">
                        {formatMoney(prog.remaining, currency)} {strings.budget.left}
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <div className="flex-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div className={`h-full transition-all duration-300 ${barColor}`} style={{ width: `${prog.pct}%` }} />
                  </div>
                  <span className="text-[11px] font-money text-slate-500 dark:text-slate-400 shrink-0">
                    {formatMoney(item.spentAmount, currency, { compact: true })} /{' '}
                    {formatMoney(item.plannedAmount, currency, { compact: true })}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {tab === 'necessities' && monthChargesSummary.totalCharged > 0 && (
        <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/50 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <span className="font-semibold text-amber-900 dark:text-amber-200">Item charges</span>
            <span className="text-amber-800/80 dark:text-amber-300/80 ml-1.5 font-money">
              {formatMoney(monthChargesSummary.totalCharged, currency, { withSymbol: true })} ({monthChargesSummary.count})
            </span>
          </div>
          <Link
            to="/reports"
            className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:underline shrink-0"
          >
            Report →
          </Link>
        </div>
      )}

      {/* Set Category Limit Sheet */}
      <BottomSheet
        open={!!limitSheetCat}
        onClose={() => setLimitSheetCat(null)}
        title={limitSheetCat ? `${strings.budget.categories[limitSheetCat]} limit` : 'Category limit'}
      >
        {limitSheetCat && (
          <form onSubmit={handleSaveCategoryLimit} className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-slate-500">
                  Monthly cap ({currency})
                </label>
                {categoryStats[limitSheetCat].planned > 0 && (
                  <button
                    type="button"
                    onClick={() => setLimitInput(String(categoryStats[limitSheetCat].planned))}
                    className="text-xs font-medium text-[#0D7A5F] dark:text-emerald-400"
                  >
                    Use planned ({formatMoney(categoryStats[limitSheetCat].planned, currency, { compact: true })})
                  </button>
                )}
              </div>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                value={limitInput}
                onChange={(e) => setLimitInput(e.target.value)}
                placeholder="150000"
                className="w-full min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-base font-money"
              />
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                Warns at 80% and alerts when spent exceeds this cap.
              </p>
            </div>

            <div className="flex items-center gap-2">
              {categoryLimits[limitSheetCat] !== undefined && (
                <button
                  type="button"
                  disabled={savingLimit}
                  onClick={() => void handleClearCategoryLimit()}
                  className="flex-1 min-h-[46px] px-4 rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 text-sm font-medium"
                >
                  Remove
                </button>
              )}
              <button
                type="submit"
                disabled={savingLimit}
                className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold disabled:opacity-60"
              >
                {savingLimit ? 'Saving...' : 'Save limit'}
              </button>
            </div>
          </form>
        )}
      </BottomSheet>

      {/* Item Detail & Edit Sheet */}
      <BottomSheet
        open={!!selectedItem}
        onClose={() => {
          setSelectedItem(null);
          setEditingItem(false);
        }}
        title={selectedItem?.title || ''}
        footer={
          selectedItem &&
          (editingItem ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEditingItem(false)}
                className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="edit-budget-item-form"
                disabled={savingItem || !editItemTitle.trim()}
                className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold disabled:opacity-50"
              >
                {savingItem ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!user) return;
                  await deleteBudgetItem(user.uid, selectedItem.month, selectedItem.id);
                  setSelectedItem(null);
                  pushToast({ message: 'Budget item deleted (logged)', tone: 'neutral' });
                }}
                aria-label="Delete item"
                className="min-h-[46px] min-w-[46px] shrink-0 flex items-center justify-center rounded-xl border border-red-200 dark:border-red-900 text-red-600"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setEditingItem(true)}
                className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit
              </button>
              <button
                type="button"
                onClick={() => {
                  const bi = selectedItem;
                  setSelectedItem(null);
                  openAddSheet({
                    type: bi.category === 'investments' ? 'business_investment' : 'expense',
                    budgetItemId: bi.id,
                    businessId: bi.businessId,
                  });
                }}
                className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold"
              >
                Add spend
              </button>
            </div>
          ))
        }
      >
        {selectedItem &&
          (editingItem ? (
            <form id="edit-budget-item-form" onSubmit={handleSaveSelectedItem} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Title</label>
                <input
                  type="text"
                  required
                  value={editItemTitle}
                  onChange={(e) => setEditItemTitle(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Planned amount ({currency})</label>
                <input
                  type="number"
                  inputMode="numeric"
                  required
                  value={editItemPlanned}
                  onChange={(e) => setEditItemPlanned(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
                />
              </div>
              {selectedItem.category === 'investments' && businesses.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-500 mb-1">Business</label>
                  <select
                    value={editItemBizId}
                    onChange={(e) => setEditItemBizId(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-3 text-sm"
                  >
                    <option value="">No business</option>
                    {businesses
                      .filter((b) => !b.archived || b.id === editItemBizId)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </form>
          ) : (
            <div className="space-y-3">
              <div className="flex justify-between text-sm">
                <span className="text-slate-500">Planned</span>
                <span className="font-money font-semibold">{formatMoney(selectedItem.plannedAmount, currency, { withSymbol: true })}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-slate-500">Spent</span>
                <span className="font-money font-semibold">{formatMoney(selectedItem.spentAmount, currency, { withSymbol: true })}</span>
              </div>
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1">
                <div className="text-xs font-medium text-slate-500 mb-1">Transactions</div>
                {transactions
                  .filter((t) => t.budgetItemId === selectedItem.id && t.month === selectedItem.month)
                  .map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setSelectedItem(null);
                        openEditTransaction(t);
                      }}
                      className="w-full text-left flex items-center justify-between text-xs py-1.5 px-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <span className="text-slate-600 dark:text-slate-300 truncate">
                        {t.date} · {t.note || strings.add.types[t.type]}
                      </span>
                      <span className="font-money font-semibold shrink-0">{formatMoney(t.amount, currency)}</span>
                    </button>
                  ))}
              </div>
            </div>
          ))}
      </BottomSheet>

      {/* Add Budget Item Sheet */}
      <BottomSheet open={newItemOpen} onClose={() => setNewItemOpen(false)} title="Add budget item">
        <form onSubmit={handleCreateBudgetItem} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Title</label>
            <input
              type="text"
              required
              value={itemTitle}
              onChange={(e) => setItemTitle(e.target.value)}
              placeholder="e.g. Transport"
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Planned amount ({currency})</label>
            <input
              type="number"
              inputMode="numeric"
              required
              value={itemPlanned}
              onChange={(e) => setItemPlanned(e.target.value)}
              placeholder="30000"
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
            />
          </div>
          {tab === 'investments' && businesses.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Business</label>
              <select
                value={itemBizId}
                onChange={(e) => setItemBizId(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-3 text-sm"
              >
                <option value="">Select business</option>
                {businesses
                  .filter((b) => !b.archived)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
              </select>
            </div>
          )}
          <button
            type="submit"
            className="w-full min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold"
          >
            Save item
          </button>
        </form>
      </BottomSheet>

      {/* Start New Month Preview Sheet */}
      <BottomSheet
        open={copySheetOpen}
        onClose={() => setCopySheetOpen(false)}
        title={`Start ${formatMonthLabel(activeMonth)}`}
        footer={
          <button
            type="button"
            disabled={copying}
            onClick={handleConfirmNewMonth}
            className="w-full min-h-[48px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold"
          >
            {copying ? 'Creating...' : `Confirm ${copyDraft.length} items`}
          </button>
        }
      >
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
          Copies recurring items and carries unpaid debts automatically. Adjust amounts before confirming.
        </p>
        <div className="space-y-2 max-h-72 overflow-y-auto">
          {copyDraft.map((item, idx) => (
            <div key={item.id} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-7 text-xs">
                <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{item.title}</div>
                <div className="text-[11px] text-slate-400">
                  {item.category}
                  {item.status === 'carried' ? ' · carried' : ''}
                </div>
              </div>
              <input
                type="number"
                inputMode="numeric"
                value={item.plannedAmount}
                onChange={(e) => {
                  const next = [...copyDraft];
                  next[idx] = { ...next[idx], plannedAmount: Math.max(0, parseInt(e.target.value || '0', 10) || 0) };
                  setCopyDraft(next);
                }}
                className="col-span-4 min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 text-xs font-money text-right"
              />
              <button
                type="button"
                onClick={() => setCopyDraft(copyDraft.filter((_, i) => i !== idx))}
                className="col-span-1 min-h-[38px] flex items-center justify-center text-slate-400 hover:text-red-500"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </BottomSheet>
    </div>
  );
};
