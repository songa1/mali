import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Briefcase,
  Building2,
  Check,
  Copy,
  Delete,
  HandCoins,
  Loader2,
  PiggyBank,
  Plus,
  Receipt,
  Repeat,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import {
  advanceDueDate,
  computeBudgetProgress,
  computeCoveredMonths,
  formatMoney,
  formatMonthLabel,
  getDateKey,
  getMonthKey,
  getTransactionBaseAndBonus,
  parseDecimalInput,
  sanitizeDecimalInput,
  truncateTo2Decimals,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type {
  RecurringFrequency,
  RecurringTransaction,
  TransactionType,
} from '@shared/schemas';
import { useMaliUser } from '../hooks/useMaliUser';
import { useDisplayFx } from '../lib/fxRates';
import {
  createOrUpdateAccount,
  deleteTransaction,
  recordTransaction,
  savePerson,
  saveRecurringTransaction,
  updateTransaction,
} from '../lib/maliData';
import { useUiStore } from '../store/uiStore';
import { BottomSheet } from './BottomSheet';

const TX_TYPES: Array<{
  type: TransactionType;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { type: 'expense', label: strings.add.types.expense, icon: Receipt },
  { type: 'income', label: strings.add.types.income, icon: TrendingUp },
  { type: 'debt_borrowed', label: strings.add.types.debt_borrowed, icon: ArrowDownLeft },
  { type: 'debt_payment', label: strings.add.types.debt_payment, icon: ArrowUpRight },
  { type: 'lent', label: strings.add.types.lent, icon: HandCoins },
  { type: 'lent_repayment', label: strings.add.types.lent_repayment, icon: Check },
  { type: 'business_investment', label: strings.add.types.business_investment, icon: Briefcase },
  { type: 'business_draw', label: strings.add.types.business_draw, icon: Building2 },
  { type: 'transfer', label: strings.add.types.transfer, icon: ArrowLeftRight },
];

const FREQUENCIES: Array<{ value: RecurringFrequency; label: string }> = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: '2 wks' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
];

export const AddTransactionSheet: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const {
    user,
    profile,
    accounts,
    budgetItems,
    people,
    businesses,
    incomeStreams,
    incomeSources,
    debts,
    tasks,
    savingsGoals,
    transactions,
    recurringTransactions,
  } = data;
  const open = useUiStore((s) => s.addSheetOpen);
  const preset = useUiStore((s) => s.addSheetPreset);
  const editingTransaction = useUiStore((s) => s.editingTransaction);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const openDuplicateTransaction = useUiStore((s) => s.openDuplicateTransaction);
  const closeAddSheet = useUiStore((s) => s.closeAddSheet);
  const pushToast = useUiStore((s) => s.pushToast);

  const isEditing = Boolean(editingTransaction);
  const currency = profile?.currency || 'RWF';
  const displayFx = useDisplayFx(currency, accounts, transactions);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [amountStr, setAmountStr] = useState('');
  const [chargeStr, setChargeStr] = useState('');
  const [type, setType] = useState<TransactionType>('expense');
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [budgetItemId, setBudgetItemId] = useState('');
  const [personId, setPersonId] = useState('');
  const [debtId, setDebtId] = useState('');
  const [businessId, setBusinessId] = useState('');
  const [businessDrawKind, setBusinessDrawKind] = useState<'income' | 'loan'>('income');
  const [streamId, setStreamId] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [savingsGoalId, setSavingsGoalId] = useState('');
  const [date, setDate] = useState(getDateKey());
  const [debtDueDate, setDebtDueDate] = useState('');
  const [note, setNote] = useState('');
  const [bonusStr, setBonusStr] = useState('');
  const [bonusNote, setBonusNote] = useState('');
  const [advanceMonths, setAdvanceMonths] = useState<number>(1);
  const [search, setSearch] = useState('');
  const [newPersonName, setNewPersonName] = useState('');
  const [addingPerson, setAddingPerson] = useState(false);
  const [creatingWallet, setCreatingWallet] = useState(false);
  const [busyMode, setBusyMode] = useState<'save' | 'delete' | null>(null);
  const saving = busyMode !== null;

  // Recurring schedule fields
  const [repeatEnabled, setRepeatEnabled] = useState(false);
  const [repeatFrequency, setRepeatFrequency] = useState<RecurringFrequency>('monthly');
  const [repeatTitle, setRepeatTitle] = useState('');
  const [repeatAutoPost, setRepeatAutoPost] = useState(true);
  const [repeatReminderDays, setRepeatReminderDays] = useState<number>(2);

  const selectableAccounts = useMemo(
    () => accounts.filter((a) => !a.archived || a.id === accountId || a.id === toAccountId),
    [accounts, accountId, toAccountId],
  );
  const selectablePeople = useMemo(
    () => people.filter((p) => !p.archived || p.id === personId),
    [people, personId],
  );
  const selectableBusinesses = useMemo(
    () => businesses.filter((b) => !b.archived || b.id === businessId),
    [businesses, businessId],
  );
  const selectableSavingsGoals = useMemo(
    () => savingsGoals.filter((g) => g.status !== 'archived' || g.id === savingsGoalId),
    [savingsGoals, savingsGoalId],
  );

  useEffect(() => {
    if (!open) return;
    const defaultAccs = accounts.filter((a) => !a.archived);
    const firstAcc = defaultAccs[0] || accounts[0];
    const secondAcc =
      defaultAccs.find(
        (a) => a.id !== firstAcc?.id && (a.currency || 'RWF') === (firstAcc?.currency || 'RWF'),
      ) ||
      defaultAccs[1] ||
      firstAcc;

    if (editingTransaction) {
      const { base, bonus } = getTransactionBaseAndBonus(editingTransaction);
      setAmountStr(String(base > 0 ? base : editingTransaction.amount));
      setChargeStr(editingTransaction.chargeAmount ? String(editingTransaction.chargeAmount) : '');
      setBonusStr(bonus > 0 ? String(bonus) : '');
      setBonusNote(editingTransaction.bonusNote || '');
      setAdvanceMonths(editingTransaction.advanceMonths || 1);
      setStep(3);
      setType(editingTransaction.type);
      setAccountId(editingTransaction.accountId || firstAcc?.id || '');
      setToAccountId(editingTransaction.toAccountId || secondAcc?.id || firstAcc?.id || '');
      setBudgetItemId(editingTransaction.budgetItemId || '');
      setPersonId(editingTransaction.personId || '');
      setDebtId(editingTransaction.debtId || '');
      setBusinessId(editingTransaction.businessId || '');
      setBusinessDrawKind(editingTransaction.businessDrawKind || 'income');
      setStreamId(editingTransaction.incomeStreamId || '');
      setSourceId(editingTransaction.incomeSourceId || '');
      setTaskId(editingTransaction.taskId || '');
      setSavingsGoalId(editingTransaction.savingsGoalId || '');
      setNote(editingTransaction.note || '');
      setDate(editingTransaction.date || getDateKey());
      const linkedDebt = editingTransaction.debtId ? debts.find((d) => d.id === editingTransaction.debtId) : undefined;
      setDebtDueDate(linkedDebt?.dueDate || '');
      setSearch('');
      setNewPersonName('');
      setRepeatEnabled(false);
      setRepeatFrequency('monthly');
      setRepeatTitle('');
      setRepeatAutoPost(true);
      setRepeatReminderDays(2);
      return;
    }

    const presetBase =
      preset?.amount && preset.amount > 0
        ? truncateTo2Decimals(Math.max(0, preset.amount - (preset.bonusAmount || 0)))
        : 0;
    setAmountStr(presetBase > 0 ? String(presetBase) : '');
    setChargeStr(preset?.chargeAmount && preset.chargeAmount > 0 ? String(truncateTo2Decimals(preset.chargeAmount)) : '');
    setBonusStr(preset?.bonusAmount && preset.bonusAmount > 0 ? String(truncateTo2Decimals(preset.bonusAmount)) : '');
    setBonusNote(preset?.bonusNote || '');
    setAdvanceMonths(1);
    setStep(preset?.initialStep ?? (preset?.debtId && preset?.amount ? 3 : 1));
    setType(preset?.type || 'expense');
    setAccountId(preset?.accountId || firstAcc?.id || '');
    setToAccountId(preset?.toAccountId || secondAcc?.id || firstAcc?.id || '');
    setBudgetItemId(preset?.budgetItemId || '');
    setPersonId(preset?.personId || '');
    setDebtId(preset?.debtId || '');
    setBusinessId(preset?.businessId || '');
    setBusinessDrawKind(preset?.businessDrawKind || 'income');
    setTaskId(preset?.taskId || '');
    setSavingsGoalId(preset?.savingsGoalId || '');
    setNote(preset?.note || '');
    setDate(getDateKey());
    setDebtDueDate('');
    setSearch('');
    setNewPersonName('');
    setStreamId(preset?.incomeStreamId ?? (incomeStreams[0]?.id || ''));
    setSourceId(preset?.incomeSourceId || '');
    setRepeatEnabled(Boolean(preset?.repeat));
    setRepeatFrequency('monthly');
    setRepeatTitle('');
    setRepeatAutoPost(true);
    setRepeatReminderDays(2);
  }, [open, preset, editingTransaction, accounts, incomeStreams, debts]);

  const activeAccount = accounts.find((a) => a.id === accountId);
  const walletCurrency = activeAccount?.currency || 'RWF';
  const toAccount = accounts.find((a) => a.id === toAccountId);
  const toWalletCurrency = toAccount?.currency || 'RWF';
  const crossCurrencyTransfer =
    type === 'transfer' && Boolean(accountId && toAccountId) && walletCurrency !== toWalletCurrency;

  const toWalletFromRwf = (rwfAmt: number): number => {
    if (walletCurrency === 'RWF') return truncateTo2Decimals(rwfAmt);
    if (walletCurrency === currency) return displayFx.convertValue(rwfAmt, 'RWF');
    const rwfRate = displayFx.fx.snapshot.rates.RWF;
    const targetRate = displayFx.fx.snapshot.rates[walletCurrency];
    if (rwfRate && targetRate) {
      return truncateTo2Decimals((rwfAmt * rwfRate) / targetRate);
    }
    return truncateTo2Decimals(rwfAmt);
  };

  const amount = parseDecimalInput(amountStr);
  const openTheyOweDebts = useMemo(
    () => debts.filter((d) => d.direction === 'theyOwe' && d.status === 'open'),
    [debts],
  );
  const selectedDebt = useMemo(
    () => debts.find((d) => d.id === debtId),
    [debts, debtId],
  );
  const isSalaryRepayment =
    type === 'lent_repayment' &&
    Boolean(selectedDebt?.kind === 'salary' || streamId || sourceId);
  const supportsBonus = type === 'income' || isSalaryRepayment;
  const bonusAmount = supportsBonus ? parseDecimalInput(bonusStr) : 0;
  const totalAmount = truncateTo2Decimals(amount + bonusAmount);
  const selectedStream = useMemo(
    () => incomeStreams.find((s) => s.id === streamId),
    [incomeStreams, streamId],
  );
  const selectedSource = useMemo(
    () => incomeSources.find((s) => s.id === sourceId),
    [incomeSources, sourceId],
  );
  const unitStreamAmount = selectedSource?.expectedAmount || selectedStream?.expectedAmount || 0;
  const coveredMonthsPreview = useMemo(
    () =>
      type === 'income' && advanceMonths > 1
        ? computeCoveredMonths(getMonthKey(date), advanceMonths)
        : [],
    [type, advanceMonths, date],
  );

  const supportsCharge =
    !editingTransaction?.isCharge &&
    (type === 'transfer' ||
      type === 'expense' ||
      type === 'debt_payment' ||
      type === 'lent' ||
      type === 'business_investment' ||
      type === 'business_draw');
  const chargeAmount = supportsCharge ? parseDecimalInput(chargeStr) : 0;
  const chargesBudgetItem = useMemo(
    () =>
      budgetItems.find((b) =>
        /^(item\s*)?charges?$|transfer\s*fee|withdrawal\s*fee/i.test(b.title.trim()),
      ),
    [budgetItems],
  );
  const linkedParentTx = useMemo(
    () =>
      editingTransaction?.isCharge && editingTransaction.relatedTransactionId
        ? transactions.find((t) => t.id === editingTransaction.relatedTransactionId)
        : undefined,
    [editingTransaction, transactions],
  );
  const today = getDateKey();
  const isFutureSchedule = !isEditing && repeatEnabled && date > today;

  const recentBudgetItems = useMemo(() => {
    const recentOrder = new Map<string, number>();
    transactions.forEach((tx, idx) => {
      if (tx.budgetItemId && !recentOrder.has(tx.budgetItemId)) recentOrder.set(tx.budgetItemId, idx);
    });
    return [...budgetItems]
      .filter((b) =>
        type === 'business_investment'
          ? b.category === 'investments'
          : b.category !== 'debts' && b.category !== 'receivables',
      )
      .filter((b) => b.title.toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => (recentOrder.get(a.id) ?? 999) - (recentOrder.get(b.id) ?? 999));
  }, [budgetItems, transactions, search, type]);

  const activeRecurringTemplates = useMemo(
    () => recurringTransactions.filter((r) => r.active).slice(0, 6),
    [recurringTransactions],
  );

  const selectedBudget = budgetItems.find((b) => b.id === budgetItemId);
  const overspendInfo = useMemo(() => {
    if (!selectedBudget || amount <= 0 || isFutureSchedule) return null;
    const prevContribution =
      editingTransaction && editingTransaction.budgetItemId === selectedBudget.id
        ? editingTransaction.amount
        : 0;
    const prog = computeBudgetProgress(
      selectedBudget.plannedAmount,
      Math.max(0, selectedBudget.spentAmount - prevContribution + amount),
    );
    if (prog.overBy > 0) {
      return { title: selectedBudget.title, overBy: prog.overBy };
    }
    return null;
  }, [selectedBudget, amount, isFutureSchedule, editingTransaction]);

  const applyRecurringPreset = (rec: RecurringTransaction) => {
    setAmountStr(String(rec.amount));
    setType(rec.type);
    setAccountId(rec.accountId || accounts[0]?.id || '');
    setToAccountId(rec.toAccountId || accounts[1]?.id || accounts[0]?.id || '');
    setBudgetItemId(rec.budgetItemId || '');
    setPersonId(rec.personId || '');
    setBusinessId(rec.businessId || '');
    setBusinessDrawKind(rec.businessDrawKind || 'income');
    setStreamId(rec.incomeStreamId || '');
    setSourceId(rec.incomeSourceId || '');
    setTaskId(rec.taskId || '');
    setSavingsGoalId(rec.savingsGoalId || '');
    setNote(rec.note || rec.title);
    setChargeStr(rec.chargeAmount ? String(rec.chargeAmount) : '');
    setRepeatEnabled(false);
    setStep(3);
  };

  const pressKey = (k: string) => {
    if (k === 'back') {
      setAmountStr((s) => s.slice(0, -1));
      return;
    }
    if (k === '.') {
      setAmountStr((s) => {
        if (s.includes('.')) return s;
        return s === '' ? '0.' : `${s}.`;
      });
      return;
    }
    setAmountStr((s) => {
      const dotIdx = s.indexOf('.');
      if (dotIdx !== -1) {
        if (s.length - dotIdx - 1 >= 2) return s;
        return s + k;
      }
      if (s.length >= 10) return s;
      if (s === '0') return k;
      return s + k;
    });
  };

  const resetFormState = () => {
    setStep(1);
    setAmountStr('');
    setChargeStr('');
    setBonusStr('');
    setBonusNote('');
    setAdvanceMonths(1);
    setBudgetItemId('');
    setPersonId('');
    setDebtId('');
    setBusinessId('');
    setBusinessDrawKind('income');
    setSourceId('');
    setTaskId('');
    setSavingsGoalId('');
    setDate(getDateKey());
    setDebtDueDate('');
    setNote('');
    setSearch('');
    setNewPersonName('');
    setRepeatEnabled(false);
    setRepeatFrequency('monthly');
    setRepeatTitle('');
    setRepeatAutoPost(true);
    setRepeatReminderDays(2);
  };

  const handleQuickAddPerson = async () => {
    if (!user || !newPersonName.trim() || addingPerson) return;
    setAddingPerson(true);
    try {
      const p = await savePerson(user.uid, { name: newPersonName.trim() });
      setPersonId(p.id);
      setNewPersonName('');
    } finally {
      setAddingPerson(false);
    }
  };

  const handleDeleteExisting = async () => {
    if (!user || !editingTransaction || saving) return;
    setBusyMode('delete');
    try {
      await deleteTransaction(user.uid, editingTransaction);
      resetFormState();
      closeAddSheet();
      pushToast({ message: 'Entry deleted (logged)', tone: 'neutral' });
    } finally {
      setBusyMode(null);
    }
  };

  const handleSave = async () => {
    if (!user || saving || totalAmount <= 0 || !accountId || crossCurrencyTransfer) return;
    setBusyMode('save');
    try {
      const selectedPerson = people.find((p) => p.id === personId);
      const selectedBusiness = businesses.find((b) => b.id === businessId);
      const resolvedBusinessId = businessId || selectedSource?.businessId || undefined;
      const includeDebtDue = type === 'debt_borrowed' || type === 'lent';
      const resolvedSavingsGoalId =
        type === 'expense' || type === 'transfer' || type === 'business_investment'
          ? savingsGoalId || undefined
          : undefined;
      const allowIncomeLink = type === 'income' || type === 'lent_repayment';
      const resolvedStreamId = allowIncomeLink ? streamId || undefined : undefined;
      const resolvedSourceId = allowIncomeLink ? sourceId || undefined : undefined;
      const resolvedBonusAmount = bonusAmount > 0 ? bonusAmount : undefined;
      const resolvedBonusNote = resolvedBonusAmount && bonusNote.trim() ? bonusNote.trim() : undefined;
      const resolvedAdvanceMonths = type === 'income' && advanceMonths > 1 ? advanceMonths : undefined;
      const resolvedCoveredMonths =
        resolvedAdvanceMonths && coveredMonthsPreview.length > 0 ? coveredMonthsPreview : undefined;

      if (editingTransaction) {
        const res = await updateTransaction(
          user.uid,
          editingTransaction,
          {
            type,
            amount: totalAmount,
            accountId,
            toAccountId: type === 'transfer' ? toAccountId : undefined,
            date,
            budgetItemId: budgetItemId || undefined,
            personId: personId || undefined,
            personName: selectedPerson?.name || selectedDebt?.personName,
            debtId: debtId || undefined,
            businessId: resolvedBusinessId,
            businessName: selectedBusiness?.name,
            businessDrawKind: type === 'business_draw' ? businessDrawKind : undefined,
            taskId: taskId || undefined,
            savingsGoalId: resolvedSavingsGoalId,
            incomeStreamId: resolvedStreamId,
            incomeSourceId: resolvedSourceId,
            bonusAmount: resolvedBonusAmount,
            bonusNote: resolvedBonusNote,
            advanceMonths: resolvedAdvanceMonths,
            coveredMonths: resolvedCoveredMonths,
            debtDueDate: includeDebtDue ? debtDueDate || undefined : undefined,
            note: note.trim() || undefined,
            chargeAmount: chargeAmount > 0 ? chargeAmount : undefined,
            chargesBudgetItemId: chargesBudgetItem?.id,
            currency: walletCurrency,
            notificationPrefs: profile?.notificationPrefs,
          },
          debts,
          tasks,
        );
        resetFormState();
        closeAddSheet();
        pushToast({
          message:
            res.overspentBy && res.overspentBy > 0 && res.budgetTitle
              ? `Entry updated · ${res.budgetTitle} over by ${displayFx.format(res.overspentBy, 'RWF')}`
              : chargeAmount > 0
                ? `Entry updated (+ ${formatMoney(chargeAmount, walletCurrency)} item charges)`
                : 'Entry updated',
          tone: res.overspentBy && res.overspentBy > 0 ? 'warning' : 'success',
        });
        return;
      }

      const scheduleLabel =
        repeatTitle.trim() ||
        note.trim() ||
        selectedBudget?.title ||
        selectedPerson?.name ||
        selectedDebt?.personName ||
        selectedBusiness?.name ||
        strings.add.types[type];

      if (repeatEnabled && date > today) {
        await saveRecurringTransaction(user.uid, {
          title: scheduleLabel,
          type,
          amount: totalAmount,
          accountId,
          toAccountId: type === 'transfer' ? toAccountId : undefined,
          budgetItemId: budgetItemId || undefined,
          personId: personId || undefined,
          businessId: resolvedBusinessId,
          businessDrawKind: type === 'business_draw' ? businessDrawKind : undefined,
          incomeStreamId: type === 'income' ? resolvedStreamId : undefined,
          incomeSourceId: type === 'income' ? resolvedSourceId : undefined,
          taskId: taskId || undefined,
          savingsGoalId: resolvedSavingsGoalId,
          note: note.trim() || undefined,
          chargeAmount: chargeAmount > 0 ? chargeAmount : undefined,
          frequency: repeatFrequency,
          nextDueDate: date,
          reminderDaysBefore: repeatReminderDays,
          autoPost: repeatAutoPost,
          active: true,
        });
        resetFormState();
        closeAddSheet();
        pushToast({
          message: `Scheduled ${scheduleLabel} for ${date}`,
          tone: 'success',
        });
        return;
      }

      const res = await recordTransaction(
        user.uid,
        {
          type,
          amount: totalAmount,
          accountId,
          toAccountId: type === 'transfer' ? toAccountId : undefined,
          date,
          budgetItemId: budgetItemId || undefined,
          personId: personId || undefined,
          personName: selectedPerson?.name || selectedDebt?.personName,
          debtId: debtId || undefined,
          businessId: resolvedBusinessId,
          businessName: selectedBusiness?.name,
          businessDrawKind: type === 'business_draw' ? businessDrawKind : undefined,
          taskId: taskId || undefined,
          savingsGoalId: resolvedSavingsGoalId,
          incomeStreamId: resolvedStreamId,
          incomeSourceId: resolvedSourceId,
          bonusAmount: resolvedBonusAmount,
          bonusNote: resolvedBonusNote,
          advanceMonths: resolvedAdvanceMonths,
          coveredMonths: resolvedCoveredMonths,
          debtDueDate: includeDebtDue ? debtDueDate || undefined : undefined,
          note: note.trim() || (repeatEnabled ? scheduleLabel : undefined),
          chargeAmount: chargeAmount > 0 ? chargeAmount : undefined,
          chargesBudgetItemId: chargesBudgetItem?.id,
          currency: walletCurrency,
          notificationPrefs: profile?.notificationPrefs,
        },
        debts,
        tasks,
      );

      if (repeatEnabled) {
        const nextDueDate = advanceDueDate(date, repeatFrequency) || date;
        await saveRecurringTransaction(user.uid, {
          title: scheduleLabel,
          type,
          amount: totalAmount,
          accountId,
          toAccountId: type === 'transfer' ? toAccountId : undefined,
          budgetItemId: budgetItemId || undefined,
          personId: personId || undefined,
          businessId: resolvedBusinessId,
          businessDrawKind: type === 'business_draw' ? businessDrawKind : undefined,
          incomeStreamId: type === 'income' ? resolvedStreamId : undefined,
          incomeSourceId: type === 'income' ? resolvedSourceId : undefined,
          taskId: taskId || undefined,
          savingsGoalId: resolvedSavingsGoalId,
          note: note.trim() || undefined,
          chargeAmount: chargeAmount > 0 ? chargeAmount : undefined,
          frequency: repeatFrequency,
          nextDueDate,
          lastProcessedDate: date,
          reminderDaysBefore: repeatReminderDays,
          autoPost: repeatAutoPost,
          active: true,
        });
      }

      const repeatFreqLabel = repeatFrequency;
      resetFormState();
      closeAddSheet();
      const baseMsg =
        res.budgetTitle && res.budgetRemaining !== undefined
          ? res.budgetRemaining >= 0
            ? `${res.budgetTitle}: ${displayFx.format(res.budgetRemaining, 'RWF')} left`
            : `${res.budgetTitle}: ${displayFx.format(Math.abs(res.budgetRemaining), 'RWF')} over`
          : `Saved ${formatMoney(totalAmount, walletCurrency, { withSymbol: true })}`;
      const withBonusMsg =
        resolvedBonusAmount && resolvedBonusAmount > 0
          ? `${baseMsg} (incl. ${formatMoney(resolvedBonusAmount, walletCurrency)} bonus)`
          : baseMsg;
      const withFeeMsg =
        chargeAmount > 0
          ? `${withBonusMsg} (+ ${formatMoney(chargeAmount, walletCurrency)} item charges)`
          : withBonusMsg;

      pushToast({
        message: repeatEnabled ? `${withFeeMsg} · Repeats ${repeatFreqLabel}` : withFeeMsg,
        tone: res.overspentBy && res.overspentBy > 0 ? 'warning' : 'success',
        undoLabel: 'Undo',
        onUndo: async () => {
          await deleteTransaction(user.uid, res.transaction);
          pushToast({ message: 'Entry removed', tone: 'neutral' });
        },
      });
    } finally {
      setBusyMode(null);
    }
  };

  const saveLabel = isEditing
    ? 'Save changes'
    : isFutureSchedule
      ? `Schedule ${formatMoney(totalAmount, walletCurrency, { withSymbol: true })}`
      : repeatEnabled
        ? `Save & repeat ${formatMoney(totalAmount, walletCurrency, { withSymbol: true })}`
        : `${strings.add.save} ${formatMoney(totalAmount, walletCurrency, { withSymbol: true })}`;

  return (
    <BottomSheet
      open={open}
      onClose={closeAddSheet}
      title={isEditing ? 'Edit entry' : strings.add.title}
      footer={
        <div className="flex items-center gap-2">
          {isEditing && editingTransaction && (
            <>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleDeleteExisting()}
                aria-label="Delete entry"
                title="Delete entry"
                className="min-h-[48px] min-w-[44px] shrink-0 flex items-center justify-center rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40"
              >
                {busyMode === 'delete' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4" />
                )}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  openDuplicateTransaction(editingTransaction);
                  pushToast({ message: 'Copied entry details for today', tone: 'neutral' });
                }}
                aria-label="Duplicate entry"
                title="Duplicate as new entry"
                className="min-h-[48px] px-3 shrink-0 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50 disabled:opacity-40"
              >
                <Copy className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Duplicate</span>
              </button>
            </>
          )}
          {step > 1 && (
            <button
              type="button"
              disabled={saving}
              onClick={() => setStep((step - 1) as 1 | 2)}
              className="flex-1 min-h-[48px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 disabled:opacity-40"
            >
              Back
            </button>
          )}
          {step < 3 ? (
            <button
              type="button"
              disabled={step === 1 && totalAmount <= 0}
              onClick={() => setStep((step + 1) as 2 | 3)}
              className="flex-1 min-h-[48px] rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] disabled:opacity-40 text-white text-sm font-semibold transition-colors"
            >
              Continue
            </button>
          ) : (
            <button
              type="button"
              disabled={saving || totalAmount <= 0 || !accountId || crossCurrencyTransfer}
              onClick={handleSave}
              className="flex-1 min-h-[48px] rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] disabled:opacity-40 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
            >
              {busyMode === 'save' && <Loader2 className="w-4 h-4 animate-spin" />}
              {busyMode === 'save' ? 'Saving...' : saveLabel}
            </button>
          )}
        </div>
      }
    >
      {/* Amount Display */}
      <div className="text-center pb-4 border-b border-slate-100 dark:border-slate-800">
        <div className="text-xs text-slate-500 dark:text-slate-400">
          {walletCurrency} · Step {step} of 3
          {type === 'income' && bonusAmount > 0 ? ' · Base amount' : ''}
        </div>
        <button
          type="button"
          onClick={() => setStep(1)}
          className="mt-1 font-money text-4xl font-bold tracking-tight text-slate-900 dark:text-slate-100 hover:text-[#0D7A5F] transition-colors"
        >
          {amountStr.includes('.')
            ? (() => {
                const [intRaw, decRaw = ''] = amountStr.split('.');
                const intNum = parseInt(intRaw || '0', 10) || 0;
                return `${formatMoney(intNum, walletCurrency)}.${decRaw}`;
              })()
            : formatMoney(amount, walletCurrency)}
        </button>
        {bonusAmount > 0 && (
          <div className="mt-1 text-xs font-money text-[#0D7A5F] dark:text-emerald-400">
            + {formatMoney(bonusAmount, walletCurrency)} bonus = {formatMoney(totalAmount, walletCurrency, { withSymbol: true })} total
          </div>
        )}
        {walletCurrency !== currency && totalAmount > 0 && (
          <div className="mt-0.5 text-xs font-money text-slate-500 dark:text-slate-400">
            ≈ {displayFx.format(totalAmount, walletCurrency, { withSymbol: true })}
          </div>
        )}
        {isEditing && (
          <div className="mt-1.5 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="text-[11px] font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline"
            >
              Edit amount
            </button>
            <span className="text-slate-300 dark:text-slate-600">·</span>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="text-[11px] font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline"
            >
              Type: {strings.add.types[type]}
            </button>
          </div>
        )}
      </div>

      {/* Step 1: Big Numeric Keypad */}
      {step === 1 && (
        <div className="mt-4">
          <div className="grid grid-cols-3 gap-2">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'].map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => pressKey(k)}
                className="min-h-[54px] rounded-xl bg-slate-100 dark:bg-slate-800/80 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-[0.97] text-lg font-semibold font-money text-slate-900 dark:text-slate-100 flex items-center justify-center transition-transform"
              >
                {k === 'back' ? <Delete className="w-5 h-5" /> : k}
              </button>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-4 gap-2">
            {[1000, 5000, 10000, 50000].map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setAmountStr(String(truncateTo2Decimals(amount + q)))}
                className="min-h-[36px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-money text-slate-600 dark:text-slate-300"
              >
                +{formatMoney(q, walletCurrency, { compact: true })}
              </button>
            ))}
          </div>

          {!isEditing && activeRecurringTemplates.length > 0 && (
            <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-2 flex items-center gap-1.5">
                <Repeat className="w-3.5 h-3.5 text-[#0D7A5F]" />
                Scheduled presets
              </div>
              <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
                {activeRecurringTemplates.map((rec) => {
                  const recCur = displayFx.getAccountCurrency(rec.accountId);
                  return (
                  <button
                    key={rec.id}
                    type="button"
                    onClick={() => applyRecurringPreset(rec)}
                    className="min-h-[36px] px-3 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0"
                  >
                    {rec.title} · <span className="font-money">{displayFx.format(rec.amount, recCur, { compact: true })}</span>
                  </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Step 2: Transaction Type Grid */}
      {step === 2 && (
        <div className="mt-4 grid grid-cols-3 gap-2">
          {TX_TYPES.map((item) => {
            const Icon = item.icon;
            const active = type === item.type;
            return (
              <button
                key={item.type}
                type="button"
                onClick={() => {
                  setType(item.type);
                  setStep(3);
                }}
                className={`min-h-[72px] rounded-xl border p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors ${
                  active
                    ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-xs font-medium whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Step 3: Target, Account & Repeat Schedule */}
      {step === 3 && (
        <div className="mt-4 space-y-4">
          {/* Expense / Investment budget target */}
          {(type === 'expense' || type === 'business_investment') && (
            <div>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search budget item..."
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm mb-2.5"
              />
              <div className="flex flex-wrap gap-2 max-h-36 overflow-y-auto">
                <button
                  type="button"
                  onClick={() => setBudgetItemId('')}
                  className={`min-h-[38px] px-3 rounded-lg text-xs font-medium border ${
                    budgetItemId === ''
                      ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Unbudgeted
                </button>
                {recentBudgetItems.map((bi) => (
                  <button
                    key={bi.id}
                    type="button"
                    onClick={() => {
                      setBudgetItemId(bi.id);
                      if (bi.businessId) setBusinessId(bi.businessId);
                      if (bi.savingsGoalId) setSavingsGoalId(bi.savingsGoalId);
                    }}
                    className={`min-h-[38px] px-3 rounded-lg text-xs font-medium border ${
                      budgetItemId === bi.id
                        ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {bi.title}
                  </button>
                ))}
              </div>
              {overspendInfo && (
                <div className="mt-2.5 flex items-center gap-2 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>
                    {overspendInfo.title} goes over by {displayFx.format(overspendInfo.overBy, 'RWF')}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Income stream, source, advance months & bonus */}
          {type === 'income' && (
            <div className="space-y-3">
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1.5">Income stream</div>
                <div className="flex flex-wrap gap-2">
                  {incomeStreams.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setStreamId(s.id);
                        setSourceId('');
                      }}
                      className={`min-h-[38px] px-3 rounded-lg text-xs font-medium border ${
                        streamId === s.id
                          ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {s.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setStreamId('');
                      setSourceId('');
                    }}
                    className={`min-h-[38px] px-3 rounded-lg text-xs font-medium border ${
                      streamId === ''
                        ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    Other
                  </button>
                </div>
              </div>
              {streamId && incomeSources.some((src) => src.streamId === streamId) && (
                <div>
                  <div className="text-xs font-medium text-slate-500 mb-1.5">Source</div>
                  <div className="flex flex-wrap gap-2">
                    {incomeSources
                      .filter((src) => src.streamId === streamId)
                      .map((src) => (
                        <button
                          key={src.id}
                          type="button"
                          onClick={() => {
                            setSourceId(src.id);
                            if (src.businessId) setBusinessId(src.businessId);
                          }}
                          className={`min-h-[38px] px-3 rounded-lg text-xs font-medium border ${
                            sourceId === src.id
                              ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                              : 'border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {src.name}
                        </button>
                      ))}
                  </div>
                </div>
              )}

              {/* Advance months covered */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Months covered
                  </span>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setAdvanceMonths(m)}
                        className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium border ${
                          advanceMonths === m
                            ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {m} mo{m > 1 ? 's' : ''}
                      </button>
                    ))}
                    <div className="flex items-center border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setAdvanceMonths((v) => Math.max(1, v - 1))}
                        className="min-h-[34px] w-7 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                        aria-label="Decrease months covered"
                      >
                        -
                      </button>
                      <span className="px-2 text-xs font-money text-slate-800 dark:text-slate-200">
                        {advanceMonths}
                      </span>
                      <button
                        type="button"
                        onClick={() => setAdvanceMonths((v) => Math.min(24, v + 1))}
                        className="min-h-[34px] w-7 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                        aria-label="Increase months covered"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
                {advanceMonths > 1 && coveredMonthsPreview.length > 1 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-[#0D7A5F] dark:text-emerald-400">
                      Covers {formatMonthLabel(coveredMonthsPreview[0])} –{' '}
                      {formatMonthLabel(coveredMonthsPreview[coveredMonthsPreview.length - 1])} (
                      {advanceMonths} months) · allocates{' '}
                      <span className="font-money">
                        {formatMoney(truncateTo2Decimals(amount / advanceMonths), walletCurrency)}
                      </span>
                      /mo
                    </div>
                    {unitStreamAmount > 0 &&
                      toWalletFromRwf(unitStreamAmount * advanceMonths) !== amount && (
                        <button
                          type="button"
                          onClick={() =>
                            setAmountStr(String(toWalletFromRwf(unitStreamAmount * advanceMonths)))
                          }
                          className="text-[11px] font-medium text-[#0D7A5F] dark:text-emerald-400 underline"
                        >
                          Use {advanceMonths} × {formatMoney(toWalletFromRwf(unitStreamAmount), walletCurrency)} ={' '}
                          {formatMoney(toWalletFromRwf(unitStreamAmount * advanceMonths), walletCurrency)}
                        </button>
                      )}
                  </div>
                )}
              </div>

              {/* Bonus on salary */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="tx-bonus-input" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Bonus on salary (optional)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      id="tx-bonus-input"
                      type="text"
                      inputMode="decimal"
                      value={bonusStr}
                      onChange={(e) => setBonusStr(sanitizeDecimalInput(e.target.value, { maxIntDigits: 10 }))}
                      placeholder="0"
                      className="w-28 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-right text-xs font-money"
                    />
                    <span className="text-[11px] text-slate-400 font-money">{walletCurrency}</span>
                  </div>
                </div>
                {bonusAmount > 0 && (
                  <div className="space-y-1.5">
                    <input
                      type="text"
                      value={bonusNote}
                      onChange={(e) => setBonusNote(e.target.value)}
                      placeholder="Bonus label (e.g. Performance bonus, 13th month)"
                      className="w-full min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
                    />
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-money">
                      Base {formatMoney(amount, walletCurrency)} + Bonus {formatMoney(bonusAmount, walletCurrency)} = Total {formatMoney(totalAmount, walletCurrency, { withSymbol: true })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Debt / Receivable person & owed salary selector */}
          {(type === 'debt_borrowed' ||
            type === 'debt_payment' ||
            type === 'lent' ||
            type === 'lent_repayment') && (
            <div className="space-y-2.5">
              {type === 'lent_repayment' && openTheyOweDebts.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-500">Select receivable to collect</div>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {openTheyOweDebts.map((d) => {
                      const dStream = d.incomeStreamId ? incomeStreams.find((s) => s.id === d.incomeStreamId) : undefined;
                      const dSource = d.incomeSourceId ? incomeSources.find((s) => s.id === d.incomeSourceId) : undefined;
                      const active = debtId === d.id;
                      return (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => {
                            setDebtId(d.id);
                            setPersonId(d.personId || '');
                            setBusinessId(d.businessId || '');
                            setStreamId(d.incomeStreamId || '');
                            setSourceId(d.incomeSourceId || '');
                            if (amount <= 0 && d.remainingBalance > 0) {
                              setAmountStr(String(toWalletFromRwf(d.remainingBalance)));
                            }
                          }}
                          className={`w-full text-left px-3 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                            active
                              ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-medium">{d.personName}</span>
                            {(d.kind === 'salary' || dStream || dSource) && (
                              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                {' '}· {dSource?.name || dStream?.name || 'Salary'}
                              </span>
                            )}
                            {d.delayStatus === 'delayed' && (
                              <span className="text-[11px] text-amber-600 dark:text-amber-400"> · Delayed</span>
                            )}
                          </div>
                          <span className="font-money shrink-0">{displayFx.format(d.remainingBalance, 'RWF')} left</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {isSalaryRepayment && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="tx-repay-bonus-input" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Bonus on payout (optional)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="tx-repay-bonus-input"
                        type="text"
                        inputMode="decimal"
                        value={bonusStr}
                        onChange={(e) => setBonusStr(sanitizeDecimalInput(e.target.value, { maxIntDigits: 10 }))}
                        placeholder="0"
                        className="w-28 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-right text-xs font-money"
                      />
                      <span className="text-[11px] text-slate-400 font-money">{walletCurrency}</span>
                    </div>
                  </div>
                  {bonusAmount > 0 && (
                    <input
                      type="text"
                      value={bonusNote}
                      onChange={(e) => setBonusNote(e.target.value)}
                      placeholder="Bonus label (optional)"
                      className="w-full min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
                    />
                  )}
                </div>
              )}

              <div className="text-xs font-medium text-slate-500">Person</div>
              <div className="flex flex-wrap gap-2">
                {selectablePeople.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setPersonId(p.id);
                      if (type === 'lent_repayment') {
                        const match = openTheyOweDebts.find((d) => d.personId === p.id);
                        setDebtId(match?.id || '');
                      }
                    }}
                    className={`min-h-[38px] px-3 rounded-lg text-xs font-medium border ${
                      personId === p.id
                        ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newPersonName}
                  onChange={(e) => setNewPersonName(e.target.value)}
                  placeholder="New person name"
                  className="flex-1 min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
                />
                <button
                  type="button"
                  disabled={addingPerson || !newPersonName.trim()}
                  onClick={handleQuickAddPerson}
                  className="min-h-[40px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50"
                >
                  {addingPerson ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  {addingPerson ? 'Adding...' : 'Add'}
                </button>
              </div>
              {(type === 'debt_borrowed' || type === 'lent') && (
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Due date (optional)</label>
                  <input
                    type="date"
                    value={debtDueDate}
                    onChange={(e) => setDebtDueDate(e.target.value)}
                    className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
                  />
                </div>
              )}
              {type === 'debt_payment' &&
                debts
                  .filter((d) => d.direction === 'iOwe' && d.status === 'open' && d.businessId)
                  .map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => {
                        setBusinessId(d.businessId || '');
                        setPersonId('');
                      }}
                      className={`w-full text-left px-3 py-2 rounded-xl border text-xs ${
                        businessId === d.businessId
                          ? 'border-[#0D7A5F] bg-[#0D7A5F]/10'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {d.personName} · {displayFx.format(d.remainingBalance, 'RWF')} left
                    </button>
                  ))}
            </div>
          )}

          {/* Business selector for biz in / out */}
          {(type === 'business_investment' || type === 'business_draw') && (
            <div className="space-y-3">
              <div className="text-xs font-medium text-slate-500">Business</div>
              <div className="flex flex-wrap gap-2">
                {selectableBusinesses.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setBusinessId(b.id)}
                    className={`min-h-[38px] px-3 rounded-lg text-xs font-medium border ${
                      businessId === b.id
                        ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {b.name}
                  </button>
                ))}
              </div>
              {type === 'business_draw' && (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setBusinessDrawKind('income')}
                    className={`min-h-[42px] rounded-xl border text-xs font-medium ${
                      businessDrawKind === 'income'
                        ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    Profit / Income
                  </button>
                  <button
                    type="button"
                    onClick={() => setBusinessDrawKind('loan')}
                    className={`min-h-[42px] rounded-xl border text-xs font-medium ${
                      businessDrawKind === 'loan'
                        ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    Loan to me
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Optional Savings Goal Link */}
          {(type === 'expense' || type === 'transfer' || type === 'business_investment') &&
            selectableSavingsGoals.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                  <PiggyBank className="w-3.5 h-3.5 text-[#0D7A5F]" />
                  Savings goal (optional)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSavingsGoalId('')}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-medium border ${
                      savingsGoalId === ''
                        ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    None
                  </button>
                  {selectableSavingsGoals.map((goal) => {
                    const biz = goal.businessId
                      ? businesses.find((b) => b.id === goal.businessId)
                      : undefined;
                    return (
                      <button
                        key={goal.id}
                        type="button"
                        onClick={() => {
                          setSavingsGoalId(goal.id);
                          if (goal.businessId) setBusinessId(goal.businessId);
                          if (type === 'expense') {
                            const matchedBi = budgetItems.find(
                              (b) => b.savingsGoalId === goal.id || b.id === goal.budgetItemId,
                            );
                            if (matchedBi) setBudgetItemId(matchedBi.id);
                          }
                        }}
                        className={`min-h-[36px] px-3 rounded-lg text-xs font-medium border ${
                          savingsGoalId === goal.id
                            ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                            : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {goal.title}
                        {biz ? ` (${biz.name})` : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

          {/* Account & Date */}
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">
                {type === 'transfer' ? 'From wallet' : 'Wallet'}
              </label>
              {selectableAccounts.length === 0 ? (
                <button
                  type="button"
                  disabled={creatingWallet || !user}
                  onClick={async () => {
                    if (!user || creatingWallet) return;
                    setCreatingWallet(true);
                    try {
                      const created = await createOrUpdateAccount(user.uid, {
                        name: 'Cash',
                        type: 'cash',
                        currency,
                        openingBalance: 0,
                      });
                      setAccountId(created.id);
                      pushToast({ message: 'Created Cash wallet', tone: 'success' });
                    } catch (err) {
                      pushToast({
                        message: err instanceof Error ? err.message : 'Could not create wallet',
                        tone: 'error',
                      });
                    } finally {
                      setCreatingWallet(false);
                    }
                  }}
                  className="w-full min-h-[42px] rounded-xl border border-dashed border-[#0D7A5F] text-[#0D7A5F] dark:text-emerald-400 px-2.5 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  {creatingWallet ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  {creatingWallet ? 'Creating...' : 'Create Cash wallet'}
                </button>
              ) : (
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                >
                  {selectableAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({formatMoney(a.currentBalance, a.currency || 'RWF', { compact: true })})
                    </option>
                  ))}
                </select>
              )}
            </div>
            {type === 'transfer' ? (
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">To wallet</label>
                <select
                  value={toAccountId}
                  onChange={(e) => setToAccountId(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                >
                  {selectableAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency || 'RWF'})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">
                  {repeatEnabled ? 'Start / due date' : 'Date'}
                </label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
                />
              </div>
            )}
          </div>

          {crossCurrencyTransfer && (
            <div className="flex items-center gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>
                Transfers require matching wallet currencies ({walletCurrency} → {toWalletCurrency} cannot transfer 1:1). Record separate entries instead.
              </span>
            </div>
          )}

          {type === 'transfer' && (repeatEnabled || isEditing) && (
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">
                {repeatEnabled ? 'Start / due date' : 'Date'}
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
              />
            </div>
          )}

          {/* Linked Charge Banner (when editing a charge entry directly) */}
          {editingTransaction?.isCharge && (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 px-3 py-2 text-xs">
              <div className="text-amber-900 dark:text-amber-200">
                <div className="font-semibold">Item charges</div>
                <div className="text-[11px] opacity-80">
                  Connected charge expense
                </div>
              </div>
              {linkedParentTx && (
                <button
                  type="button"
                  onClick={() => openEditTransaction(linkedParentTx)}
                  className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#131922] border border-amber-200 dark:border-amber-800 text-[11px] font-semibold text-amber-800 dark:text-amber-300 shrink-0"
                >
                  Open main entry
                </button>
              )}
            </div>
          )}

          {/* Transfer / Withdrawal Charge Input */}
          {supportsCharge && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="tx-charge-input"
                  className="text-[11px] font-medium text-slate-600 dark:text-slate-300"
                >
                  Transfer / withdrawal charge (optional)
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    id="tx-charge-input"
                    type="text"
                    inputMode="decimal"
                    value={chargeStr}
                    onChange={(e) => setChargeStr(sanitizeDecimalInput(e.target.value, { maxIntDigits: 9 }))}
                    placeholder="0"
                    className="w-28 min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-right text-xs font-money"
                  />
                  <span className="text-[11px] text-slate-400 font-money">{walletCurrency}</span>
                </div>
              </div>
              {chargeAmount > 0 && (
                <div className="mt-1.5 text-[11px] text-[#0D7A5F] dark:text-emerald-400">
                  Recorded in spending as Item charges{chargesBudgetItem ? ` · ${chargesBudgetItem.title}` : ''} and linked to this entry.
                </div>
              )}
            </div>
          )}

          {/* Note & Optional Task */}
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Note (optional)"
              className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
            />
            <select
              value={taskId}
              onChange={(e) => setTaskId(e.target.value)}
              className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
            >
              <option value="">No task link</option>
              {tasks
                .filter((t) => t.status !== 'done' || t.id === taskId)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
            </select>
          </div>

          {/* Recurring Schedule Toggle & Options */}
          {!isEditing && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Repeat className="w-4 h-4 text-[#0D7A5F]" />
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Repeat schedule
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={repeatEnabled}
                  onClick={() => setRepeatEnabled((v) => !v)}
                  className={`min-h-[32px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                    repeatEnabled
                      ? 'bg-[#0D7A5F] text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {repeatEnabled ? 'On' : 'Off'}
                </button>
              </div>

              {repeatEnabled && (
                <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <input
                    type="text"
                    value={repeatTitle}
                    onChange={(e) => setRepeatTitle(e.target.value)}
                    placeholder="Schedule name (e.g. Monthly rent, Spotify)"
                    className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
                  />

                  <div className="grid grid-cols-4 gap-1.5">
                    {FREQUENCIES.map((f) => (
                      <button
                        key={f.value}
                        type="button"
                        onClick={() => setRepeatFrequency(f.value)}
                        className={`min-h-[36px] rounded-lg border text-xs font-medium ${
                          repeatFrequency === f.value
                            ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setRepeatAutoPost(true)}
                      className={`min-h-[36px] rounded-lg border text-xs font-medium ${
                        repeatAutoPost
                          ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Auto-post on due date
                    </button>
                    <button
                      type="button"
                      onClick={() => setRepeatAutoPost(false)}
                      className={`min-h-[36px] rounded-lg border text-xs font-medium ${
                        !repeatAutoPost
                          ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Prompt on Home
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="tx-repeat-reminder" className="text-[11px] text-slate-500">
                      Automated reminder
                    </label>
                    <select
                      id="tx-repeat-reminder"
                      value={repeatReminderDays}
                      onChange={(e) => setRepeatReminderDays(Number(e.target.value))}
                      className="min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                    >
                      <option value={0}>On due date</option>
                      <option value={1}>1 day before</option>
                      <option value={2}>2 days before</option>
                      <option value={3}>3 days before</option>
                      <option value={7}>1 week before</option>
                    </select>
                  </div>

                  {isFutureSchedule && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Starts {date}. Wallet updates on the due date.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </BottomSheet>
  );
};
