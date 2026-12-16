import { create } from 'zustand';
import {
  advanceDueDate,
  buildNextMonthBudgetDraft,
  getDateKey,
  getMonthKey,
  getUpcomingRecurringReminders,
  type RecurringReminderItem,
} from '@shared/finance';
import type {
  BudgetCategory,
  BudgetItem,
  CurrencyCode,
  Debt,
  MonthContainer,
  NotificationItem,
  RecurringFrequency,
  RecurringTransaction,
  Task,
  TransactionType,
} from '@shared/schemas';
import {
  commitMonthBudgetDraft,
  deleteBudgetItem,
  deleteRecurringTransaction,
  executeRecurringTransaction,
  saveBudgetItem,
  saveRecurringTransaction,
  syncDueAutoRecurringTransactions,
  syncDueRecurringReminders,
  updateCategoryLimit,
  updateRecurringTransaction,
} from '../lib/maliData';

export type RecurringActionKind = 'post' | 'skip' | 'toggle' | 'auto' | 'delete' | null;

export interface ScheduleFormInput {
  id?: string;
  title: string;
  type: TransactionType;
  amount: number;
  accountId: string;
  toAccountId?: string;
  budgetItemId?: string;
  personId?: string;
  businessId?: string;
  businessDrawKind?: 'income' | 'loan';
  incomeStreamId?: string;
  incomeSourceId?: string;
  taskId?: string;
  note?: string;
  chargeAmount?: number;
  frequency: RecurringFrequency;
  nextDueDate: string;
  reminderDaysBefore?: number;
  autoPost: boolean;
  active?: boolean;
}

interface BudgetStoreState {
  activeMonth: string;
  activeMonthDoc: MonthContainer | null;
  budgetItems: BudgetItem[];
  recurringTransactions: RecurringTransaction[];
  synced: boolean;

  creatingBudgetItem: boolean;
  savingBudgetItem: boolean;
  deletingBudgetItemId: string | null;
  savingCategoryLimit: boolean;
  loadingMonthDraft: boolean;
  confirmingMonthDraft: boolean;
  savingSchedule: boolean;
  busyRecurringId: string | null;
  busyRecurringAction: RecurringActionKind;
  syncingReminders: boolean;

  syncBudgetSnapshot: (payload: {
    activeMonth: string;
    activeMonthDoc: MonthContainer | null;
    budgetItems: BudgetItem[];
    recurringTransactions: RecurringTransaction[];
  }) => void;
  resetBudgetStore: () => void;

  getUpcomingReminders: (targetDate?: string, defaultLeadDays?: number) => RecurringReminderItem[];

  createBudgetItem: (
    uid: string,
    input: {
      month: string;
      category: BudgetCategory;
      title: string;
      plannedAmount: number;
      businessId?: string;
      savingsGoalId?: string;
      sortOrder?: number;
    },
  ) => Promise<BudgetItem>;

  updateBudgetItem: (
    uid: string,
    input: {
      id: string;
      month: string;
      category: BudgetCategory;
      title: string;
      plannedAmount: number;
      spentAmount: number;
      personId?: string;
      businessId?: string;
      debtId?: string;
      savingsGoalId?: string;
      status?: BudgetItem['status'];
      carriedFromMonth?: string;
      sortOrder?: number;
    },
  ) => Promise<BudgetItem>;

  removeBudgetItem: (uid: string, month: string, id: string) => Promise<void>;

  setCategoryLimit: (
    uid: string,
    month: string,
    category: BudgetCategory,
    limitAmount: number | null,
  ) => Promise<void>;

  prepareMonthDraft: (params: {
    ownerId: string;
    fromMonth: string;
    toMonth: string;
    previousItems: BudgetItem[];
    openDebts: Debt[];
    recurringTemplate?: Array<{ title: string; category: BudgetCategory; plannedAmount: number }>;
  }) => Array<Omit<BudgetItem, 'createdAt' | 'updatedAt'>>;

  confirmMonthDraft: (
    uid: string,
    toMonth: string,
    items: Array<Omit<BudgetItem, 'createdAt' | 'updatedAt'>>,
  ) => Promise<void>;

  saveSchedule: (uid: string, input: ScheduleFormInput) => Promise<RecurringTransaction>;
  deleteSchedule: (uid: string, id: string) => Promise<void>;
  postScheduleNow: (
    uid: string,
    rec: RecurringTransaction,
    debts: Debt[],
    tasks: Task[],
    currency: CurrencyCode,
  ) => Promise<boolean>;
  skipScheduleNext: (uid: string, rec: RecurringTransaction) => Promise<string | null>;
  toggleScheduleActive: (uid: string, rec: RecurringTransaction) => Promise<boolean>;
  toggleScheduleAutoPost: (uid: string, rec: RecurringTransaction) => Promise<boolean>;
  syncAutomatedSchedulesAndReminders: (
    uid: string,
    items: RecurringTransaction[],
    notifications: NotificationItem[],
    debts: Debt[],
    tasks: Task[],
    currency: CurrencyCode,
    options?: { pushEnabled?: boolean },
  ) => Promise<{ autoPosted: number; remindersCreated: number }>;
}

export const useBudgetStore = create<BudgetStoreState>((set, get) => ({
  activeMonth: getMonthKey(),
  activeMonthDoc: null,
  budgetItems: [],
  recurringTransactions: [],
  synced: false,

  creatingBudgetItem: false,
  savingBudgetItem: false,
  deletingBudgetItemId: null,
  savingCategoryLimit: false,
  loadingMonthDraft: false,
  confirmingMonthDraft: false,
  savingSchedule: false,
  busyRecurringId: null,
  busyRecurringAction: null,
  syncingReminders: false,

  syncBudgetSnapshot: ({ activeMonth, activeMonthDoc, budgetItems, recurringTransactions }) =>
    set({
      activeMonth,
      activeMonthDoc,
      budgetItems,
      recurringTransactions,
      synced: true,
    }),

  resetBudgetStore: () =>
    set({
      activeMonth: getMonthKey(),
      activeMonthDoc: null,
      budgetItems: [],
      recurringTransactions: [],
      synced: false,
      creatingBudgetItem: false,
      savingBudgetItem: false,
      deletingBudgetItemId: null,
      savingCategoryLimit: false,
      loadingMonthDraft: false,
      confirmingMonthDraft: false,
      savingSchedule: false,
      busyRecurringId: null,
      busyRecurringAction: null,
      syncingReminders: false,
    }),

  getUpcomingReminders: (targetDate = getDateKey(), defaultLeadDays = 2) => {
    return getUpcomingRecurringReminders(get().recurringTransactions, targetDate, defaultLeadDays);
  },

  createBudgetItem: async (uid, input) => {
    set({ creatingBudgetItem: true });
    try {
      return await saveBudgetItem(uid, input);
    } finally {
      set({ creatingBudgetItem: false });
    }
  },

  updateBudgetItem: async (uid, input) => {
    set({ savingBudgetItem: true });
    try {
      return await saveBudgetItem(uid, input);
    } finally {
      set({ savingBudgetItem: false });
    }
  },

  removeBudgetItem: async (uid, month, id) => {
    set({ deletingBudgetItemId: id });
    try {
      await deleteBudgetItem(uid, month, id);
    } finally {
      set({ deletingBudgetItemId: null });
    }
  },

  setCategoryLimit: async (uid, month, category, limitAmount) => {
    set({ savingCategoryLimit: true });
    try {
      await updateCategoryLimit(uid, month, category, limitAmount);
    } finally {
      set({ savingCategoryLimit: false });
    }
  },

  prepareMonthDraft: (params) => {
    set({ loadingMonthDraft: true });
    try {
      return buildNextMonthBudgetDraft(params);
    } finally {
      set({ loadingMonthDraft: false });
    }
  },

  confirmMonthDraft: async (uid, toMonth, items) => {
    set({ confirmingMonthDraft: true });
    try {
      await commitMonthBudgetDraft(uid, toMonth, items);
    } finally {
      set({ confirmingMonthDraft: false });
    }
  },

  saveSchedule: async (uid, input) => {
    set({ savingSchedule: true });
    try {
      return await saveRecurringTransaction(uid, input);
    } finally {
      set({ savingSchedule: false });
    }
  },

  deleteSchedule: async (uid, id) => {
    set({ busyRecurringId: id, busyRecurringAction: 'delete' });
    try {
      await deleteRecurringTransaction(uid, id);
    } finally {
      set({ busyRecurringId: null, busyRecurringAction: null });
    }
  },

  postScheduleNow: async (uid, rec, debts, tasks, currency) => {
    set({ busyRecurringId: rec.id, busyRecurringAction: 'post' });
    try {
      return await executeRecurringTransaction(uid, rec, debts, tasks, {
        currency,
        notify: true,
      });
    } finally {
      set({ busyRecurringId: null, busyRecurringAction: null });
    }
  },

  skipScheduleNext: async (uid, rec) => {
    const nextDueDate = advanceDueDate(rec.nextDueDate, rec.frequency);
    if (!nextDueDate) return null;
    set({ busyRecurringId: rec.id, busyRecurringAction: 'skip' });
    try {
      await updateRecurringTransaction(uid, rec.id, { nextDueDate });
      return nextDueDate;
    } finally {
      set({ busyRecurringId: null, busyRecurringAction: null });
    }
  },

  toggleScheduleActive: async (uid, rec) => {
    const nextActive = !rec.active;
    set({ busyRecurringId: rec.id, busyRecurringAction: 'toggle' });
    try {
      await updateRecurringTransaction(uid, rec.id, { active: nextActive });
      return nextActive;
    } finally {
      set({ busyRecurringId: null, busyRecurringAction: null });
    }
  },

  toggleScheduleAutoPost: async (uid, rec) => {
    const nextAuto = !rec.autoPost;
    set({ busyRecurringId: rec.id, busyRecurringAction: 'auto' });
    try {
      await updateRecurringTransaction(uid, rec.id, { autoPost: nextAuto });
      return nextAuto;
    } finally {
      set({ busyRecurringId: null, busyRecurringAction: null });
    }
  },

  syncAutomatedSchedulesAndReminders: async (uid, items, notifications, debts, tasks, currency, options) => {
    set({ syncingReminders: true });
    try {
      const autoPosted = await syncDueAutoRecurringTransactions(uid, items, debts, tasks, currency);
      const remindersCreated = await syncDueRecurringReminders(uid, items, notifications, currency, {
        pushEnabled: options?.pushEnabled,
      });
      return { autoPosted, remindersCreated };
    } finally {
      set({ syncingReminders: false });
    }
  },
}));
