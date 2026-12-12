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
 * Format integer money in smallest currency units.
 * For RWF/KES/UGX (0 decimals), 150000 -> "150,000" (or "150k" when compact).
 * For USD/EUR/GBP (2 decimals), 150000 -> "1,500.00" (or "$1.5k" when compact).
 */
export function formatMoney(
  amountInt: number,
  currency: CurrencyCode = 'RWF',
  options?: { compact?: boolean; withSymbol?: boolean; signed?: boolean },
): string {
  const meta = CURRENCY_META[currency] ?? CURRENCY_META.RWF;
  const isNeg = amountInt < 0;
  const absInt = Math.abs(Math.round(amountInt));
  const major = meta.decimals === 0 ? absInt : absInt / Math.pow(10, meta.decimals);

  let formatted: string;
  if (options?.compact && major >= 1000) {
    const k = major / 1000;
    const rounded = k >= 100 ? Math.round(k).toString() : Number(k.toFixed(1)).toString();
    formatted = `${rounded}k`;
  } else {
    formatted = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: meta.decimals,
      maximumFractionDigits: meta.decimals,
    }).format(major);
  }

  const signPrefix = isNeg ? '-' : options?.signed && amountInt > 0 ? '+' : '';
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
 * Pure integer arithmetic.
 */
export function getAccountDeltas(tx: Pick<Transaction, 'type' | 'amount' | 'accountId' | 'toAccountId'>): Record<string, number> {
  const deltas: Record<string, number> = {};
  const add = (id: string, delta: number) => {
    deltas[id] = (deltas[id] ?? 0) + delta;
  };

  switch (tx.type) {
    case 'expense':
    case 'debt_payment':
    case 'lent':
    case 'business_investment':
      add(tx.accountId, -tx.amount);
      break;
    case 'income':
    case 'debt_borrowed':
    case 'lent_repayment':
    case 'business_draw':
      add(tx.accountId, tx.amount);
      break;
    case 'transfer':
      add(tx.accountId, -tx.amount);
      if (tx.toAccountId) {
        add(tx.toAccountId, tx.amount);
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
  const remaining = plannedAmount - spentAmount;
  const overBy = remaining < 0 ? Math.abs(remaining) : 0;
  const pct = plannedAmount > 0 ? Math.min(100, Math.round((spentAmount / plannedAmount) * 100)) : spentAmount > 0 ? 100 : 0;

  let status: BudgetItemStatus = 'planned';
  if (spentAmount >= plannedAmount && plannedAmount > 0) {
    status = 'done';
  } else if (spentAmount > 0) {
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
  const spent = Math.max(0, Math.round(spentAmount));
  const limit = Math.max(0, Math.round(limitAmount ?? 0));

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

  const rawPct = Math.round((spent / limit) * 100);
  const pct = Math.min(100, rawPct);
  const remaining = Math.max(0, limit - spent);
  const overBy = spent > limit ? spent - limit : 0;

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

  if (!existingDebt) {
    const initialPrincipal = kind === 'increase' ? amount : 0;
    const initialPaid = kind === 'repayment' ? amount : 0;
    const remaining = Math.max(0, initialPrincipal - initialPaid);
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
    const principalTotal = existingDebt.principalTotal + amount;
    const remainingBalance = existingDebt.remainingBalance + amount;
    return {
      ...existingDebt,
      principalTotal,
      remainingBalance,
      status: remainingBalance > 0 ? 'open' : 'settled',
      lastActivityMonth: month,
    };
  }

  // Repayment (Rule C: partial payments reduce balance; clamp remaining at 0)
  const paidTotal = existingDebt.paidTotal + amount;
  const remainingBalance = Math.max(0, existingDebt.remainingBalance - amount);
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
    if (debt.remainingBalance <= 0 || debt.status === 'settled') continue;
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

/**
 * Computes task progress from subtasks if present, otherwise returns manual progress.
 */
export function computeTaskProgress(subtasks: Subtask[], manualProgress: number): number {
  if (subtasks.length === 0) {
    return Math.min(100, Math.max(0, Math.round(manualProgress)));
  }
  const doneCount = subtasks.filter((s) => s.done).length;
  return Math.round((doneCount / subtasks.length) * 100);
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
  return total;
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

  const outstandingLoan = debts
    .filter((d) => d.businessId === businessId && d.direction === 'iOwe' && d.status === 'open')
    .reduce((acc, d) => acc + d.remainingBalance, 0);

  const totalTakenOut = profitTaken + loanTaken;
  const netPosition = profitTaken - invested - outstandingLoan;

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

  return {
    iOwe,
    theyOwe,
    netPosition: theyOwe - iOwe,
    totalBorrowed,
    totalRepaidByMe,
    totalLent,
    totalRepaidToMe,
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

  return {
    openingBalance: account.openingBalance,
    currentBalance: account.currentBalance,
    totalIn,
    totalOut,
    netChange: account.currentBalance - account.openingBalance,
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
    prev.total += a.currentBalance;
    if (a.currentBalance >= 0) prev.positive += a.currentBalance;
    else prev.negative += a.currentBalance;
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

  const debtNet = totalTheyOwe - totalIOwe;
  const netAfterDebts = accountsTotal - totalIOwe;
  const netPosition = accountsTotal - totalIOwe + totalTheyOwe;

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
    totalCharged += tx.amount;
    count++;
    const parentTx = tx.relatedTransactionId ? byId.get(tx.relatedTransactionId) : undefined;
    const parentType = parentTx?.type || 'other';
    byParentType[parentType] = (byParentType[parentType] ?? 0) + tx.amount;
    byAccount[tx.accountId] = (byAccount[tx.accountId] ?? 0) + tx.amount;
    entries.push({ chargeTx: tx, parentTx });
  }

  return { totalCharged, count, byParentType, byAccount, entries };
}

