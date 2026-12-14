import { create } from 'zustand';
import { getMonthKey } from '@shared/finance';
import type { Transaction, TransactionType } from '@shared/schemas';

export type ThemePreference = 'system' | 'light' | 'dark';

export interface AddSheetPreset {
  type?: TransactionType;
  accountId?: string;
  toAccountId?: string;
  budgetItemId?: string;
  freeCategory?: string;
  personId?: string;
  debtId?: string;
  businessId?: string;
  businessDrawKind?: 'income' | 'loan';
  taskId?: string;
  savingsGoalId?: string;
  incomeStreamId?: string;
  incomeSourceId?: string;
  amount?: number;
  chargeAmount?: number;
  bonusAmount?: number;
  bonusNote?: string;
  note?: string;
  repeat?: boolean;
  initialStep?: 1 | 2 | 3;
}

export interface ToastItem {
  id: string;
  message: string;
  tone: 'success' | 'warning' | 'error' | 'neutral';
  undoLabel?: string;
  onUndo?: () => Promise<void> | void;
}

interface UiState {
  activeMonth: string;
  setActiveMonth: (month: string) => void;
  theme: ThemePreference;
  setTheme: (theme: ThemePreference) => void;
  addSheetOpen: boolean;
  addSheetPreset: AddSheetPreset | null;
  editingTransaction: Transaction | null;
  openAddSheet: (preset?: AddSheetPreset) => void;
  openEditTransaction: (tx: Transaction) => void;
  openDuplicateTransaction: (tx: Transaction) => void;
  closeAddSheet: () => void;
  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: string) => void;
  capturedReferral: string | null;
  setCapturedReferral: (code: string | null) => void;
}

const storedTheme = (typeof window !== 'undefined' ? localStorage.getItem('mali_theme') : null) as ThemePreference | null;
const storedRef = typeof window !== 'undefined' ? localStorage.getItem('mali_referral_code') : null;

export function applyThemeToDocument(theme: ThemePreference) {
  if (typeof document === 'undefined') return;
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const isDark = theme === 'dark' || (theme === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', isDark);
}

export const useUiStore = create<UiState>((set) => ({
  activeMonth: getMonthKey(),
  setActiveMonth: (activeMonth) => set({ activeMonth }),
  theme: storedTheme || 'system',
  setTheme: (theme) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('mali_theme', theme);
      applyThemeToDocument(theme);
    }
    set({ theme });
  },
  addSheetOpen: false,
  addSheetPreset: null,
  editingTransaction: null,
  openAddSheet: (preset) => set({ addSheetOpen: true, addSheetPreset: preset ?? null, editingTransaction: null }),
  openEditTransaction: (tx) => set({ addSheetOpen: true, addSheetPreset: null, editingTransaction: tx }),
  openDuplicateTransaction: (tx) =>
    set({
      addSheetOpen: true,
      editingTransaction: null,
      addSheetPreset: {
        type: tx.type,
        accountId: tx.accountId,
        toAccountId: tx.toAccountId,
        budgetItemId: tx.budgetItemId,
        freeCategory: tx.freeCategory,
        personId: tx.personId,
        debtId: tx.debtId,
        businessId: tx.businessId,
        businessDrawKind: tx.businessDrawKind,
        taskId: tx.taskId,
        savingsGoalId: tx.savingsGoalId,
        incomeStreamId: tx.incomeStreamId,
        incomeSourceId: tx.incomeSourceId,
        amount: tx.amount,
        chargeAmount: tx.chargeAmount,
        bonusAmount: tx.bonusAmount,
        bonusNote: tx.bonusNote,
        note: tx.note,
        initialStep: 3,
      },
    }),
  closeAddSheet: () => set({ addSheetOpen: false, addSheetPreset: null, editingTransaction: null }),
  toasts: [],
  pushToast: (toast) => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-2), { ...toast, id }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 5000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  capturedReferral: storedRef,
  setCapturedReferral: (code) => {
    if (typeof window !== 'undefined') {
      if (code) localStorage.setItem('mali_referral_code', code);
      else localStorage.removeItem('mali_referral_code');
    }
    set({ capturedReferral: code });
  },
}));
