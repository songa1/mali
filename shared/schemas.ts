import { z } from 'zod';

const truncateTo2Decimals = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  const truncated = Math.trunc(Math.abs(n) * 100 + 1e-9) / 100;
  return truncated === 0 ? 0 : sign * truncated;
};

const moneySchema = z.number().finite().transform(truncateTo2Decimals);
const moneyNonNegSchema = z.number().finite().min(0).transform(truncateTo2Decimals);
const moneyPositiveSchema = z.number().finite().positive().transform(truncateTo2Decimals);

export const ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
export const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
export const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const CurrencyCodeSchema = z.enum(['RWF', 'USD', 'EUR', 'KES', 'UGX', 'GBP']);
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

export const CURRENCY_META: Record<CurrencyCode, { symbol: string; decimals: number; label: string }> = {
  RWF: { symbol: 'RWF', decimals: 0, label: 'Rwandan Franc (RWF)' },
  USD: { symbol: '$', decimals: 2, label: 'US Dollar (USD)' },
  EUR: { symbol: '€', decimals: 2, label: 'Euro (EUR)' },
  KES: { symbol: 'KES', decimals: 0, label: 'Kenyan Shilling (KES)' },
  UGX: { symbol: 'UGX', decimals: 0, label: 'Ugandan Shilling (UGX)' },
  GBP: { symbol: '£', decimals: 2, label: 'British Pound (GBP)' },
};

export const BudgetCategorySchema = z.enum([
  'necessities',
  'debts',
  'receivables',
  'purchases',
  'investments',
  'savings',
]);
export type BudgetCategory = z.infer<typeof BudgetCategorySchema>;

export const BudgetItemStatusSchema = z.enum(['planned', 'partial', 'done', 'carried']);
export type BudgetItemStatus = z.infer<typeof BudgetItemStatusSchema>;

export const TransactionTypeSchema = z.enum([
  'expense',
  'income',
  'debt_borrowed',
  'debt_payment',
  'lent',
  'lent_repayment',
  'business_investment',
  'business_draw',
  'transfer',
]);
export type TransactionType = z.infer<typeof TransactionTypeSchema>;

export const IncomeFrequencySchema = z.enum(['weekly', 'biweekly', 'monthly', 'yearly', 'one_off']);
export type IncomeFrequency = z.infer<typeof IncomeFrequencySchema>;

export const TaskStatusSchema = z.enum(['todo', 'doing', 'done']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskPrioritySchema = z.enum(['low', 'med', 'high', 'urgent']);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

export const NotificationPrefsSchema = z.object({
  overspend: z.boolean().default(true),
  nearLimit: z.boolean().default(true),
  notEarning: z.boolean().default(true),
  notEarningDays: z.number().int().min(1).max(60).default(7),
  incomeDue: z.boolean().default(true),
  debtReminders: z.boolean().default(true),
  monthStart: z.boolean().default(true),
  quietStart: z.string().regex(/^\d{2}:\d{2}$/).default('22:00'),
  quietEnd: z.string().regex(/^\d{2}:\d{2}$/).default('07:00'),
  pushEnabled: z.boolean().default(false),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefsSchema>;

export const UserProfileSchema = z.object({
  ownerId: z.string().regex(ID_REGEX),
  name: z.string().min(1).max(120),
  email: z.string().email().max(200),
  currency: CurrencyCodeSchema.default('RWF'),
  timezone: z.string().min(1).max(80).default('Africa/Kigali'),
  reportFrequency: z.enum(['off', 'weekly', 'monthly']).default('weekly'),
  reportDay: z.number().int().min(0).max(28).default(1),
  notificationPrefs: NotificationPrefsSchema,
  referralCode: z.string().min(4).max(32),
  referredBy: z.string().max(32).nullable().optional(),
  onboardingDone: z.boolean().default(false),
  resetPending: z.boolean().default(false),
  recurringTemplate: z
    .array(
      z.object({
        title: z.string().min(1).max(80),
        category: BudgetCategorySchema,
        plannedAmount: moneyNonNegSchema,
      }),
    )
    .max(50)
    .default([]),
});
export type UserProfile = z.infer<typeof UserProfileSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const AccountTypeSchema = z.enum(['cash', 'mobile_money', 'bank', 'other']);
export type AccountType = z.infer<typeof AccountTypeSchema>;

export const AccountSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  name: z.string().min(1).max(60),
  type: AccountTypeSchema,
  currency: CurrencyCodeSchema.optional(),
  openingBalance: moneySchema,
  currentBalance: moneySchema,
  archived: z.boolean().optional(),
});
export type Account = z.infer<typeof AccountSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const PersonSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  name: z.string().min(1).max(80),
  phone: z.string().max(40).optional(),
  note: z.string().max(200).optional(),
  archived: z.boolean().optional(),
});
export type Person = z.infer<typeof PersonSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const BusinessSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  name: z.string().min(1).max(80),
  note: z.string().max(200).optional(),
  archived: z.boolean().optional(),
});
export type Business = z.infer<typeof BusinessSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const IncomeStreamSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  name: z.string().min(1).max(80),
  expectedAmount: moneyNonNegSchema,
  frequency: IncomeFrequencySchema,
  nextDueDate: z.string().regex(DATE_REGEX),
  active: z.boolean().default(true),
});
export type IncomeStream = z.infer<typeof IncomeStreamSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const IncomeSourceSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  streamId: z.string().regex(ID_REGEX),
  name: z.string().min(1).max(80),
  businessId: z.string().regex(ID_REGEX).optional(),
  expectedAmount: moneyNonNegSchema.optional(),
});
export type IncomeSource = z.infer<typeof IncomeSourceSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const CategoryLimitsSchema = z.object({
  necessities: moneyNonNegSchema.optional(),
  debts: moneyNonNegSchema.optional(),
  receivables: moneyNonNegSchema.optional(),
  purchases: moneyNonNegSchema.optional(),
  investments: moneyNonNegSchema.optional(),
  savings: moneyNonNegSchema.optional(),
});
export type CategoryLimits = z.infer<typeof CategoryLimitsSchema>;

export const MonthContainerSchema = z.object({
  id: z.string().regex(MONTH_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  categoryLimits: CategoryLimitsSchema.optional(),
});
export type MonthContainer = z.infer<typeof MonthContainerSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const BudgetItemSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  month: z.string().regex(MONTH_REGEX),
  category: BudgetCategorySchema,
  title: z.string().min(1).max(100),
  plannedAmount: moneyNonNegSchema,
  spentAmount: moneyNonNegSchema.default(0),
  personId: z.string().regex(ID_REGEX).optional(),
  businessId: z.string().regex(ID_REGEX).optional(),
  debtId: z.string().regex(ID_REGEX).optional(),
  savingsGoalId: z.string().regex(ID_REGEX).optional(),
  status: BudgetItemStatusSchema.default('planned'),
  carriedFromMonth: z.string().regex(MONTH_REGEX).optional(),
  sortOrder: z.number().int().min(0).max(10000).default(0),
});
export type BudgetItem = z.infer<typeof BudgetItemSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const DebtStatusSchema = z.enum(['open', 'settled', 'uncollectible']);
export type DebtStatus = z.infer<typeof DebtStatusSchema>;

export const DebtKindSchema = z.enum(['loan', 'salary', 'other']);
export type DebtKind = z.infer<typeof DebtKindSchema>;

export const DebtDelayStatusSchema = z.enum(['on_track', 'delayed']);
export type DebtDelayStatus = z.infer<typeof DebtDelayStatusSchema>;

export const DebtSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  personId: z.string().regex(ID_REGEX).optional(),
  personName: z.string().min(1).max(100),
  direction: z.enum(['iOwe', 'theyOwe']),
  kind: DebtKindSchema.optional(),
  businessId: z.string().regex(ID_REGEX).optional(),
  incomeStreamId: z.string().regex(ID_REGEX).optional(),
  incomeSourceId: z.string().regex(ID_REGEX).optional(),
  expectedIncomeEventId: z.string().regex(ID_REGEX).optional(),
  principalTotal: moneyNonNegSchema,
  paidTotal: moneyNonNegSchema,
  remainingBalance: moneyNonNegSchema,
  status: DebtStatusSchema,
  delayStatus: DebtDelayStatusSchema.optional(),
  delayReason: z.string().max(240).optional(),
  note: z.string().max(240).optional(),
  originMonth: z.string().regex(MONTH_REGEX),
  lastActivityMonth: z.string().regex(MONTH_REGEX),
  carriedFromMonth: z.string().regex(MONTH_REGEX).optional(),
  dueDate: z.string().regex(DATE_REGEX).optional(),
});
export type Debt = z.infer<typeof DebtSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const TransactionSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  month: z.string().regex(MONTH_REGEX),
  date: z.string().regex(DATE_REGEX),
  type: TransactionTypeSchema,
  amount: moneyPositiveSchema,
  currency: CurrencyCodeSchema.optional(),
  accountId: z.string().regex(ID_REGEX),
  toAccountId: z.string().regex(ID_REGEX).optional(),
  budgetItemId: z.string().regex(ID_REGEX).optional(),
  freeCategory: z.string().max(60).optional(),
  note: z.string().max(240).optional(),
  personId: z.string().regex(ID_REGEX).optional(),
  debtId: z.string().regex(ID_REGEX).optional(),
  businessId: z.string().regex(ID_REGEX).optional(),
  businessDrawKind: z.enum(['income', 'loan']).optional(),
  taskId: z.string().regex(ID_REGEX).optional(),
  groupId: z.string().regex(ID_REGEX).optional(),
  savingsGoalId: z.string().regex(ID_REGEX).optional(),
  incomeStreamId: z.string().regex(ID_REGEX).optional(),
  incomeSourceId: z.string().regex(ID_REGEX).optional(),
  expectedIncomeEventId: z.string().regex(ID_REGEX).optional(),
  bonusAmount: moneyNonNegSchema.optional(),
  bonusNote: z.string().max(100).optional(),
  advanceMonths: z.number().int().min(1).max(24).optional(),
  coveredMonths: z.array(z.string().regex(MONTH_REGEX)).min(1).max(24).optional(),
  chargeAmount: moneyPositiveSchema.optional(),
  chargeTransactionId: z.string().regex(ID_REGEX).optional(),
  relatedTransactionId: z.string().regex(ID_REGEX).optional(),
  isCharge: z.boolean().optional(),
});
export type Transaction = z.infer<typeof TransactionSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const TransactionGroupSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  name: z.string().min(1).max(100),
  taskId: z.string().regex(ID_REGEX).optional(),
  businessId: z.string().regex(ID_REGEX).optional(),
  transactionIds: z.array(z.string().regex(ID_REGEX)).min(1).max(100),
  totalAmount: moneyNonNegSchema,
});
export type TransactionGroup = z.infer<typeof TransactionGroupSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const RecurringFrequencySchema = z.enum(['weekly', 'biweekly', 'monthly', 'yearly']);
export type RecurringFrequency = z.infer<typeof RecurringFrequencySchema>;

export const RecurringTransactionSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  title: z.string().min(1).max(100),
  type: TransactionTypeSchema,
  amount: moneyPositiveSchema,
  accountId: z.string().regex(ID_REGEX),
  toAccountId: z.string().regex(ID_REGEX).optional(),
  budgetItemId: z.string().regex(ID_REGEX).optional(),
  personId: z.string().regex(ID_REGEX).optional(),
  businessId: z.string().regex(ID_REGEX).optional(),
  businessDrawKind: z.enum(['income', 'loan']).optional(),
  incomeStreamId: z.string().regex(ID_REGEX).optional(),
  incomeSourceId: z.string().regex(ID_REGEX).optional(),
  taskId: z.string().regex(ID_REGEX).optional(),
  savingsGoalId: z.string().regex(ID_REGEX).optional(),
  note: z.string().max(240).optional(),
  chargeAmount: moneyPositiveSchema.optional(),
  frequency: RecurringFrequencySchema,
  nextDueDate: z.string().regex(DATE_REGEX),
  lastProcessedDate: z.string().regex(DATE_REGEX).optional(),
  autoPost: z.boolean().default(true),
  active: z.boolean().default(true),
  reminderDaysBefore: z.number().int().min(0).max(30).optional(),
});
export type RecurringTransaction = z.infer<typeof RecurringTransactionSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const SubtaskSchema = z.object({
  id: z.string().regex(ID_REGEX),
  title: z.string().min(1).max(120),
  done: z.boolean(),
  dueDate: z.string().regex(DATE_REGEX).optional(),
});
export type Subtask = z.infer<typeof SubtaskSchema>;

export const TaskNoteSchema = z.object({
  id: z.string().regex(ID_REGEX),
  text: z.string().min(1).max(500),
  createdAt: z.string().min(8).max(40),
});
export type TaskNote = z.infer<typeof TaskNoteSchema>;

export const TaskHistoryActionSchema = z.enum([
  'created',
  'status',
  'edited',
  'subtask_added',
  'subtask_toggled',
  'note_added',
  'note_deleted',
  'spend_linked',
]);
export type TaskHistoryAction = z.infer<typeof TaskHistoryActionSchema>;

export const TaskHistoryEntrySchema = z.object({
  id: z.string().regex(ID_REGEX),
  action: TaskHistoryActionSchema,
  summary: z.string().min(1).max(240),
  detail: z.string().max(400).optional(),
  timestamp: z.string().min(8).max(40),
});
export type TaskHistoryEntry = z.infer<typeof TaskHistoryEntrySchema>;

export const TaskSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  title: z.string().min(1).max(160),
  description: z.string().max(500).optional(),
  status: TaskStatusSchema.default('todo'),
  progress: z.number().finite().min(0).max(100).transform(truncateTo2Decimals).default(0),
  priority: TaskPrioritySchema.default('med'),
  dueDate: z.string().regex(DATE_REGEX).optional(),
  associationType: z.enum(['none', 'business', 'project', 'person']).default('none'),
  associationId: z.string().max(128).optional(),
  associationLabel: z.string().max(100).optional(),
  collaborators: z.array(z.string().regex(ID_REGEX)).max(20).default([]),
  subtasks: z.array(SubtaskSchema).max(50).default([]),
  linkedTransactionIds: z.array(z.string().regex(ID_REGEX)).max(100).default([]),
  linkedGroupIds: z.array(z.string().regex(ID_REGEX)).max(50).default([]),
  totalSpent: moneyNonNegSchema.default(0),
  notes: z.array(TaskNoteSchema).max(100).default([]),
  history: z.array(TaskHistoryEntrySchema).max(200).default([]),
});
export type Task = z.infer<typeof TaskSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const SavingsGoalStatusSchema = z.enum(['active', 'completed', 'archived']);
export type SavingsGoalStatus = z.infer<typeof SavingsGoalStatusSchema>;

export const SavingsGoalSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  title: z.string().min(1).max(100),
  targetAmount: moneyPositiveSchema,
  savedAmount: moneyNonNegSchema.default(0),
  allocatedFromBudget: moneyNonNegSchema.default(0),
  budgetItemId: z.string().regex(ID_REGEX).optional(),
  businessId: z.string().regex(ID_REGEX).optional(),
  targetDate: z.string().regex(DATE_REGEX).optional(),
  note: z.string().max(240).optional(),
  status: SavingsGoalStatusSchema.default('active'),
});
export type SavingsGoal = z.infer<typeof SavingsGoalSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const ExpectedIncomeStatusSchema = z.enum(['pending', 'delayed', 'received', 'partial', 'missed']);
export type ExpectedIncomeStatus = z.infer<typeof ExpectedIncomeStatusSchema>;

export const ExpectedIncomeEventSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  streamId: z.string().regex(ID_REGEX),
  streamName: z.string().min(1).max(80),
  dueDate: z.string().regex(DATE_REGEX),
  month: z.string().regex(MONTH_REGEX),
  expectedAmount: moneyNonNegSchema,
  actualAmount: moneyNonNegSchema.default(0),
  status: ExpectedIncomeStatusSchema.default('pending'),
  expectedArrivalDate: z.string().regex(DATE_REGEX).optional(),
  delayReason: z.string().max(240).optional(),
  willNeverCome: z.boolean().optional(),
  debtId: z.string().regex(ID_REGEX).optional(),
  bonusAmount: moneyNonNegSchema.optional(),
  advanceMonths: z.number().int().min(1).max(24).optional(),
  coveredMonths: z.array(z.string().regex(MONTH_REGEX)).min(1).max(24).optional(),
  sourceId: z.string().regex(ID_REGEX).optional(),
  accountId: z.string().regex(ID_REGEX).optional(),
  transactionId: z.string().regex(ID_REGEX).optional(),
});
export type ExpectedIncomeEvent = z.infer<typeof ExpectedIncomeEventSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const NotificationItemSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  type: z.enum([
    'overspend',
    'near_limit',
    'not_earning',
    'income_due',
    'debt_reminder',
    'recurring_reminder',
    'month_start',
    'system',
  ]),
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(400),
  read: z.boolean().default(false),
  actionRoute: z.string().max(120).optional(),
  dedupeKey: z.string().max(160).optional(),
});
export type NotificationItem = z.infer<typeof NotificationItemSchema> & {
  createdAt?: unknown;
};

export const PushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(500),
  keys: z.object({
    p256dh: z.string().min(10).max(300),
    auth: z.string().min(6).max(100),
  }),
});
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionSchema>;

export const AiHabitToneSchema = z.enum(['good', 'warn', 'tip']);
export type AiHabitTone = z.infer<typeof AiHabitToneSchema>;

export const AiAnalysisHabitSchema = z.object({
  title: z.string().min(1).max(120),
  detail: z.string().min(1).max(300),
  tone: AiHabitToneSchema,
});
export type AiAnalysisHabit = z.infer<typeof AiAnalysisHabitSchema>;

export const AiAdjustmentTargetSchema = z.enum(['budget_item', 'category_limit', 'general']);
export const AiAdjustmentStatusSchema = z.enum(['pending', 'applied', 'dismissed']);
export type AiAdjustmentStatus = z.infer<typeof AiAdjustmentStatusSchema>;

export const AiAnalysisAdjustmentSchema = z.object({
  id: z.string().regex(ID_REGEX),
  targetType: AiAdjustmentTargetSchema,
  targetId: z.string().max(128).optional(),
  category: BudgetCategorySchema.optional(),
  title: z.string().min(1).max(120),
  currentAmount: moneyNonNegSchema.optional(),
  suggestedAmount: moneyNonNegSchema.optional(),
  reason: z.string().min(1).max(300),
  status: AiAdjustmentStatusSchema.default('pending'),
  actedAt: z.string().min(8).max(40).optional(),
  actionNote: z.string().max(240).optional(),
});
export type AiAnalysisAdjustment = z.infer<typeof AiAnalysisAdjustmentSchema>;

export const AiAnalysisActionTypeSchema = z.enum([
  'applied_adjustment',
  'dismissed_adjustment',
  'reviewed',
  'note_added',
]);
export type AiAnalysisActionType = z.infer<typeof AiAnalysisActionTypeSchema>;

export const AiAnalysisActionEntrySchema = z.object({
  id: z.string().regex(ID_REGEX),
  action: AiAnalysisActionTypeSchema,
  adjustmentId: z.string().max(128).optional(),
  summary: z.string().min(1).max(240),
  detail: z.string().max(300).optional(),
  timestamp: z.string().min(8).max(40),
});
export type AiAnalysisActionEntry = z.infer<typeof AiAnalysisActionEntrySchema>;

export const AiAnalysisSnapshotSchema = z.object({
  earned: moneyNonNegSchema,
  spent: moneyNonNegSchema,
  totalCharges: moneyNonNegSchema,
  savingsRatePct: moneySchema,
});
export type AiAnalysisSnapshot = z.infer<typeof AiAnalysisSnapshotSchema>;

export const AiAnalysisLogSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  month: z.string().regex(MONTH_REGEX),
  currency: CurrencyCodeSchema,
  source: z.enum(['budget', 'reports']).default('budget'),
  headline: z.string().min(1).max(160),
  summary: z.string().min(1).max(600),
  habits: z.array(AiAnalysisHabitSchema).max(6).default([]),
  adjustments: z.array(AiAnalysisAdjustmentSchema).max(6).default([]),
  snapshot: AiAnalysisSnapshotSchema,
  actionsTaken: z.array(AiAnalysisActionEntrySchema).max(30).default([]),
  reviewed: z.boolean().default(false),
  reviewedAt: z.string().min(8).max(40).optional(),
});
export type AiAnalysisLog = z.infer<typeof AiAnalysisLogSchema> & {
  createdAt?: unknown;
  updatedAt?: unknown;
};

export const ActivityLogEntitySchema = z.enum([
  'transaction',
  'budget_item',
  'person',
  'account',
  'business',
  'task',
  'debt',
  'savings_goal',
  'ai_analysis',
]);
export type ActivityLogEntity = z.infer<typeof ActivityLogEntitySchema>;

export const ActivityLogActionSchema = z.enum(['edited', 'deleted', 'archived']);
export type ActivityLogAction = z.infer<typeof ActivityLogActionSchema>;

export const ActivityLogSchema = z.object({
  id: z.string().regex(ID_REGEX),
  ownerId: z.string().regex(ID_REGEX),
  entityType: ActivityLogEntitySchema,
  entityId: z.string().regex(ID_REGEX),
  action: ActivityLogActionSchema,
  title: z.string().min(1).max(160),
  summary: z.string().min(1).max(320),
  before: z.string().max(1500).optional(),
  after: z.string().max(1500).optional(),
});
export type ActivityLog = z.infer<typeof ActivityLogSchema> & {
  createdAt?: unknown;
};
