import {
  CURRENCY_META,
  type Account,
  type BudgetItem,
  type BudgetItemStatus,
  type CurrencyCode,
  type Debt,
  type IncomeFrequency,
  type IncomeStream,
  type RecurringTransaction,
  type Subtask,
  type Transaction,
  type TransactionType,
} from './schemas';

/**
 * Truncates a finite number to at most 2 decimal places WITHOUT rounding up.
 * Example: 12.999 -> 12.99, 12.5 -> 12.5, 12 -> 12.
 */
export function truncateTo2Decimals(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const sign = value < 0 ? -1 : 1;
  const truncated = Math.trunc(Math.abs(value) * 100 + 1e-9) / 100;
  return truncated === 0 ? 0 : sign * truncated;
}

/**
 * Sanitizes a user decimal input string while keeping at most one dot and up to 2 fractional digits (no rounding).
 */
export function sanitizeDecimalInput(
  raw: string,
  options?: { allowNegative?: boolean; maxIntDigits?: number },
): string {
  const allowNegative = options?.allowNegative ?? false;
  const maxIntDigits = options?.maxIntDigits ?? 12;
  let s = raw.replace(/,/g, '').trim();
  let negative = false;
  if (allowNegative && s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  }
  s = s.replace(/[^0-9.]/g, '');
  const dotIdx = s.indexOf('.');
  if (dotIdx !== -1) {
    const intPart = s.slice(0, dotIdx).slice(0, maxIntDigits);
    const decPart = s.slice(dotIdx + 1).replace(/\./g, '').slice(0, 2);
    return `${negative ? '-' : ''}${intPart}.${decPart}`;
  }
  return `${negative ? '-' : ''}${s.slice(0, maxIntDigits)}`;
}

/**
 * Parses a decimal string or number into a finite number truncated to at most 2 decimal places without rounding up.
 */
export function parseDecimalInput(
  raw: string | number,
  options?: { allowNegative?: boolean },
): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 0;
    const v = truncateTo2Decimals(raw);
    return !options?.allowNegative && v < 0 ? 0 : v;
  }
  const trimmed = raw.trim();
  if (!options?.allowNegative && trimmed.startsWith('-')) return 0;
  const sanitized = sanitizeDecimalInput(trimmed, { allowNegative: options?.allowNegative });
  if (!sanitized || sanitized === '-' || sanitized === '.' || sanitized === '-.') return 0;
  const parsed = Number(sanitized);
  if (!Number.isFinite(parsed)) return 0;
  const truncated = truncateTo2Decimals(parsed);
  return !options?.allowNegative && truncated < 0 ? 0 : truncated;
}

/**
 * Format money in currency units, keeping up to 2 decimals without rounding up.
 * Example: 150000 -> "150,000" (or "150k" when compact), 1500.75 -> "1,500.75", 1500.999 -> "1,500.99".
 */
export function formatMoney(
  amount: number,
  currency: CurrencyCode = 'RWF',
  options?: { compact?: boolean; withSymbol?: boolean; signed?: boolean },
): string {
  const meta = CURRENCY_META[currency] ?? CURRENCY_META.RWF;
  const truncated = truncateTo2Decimals(amount);
  const isNeg = truncated < 0;
  const major = Math.abs(truncated);

  let formatted: string;
  if (options?.compact && major >= 1000) {
    const k = truncateTo2Decimals(major / 1000);
    formatted = `${k}k`;
  } else {
    formatted = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(major);
  }

  const signPrefix = isNeg ? '-' : options?.signed && truncated > 0 ? '+' : '';
  if (options?.withSymbol) {
    return meta.decimals === 0
      ? `${signPrefix}${formatted} ${meta.symbol}`
      : `${signPrefix}${meta.symbol}${formatted}`;
  }
  return `${signPrefix}${formatted}`;
}

export function getMonthKey(date: Date | string = new Date()): string {
  if (typeof date === 'string') {
    if (/^\d{4}-\d{2}/.test(date)) return date.slice(0, 7);
    const parsed = new Date(date);
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}`;
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function getDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function shiftMonth(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 1));
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Computes account balance deltas caused by a transaction.
 * Preserves up to 2 decimals without rounding up.
 */
export function getAccountDeltas(tx: Pick<Transaction, 'type' | 'amount' | 'accountId' | 'toAccountId'>): Record<string, number> {
  const deltas: Record<string, number> = {};
  const amt = truncateTo2Decimals(tx.amount);
  const add = (id: string, delta: number) => {
    deltas[id] = truncateTo2Decimals((deltas[id] ?? 0) + delta);
  };

  switch (tx.type) {
    case 'expense':
    case 'debt_payment':
    case 'lent':
    case 'business_investment':
      add(tx.accountId, -amt);
      break;
    case 'income':
    case 'debt_borrowed':
    case 'lent_repayment':
    case 'business_draw':
      add(tx.accountId, amt);
      break;
    case 'transfer':
      add(tx.accountId, -amt);
      if (tx.toAccountId) {
        add(tx.toAccountId, amt);
      }
      break;
  }
  return deltas;
}

/**
 * Computes remaining and status for a budget item.
 */
export function computeBudgetProgress(plannedAmount: number, spentAmount: number, isCarried = false): {
  remaining: number;
  overBy: number;
  pct: number;
  status: BudgetItemStatus;
} {
  const planned = truncateTo2Decimals(plannedAmount);
  const spent = truncateTo2Decimals(spentAmount);
  const remaining = truncateTo2Decimals(planned - spent);
  const overBy = remaining < 0 ? truncateTo2Decimals(Math.abs(remaining)) : 0;
  const pct = planned > 0 ? Math.min(100, truncateTo2Decimals((spent / planned) * 100)) : spent > 0 ? 100 : 0;

  let status: BudgetItemStatus = 'planned';
  if (spent >= planned && planned > 0) {
    status = 'done';
  } else if (spent > 0) {
    status = 'partial';
  } else if (isCarried) {
    status = 'carried';
  }

  return { remaining, overBy, pct, status };
}

export type CategoryLimitLevel = 'none' | 'ok' | 'warning' | 'over';

/**
 * Computes progress and warning level for a category-level monthly budget limit.
 * - 'ok': below 80% of limit
 * - 'warning': 80% to 100% of limit
 * - 'over': spent strictly exceeds limit
 * - 'none': no limit configured (limitAmount <= 0)
 */
export function computeCategoryLimitProgress(
  spentAmount: number,
  limitAmount: number | undefined | null,
): {
  limit: number;
  spent: number;
  remaining: number;
  overBy: number;
  pct: number;
  rawPct: number;
  level: CategoryLimitLevel;
} {
  const spent = Math.max(0, truncateTo2Decimals(spentAmount));
  const limit = Math.max(0, truncateTo2Decimals(limitAmount ?? 0));

  if (limit <= 0) {
    return {
      limit: 0,
      spent,
      remaining: 0,
      overBy: 0,
      pct: 0,
      rawPct: 0,
      level: 'none',
    };
  }

  const rawPct = truncateTo2Decimals((spent / limit) * 100);
  const pct = Math.min(100, rawPct);
  const remaining = Math.max(0, truncateTo2Decimals(limit - spent));
  const overBy = spent > limit ? truncateTo2Decimals(spent - limit) : 0;

  let level: CategoryLimitLevel = 'ok';
  if (spent > limit) {
    level = 'over';
  } else if (rawPct >= 80) {
    level = 'warning';
  }

  return { limit, spent, remaining, overBy, pct, rawPct, level };
}

/**
 * Applies a debt/receivable transaction to an existing Debt ledger row (Rule B top-up / Rule C partial payment)
 * or initializes a new Debt ledger row when none is open for (personId/businessId, direction).
 */
export function applyDebtMutation(params: {
  existingDebt?: Debt | null;
  ownerId: string;
  idIfNew: string;
  personId?: string;
  personName: string;
  businessId?: string;
  direction: 'iOwe' | 'theyOwe';
  kind: 'increase' | 'repayment';
  amount: number;
  month: string;
}): Debt {
  const { existingDebt, ownerId, idIfNew, personId, personName, businessId, direction, kind, amount, month } = params;

  const cleanAmount = truncateTo2Decimals(amount);

  if (!existingDebt) {
    const initialPrincipal = kind === 'increase' ? cleanAmount : 0;
    const initialPaid = kind === 'repayment' ? cleanAmount : 0;
    const remaining = Math.max(0, truncateTo2Decimals(initialPrincipal - initialPaid));
    return {
      id: idIfNew,
      ownerId,
      personId,
      personName,
      direction,
      businessId,
      principalTotal: initialPrincipal,
      paidTotal: initialPaid,
      remainingBalance: remaining,
      status: remaining === 0 ? 'settled' : 'open',
      originMonth: month,
      lastActivityMonth: month,
    };
  }

  if (kind === 'increase') {
    const principalTotal = truncateTo2Decimals(existingDebt.principalTotal + cleanAmount);
    const remainingBalance = truncateTo2Decimals(existingDebt.remainingBalance + cleanAmount);
    return {
      ...existingDebt,
      principalTotal,
      remainingBalance,
      status: remainingBalance > 0 ? 'open' : 'settled',
      lastActivityMonth: month,
    };
  }

  // Repayment (Rule C: partial payments reduce balance; clamp remaining at 0)
  const paidTotal = truncateTo2Decimals(existingDebt.paidTotal + cleanAmount);
  const remainingBalance = Math.max(0, truncateTo2Decimals(existingDebt.remainingBalance - cleanAmount));
  return {
    ...existingDebt,
    paidTotal,
    remainingBalance,
    status: remainingBalance === 0 ? 'settled' : 'open',
    lastActivityMonth: month,
  };
}

/**
 * Generates next month's budget items from previous month's necessities/savings/recurring
 * AND carries over all open debts/receivables with their remaining balances (Rule A).
 */
export function buildNextMonthBudgetDraft(params: {
  ownerId: string;
  fromMonth: string;
  toMonth: string;
  previousItems: BudgetItem[];
  openDebts: Debt[];
  recurringTemplate?: Array<{ title: string; category: BudgetItem['category']; plannedAmount: number }>;
}): Array<Omit<BudgetItem, 'createdAt' | 'updatedAt'>> {
  const { ownerId, fromMonth, toMonth, previousItems, openDebts, recurringTemplate = [] } = params;
  const draft: Array<Omit<BudgetItem, 'createdAt' | 'updatedAt'>> = [];
  let sortOrder = 0;

  // 1. Copy recurring items from previous month (necessities + savings)
  const recurringFromPrev = previousItems.filter(
    (item) => item.category === 'necessities' || item.category === 'savings',
  );

  if (recurringFromPrev.length > 0) {
    for (const item of recurringFromPrev) {
      draft.push({
        id: `bi_${toMonth}_${sortOrder}_${Math.random().toString(36).slice(2, 7)}`,
        ownerId,
        month: toMonth,
        category: item.category,
        title: item.title,
        plannedAmount: item.plannedAmount,
        spentAmount: 0,
        personId: item.personId,
        businessId: item.businessId,
        status: 'planned',
        carriedFromMonth: fromMonth,
        sortOrder: sortOrder++,
      });
    }
  } else {
    for (const tmpl of recurringTemplate) {
      draft.push({
        id: `bi_${toMonth}_${sortOrder}_${Math.random().toString(36).slice(2, 7)}`,
        ownerId,
        month: toMonth,
        category: tmpl.category,
        title: tmpl.title,
        plannedAmount: tmpl.plannedAmount,
        spentAmount: 0,
        status: 'planned',
        sortOrder: sortOrder++,
      });
    }
  }

  // 2. Rule A Carry-over: every open debt/receivable with remainingBalance > 0
  for (const debt of openDebts) {
    if (debt.remainingBalance <= 0 || debt.status !== 'open') continue;
    draft.push({
      id: `bi_${toMonth}_debt_${debt.id}`,
      ownerId,
      month: toMonth,
      category: debt.direction === 'iOwe' ? 'debts' : 'receivables',
      title: debt.personName,
      plannedAmount: debt.remainingBalance,
      spentAmount: 0,
      personId: debt.personId,
      businessId: debt.businessId,
      debtId: debt.id,
      status: 'carried',
      carriedFromMonth: debt.lastActivityMonth || fromMonth,
      sortOrder: sortOrder++,
    });
  }

  return draft;
}

/**
 * Computes next due date for an income stream.
 */
export function advanceDueDate(currentDateStr: string, frequency: IncomeFrequency): string | null {
  if (frequency === 'one_off') return null;
  const [y, m, d] = currentDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  switch (frequency) {
    case 'weekly':
      dt.setUTCDate(dt.getUTCDate() + 7);
      break;
    case 'biweekly':
      dt.setUTCDate(dt.getUTCDate() + 14);
      break;
    case 'monthly':
      dt.setUTCMonth(dt.getUTCMonth() + 1);
      break;
    case 'yearly':
      dt.setUTCFullYear(dt.getUTCFullYear() + 1);
      break;
  }
  return dt.toISOString().slice(0, 10);
}

/**
 * Advances a due date by `periods` intervals (for multi-month advance salary payments).
 */
export function advanceDueDateByPeriods(
  currentDateStr: string,
  frequency: IncomeFrequency,
  periods = 1,
): string | null {
  if (frequency === 'one_off') return null;
  const count = Math.max(1, Math.min(24, Math.trunc(periods)));
  let cursor: string | null = currentDateStr;
  for (let i = 0; i < count; i++) {
    if (!cursor) return null;
    cursor = advanceDueDate(cursor, frequency);
  }
  return cursor;
}

/**
 * Generates an ordered array of YYYY-MM month keys starting at `startMonth` for `monthsCount` months.
 */
export function computeCoveredMonths(startMonth: string, monthsCount = 1): string[] {
  const count = Math.max(1, Math.min(24, Math.trunc(monthsCount)));
  const months: string[] = [];
  for (let i = 0; i < count; i++) {
    months.push(shiftMonth(startMonth, i));
  }
  return months;
}

/**
 * Splits a transaction's total cash amount into base vs bonus (preserving up to 2 decimals without rounding up).
 */
export function getTransactionBaseAndBonus(
  tx: Pick<Transaction, 'amount' | 'bonusAmount'>,
): { base: number; bonus: number; total: number } {
  const total = Math.max(0, truncateTo2Decimals(tx.amount));
  const rawBonus = Math.max(0, truncateTo2Decimals(tx.bonusAmount ?? 0));
  const bonus = Math.min(total, rawBonus);
  const base = Math.max(0, truncateTo2Decimals(total - bonus));
  return { base, bonus, total };
}

/**
 * Returns true if the transaction represents earned income (direct income, non-loan business draw,
 * or repayment of an unpaid salary receivable connected to an income stream/source).
 */
export function isEarnedIncomeTransaction(
  tx: Pick<Transaction, 'type' | 'businessDrawKind' | 'incomeStreamId' | 'incomeSourceId'>,
): boolean {
  if (tx.type === 'income') return true;
  if (tx.type === 'business_draw' && tx.businessDrawKind !== 'loan') return true;
  if (tx.type === 'lent_repayment' && Boolean(tx.incomeStreamId || tx.incomeSourceId)) return true;
  return false;
}

/**
 * Computes monthly income summary including base vs bonus and multi-month advance allocations.
 */
export function computeMonthIncomeBreakdown(
  month: string,
  transactions: Transaction[],
  filter?: { streamId?: string; sourceId?: string },
): {
  cashReceived: number;
  baseReceived: number;
  bonusReceived: number;
  recognizedForMonth: number;
  advanceCarriedIn: number;
  advanceCarriedOut: number;
} {
  let cashReceived = 0;
  let baseReceived = 0;
  let bonusReceived = 0;
  let recognizedForMonth = 0;
  let advanceCarriedIn = 0;
  let advanceCarriedOut = 0;

  for (const tx of transactions) {
    if (!isEarnedIncomeTransaction(tx)) continue;
    if (filter?.streamId && tx.incomeStreamId !== filter.streamId) continue;
    if (filter?.sourceId && tx.incomeSourceId !== filter.sourceId) continue;

    const { base, bonus, total } = getTransactionBaseAndBonus(tx);
    const covered =
      tx.coveredMonths && tx.coveredMonths.length > 0
        ? tx.coveredMonths
        : tx.advanceMonths && tx.advanceMonths > 1
          ? computeCoveredMonths(tx.month, tx.advanceMonths)
          : [tx.month];

    if (tx.month === month) {
      cashReceived = truncateTo2Decimals(cashReceived + total);
      baseReceived = truncateTo2Decimals(baseReceived + base);
      bonusReceived = truncateTo2Decimals(bonusReceived + bonus);
    }

    if (covered.length <= 1) {
      if (tx.month === month) {
        recognizedForMonth = truncateTo2Decimals(recognizedForMonth + total);
      }
      continue;
    }

    if (covered.includes(month)) {
      const perMonthShare = truncateTo2Decimals(base / covered.length);
      const isFirstMonth = covered[0] === month;
      const monthBaseShare = isFirstMonth
        ? truncateTo2Decimals(base - perMonthShare * (covered.length - 1))
        : perMonthShare;
      const monthBonus = tx.month === month ? bonus : 0;
      const monthRecognized = truncateTo2Decimals(monthBaseShare + monthBonus);
      recognizedForMonth = truncateTo2Decimals(recognizedForMonth + monthRecognized);

      if (tx.month !== month) {
        advanceCarriedIn = truncateTo2Decimals(advanceCarriedIn + monthBaseShare);
      } else {
        advanceCarriedOut = truncateTo2Decimals(advanceCarriedOut + Math.max(0, base - monthBaseShare));
      }
    } else if (tx.month === month) {
      // Receipt month wasn't in coveredMonths; bonus still recognized in receipt month
      recognizedForMonth = truncateTo2Decimals(recognizedForMonth + bonus);
      advanceCarriedOut = truncateTo2Decimals(advanceCarriedOut + base);
    }
  }

  return {
    cashReceived,
    baseReceived,
    bonusReceived,
    recognizedForMonth,
    advanceCarriedIn,
    advanceCarriedOut,
  };
}

/**
 * Generates pending expected income events up to `targetDate` for active streams.
 */
export function generateDueIncomeEvents(
  streams: IncomeStream[],
  targetDate: string,
  existingKeys: Set<string>,
): Array<{ stream: IncomeStream; dueDate: string; key: string }> {
  const results: Array<{ stream: IncomeStream; dueDate: string; key: string }> = [];
  for (const stream of streams) {
    if (!stream.active) continue;
    if (stream.nextDueDate <= targetDate) {
      const key = `${stream.id}_${stream.nextDueDate}`;
      if (!existingKeys.has(key)) {
        results.push({ stream, dueDate: stream.nextDueDate, key });
      }
    }
  }
  return results;
}

/**
 * Returns active recurring scheduled transactions whose nextDueDate is on or before targetDate.
 */
export function getDueRecurringTransactions(
  items: RecurringTransaction[],
  targetDate: string,
  options?: { autoPostOnly?: boolean; manualOnly?: boolean },
): RecurringTransaction[] {
  return items.filter((item) => {
    if (!item.active) return false;
    if (item.nextDueDate > targetDate) return false;
    if (options?.autoPostOnly && !item.autoPost) return false;
    if (options?.manualOnly && item.autoPost) return false;
    return true;
  });
}

export type RecurringReminderUrgency = 'overdue' | 'due_today' | 'upcoming';

export interface RecurringReminderItem {
  recurring: RecurringTransaction;
  daysUntilDue: number;
  urgency: RecurringReminderUrgency;
}

export function diffCalendarDays(fromDateStr: string, toDateStr: string): number {
  const [fy, fm, fd] = fromDateStr.split('-').map(Number);
  const [ty, tm, td] = toDateStr.split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

/**
 * Returns active recurring schedules that are overdue, due today, or within their reminder lead window.
 */
export function getUpcomingRecurringReminders(
  items: RecurringTransaction[],
  targetDate: string,
  defaultLeadDays = 2,
): RecurringReminderItem[] {
  const reminders: RecurringReminderItem[] = [];
  for (const item of items) {
    if (!item.active) continue;
    const daysUntilDue = diffCalendarDays(targetDate, item.nextDueDate);
    const leadDays = item.reminderDaysBefore ?? defaultLeadDays;
    if (daysUntilDue > leadDays) continue;
    const urgency: RecurringReminderUrgency =
      daysUntilDue < 0 ? 'overdue' : daysUntilDue === 0 ? 'due_today' : 'upcoming';
    reminders.push({ recurring: item, daysUntilDue, urgency });
  }
  reminders.sort((a, b) => a.daysUntilDue - b.daysUntilDue || a.recurring.nextDueDate.localeCompare(b.recurring.nextDueDate));
  return reminders;
}

/**
 * Computes task progress from subtasks if present, otherwise returns manual progress.
 */
export function computeTaskProgress(subtasks: Subtask[], manualProgress: number): number {
  if (subtasks.length === 0) {
    return Math.min(100, Math.max(0, truncateTo2Decimals(manualProgress)));
  }
  const doneCount = subtasks.filter((s) => s.done).length;
  return truncateTo2Decimals((doneCount / subtasks.length) * 100);
}

/**
 * Computes total spent for a set of transaction IDs (used for transaction groups and tasks).
 */
export function sumTransactionsByIds(transactions: Transaction[], ids: string[]): number {
  const idSet = new Set(ids);
  let total = 0;
  for (const tx of transactions) {
    if (idSet.has(tx.id)) {
      total += tx.amount;
    }
  }
  return truncateTo2Decimals(total);
}

/**
 * Computes business financial position:
 * - invested: sum of business_investment transactions (and task expenses linked to the business)
 * - profitTaken: business_draw with businessDrawKind === 'income'
 * - loanTaken: business_draw with businessDrawKind === 'loan'
 * - loanRepaid: debt_payment on debts linked to this business
 * - outstandingLoan: max(0, loanTaken - loanRepaid)
 * - netPosition: (profitTaken + loanTaken) - (invested + loanRepaid)
 */
export function computeBusinessPosition(
  businessId: string,
  transactions: Transaction[],
  debts: Debt[],
): {
  invested: number;
  profitTaken: number;
  loanTaken: number;
  loanRepaid: number;
  outstandingLoan: number;
  totalTakenOut: number;
  netPosition: number;
  inProfit: boolean;
} {
  let invested = 0;
  let profitTaken = 0;
  let loanTaken = 0;
  let loanRepaid = 0;

  for (const tx of transactions) {
    if (tx.businessId !== businessId) continue;
    if (tx.type === 'business_investment' || tx.type === 'expense') {
      invested += tx.amount;
    } else if (tx.type === 'business_draw') {
      if (tx.businessDrawKind === 'loan') {
        loanTaken += tx.amount;
      } else {
        profitTaken += tx.amount;
      }
    } else if (tx.type === 'debt_payment') {
      loanRepaid += tx.amount;
    }
  }

  const outstandingLoan = truncateTo2Decimals(
    debts
      .filter((d) => d.businessId === businessId && d.direction === 'iOwe' && d.status === 'open')
      .reduce((acc, d) => acc + d.remainingBalance, 0),
  );

  invested = truncateTo2Decimals(invested);
  profitTaken = truncateTo2Decimals(profitTaken);
  loanTaken = truncateTo2Decimals(loanTaken);
  loanRepaid = truncateTo2Decimals(loanRepaid);
  const totalTakenOut = truncateTo2Decimals(profitTaken + loanTaken);
  const netPosition = truncateTo2Decimals(profitTaken - invested - outstandingLoan);

  return {
    invested,
    profitTaken,
    loanTaken,
    loanRepaid,
    outstandingLoan,
    totalTakenOut,
    netPosition,
    inProfit: netPosition > 0,
  };
}

export function isSpendTransactionType(type: TransactionType): boolean {
  return type === 'expense' || type === 'business_investment' || type === 'debt_payment' || type === 'lent';
}

export function computePersonPosition(
  personId: string,
  transactions: Transaction[],
  debts: Debt[],
): {
  iOwe: number;
  theyOwe: number;
  netPosition: number;
  totalBorrowed: number;
  totalRepaidByMe: number;
  totalLent: number;
  totalRepaidToMe: number;
  txCount: number;
} {
  let totalBorrowed = 0;
  let totalRepaidByMe = 0;
  let totalLent = 0;
  let totalRepaidToMe = 0;
  let txCount = 0;

  for (const tx of transactions) {
    if (tx.personId !== personId) continue;
    txCount++;
    if (tx.type === 'debt_borrowed') totalBorrowed += tx.amount;
    else if (tx.type === 'debt_payment') totalRepaidByMe += tx.amount;
    else if (tx.type === 'lent') totalLent += tx.amount;
    else if (tx.type === 'lent_repayment') totalRepaidToMe += tx.amount;
  }

  let iOwe = 0;
  let theyOwe = 0;
  for (const d of debts) {
    if (d.personId !== personId || d.status !== 'open') continue;
    if (d.direction === 'iOwe') iOwe += d.remainingBalance;
    else theyOwe += d.remainingBalance;
  }

  iOwe = truncateTo2Decimals(iOwe);
  theyOwe = truncateTo2Decimals(theyOwe);

  return {
    iOwe,
    theyOwe,
    netPosition: truncateTo2Decimals(theyOwe - iOwe),
    totalBorrowed: truncateTo2Decimals(totalBorrowed),
    totalRepaidByMe: truncateTo2Decimals(totalRepaidByMe),
    totalLent: truncateTo2Decimals(totalLent),
    totalRepaidToMe: truncateTo2Decimals(totalRepaidToMe),
    txCount,
  };
}

export function computeAccountSummary(
  account: Pick<Account, 'id' | 'openingBalance' | 'currentBalance'>,
  transactions: Transaction[],
): {
  openingBalance: number;
  currentBalance: number;
  totalIn: number;
  totalOut: number;
  netChange: number;
  txCount: number;
} {
  let totalIn = 0;
  let totalOut = 0;
  let txCount = 0;

  for (const tx of transactions) {
    const deltas = getAccountDeltas(tx);
    const delta = deltas[account.id];
    if (delta === undefined) continue;
    txCount++;
    if (delta >= 0) totalIn += delta;
    else totalOut += Math.abs(delta);
  }

  const openingBalance = truncateTo2Decimals(account.openingBalance);
  const currentBalance = truncateTo2Decimals(account.currentBalance);

  return {
    openingBalance,
    currentBalance,
    totalIn: truncateTo2Decimals(totalIn),
    totalOut: truncateTo2Decimals(totalOut),
    netChange: truncateTo2Decimals(currentBalance - openingBalance),
    txCount,
  };
}

export function computeAccountCurrencyTotals(
  accounts: Array<Pick<Account, 'currentBalance' | 'currency' | 'archived'>>,
  defaultCurrency: CurrencyCode = 'RWF',
): Array<{ currency: CurrencyCode; total: number; positive: number; negative: number }> {
  const map = new Map<CurrencyCode, { total: number; positive: number; negative: number }>();
  for (const a of accounts) {
    if (a.archived) continue;
    const cur = a.currency || defaultCurrency;
    const prev = map.get(cur) || { total: 0, positive: 0, negative: 0 };
    prev.total = truncateTo2Decimals(prev.total + a.currentBalance);
    if (a.currentBalance >= 0) prev.positive = truncateTo2Decimals(prev.positive + a.currentBalance);
    else prev.negative = truncateTo2Decimals(prev.negative + a.currentBalance);
    map.set(cur, prev);
  }
  return Array.from(map.entries()).map(([currency, stats]) => ({ currency, ...stats }));
}

export function computeNetSummary(
  accounts: Array<Pick<Account, 'currentBalance' | 'currency' | 'archived'>>,
  debts: Array<Pick<Debt, 'direction' | 'status' | 'remainingBalance'>>,
  defaultCurrency?: CurrencyCode,
): {
  accountsTotal: number;
  positiveAccountsTotal: number;
  negativeAccountsTotal: number;
  totalIOwe: number;
  totalTheyOwe: number;
  debtNet: number;
  netAfterDebts: number;
  netPosition: number;
  currencyTotals: Array<{ currency: CurrencyCode; total: number; positive: number; negative: number }>;
  hasMultipleCurrencies: boolean;
} {
  const currencyTotals = computeAccountCurrencyTotals(accounts, defaultCurrency || 'RWF');
  const hasMultipleCurrencies = currencyTotals.length > 1;

  let accountsTotal = 0;
  let positiveAccountsTotal = 0;
  let negativeAccountsTotal = 0;

  for (const a of accounts) {
    if (a.archived) continue;
    if (defaultCurrency && (a.currency || defaultCurrency) !== defaultCurrency) continue;
    accountsTotal += a.currentBalance;
    if (a.currentBalance >= 0) positiveAccountsTotal += a.currentBalance;
    else negativeAccountsTotal += a.currentBalance;
  }

  let totalIOwe = 0;
  let totalTheyOwe = 0;
  for (const d of debts) {
    if (d.status !== 'open' || d.remainingBalance <= 0) continue;
    if (d.direction === 'iOwe') totalIOwe += d.remainingBalance;
    else totalTheyOwe += d.remainingBalance;
  }

  accountsTotal = truncateTo2Decimals(accountsTotal);
  positiveAccountsTotal = truncateTo2Decimals(positiveAccountsTotal);
  negativeAccountsTotal = truncateTo2Decimals(negativeAccountsTotal);
  totalIOwe = truncateTo2Decimals(totalIOwe);
  totalTheyOwe = truncateTo2Decimals(totalTheyOwe);
  const debtNet = truncateTo2Decimals(totalTheyOwe - totalIOwe);
  const netAfterDebts = truncateTo2Decimals(accountsTotal - totalIOwe);
  const netPosition = truncateTo2Decimals(accountsTotal - totalIOwe + totalTheyOwe);

  return {
    accountsTotal,
    positiveAccountsTotal,
    negativeAccountsTotal,
    totalIOwe,
    totalTheyOwe,
    debtNet,
    netAfterDebts,
    netPosition,
    currencyTotals,
    hasMultipleCurrencies,
  };
}

export function isChargeTransaction(
  tx: Pick<Transaction, 'isCharge' | 'freeCategory'>,
): boolean {
  return Boolean(tx.isCharge || tx.freeCategory?.toLowerCase() === 'charges');
}

export function computeTransactionChargesSummary(
  periodTxs: Transaction[],
  allTxs: Transaction[] = periodTxs,
): {
  totalCharged: number;
  count: number;
  byParentType: Record<string, number>;
  byAccount: Record<string, number>;
  entries: Array<{ chargeTx: Transaction; parentTx?: Transaction }>;
} {
  const byId = new Map<string, Transaction>();
  for (const tx of allTxs) {
    byId.set(tx.id, tx);
  }

  let totalCharged = 0;
  let count = 0;
  const byParentType: Record<string, number> = {};
  const byAccount: Record<string, number> = {};
  const entries: Array<{ chargeTx: Transaction; parentTx?: Transaction }> = [];

  for (const tx of periodTxs) {
    if (!isChargeTransaction(tx)) continue;
    totalCharged = truncateTo2Decimals(totalCharged + tx.amount);
    count++;
    const parentTx = tx.relatedTransactionId ? byId.get(tx.relatedTransactionId) : undefined;
    const parentType = parentTx?.type || 'other';
    byParentType[parentType] = truncateTo2Decimals((byParentType[parentType] ?? 0) + tx.amount);
    byAccount[tx.accountId] = truncateTo2Decimals((byAccount[tx.accountId] ?? 0) + tx.amount);
    entries.push({ chargeTx: tx, parentTx });
  }

  return { totalCharged, count, byParentType, byAccount, entries };
}

export function computeSavingsGoalProgress(
  savedAmount: number,
  targetAmount: number,
  allocatedFromBudget = 0,
): {
  saved: number;
  target: number;
  allocated: number;
  remaining: number;
  pct: number;
  rawPct: number;
  completed: boolean;
} {
  const saved = Math.max(0, truncateTo2Decimals(savedAmount));
  const target = Math.max(0, truncateTo2Decimals(targetAmount));
  const allocated = Math.max(0, truncateTo2Decimals(allocatedFromBudget));
  const remaining = Math.max(0, truncateTo2Decimals(target - saved));
  const rawPct = target > 0 ? truncateTo2Decimals((saved / target) * 100) : saved > 0 ? 100 : 0;
  const pct = Math.min(100, rawPct);
  return {
    saved,
    target,
    allocated,
    remaining,
    pct,
    rawPct,
    completed: target > 0 && saved >= target,
  };
}

export function isSavingsTransaction(
  tx: Pick<Transaction, 'savingsGoalId' | 'budgetItemId' | 'type' | 'freeCategory'>,
  budgetItems: Array<Pick<BudgetItem, 'id' | 'category'>> = [],
): boolean {
  if (tx.savingsGoalId) return true;
  if (tx.freeCategory?.toLowerCase() === 'savings') return true;
  if (tx.budgetItemId) {
    const bi = budgetItems.find((b) => b.id === tx.budgetItemId);
    if (bi?.category === 'savings') return true;
  }
  return false;
}

export type SpendingCategoryKey =
  | 'necessities'
  | 'purchases'
  | 'savings'
  | 'investments'
  | 'debts'
  | 'receivables'
  | 'charges'
  | 'other';

export const SPENDING_CATEGORY_ORDER: SpendingCategoryKey[] = [
  'necessities',
  'purchases',
  'savings',
  'investments',
  'debts',
  'receivables',
  'charges',
  'other',
];

const KNOWN_BUDGET_CATEGORIES = new Set<SpendingCategoryKey>([
  'necessities',
  'purchases',
  'savings',
  'investments',
  'debts',
  'receivables',
]);

export interface MonthlyCategoryTrendPoint {
  monthKey: string;
  month: string;
  fullMonth: string;
  total: number;
  necessities: number;
  purchases: number;
  savings: number;
  investments: number;
  debts: number;
  receivables: number;
  charges: number;
  other: number;
}

export function classifySpendCategory(
  tx: Pick<Transaction, 'type' | 'budgetItemId' | 'savingsGoalId' | 'freeCategory' | 'isCharge'>,
  budgetItemsLookup:
    | ReadonlyMap<string, Pick<BudgetItem, 'id' | 'category'>>
    | Array<Pick<BudgetItem, 'id' | 'category'>>,
): SpendingCategoryKey {
  if (isChargeTransaction(tx)) return 'charges';

  const bi = tx.budgetItemId
    ? budgetItemsLookup instanceof Map
      ? budgetItemsLookup.get(tx.budgetItemId)
      : (budgetItemsLookup as Array<Pick<BudgetItem, 'id' | 'category'>>).find((b) => b.id === tx.budgetItemId)
    : undefined;

  if (tx.savingsGoalId || tx.freeCategory?.toLowerCase() === 'savings' || bi?.category === 'savings') {
    return 'savings';
  }
  if (bi) {
    return bi.category;
  }
  if (tx.type === 'business_investment') {
    return 'investments';
  }
  const free = tx.freeCategory?.toLowerCase() as SpendingCategoryKey | undefined;
  if (free && KNOWN_BUDGET_CATEGORIES.has(free)) {
    return free;
  }
  return 'other';
}

function formatShortMonthOnly(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 1));
  return d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
}

export function computeMonthlyCategorySpendingTrends(
  months: string[],
  transactions: Transaction[],
  budgetItemsLookup:
    | ReadonlyMap<string, Pick<BudgetItem, 'id' | 'category'>>
    | Array<Pick<BudgetItem, 'id' | 'category'>>,
  options?: { shortMonthLabel?: boolean },
): {
  points: MonthlyCategoryTrendPoint[];
  activeCategories: SpendingCategoryKey[];
  categoryTotals: Record<SpendingCategoryKey, number>;
  grandTotal: number;
} {
  const pointByMonth = new Map<string, MonthlyCategoryTrendPoint>();
  const categoryTotals: Record<SpendingCategoryKey, number> = {
    necessities: 0,
    purchases: 0,
    savings: 0,
    investments: 0,
    debts: 0,
    receivables: 0,
    charges: 0,
    other: 0,
  };

  for (const monthKey of months) {
    const fullMonth = formatMonthLabel(monthKey);
    pointByMonth.set(monthKey, {
      monthKey,
      month: options?.shortMonthLabel ? formatShortMonthOnly(monthKey) : fullMonth,
      fullMonth,
      total: 0,
      necessities: 0,
      purchases: 0,
      savings: 0,
      investments: 0,
      debts: 0,
      receivables: 0,
      charges: 0,
      other: 0,
    });
  }

  let grandTotal = 0;

  for (const tx of transactions) {
    if (tx.type !== 'expense' && tx.type !== 'business_investment') continue;
    const pt = pointByMonth.get(tx.month);
    if (!pt) continue;

    const cat = classifySpendCategory(tx, budgetItemsLookup);
    const amt = Math.max(0, truncateTo2Decimals(tx.amount));
    if (amt <= 0) continue;

    pt[cat] = truncateTo2Decimals(pt[cat] + amt);
    pt.total = truncateTo2Decimals(pt.total + amt);
    categoryTotals[cat] = truncateTo2Decimals(categoryTotals[cat] + amt);
    grandTotal = truncateTo2Decimals(grandTotal + amt);
  }

  const points = months.map((m) => pointByMonth.get(m)!);
  const activeCategories = SPENDING_CATEGORY_ORDER.filter((cat) => categoryTotals[cat] > 0);

  return {
    points,
    activeCategories,
    categoryTotals,
    grandTotal,
  };
}

export function computeAccountReconciliation(
  account: Pick<Account, 'id' | 'openingBalance' | 'currentBalance'>,
  transactions: Transaction[],
): {
  openingBalance: number;
  currentBalance: number;
  ledgerNetChange: number;
  expectedBalance: number;
  drift: number;
  isBalanced: boolean;
  txCount: number;
} {
  const summary = computeAccountSummary(account, transactions);
  const ledgerNetChange = truncateTo2Decimals(summary.totalIn - summary.totalOut);
  const expectedBalance = truncateTo2Decimals(summary.openingBalance + ledgerNetChange);
  const drift = truncateTo2Decimals(summary.currentBalance - expectedBalance);
  return {
    openingBalance: summary.openingBalance,
    currentBalance: summary.currentBalance,
    ledgerNetChange,
    expectedBalance,
    drift,
    isBalanced: Math.abs(drift) < 0.01,
    txCount: summary.txCount,
  };
}

/**
 * Converts an amount from `fromCurrency` to `toCurrency` using a map of
 * rates expressing how many `toCurrency` units equal 1 unit of each currency.
 * Truncates to 2 decimals without rounding up.
 */
export function convertAmountWithFx(
  amount: number,
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode,
  ratesToTarget: Partial<Record<CurrencyCode, number>>,
): { converted: number; usedRate: number; missingRate: boolean } {
  const cleanAmount = truncateTo2Decimals(amount);
  if (fromCurrency === toCurrency) {
    return { converted: cleanAmount, usedRate: 1, missingRate: false };
  }
  const rate = ratesToTarget[fromCurrency];
  if (!rate || !Number.isFinite(rate) || rate <= 0) {
    return { converted: cleanAmount, usedRate: 1, missingRate: true };
  }
  return {
    converted: truncateTo2Decimals(cleanAmount * rate),
    usedRate: rate,
    missingRate: false,
  };
}

export function convertTransactionAmountsForDisplay<
  T extends Pick<Transaction, 'amount' | 'bonusAmount' | 'chargeAmount' | 'currency'>,
>(
  tx: T,
  txCurrency: CurrencyCode,
  targetCurrency: CurrencyCode,
  ratesToTarget: Partial<Record<CurrencyCode, number>>,
): T {
  if (txCurrency === targetCurrency) return tx;
  const amount = convertAmountWithFx(tx.amount, txCurrency, targetCurrency, ratesToTarget).converted;
  const bonusAmount =
    tx.bonusAmount !== undefined
      ? convertAmountWithFx(tx.bonusAmount, txCurrency, targetCurrency, ratesToTarget).converted
      : undefined;
  const chargeAmount =
    tx.chargeAmount !== undefined
      ? convertAmountWithFx(tx.chargeAmount, txCurrency, targetCurrency, ratesToTarget).converted
      : undefined;
  return {
    ...tx,
    amount,
    ...(bonusAmount !== undefined ? { bonusAmount } : {}),
    ...(chargeAmount !== undefined ? { chargeAmount } : {}),
  };
}

export function computeConsolidatedNetSummary(
  accounts: Array<Pick<Account, 'currentBalance' | 'currency' | 'archived'>>,
  debts: Array<Pick<Debt, 'direction' | 'status' | 'remainingBalance'>>,
  primaryCurrency: CurrencyCode,
  ratesToPrimary: Partial<Record<CurrencyCode, number>>,
  defaultCurrency: CurrencyCode = 'RWF',
): {
  accountsTotal: number;
  positiveAccountsTotal: number;
  negativeAccountsTotal: number;
  totalIOwe: number;
  totalTheyOwe: number;
  debtNet: number;
  netAfterDebts: number;
  netPosition: number;
  missingCurrencies: CurrencyCode[];
} {
  let accountsTotal = 0;
  let positiveAccountsTotal = 0;
  let negativeAccountsTotal = 0;
  const missingSet = new Set<CurrencyCode>();

  for (const a of accounts) {
    if (a.archived) continue;
    const accCur = a.currency || defaultCurrency;
    const { converted, missingRate } = convertAmountWithFx(
      a.currentBalance,
      accCur,
      primaryCurrency,
      ratesToPrimary,
    );
    if (missingRate) missingSet.add(accCur);
    accountsTotal += converted;
    if (converted >= 0) positiveAccountsTotal += converted;
    else negativeAccountsTotal += converted;
  }

  let totalIOwe = 0;
  let totalTheyOwe = 0;
  for (const d of debts) {
    if (d.status !== 'open' || d.remainingBalance <= 0) continue;
    const { converted, missingRate } = convertAmountWithFx(
      d.remainingBalance,
      defaultCurrency,
      primaryCurrency,
      ratesToPrimary,
    );
    if (missingRate) missingSet.add(defaultCurrency);
    if (d.direction === 'iOwe') totalIOwe += converted;
    else totalTheyOwe += converted;
  }

  accountsTotal = truncateTo2Decimals(accountsTotal);
  positiveAccountsTotal = truncateTo2Decimals(positiveAccountsTotal);
  negativeAccountsTotal = truncateTo2Decimals(negativeAccountsTotal);
  totalIOwe = truncateTo2Decimals(totalIOwe);
  totalTheyOwe = truncateTo2Decimals(totalTheyOwe);
  const debtNet = truncateTo2Decimals(totalTheyOwe - totalIOwe);
  const netAfterDebts = truncateTo2Decimals(accountsTotal - totalIOwe);
  const netPosition = truncateTo2Decimals(accountsTotal - totalIOwe + totalTheyOwe);

  return {
    accountsTotal,
    positiveAccountsTotal,
    negativeAccountsTotal,
    totalIOwe,
    totalTheyOwe,
    debtNet,
    netAfterDebts,
    netPosition,
    missingCurrencies: Array.from(missingSet),
  };
}


