import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Globe,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  SkipForward,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import {
  computeBudgetProgress,
  computeCategoryLimitProgress,
  computeMonthIncomeBreakdown,
  computeTransactionChargesSummary,
  formatMoney,
  formatMonthLabel,
  getDateKey,
  getMonthKey,
  getTransactionBaseAndBonus,
  getUpcomingRecurringReminders,
  isEarnedIncomeTransaction,
  parseDecimalInput,
  sanitizeDecimalInput,
  shiftMonth,
  truncateTo2Decimals,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type {
  BudgetCategory,
  BudgetItem,
  CurrencyCode,
  Debt,
  ExpectedIncomeEvent,
  RecurringFrequency,
  RecurringTransaction,
  TransactionType,
} from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { CompactAiInsights } from '../components/CompactAiInsights';
import { FxRatesSheet } from '../components/FxRatesSheet';
import { SavingsGoalTracker } from '../components/SavingsGoalTracker';
import { useMaliUser } from '../hooks/useMaliUser';
import { db } from '../lib/firebase';
import { useDisplayFx } from '../lib/fxRates';
import {
  createSalaryReceivable,
  markExpectedIncomeDelayed,
  markExpectedIncomeNeverComing,
  updateDebtMeta,
} from '../lib/maliData';
import { useBudgetStore } from '../store/budgetStore';
import { useUiStore } from '../store/uiStore';

type TabKey = BudgetCategory | 'income' | 'recurring';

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
  { key: 'recurring', label: 'Scheduled' },
];

const SCHEDULE_FREQUENCIES: Array<{ value: RecurringFrequency; label: string }> = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'biweekly', label: 'Every 2 weeks' },
  { value: 'yearly', label: 'Yearly' },
];

const REMINDER_LEAD_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'On due date' },
  { value: 1, label: '1 day before' },
  { value: 2, label: '2 days before' },
  { value: 3, label: '3 days before' },
  { value: 7, label: '1 week before' },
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
    expectedIncomeEvents,
    businesses,
    accounts,
    people,
    tasks,
    savingsGoals,
    recurringTransactions,
  } = data;
  const activeMonth = useUiStore((s) => s.activeMonth);
  const setActiveMonth = useUiStore((s) => s.setActiveMonth);
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const pushToast = useUiStore((s) => s.pushToast);

  const creatingBudgetItem = useBudgetStore((s) => s.creatingBudgetItem);
  const savingBudgetItem = useBudgetStore((s) => s.savingBudgetItem);
  const deletingBudgetItemId = useBudgetStore((s) => s.deletingBudgetItemId);
  const savingCategoryLimit = useBudgetStore((s) => s.savingCategoryLimit);
  const loadingMonthDraft = useBudgetStore((s) => s.loadingMonthDraft);
  const confirmingMonthDraft = useBudgetStore((s) => s.confirmingMonthDraft);
  const savingSchedule = useBudgetStore((s) => s.savingSchedule);
  const busyRecurringId = useBudgetStore((s) => s.busyRecurringId);
  const busyRecurringAction = useBudgetStore((s) => s.busyRecurringAction);

  const createBudgetItem = useBudgetStore((s) => s.createBudgetItem);
  const updateBudgetItem = useBudgetStore((s) => s.updateBudgetItem);
  const removeBudgetItem = useBudgetStore((s) => s.removeBudgetItem);
  const setCategoryLimit = useBudgetStore((s) => s.setCategoryLimit);
  const prepareMonthDraft = useBudgetStore((s) => s.prepareMonthDraft);
  const confirmMonthDraft = useBudgetStore((s) => s.confirmMonthDraft);
  const saveSchedule = useBudgetStore((s) => s.saveSchedule);
  const deleteSchedule = useBudgetStore((s) => s.deleteSchedule);
  const postScheduleNow = useBudgetStore((s) => s.postScheduleNow);
  const skipScheduleNext = useBudgetStore((s) => s.skipScheduleNext);
  const toggleScheduleActive = useBudgetStore((s) => s.toggleScheduleActive);
  const toggleScheduleAutoPost = useBudgetStore((s) => s.toggleScheduleAutoPost);

  const currency = (profile?.currency || 'RWF') as CurrencyCode;
  const displayFx = useDisplayFx(currency, accounts, transactions);
  const [fxSheetOpen, setFxSheetOpen] = useState(false);
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived), [accounts]);
  const activeCurrencies = useMemo(
    () =>
      Array.from(
        new Set<CurrencyCode>([
          'RWF',
          ...activeAccounts.map((a) => (a.currency || 'RWF') as CurrencyCode),
          ...transactions.map((t) => displayFx.getTxCurrency(t)),
        ]),
      ).filter((c) => c !== currency),
    [activeAccounts, transactions, displayFx, currency],
  );
  const displayTransactions = useMemo(
    () => transactions.map((tx) => displayFx.convertTx(tx)),
    [transactions, displayFx],
  );

  const [searchParams, setSearchParams] = useSearchParams();
  const paramTab = searchParams.get('tab') as TabKey | null;
  const [tab, setTab] = useState<TabKey>(() => {
    if (paramTab && TABS.some((t) => t.key === paramTab)) return paramTab;
    return 'necessities';
  });

  useEffect(() => {
    if (paramTab && TABS.some((t) => t.key === paramTab)) {
      setTab(paramTab);
    }
  }, [paramTab]);
  const [selectedItem, setSelectedItem] = useState<BudgetItem | null>(null);
  const [editingItem, setEditingItem] = useState(false);
  const [editItemTitle, setEditItemTitle] = useState('');
  const [editItemPlanned, setEditItemPlanned] = useState('');
  const [editItemBizId, setEditItemBizId] = useState('');

  useEffect(() => {
    if (!selectedItem || editingItem) return;
    const live = budgetItems.find((b) => b.id === selectedItem.id && b.month === selectedItem.month);
    if (live) {
      if (live !== selectedItem) setSelectedItem(live);
    } else if (budgetItems.length > 0 && selectedItem.month === activeMonth) {
      setSelectedItem(null);
    }
  }, [budgetItems, selectedItem, editingItem, activeMonth]);
  const [expandedDebtId, setExpandedDebtId] = useState<string | null>(null);
  const [busyDebtId, setBusyDebtId] = useState<string | null>(null);
  const [showAllLimits, setShowAllLimits] = useState(false);

  const [newItemOpen, setNewItemOpen] = useState(false);
  const [itemTitle, setItemTitle] = useState('');
  const [itemPlanned, setItemPlanned] = useState('');
  const [itemBizId, setItemBizId] = useState('');

  const [limitSheetCat, setLimitSheetCat] = useState<BudgetCategory | null>(null);
  const [limitInput, setLimitInput] = useState('');
  const [limitAction, setLimitAction] = useState<'save' | 'clear' | null>(null);

  const [copySheetOpen, setCopySheetOpen] = useState(false);
  const [copyDraft, setCopyDraft] = useState<Array<Omit<BudgetItem, 'createdAt' | 'updatedAt'>>>([]);

  // Unpaid salary receivable & delay state
  const [salarySheetOpen, setSalarySheetOpen] = useState(false);
  const [salCompanyName, setSalCompanyName] = useState('');
  const [salAmountStr, setSalAmountStr] = useState('');
  const [salStreamId, setSalStreamId] = useState('');
  const [salSourceId, setSalSourceId] = useState('');
  const [salDueDate, setSalDueDate] = useState(getDateKey());
  const [salDelayStatus, setSalDelayStatus] = useState<'delayed' | 'on_track'>('delayed');
  const [salReason, setSalReason] = useState('');
  const [salNote, setSalNote] = useState('');
  const [savingSalary, setSavingSalary] = useState(false);

  const [delayDebtTarget, setDelayDebtTarget] = useState<Debt | null>(null);
  const [delayDebtDate, setDelayDebtDate] = useState('');
  const [delayDebtReason, setDelayDebtReason] = useState('');
  const [savingDelayDebt, setSavingDelayDebt] = useState(false);

  const [delayEventTarget, setDelayEventTarget] = useState<ExpectedIncomeEvent | null>(null);
  const [delayEventDate, setDelayEventDate] = useState('');
  const [delayEventReason, setDelayEventReason] = useState('');
  const [delayEventSourceId, setDelayEventSourceId] = useState('');
  const [delayEventTrackOwed, setDelayEventTrackOwed] = useState(true);
  const [savingEventAction, setSavingEventAction] = useState(false);
  const [busyEventId, setBusyEventId] = useState<string | null>(null);

  // Scheduled recurring transactions state
  const [freqFilter, setFreqFilter] = useState<'all' | RecurringFrequency>('all');
  const [scheduleSheetOpen, setScheduleSheetOpen] = useState(false);
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
  const [schedTitle, setSchedTitle] = useState('');
  const [schedType, setSchedType] = useState<TransactionType>('expense');
  const [schedAmount, setSchedAmount] = useState('');
  const [schedCharge, setSchedCharge] = useState('');
  const [schedFreq, setSchedFreq] = useState<RecurringFrequency>('monthly');
  const [schedNextDueDate, setSchedNextDueDate] = useState(getDateKey());
  const [schedReminderDays, setSchedReminderDays] = useState<number>(2);
  const [schedAutoPost, setSchedAutoPost] = useState(true);
  const [schedAccountId, setSchedAccountId] = useState('');
  const [schedToAccountId, setSchedToAccountId] = useState('');
  const [schedBudgetItemId, setSchedBudgetItemId] = useState('');
  const [schedPersonId, setSchedPersonId] = useState('');
  const [schedBusinessId, setSchedBusinessId] = useState('');
  const [schedNote, setSchedNote] = useState('');

  const filteredItems = useMemo(
    () => budgetItems.filter((b) => b.category === tab),
    [budgetItems, tab],
  );

  const categoryLimits = activeMonthDoc?.categoryLimits ?? {};

  const categoryStats = useMemo(() => {
    const monthTxs = displayTransactions.filter((t) => t.month === activeMonth);

    return BUDGET_CATEGORIES.reduce(
      (acc, cat) => {
        const items = budgetItems.filter((b) => b.category === cat);
        const rawPlanned = truncateTo2Decimals(
          items.reduce((sum, i) => sum + i.plannedAmount, 0),
        );
        const itemsSpent = truncateTo2Decimals(
          items.reduce((sum, i) => sum + displayFx.convertValue(i.spentAmount, 'RWF'), 0),
        );
        const itemsPlanned = truncateTo2Decimals(
          items.reduce((sum, i) => sum + displayFx.convertValue(i.plannedAmount, 'RWF'), 0),
        );

        let spent = itemsSpent;
        if (cat === 'debts') {
          const txPaid = truncateTo2Decimals(
            monthTxs
              .filter((t) => t.type === 'debt_payment')
              .reduce((sum, t) => sum + t.amount, 0),
          );
          spent = Math.max(itemsSpent, txPaid);
        } else if (cat === 'receivables') {
          const txLent = truncateTo2Decimals(
            monthTxs
              .filter((t) => t.type === 'lent')
              .reduce((sum, t) => sum + t.amount, 0),
          );
          spent = Math.max(itemsSpent, txLent);
        }

        const rawLimit = categoryLimits[cat];
        const limitAmount =
          rawLimit !== undefined ? displayFx.convertValue(rawLimit, 'RWF') : undefined;
        const progress = computeCategoryLimitProgress(spent, limitAmount);

        acc[cat] = {
          spent,
          planned: itemsPlanned,
          rawPlanned,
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
          rawPlanned: number;
          limit: number;
          progress: ReturnType<typeof computeCategoryLimitProgress>;
        }
      >,
    );
  }, [activeMonth, budgetItems, categoryLimits, displayTransactions, displayFx]);

  const activeCategoryStat = tab !== 'income' && tab !== 'recurring' ? categoryStats[tab] : null;
  const categoriesWithWarningsCount = useMemo(
    () =>
      BUDGET_CATEGORIES.filter((cat) => {
        const lvl = categoryStats[cat].progress.level;
        return lvl === 'warning' || lvl === 'over';
      }).length,
    [categoryStats],
  );

  const upcomingReminders = useMemo(
    () => getUpcomingRecurringReminders(recurringTransactions, getDateKey(), 2),
    [recurringTransactions],
  );
  const urgentRecurringCount = useMemo(
    () => upcomingReminders.filter((r) => r.urgency === 'overdue' || r.urgency === 'due_today').length,
    [upcomingReminders],
  );
  const filteredRecurring = useMemo(
    () =>
      [...recurringTransactions]
        .filter((r) => (freqFilter === 'all' ? true : r.frequency === freqFilter))
        .sort((a, b) => Number(b.active) - Number(a.active) || a.nextDueDate.localeCompare(b.nextDueDate)),
    [recurringTransactions, freqFilter],
  );

  const monthChargesSummary = useMemo(
    () =>
      computeTransactionChargesSummary(
        displayTransactions.filter((t) => t.month === activeMonth),
        displayTransactions,
      ),
    [displayTransactions, activeMonth],
  );

  const resetScheduleForm = () => {
    const firstAcc = activeAccounts[0] || accounts[0];
    const secondAcc = activeAccounts.find((a) => a.id !== firstAcc?.id) || activeAccounts[1] || firstAcc;
    setEditingScheduleId(null);
    setSchedTitle('');
    setSchedType('expense');
    setSchedAmount('');
    setSchedCharge('');
    setSchedFreq('monthly');
    setSchedNextDueDate(getDateKey());
    setSchedReminderDays(2);
    setSchedAutoPost(true);
    setSchedAccountId(firstAcc?.id || '');
    setSchedToAccountId(secondAcc?.id || firstAcc?.id || '');
    setSchedBudgetItemId('');
    setSchedPersonId('');
    setSchedBusinessId('');
    setSchedNote('');
  };

  const openNewScheduleSheet = (presetFreq: RecurringFrequency = 'monthly') => {
    resetScheduleForm();
    setSchedFreq(presetFreq);
    setScheduleSheetOpen(true);
  };

  const openEditScheduleSheet = (rec: RecurringTransaction) => {
    setEditingScheduleId(rec.id);
    setSchedTitle(rec.title);
    setSchedType(rec.type);
    setSchedAmount(String(rec.amount));
    setSchedCharge(rec.chargeAmount ? String(rec.chargeAmount) : '');
    setSchedFreq(rec.frequency);
    setSchedNextDueDate(rec.nextDueDate);
    setSchedReminderDays(rec.reminderDaysBefore ?? 2);
    setSchedAutoPost(rec.autoPost);
    setSchedAccountId(rec.accountId || activeAccounts[0]?.id || '');
    setSchedToAccountId(rec.toAccountId || activeAccounts[1]?.id || activeAccounts[0]?.id || '');
    setSchedBudgetItemId(rec.budgetItemId || '');
    setSchedPersonId(rec.personId || '');
    setSchedBusinessId(rec.businessId || '');
    setSchedNote(rec.note || '');
    setScheduleSheetOpen(true);
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !schedTitle.trim() || !schedAccountId) return;
    const amt = parseDecimalInput(schedAmount);
    if (amt <= 0) return;
    const chg = parseDecimalInput(schedCharge);
    const existing = editingScheduleId
      ? recurringTransactions.find((r) => r.id === editingScheduleId)
      : undefined;

    try {
      await saveSchedule(user.uid, {
        id: editingScheduleId || undefined,
        title: schedTitle.trim(),
        type: schedType,
        amount: amt,
        accountId: schedAccountId,
        toAccountId: schedType === 'transfer' ? schedToAccountId : undefined,
        budgetItemId:
          schedType === 'expense' || schedType === 'business_investment'
            ? schedBudgetItemId || undefined
            : undefined,
        personId:
          schedType === 'debt_borrowed' ||
          schedType === 'debt_payment' ||
          schedType === 'lent' ||
          schedType === 'lent_repayment'
            ? schedPersonId || undefined
            : undefined,
        businessId:
          schedType === 'business_investment' || schedType === 'business_draw'
            ? schedBusinessId || undefined
            : undefined,
        note: schedNote.trim() || undefined,
        chargeAmount: chg > 0 ? chg : undefined,
        frequency: schedFreq,
        nextDueDate: schedNextDueDate,
        reminderDaysBefore: schedReminderDays,
        autoPost: schedAutoPost,
        active: existing ? existing.active : true,
      });
      const savedLabel = schedTitle.trim();
      const isEdit = Boolean(editingScheduleId);
      resetScheduleForm();
      setScheduleSheetOpen(false);
      pushToast({
        message: isEdit ? `Updated schedule: ${savedLabel}` : `Scheduled ${savedLabel} (${schedFreq})`,
        tone: 'success',
      });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not save schedule',
        tone: 'error',
      });
    }
  };

  const openLimitEditor = (cat: BudgetCategory) => {
    const existing = categoryLimits[cat];
    const rawPlanned = categoryStats[cat].rawPlanned;
    setLimitSheetCat(cat);
    setLimitInput(existing ? String(existing) : rawPlanned > 0 ? String(rawPlanned) : '');
  };

  const handleSaveCategoryLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !limitSheetCat) return;
    const cat = limitSheetCat;
    const parsed = parseDecimalInput(limitInput);
    setLimitAction('save');
    try {
      await setCategoryLimit(
        user.uid,
        activeMonth,
        cat,
        parsed > 0 ? parsed : null,
      );
      pushToast({
        message:
          parsed > 0
            ? `${strings.budget.categories[cat]} limit saved`
            : `${strings.budget.categories[cat]} limit cleared`,
        tone: 'success',
      });
      setLimitInput('');
      setLimitSheetCat(null);
    } finally {
      setLimitAction(null);
    }
  };

  const handleClearCategoryLimit = async () => {
    if (!user || !limitSheetCat) return;
    const cat = limitSheetCat;
    setLimitAction('clear');
    try {
      await setCategoryLimit(user.uid, activeMonth, cat, null);
      pushToast({
        message: `${strings.budget.categories[cat]} limit cleared`,
        tone: 'neutral',
      });
      setLimitInput('');
      setLimitSheetCat(null);
    } finally {
      setLimitAction(null);
    }
  };

  const openStartMonth = async () => {
    if (!user) return;
    try {
      const prevMonth = shiftMonth(activeMonth, -1);
      const prevSnap = await getDocs(
        query(
          collection(db, 'users', user.uid, 'months', prevMonth, 'budgetItems'),
          where('ownerId', '==', user.uid),
          limit(100),
        ),
      );
      const prevItems = prevSnap.docs.map((d) => d.data() as BudgetItem);
      const draft = prepareMonthDraft({
        ownerId: user.uid,
        fromMonth: prevMonth,
        toMonth: activeMonth,
        previousItems: prevItems,
        openDebts: debts.filter((d) => d.status === 'open' && d.remainingBalance > 0),
        recurringTemplate: profile?.recurringTemplate,
      });
      setCopyDraft(draft);
      setCopySheetOpen(true);
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not prepare month draft',
        tone: 'error',
      });
    }
  };

  const handleConfirmNewMonth = async () => {
    if (!user) return;
    try {
      await confirmMonthDraft(user.uid, activeMonth, copyDraft);
      setCopyDraft([]);
      setCopySheetOpen(false);
      pushToast({ message: `Created budget for ${formatMonthLabel(activeMonth)}`, tone: 'success' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not create month budget',
        tone: 'error',
      });
    }
  };

  const handleCreateBudgetItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || tab === 'income' || tab === 'recurring' || !itemTitle.trim()) return;
    try {
      await createBudgetItem(user.uid, {
        month: activeMonth,
        category: tab,
        title: itemTitle.trim(),
        plannedAmount: parseDecimalInput(itemPlanned),
        businessId: tab === 'investments' && itemBizId ? itemBizId : undefined,
        sortOrder: budgetItems.length,
      });
      setItemTitle('');
      setItemPlanned('');
      setItemBizId('');
      setNewItemOpen(false);
      pushToast({ message: 'Budget item saved', tone: 'success' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not save budget item',
        tone: 'error',
      });
    }
  };

  const resetSalaryForm = () => {
    setSalCompanyName('');
    setSalAmountStr('');
    setSalStreamId(incomeStreams[0]?.id || '');
    setSalSourceId('');
    setSalDueDate(getDateKey());
    setSalDelayStatus('delayed');
    setSalReason('');
    setSalNote('');
  };

  const openSalarySheet = (preset?: { personName?: string; streamId?: string; sourceId?: string }) => {
    const defaultStreamId = preset?.streamId || incomeStreams[0]?.id || '';
    const matchingSources = incomeSources.filter((s) => s.streamId === defaultStreamId);
    const defaultSourceId = preset?.sourceId || matchingSources[0]?.id || '';
    const src = incomeSources.find((s) => s.id === defaultSourceId);
    const stream = incomeStreams.find((s) => s.id === defaultStreamId);
    setSalStreamId(defaultStreamId);
    setSalSourceId(defaultSourceId);
    setSalCompanyName(preset?.personName || src?.name || stream?.name || '');
    const suggestedAmt = src?.expectedAmount || stream?.expectedAmount || 0;
    setSalAmountStr(suggestedAmt > 0 ? String(suggestedAmt) : '');
    setSalDueDate(getDateKey());
    setSalDelayStatus('delayed');
    setSalReason('');
    setSalNote('');
    setSalarySheetOpen(true);
  };

  const handleSaveSalaryReceivable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const amt = parseDecimalInput(salAmountStr);
    if (amt <= 0) {
      pushToast({ message: 'Enter an unpaid salary amount greater than 0', tone: 'error' });
      return;
    }
    const src = salSourceId ? incomeSources.find((s) => s.id === salSourceId) : undefined;
    const stream = salStreamId ? incomeStreams.find((s) => s.id === salStreamId) : undefined;
    const companyName = salCompanyName.trim() || src?.name || stream?.name || 'Salary owed';

    setSavingSalary(true);
    try {
      await createSalaryReceivable(user.uid, {
        personName: companyName,
        amount: amt,
        incomeStreamId: salStreamId || undefined,
        incomeSourceId: salSourceId || undefined,
        businessId: src?.businessId,
        dueDate: salDueDate || undefined,
        delayStatus: salDelayStatus,
        delayReason: salReason.trim() || undefined,
        note: salNote.trim() || undefined,
        month: activeMonth,
      });
      resetSalaryForm();
      setSalarySheetOpen(false);
      pushToast({ message: `Added unpaid salary from ${companyName}`, tone: 'success' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not add unpaid salary',
        tone: 'error',
      });
    } finally {
      setSavingSalary(false);
    }
  };

  const handleSaveDelayDebt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !delayDebtTarget) return;
    setSavingDelayDebt(true);
    try {
      await updateDebtMeta(user.uid, delayDebtTarget, {
        dueDate: delayDebtDate || null,
        delayStatus: 'delayed',
        delayReason: delayDebtReason.trim() || null,
      });
      setDelayDebtTarget(null);
      setDelayDebtDate('');
      setDelayDebtReason('');
      pushToast({ message: 'Delay note saved — expected to arrive', tone: 'success' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Failed to update delay status',
        tone: 'error',
      });
    } finally {
      setSavingDelayDebt(false);
    }
  };

  const handleSaveDelayEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !delayEventTarget) return;
    setSavingEventAction(true);
    try {
      const src = delayEventSourceId ? incomeSources.find((s) => s.id === delayEventSourceId) : undefined;
      await markExpectedIncomeDelayed(user.uid, delayEventTarget, {
        expectedArrivalDate: delayEventDate || undefined,
        delayReason: delayEventReason.trim() || undefined,
        sourceId: delayEventSourceId || undefined,
        trackInOwed: delayEventTrackOwed,
        personName: src?.name || delayEventTarget.streamName,
        businessId: src?.businessId,
      });
      setDelayEventTarget(null);
      setDelayEventDate('');
      setDelayEventReason('');
      setDelayEventSourceId('');
      pushToast({
        message: delayEventTrackOwed
          ? 'Marked delayed and added to Owed to me'
          : 'Marked delayed (will come)',
        tone: 'neutral',
      });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Failed to mark delayed',
        tone: 'error',
      });
    } finally {
      setSavingEventAction(false);
    }
  };

  const openDetailItem = (item: BudgetItem) => {
    setSelectedItem(item);
    setEditingItem(false);
    setEditItemTitle(item.title);
    setEditItemPlanned(String(item.plannedAmount));
    setEditItemBizId(item.businessId || '');
  };

  const submitSelectedItem = async () => {
    if (!user || !selectedItem || savingBudgetItem) return;
    const cleanTitle = editItemTitle.trim();
    if (!cleanTitle) {
      pushToast({ message: 'Enter a title for this budget item', tone: 'error' });
      return;
    }
    try {
      const updated = await updateBudgetItem(user.uid, {
        id: selectedItem.id,
        month: selectedItem.month,
        category: selectedItem.category,
        title: cleanTitle,
        plannedAmount: parseDecimalInput(editItemPlanned),
        spentAmount: selectedItem.spentAmount ?? 0,
        personId: selectedItem.personId,
        businessId:
          selectedItem.category === 'investments'
            ? editItemBizId || undefined
            : selectedItem.businessId,
        debtId: selectedItem.debtId,
        savingsGoalId: selectedItem.savingsGoalId,
        status: selectedItem.status === 'carried' ? 'carried' : undefined,
        carriedFromMonth: selectedItem.carriedFromMonth,
        sortOrder: selectedItem.sortOrder,
      });
      setSelectedItem(updated);
      setEditItemTitle(updated.title);
      setEditItemPlanned(String(updated.plannedAmount));
      setEditItemBizId(updated.businessId || '');
      setEditingItem(false);
      pushToast({ message: 'Budget item updated', tone: 'success' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not update budget item',
        tone: 'error',
      });
    }
  };

  const handleSaveSelectedItem = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitSelectedItem();
  };

  const renderCategoryLimitCard = () => {
    if (tab === 'income' || tab === 'recurring' || !activeCategoryStat) return null;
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

    const topActions =
      direction === 'theyOwe' ? (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => openSalarySheet()}
            className="min-h-[42px] px-3 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Unpaid salary
          </button>
          <button
            type="button"
            onClick={() => openAddSheet({ type: 'lent' })}
            className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-slate-800 dark:text-slate-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Loan given
          </button>
        </div>
      ) : null;

    if (list.length === 0) {
      return (
        <div className="space-y-3">
          {topActions}
          <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {direction === 'iOwe' ? 'No debts recorded.' : 'Nobody owes you yet.'}
            </p>
            {direction === 'iOwe' && (
              <button
                type="button"
                onClick={() => openAddSheet({ type: 'debt_borrowed' })}
                className="mt-3 min-h-[44px] px-5 rounded-xl bg-[#0D7A5F] text-white text-sm font-medium"
              >
                Record borrowing
              </button>
            )}
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-3">
        {topActions}
        {list.map((d: Debt) => {
          const expanded = expandedDebtId === d.id;
          const history = transactions.filter((t) => t.debtId === d.id);
          const pct = d.principalTotal > 0 ? Math.min(100, truncateTo2Decimals((d.paidTotal / d.principalTotal) * 100)) : 100;
          const isOverdue = d.status === 'open' && Boolean(d.dueDate && d.dueDate < today);
          const isDueSoon = d.status === 'open' && !isOverdue && Boolean(d.dueDate && d.dueDate <= in3Days);
          const linkedStream = d.incomeStreamId ? incomeStreams.find((s) => s.id === d.incomeStreamId) : undefined;
          const linkedSource = d.incomeSourceId ? incomeSources.find((s) => s.id === d.incomeSourceId) : undefined;
          const isSalary = d.kind === 'salary' || Boolean(d.incomeStreamId || d.incomeSourceId);

          return (
            <div
              key={d.id}
              className={`rounded-2xl bg-white dark:bg-[#131922] border p-4 ${
                d.status === 'uncollectible'
                  ? 'border-slate-200/80 dark:border-slate-800/80 opacity-85'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setExpandedDebtId(expanded ? null : d.id)}
                  className="text-left flex-1 min-w-0"
                >
                  <div className="flex items-center gap-1.5 flex-wrap">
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
                    {isSalary && (
                      <span className="text-[11px] font-medium text-[#0D7A5F] dark:text-emerald-400">
                        · Salary{linkedSource ? ` (${linkedSource.name})` : linkedStream ? ` (${linkedStream.name})` : ''}
                      </span>
                    )}
                    {d.status === 'open' && d.delayStatus === 'delayed' && (
                      <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        · Delayed
                      </span>
                    )}
                    {d.status === 'uncollectible' && (
                      <span className="text-[11px] font-medium text-red-600 dark:text-red-400">
                        · Will never come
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
                        · {isOverdue ? `Overdue (${d.dueDate})` : `Expected ${d.dueDate}`}
                      </span>
                    )}
                    {expanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                  </div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-money">
                    {displayFx.format(d.principalTotal, 'RWF', { compact: true })}, paid{' '}
                    {displayFx.format(d.paidTotal, 'RWF', { compact: true })},{' '}
                    <strong
                      className={
                        d.status === 'uncollectible'
                          ? 'text-red-600 dark:text-red-400'
                          : d.remainingBalance === 0
                            ? 'text-emerald-600'
                            : direction === 'iOwe'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                      }
                    >
                      {d.status === 'uncollectible'
                        ? 'Will never come'
                        : d.remainingBalance === 0
                          ? 'Settled'
                          : displayFx.format(
                              direction === 'iOwe' ? -d.remainingBalance : d.remainingBalance,
                              'RWF',
                              { compact: true, signed: true },
                            )}{' '}
                      {d.status === 'open' && d.remainingBalance > 0 ? 'left' : ''}
                    </strong>
                  </div>
                  {(d.delayReason || d.note) && (
                    <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {d.delayReason || d.note}
                    </div>
                  )}
                </button>

                <div className={`grid gap-1.5 shrink-0 ${d.status === 'open' ? 'grid-cols-2 min-w-[132px]' : 'grid-cols-1'}`}>
                  {d.status === 'open' && (
                    <button
                      type="button"
                      onClick={() => {
                        const rwfAcc =
                          activeAccounts.find((a) => (a.currency || 'RWF') === 'RWF') || activeAccounts[0];
                        openAddSheet({
                          type: direction === 'iOwe' ? 'debt_payment' : 'lent_repayment',
                          accountId: rwfAcc?.id,
                          personId: d.personId,
                          debtId: d.id,
                          businessId: d.businessId,
                          incomeStreamId: d.incomeStreamId,
                          incomeSourceId: d.incomeSourceId,
                          amount:
                            (rwfAcc?.currency || 'RWF') === 'RWF'
                              ? d.remainingBalance
                              : displayFx.convertValue(d.remainingBalance, 'RWF'),
                        });
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-[#0D7A5F] text-white text-xs font-medium"
                    >
                      {direction === 'iOwe' ? 'Pay' : 'Repaid'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (direction === 'theyOwe' && isSalary) {
                        openSalarySheet({
                          personName: d.personName,
                          streamId: d.incomeStreamId,
                          sourceId: d.incomeSourceId,
                        });
                      } else {
                        openAddSheet({
                          type: direction === 'iOwe' ? 'debt_borrowed' : 'lent',
                          personId: d.personId,
                          debtId: d.id,
                          businessId: d.businessId,
                        });
                      }
                    }}
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
                  >
                    +More
                  </button>
                </div>
              </div>

              <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full ${d.status === 'uncollectible' ? 'bg-slate-400 dark:bg-slate-600' : 'bg-[#0D7A5F]'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>

              {expanded && (
                <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  {d.status === 'open' && user && (
                    <div className="space-y-2 pb-2 border-b border-slate-100 dark:border-slate-800/70">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-1.5 text-xs text-slate-500">
                          <span>Due / Expected</span>
                          <input
                            type="date"
                            disabled={busyDebtId === d.id}
                            value={d.dueDate || ''}
                            onChange={async (e) => {
                              const nextVal = e.target.value || null;
                              setBusyDebtId(d.id);
                              try {
                                await updateDebtMeta(user.uid, d, { dueDate: nextVal });
                                pushToast({ message: nextVal ? 'Due date updated' : 'Due date cleared', tone: 'neutral' });
                              } finally {
                                setBusyDebtId(null);
                              }
                            }}
                            className="min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 text-xs text-slate-700 dark:text-slate-200 disabled:opacity-50"
                          />
                        </label>
                        <button
                          type="button"
                          disabled={busyDebtId === d.id}
                          onClick={async () => {
                            setBusyDebtId(d.id);
                            try {
                              await updateDebtMeta(user.uid, d, {
                                settleNow: true,
                                actionLabel: direction === 'iOwe' ? 'Settled' : 'Written off',
                              });
                              pushToast({
                                message: direction === 'iOwe' ? 'Debt marked settled' : 'Receivable written off',
                                tone: 'success',
                              });
                            } finally {
                              setBusyDebtId(null);
                            }
                          }}
                          className="min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {busyDebtId === d.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {busyDebtId === d.id
                            ? 'Updating...'
                            : direction === 'iOwe'
                              ? 'Mark settled'
                              : 'Write off'}
                        </button>
                      </div>

                      {direction === 'theyOwe' && (
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={busyDebtId === d.id}
                            onClick={() => {
                              setDelayDebtTarget(d);
                              setDelayDebtDate(d.dueDate || getDateKey());
                              setDelayDebtReason(d.delayReason || '');
                            }}
                            className="min-h-[36px] px-3 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 text-amber-800 dark:text-amber-300 text-xs font-medium disabled:opacity-50"
                          >
                            Delay (will come)
                          </button>
                          <button
                            type="button"
                            disabled={busyDebtId === d.id}
                            onClick={async () => {
                              setBusyDebtId(d.id);
                              try {
                                await updateDebtMeta(user.uid, d, {
                                  markUncollectible: true,
                                  delayReason: d.delayReason || 'Marked as will never come',
                                });
                                pushToast({ message: 'Marked as will never come', tone: 'neutral' });
                              } finally {
                                setBusyDebtId(null);
                              }
                            }}
                            className="min-h-[36px] px-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/60 dark:bg-red-950/20 text-red-700 dark:text-red-400 text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                          >
                            {busyDebtId === d.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            Will never come
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {d.status === 'uncollectible' && user && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800/70">
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        Excluded from active totals · {d.delayReason || 'Will never come'}
                      </span>
                      <button
                        type="button"
                        disabled={busyDebtId === d.id}
                        onClick={async () => {
                          setBusyDebtId(d.id);
                          try {
                            await updateDebtMeta(user.uid, d, {
                              reopen: true,
                              delayStatus: 'delayed',
                            });
                            pushToast({ message: 'Reopened as delayed receivable', tone: 'success' });
                          } finally {
                            setBusyDebtId(null);
                          }
                        }}
                        className="min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {busyDebtId === d.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Reopen (will come)
                      </button>
                    </div>
                  )}

                  {history.length === 0 ? (
                    <div className="text-xs text-slate-400">No recorded transactions yet.</div>
                  ) : (
                    <div className="space-y-1">
                      {history.map((h) => {
                        const hCur = displayFx.getTxCurrency(h);
                        return (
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
                              {displayFx.format(h.amount, hCur)}
                            </span>
                          </button>
                        );
                      })}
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
    const openEvents = expectedIncomeEvents.filter(
      (ev) => ev.status === 'pending' || ev.status === 'delayed',
    );
    const missedMonthEvents = expectedIncomeEvents.filter(
      (ev) => ev.month === activeMonth && ev.status === 'missed',
    );

    return (
      <div className="space-y-3">
        {openEvents.length > 0 && (
          <div className="rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/60 p-4 space-y-2.5">
            <div className="text-xs font-semibold text-amber-900 dark:text-amber-200">
              Pending &amp; delayed payouts ({openEvents.length})
            </div>
            <div className="space-y-2">
              {openEvents.map((ev) => {
                const stream = incomeStreams.find((s) => s.id === ev.streamId);
                const linkedSource = ev.sourceId
                  ? incomeSources.find((s) => s.id === ev.sourceId)
                  : undefined;
                const isBusy = busyEventId === ev.id;
                return (
                  <div
                    key={ev.id}
                    className="rounded-xl bg-white dark:bg-[#131922] border border-amber-200/70 dark:border-amber-900/40 p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {ev.streamName}
                          {linkedSource ? ` · ${linkedSource.name}` : ''}
                          {ev.status === 'delayed' ? ' · Delayed (will come)' : ''}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-money">
                          Due {ev.dueDate}
                          {ev.expectedArrivalDate ? ` · Expected ${ev.expectedArrivalDate}` : ''}
                          {' · '}
                          {displayFx.format(ev.expectedAmount, 'RWF', { withSymbol: true })}
                        </div>
                        {ev.delayReason && (
                          <div className="text-[11px] text-amber-800 dark:text-amber-300 mt-0.5 truncate">
                            {ev.delayReason}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          const rwfAcc =
                            activeAccounts.find((a) => (a.currency || 'RWF') === 'RWF') || activeAccounts[0];
                          openAddSheet({
                            type: 'income',
                            accountId: rwfAcc?.id,
                            incomeStreamId: ev.streamId,
                            incomeSourceId: ev.sourceId,
                            amount:
                              (rwfAcc?.currency || 'RWF') === 'RWF'
                                ? ev.expectedAmount
                                : displayFx.convertValue(ev.expectedAmount, 'RWF'),
                          });
                        }}
                        className="min-h-[36px] px-2 rounded-lg bg-[#0D7A5F] text-white text-[11px] font-semibold disabled:opacity-50"
                      >
                        Received
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setDelayEventTarget(ev);
                          setDelayEventDate(ev.expectedArrivalDate || getDateKey());
                          setDelayEventReason(ev.delayReason || '');
                          setDelayEventSourceId(
                            ev.sourceId || incomeSources.find((s) => s.streamId === ev.streamId)?.id || '',
                          );
                          setDelayEventTrackOwed(true);
                        }}
                        className="min-h-[36px] px-2 rounded-lg border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px] font-medium disabled:opacity-50"
                      >
                        Delayed
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={async () => {
                          if (!user) return;
                          setBusyEventId(ev.id);
                          try {
                            await markExpectedIncomeNeverComing(user.uid, ev, stream, {
                              delayReason: ev.delayReason || 'Marked as will never come',
                            });
                            pushToast({ message: `${ev.streamName} marked as will never come`, tone: 'neutral' });
                          } finally {
                            setBusyEventId(null);
                          }
                        }}
                        className="min-h-[36px] px-2 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 text-[11px] font-medium inline-flex items-center justify-center gap-1 disabled:opacity-50"
                      >
                        {isBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                        Never come
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {incomeStreams.length === 0 ? (
          <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
            <p className="text-sm text-slate-500">No income streams configured.</p>
          </div>
        ) : (
          incomeStreams.map((stream) => {
            const breakdown = computeMonthIncomeBreakdown(activeMonth, displayTransactions, { streamId: stream.id });
            const actual = breakdown.recognizedForMonth;
            const expectedDisplay = displayFx.convertValue(stream.expectedAmount, 'RWF');
            const diff = truncateTo2Decimals(actual - expectedDisplay);
            const pct =
              expectedDisplay > 0 ? Math.min(100, truncateTo2Decimals((actual / expectedDisplay) * 100)) : 0;
            const sources = incomeSources.filter((s) => s.streamId === stream.id);
            const streamTxs = transactions.filter(
              (t) =>
                isEarnedIncomeTransaction(t) &&
                t.incomeStreamId === stream.id &&
                (t.month === activeMonth || Boolean(t.coveredMonths?.includes(activeMonth))),
            );

            return (
              <div
                key={stream.id}
                className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{stream.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-money mt-0.5">
                      {formatMoney(actual, currency)} of {formatMoney(expectedDisplay, currency)}
                    </div>
                    {(breakdown.bonusReceived > 0 || breakdown.advanceCarriedIn > 0 || breakdown.advanceCarriedOut > 0) && (
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-money">
                        {breakdown.bonusReceived > 0 && (
                          <span className="text-emerald-700 dark:text-emerald-400">
                            +{formatMoney(breakdown.bonusReceived, currency)} bonus
                          </span>
                        )}
                        {breakdown.bonusReceived > 0 && (breakdown.advanceCarriedIn > 0 || breakdown.advanceCarriedOut > 0) && ' · '}
                        {breakdown.advanceCarriedIn > 0 && (
                          <span>Includes {formatMoney(breakdown.advanceCarriedIn, currency, { compact: true })} advance</span>
                        )}
                        {breakdown.advanceCarriedIn > 0 && breakdown.advanceCarriedOut > 0 && ' · '}
                        {breakdown.advanceCarriedOut > 0 && (
                          <span>{formatMoney(breakdown.advanceCarriedOut, currency, { compact: true })} for future months</span>
                        )}
                      </div>
                    )}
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
                      const srcBreakdown = computeMonthIncomeBreakdown(activeMonth, displayTransactions, {
                        sourceId: src.id,
                      });
                      return (
                        <div key={src.id} className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                          <span className="truncate">{src.name}</span>
                          <span className="font-money shrink-0">
                            {formatMoney(srcBreakdown.recognizedForMonth, currency)}
                            {srcBreakdown.bonusReceived > 0 && (
                              <span className="text-emerald-600 dark:text-emerald-400">
                                {' '}
                                (+{formatMoney(srcBreakdown.bonusReceived, currency, { compact: true })} bonus)
                              </span>
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {streamTxs.some(
                  (t) =>
                    (t.advanceMonths && t.advanceMonths > 1) ||
                    (t.bonusAmount && t.bonusAmount > 0) ||
                    t.type === 'lent_repayment',
                ) && (
                  <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                    {streamTxs.map((t) => {
                      const txCur = displayFx.getTxCurrency(t);
                      const { bonus } = getTransactionBaseAndBonus(t);
                      const tags: string[] = [];
                      if (t.type === 'lent_repayment') tags.push('Salary collected');
                      if (t.advanceMonths && t.advanceMonths > 1) tags.push(`${t.advanceMonths}m advance`);
                      if (bonus > 0) tags.push(`+${displayFx.format(bonus, txCur, { compact: true })} bonus`);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => openEditTransaction(t)}
                          className="w-full text-left flex items-center justify-between gap-2 text-[11px] py-1 px-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40"
                        >
                          <span className="text-slate-500 truncate">
                            {t.date} · {t.note || stream.name}
                            {tags.length > 0 ? ` · ${tags.join(' · ')}` : ''}
                          </span>
                          <span className="font-money font-medium text-slate-800 dark:text-slate-200 shrink-0">
                            {displayFx.format(t.amount, txCur)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}

        {missedMonthEvents.length > 0 && (
          <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
            <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              Missed payouts · {formatMonthLabel(activeMonth)}
            </div>
            {missedMonthEvents.map((ev) => (
              <div key={ev.id} className="flex items-center justify-between gap-2 text-xs text-slate-500">
                <span className="truncate">
                  {ev.streamName} ({ev.dueDate}) · {ev.willNeverCome ? 'Will never come' : 'Missed'}
                </span>
                <span className="font-money shrink-0">{displayFx.format(ev.expectedAmount, 'RWF')}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderRecurringTab = () => {
    const monthlyCount = recurringTransactions.filter((r) => r.active && r.frequency === 'monthly').length;
    const weeklyCount = recurringTransactions.filter(
      (r) => r.active && (r.frequency === 'weekly' || r.frequency === 'biweekly'),
    ).length;

    return (
      <div className="space-y-4">
        {/* Upcoming & Due Automated Reminders */}
        {upcomingReminders.length > 0 && (
          <div className="rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/60 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
                <Bell className="w-3.5 h-3.5" />
                Upcoming &amp; due reminders ({upcomingReminders.length})
              </div>
              <span className="text-[11px] text-amber-800/80 dark:text-amber-300/80">
                Auto-reminders active
              </span>
            </div>
            <div className="space-y-2">
              {upcomingReminders.map((rem) => {
                const rec = rem.recurring;
                const isRowBusy = busyRecurringId === rec.id;
                const badgeText =
                  rem.urgency === 'overdue'
                    ? `${Math.abs(rem.daysUntilDue)}d overdue`
                    : rem.urgency === 'due_today'
                      ? 'Due today'
                      : rem.daysUntilDue === 1
                        ? 'Due tomorrow'
                        : `In ${rem.daysUntilDue} days`;
                const badgeTone =
                  rem.urgency === 'overdue'
                    ? 'text-red-700 dark:text-red-400'
                    : rem.urgency === 'due_today'
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-[#0D7A5F] dark:text-emerald-400';

                return (
                  <div
                    key={rec.id}
                    className="rounded-xl bg-white dark:bg-[#131922] border border-amber-200/70 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-3"
                  >
                    {(() => {
                      const recCur = displayFx.getAccountCurrency(rec.accountId);
                      return (
                        <>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {rec.title}
                              </span>
                              <span className={`text-[11px] font-semibold ${badgeTone}`}>{badgeText}</span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-money mt-0.5">
                              {displayFx.format(rec.amount, recCur, { withSymbol: true })}
                              {recCur !== currency ? ` (${formatMoney(rec.amount, recCur, { compact: true })})` : ''} · {rec.frequency} · {rec.nextDueDate}
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5 shrink-0 min-w-[136px]">
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={async () => {
                                if (!user) return;
                                await postScheduleNow(user.uid, rec, debts, tasks, recCur);
                                pushToast({ message: `Posted ${rec.title}`, tone: 'success' });
                              }}
                              className="min-h-[34px] px-2.5 rounded-lg bg-[#0D7A5F] text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1 disabled:opacity-50"
                            >
                              {isRowBusy && busyRecurringAction === 'post' ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Play className="w-3 h-3" />
                              )}
                              {isRowBusy && busyRecurringAction === 'post' ? 'Posting...' : 'Post'}
                            </button>
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={async () => {
                                if (!user) return;
                                const nextDue = await skipScheduleNext(user.uid, rec);
                                if (nextDue) pushToast({ message: `Skipped to ${nextDue}`, tone: 'neutral' });
                              }}
                              className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold inline-flex items-center justify-center gap-1 disabled:opacity-50"
                            >
                              {isRowBusy && busyRecurringAction === 'skip' ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <SkipForward className="w-3 h-3" />
                              )}
                              Skip
                            </button>
                          </div>
                        </>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Frequency Filter + Summary */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
            {(
              [
                { key: 'all', label: `All (${recurringTransactions.length})` },
                { key: 'monthly', label: `Monthly (${monthlyCount})` },
                { key: 'weekly', label: `Weekly (${recurringTransactions.filter((r) => r.frequency === 'weekly').length})` },
                { key: 'biweekly', label: `2 wks (${recurringTransactions.filter((r) => r.frequency === 'biweekly').length})` },
                { key: 'yearly', label: 'Yearly' },
              ] as const
            ).map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setFreqFilter(f.key)}
                className={`min-h-[36px] px-3 rounded-xl text-xs font-medium whitespace-nowrap transition-colors ${
                  freqFilter === f.key
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                    : 'bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          {weeklyCount + monthlyCount > 0 && (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {monthlyCount} monthly · {weeklyCount} weekly/2wk active
            </span>
          )}
        </div>

        {/* Scheduled List */}
        {filteredRecurring.length === 0 ? (
          <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-3">
            <Repeat className="w-6 h-6 text-[#0D7A5F] mx-auto" />
            <p className="text-sm text-slate-600 dark:text-slate-300">
              No {freqFilter === 'all' ? 'scheduled recurring transactions' : `${freqFilter} schedules`} yet.
            </p>
            <div className="grid grid-cols-2 gap-2 max-w-xs mx-auto">
              <button
                type="button"
                onClick={() => openNewScheduleSheet('monthly')}
                className="min-h-[44px] px-3 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
              >
                + Monthly schedule
              </button>
              <button
                type="button"
                onClick={() => openNewScheduleSheet('weekly')}
                className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                + Weekly schedule
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredRecurring.map((rec) => {
              const isRowBusy = busyRecurringId === rec.id;
              const accName = accounts.find((a) => a.id === rec.accountId)?.name || 'Wallet';
              const recCur = displayFx.getAccountCurrency(rec.accountId);
              const leadDays = rec.reminderDaysBefore ?? 2;
              return (
                <div
                  key={rec.id}
                  className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {rec.title}
                        </span>
                        <span
                          className={`text-[11px] font-medium ${
                            rec.active
                              ? 'text-[#0D7A5F] dark:text-emerald-400'
                              : 'text-slate-400'
                          }`}
                        >
                          · {rec.frequency} · {rec.active ? (rec.autoPost ? 'Auto-post' : 'Remind & prompt') : 'Paused'}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-money">
                        {displayFx.format(rec.amount, recCur, { withSymbol: true })}
                        {recCur !== currency ? ` (${formatMoney(rec.amount, recCur, { compact: true })})` : ''}
                        {rec.chargeAmount && rec.chargeAmount > 0 ? ` (+${displayFx.format(rec.chargeAmount, recCur, { compact: true })} fee)` : ''}
                        {' · '}
                        {accName} · Next due {rec.nextDueDate}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">
                        {strings.add.types[rec.type]} · Reminder {leadDays === 0 ? 'on due date' : `${leadDays}d before`}
                        {rec.lastProcessedDate ? ` · Last posted ${rec.lastProcessedDate}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={() => openEditScheduleSheet(rec)}
                      aria-label={`Edit ${rec.title}`}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0 disabled:opacity-50"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-5 gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={async () => {
                        if (!user) return;
                        await postScheduleNow(user.uid, rec, debts, tasks, recCur);
                        pushToast({ message: `Posted ${rec.title}`, tone: 'success' });
                      }}
                      className="min-h-[36px] rounded-xl bg-[#0D7A5F] text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1 disabled:opacity-50"
                    >
                      {isRowBusy && busyRecurringAction === 'post' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3 h-3" />
                      )}
                      Post
                    </button>
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={async () => {
                        if (!user) return;
                        const nextDue = await skipScheduleNext(user.uid, rec);
                        if (nextDue) pushToast({ message: `Skipped to ${nextDue}`, tone: 'neutral' });
                      }}
                      className="min-h-[36px] rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] font-medium inline-flex items-center justify-center gap-1 disabled:opacity-50"
                    >
                      {isRowBusy && busyRecurringAction === 'skip' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <SkipForward className="w-3 h-3" />
                      )}
                      Skip
                    </button>
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={async () => {
                        if (!user) return;
                        const nextAuto = await toggleScheduleAutoPost(user.uid, rec);
                        pushToast({
                          message: nextAuto ? 'Auto-post enabled' : 'Switched to manual prompt',
                          tone: 'neutral',
                        });
                      }}
                      className="min-h-[36px] rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] font-medium inline-flex items-center justify-center gap-1 disabled:opacity-50"
                    >
                      {isRowBusy && busyRecurringAction === 'auto' && <Loader2 className="w-3 h-3 animate-spin" />}
                      {rec.autoPost ? 'Auto' : 'Manual'}
                    </button>
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={async () => {
                        if (!user) return;
                        const nextActive = await toggleScheduleActive(user.uid, rec);
                        pushToast({ message: nextActive ? 'Schedule resumed' : 'Schedule paused', tone: 'neutral' });
                      }}
                      className="min-h-[36px] rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] font-medium inline-flex items-center justify-center gap-1 disabled:opacity-50"
                    >
                      {isRowBusy && busyRecurringAction === 'toggle' ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : rec.active ? (
                        <Pause className="w-3 h-3" />
                      ) : (
                        <Play className="w-3 h-3" />
                      )}
                      {rec.active ? 'Pause' : 'Resume'}
                    </button>
                    <button
                      type="button"
                      disabled={isRowBusy}
                      aria-label="Delete schedule"
                      onClick={async () => {
                        if (!user) return;
                        await deleteSchedule(user.uid, rec.id);
                        pushToast({ message: `Deleted ${rec.title}`, tone: 'neutral' });
                      }}
                      className="min-h-[36px] rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 text-[11px] font-medium inline-flex items-center justify-center gap-1 disabled:opacity-50"
                    >
                      {isRowBusy && busyRecurringAction === 'delete' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Month Switcher & Actions */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-0.5 sm:gap-1 rounded-xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-1 min-w-0 shrink">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => setActiveMonth(shiftMonth(activeMonth, -1))}
            className="min-h-[42px] min-w-[34px] sm:min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="px-1.5 sm:px-3 text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
            {formatMonthLabel(activeMonth)}
          </span>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => setActiveMonth(shiftMonth(activeMonth, 1))}
            className="min-h-[42px] min-w-[34px] sm:min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {displayFx.needsFx && (
            <button
              type="button"
              aria-label="FX rates"
              title="Live FX rates"
              onClick={() => setFxSheetOpen(true)}
              className="min-h-[44px] min-w-[44px] sm:min-w-0 sm:px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Globe className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-[#0D7A5F] shrink-0" />
              <span className="hidden sm:inline">{currency}</span>
            </button>
          )}
          <button
            type="button"
            aria-label="Limits"
            title="Limits"
            onClick={() => setShowAllLimits((v) => !v)}
            className={`relative min-h-[44px] min-w-[44px] sm:min-w-0 sm:px-3.5 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
              showAllLimits
                ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-slate-700 dark:text-slate-200'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0" />
            <span className="hidden sm:inline">Limits</span>
            {categoriesWithWarningsCount > 0 && (
              <AlertTriangle
                aria-label="Category limit warning"
                className="w-3.5 h-3.5 text-amber-500 absolute top-1 right-1 sm:static shrink-0"
              />
            )}
          </button>
          {tab !== 'recurring' && (
            <button
              type="button"
              aria-label={strings.budget.startNewMonth}
              title={strings.budget.startNewMonth}
              disabled={loadingMonthDraft}
              onClick={() => void openStartMonth()}
              className="min-h-[44px] min-w-[44px] sm:min-w-0 sm:px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-60"
            >
              {loadingMonthDraft ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#0D7A5F] shrink-0" />
              ) : (
                <CalendarPlus className="w-4 h-4 text-[#0D7A5F] shrink-0" />
              )}
              <span className="hidden sm:inline">
                {loadingMonthDraft ? 'Loading...' : strings.budget.startNewMonth}
              </span>
            </button>
          )}
          {tab === 'recurring' ? (
            <button
              type="button"
              aria-label="New schedule"
              title="New schedule"
              onClick={() => openNewScheduleSheet('monthly')}
              className="min-h-[44px] min-w-[44px] sm:min-w-0 sm:px-3.5 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">New schedule</span>
            </button>
          ) : (
            tab !== 'income' && (
              <button
                type="button"
                aria-label={strings.budget.addItem}
                title={strings.budget.addItem}
                onClick={() => setNewItemOpen(true)}
                className="min-h-[44px] min-w-[44px] sm:min-w-0 sm:px-3.5 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">{strings.budget.addItem}</span>
              </button>
            )
          )}
        </div>
      </div>

      {renderAllLimitsOverview()}

      <CompactAiInsights data={data} activeMonth={activeMonth} source="budget" />

      {/* Due/Upcoming Recurring Reminder Banner when browsing other Budget tabs */}
      {tab !== 'recurring' && urgentRecurringCount > 0 && (
        <button
          type="button"
          onClick={() => setTab('recurring')}
          className="w-full rounded-xl bg-amber-50/80 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/60 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-left hover:bg-amber-100/70 dark:hover:bg-amber-950/40 transition-colors"
        >
          <span className="inline-flex items-center gap-2 font-medium text-amber-900 dark:text-amber-200 truncate">
            <Bell className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            {urgentRecurringCount} scheduled {urgentRecurringCount === 1 ? 'transaction is' : 'transactions are'} due now
          </span>
          <span className="font-semibold text-[#0D7A5F] dark:text-emerald-400 shrink-0">Review →</span>
        </button>
      )}

      {/* Category Segmented Tabs (borderless, no visible scrollbar) */}
      <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-1">
        {TABS.map((t) => {
          const stat = t.key !== 'income' && t.key !== 'recurring' ? categoryStats[t.key] : null;
          const level = stat?.progress.level;
          const hasDueRecurring = t.key === 'recurring' && upcomingReminders.length > 0;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setTab(t.key);
                if (searchParams.get('tab')) {
                  setSearchParams({}, { replace: true });
                }
              }}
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
              {hasDueRecurring && (
                <Bell
                  aria-label="Upcoming scheduled reminders"
                  className={`w-3.5 h-3.5 ${
                    urgentRecurringCount > 0
                      ? tab === t.key
                        ? 'text-amber-300'
                        : 'text-amber-500'
                      : tab === t.key
                        ? 'text-emerald-300'
                        : 'text-[#0D7A5F]'
                  }`}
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
      ) : tab === 'recurring' ? (
        renderRecurringTab()
      ) : (
        <div className="space-y-4">
          {tab === 'savings' && <SavingsGoalTracker data={data} />}

          {filteredItems.length === 0 ? (
            tab === 'savings' && savingsGoals.length > 0 ? (
              <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-3">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  No monthly savings budget lines in {formatMonthLabel(activeMonth)} yet. Use &ldquo;Allocate budget&rdquo; above or add one.
                </span>
                <button
                  type="button"
                  onClick={() => setNewItemOpen(true)}
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold shrink-0"
                >
                  + Monthly line
                </button>
              </div>
            ) : (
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
                    disabled={loadingMonthDraft}
                    onClick={() => void openStartMonth()}
                    className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    {loadingMonthDraft && <Loader2 className="w-4 h-4 animate-spin" />}
                    {loadingMonthDraft ? 'Loading...' : 'Copy previous'}
                  </button>
                </div>
              </div>
            )
          ) : (
            <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
              {filteredItems.map((item) => {
                const displayPlanned = displayFx.convertValue(item.plannedAmount, 'RWF');
                const displaySpent = displayFx.convertValue(item.spentAmount, 'RWF');
                const prog = computeBudgetProgress(displayPlanned, displaySpent, item.status === 'carried');
                const isOver = prog.overBy > 0;
                const isNear = !isOver && prog.pct >= 80 && displayPlanned > 0;
                const barColor = isOver ? 'bg-red-600' : isNear ? 'bg-amber-500' : 'bg-[#0D7A5F]';
                const linkedGoal = item.savingsGoalId
                  ? savingsGoals.find((g) => g.id === item.savingsGoalId)
                  : undefined;
                const linkedBizId = item.businessId || linkedGoal?.businessId;
                const linkedBiz = linkedBizId ? businesses.find((b) => b.id === linkedBizId) : undefined;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openDetailItem(item)}
                    className="w-full text-left p-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate block">
                          {item.title}
                        </span>
                        {(linkedGoal || linkedBiz) && (
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate block">
                            {linkedGoal ? `Goal: ${linkedGoal.title}` : ''}
                            {linkedGoal && linkedBiz ? ' · ' : ''}
                            {linkedBiz ? linkedBiz.name : ''}
                          </span>
                        )}
                      </div>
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
                        {formatMoney(displaySpent, currency, { compact: true })} /{' '}
                        {formatMoney(displayPlanned, currency, { compact: true })}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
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
                  Monthly cap (RWF)
                </label>
                {categoryStats[limitSheetCat].rawPlanned > 0 && (
                  <button
                    type="button"
                    onClick={() => setLimitInput(String(categoryStats[limitSheetCat].rawPlanned))}
                    className="text-xs font-medium text-[#0D7A5F] dark:text-emerald-400"
                  >
                    Use planned ({formatMoney(categoryStats[limitSheetCat].rawPlanned, 'RWF', { compact: true })})
                  </button>
                )}
              </div>
              <input
                type="number"
                inputMode="decimal"
                min={0}
                step="0.01"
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
                  disabled={savingCategoryLimit}
                  onClick={() => void handleClearCategoryLimit()}
                  className="flex-1 min-h-[46px] px-4 rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 text-sm font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  {savingCategoryLimit && limitAction === 'clear' && <Loader2 className="w-4 h-4 animate-spin" />}
                  {savingCategoryLimit && limitAction === 'clear' ? 'Removing...' : 'Remove'}
                </button>
              )}
              <button
                type="submit"
                disabled={savingCategoryLimit}
                className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                {savingCategoryLimit && limitAction === 'save' && <Loader2 className="w-4 h-4 animate-spin" />}
                {savingCategoryLimit && limitAction === 'save' ? 'Saving...' : 'Save limit'}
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
                disabled={savingBudgetItem}
                onClick={() => setEditingItem(false)}
                className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingBudgetItem || !editItemTitle.trim()}
                onClick={() => void submitSelectedItem()}
                className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {savingBudgetItem && <Loader2 className="w-4 h-4 animate-spin" />}
                {savingBudgetItem ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={deletingBudgetItemId === selectedItem.id}
                onClick={async () => {
                  if (!user) return;
                  try {
                    await removeBudgetItem(user.uid, selectedItem.month, selectedItem.id);
                    setSelectedItem(null);
                    pushToast({ message: 'Budget item deleted (logged)', tone: 'neutral' });
                  } catch (err) {
                    pushToast({
                      message: err instanceof Error ? err.message : 'Could not delete budget item',
                      tone: 'error',
                    });
                  }
                }}
                aria-label="Delete item"
                className="min-h-[46px] min-w-[46px] shrink-0 flex items-center justify-center rounded-xl border border-red-200 dark:border-red-900 text-red-600 disabled:opacity-50"
              >
                {deletingBudgetItemId === selectedItem.id ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4" />
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditItemTitle(selectedItem.title);
                  setEditItemPlanned(String(selectedItem.plannedAmount));
                  setEditItemBizId(selectedItem.businessId || '');
                  setEditingItem(true);
                }}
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
                <label className="block text-xs font-medium text-slate-500 mb-1">Planned amount (RWF)</label>
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  value={editItemPlanned}
                  onChange={(e) => setEditItemPlanned(sanitizeDecimalInput(e.target.value))}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
                />
                {currency !== 'RWF' && (
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 font-money">
                    Displays as {displayFx.format(parseDecimalInput(editItemPlanned), 'RWF', { withSymbol: true })} in {currency}
                  </p>
                )}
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
                <span className="font-money font-semibold">{displayFx.format(selectedItem.plannedAmount, 'RWF', { withSymbol: true })}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-slate-500">Spent</span>
                <span className="font-money font-semibold">{displayFx.format(selectedItem.spentAmount, 'RWF', { withSymbol: true })}</span>
              </div>
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1">
                <div className="text-xs font-medium text-slate-500 mb-1">Transactions</div>
                {transactions
                  .filter((t) => t.budgetItemId === selectedItem.id && t.month === selectedItem.month)
                  .map((t) => {
                    const tCur = displayFx.getTxCurrency(t);
                    return (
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
                        <span className="font-money font-semibold shrink-0">{displayFx.format(t.amount, tCur)}</span>
                      </button>
                    );
                  })}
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
            <label className="block text-xs font-medium text-slate-500 mb-1">Planned amount (RWF)</label>
            <input
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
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
            disabled={creatingBudgetItem || !itemTitle.trim()}
            className="w-full min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {creatingBudgetItem && <Loader2 className="w-4 h-4 animate-spin" />}
            {creatingBudgetItem ? 'Saving...' : 'Save item'}
          </button>
        </form>
      </BottomSheet>

      {/* New / Edit Scheduled Recurring Transaction Sheet */}
      <BottomSheet
        open={scheduleSheetOpen}
        onClose={() => {
          setScheduleSheetOpen(false);
          resetScheduleForm();
        }}
        title={editingScheduleId ? 'Edit scheduled transaction' : 'New scheduled transaction'}
        footer={
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={savingSchedule}
              onClick={() => {
                setScheduleSheetOpen(false);
                resetScheduleForm();
              }}
              className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="schedule-recurring-form"
              disabled={savingSchedule || !schedTitle.trim() || !schedAccountId || parseDecimalInput(schedAmount) <= 0}
              className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {savingSchedule && <Loader2 className="w-4 h-4 animate-spin" />}
              {savingSchedule ? 'Saving...' : editingScheduleId ? 'Save schedule' : 'Create schedule'}
            </button>
          </div>
        }
      >
        <form id="schedule-recurring-form" onSubmit={handleSaveSchedule} className="space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Schedule title</label>
            <input
              type="text"
              required
              value={schedTitle}
              onChange={(e) => setSchedTitle(e.target.value)}
              placeholder="e.g. Monthly rent, Weekly groceries"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Type</label>
              <select
                value={schedType}
                onChange={(e) => setSchedType(e.target.value as TransactionType)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                {(Object.keys(strings.add.types) as TransactionType[]).map((tKey) => (
                  <option key={tKey} value={tKey}>
                    {strings.add.types[tKey]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">
                Amount ({displayFx.getAccountCurrency(schedAccountId)})
              </label>
              <input
                type="number"
                inputMode="decimal"
                min={0.01}
                step="0.01"
                required
                value={schedAmount}
                onChange={(e) => setSchedAmount(e.target.value)}
                placeholder="50000"
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1.5">Repeat frequency</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {SCHEDULE_FREQUENCIES.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  onClick={() => setSchedFreq(f.value)}
                  className={`min-h-[38px] rounded-xl border text-xs font-medium ${
                    schedFreq === f.value
                      ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Next due date</label>
              <input
                type="date"
                required
                value={schedNextDueDate}
                onChange={(e) => setSchedNextDueDate(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Automated reminder</label>
              <select
                value={schedReminderDays}
                onChange={(e) => setSchedReminderDays(Number(e.target.value))}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                {REMINDER_LEAD_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setSchedAutoPost(true)}
              className={`min-h-[40px] rounded-xl border text-xs font-medium ${
                schedAutoPost
                  ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              Auto-post on due date
            </button>
            <button
              type="button"
              onClick={() => setSchedAutoPost(false)}
              className={`min-h-[40px] rounded-xl border text-xs font-medium ${
                !schedAutoPost
                  ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              Remind &amp; ask first
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">
                {schedType === 'transfer' ? 'From wallet' : 'Wallet'}
              </label>
              <select
                required
                value={schedAccountId}
                onChange={(e) => setSchedAccountId(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                {(activeAccounts.length > 0 ? activeAccounts : accounts).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            {schedType === 'transfer' ? (
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">To wallet</label>
                <select
                  value={schedToAccountId}
                  onChange={(e) => setSchedToAccountId(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                >
                  {(activeAccounts.length > 0 ? activeAccounts : accounts).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : (schedType === 'expense' || schedType === 'business_investment') ? (
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Budget item (optional)</label>
                <select
                  value={schedBudgetItemId}
                  onChange={(e) => setSchedBudgetItemId(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                >
                  <option value="">Unbudgeted</option>
                  {budgetItems.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Fee / charge (optional)</label>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={schedCharge}
                  onChange={(e) => setSchedCharge(e.target.value)}
                  placeholder="0"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs font-money"
                />
              </div>
            )}
          </div>

          {(schedType === 'debt_borrowed' ||
            schedType === 'debt_payment' ||
            schedType === 'lent' ||
            schedType === 'lent_repayment') && (
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Person (optional)</label>
              <select
                value={schedPersonId}
                onChange={(e) => setSchedPersonId(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="">No person selected</option>
                {people
                  .filter((p) => !p.archived)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </div>
          )}

          {(schedType === 'business_investment' || schedType === 'business_draw') && businesses.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Business (optional)</label>
              <select
                value={schedBusinessId}
                onChange={(e) => setSchedBusinessId(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="">No business</option>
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

          <div className="grid grid-cols-2 gap-2">
            {(schedType === 'transfer' || schedType === 'expense' || schedType === 'business_investment') && (
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Fee / charge (optional)</label>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={schedCharge}
                  onChange={(e) => setSchedCharge(e.target.value)}
                  placeholder="0"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs font-money"
                />
              </div>
            )}
            <div className={schedType === 'transfer' || schedType === 'expense' || schedType === 'business_investment' ? '' : 'col-span-2'}>
              <label className="block text-xs font-medium text-slate-500 mb-1">Note (optional)</label>
              <input
                type="text"
                value={schedNote}
                onChange={(e) => setSchedNote(e.target.value)}
                placeholder="Reminder note..."
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
              />
            </div>
          </div>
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
            disabled={confirmingMonthDraft}
            onClick={handleConfirmNewMonth}
            className="w-full min-h-[48px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {confirmingMonthDraft && <Loader2 className="w-4 h-4 animate-spin" />}
            {confirmingMonthDraft ? 'Creating...' : `Confirm ${copyDraft.length} items`}
          </button>
        }
      >
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
          Copies recurring items and carries unpaid debts automatically. Adjust amounts (RWF) before confirming.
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
                inputMode="decimal"
                min={0}
                step="0.01"
                value={item.plannedAmount}
                onChange={(e) => {
                  const next = [...copyDraft];
                  next[idx] = { ...next[idx], plannedAmount: parseDecimalInput(e.target.value) };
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

      {/* Add Unpaid Salary Owed Sheet */}
      <BottomSheet
        open={salarySheetOpen}
        onClose={() => {
          setSalarySheetOpen(false);
          resetSalaryForm();
        }}
        title="Add unpaid salary owed"
        footer={
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={savingSalary}
              onClick={() => {
                setSalarySheetOpen(false);
                resetSalaryForm();
              }}
              className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="unpaid-salary-form"
              disabled={savingSalary || parseDecimalInput(salAmountStr) <= 0}
              className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {savingSalary && <Loader2 className="w-4 h-4 animate-spin" />}
              {savingSalary ? 'Saving...' : 'Save unpaid salary'}
            </button>
          </div>
        }
      >
        <form id="unpaid-salary-form" onSubmit={handleSaveSalaryReceivable} className="space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Company / Employer name</label>
            <input
              type="text"
              required
              value={salCompanyName}
              onChange={(e) => setSalCompanyName(e.target.value)}
              placeholder="e.g. Acme Ltd"
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Income stream</label>
              <select
                value={salStreamId}
                onChange={(e) => {
                  const nextStreamId = e.target.value;
                  setSalStreamId(nextStreamId);
                  const matchingSources = incomeSources.filter((s) => s.streamId === nextStreamId);
                  const firstSrc = matchingSources[0];
                  setSalSourceId(firstSrc?.id || '');
                  const streamObj = incomeStreams.find((s) => s.id === nextStreamId);
                  if (!salCompanyName.trim()) {
                    setSalCompanyName(firstSrc?.name || streamObj?.name || '');
                  }
                  if (!salAmountStr && (firstSrc?.expectedAmount || streamObj?.expectedAmount)) {
                    setSalAmountStr(String(firstSrc?.expectedAmount || streamObj?.expectedAmount));
                  }
                }}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="">No stream</option>
                {incomeStreams.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Income source</label>
              <select
                value={salSourceId}
                onChange={(e) => {
                  const nextSourceId = e.target.value;
                  setSalSourceId(nextSourceId);
                  const srcObj = incomeSources.find((s) => s.id === nextSourceId);
                  if (srcObj) {
                    setSalCompanyName(srcObj.name);
                    if (srcObj.expectedAmount) setSalAmountStr(String(srcObj.expectedAmount));
                  }
                }}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="">Optional source</option>
                {incomeSources
                  .filter((s) => !salStreamId || s.streamId === salStreamId)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Amount owed (RWF)</label>
              <input
                type="number"
                inputMode="decimal"
                min={0.01}
                step="0.01"
                required
                value={salAmountStr}
                onChange={(e) => setSalAmountStr(e.target.value)}
                placeholder="250000"
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Expected pay date</label>
              <input
                type="date"
                value={salDueDate}
                onChange={(e) => setSalDueDate(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Payment status</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setSalDelayStatus('delayed')}
                className={`min-h-[40px] rounded-xl border text-xs font-medium ${
                  salDelayStatus === 'delayed'
                    ? 'border-amber-500 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                Delayed (will come)
              </button>
              <button
                type="button"
                onClick={() => setSalDelayStatus('on_track')}
                className={`min-h-[40px] rounded-xl border text-xs font-medium ${
                  salDelayStatus === 'on_track'
                    ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                On track / Pending
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Reason / Note (optional)</label>
            <input
              type="text"
              value={salReason}
              onChange={(e) => setSalReason(e.target.value)}
              placeholder="e.g. Payroll delayed until client invoice clears"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
            />
          </div>
        </form>
      </BottomSheet>

      {/* Delay Receivable Sheet (Will Come) */}
      <BottomSheet
        open={!!delayDebtTarget}
        onClose={() => {
          setDelayDebtTarget(null);
          setDelayDebtDate('');
          setDelayDebtReason('');
        }}
        title={delayDebtTarget ? `Delay: ${delayDebtTarget.personName}` : 'Delay receivable'}
      >
        {delayDebtTarget && (
          <form onSubmit={handleSaveDelayDebt} className="space-y-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Mark this payout as delayed but still expected to arrive.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Expected arrival date</label>
              <input
                type="date"
                value={delayDebtDate}
                onChange={(e) => setDelayDebtDate(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Delay note (optional)</label>
              <input
                type="text"
                value={delayDebtReason}
                onChange={(e) => setDelayDebtReason(e.target.value)}
                placeholder="e.g. Promised for next Friday"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={savingDelayDebt}
              className="w-full min-h-[46px] rounded-xl bg-amber-600 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {savingDelayDebt && <Loader2 className="w-4 h-4 animate-spin" />}
              {savingDelayDebt ? 'Saving...' : 'Save delay'}
            </button>
          </form>
        )}
      </BottomSheet>

      {/* Expected Income Delay Sheet */}
      <BottomSheet
        open={!!delayEventTarget}
        onClose={() => {
          setDelayEventTarget(null);
          setDelayEventDate('');
          setDelayEventReason('');
          setDelayEventSourceId('');
        }}
        title={delayEventTarget ? `Delayed: ${delayEventTarget.streamName}` : 'Delayed income'}
      >
        {delayEventTarget && (
          <form onSubmit={handleSaveDelayEvent} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Expected arrival date</label>
              <input
                type="date"
                value={delayEventDate}
                onChange={(e) => setDelayEventDate(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Income source</label>
              <select
                value={delayEventSourceId}
                onChange={(e) => setDelayEventSourceId(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-3 text-sm"
              >
                <option value="">General ({delayEventTarget.streamName})</option>
                {incomeSources
                  .filter((s) => s.streamId === delayEventTarget.streamId)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Reason / Note (optional)</label>
              <input
                type="text"
                value={delayEventReason}
                onChange={(e) => setDelayEventReason(e.target.value)}
                placeholder="e.g. Company payroll pushed by 1 week"
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 pt-1">
              <input
                type="checkbox"
                checked={delayEventTrackOwed}
                onChange={(e) => setDelayEventTrackOwed(e.target.checked)}
                className="w-4 h-4 accent-[#0D7A5F]"
              />
              Also track in Owed to me until paid
            </label>
            <button
              type="submit"
              disabled={savingEventAction}
              className="w-full min-h-[46px] rounded-xl bg-amber-600 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {savingEventAction && <Loader2 className="w-4 h-4 animate-spin" />}
              {savingEventAction ? 'Saving...' : 'Mark delayed (will come)'}
            </button>
          </form>
        )}
      </BottomSheet>
      <FxRatesSheet
        open={fxSheetOpen}
        onClose={() => setFxSheetOpen(false)}
        baseCurrency={currency}
        activeCurrencies={activeCurrencies}
        snapshot={displayFx.fx.snapshot}
        loading={displayFx.fx.loading}
        error={displayFx.fx.error}
        onRefresh={displayFx.fx.refreshLiveRates}
        onSetCustomRate={displayFx.fx.setCustomRate}
      />
    </div>
  );
};
