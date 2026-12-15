import { describe, expect, it } from 'vitest';
import {
  advanceDueDate,
  advanceDueDateByPeriods,
  applyDebtMutation,
  buildNextMonthBudgetDraft,
  classifySpendCategory,
  computeAccountReconciliation,
  computeAccountSummary,
  computeBudgetProgress,
  computeCategoryLimitProgress,
  computeBusinessPosition,
  computeConsolidatedNetSummary,
  computeCoveredMonths,
  computeMonthIncomeBreakdown,
  computeMonthlyCategorySpendingTrends,
  computeNetSummary,
  computePersonPosition,
  computeSavingsGoalProgress,
  computeTaskProgress,
  computeTransactionChargesSummary,
  convertAmountWithFx,
  convertTransactionAmountsForDisplay,
  formatMoney,
  generateDueIncomeEvents,
  getAccountDeltas,
  getDueRecurringTransactions,
  getTransactionBaseAndBonus,
  getUpcomingRecurringReminders,
  isChargeTransaction,
  isEarnedIncomeTransaction,
  isSavingsTransaction,
  parseDecimalInput,
  sanitizeDecimalInput,
  sumTransactionsByIds,
  truncateTo2Decimals,
} from './finance';
import type { Account, BudgetItem, Debt, IncomeStream, RecurringTransaction, Transaction } from './schemas';

describe('Mali Financial Engine (decimal math up to 2 places & rules)', () => {
  it('formats RWF, USD, decimals without rounding up, and compact k shorthand accurately', () => {
    expect(formatMoney(150000, 'RWF')).toBe('150,000');
    expect(formatMoney(150000, 'RWF', { compact: true })).toBe('150k');
    expect(formatMoney(33500, 'RWF', { compact: true })).toBe('33.5k');
    expect(formatMoney(1500, 'USD', { withSymbol: true })).toBe('$1,500');
    expect(formatMoney(1500.75, 'USD', { withSymbol: true })).toBe('$1,500.75');
    expect(formatMoney(1500.999, 'USD', { withSymbol: true })).toBe('$1,500.99');
    expect(formatMoney(1500.009, 'USD')).toBe('1,500');
  });

  it('truncates, sanitizes, and parses decimals up to 2 places without rounding up', () => {
    expect(truncateTo2Decimals(12.349)).toBe(12.34);
    expect(truncateTo2Decimals(12.999)).toBe(12.99);
    expect(truncateTo2Decimals(-12.999)).toBe(-12.99);
    expect(truncateTo2Decimals(1.009)).toBe(1);
    expect(truncateTo2Decimals(10.1 + 20.2)).toBe(30.3);

    expect(sanitizeDecimalInput('1,234.567')).toBe('1234.56');
    expect(sanitizeDecimalInput('-99.999', { allowNegative: true })).toBe('-99.99');
    expect(sanitizeDecimalInput('12..3.4')).toBe('12.34');

    expect(parseDecimalInput('42.999')).toBe(42.99);
    expect(parseDecimalInput('-5.259')).toBe(0);
    expect(parseDecimalInput('-5.259', { allowNegative: true })).toBe(-5.25);

    const budget = computeBudgetProgress(100.5, 40.25);
    expect(budget.remaining).toBe(60.25);
    expect(budget.pct).toBe(40.04);
  });

  it('computes exact account balance deltas for expenses, income, and transfers', () => {
    expect(getAccountDeltas({ type: 'expense', amount: 1000, accountId: 'acc1' })).toEqual({ acc1: -1000 });
    expect(getAccountDeltas({ type: 'income', amount: 80000, accountId: 'acc1' })).toEqual({ acc1: 80000 });
    expect(getAccountDeltas({ type: 'transfer', amount: 5000, accountId: 'acc1', toAccountId: 'acc2' })).toEqual({
      acc1: -5000,
      acc2: 5000,
    });
  });

  it('computes budget remaining and overspend correctly', () => {
    const ok = computeBudgetProgress(30000, 1000);
    expect(ok.remaining).toBe(29000);
    expect(ok.overBy).toBe(0);
    expect(ok.status).toBe('partial');

    const over = computeBudgetProgress(30000, 35000);
    expect(over.remaining).toBe(-5000);
    expect(over.overBy).toBe(5000);
    expect(over.status).toBe('done');
  });

  it('enforces Rule B (top-up existing debt) and Rule C (partial payment)', () => {
    // Initial borrow 20,000 from Mom
    const d1 = applyDebtMutation({
      ownerId: 'u1',
      idIfNew: 'debt_mom',
      personId: 'p_mom',
      personName: 'Mom',
      direction: 'iOwe',
      kind: 'increase',
      amount: 20000,
      month: '2026-10',
    });
    expect(d1.remainingBalance).toBe(20000);

    // Top-up another 13,000 -> same row becomes 33,000
    const d2 = applyDebtMutation({
      existingDebt: d1,
      ownerId: 'u1',
      idIfNew: 'ignored',
      personId: 'p_mom',
      personName: 'Mom',
      direction: 'iOwe',
      kind: 'increase',
      amount: 13000,
      month: '2026-11',
    });
    expect(d2.id).toBe('debt_mom');
    expect(d2.principalTotal).toBe(33000);
    expect(d2.remainingBalance).toBe(33000);

    // Partial payment of 10,000 -> 23,000 left
    const d3 = applyDebtMutation({
      existingDebt: d2,
      ownerId: 'u1',
      idIfNew: 'ignored',
      personId: 'p_mom',
      personName: 'Mom',
      direction: 'iOwe',
      kind: 'repayment',
      amount: 10000,
      month: '2026-11',
    });
    expect(d3.paidTotal).toBe(10000);
    expect(d3.remainingBalance).toBe(23000);
    expect(d3.status).toBe('open');
  });

  it('enforces Rule A carry-over of unpaid debts and recurring necessities to next month', () => {
    const prevItems: BudgetItem[] = [
      {
        id: 'b1',
        ownerId: 'u1',
        month: '2026-11',
        category: 'necessities',
        title: 'Rent',
        plannedAmount: 50000,
        spentAmount: 50000,
        status: 'done',
        sortOrder: 0,
      },
      {
        id: 'b2',
        ownerId: 'u1',
        month: '2026-11',
        category: 'purchases',
        title: 'Headphones',
        plannedAmount: 25000,
        spentAmount: 0,
        status: 'planned',
        sortOrder: 1,
      },
    ];
    const openDebts: Debt[] = [
      {
        id: 'debt_mom',
        ownerId: 'u1',
        personId: 'p_mom',
        personName: 'Mom',
        direction: 'iOwe',
        principalTotal: 33000,
        paidTotal: 10000,
        remainingBalance: 23000,
        status: 'open',
        originMonth: '2026-10',
        lastActivityMonth: '2026-11',
      },
      {
        id: 'debt_settled',
        ownerId: 'u1',
        personId: 'p_kwizera',
        personName: 'Kwizera',
        direction: 'theyOwe',
        principalTotal: 10000,
        paidTotal: 10000,
        remainingBalance: 0,
        status: 'settled',
        originMonth: '2026-10',
        lastActivityMonth: '2026-11',
      },
    ];

    const nextDraft = buildNextMonthBudgetDraft({
      ownerId: 'u1',
      fromMonth: '2026-11',
      toMonth: '2026-12',
      previousItems: prevItems,
      openDebts,
    });

    // Only Rent (necessities) and Mom's open 23k debt should carry over
    expect(nextDraft).toHaveLength(2);
    expect(nextDraft[0].title).toBe('Rent');
    expect(nextDraft[0].plannedAmount).toBe(50000);
    expect(nextDraft[1].category).toBe('debts');
    expect(nextDraft[1].plannedAmount).toBe(23000);
    expect(nextDraft[1].status).toBe('carried');
    expect(nextDraft[1].carriedFromMonth).toBe('2026-11');
  });

  it('computes business investment, loan draw, and net position', () => {
    const txs: Transaction[] = [
      {
        id: 't1',
        ownerId: 'u1',
        month: '2026-12',
        date: '2026-12-01',
        type: 'business_investment',
        amount: 100000,
        accountId: 'a1',
        businessId: 'biz1',
      },
      {
        id: 't2',
        ownerId: 'u1',
        month: '2026-12',
        date: '2026-12-05',
        type: 'business_draw',
        amount: 40000,
        accountId: 'a1',
        businessId: 'biz1',
        businessDrawKind: 'loan',
      },
      {
        id: 't3',
        ownerId: 'u1',
        month: '2026-12',
        date: '2026-12-10',
        type: 'business_draw',
        amount: 60000,
        accountId: 'a1',
        businessId: 'biz1',
        businessDrawKind: 'income',
      },
    ];
    const debts: Debt[] = [
      {
        id: 'd_biz',
        ownerId: 'u1',
        personName: 'Business A (Loan)',
        direction: 'iOwe',
        businessId: 'biz1',
        principalTotal: 40000,
        paidTotal: 15000,
        remainingBalance: 25000,
        status: 'open',
        originMonth: '2026-12',
        lastActivityMonth: '2026-12',
      },
    ];

    const pos = computeBusinessPosition('biz1', txs, debts);
    expect(pos.invested).toBe(100000);
    expect(pos.profitTaken).toBe(60000);
    expect(pos.loanTaken).toBe(40000);
    expect(pos.outstandingLoan).toBe(25000);
    expect(pos.totalTakenOut).toBe(100000);
    expect(pos.netPosition).toBe(-65000);
    expect(pos.inProfit).toBe(false);
  });

  it('handles income expectation scheduling and advancement', () => {
    expect(advanceDueDate('2026-12-01', 'weekly')).toBe('2026-12-08');
    expect(advanceDueDate('2026-12-01', 'biweekly')).toBe('2026-12-15');
    expect(advanceDueDate('2026-12-01', 'monthly')).toBe('2027-01-01');
    expect(advanceDueDate('2026-12-01', 'one_off')).toBeNull();

    const streams: IncomeStream[] = [
      {
        id: 's1',
        ownerId: 'u1',
        name: 'Salary',
        expectedAmount: 100000,
        frequency: 'monthly',
        nextDueDate: '2026-12-11',
        active: true,
      },
    ];
    const due = generateDueIncomeEvents(streams, '2026-12-11', new Set());
    expect(due).toHaveLength(1);
    expect(due[0].stream.name).toBe('Salary');
  });

  it('computes transaction group totals and subtask progress', () => {
    const txs: Transaction[] = [
      { id: 't1', ownerId: 'u1', month: '2026-12', date: '2026-12-11', type: 'expense', amount: 1500, accountId: 'a1' },
      { id: 't2', ownerId: 'u1', month: '2026-12', date: '2026-12-11', type: 'expense', amount: 1500, accountId: 'a1' },
      { id: 't3', ownerId: 'u1', month: '2026-12', date: '2026-12-11', type: 'expense', amount: 5000, accountId: 'a1' },
      { id: 't4', ownerId: 'u1', month: '2026-12', date: '2026-12-11', type: 'expense', amount: 12000, accountId: 'a1' },
    ];
    expect(sumTransactionsByIds(txs, ['t1', 't2', 't3', 't4'])).toBe(20000);
    expect(
      computeTaskProgress(
        [
          { id: 's1', title: 'A', done: true },
          { id: 's2', title: 'B', done: false },
        ],
        0,
      ),
    ).toBe(50);
  });

  it('computes category-specific budget limit progress and warning levels', () => {
    expect(computeCategoryLimitProgress(25000, undefined).level).toBe('none');

    const ok = computeCategoryLimitProgress(50000, 100000);
    expect(ok.level).toBe('ok');
    expect(ok.pct).toBe(50);
    expect(ok.remaining).toBe(50000);

    const warn = computeCategoryLimitProgress(85000, 100000);
    expect(warn.level).toBe('warning');
    expect(warn.pct).toBe(85);
    expect(warn.remaining).toBe(15000);
    expect(warn.overBy).toBe(0);

    const atLimit = computeCategoryLimitProgress(100000, 100000);
    expect(atLimit.level).toBe('warning');
    expect(atLimit.pct).toBe(100);
    expect(atLimit.overBy).toBe(0);

    const over = computeCategoryLimitProgress(120000, 100000);
    expect(over.level).toBe('over');
    expect(over.pct).toBe(100);
    expect(over.rawPct).toBe(120);
    expect(over.overBy).toBe(20000);
    expect(over.remaining).toBe(0);
  });

  it('filters due recurring scheduled transactions by active, autoPost, and due date', () => {
    const items: RecurringTransaction[] = [
      {
        id: 'rec_rent',
        ownerId: 'u1',
        title: 'Rent',
        type: 'expense',
        amount: 50000,
        accountId: 'acc1',
        frequency: 'monthly',
        nextDueDate: '2026-12-10',
        autoPost: true,
        active: true,
      },
      {
        id: 'rec_sub',
        ownerId: 'u1',
        title: 'Cloud Hosting',
        type: 'expense',
        amount: 20000,
        accountId: 'acc1',
        frequency: 'monthly',
        nextDueDate: '2026-12-11',
        autoPost: false,
        active: true,
      },
      {
        id: 'rec_future',
        ownerId: 'u1',
        title: 'Internet',
        type: 'expense',
        amount: 9000,
        accountId: 'acc1',
        frequency: 'monthly',
        nextDueDate: '2026-12-15',
        autoPost: true,
        active: true,
      },
      {
        id: 'rec_paused',
        ownerId: 'u1',
        title: 'Gym',
        type: 'expense',
        amount: 15000,
        accountId: 'acc1',
        frequency: 'monthly',
        nextDueDate: '2026-12-01',
        autoPost: true,
        active: false,
      },
    ];

    expect(getDueRecurringTransactions(items, '2026-12-11').map((i) => i.id)).toEqual(['rec_rent', 'rec_sub']);
    expect(getDueRecurringTransactions(items, '2026-12-11', { autoPostOnly: true }).map((i) => i.id)).toEqual(['rec_rent']);
    expect(getDueRecurringTransactions(items, '2026-12-11', { manualOnly: true }).map((i) => i.id)).toEqual(['rec_sub']);

    const reminders = getUpcomingRecurringReminders(
      [
        ...items,
        {
          id: 'rec_weekly',
          ownerId: 'u1',
          title: 'Weekly Market',
          type: 'expense',
          amount: 12000,
          accountId: 'acc1',
          frequency: 'weekly',
          nextDueDate: '2026-12-13',
          reminderDaysBefore: 2,
          autoPost: false,
          active: true,
        },
        {
          id: 'rec_soon_custom',
          ownerId: 'u1',
          title: 'Annual Domain',
          type: 'expense',
          amount: 18000,
          accountId: 'acc1',
          frequency: 'yearly',
          nextDueDate: '2026-12-15',
          reminderDaysBefore: 5,
          autoPost: false,
          active: true,
        },
      ],
      '2026-12-11',
      2,
    );
    expect(reminders.map((r) => [r.recurring.id, r.urgency, r.daysUntilDue])).toEqual([
      ['rec_rent', 'overdue', -1],
      ['rec_sub', 'due_today', 0],
      ['rec_weekly', 'upcoming', 2],
      ['rec_soon_custom', 'upcoming', 4],
    ]);
  });

  it('computes person position and account summary accurately', () => {
    const txs: Transaction[] = [
      { id: 't1', ownerId: 'u1', month: '2026-12', date: '2026-12-01', type: 'income', amount: 100000, accountId: 'a1' },
      { id: 't2', ownerId: 'u1', month: '2026-12', date: '2026-12-02', type: 'lent', amount: 25000, accountId: 'a1', personId: 'p1' },
      { id: 't3', ownerId: 'u1', month: '2026-12', date: '2026-12-03', type: 'lent_repayment', amount: 10000, accountId: 'a2', personId: 'p1' },
      { id: 't4', ownerId: 'u1', month: '2026-12', date: '2026-12-04', type: 'transfer', amount: 15000, accountId: 'a1', toAccountId: 'a2' },
    ];
    const debts: Debt[] = [
      {
        id: 'd1',
        ownerId: 'u1',
        personId: 'p1',
        personName: 'Kwizera',
        direction: 'theyOwe',
        principalTotal: 25000,
        paidTotal: 10000,
        remainingBalance: 15000,
        status: 'open',
        originMonth: '2026-12',
        lastActivityMonth: '2026-12',
      },
    ];
    const personPos = computePersonPosition('p1', txs, debts);
    expect(personPos.theyOwe).toBe(15000);
    expect(personPos.iOwe).toBe(0);
    expect(personPos.netPosition).toBe(15000);
    expect(personPos.totalLent).toBe(25000);
    expect(personPos.totalRepaidToMe).toBe(10000);
    expect(personPos.txCount).toBe(2);

    const acc: Account = {
      id: 'a1',
      ownerId: 'u1',
      name: 'MoMo',
      type: 'mobile_money',
      openingBalance: 50000,
      currentBalance: 110000,
    };
    const accSummary = computeAccountSummary(acc, txs);
    expect(accSummary.totalIn).toBe(100000);
    expect(accSummary.totalOut).toBe(40000);
    expect(accSummary.netChange).toBe(60000);
    expect(accSummary.txCount).toBe(3);
  });

  it('computes net summary across positive, negative accounts and debts', () => {
    const accounts: Array<Pick<Account, 'currentBalance'>> = [
      { currentBalance: 120000 },
      { currentBalance: -20000 },
    ];
    const debts: Array<Pick<Debt, 'direction' | 'status' | 'remainingBalance'>> = [
      { direction: 'iOwe', status: 'open', remainingBalance: 60000 },
      { direction: 'theyOwe', status: 'open', remainingBalance: 15000 },
      { direction: 'iOwe', status: 'settled', remainingBalance: 5000 },
    ];
    const summary = computeNetSummary(accounts, debts);
    expect(summary.accountsTotal).toBe(100000);
    expect(summary.positiveAccountsTotal).toBe(120000);
    expect(summary.negativeAccountsTotal).toBe(-20000);
    expect(summary.totalIOwe).toBe(60000);
    expect(summary.totalTheyOwe).toBe(15000);
    expect(summary.debtNet).toBe(-45000);
    expect(summary.netAfterDebts).toBe(40000);
    expect(summary.netPosition).toBe(55000);
  });

  it('excludes archived accounts and separates multi-currency wallet totals', () => {
    const accounts: Array<Pick<Account, 'currentBalance' | 'currency' | 'archived'>> = [
      { currentBalance: 100000, currency: 'RWF' },
      { currentBalance: 5000, currency: 'USD' },
      { currentBalance: 999999, currency: 'RWF', archived: true },
    ];
    const summary = computeNetSummary(accounts, [], 'RWF');
    expect(summary.accountsTotal).toBe(100000);
    expect(summary.hasMultipleCurrencies).toBe(true);
    expect(summary.currencyTotals).toEqual([
      { currency: 'RWF', total: 100000, positive: 100000, negative: 0 },
      { currency: 'USD', total: 5000, positive: 5000, negative: 0 },
    ]);
  });

  it('computes connected transaction charges summary by parent type and wallet', () => {
    const txs: Transaction[] = [
      {
        id: 'tx_parent_trf',
        ownerId: 'u1',
        month: '2026-12',
        date: '2026-12-11',
        type: 'transfer',
        amount: 50000,
        accountId: 'acc_momo',
        toAccountId: 'acc_bank',
        chargeAmount: 800,
        chargeTransactionId: 'tx_fee_1',
      },
      {
        id: 'tx_fee_1',
        ownerId: 'u1',
        month: '2026-12',
        date: '2026-12-11',
        type: 'expense',
        amount: 800,
        accountId: 'acc_momo',
        freeCategory: 'charges',
        isCharge: true,
        relatedTransactionId: 'tx_parent_trf',
        note: 'Charges · Transfer',
      },
      {
        id: 'tx_fee_2',
        ownerId: 'u1',
        month: '2026-12',
        date: '2026-12-11',
        type: 'expense',
        amount: 500,
        accountId: 'acc_bank',
        freeCategory: 'charges',
        isCharge: true,
      },
    ];
    expect(isChargeTransaction(txs[0])).toBe(false);
    expect(isChargeTransaction(txs[1])).toBe(true);
    const summary = computeTransactionChargesSummary(txs);
    expect(summary.totalCharged).toBe(1300);
    expect(summary.count).toBe(2);
    expect(summary.byParentType).toEqual({ transfer: 800, other: 500 });
    expect(summary.byAccount).toEqual({ acc_momo: 800, acc_bank: 500 });
    expect(summary.entries[0].parentTx?.id).toBe('tx_parent_trf');
  });

  it('computes savings goal progress without rounding up and detects savings spending', () => {
    const p1 = computeSavingsGoalProgress(100.33, 300, 150);
    expect(p1.saved).toBe(100.33);
    expect(p1.target).toBe(300);
    expect(p1.allocated).toBe(150);
    expect(p1.remaining).toBe(199.67);
    expect(p1.pct).toBe(33.44);
    expect(p1.completed).toBe(false);

    const pDone = computeSavingsGoalProgress(500.5, 500, 500);
    expect(pDone.remaining).toBe(0);
    expect(pDone.pct).toBe(100);
    expect(pDone.rawPct).toBe(100.1);
    expect(pDone.completed).toBe(true);

    const budgetItems: Array<Pick<BudgetItem, 'id' | 'category'>> = [
      { id: 'bi_sav', category: 'savings' },
      { id: 'bi_food', category: 'necessities' },
    ];
    expect(isSavingsTransaction({ type: 'expense', savingsGoalId: 'sg_1' }, budgetItems)).toBe(true);
    expect(isSavingsTransaction({ type: 'expense', budgetItemId: 'bi_sav' }, budgetItems)).toBe(true);
    expect(isSavingsTransaction({ type: 'expense', budgetItemId: 'bi_food' }, budgetItems)).toBe(false);
    expect(isSavingsTransaction({ type: 'transfer', freeCategory: 'savings' }, budgetItems)).toBe(true);
  });

  it('handles advance salary periods, bonus splitting, salary receivables, and uncollectible exclusion', () => {
    expect(advanceDueDateByPeriods('2026-01-25', 'monthly', 2)).toBe('2026-03-25');
    expect(computeCoveredMonths('2026-01', 2)).toEqual(['2026-01', '2026-02']);

    // Bonus split preserves 2 decimals without rounding up
    expect(getTransactionBaseAndBonus({ amount: 500000.75, bonusAmount: 100000.259 })).toEqual({
      base: 400000.5,
      bonus: 100000.25,
      total: 500000.75,
    });

    // Earned income recognition includes salary receivable repayments linked to incomeStream/incomeSource
    expect(isEarnedIncomeTransaction({ type: 'income' })).toBe(true);
    expect(isEarnedIncomeTransaction({ type: 'lent_repayment', incomeStreamId: 'str_1' })).toBe(true);
    expect(isEarnedIncomeTransaction({ type: 'lent_repayment' })).toBe(false);
    expect(isEarnedIncomeTransaction({ type: 'business_draw', businessDrawKind: 'loan' })).toBe(false);

    // 2-month advance salary (600,000 base + 50,000 bonus) paid in 2026-01 covering 2026-01 and 2026-02
    const txs: Transaction[] = [
      {
        id: 'tx_adv',
        ownerId: 'u1',
        month: '2026-01',
        date: '2026-01-28',
        type: 'income',
        amount: 650000,
        bonusAmount: 50000,
        advanceMonths: 2,
        coveredMonths: ['2026-01', '2026-02'],
        accountId: 'acc1',
        incomeStreamId: 'str_salary',
        incomeSourceId: 'src_acme',
      },
      {
        id: 'tx_col',
        ownerId: 'u1',
        month: '2026-02',
        date: '2026-02-10',
        type: 'lent_repayment',
        amount: 120000,
        bonusAmount: 20000,
        accountId: 'acc1',
        debtId: 'debt_sal',
        incomeStreamId: 'str_salary',
        incomeSourceId: 'src_acme',
      },
    ];

    const m1 = computeMonthIncomeBreakdown('2026-01', txs, { streamId: 'str_salary' });
    expect(m1.cashReceived).toBe(650000);
    expect(m1.baseReceived).toBe(600000);
    expect(m1.bonusReceived).toBe(50000);
    expect(m1.recognizedForMonth).toBe(350000);
    expect(m1.advanceCarriedOut).toBe(300000);
    expect(m1.advanceCarriedIn).toBe(0);

    const m2 = computeMonthIncomeBreakdown('2026-02', txs, { streamId: 'str_salary' });
    expect(m2.cashReceived).toBe(120000);
    expect(m2.bonusReceived).toBe(20000);
    expect(m2.advanceCarriedIn).toBe(300000);
    expect(m2.recognizedForMonth).toBe(420000);

    // Uncollectible receivables must be excluded from active net summary and next-month carry-over
    const debts: Debt[] = [
      {
        id: 'd_open_sal',
        ownerId: 'u1',
        personName: 'Acme Corp',
        direction: 'theyOwe',
        kind: 'salary',
        incomeStreamId: 'str_salary',
        principalTotal: 250000,
        paidTotal: 0,
        remainingBalance: 250000,
        status: 'open',
        delayStatus: 'delayed',
        originMonth: '2026-01',
        lastActivityMonth: '2026-01',
      },
      {
        id: 'd_dead_sal',
        ownerId: 'u1',
        personName: 'Old Co',
        direction: 'theyOwe',
        kind: 'salary',
        principalTotal: 150000,
        paidTotal: 0,
        remainingBalance: 0,
        status: 'uncollectible',
        originMonth: '2025-11',
        lastActivityMonth: '2025-11',
      },
    ];
    const net = computeNetSummary([{ currentBalance: 100000 }], debts);
    expect(net.totalTheyOwe).toBe(250000);
    expect(net.netPosition).toBe(350000);

    const draft = buildNextMonthBudgetDraft({
      ownerId: 'u1',
      fromMonth: '2026-01',
      toMonth: '2026-02',
      previousItems: [],
      openDebts: debts,
    });
    expect(draft).toHaveLength(1);
    expect(draft[0].debtId).toBe('d_open_sal');
  });

  it('computes monthly spending trends by category with 2-decimal truncation', () => {
    const budgetItems: Array<Pick<BudgetItem, 'id' | 'category'>> = [
      { id: 'bi_rent', category: 'necessities' },
      { id: 'bi_gear', category: 'purchases' },
      { id: 'bi_sav', category: 'savings' },
    ];

    const txs: Transaction[] = [
      {
        id: 'tx1',
        ownerId: 'u1',
        month: '2026-10',
        date: '2026-10-02',
        type: 'expense',
        amount: 50.559,
        accountId: 'a1',
        budgetItemId: 'bi_rent',
      },
      {
        id: 'tx2',
        ownerId: 'u1',
        month: '2026-10',
        date: '2026-10-03',
        type: 'expense',
        amount: 1.999,
        accountId: 'a1',
        isCharge: true,
        freeCategory: 'charges',
      },
      {
        id: 'tx3',
        ownerId: 'u1',
        month: '2026-11',
        date: '2026-11-05',
        type: 'expense',
        amount: 120.25,
        accountId: 'a1',
        budgetItemId: 'bi_gear',
      },
      {
        id: 'tx4',
        ownerId: 'u1',
        month: '2026-11',
        date: '2026-11-08',
        type: 'expense',
        amount: 40,
        accountId: 'a1',
        savingsGoalId: 'sg_1',
      },
      {
        id: 'tx5',
        ownerId: 'u1',
        month: '2026-12',
        date: '2026-12-01',
        type: 'business_investment',
        amount: 200,
        accountId: 'a1',
        businessId: 'biz_1',
      },
      {
        id: 'tx6',
        ownerId: 'u1',
        month: '2026-12',
        date: '2026-12-02',
        type: 'income',
        amount: 500,
        accountId: 'a1',
      },
      {
        id: 'tx7',
        ownerId: 'u1',
        month: '2026-12',
        date: '2026-12-04',
        type: 'expense',
        amount: 15.1,
        accountId: 'a1',
      },
    ];

    expect(classifySpendCategory(txs[1], budgetItems)).toBe('charges');
    expect(classifySpendCategory(txs[3], budgetItems)).toBe('savings');
    expect(classifySpendCategory(txs[4], budgetItems)).toBe('investments');
    expect(classifySpendCategory(txs[6], budgetItems)).toBe('other');

    const trends = computeMonthlyCategorySpendingTrends(
      ['2026-10', '2026-11', '2026-12'],
      txs,
      budgetItems,
      { shortMonthLabel: true },
    );

    expect(trends.points).toHaveLength(3);
    expect(trends.points[0].month).toBe('Oct');
    expect(trends.points[0].fullMonth).toBe('Oct 2026');
    expect(trends.points[0].necessities).toBe(50.55);
    expect(trends.points[0].charges).toBe(1.99);
    expect(trends.points[0].total).toBe(52.54);

    expect(trends.points[1].purchases).toBe(120.25);
    expect(trends.points[1].savings).toBe(40);
    expect(trends.points[1].total).toBe(160.25);

    expect(trends.points[2].investments).toBe(200);
    expect(trends.points[2].other).toBe(15.1);
    expect(trends.points[2].total).toBe(215.1);

    expect(trends.activeCategories).toEqual([
      'necessities',
      'purchases',
      'savings',
      'investments',
      'charges',
      'other',
    ]);
    expect(trends.grandTotal).toBe(427.89);
  });

  it('computes wallet balance reconciliation drift and multi-currency FX consolidation', () => {
    const acc: Account = {
      id: 'a1',
      ownerId: 'u1',
      name: 'Bank',
      type: 'bank',
      openingBalance: 10000,
      currentBalance: 16500,
    };
    const txs: Transaction[] = [
      { id: 't1', ownerId: 'u1', month: '2026-12', date: '2026-12-01', type: 'income', amount: 8000, accountId: 'a1' },
      { id: 't2', ownerId: 'u1', month: '2026-12', date: '2026-12-02', type: 'expense', amount: 2500, accountId: 'a1' },
    ];
    const rec = computeAccountReconciliation(acc, txs);
    expect(rec.ledgerNetChange).toBe(5500);
    expect(rec.expectedBalance).toBe(15500);
    expect(rec.drift).toBe(1000);
    expect(rec.isBalanced).toBe(false);

    const balanced = computeAccountReconciliation({ ...acc, currentBalance: 15500 }, txs);
    expect(balanced.drift).toBe(0);
    expect(balanced.isBalanced).toBe(true);

    // FX conversion preserves 2 decimals without rounding up
    const conv = convertAmountWithFx(10.5, 'USD', 'RWF', { USD: 1380.123 });
    expect(conv.converted).toBe(14491.29);
    expect(conv.missingRate).toBe(false);

    const consolidated = computeConsolidatedNetSummary(
      [
        { currentBalance: 100000, currency: 'RWF' },
        { currentBalance: 100, currency: 'USD' },
        { currentBalance: 50000, currency: 'RWF', archived: true },
      ],
      [{ direction: 'iOwe', status: 'open', remainingBalance: 20000 }],
      'RWF',
      { USD: 1380 },
    );
    expect(consolidated.accountsTotal).toBe(238000);
    expect(consolidated.netAfterDebts).toBe(218000);
    expect(consolidated.netPosition).toBe(218000);
    expect(consolidated.missingCurrencies).toEqual([]);

    // Switching primary display currency to USD converts legacy (undefined -> RWF) accounts & RWF debts
    const usdRate = 1 / 1476.17;
    const usdSummary = computeConsolidatedNetSummary(
      [
        { currentBalance: 147617 }, // legacy undefined currency defaults to RWF
        { currentBalance: 50, currency: 'USD' },
      ],
      [{ direction: 'theyOwe', status: 'open', remainingBalance: 14761.7 }],
      'USD',
      { RWF: usdRate },
    );
    expect(usdSummary.accountsTotal).toBe(150);
    expect(usdSummary.totalTheyOwe).toBe(10);
    expect(usdSummary.netPosition).toBe(160);
    expect(usdSummary.missingCurrencies).toEqual([]);

    const convertedTx = convertTransactionAmountsForDisplay(
      {
        amount: 147617,
        bonusAmount: 14761.7,
        chargeAmount: 1476.17,
        currency: 'RWF',
      },
      'RWF',
      'USD',
      { RWF: usdRate },
    );
    expect(convertedTx.amount).toBe(100);
    expect(convertedTx.bonusAmount).toBe(10);
    expect(convertedTx.chargeAmount).toBe(1);
  });
});
