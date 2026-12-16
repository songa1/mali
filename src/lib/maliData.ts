import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentSnapshot,
  type Transaction as FirestoreTransaction,
} from 'firebase/firestore';
import {
  advanceDueDate,
  advanceDueDateByPeriods,
  applyDebtMutation,
  buildNextMonthBudgetDraft,
  computeBudgetProgress,
  computeCoveredMonths,
  computeTaskProgress,
  formatMoney,
  getAccountDeltas,
  getDateKey,
  getDueRecurringTransactions,
  getMonthKey,
  getUpcomingRecurringReminders,
  shiftMonth,
  truncateTo2Decimals,
} from '@shared/finance';
import {
  AccountSchema,
  ActivityLogSchema,
  AiAnalysisActionEntrySchema,
  AiAnalysisLogSchema,
  BudgetItemSchema,
  BusinessSchema,
  CategoryLimitsSchema,
  DebtSchema,
  ExpectedIncomeEventSchema,
  IncomeSourceSchema,
  IncomeStreamSchema,
  MonthContainerSchema,
  PersonSchema,
  RecurringTransactionSchema,
  SavingsGoalSchema,
  TaskHistoryEntrySchema,
  TaskNoteSchema,
  TaskSchema,
  TransactionGroupSchema,
  TransactionSchema,
  type Account,
  type ActivityLogAction,
  type ActivityLogEntity,
  type AiAnalysisActionEntry,
  type AiAnalysisActionType,
  type AiAnalysisLog,
  type BudgetCategory,
  type BudgetItem,
  type Business,
  type CategoryLimits,
  type CurrencyCode,
  type Debt,
  type ExpectedIncomeEvent,
  type IncomeSource,
  type IncomeStream,
  type MonthContainer,
  type NotificationItem,
  type NotificationPrefs,
  type Person,
  type RecurringFrequency,
  type RecurringTransaction,
  type SavingsGoal,
  type Task,
  type TaskHistoryAction,
  type TaskHistoryEntry,
  type TaskNote,
  type Transaction,
  type TransactionGroup,
  type TransactionType,
  type UserProfile,
} from '@shared/schemas';
import { db, handleFirestoreError, OperationType } from './firebase';

export function makeId(prefix = 'id'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function stripUndefinedValue(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.filter((item) => item !== undefined).map(stripUndefinedValue);
  }
  if (val !== null && typeof val === 'object') {
    const proto = Object.getPrototypeOf(val);
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (v !== undefined) {
          out[k] = stripUndefinedValue(v);
        }
      }
      return out;
    }
  }
  return val;
}

export function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  return stripUndefinedValue(obj) as T;
}

export interface ActivityLogInput {
  entityType: ActivityLogEntity;
  entityId: string;
  action: ActivityLogAction;
  title: string;
  summary: string;
  before?: string;
  after?: string;
}

function buildActivityLogPayload(uid: string, input: ActivityLogInput) {
  const id = makeId('log');
  return ActivityLogSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      entityType: input.entityType,
      entityId: input.entityId.slice(0, 128),
      action: input.action,
      title: input.title.trim().slice(0, 160) || 'Entry',
      summary: input.summary.trim().slice(0, 320) || 'Updated',
      before: input.before ? input.before.slice(0, 1500) : undefined,
      after: input.after ? input.after.slice(0, 1500) : undefined,
    }),
  );
}

export function writeActivityLogInTrx(trx: FirestoreTransaction, uid: string, input: ActivityLogInput): void {
  const parsed = buildActivityLogPayload(uid, input);
  trx.set(doc(db, 'users', uid, 'activityLogs', parsed.id), {
    ...parsed,
    createdAt: serverTimestamp(),
  });
}

export async function logActivity(uid: string, input: ActivityLogInput): Promise<void> {
  const parsed = buildActivityLogPayload(uid, input);
  try {
    await setDoc(doc(db, 'users', uid, 'activityLogs', parsed.id), {
      ...parsed,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Audit logging should never block user action if offline or retried
  }
}

function formatTxSnapshot(tx: Pick<Transaction, 'date' | 'type' | 'amount' | 'accountId' | 'note'>): string {
  return `${tx.date} · ${tx.type} · ${tx.amount}${tx.note ? ` · ${tx.note}` : ''}`;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  overspend: true,
  nearLimit: true,
  notEarning: true,
  notEarningDays: 7,
  incomeDue: true,
  debtReminders: true,
  monthStart: true,
  quietStart: '22:00',
  quietEnd: '07:00',
  pushEnabled: false,
};

export function generateReferralCode(name: string, uid: string): string {
  const clean = (name || 'mali').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4) || 'MALI';
  const suffix = uid.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(-4) || '2026';
  return `${clean}${suffix}`;
}

export async function ensureUserProfile(params: {
  uid: string;
  name: string;
  email: string;
  referredBy?: string | null;
}): Promise<UserProfile> {
  const { uid, name, email, referredBy } = params;
  const userRef = doc(db, 'users', uid);
  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }

    const referralCode = generateReferralCode(name, uid);
    const profilePayload: Omit<UserProfile, 'createdAt' | 'updatedAt'> = {
      ownerId: uid,
      name: (name || 'Mali User').slice(0, 120),
      email: email.slice(0, 200),
      currency: 'RWF',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Kigali',
      reportFrequency: 'weekly',
      reportDay: 1,
      notificationPrefs: DEFAULT_NOTIFICATION_PREFS,
      referralCode,
      referredBy: referredBy ? referredBy.slice(0, 32) : null,
      onboardingDone: false,
      resetPending: false,
      recurringTemplate: [
        { title: 'Rent', category: 'necessities', plannedAmount: 50000 },
        { title: 'Power', category: 'necessities', plannedAmount: 4000 },
        { title: 'Water', category: 'necessities', plannedAmount: 8000 },
        { title: 'Internet', category: 'necessities', plannedAmount: 9000 },
        { title: 'Food', category: 'necessities', plannedAmount: 45000 },
        { title: 'Transport', category: 'necessities', plannedAmount: 30000 },
      ],
    };

    await setDoc(userRef, {
      ...profilePayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Register non-PII referral code mapping (best-effort)
    try {
      const codeRef = doc(db, 'referralCodes', referralCode);
      const existingCode = await getDoc(codeRef);
      if (!existingCode.exists()) {
        await setDoc(codeRef, {
          code: referralCode,
          ownerId: uid,
          createdAt: serverTimestamp(),
        });
      }
      if (referredBy) {
        const inviterCodeSnap = await getDoc(doc(db, 'referralCodes', referredBy));
        if (inviterCodeSnap.exists()) {
          const referrerUid = (inviterCodeSnap.data() as { ownerId: string }).ownerId;
          if (referrerUid && referrerUid !== uid) {
            await setDoc(doc(db, 'users', referrerUid, 'referralEvents', uid), {
              code: referredBy,
              createdAt: serverTimestamp(),
            });
          }
        }
      }
    } catch {
      // Non-blocking referral registration
    }

    return profilePayload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }
}

export async function updateUserProfile(
  uid: string,
  patch: Partial<
    Pick<
      UserProfile,
      | 'name'
      | 'currency'
      | 'timezone'
      | 'reportFrequency'
      | 'reportDay'
      | 'notificationPrefs'
      | 'onboardingDone'
      | 'resetPending'
      | 'recurringTemplate'
    >
  >,
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      ...stripUndefined(patch as Record<string, unknown>),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createOrUpdateAccount(
  uid: string,
  input: {
    id?: string;
    name: string;
    type: Account['type'];
    currency?: CurrencyCode;
    openingBalance: number;
    currentBalance?: number;
    archived?: boolean;
  },
): Promise<Account> {
  const id = input.id || makeId('acc');
  const resolvedCurrency: CurrencyCode = input.currency || 'RWF';
  const parsed = AccountSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      name: input.name.trim().slice(0, 60),
      type: input.type,
      currency: resolvedCurrency,
      openingBalance: truncateTo2Decimals(input.openingBalance),
      currentBalance: truncateTo2Decimals(input.currentBalance ?? input.openingBalance),
      archived: input.archived,
    }),
  );
  const ref = doc(db, 'users', uid, 'accounts', id);
  try {
    if (input.id) {
      const prevSnap = await getDoc(ref);
      const prev = prevSnap.exists() ? (prevSnap.data() as Account) : null;
      await updateDoc(ref, {
        name: parsed.name,
        type: parsed.type,
        currency: resolvedCurrency,
        openingBalance: parsed.openingBalance,
        currentBalance: parsed.currentBalance,
        ...(parsed.archived !== undefined ? { archived: parsed.archived } : {}),
        updatedAt: serverTimestamp(),
      });
      await logActivity(uid, {
        entityType: 'account',
        entityId: id,
        action: 'edited',
        title: parsed.name,
        summary: `Edited wallet ${parsed.name} (${resolvedCurrency})`,
        before: prev ? `${prev.name} (${prev.type} · ${prev.currency || 'RWF'}) · bal ${prev.currentBalance}` : undefined,
        after: `${parsed.name} (${parsed.type} · ${resolvedCurrency}) · bal ${parsed.currentBalance}`,
      });
    } else {
      await setDoc(ref, {
        ...parsed,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return parsed;
  } catch (err) {
    handleFirestoreError(err, input.id ? OperationType.UPDATE : OperationType.CREATE, `users/${uid}/accounts/${id}`);
  }
}

export async function archiveAccount(uid: string, id: string, archived: boolean): Promise<void> {
  const ref = doc(db, 'users', uid, 'accounts', id);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as Account) : null;
    await updateDoc(ref, { archived, updatedAt: serverTimestamp() });
    await logActivity(uid, {
      entityType: 'account',
      entityId: id,
      action: archived ? 'archived' : 'edited',
      title: prev?.name || 'Wallet',
      summary: `${archived ? 'Archived' : 'Restored'} wallet ${prev?.name || id}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/accounts/${id}`);
  }
}

export async function deleteAccount(uid: string, id: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'accounts', id);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as Account) : null;
    await deleteDoc(ref);
    await logActivity(uid, {
      entityType: 'account',
      entityId: id,
      action: 'deleted',
      title: prev?.name || 'Wallet',
      summary: `Deleted wallet ${prev?.name || id}`,
      before: prev ? `${prev.name} (${prev.type}) · bal ${prev.currentBalance}` : undefined,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/accounts/${id}`);
  }
}

export async function savePerson(
  uid: string,
  input: { id?: string; name: string; phone?: string; note?: string; archived?: boolean },
): Promise<Person> {
  const id = input.id || makeId('per');
  const parsed = PersonSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      name: input.name.trim().slice(0, 80),
      phone: input.phone?.trim() ? input.phone.trim().slice(0, 40) : undefined,
      note: input.note?.trim() ? input.note.trim().slice(0, 200) : undefined,
      archived: input.archived,
    }),
  );
  const ref = doc(db, 'users', uid, 'people', id);
  try {
    if (input.id) {
      const prevSnap = await getDoc(ref);
      const prev = prevSnap.exists() ? (prevSnap.data() as Person) : null;
      await updateDoc(ref, {
        name: parsed.name,
        phone: parsed.phone !== undefined ? parsed.phone : deleteField(),
        note: parsed.note !== undefined ? parsed.note : deleteField(),
        ...(parsed.archived !== undefined ? { archived: parsed.archived } : {}),
        updatedAt: serverTimestamp(),
      });
      await logActivity(uid, {
        entityType: 'person',
        entityId: id,
        action: 'edited',
        title: parsed.name,
        summary: `Edited person ${parsed.name}`,
        before: prev ? `${prev.name}${prev.phone ? ` · ${prev.phone}` : ''}${prev.note ? ` · ${prev.note}` : ''}` : undefined,
        after: `${parsed.name}${parsed.phone ? ` · ${parsed.phone}` : ''}${parsed.note ? ` · ${parsed.note}` : ''}`,
      });
    } else {
      await setDoc(ref, { ...parsed, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    }
    return parsed;
  } catch (err) {
    handleFirestoreError(err, input.id ? OperationType.UPDATE : OperationType.CREATE, `users/${uid}/people/${id}`);
  }
}

export async function archivePerson(uid: string, id: string, archived: boolean): Promise<void> {
  const ref = doc(db, 'users', uid, 'people', id);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as Person) : null;
    await updateDoc(ref, { archived, updatedAt: serverTimestamp() });
    await logActivity(uid, {
      entityType: 'person',
      entityId: id,
      action: archived ? 'archived' : 'edited',
      title: prev?.name || 'Person',
      summary: `${archived ? 'Archived' : 'Restored'} person ${prev?.name || id}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/people/${id}`);
  }
}

export async function deletePerson(uid: string, id: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'people', id);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as Person) : null;
    await deleteDoc(ref);
    await logActivity(uid, {
      entityType: 'person',
      entityId: id,
      action: 'deleted',
      title: prev?.name || 'Person',
      summary: `Deleted person ${prev?.name || id}`,
      before: prev ? `${prev.name}${prev.phone ? ` · ${prev.phone}` : ''}` : undefined,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/people/${id}`);
  }
}

export async function saveBusiness(
  uid: string,
  input: { id?: string; name: string; note?: string; archived?: boolean },
): Promise<Business> {
  const id = input.id || makeId('biz');
  const parsed = BusinessSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      name: input.name.trim().slice(0, 80),
      note: input.note?.trim() ? input.note.trim().slice(0, 200) : undefined,
      archived: input.archived,
    }),
  );
  const ref = doc(db, 'users', uid, 'businesses', id);
  try {
    if (input.id) {
      const prevSnap = await getDoc(ref);
      const prev = prevSnap.exists() ? (prevSnap.data() as Business) : null;
      await updateDoc(ref, {
        name: parsed.name,
        note: parsed.note !== undefined ? parsed.note : deleteField(),
        ...(parsed.archived !== undefined ? { archived: parsed.archived } : {}),
        updatedAt: serverTimestamp(),
      });
      await logActivity(uid, {
        entityType: 'business',
        entityId: id,
        action: 'edited',
        title: parsed.name,
        summary: `Edited business ${parsed.name}`,
        before: prev ? `${prev.name}${prev.note ? ` · ${prev.note}` : ''}` : undefined,
        after: `${parsed.name}${parsed.note ? ` · ${parsed.note}` : ''}`,
      });
    } else {
      await setDoc(ref, { ...parsed, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    }
    return parsed;
  } catch (err) {
    handleFirestoreError(err, input.id ? OperationType.UPDATE : OperationType.CREATE, `users/${uid}/businesses/${id}`);
  }
}

export async function archiveBusiness(uid: string, id: string, archived: boolean): Promise<void> {
  const ref = doc(db, 'users', uid, 'businesses', id);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as Business) : null;
    await updateDoc(ref, { archived, updatedAt: serverTimestamp() });
    await logActivity(uid, {
      entityType: 'business',
      entityId: id,
      action: archived ? 'archived' : 'edited',
      title: prev?.name || 'Business',
      summary: `${archived ? 'Archived' : 'Restored'} business ${prev?.name || id}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/businesses/${id}`);
  }
}

export async function deleteBusiness(uid: string, id: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'businesses', id);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as Business) : null;
    await deleteDoc(ref);
    await logActivity(uid, {
      entityType: 'business',
      entityId: id,
      action: 'deleted',
      title: prev?.name || 'Business',
      summary: `Deleted business ${prev?.name || id}`,
      before: prev ? `${prev.name}${prev.note ? ` · ${prev.note}` : ''}` : undefined,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/businesses/${id}`);
  }
}

export async function updateDebtMeta(
  uid: string,
  debt: Debt,
  options: {
    personName?: string;
    dueDate?: string | null;
    settleNow?: boolean;
    markUncollectible?: boolean;
    reopen?: boolean;
    delayStatus?: 'on_track' | 'delayed';
    delayReason?: string | null;
    note?: string | null;
    incomeStreamId?: string | null;
    incomeSourceId?: string | null;
    actionLabel?: string;
  },
): Promise<void> {
  const ref = doc(db, 'users', uid, 'debts', debt.id);
  const patch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (options.personName !== undefined && options.personName.trim()) {
    patch.personName = options.personName.trim().slice(0, 100);
  }
  if (options.dueDate !== undefined) {
    patch.dueDate = options.dueDate ? options.dueDate : deleteField();
  }
  if (options.delayStatus !== undefined) {
    patch.delayStatus = options.delayStatus;
  }
  if (options.delayReason !== undefined) {
    patch.delayReason = options.delayReason?.trim()
      ? options.delayReason.trim().slice(0, 240)
      : deleteField();
  }
  if (options.note !== undefined) {
    patch.note = options.note?.trim() ? options.note.trim().slice(0, 240) : deleteField();
  }
  if (options.incomeStreamId !== undefined) {
    patch.incomeStreamId = options.incomeStreamId ? options.incomeStreamId : deleteField();
  }
  if (options.incomeSourceId !== undefined) {
    patch.incomeSourceId = options.incomeSourceId ? options.incomeSourceId : deleteField();
  }

  let nextStatus = debt.status;
  let nextRemaining = debt.remainingBalance;

  if (options.settleNow) {
    nextStatus = 'settled';
    nextRemaining = 0;
    patch.status = 'settled';
    patch.remainingBalance = 0;
    if (debt.delayStatus === 'delayed') {
      patch.delayStatus = 'on_track';
    }
  } else if (options.markUncollectible) {
    nextStatus = 'uncollectible';
    nextRemaining = 0;
    patch.status = 'uncollectible';
    patch.remainingBalance = 0;
  } else if (options.reopen) {
    nextStatus = 'open';
    nextRemaining = Math.max(0, truncateTo2Decimals(debt.principalTotal - debt.paidTotal));
    patch.status = nextRemaining === 0 ? 'settled' : 'open';
    patch.remainingBalance = nextRemaining;
  }

  try {
    await updateDoc(ref, patch);
    const actionText = options.settleNow
      ? `${options.actionLabel || 'Settled'} ${debt.personName} (${debt.remainingBalance} remaining cleared)`
      : options.markUncollectible
        ? `Marked ${debt.personName} as will never come (${debt.remainingBalance} uncollectible)`
        : options.reopen
          ? `Reopened ${debt.personName} (${nextRemaining} remaining)`
          : options.delayStatus === 'delayed'
            ? `Marked ${debt.personName} as delayed${options.dueDate ? ` · expected ${options.dueDate}` : ''}`
            : `Updated ${debt.personName}`;
    await logActivity(uid, {
      entityType: 'debt',
      entityId: debt.id,
      action: 'edited',
      title: options.personName?.trim() || debt.personName,
      summary: actionText,
      before: `${debt.status} · bal ${debt.remainingBalance}${debt.dueDate ? ` · due ${debt.dueDate}` : ''}`,
      after: `${nextStatus} · bal ${nextRemaining}${
        options.dueDate !== undefined
          ? options.dueDate
            ? ` · due ${options.dueDate}`
            : ''
          : debt.dueDate
            ? ` · due ${debt.dueDate}`
            : ''
      }`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/debts/${debt.id}`);
  }
}

export async function createSalaryReceivable(
  uid: string,
  input: {
    id?: string;
    personName: string;
    amount: number;
    incomeStreamId?: string;
    incomeSourceId?: string;
    businessId?: string;
    expectedIncomeEventId?: string;
    dueDate?: string;
    delayStatus?: 'on_track' | 'delayed';
    delayReason?: string;
    note?: string;
    month?: string;
  },
): Promise<Debt> {
  const id = input.id || makeId('debt');
  const amount = truncateTo2Decimals(input.amount);
  if (amount <= 0) throw new Error('Amount must be greater than 0');
  const month = input.month || getMonthKey(input.dueDate || getDateKey());

  const parsed = DebtSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      personName: input.personName.trim().slice(0, 100) || 'Salary owed',
      direction: 'theyOwe',
      kind: 'salary',
      businessId: input.businessId || undefined,
      incomeStreamId: input.incomeStreamId || undefined,
      incomeSourceId: input.incomeSourceId || undefined,
      expectedIncomeEventId: input.expectedIncomeEventId || undefined,
      principalTotal: amount,
      paidTotal: 0,
      remainingBalance: amount,
      status: 'open',
      delayStatus: input.delayStatus ?? 'delayed',
      delayReason: input.delayReason?.trim() ? input.delayReason.trim().slice(0, 240) : undefined,
      note: input.note?.trim() ? input.note.trim().slice(0, 240) : undefined,
      originMonth: month,
      lastActivityMonth: month,
      dueDate: input.dueDate || undefined,
    }),
  );

  try {
    await setDoc(doc(db, 'users', uid, 'debts', id), {
      ...parsed,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return parsed;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${uid}/debts/${id}`);
  }
}

export async function saveIncomeStream(
  uid: string,
  input: {
    id?: string;
    name: string;
    expectedAmount: number;
    frequency: IncomeStream['frequency'];
    nextDueDate: string;
    active?: boolean;
  },
): Promise<IncomeStream> {
  const id = input.id || makeId('str');
  const parsed = IncomeStreamSchema.parse({
    id,
    ownerId: uid,
    name: input.name.trim().slice(0, 80),
    expectedAmount: Math.max(0, truncateTo2Decimals(input.expectedAmount)),
    frequency: input.frequency,
    nextDueDate: input.nextDueDate,
    active: input.active ?? true,
  });
  const ref = doc(db, 'users', uid, 'incomeStreams', id);
  try {
    if (input.id) {
      await updateDoc(ref, {
        name: parsed.name,
        expectedAmount: parsed.expectedAmount,
        frequency: parsed.frequency,
        nextDueDate: parsed.nextDueDate,
        active: parsed.active,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, { ...parsed, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    }
    return parsed;
  } catch (err) {
    handleFirestoreError(err, input.id ? OperationType.UPDATE : OperationType.CREATE, `users/${uid}/incomeStreams/${id}`);
  }
}

export async function saveIncomeSource(
  uid: string,
  input: { id?: string; streamId: string; name: string; businessId?: string; expectedAmount?: number },
): Promise<IncomeSource> {
  const id = input.id || makeId('src');
  const parsed = IncomeSourceSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      streamId: input.streamId,
      name: input.name.trim().slice(0, 80),
      businessId: input.businessId || undefined,
      expectedAmount: input.expectedAmount !== undefined ? Math.max(0, truncateTo2Decimals(input.expectedAmount)) : undefined,
    }),
  );
  const ref = doc(db, 'users', uid, 'incomeSources', id);
  try {
    if (input.id) {
      await updateDoc(ref, {
        streamId: parsed.streamId,
        name: parsed.name,
        businessId: parsed.businessId !== undefined ? parsed.businessId : deleteField(),
        expectedAmount: parsed.expectedAmount !== undefined ? parsed.expectedAmount : deleteField(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, { ...parsed, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    }
    return parsed;
  } catch (err) {
    handleFirestoreError(err, input.id ? OperationType.UPDATE : OperationType.CREATE, `users/${uid}/incomeSources/${id}`);
  }
}

export async function deleteIncomeSource(uid: string, id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users', uid, 'incomeSources', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/incomeSources/${id}`);
  }
}

export async function deleteIncomeStream(uid: string, id: string): Promise<void> {
  try {
    const sourcesSnap = await getDocs(
      query(collection(db, 'users', uid, 'incomeSources'), where('ownerId', '==', uid), limit(300)),
    );
    const batch = writeBatch(db);
    for (const sDoc of sourcesSnap.docs) {
      const s = sDoc.data() as IncomeSource;
      if (s.streamId === id) {
        batch.delete(sDoc.ref);
      }
    }
    batch.delete(doc(db, 'users', uid, 'incomeStreams', id));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/incomeStreams/${id}`);
  }
}

export async function ensureMonthContainer(uid: string, month: string): Promise<void> {
  const validated = MonthContainerSchema.parse({ id: month, ownerId: uid });
  const monthRef = doc(db, 'users', uid, 'months', validated.id);
  try {
    const snap = await getDoc(monthRef);
    if (!snap.exists()) {
      try {
        await setDoc(monthRef, {
          id: validated.id,
          ownerId: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (writeErr) {
        const serverSnap = await getDocFromServer(monthRef).catch(() => null);
        if (serverSnap?.exists()) {
          return;
        }
        throw writeErr;
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/months/${month}`);
  }
}

export async function updateCategoryLimit(
  uid: string,
  month: string,
  category: BudgetCategory,
  limitAmount: number | null,
): Promise<void> {
  const path = `users/${uid}/months/${month}`;
  await ensureMonthContainer(uid, month);
  try {
    const monthRef = doc(db, 'users', uid, 'months', month);
    const snap = await getDoc(monthRef);
    const currentLimits: CategoryLimits = snap.exists()
      ? ((snap.data() as MonthContainer).categoryLimits ?? {})
      : {};
    const nextLimits: Record<string, number> = {};
    for (const [k, v] of Object.entries(currentLimits)) {
      if (typeof v === 'number' && v >= 0 && k !== category) {
        nextLimits[k] = truncateTo2Decimals(v);
      }
    }
    if (limitAmount !== null && limitAmount > 0) {
      nextLimits[category] = truncateTo2Decimals(limitAmount);
    }
    const validated = CategoryLimitsSchema.parse(nextLimits);
    await updateDoc(monthRef, {
      categoryLimits: validated,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveBudgetItem(
  uid: string,
  input: {
    id?: string;
    month: string;
    category: BudgetCategory;
    title: string;
    plannedAmount: number;
    spentAmount?: number;
    personId?: string;
    businessId?: string;
    debtId?: string;
    savingsGoalId?: string;
    status?: BudgetItem['status'];
    carriedFromMonth?: string;
    sortOrder?: number;
  },
): Promise<BudgetItem> {
  const id = input.id || makeId('bi');
  await ensureMonthContainer(uid, input.month);
  const spent = Math.max(0, truncateTo2Decimals(input.spentAmount ?? 0));
  const planned = Math.max(0, truncateTo2Decimals(input.plannedAmount));
  const prog = computeBudgetProgress(planned, spent, input.status === 'carried');
  const safeSortOrder = Number.isFinite(input.sortOrder)
    ? Math.min(10000, Math.max(0, Math.trunc(input.sortOrder!)))
    : 0;
  const parsed = BudgetItemSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      month: input.month,
      category: input.category,
      title: input.title.trim().slice(0, 100),
      plannedAmount: planned,
      spentAmount: spent,
      personId: input.personId || undefined,
      businessId: input.businessId || undefined,
      debtId: input.debtId || undefined,
      savingsGoalId: input.savingsGoalId || undefined,
      status: input.status ?? prog.status,
      carriedFromMonth: input.carriedFromMonth || undefined,
      sortOrder: safeSortOrder,
    }),
  );

  const ref = doc(db, 'users', uid, 'months', input.month, 'budgetItems', id);
  try {
    if (input.id) {
      const prevSnap = await getDoc(ref);
      if (prevSnap.exists()) {
        const prev = prevSnap.data() as BudgetItem;
        await updateDoc(ref, {
          title: parsed.title,
          category: parsed.category,
          plannedAmount: parsed.plannedAmount,
          spentAmount: parsed.spentAmount,
          status: parsed.status,
          sortOrder: parsed.sortOrder,
          personId: parsed.personId !== undefined ? parsed.personId : deleteField(),
          businessId: parsed.businessId !== undefined ? parsed.businessId : deleteField(),
          debtId: parsed.debtId !== undefined ? parsed.debtId : deleteField(),
          savingsGoalId: parsed.savingsGoalId !== undefined ? parsed.savingsGoalId : deleteField(),
          updatedAt: serverTimestamp(),
        });
        await logActivity(uid, {
          entityType: 'budget_item',
          entityId: id,
          action: 'edited',
          title: parsed.title,
          summary: `Edited budget item ${parsed.title} (${parsed.month})`,
          before: `${prev.title} · planned ${prev.plannedAmount}`,
          after: `${parsed.title} · planned ${parsed.plannedAmount}`,
        });
        return {
          ...parsed,
          carriedFromMonth: parsed.carriedFromMonth ?? prev.carriedFromMonth,
        };
      }
    }
    await setDoc(ref, {
      ...parsed,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return parsed;
  } catch (err) {
    handleFirestoreError(
      err,
      input.id ? OperationType.UPDATE : OperationType.CREATE,
      `users/${uid}/months/${input.month}/budgetItems/${id}`,
    );
  }
}

export async function deleteBudgetItem(uid: string, month: string, id: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'months', month, 'budgetItems', id);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as BudgetItem) : null;
    await deleteDoc(ref);
    await logActivity(uid, {
      entityType: 'budget_item',
      entityId: id,
      action: 'deleted',
      title: prev?.title || 'Budget item',
      summary: `Deleted budget item ${prev?.title || id} (${month})`,
      before: prev ? `${prev.title} · planned ${prev.plannedAmount} · spent ${prev.spentAmount}` : undefined,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/months/${month}/budgetItems/${id}`);
  }
}

export async function commitMonthBudgetDraft(
  uid: string,
  toMonth: string,
  items: Array<Omit<BudgetItem, 'createdAt' | 'updatedAt'>>,
): Promise<void> {
  await ensureMonthContainer(uid, toMonth);
  try {
    const [existingItemsSnap, notifSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'users', uid, 'months', toMonth, 'budgetItems'),
          where('ownerId', '==', uid),
          limit(250),
        ),
      ),
      getDoc(doc(db, 'users', uid, 'notifications', `month_start_${toMonth}`)),
    ]);

    const existingById = new Map<string, BudgetItem>();
    for (const d of existingItemsSnap.docs) {
      existingById.set(d.id, d.data() as BudgetItem);
    }

    const batch = writeBatch(db);

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const safeSortOrder = Number.isFinite(item.sortOrder)
        ? Math.min(10000, Math.max(0, Math.trunc(item.sortOrder)))
        : Math.min(10000, idx);
      const parsed = BudgetItemSchema.parse(
        stripUndefined({
          ...item,
          ownerId: uid,
          month: toMonth,
          title: item.title.trim().slice(0, 100) || 'Budget item',
          plannedAmount: Math.max(0, truncateTo2Decimals(item.plannedAmount)),
          spentAmount: Math.max(0, truncateTo2Decimals(item.spentAmount ?? 0)),
          sortOrder: safeSortOrder,
        }),
      );
      const ref = doc(db, 'users', uid, 'months', toMonth, 'budgetItems', parsed.id);
      const prev = existingById.get(parsed.id);
      if (prev) {
        const preservedSpent = Math.max(0, truncateTo2Decimals(prev.spentAmount ?? parsed.spentAmount));
        const nextStatus =
          parsed.status === 'carried' || prev.status === 'carried'
            ? 'carried'
            : computeBudgetProgress(parsed.plannedAmount, preservedSpent, false).status;
        batch.update(ref, {
          title: parsed.title,
          category: parsed.category,
          plannedAmount: parsed.plannedAmount,
          spentAmount: preservedSpent,
          status: nextStatus,
          sortOrder: parsed.sortOrder,
          personId: parsed.personId !== undefined ? parsed.personId : deleteField(),
          businessId: parsed.businessId !== undefined ? parsed.businessId : deleteField(),
          debtId: parsed.debtId !== undefined ? parsed.debtId : deleteField(),
          savingsGoalId: parsed.savingsGoalId !== undefined ? parsed.savingsGoalId : deleteField(),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(ref, {
          ...parsed,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    const notifId = `month_start_${toMonth}`;
    if (!notifSnap.exists()) {
      batch.set(doc(db, 'users', uid, 'notifications', notifId), {
        id: notifId,
        ownerId: uid,
        type: 'month_start',
        title: 'New month ready',
        body: `Budget for ${toMonth} created with recurring items and carried debts.`,
        read: false,
        actionRoute: '/budget',
        dedupeKey: notifId,
        createdAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/months/${toMonth}`);
  }
}

export async function createNotification(
  uid: string,
  input: Omit<NotificationItem, 'id' | 'ownerId' | 'read' | 'createdAt'> & { id?: string },
): Promise<void> {
  const id = input.id || makeId('ntf');
  try {
    await setDoc(
      doc(db, 'users', uid, 'notifications', id),
      stripUndefined({
        id,
        ownerId: uid,
        type: input.type,
        title: input.title.slice(0, 120),
        body: input.body.slice(0, 400),
        read: false,
        actionRoute: input.actionRoute,
        dedupeKey: input.dedupeKey,
        createdAt: serverTimestamp(),
      }),
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${uid}/notifications/${id}`);
  }
}

export async function markNotificationRead(uid: string, notifId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', uid, 'notifications', notifId), { read: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/notifications/${notifId}`);
  }
}

export async function markAllNotificationsRead(uid: string, notifications: NotificationItem[]): Promise<void> {
  const unread = notifications.filter((n) => !n.read);
  if (unread.length === 0) return;
  try {
    const batch = writeBatch(db);
    for (const n of unread.slice(0, 100)) {
      batch.update(doc(db, 'users', uid, 'notifications', n.id), { read: true });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/notifications`);
  }
}

export interface RecordTransactionInput {
  type: TransactionType;
  amount: number;
  accountId: string;
  toAccountId?: string;
  date?: string;
  budgetItemId?: string;
  freeCategory?: string;
  note?: string;
  personId?: string;
  personName?: string;
  debtId?: string;
  businessId?: string;
  businessName?: string;
  businessDrawKind?: 'income' | 'loan';
  taskId?: string;
  savingsGoalId?: string;
  incomeStreamId?: string;
  incomeSourceId?: string;
  expectedIncomeEventId?: string;
  bonusAmount?: number;
  bonusNote?: string;
  advanceMonths?: number;
  coveredMonths?: string[];
  debtDueDate?: string;
  chargeAmount?: number;
  chargesBudgetItemId?: string;
  currency?: CurrencyCode;
  notificationPrefs?: NotificationPrefs;
}

function isSavingsFundingType(type: TransactionType): boolean {
  return type === 'expense' || type === 'transfer' || type === 'business_investment';
}

function resolveSavingsGoalStatus(savedAmount: number, targetAmount: number, currentStatus: SavingsGoal['status']): SavingsGoal['status'] {
  if (currentStatus === 'archived') return 'archived';
  return truncateTo2Decimals(savedAmount) >= truncateTo2Decimals(targetAmount) ? 'completed' : 'active';
}

function buildChargeNote(input: {
  type: TransactionType;
  note?: string;
  personName?: string;
  businessName?: string;
}): string {
  const suffix =
    input.note?.trim() ||
    input.personName?.trim() ||
    input.businessName?.trim() ||
    (input.type === 'transfer' ? 'Transfer' : input.type.replace(/_/g, ' '));
  return `Charges · ${suffix}`.slice(0, 240);
}

/**
 * Atomic transaction recorder:
 * - Updates account balance(s)
 * - Updates linked budget item spentAmount + status
 * - Applies Rule B (top-up) / Rule C (partial payment) on debts/receivables and business loan draws
 * - Links task spend and tags businessId if task belongs to a business
 * - Emits overspend / near-limit notification (max 1 per item per day)
 */
export async function recordTransaction(
  uid: string,
  input: RecordTransactionInput,
  existingDebts: Debt[] = [],
  tasksList: Task[] = [],
): Promise<{
  transaction: Transaction;
  chargeTransaction?: Transaction;
  budgetRemaining?: number;
  budgetTitle?: string;
  overspentBy?: number;
}> {
  const txId = makeId('tx');
  const date = input.date || getDateKey();
  const month = getMonthKey(date);
  const amount = truncateTo2Decimals(input.amount);
  if (amount <= 0) throw new Error('Amount must be greater than 0');

  const chargeAmount = input.chargeAmount && input.chargeAmount > 0 ? truncateTo2Decimals(input.chargeAmount) : 0;
  const chargeTxId = chargeAmount > 0 ? makeId('chg') : undefined;

  let resolvedBusinessId = input.businessId;
  const linkedTask = input.taskId ? tasksList.find((t) => t.id === input.taskId) : undefined;
  if (linkedTask && linkedTask.associationType === 'business' && linkedTask.associationId && !resolvedBusinessId) {
    resolvedBusinessId = linkedTask.associationId;
  }

  // Determine if this transaction creates/updates a Debt ledger row
  let debtKind: 'increase' | 'repayment' | null = null;
  let debtDirection: 'iOwe' | 'theyOwe' | null = null;
  if (input.type === 'debt_borrowed') {
    debtKind = 'increase';
    debtDirection = 'iOwe';
  } else if (input.type === 'debt_payment') {
    debtKind = 'repayment';
    debtDirection = 'iOwe';
  } else if (input.type === 'lent') {
    debtKind = 'increase';
    debtDirection = 'theyOwe';
  } else if (input.type === 'lent_repayment') {
    debtKind = 'repayment';
    debtDirection = 'theyOwe';
  } else if (input.type === 'business_draw' && input.businessDrawKind === 'loan' && resolvedBusinessId) {
    debtKind = 'increase';
    debtDirection = 'iOwe';
  }

  // Match open debt for (personId/businessId, direction) — Rule B: never create duplicate open row
  let matchedDebt: Debt | undefined;
  if (debtKind && debtDirection) {
    if (input.debtId) {
      matchedDebt = existingDebts.find((d) => d.id === input.debtId);
    }
    if (!matchedDebt) {
      matchedDebt = existingDebts.find((d) => {
        if (d.direction !== debtDirection || d.status !== 'open') return false;
        if (resolvedBusinessId && d.businessId === resolvedBusinessId) return true;
        if (input.personId && d.personId === input.personId) return true;
        return false;
      });
    }
  }

  const targetDebtId = matchedDebt?.id ?? input.debtId ?? (debtKind ? makeId('debt') : undefined);
  const resolvedIncomeStreamId =
    input.type === 'income' || input.type === 'lent_repayment'
      ? input.incomeStreamId || matchedDebt?.incomeStreamId || undefined
      : undefined;
  const resolvedIncomeSourceId =
    input.type === 'income' || input.type === 'lent_repayment'
      ? input.incomeSourceId || matchedDebt?.incomeSourceId || undefined
      : undefined;

  const isEarnedInput = input.type === 'income' || (input.type === 'lent_repayment' && Boolean(resolvedIncomeStreamId || resolvedIncomeSourceId));
  const rawBonus = isEarnedInput && input.bonusAmount && input.bonusAmount > 0 ? truncateTo2Decimals(input.bonusAmount) : 0;
  const bonusAmount = rawBonus > 0 ? Math.min(amount, rawBonus) : undefined;
  const bonusNote = bonusAmount && input.bonusNote?.trim() ? input.bonusNote.trim().slice(0, 100) : undefined;
  const advanceMonths =
    input.type === 'income' && input.advanceMonths && input.advanceMonths > 1
      ? Math.min(24, Math.max(1, Math.trunc(input.advanceMonths)))
      : undefined;
  const coveredMonths =
    advanceMonths && advanceMonths > 1
      ? input.coveredMonths && input.coveredMonths.length > 0
        ? input.coveredMonths.slice(0, 24)
        : computeCoveredMonths(month, advanceMonths)
      : undefined;

  const txParsed = TransactionSchema.parse(
    stripUndefined({
      id: txId,
      ownerId: uid,
      month,
      date,
      type: input.type,
      amount,
      accountId: input.accountId,
      toAccountId: input.toAccountId || undefined,
      budgetItemId: input.budgetItemId || undefined,
      freeCategory: input.freeCategory?.trim() ? input.freeCategory.trim().slice(0, 60) : undefined,
      note: input.note?.trim() ? input.note.trim().slice(0, 240) : undefined,
      personId: input.personId || undefined,
      debtId: targetDebtId || undefined,
      businessId: resolvedBusinessId || undefined,
      businessDrawKind: input.businessDrawKind || undefined,
      taskId: input.taskId || undefined,
      savingsGoalId: input.savingsGoalId || undefined,
      incomeStreamId: resolvedIncomeStreamId,
      incomeSourceId: resolvedIncomeSourceId,
      expectedIncomeEventId: input.expectedIncomeEventId || undefined,
      bonusAmount,
      bonusNote,
      advanceMonths,
      coveredMonths,
      chargeAmount: chargeAmount > 0 ? chargeAmount : undefined,
      chargeTransactionId: chargeTxId,
    }),
  );

  const chargeTxParsed =
    chargeTxId && chargeAmount > 0
      ? TransactionSchema.parse(
          stripUndefined({
            id: chargeTxId,
            ownerId: uid,
            month,
            date,
            type: 'expense',
            amount: chargeAmount,
            accountId: input.accountId,
            budgetItemId: input.chargesBudgetItemId || undefined,
            freeCategory: 'charges',
            note: buildChargeNote({
              type: input.type,
              note: input.note,
              personName: input.personName,
              businessName: input.businessName,
            }),
            relatedTransactionId: txId,
            isCharge: true,
          }),
        )
      : undefined;

  // Ensure month doc exists before transaction
  await ensureMonthContainer(uid, month);

  let budgetRemaining: number | undefined;
  let budgetTitle: string | undefined;
  let overspentBy = 0;
  let budgetPct = 0;
  let resolvedTxCurrency: CurrencyCode = input.currency || 'RWF';

  try {
    await runTransaction(db, async (trx) => {
      const accRef = doc(db, 'users', uid, 'accounts', txParsed.accountId);
      const accSnap = await trx.get(accRef);
      if (!accSnap.exists()) throw new Error('Account not found');

      let toAccSnap: Awaited<ReturnType<typeof trx.get>> | null = null;
      const toAccRef = txParsed.toAccountId ? doc(db, 'users', uid, 'accounts', txParsed.toAccountId) : null;
      if (toAccRef) {
        toAccSnap = await trx.get(toAccRef);
      }

      const uniqueBudgetIds = Array.from(
        new Set([txParsed.budgetItemId, chargeTxParsed?.budgetItemId].filter((x): x is string => Boolean(x))),
      );
      const budgetSnaps = new Map<string, DocumentSnapshot>();
      for (const biId of uniqueBudgetIds) {
        budgetSnaps.set(biId, await trx.get(doc(db, 'users', uid, 'months', month, 'budgetItems', biId)));
      }

      let debtSnap: Awaited<ReturnType<typeof trx.get>> | null = null;
      const debtRef = targetDebtId ? doc(db, 'users', uid, 'debts', targetDebtId) : null;
      if (debtRef) {
        debtSnap = await trx.get(debtRef);
      }

      let taskSnap: Awaited<ReturnType<typeof trx.get>> | null = null;
      const taskRef = txParsed.taskId ? doc(db, 'users', uid, 'tasks', txParsed.taskId) : null;
      if (taskRef) {
        taskSnap = await trx.get(taskRef);
      }

      const linkedBi = txParsed.budgetItemId ? (budgetSnaps.get(txParsed.budgetItemId)?.data() as BudgetItem | undefined) : undefined;
      const resolvedGoalId = isSavingsFundingType(txParsed.type)
        ? txParsed.savingsGoalId || linkedBi?.savingsGoalId
        : undefined;
      const goalRef = resolvedGoalId ? doc(db, 'users', uid, 'savingsGoals', resolvedGoalId) : null;
      const goalSnap = goalRef ? await trx.get(goalRef) : null;

      const shouldAdvanceStream =
        txParsed.type === 'income' &&
        Boolean(txParsed.incomeStreamId) &&
        !txParsed.expectedIncomeEventId &&
        (txParsed.advanceMonths ?? 1) > 1;
      const streamRef = shouldAdvanceStream
        ? doc(db, 'users', uid, 'incomeStreams', txParsed.incomeStreamId!)
        : null;
      const streamSnap = streamRef ? await trx.get(streamRef) : null;

      const debtDataForEvent = debtSnap?.exists() ? (debtSnap.data() as Debt) : undefined;
      const linkedEventId =
        txParsed.type === 'lent_repayment' ? debtDataForEvent?.expectedIncomeEventId : undefined;
      const linkedEventRef = linkedEventId
        ? doc(db, 'users', uid, 'expectedIncomeEvents', linkedEventId)
        : null;
      const linkedEventSnap = linkedEventRef ? await trx.get(linkedEventRef) : null;

      // 1. Account balance deltas (parent + linked charge combined per account)
      const deltas = getAccountDeltas(txParsed);
      const chargeDeltas = chargeTxParsed ? getAccountDeltas(chargeTxParsed) : {};
      const accData = accSnap.data() as Account;
      const fromNetDelta = truncateTo2Decimals((deltas[txParsed.accountId] ?? 0) + (chargeDeltas[txParsed.accountId] ?? 0));
      trx.update(accRef, {
        currentBalance: truncateTo2Decimals(accData.currentBalance + fromNetDelta),
        updatedAt: serverTimestamp(),
      });

      if (toAccRef && toAccSnap?.exists()) {
        const toData = toAccSnap.data() as Account;
        const toNetDelta = truncateTo2Decimals((deltas[txParsed.toAccountId!] ?? 0) + (chargeDeltas[txParsed.toAccountId!] ?? 0));
        trx.update(toAccRef, {
          currentBalance: truncateTo2Decimals(toData.currentBalance + toNetDelta),
          updatedAt: serverTimestamp(),
        });
      }

      // 2. Budget item updates (deduplicated)
      const budgetAdds = new Map<string, number>();
      if (txParsed.budgetItemId) {
        budgetAdds.set(txParsed.budgetItemId, truncateTo2Decimals((budgetAdds.get(txParsed.budgetItemId) ?? 0) + amount));
      }
      if (chargeTxParsed?.budgetItemId) {
        budgetAdds.set(
          chargeTxParsed.budgetItemId,
          truncateTo2Decimals((budgetAdds.get(chargeTxParsed.budgetItemId) ?? 0) + chargeTxParsed.amount),
        );
      }
      for (const [biId, addAmt] of budgetAdds.entries()) {
        const snap = budgetSnaps.get(biId);
        if (!snap?.exists()) continue;
        const bi = snap.data() as BudgetItem;
        const newSpent = truncateTo2Decimals(bi.spentAmount + addAmt);
        const prog = computeBudgetProgress(bi.plannedAmount, newSpent, bi.status === 'carried');
        if (biId === txParsed.budgetItemId) {
          budgetRemaining = prog.remaining;
          budgetTitle = bi.title;
          overspentBy = prog.overBy;
          budgetPct = prog.pct;
        }
        trx.update(doc(db, 'users', uid, 'months', month, 'budgetItems', biId), {
          spentAmount: newSpent,
          status: prog.status,
          updatedAt: serverTimestamp(),
        });
      }

      // 3. Debt ledger update (Rule B / Rule C / Business Loan / Salary Receivable)
      if (debtRef && debtKind && debtDirection) {
        const currentDebt = debtSnap?.exists() ? (debtSnap.data() as Debt) : null;
        const labelName =
          currentDebt?.personName ||
          input.personName ||
          (resolvedBusinessId ? `${input.businessName || 'Business'} (Loan)` : 'Contact');

        const nextDebt = applyDebtMutation({
          existingDebt: currentDebt,
          ownerId: uid,
          idIfNew: targetDebtId!,
          personId: input.personId,
          personName: labelName.slice(0, 100),
          businessId: resolvedBusinessId,
          direction: debtDirection,
          kind: debtKind,
          amount,
          month,
        });
        const resolvedDueDate = input.debtDueDate || currentDebt?.dueDate;

        if (debtSnap?.exists()) {
          trx.update(
            debtRef,
            stripUndefined({
              principalTotal: nextDebt.principalTotal,
              paidTotal: nextDebt.paidTotal,
              remainingBalance: nextDebt.remainingBalance,
              status: nextDebt.status,
              lastActivityMonth: month,
              dueDate: input.debtDueDate || undefined,
              delayStatus: nextDebt.status === 'settled' && currentDebt?.delayStatus === 'delayed' ? 'on_track' : undefined,
              updatedAt: serverTimestamp(),
            }),
          );
          if (
            linkedEventRef &&
            linkedEventSnap?.exists() &&
            nextDebt.remainingBalance === 0
          ) {
            const ev = linkedEventSnap.data() as ExpectedIncomeEvent;
            if (ev.status === 'pending' || ev.status === 'delayed') {
              trx.update(
                linkedEventRef,
                stripUndefined({
                  status: 'received',
                  actualAmount: nextDebt.paidTotal,
                  accountId: txParsed.accountId,
                  transactionId: txId,
                  sourceId: txParsed.incomeSourceId,
                  updatedAt: serverTimestamp(),
                }),
              );
            }
          }
        } else {
          trx.set(debtRef, {
            ...stripUndefined({
              ...(nextDebt as unknown as Record<string, unknown>),
              dueDate: resolvedDueDate,
            }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 3b. Advance stream nextDueDate for multi-month advance income logged directly
      if (streamRef && streamSnap?.exists() && txParsed.advanceMonths && txParsed.advanceMonths > 1) {
        const liveStream = streamSnap.data() as IncomeStream;
        const nextDue = advanceDueDateByPeriods(liveStream.nextDueDate, liveStream.frequency, txParsed.advanceMonths);
        if (nextDue) {
          trx.update(streamRef, {
            nextDueDate: nextDue,
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 4. Task spend link + history
      if (taskRef && taskSnap?.exists()) {
        const t = taskSnap.data() as Task;
        const nextLinked = t.linkedTransactionIds.includes(txId)
          ? t.linkedTransactionIds
          : [...t.linkedTransactionIds, txId].slice(0, 100);
        const nextHistory = appendTaskHistory(t.history, {
          action: 'spend_linked',
          summary: `Recorded spend (${amount})`,
          detail: txParsed.note || txParsed.type,
        });
        trx.update(taskRef, {
          linkedTransactionIds: nextLinked,
          totalSpent: truncateTo2Decimals(t.totalSpent + amount),
          history: nextHistory,
          updatedAt: serverTimestamp(),
        });
      }

      // 4b. Savings goal contribution update
      if (goalRef && goalSnap?.exists()) {
        const g = goalSnap.data() as SavingsGoal;
        const nextSaved = truncateTo2Decimals(g.savedAmount + amount);
        trx.update(goalRef, {
          savedAmount: nextSaved,
          status: resolveSavingsGoalStatus(nextSaved, g.targetAmount, g.status),
          updatedAt: serverTimestamp(),
        });
      }

      // 5. Write transaction doc (+ linked charge expense doc if present)
      resolvedTxCurrency = accData.currency || input.currency || 'RWF';
      const finalTxDoc = stripUndefined({
        ...txParsed,
        currency: resolvedTxCurrency,
        savingsGoalId: resolvedGoalId || txParsed.savingsGoalId || undefined,
      });
      trx.set(doc(db, 'users', uid, 'transactions', txId), {
        ...finalTxDoc,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (chargeTxParsed) {
        trx.set(doc(db, 'users', uid, 'transactions', chargeTxParsed.id), {
          ...chargeTxParsed,
          currency: resolvedTxCurrency,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });

    // Overspend / near-limit alert (at most once per item per day via deterministic ID)
    const prefs = input.notificationPrefs;
    const ledgerCurrency: CurrencyCode = 'RWF';
    if (budgetTitle && overspentBy > 0 && (prefs?.overspend ?? true)) {
      const dedupeId = `overspend_${txParsed.budgetItemId}_${date}`;
      await createNotification(uid, {
        id: dedupeId,
        type: 'overspend',
        title: `${budgetTitle} over budget`,
        body: `Over by ${formatMoney(overspentBy, ledgerCurrency, { withSymbol: true })} this month.`,
        actionRoute: '/budget',
        dedupeKey: dedupeId,
      });
    } else if (budgetTitle && budgetPct >= 80 && budgetPct < 100 && (prefs?.nearLimit ?? true)) {
      const dedupeId = `near_${txParsed.budgetItemId}_${date}`;
      await createNotification(uid, {
        id: dedupeId,
        type: 'near_limit',
        title: `${budgetTitle} at ${budgetPct}%`,
        body: `${formatMoney(budgetRemaining ?? 0, ledgerCurrency, { withSymbol: true })} left for the month.`,
        actionRoute: '/budget',
        dedupeKey: dedupeId,
      });
    }

    return {
      transaction: { ...txParsed, currency: resolvedTxCurrency },
      chargeTransaction: chargeTxParsed ? { ...chargeTxParsed, currency: resolvedTxCurrency } : undefined,
      budgetRemaining,
      budgetTitle,
      overspentBy,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/transactions/${txId}`);
  }
}

function getDebtSpec(
  type: TransactionType,
  businessDrawKind?: 'income' | 'loan',
  businessId?: string,
): { kind: 'increase' | 'repayment'; direction: 'iOwe' | 'theyOwe' } | null {
  if (type === 'debt_borrowed') return { kind: 'increase', direction: 'iOwe' };
  if (type === 'debt_payment') return { kind: 'repayment', direction: 'iOwe' };
  if (type === 'lent') return { kind: 'increase', direction: 'theyOwe' };
  if (type === 'lent_repayment') return { kind: 'repayment', direction: 'theyOwe' };
  if (type === 'business_draw' && businessDrawKind === 'loan' && businessId) {
    return { kind: 'increase', direction: 'iOwe' };
  }
  return null;
}

export async function updateTransaction(
  uid: string,
  oldTx: Transaction,
  input: RecordTransactionInput,
  existingDebts: Debt[] = [],
  tasksList: Task[] = [],
): Promise<{
  transaction: Transaction;
  budgetRemaining?: number;
  budgetTitle?: string;
  overspentBy?: number;
}> {
  const date = input.date || oldTx.date;
  const month = getMonthKey(date);
  const amount = truncateTo2Decimals(input.amount);
  if (amount <= 0) throw new Error('Amount must be greater than 0');

  let resolvedBusinessId = input.businessId;
  const linkedTask = input.taskId ? tasksList.find((t) => t.id === input.taskId) : undefined;
  if (linkedTask && linkedTask.associationType === 'business' && linkedTask.associationId && !resolvedBusinessId) {
    resolvedBusinessId = linkedTask.associationId;
  }

  const oldSpec = getDebtSpec(oldTx.type, oldTx.businessDrawKind, oldTx.businessId);
  const newSpec = getDebtSpec(input.type, input.businessDrawKind, resolvedBusinessId);

  let targetDebtId: string | undefined;
  if (newSpec) {
    const oldDebt = oldTx.debtId ? existingDebts.find((d) => d.id === oldTx.debtId) : undefined;
    const sameParty =
      oldDebt &&
      oldDebt.direction === newSpec.direction &&
      ((resolvedBusinessId && oldDebt.businessId === resolvedBusinessId) ||
        (input.personId && oldDebt.personId === input.personId) ||
        (!resolvedBusinessId && !input.personId && oldTx.debtId));

    if (sameParty && oldTx.debtId) {
      targetDebtId = oldTx.debtId;
    } else if (input.debtId) {
      targetDebtId = input.debtId;
    } else {
      const openMatch = existingDebts.find((d) => {
        if (d.direction !== newSpec.direction || d.status !== 'open') return false;
        if (resolvedBusinessId && d.businessId === resolvedBusinessId) return true;
        if (input.personId && d.personId === input.personId) return true;
        return false;
      });
      targetDebtId = openMatch?.id ?? makeId('debt');
    }
  }

  const requestedChargeAmount =
    !oldTx.isCharge && input.chargeAmount && input.chargeAmount > 0
      ? truncateTo2Decimals(input.chargeAmount)
      : 0;
  const nextChargeTxId =
    requestedChargeAmount > 0 ? oldTx.chargeTransactionId || makeId('chg') : undefined;

  const resolvedIncomeStreamId =
    input.type === 'income' || input.type === 'lent_repayment'
      ? input.incomeStreamId || undefined
      : undefined;
  const resolvedIncomeSourceId =
    input.type === 'income' || input.type === 'lent_repayment'
      ? input.incomeSourceId || undefined
      : undefined;
  const isEarnedUpdate =
    input.type === 'income' ||
    (input.type === 'lent_repayment' && Boolean(resolvedIncomeStreamId || resolvedIncomeSourceId));
  const rawBonus = isEarnedUpdate && input.bonusAmount && input.bonusAmount > 0 ? truncateTo2Decimals(input.bonusAmount) : 0;
  const bonusAmount = rawBonus > 0 ? Math.min(amount, rawBonus) : undefined;
  const bonusNote = bonusAmount && input.bonusNote?.trim() ? input.bonusNote.trim().slice(0, 100) : undefined;
  const advanceMonths =
    input.type === 'income' && input.advanceMonths && input.advanceMonths > 1
      ? Math.min(24, Math.max(1, Math.trunc(input.advanceMonths)))
      : undefined;
  const coveredMonths =
    advanceMonths && advanceMonths > 1
      ? input.coveredMonths && input.coveredMonths.length > 0
        ? input.coveredMonths.slice(0, 24)
        : computeCoveredMonths(month, advanceMonths)
      : undefined;

  const txParsed = TransactionSchema.parse(
    stripUndefined({
      id: oldTx.id,
      ownerId: uid,
      month,
      date,
      type: input.type,
      amount,
      accountId: input.accountId,
      toAccountId: input.type === 'transfer' ? input.toAccountId || undefined : undefined,
      budgetItemId: input.budgetItemId || undefined,
      freeCategory: input.freeCategory?.trim()
        ? input.freeCategory.trim().slice(0, 60)
        : oldTx.isCharge
          ? oldTx.freeCategory || 'charges'
          : undefined,
      note: input.note?.trim() ? input.note.trim().slice(0, 240) : undefined,
      personId: input.personId || undefined,
      debtId: targetDebtId || undefined,
      businessId: resolvedBusinessId || undefined,
      businessDrawKind: input.type === 'business_draw' ? input.businessDrawKind || undefined : undefined,
      taskId: input.taskId || undefined,
      groupId: oldTx.groupId || undefined,
      savingsGoalId: isSavingsFundingType(input.type) ? input.savingsGoalId || undefined : undefined,
      incomeStreamId: resolvedIncomeStreamId,
      incomeSourceId: resolvedIncomeSourceId,
      expectedIncomeEventId: oldTx.expectedIncomeEventId || undefined,
      bonusAmount,
      bonusNote,
      advanceMonths,
      coveredMonths,
      chargeAmount: requestedChargeAmount > 0 ? requestedChargeAmount : undefined,
      chargeTransactionId: nextChargeTxId,
      relatedTransactionId: oldTx.relatedTransactionId || undefined,
      isCharge: oldTx.isCharge || undefined,
    }),
  );

  await ensureMonthContainer(uid, month);

  let budgetRemaining: number | undefined;
  let budgetTitle: string | undefined;
  let overspentBy = 0;
  let resolvedTxCurrency: CurrencyCode = input.currency || oldTx.currency || 'RWF';

  try {
    await runTransaction(db, async (trx) => {
      // === PHASE 1: ALL READS (deduplicated) ===
      const txRef = doc(db, 'users', uid, 'transactions', oldTx.id);
      const txSnap = await trx.get(txRef);
      if (!txSnap.exists()) throw new Error('Transaction not found');

      const oldChargeRef =
        !oldTx.isCharge && oldTx.chargeTransactionId
          ? doc(db, 'users', uid, 'transactions', oldTx.chargeTransactionId)
          : null;
      const oldChargeSnap = oldChargeRef ? await trx.get(oldChargeRef) : null;
      const oldChargeTx = oldChargeSnap?.exists() ? (oldChargeSnap.data() as Transaction) : null;

      const parentRef =
        oldTx.isCharge && oldTx.relatedTransactionId
          ? doc(db, 'users', uid, 'transactions', oldTx.relatedTransactionId)
          : null;
      const parentSnap = parentRef ? await trx.get(parentRef) : null;

      const nextChargeTx: Transaction | null =
        nextChargeTxId && requestedChargeAmount > 0
          ? TransactionSchema.parse(
              stripUndefined({
                id: nextChargeTxId,
                ownerId: uid,
                month,
                date,
                type: 'expense',
                amount: requestedChargeAmount,
                accountId: txParsed.accountId,
                budgetItemId: input.chargesBudgetItemId ?? oldChargeTx?.budgetItemId ?? undefined,
                freeCategory: oldChargeTx?.freeCategory || 'charges',
                note: buildChargeNote({
                  type: input.type,
                  note: input.note,
                  personName: input.personName,
                  businessName: input.businessName,
                }),
                relatedTransactionId: oldTx.id,
                isCharge: true,
              }),
            )
          : null;

      const accIds = Array.from(
        new Set(
          [
            oldTx.accountId,
            oldTx.toAccountId,
            txParsed.accountId,
            txParsed.toAccountId,
            oldChargeTx?.accountId,
            nextChargeTx?.accountId,
          ].filter((x): x is string => Boolean(x)),
        ),
      );
      const accSnaps = new Map<string, DocumentSnapshot>();
      for (const accId of accIds) {
        accSnaps.set(accId, await trx.get(doc(db, 'users', uid, 'accounts', accId)));
      }

      const budgetRefs = new Map<string, ReturnType<typeof doc>>();
      if (oldTx.budgetItemId) {
        budgetRefs.set(
          `${oldTx.month}::${oldTx.budgetItemId}`,
          doc(db, 'users', uid, 'months', oldTx.month, 'budgetItems', oldTx.budgetItemId),
        );
      }
      if (txParsed.budgetItemId) {
        budgetRefs.set(
          `${month}::${txParsed.budgetItemId}`,
          doc(db, 'users', uid, 'months', month, 'budgetItems', txParsed.budgetItemId),
        );
      }
      if (oldChargeTx?.budgetItemId) {
        budgetRefs.set(
          `${oldChargeTx.month}::${oldChargeTx.budgetItemId}`,
          doc(db, 'users', uid, 'months', oldChargeTx.month, 'budgetItems', oldChargeTx.budgetItemId),
        );
      }
      if (nextChargeTx?.budgetItemId) {
        budgetRefs.set(
          `${month}::${nextChargeTx.budgetItemId}`,
          doc(db, 'users', uid, 'months', month, 'budgetItems', nextChargeTx.budgetItemId),
        );
      }
      const budgetSnaps = new Map<string, DocumentSnapshot>();
      for (const [key, ref] of budgetRefs.entries()) {
        budgetSnaps.set(key, await trx.get(ref));
      }

      const debtIds = Array.from(
        new Set([oldTx.debtId, targetDebtId].filter((x): x is string => Boolean(x))),
      );
      const debtSnaps = new Map<string, DocumentSnapshot>();
      for (const dId of debtIds) {
        debtSnaps.set(dId, await trx.get(doc(db, 'users', uid, 'debts', dId)));
      }

      const taskIds = Array.from(
        new Set([oldTx.taskId, txParsed.taskId].filter((x): x is string => Boolean(x))),
      );
      const taskSnaps = new Map<string, DocumentSnapshot>();
      for (const tId of taskIds) {
        taskSnaps.set(tId, await trx.get(doc(db, 'users', uid, 'tasks', tId)));
      }

      const oldBiData = oldTx.budgetItemId
        ? (budgetSnaps.get(`${oldTx.month}::${oldTx.budgetItemId}`)?.data() as BudgetItem | undefined)
        : undefined;
      const newBiData = txParsed.budgetItemId
        ? (budgetSnaps.get(`${month}::${txParsed.budgetItemId}`)?.data() as BudgetItem | undefined)
        : undefined;
      const oldGoalId = isSavingsFundingType(oldTx.type)
        ? oldTx.savingsGoalId || oldBiData?.savingsGoalId
        : undefined;
      const newGoalId = isSavingsFundingType(txParsed.type)
        ? txParsed.savingsGoalId || newBiData?.savingsGoalId
        : undefined;
      const goalIds = Array.from(new Set([oldGoalId, newGoalId].filter((x): x is string => Boolean(x))));
      const goalSnaps = new Map<string, DocumentSnapshot>();
      for (const gId of goalIds) {
        goalSnaps.set(gId, await trx.get(doc(db, 'users', uid, 'savingsGoals', gId)));
      }

      // === PHASE 2: COMPUTE & WRITE ===

      // 1. Account balances (parent + charge combined)
      const oldDeltas = getAccountDeltas(oldTx);
      const newDeltas = getAccountDeltas(txParsed);
      const oldChargeDeltas = oldChargeTx ? getAccountDeltas(oldChargeTx) : {};
      const newChargeDeltas = nextChargeTx ? getAccountDeltas(nextChargeTx) : {};
      for (const accId of accIds) {
        const netDelta = truncateTo2Decimals(
          (newDeltas[accId] ?? 0) +
            (newChargeDeltas[accId] ?? 0) -
            ((oldDeltas[accId] ?? 0) + (oldChargeDeltas[accId] ?? 0)),
        );
        const snap = accSnaps.get(accId);
        if (netDelta !== 0 && snap?.exists()) {
          const acc = snap.data() as Account;
          trx.update(doc(db, 'users', uid, 'accounts', accId), {
            currentBalance: truncateTo2Decimals(acc.currentBalance + netDelta),
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 2. Budget items (parent + charge combined)
      const budgetDeltas = new Map<string, number>();
      if (oldTx.budgetItemId) {
        const k = `${oldTx.month}::${oldTx.budgetItemId}`;
        budgetDeltas.set(k, truncateTo2Decimals((budgetDeltas.get(k) ?? 0) - oldTx.amount));
      }
      if (txParsed.budgetItemId) {
        const k = `${month}::${txParsed.budgetItemId}`;
        budgetDeltas.set(k, truncateTo2Decimals((budgetDeltas.get(k) ?? 0) + txParsed.amount));
      }
      if (oldChargeTx?.budgetItemId) {
        const k = `${oldChargeTx.month}::${oldChargeTx.budgetItemId}`;
        budgetDeltas.set(k, truncateTo2Decimals((budgetDeltas.get(k) ?? 0) - oldChargeTx.amount));
      }
      if (nextChargeTx?.budgetItemId) {
        const k = `${month}::${nextChargeTx.budgetItemId}`;
        budgetDeltas.set(k, truncateTo2Decimals((budgetDeltas.get(k) ?? 0) + nextChargeTx.amount));
      }
      const newBudgetKey = txParsed.budgetItemId ? `${month}::${txParsed.budgetItemId}` : null;
      for (const [key, delta] of budgetDeltas.entries()) {
        const snap = budgetSnaps.get(key);
        const ref = budgetRefs.get(key);
        if (!ref || !snap?.exists()) continue;
        const bi = snap.data() as BudgetItem;
        const nextSpent = Math.max(0, truncateTo2Decimals(bi.spentAmount + delta));
        const prog = computeBudgetProgress(bi.plannedAmount, nextSpent, bi.status === 'carried');
        if (key === newBudgetKey) {
          budgetRemaining = prog.remaining;
          budgetTitle = bi.title;
          overspentBy = prog.overBy;
        }
        if (delta !== 0) {
          trx.update(ref, {
            spentAmount: nextSpent,
            status: prog.status,
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 3. Debts (reverse oldTx debt mutation, then apply newTx debt mutation)
      const debtState = new Map<string, Debt | null>();
      const debtExisted = new Map<string, boolean>();
      for (const dId of debtIds) {
        const snap = debtSnaps.get(dId);
        debtExisted.set(dId, Boolean(snap?.exists()));
        debtState.set(dId, snap?.exists() ? (snap.data() as Debt) : null);
      }

      if (oldTx.debtId && oldSpec) {
        const cur = debtState.get(oldTx.debtId);
        if (cur) {
          const nextPrincipal =
            oldSpec.kind === 'increase'
              ? Math.max(0, truncateTo2Decimals(cur.principalTotal - oldTx.amount))
              : cur.principalTotal;
          const nextPaid =
            oldSpec.kind === 'repayment'
              ? Math.max(0, truncateTo2Decimals(cur.paidTotal - oldTx.amount))
              : cur.paidTotal;
          const nextRemaining = Math.max(0, truncateTo2Decimals(nextPrincipal - nextPaid));
          debtState.set(oldTx.debtId, {
            ...cur,
            principalTotal: nextPrincipal,
            paidTotal: nextPaid,
            remainingBalance: nextRemaining,
            status: nextRemaining === 0 ? 'settled' : 'open',
          });
        }
      }

      if (targetDebtId && newSpec) {
        const cur = debtState.get(targetDebtId) ?? null;
        const labelName =
          input.personName ||
          cur?.personName ||
          (resolvedBusinessId ? `${input.businessName || 'Business'} (Loan)` : 'Contact');
        const mutated = applyDebtMutation({
          existingDebt: cur,
          ownerId: uid,
          idIfNew: targetDebtId,
          personId: input.personId ?? cur?.personId,
          personName: labelName.slice(0, 100),
          businessId: resolvedBusinessId ?? cur?.businessId,
          direction: newSpec.direction,
          kind: newSpec.kind,
          amount,
          month,
        });
        debtState.set(targetDebtId, {
          ...mutated,
          personId: input.personId || cur?.personId,
          personName: labelName.slice(0, 100),
          businessId: resolvedBusinessId || cur?.businessId,
        });
      }

      for (const dId of debtIds) {
        const finalDebt = debtState.get(dId);
        if (!finalDebt) continue;
        const dRef = doc(db, 'users', uid, 'debts', dId);
        if (debtExisted.get(dId)) {
          trx.update(
            dRef,
            stripUndefined({
              personId: finalDebt.personId,
              personName: finalDebt.personName,
              businessId: finalDebt.businessId,
              principalTotal: finalDebt.principalTotal,
              paidTotal: finalDebt.paidTotal,
              remainingBalance: finalDebt.remainingBalance,
              status: finalDebt.status,
              lastActivityMonth: finalDebt.lastActivityMonth,
              dueDate: dId === targetDebtId && input.debtDueDate ? input.debtDueDate : undefined,
              updatedAt: serverTimestamp(),
            }),
          );
        } else {
          trx.set(dRef, {
            ...stripUndefined({
              ...(finalDebt as unknown as Record<string, unknown>),
              dueDate: dId === targetDebtId ? input.debtDueDate || finalDebt.dueDate : finalDebt.dueDate,
            }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 4. Tasks spend links + history
      const taskState = new Map<string, Task>();
      for (const tId of taskIds) {
        const snap = taskSnaps.get(tId);
        if (snap?.exists()) taskState.set(tId, snap.data() as Task);
      }
      if (oldTx.taskId && taskState.has(oldTx.taskId)) {
        const t = taskState.get(oldTx.taskId)!;
        const hadLink = t.linkedTransactionIds.includes(oldTx.id);
        const removingFromOldTask = oldTx.taskId !== txParsed.taskId;
        const amountDelta = removingFromOldTask
          ? hadLink
            ? -oldTx.amount
            : 0
          : hadLink
            ? amount - oldTx.amount
            : amount;
        taskState.set(oldTx.taskId, {
          ...t,
          linkedTransactionIds: removingFromOldTask
            ? t.linkedTransactionIds.filter((id) => id !== oldTx.id)
            : t.linkedTransactionIds,
          totalSpent: Math.max(0, truncateTo2Decimals(t.totalSpent + amountDelta)),
          history:
            removingFromOldTask || amountDelta !== 0
              ? appendTaskHistory(t.history, {
                  action: 'spend_linked',
                  summary: removingFromOldTask
                    ? `Unlinked spend (${oldTx.amount})`
                    : `Updated linked spend (${oldTx.amount} -> ${amount})`,
                  detail: txParsed.note || txParsed.type,
                })
              : t.history,
        });
      }
      if (txParsed.taskId && txParsed.taskId !== oldTx.taskId && taskState.has(txParsed.taskId)) {
        const t = taskState.get(txParsed.taskId)!;
        const hasLink = t.linkedTransactionIds.includes(txParsed.id);
        taskState.set(txParsed.taskId, {
          ...t,
          linkedTransactionIds: hasLink ? t.linkedTransactionIds : [...t.linkedTransactionIds, txParsed.id].slice(0, 100),
          totalSpent: hasLink ? t.totalSpent : truncateTo2Decimals(t.totalSpent + amount),
          history: appendTaskHistory(t.history, {
            action: 'spend_linked',
            summary: `Linked spend (${amount})`,
            detail: txParsed.note || txParsed.type,
          }),
        });
      }
      for (const [tId, updatedTask] of taskState.entries()) {
        trx.update(doc(db, 'users', uid, 'tasks', tId), {
          linkedTransactionIds: updatedTask.linkedTransactionIds,
          totalSpent: updatedTask.totalSpent,
          history: updatedTask.history ?? [],
          updatedAt: serverTimestamp(),
        });
      }

      // 4b. Savings goals deltas
      const goalDeltas = new Map<string, number>();
      if (oldGoalId) {
        goalDeltas.set(oldGoalId, truncateTo2Decimals((goalDeltas.get(oldGoalId) ?? 0) - oldTx.amount));
      }
      if (newGoalId) {
        goalDeltas.set(newGoalId, truncateTo2Decimals((goalDeltas.get(newGoalId) ?? 0) + amount));
      }
      for (const [gId, gDelta] of goalDeltas.entries()) {
        const snap = goalSnaps.get(gId);
        if (!snap?.exists() || gDelta === 0) continue;
        const g = snap.data() as SavingsGoal;
        const nextSaved = Math.max(0, truncateTo2Decimals(g.savedAmount + gDelta));
        trx.update(doc(db, 'users', uid, 'savingsGoals', gId), {
          savedAmount: nextSaved,
          status: resolveSavingsGoalStatus(nextSaved, g.targetAmount, g.status),
          updatedAt: serverTimestamp(),
        });
      }

      // 5. Update transaction document (clear removed optional fields cleanly)
      const optionalTxKeys = [
        'toAccountId',
        'budgetItemId',
        'freeCategory',
        'note',
        'personId',
        'debtId',
        'businessId',
        'businessDrawKind',
        'taskId',
        'savingsGoalId',
        'incomeStreamId',
        'incomeSourceId',
        'bonusAmount',
        'bonusNote',
        'advanceMonths',
        'coveredMonths',
        'chargeAmount',
        'chargeTransactionId',
        'relatedTransactionId',
        'isCharge',
      ] as const;

      if (newGoalId && !txParsed.savingsGoalId) {
        txParsed.savingsGoalId = newGoalId;
      }

      const newAccData = accSnaps.get(txParsed.accountId)?.data() as Account | undefined;
      resolvedTxCurrency = newAccData?.currency || input.currency || oldTx.currency || 'RWF';

      const txUpdatePayload: Record<string, unknown> = {
        month: txParsed.month,
        date: txParsed.date,
        type: txParsed.type,
        amount: txParsed.amount,
        currency: resolvedTxCurrency,
        accountId: txParsed.accountId,
        updatedAt: serverTimestamp(),
      };
      for (const k of optionalTxKeys) {
        const nextVal = txParsed[k];
        if (nextVal !== undefined) {
          txUpdatePayload[k] = nextVal;
        } else if (oldTx[k] !== undefined) {
          txUpdatePayload[k] = deleteField();
        }
      }
      trx.update(txRef, txUpdatePayload);

      // 5b. Sync linked charge doc (add / update / delete)
      if (!oldTx.isCharge) {
        if (oldChargeTx && nextChargeTx && oldChargeRef) {
          const chargeUpdate: Record<string, unknown> = {
            month: nextChargeTx.month,
            date: nextChargeTx.date,
            amount: nextChargeTx.amount,
            currency: resolvedTxCurrency,
            accountId: nextChargeTx.accountId,
            freeCategory: nextChargeTx.freeCategory || 'charges',
            note: nextChargeTx.note || 'Charges',
            updatedAt: serverTimestamp(),
          };
          if (nextChargeTx.budgetItemId) {
            chargeUpdate.budgetItemId = nextChargeTx.budgetItemId;
          } else if (oldChargeTx.budgetItemId) {
            chargeUpdate.budgetItemId = deleteField();
          }
          trx.update(oldChargeRef, chargeUpdate);
        } else if (!oldChargeTx && nextChargeTx) {
          trx.set(doc(db, 'users', uid, 'transactions', nextChargeTx.id), {
            ...nextChargeTx,
            currency: resolvedTxCurrency,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (oldChargeTx && !nextChargeTx && oldChargeRef) {
          trx.delete(oldChargeRef);
        }
      } else if (parentRef && parentSnap?.exists() && txParsed.amount !== oldTx.amount) {
        trx.update(parentRef, {
          chargeAmount: txParsed.amount,
          updatedAt: serverTimestamp(),
        });
      }

      // 6. Immutable Activity Log
      writeActivityLogInTrx(trx, uid, {
        entityType: 'transaction',
        entityId: oldTx.id,
        action: 'edited',
        title: txParsed.note || input.businessName || input.personName || txParsed.type,
        summary: `Edited entry (${oldTx.amount} -> ${txParsed.amount})`,
        before: formatTxSnapshot(oldTx),
        after: formatTxSnapshot(txParsed),
      });
    });

    return {
      transaction: { ...txParsed, currency: resolvedTxCurrency },
      budgetRemaining,
      budgetTitle,
      overspentBy,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/transactions/${oldTx.id}`);
  }
}

export async function deleteTransaction(uid: string, tx: Transaction): Promise<void> {
  try {
    await runTransaction(db, async (trx) => {
      // === PHASE 1: ALL READS ===
      const chargeRef = tx.chargeTransactionId
        ? doc(db, 'users', uid, 'transactions', tx.chargeTransactionId)
        : null;
      const chargeSnap = chargeRef ? await trx.get(chargeRef) : null;
      const chargeTx = chargeSnap?.exists() ? (chargeSnap.data() as Transaction) : null;

      const parentRef =
        tx.isCharge && tx.relatedTransactionId
          ? doc(db, 'users', uid, 'transactions', tx.relatedTransactionId)
          : null;
      const parentSnap = parentRef ? await trx.get(parentRef) : null;

      const accIds = Array.from(
        new Set([tx.accountId, tx.toAccountId, chargeTx?.accountId].filter((x): x is string => Boolean(x))),
      );
      const accSnaps = new Map<string, DocumentSnapshot>();
      for (const accId of accIds) {
        accSnaps.set(accId, await trx.get(doc(db, 'users', uid, 'accounts', accId)));
      }

      const budgetRefs = new Map<string, ReturnType<typeof doc>>();
      if (tx.budgetItemId) {
        budgetRefs.set(
          `${tx.month}::${tx.budgetItemId}`,
          doc(db, 'users', uid, 'months', tx.month, 'budgetItems', tx.budgetItemId),
        );
      }
      if (chargeTx?.budgetItemId) {
        budgetRefs.set(
          `${chargeTx.month}::${chargeTx.budgetItemId}`,
          doc(db, 'users', uid, 'months', chargeTx.month, 'budgetItems', chargeTx.budgetItemId),
        );
      }
      const budgetSnaps = new Map<string, DocumentSnapshot>();
      for (const [key, ref] of budgetRefs.entries()) {
        budgetSnaps.set(key, await trx.get(ref));
      }

      const debtRef = tx.debtId ? doc(db, 'users', uid, 'debts', tx.debtId) : null;
      const debtSnap = debtRef ? await trx.get(debtRef) : null;

      const taskRef = tx.taskId ? doc(db, 'users', uid, 'tasks', tx.taskId) : null;
      const taskSnap = taskRef ? await trx.get(taskRef) : null;

      const biData = tx.budgetItemId
        ? (budgetSnaps.get(`${tx.month}::${tx.budgetItemId}`)?.data() as BudgetItem | undefined)
        : undefined;
      const goalIdToReverse = isSavingsFundingType(tx.type)
        ? tx.savingsGoalId || biData?.savingsGoalId
        : undefined;
      const goalRef = goalIdToReverse ? doc(db, 'users', uid, 'savingsGoals', goalIdToReverse) : null;
      const goalSnap = goalRef ? await trx.get(goalRef) : null;

      // === PHASE 2: WRITES ===
      const deltas = getAccountDeltas(tx);
      const chargeDeltas = chargeTx ? getAccountDeltas(chargeTx) : {};
      for (const accId of accIds) {
        const snap = accSnaps.get(accId);
        const removeDelta = truncateTo2Decimals((deltas[accId] ?? 0) + (chargeDeltas[accId] ?? 0));
        if (snap?.exists() && removeDelta !== 0) {
          const acc = snap.data() as Account;
          trx.update(doc(db, 'users', uid, 'accounts', accId), {
            currentBalance: truncateTo2Decimals(acc.currentBalance - removeDelta),
            updatedAt: serverTimestamp(),
          });
        }
      }

      const budgetSub = new Map<string, number>();
      if (tx.budgetItemId) {
        const k = `${tx.month}::${tx.budgetItemId}`;
        budgetSub.set(k, truncateTo2Decimals((budgetSub.get(k) ?? 0) + tx.amount));
      }
      if (chargeTx?.budgetItemId) {
        const k = `${chargeTx.month}::${chargeTx.budgetItemId}`;
        budgetSub.set(k, truncateTo2Decimals((budgetSub.get(k) ?? 0) + chargeTx.amount));
      }
      for (const [key, subAmt] of budgetSub.entries()) {
        const snap = budgetSnaps.get(key);
        const ref = budgetRefs.get(key);
        if (!ref || !snap?.exists()) continue;
        const bi = snap.data() as BudgetItem;
        const nextSpent = Math.max(0, truncateTo2Decimals(bi.spentAmount - subAmt));
        const prog = computeBudgetProgress(bi.plannedAmount, nextSpent, bi.status === 'carried');
        trx.update(ref, {
          spentAmount: nextSpent,
          status: prog.status,
          updatedAt: serverTimestamp(),
        });
      }

      if (debtRef && debtSnap?.exists()) {
        const d = debtSnap.data() as Debt;
        const isIncrease =
          tx.type === 'debt_borrowed' ||
          tx.type === 'lent' ||
          (tx.type === 'business_draw' && tx.businessDrawKind === 'loan');
        const nextPrincipal = isIncrease ? Math.max(0, truncateTo2Decimals(d.principalTotal - tx.amount)) : d.principalTotal;
        const nextPaid = !isIncrease ? Math.max(0, truncateTo2Decimals(d.paidTotal - tx.amount)) : d.paidTotal;
        const nextRemaining = Math.max(0, truncateTo2Decimals(nextPrincipal - nextPaid));
        trx.update(debtRef, {
          principalTotal: nextPrincipal,
          paidTotal: nextPaid,
          remainingBalance: nextRemaining,
          status: nextRemaining === 0 ? 'settled' : 'open',
          lastActivityMonth: d.lastActivityMonth,
          updatedAt: serverTimestamp(),
        });
      }

      if (taskRef && taskSnap?.exists()) {
        const t = taskSnap.data() as Task;
        const hadLink = t.linkedTransactionIds.includes(tx.id);
        trx.update(taskRef, {
          linkedTransactionIds: t.linkedTransactionIds.filter((id) => id !== tx.id),
          totalSpent: hadLink ? Math.max(0, truncateTo2Decimals(t.totalSpent - tx.amount)) : t.totalSpent,
          history: hadLink
            ? appendTaskHistory(t.history, {
                action: 'spend_linked',
                summary: `Removed linked spend (${tx.amount})`,
                detail: tx.note || tx.type,
              })
            : t.history ?? [],
          updatedAt: serverTimestamp(),
        });
      }

      if (goalRef && goalSnap?.exists()) {
        const g = goalSnap.data() as SavingsGoal;
        const nextSaved = Math.max(0, truncateTo2Decimals(g.savedAmount - tx.amount));
        trx.update(goalRef, {
          savedAmount: nextSaved,
          status: resolveSavingsGoalStatus(nextSaved, g.targetAmount, g.status),
          updatedAt: serverTimestamp(),
        });
      }

      trx.delete(doc(db, 'users', uid, 'transactions', tx.id));
      if (chargeRef && chargeTx) {
        trx.delete(chargeRef);
      }
      if (parentRef && parentSnap?.exists()) {
        trx.update(parentRef, {
          chargeAmount: deleteField(),
          chargeTransactionId: deleteField(),
          updatedAt: serverTimestamp(),
        });
      }

      writeActivityLogInTrx(trx, uid, {
        entityType: 'transaction',
        entityId: tx.id,
        action: 'deleted',
        title: tx.note || tx.type,
        summary: `Deleted ${tx.type} entry (${tx.amount})${chargeTx ? ` + ${chargeTx.amount} fee` : ''}`,
        before: formatTxSnapshot(tx),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/transactions/${tx.id}`);
  }
}

export async function createTransactionGroup(
  uid: string,
  input: { name: string; transactions: Transaction[]; taskId?: string; businessId?: string },
): Promise<TransactionGroup> {
  const id = makeId('grp');
  const totalAmount = truncateTo2Decimals(input.transactions.reduce((acc, t) => acc + t.amount, 0));
  const parsed = TransactionGroupSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      name: input.name.trim().slice(0, 100),
      taskId: input.taskId || undefined,
      businessId: input.businessId || undefined,
      transactionIds: input.transactions.map((t) => t.id).slice(0, 100),
      totalAmount,
    }),
  );
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'transactionGroups', id), {
      ...parsed,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    for (const tx of input.transactions) {
      batch.update(doc(db, 'users', uid, 'transactions', tx.id), {
        groupId: id,
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.businessId ? { businessId: input.businessId } : {}),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
    return parsed;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${uid}/transactionGroups/${id}`);
  }
}

export function appendTaskHistory(
  existingHistory: TaskHistoryEntry[] | undefined,
  entry: Omit<TaskHistoryEntry, 'id' | 'timestamp'>,
): TaskHistoryEntry[] {
  const cleanDetail = entry.detail?.trim() ? entry.detail.trim().slice(0, 400) : undefined;
  const nextEntry = stripUndefined(
    TaskHistoryEntrySchema.parse({
      id: makeId('th'),
      action: entry.action,
      summary: entry.summary.trim().slice(0, 240) || 'Updated task',
      ...(cleanDetail ? { detail: cleanDetail } : {}),
      timestamp: new Date().toISOString(),
    }),
  );
  const cleanExisting = (existingHistory ?? []).map((item) => stripUndefined(item));
  return [...cleanExisting, nextEntry].slice(-200);
}

function describeTaskDiff(prev: Task, next: Task): Array<Omit<TaskHistoryEntry, 'id' | 'timestamp'>> {
  const entries: Array<Omit<TaskHistoryEntry, 'id' | 'timestamp'>> = [];

  if (prev.status !== next.status) {
    entries.push({
      action: 'status',
      summary: `Status changed: ${prev.status} -> ${next.status}`,
    });
  }

  const prevSubMap = new Map(prev.subtasks.map((s) => [s.id, s]));
  for (const s of next.subtasks) {
    const oldSub = prevSubMap.get(s.id);
    if (!oldSub) {
      entries.push({
        action: 'subtask_added',
        summary: `Added subtask: ${s.title}`,
      });
    } else if (oldSub.done !== s.done) {
      entries.push({
        action: 'subtask_toggled',
        summary: `${s.done ? 'Completed' : 'Reopened'} subtask: ${s.title}`,
      });
    }
  }

  const changedFields: string[] = [];
  if (prev.title !== next.title) changedFields.push(`title "${next.title}"`);
  if ((prev.description || '') !== (next.description || '')) changedFields.push('description');
  if (prev.priority !== next.priority) changedFields.push(`priority ${prev.priority} -> ${next.priority}`);
  if ((prev.dueDate || '') !== (next.dueDate || '')) changedFields.push(`due date ${next.dueDate || 'cleared'}`);
  if (prev.associationType !== next.associationType || (prev.associationLabel || '') !== (next.associationLabel || '')) {
    changedFields.push(`link ${next.associationLabel || next.associationType}`);
  }
  if ((prev.collaborators ?? []).join(',') !== (next.collaborators ?? []).join(',')) {
    changedFields.push(`collaborators (${next.collaborators.length})`);
  }

  if (changedFields.length > 0) {
    entries.push({
      action: 'edited',
      summary: `Edited ${changedFields.slice(0, 3).join(', ')}`,
      detail: changedFields.length > 3 ? changedFields.join(', ') : undefined,
    });
  }

  return entries;
}

export async function saveTask(
  uid: string,
  input: Omit<Task, 'id' | 'ownerId' | 'createdAt' | 'updatedAt' | 'notes' | 'history'> & {
    id?: string;
    notes?: TaskNote[];
    history?: TaskHistoryEntry[];
  },
  options?: { historyEntry?: Omit<TaskHistoryEntry, 'id' | 'timestamp'> | null },
): Promise<Task> {
  const id = input.id || makeId('tsk');
  const progress = computeTaskProgress(input.subtasks ?? [], input.progress ?? 0);
  const parsedBase = TaskSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      title: input.title.trim().slice(0, 160),
      description: input.description?.trim() ? input.description.trim().slice(0, 500) : undefined,
      status: input.status,
      progress,
      priority: input.priority,
      dueDate: input.dueDate || undefined,
      associationType: input.associationType,
      associationId: input.associationId || undefined,
      associationLabel: input.associationLabel || undefined,
      collaborators: (input.collaborators ?? []).slice(0, 20),
      subtasks: (input.subtasks ?? []).slice(0, 50),
      linkedTransactionIds: (input.linkedTransactionIds ?? []).slice(0, 100),
      linkedGroupIds: (input.linkedGroupIds ?? []).slice(0, 50),
      totalSpent: Math.max(0, truncateTo2Decimals(input.totalSpent ?? 0)),
      notes: (input.notes ?? []).slice(-100),
      history: (input.history ?? []).slice(-200),
    }),
  );

  const ref = doc(db, 'users', uid, 'tasks', id);
  try {
    if (input.id) {
      const prevSnap = await getDoc(ref);
      const prev = prevSnap.exists() ? (prevSnap.data() as Task) : null;
      const mergedNotes = (input.notes !== undefined ? parsedBase.notes : (prev?.notes ?? [])).map((n) =>
        stripUndefined(n),
      );
      let mergedHistory = (input.history !== undefined ? parsedBase.history : (prev?.history ?? [])).map((h) =>
        stripUndefined(h),
      );

      if (options?.historyEntry !== null) {
        if (options?.historyEntry) {
          mergedHistory = appendTaskHistory(mergedHistory, options.historyEntry);
        } else if (prev) {
          const diffs = describeTaskDiff(prev, parsedBase);
          for (const d of diffs) {
            mergedHistory = appendTaskHistory(mergedHistory, d);
          }
        }
      }

      const finalTask: Task = stripUndefined({ ...parsedBase, notes: mergedNotes, history: mergedHistory });
      await updateDoc(ref, {
        title: finalTask.title,
        description: finalTask.description !== undefined ? finalTask.description : deleteField(),
        status: finalTask.status,
        progress: finalTask.progress,
        priority: finalTask.priority,
        dueDate: finalTask.dueDate !== undefined ? finalTask.dueDate : deleteField(),
        associationType: finalTask.associationType,
        associationId: finalTask.associationId !== undefined ? finalTask.associationId : deleteField(),
        associationLabel: finalTask.associationLabel !== undefined ? finalTask.associationLabel : deleteField(),
        collaborators: finalTask.collaborators,
        subtasks: finalTask.subtasks,
        linkedTransactionIds: finalTask.linkedTransactionIds,
        linkedGroupIds: finalTask.linkedGroupIds,
        totalSpent: finalTask.totalSpent,
        notes: finalTask.notes,
        history: finalTask.history,
        updatedAt: serverTimestamp(),
      });
      await logActivity(uid, {
        entityType: 'task',
        entityId: id,
        action: 'edited',
        title: finalTask.title,
        summary: `Edited task ${finalTask.title}`,
        before: prev ? `${prev.title} · ${prev.status} · ${prev.priority}` : undefined,
        after: `${finalTask.title} · ${finalTask.status} · ${finalTask.priority}`,
      });
      return finalTask;
    } else {
      const initialHistory =
        parsedBase.history.length > 0
          ? parsedBase.history.map((h) => stripUndefined(h))
          : appendTaskHistory([], {
              action: 'created',
              summary: 'Created task',
              detail: parsedBase.associationLabel
                ? `Linked to ${parsedBase.associationLabel} · ${parsedBase.priority}`
                : `Priority ${parsedBase.priority}`,
            });
      const finalTask: Task = stripUndefined({ ...parsedBase, history: initialHistory });
      await setDoc(ref, {
        ...finalTask,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return finalTask;
    }
  } catch (err) {
    handleFirestoreError(err, input.id ? OperationType.UPDATE : OperationType.CREATE, `users/${uid}/tasks/${id}`);
  }
}

export async function addTaskNote(uid: string, task: Task, text: string): Promise<Task> {
  const clean = text.trim().slice(0, 500);
  if (!clean) throw new Error('Note cannot be empty');
  const note = TaskNoteSchema.parse({
    id: makeId('tn'),
    text: clean,
    createdAt: new Date().toISOString(),
  });
  const ref = doc(db, 'users', uid, 'tasks', task.id);
  try {
    const snap = await getDoc(ref);
    const current = snap.exists() ? (snap.data() as Task) : task;
    const nextNotes = [...(current.notes ?? []), note].slice(-100);
    const preview = clean.length > 72 ? `${clean.slice(0, 72)}...` : clean;
    const nextHistory = appendTaskHistory(current.history, {
      action: 'note_added',
      summary: 'Added progress note',
      detail: preview,
    });
    await updateDoc(ref, {
      notes: nextNotes,
      history: nextHistory,
      updatedAt: serverTimestamp(),
    });
    await logActivity(uid, {
      entityType: 'task',
      entityId: task.id,
      action: 'edited',
      title: current.title,
      summary: `Added note to ${current.title}`,
      after: preview,
    });
    return { ...current, notes: nextNotes, history: nextHistory };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/tasks/${task.id}`);
  }
}

export async function deleteTaskNote(uid: string, task: Task, noteId: string): Promise<Task> {
  const ref = doc(db, 'users', uid, 'tasks', task.id);
  try {
    const snap = await getDoc(ref);
    const current = snap.exists() ? (snap.data() as Task) : task;
    const removed = (current.notes ?? []).find((n) => n.id === noteId);
    const nextNotes = (current.notes ?? []).filter((n) => n.id !== noteId);
    const preview = removed ? (removed.text.length > 72 ? `${removed.text.slice(0, 72)}...` : removed.text) : undefined;
    const nextHistory = appendTaskHistory(current.history, {
      action: 'note_deleted',
      summary: 'Removed note',
      detail: preview,
    });
    await updateDoc(ref, {
      notes: nextNotes,
      history: nextHistory,
      updatedAt: serverTimestamp(),
    });
    await logActivity(uid, {
      entityType: 'task',
      entityId: task.id,
      action: 'edited',
      title: current.title,
      summary: `Removed note on ${current.title}`,
      before: preview,
    });
    return { ...current, notes: nextNotes, history: nextHistory };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/tasks/${task.id}`);
  }
}

export async function deleteTask(uid: string, id: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'tasks', id);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as Task) : null;
    await deleteDoc(ref);
    await logActivity(uid, {
      entityType: 'task',
      entityId: id,
      action: 'deleted',
      title: prev?.title || 'Task',
      summary: `Deleted task ${prev?.title || id}`,
      before: prev ? `${prev.title} · ${prev.status}` : undefined,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/tasks/${id}`);
  }
}

export async function attachSpendToTask(
  uid: string,
  task: Task,
  options: {
    transactionsToAdd: Transaction[];
    groupsToAdd: TransactionGroup[];
    markDone?: boolean;
  },
): Promise<void> {
  const taskRef = doc(db, 'users', uid, 'tasks', task.id);
  try {
    const snap = await getDoc(taskRef);
    const current = snap.exists() ? (snap.data() as Task) : task;

    const existingTxIds = current.linkedTransactionIds ?? [];
    const existingGroupIds = current.linkedGroupIds ?? [];
    const hasAttachedSpend = options.transactionsToAdd.length > 0 || options.groupsToAdd.length > 0;

    const newTxIds = Array.from(
      new Set([...existingTxIds, ...options.transactionsToAdd.map((t) => t.id)]),
    ).slice(0, 100);
    const newGroupIds = Array.from(
      new Set([...existingGroupIds, ...options.groupsToAdd.map((g) => g.id)]),
    ).slice(0, 50);

    const addedTxSpend = options.transactionsToAdd
      .filter((t) => !existingTxIds.includes(t.id))
      .reduce((acc, t) => acc + t.amount, 0);
    const addedGroupSpend = options.groupsToAdd
      .filter((g) => !existingGroupIds.includes(g.id))
      .reduce((acc, g) => acc + g.totalAmount, 0);

    const addedTotal = truncateTo2Decimals(addedTxSpend + addedGroupSpend);
    const totalSpent = truncateTo2Decimals((current.totalSpent ?? 0) + addedTotal);
    const bizId = current.associationType === 'business' ? current.associationId : undefined;

    let nextHistory = (current.history ?? []).map((item) => stripUndefined(item));
    const parts: string[] = [];
    if (options.transactionsToAdd.length > 0) parts.push(`${options.transactionsToAdd.length} entries`);
    if (options.groupsToAdd.length > 0) parts.push(`${options.groupsToAdd.length} groups`);
    if (parts.length > 0) {
      nextHistory = appendTaskHistory(nextHistory, {
        action: 'spend_linked',
        summary: `Attached ${parts.join(' + ')} (${addedTotal})`,
      });
    }
    if (options.markDone && current.status !== 'done') {
      nextHistory = appendTaskHistory(nextHistory, {
        action: 'status',
        summary: `Status changed: ${current.status} -> done`,
      });
    }

    const batch = writeBatch(db);
    if (hasAttachedSpend) {
      batch.update(
        taskRef,
        stripUndefined({
          linkedTransactionIds: newTxIds,
          linkedGroupIds: newGroupIds,
          totalSpent,
          history: nextHistory,
          ...(options.markDone ? { status: 'done' } : {}),
          updatedAt: serverTimestamp(),
        }),
      );
    } else {
      batch.update(
        taskRef,
        stripUndefined({
          history: nextHistory,
          ...(options.markDone ? { status: 'done', progress: 100 } : {}),
          updatedAt: serverTimestamp(),
        }),
      );
    }

    for (const tx of options.transactionsToAdd) {
      if (tx.taskId === current.id && (!bizId || tx.businessId === bizId)) continue;
      batch.update(
        doc(db, 'users', uid, 'transactions', tx.id),
        stripUndefined({
          taskId: current.id,
          ...(bizId && tx.businessId !== bizId ? { businessId: bizId } : {}),
          updatedAt: serverTimestamp(),
        }),
      );
    }
    for (const grp of options.groupsToAdd) {
      if (grp.taskId === current.id && (!bizId || grp.businessId === bizId)) continue;
      batch.update(
        doc(db, 'users', uid, 'transactionGroups', grp.id),
        stripUndefined({
          taskId: current.id,
          ...(bizId && grp.businessId !== bizId ? { businessId: bizId } : {}),
          updatedAt: serverTimestamp(),
        }),
      );
    }
    await batch.commit();

    if (hasAttachedSpend && options.markDone && (current.progress ?? 0) < 100) {
      await updateDoc(taskRef, {
        progress: 100,
        updatedAt: serverTimestamp(),
      }).catch(() => undefined);
    }

    if (options.markDone || hasAttachedSpend) {
      await logActivity(uid, {
        entityType: 'task',
        entityId: current.id,
        action: 'edited',
        title: current.title,
        summary: options.markDone
          ? `Completed task ${current.title}`
          : `Linked ${parts.join(' + ')} to ${current.title}`,
        after: options.markDone ? `${current.title} · done` : undefined,
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/tasks/${task.id}`);
  }
}

export async function saveSavingsGoal(
  uid: string,
  input: {
    id?: string;
    title: string;
    targetAmount: number;
    savedAmount?: number;
    allocatedFromBudget?: number;
    budgetItemId?: string;
    businessId?: string;
    targetDate?: string;
    note?: string;
    status?: SavingsGoal['status'];
  },
): Promise<SavingsGoal> {
  const id = input.id || makeId('sg');
  const targetAmount = truncateTo2Decimals(input.targetAmount);
  if (targetAmount <= 0) throw new Error('Target amount must be greater than 0');
  const savedAmount = Math.max(0, truncateTo2Decimals(input.savedAmount ?? 0));
  const allocatedFromBudget = Math.max(0, truncateTo2Decimals(input.allocatedFromBudget ?? 0));
  const requestedStatus = input.status ?? 'active';
  const resolvedStatus = resolveSavingsGoalStatus(savedAmount, targetAmount, requestedStatus);

  const parsed = SavingsGoalSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      title: input.title.trim().slice(0, 100),
      targetAmount,
      savedAmount,
      allocatedFromBudget,
      budgetItemId: input.budgetItemId || undefined,
      businessId: input.businessId || undefined,
      targetDate: input.targetDate || undefined,
      note: input.note?.trim() ? input.note.trim().slice(0, 240) : undefined,
      status: resolvedStatus,
    }),
  );

  const ref = doc(db, 'users', uid, 'savingsGoals', id);
  try {
    if (input.id) {
      const prevSnap = await getDoc(ref);
      const prev = prevSnap.exists() ? (prevSnap.data() as SavingsGoal) : null;
      await updateDoc(ref, {
        title: parsed.title,
        targetAmount: parsed.targetAmount,
        savedAmount: parsed.savedAmount,
        allocatedFromBudget: parsed.allocatedFromBudget,
        budgetItemId: parsed.budgetItemId !== undefined ? parsed.budgetItemId : deleteField(),
        businessId: parsed.businessId !== undefined ? parsed.businessId : deleteField(),
        targetDate: parsed.targetDate !== undefined ? parsed.targetDate : deleteField(),
        note: parsed.note !== undefined ? parsed.note : deleteField(),
        status: parsed.status,
        updatedAt: serverTimestamp(),
      });
      await logActivity(uid, {
        entityType: 'savings_goal',
        entityId: id,
        action: parsed.status === 'archived' && prev?.status !== 'archived' ? 'archived' : 'edited',
        title: parsed.title,
        summary: `Updated savings goal ${parsed.title}`,
        before: prev ? `${prev.title} · target ${prev.targetAmount} · saved ${prev.savedAmount}` : undefined,
        after: `${parsed.title} · target ${parsed.targetAmount} · saved ${parsed.savedAmount}`,
      });
    } else {
      await setDoc(ref, {
        ...parsed,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return parsed;
  } catch (err) {
    handleFirestoreError(err, input.id ? OperationType.UPDATE : OperationType.CREATE, `users/${uid}/savingsGoals/${id}`);
  }
}

export async function deleteSavingsGoal(uid: string, id: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'savingsGoals', id);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as SavingsGoal) : null;
    await deleteDoc(ref);
    await logActivity(uid, {
      entityType: 'savings_goal',
      entityId: id,
      action: 'deleted',
      title: prev?.title || 'Savings goal',
      summary: `Deleted savings goal ${prev?.title || id}`,
      before: prev ? `${prev.title} · saved ${prev.savedAmount} / ${prev.targetAmount}` : undefined,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/savingsGoals/${id}`);
  }
}

export async function allocateBudgetToSavingsGoal(
  uid: string,
  params: {
    goal: SavingsGoal;
    month: string;
    amount: number;
    existingBudgetItem?: BudgetItem;
  },
): Promise<{ budgetItemId: string; allocatedTotal: number }> {
  const addAmount = truncateTo2Decimals(params.amount);
  if (addAmount <= 0) throw new Error('Allocation amount must be greater than 0');

  await ensureMonthContainer(uid, params.month);
  const targetBiId = params.existingBudgetItem?.id || makeId('bi');
  const biRef = doc(db, 'users', uid, 'months', params.month, 'budgetItems', targetBiId);
  const goalRef = doc(db, 'users', uid, 'savingsGoals', params.goal.id);

  let nextAllocatedTotal = truncateTo2Decimals((params.goal.allocatedFromBudget ?? 0) + addAmount);

  try {
    await runTransaction(db, async (trx) => {
      const goalSnap = await trx.get(goalRef);
      if (!goalSnap.exists()) throw new Error('Savings goal not found');
      const liveGoal = goalSnap.data() as SavingsGoal;
      const biSnap = await trx.get(biRef);

      nextAllocatedTotal = truncateTo2Decimals((liveGoal.allocatedFromBudget ?? 0) + addAmount);

      if (biSnap.exists()) {
        const bi = biSnap.data() as BudgetItem;
        const nextPlanned = truncateTo2Decimals(bi.plannedAmount + addAmount);
        const prog = computeBudgetProgress(nextPlanned, bi.spentAmount, bi.status === 'carried');
        trx.update(
          biRef,
          stripUndefined({
            plannedAmount: nextPlanned,
            savingsGoalId: liveGoal.id,
            businessId: bi.businessId || liveGoal.businessId || undefined,
            status: prog.status,
            updatedAt: serverTimestamp(),
          }),
        );
      } else {
        const parsedBi = BudgetItemSchema.parse(
          stripUndefined({
            id: targetBiId,
            ownerId: uid,
            month: params.month,
            category: 'savings',
            title: liveGoal.title.slice(0, 100),
            plannedAmount: addAmount,
            spentAmount: 0,
            businessId: liveGoal.businessId || undefined,
            savingsGoalId: liveGoal.id,
            status: 'planned',
            sortOrder: 99,
          }),
        );
        trx.set(biRef, {
          ...parsedBi,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      trx.update(goalRef, {
        allocatedFromBudget: nextAllocatedTotal,
        budgetItemId: targetBiId,
        updatedAt: serverTimestamp(),
      });

      writeActivityLogInTrx(trx, uid, {
        entityType: 'savings_goal',
        entityId: liveGoal.id,
        action: 'edited',
        title: liveGoal.title,
        summary: `Allocated ${addAmount} from ${params.month} budget to ${liveGoal.title}`,
        before: `allocated ${liveGoal.allocatedFromBudget ?? 0}`,
        after: `allocated ${nextAllocatedTotal} (budget item ${targetBiId})`,
      });
    });

    return { budgetItemId: targetBiId, allocatedTotal: nextAllocatedTotal };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/savingsGoals/${params.goal.id}`);
  }
}

export async function saveAiAnalysisLog(
  uid: string,
  input: {
    month: string;
    currency: CurrencyCode;
    source: 'budget' | 'reports';
    headline: string;
    summary: string;
    habits: Array<{ title: string; detail: string; tone: 'good' | 'warn' | 'tip' }>;
    adjustments: Array<{
      id?: string;
      targetType: 'budget_item' | 'category_limit' | 'general';
      targetId?: string;
      category?: BudgetCategory;
      title: string;
      currentAmount?: number;
      suggestedAmount?: number;
      reason: string;
    }>;
    snapshot: {
      earned: number;
      spent: number;
      totalCharges: number;
      savingsRatePct: number;
    };
  },
): Promise<AiAnalysisLog> {
  const id = makeId('ai');
  const parsed = AiAnalysisLogSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      month: input.month,
      currency: input.currency,
      source: input.source,
      headline: input.headline.trim().slice(0, 160) || 'Spending insights',
      summary: input.summary.trim().slice(0, 600) || 'Monthly spending review',
      habits: input.habits.slice(0, 6).map((h) => ({
        title: h.title.trim().slice(0, 120) || 'Habit',
        detail: h.detail.trim().slice(0, 300) || 'Tracked spending insight',
        tone: h.tone,
      })),
      adjustments: input.adjustments.slice(0, 6).map((adj, idx) =>
        stripUndefined({
          id: adj.id && /^[a-zA-Z0-9_-]{1,128}$/.test(adj.id) ? adj.id : `adj_${idx}`,
          targetType: adj.targetType,
          targetId: adj.targetId ? adj.targetId.slice(0, 128) : undefined,
          category: adj.category,
          title: adj.title.trim().slice(0, 120) || 'Adjustment',
          currentAmount:
            typeof adj.currentAmount === 'number' && Number.isFinite(adj.currentAmount)
              ? Math.max(0, truncateTo2Decimals(adj.currentAmount))
              : undefined,
          suggestedAmount:
            typeof adj.suggestedAmount === 'number' && Number.isFinite(adj.suggestedAmount)
              ? Math.max(0, truncateTo2Decimals(adj.suggestedAmount))
              : undefined,
          reason: adj.reason.trim().slice(0, 300) || 'Suggested budget tweak',
          status: 'pending' as const,
        }),
      ),
      snapshot: {
        earned: Math.max(0, truncateTo2Decimals(input.snapshot.earned)),
        spent: Math.max(0, truncateTo2Decimals(input.snapshot.spent)),
        totalCharges: Math.max(0, truncateTo2Decimals(input.snapshot.totalCharges)),
        savingsRatePct: truncateTo2Decimals(input.snapshot.savingsRatePct),
      },
      actionsTaken: [],
      reviewed: false,
    }),
  );

  const ref = doc(db, 'users', uid, 'aiAnalyses', id);
  try {
    await setDoc(ref, {
      ...parsed,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return parsed;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${uid}/aiAnalyses/${id}`);
  }
}

export async function recordAiAnalysisAction(
  uid: string,
  analysisId: string,
  input: {
    action: AiAnalysisActionType;
    adjustmentId?: string;
    adjustmentStatus?: 'applied' | 'dismissed';
    summary: string;
    detail?: string;
    actionNote?: string;
  },
): Promise<AiAnalysisLog | null> {
  const ref = doc(db, 'users', uid, 'aiAnalyses', analysisId);
  try {
    let updatedLog: AiAnalysisLog | null = null;
    await runTransaction(db, async (trx) => {
      const snap = await trx.get(ref);
      if (!snap.exists()) return;
      const current = snap.data() as AiAnalysisLog;
      const nowIso = new Date().toISOString();

      const nextAdjustments = (current.adjustments ?? []).map((adj) => {
        if (!input.adjustmentId || adj.id !== input.adjustmentId || !input.adjustmentStatus) {
          return adj;
        }
        return stripUndefined({
          ...adj,
          status: input.adjustmentStatus,
          actedAt: nowIso,
          actionNote: input.actionNote?.trim() ? input.actionNote.trim().slice(0, 240) : undefined,
        });
      });

      const actionEntry: AiAnalysisActionEntry = AiAnalysisActionEntrySchema.parse(
        stripUndefined({
          id: makeId('aia'),
          action: input.action,
          adjustmentId: input.adjustmentId ? input.adjustmentId.slice(0, 128) : undefined,
          summary: input.summary.trim().slice(0, 240) || 'Action recorded',
          detail: input.detail?.trim() ? input.detail.trim().slice(0, 300) : undefined,
          timestamp: nowIso,
        }),
      );

      const nextActionsTaken = [...(current.actionsTaken ?? []), actionEntry].slice(-30);
      const nextReviewed = true;
      const nextReviewedAt = current.reviewedAt || nowIso;

      const parsed = AiAnalysisLogSchema.parse(
        stripUndefined({
          id: current.id,
          ownerId: uid,
          month: current.month,
          currency: current.currency,
          source: current.source ?? 'budget',
          headline: current.headline,
          summary: current.summary,
          habits: current.habits ?? [],
          adjustments: nextAdjustments,
          snapshot: current.snapshot,
          actionsTaken: nextActionsTaken,
          reviewed: nextReviewed,
          reviewedAt: nextReviewedAt,
        }),
      );

      trx.update(ref, {
        adjustments: parsed.adjustments,
        actionsTaken: parsed.actionsTaken,
        reviewed: parsed.reviewed,
        reviewedAt: parsed.reviewedAt,
        updatedAt: serverTimestamp(),
      });

      writeActivityLogInTrx(trx, uid, {
        entityType: 'ai_analysis',
        entityId: analysisId,
        action: 'edited',
        title: current.headline,
        summary: actionEntry.summary,
        after: actionEntry.detail || actionEntry.summary,
      });

      updatedLog = parsed;
    });

    return updatedLog;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/aiAnalyses/${analysisId}`);
  }
}

export async function deleteAiAnalysisLog(uid: string, analysisId: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'aiAnalyses', analysisId);
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as AiAnalysisLog) : null;
    await deleteDoc(ref);
    await logActivity(uid, {
      entityType: 'ai_analysis',
      entityId: analysisId,
      action: 'deleted',
      title: prev?.headline || 'AI analysis',
      summary: `Deleted AI analysis (${prev?.month || analysisId})`,
      before: prev ? `${prev.month} · ${prev.headline}` : undefined,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/aiAnalyses/${analysisId}`);
  }
}

export async function syncDueIncomeEvents(
  uid: string,
  streams: IncomeStream[],
  existingEvents: ExpectedIncomeEvent[],
): Promise<void> {
  const today = getDateKey();
  const existingKeys = new Set(existingEvents.map((e) => `${e.streamId}_${e.dueDate}`));
  for (const s of streams) {
    if (!s.active) continue;
    if (s.nextDueDate <= today) {
      const key = `${s.id}_${s.nextDueDate}`;
      if (!existingKeys.has(key)) {
        const id = `inc_${s.id}_${s.nextDueDate}`;
        try {
          await setDoc(doc(db, 'users', uid, 'expectedIncomeEvents', id), {
            id,
            ownerId: uid,
            streamId: s.id,
            streamName: s.name,
            dueDate: s.nextDueDate,
            month: getMonthKey(s.nextDueDate),
            expectedAmount: s.expectedAmount,
            actualAmount: 0,
            status: 'pending',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          await createNotification(uid, {
            id: `notif_${id}`,
            type: 'income_due',
            title: `Did ${s.name} arrive?`,
            body: `Expected on ${s.nextDueDate}. Tap to confirm received, partial, or missed.`,
            actionRoute: '/',
            dedupeKey: `notif_${id}`,
          });
        } catch {
          // ignore offline duplicate
        }
      }
    }
  }
}

export async function markExpectedIncomeDelayed(
  uid: string,
  event: ExpectedIncomeEvent,
  options: {
    expectedArrivalDate?: string;
    delayReason?: string;
    sourceId?: string;
    trackInOwed?: boolean;
    personName?: string;
    businessId?: string;
  },
): Promise<{ debtId?: string }> {
  let linkedDebtId = event.debtId;
  try {
    if (options.trackInOwed) {
      if (!linkedDebtId) {
        const created = await createSalaryReceivable(uid, {
          personName: options.personName || event.streamName,
          amount: event.expectedAmount > 0 ? event.expectedAmount : 1,
          incomeStreamId: event.streamId,
          incomeSourceId: options.sourceId || event.sourceId,
          businessId: options.businessId,
          expectedIncomeEventId: event.id,
          dueDate: options.expectedArrivalDate || event.dueDate,
          delayStatus: 'delayed',
          delayReason: options.delayReason,
          note: `Delayed ${event.streamName} (${event.dueDate})`,
          month: event.month,
        });
        linkedDebtId = created.id;
      } else {
        const existingSnap = await getDoc(doc(db, 'users', uid, 'debts', linkedDebtId));
        if (existingSnap.exists()) {
          await updateDebtMeta(uid, existingSnap.data() as Debt, {
            dueDate: options.expectedArrivalDate || event.dueDate,
            delayStatus: 'delayed',
            delayReason: options.delayReason ?? null,
            incomeSourceId: options.sourceId ?? null,
          });
        }
      }
    }

    await updateDoc(
      doc(db, 'users', uid, 'expectedIncomeEvents', event.id),
      stripUndefined({
        status: 'delayed',
        expectedArrivalDate: options.expectedArrivalDate || undefined,
        delayReason: options.delayReason?.trim() ? options.delayReason.trim().slice(0, 240) : undefined,
        willNeverCome: false,
        debtId: linkedDebtId || undefined,
        sourceId: options.sourceId || event.sourceId || undefined,
        updatedAt: serverTimestamp(),
      }),
    );

    return { debtId: linkedDebtId };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/expectedIncomeEvents/${event.id}`);
  }
}

export async function markExpectedIncomeNeverComing(
  uid: string,
  event: ExpectedIncomeEvent,
  stream: IncomeStream | undefined,
  options?: { delayReason?: string },
): Promise<void> {
  try {
    await updateDoc(
      doc(db, 'users', uid, 'expectedIncomeEvents', event.id),
      stripUndefined({
        actualAmount: 0,
        status: 'missed',
        willNeverCome: true,
        delayReason: options?.delayReason?.trim() ? options.delayReason.trim().slice(0, 240) : undefined,
        updatedAt: serverTimestamp(),
      }),
    );

    if (event.debtId) {
      const debtSnap = await getDoc(doc(db, 'users', uid, 'debts', event.debtId));
      if (debtSnap.exists()) {
        const liveDebt = debtSnap.data() as Debt;
        if (liveDebt.status === 'open') {
          await updateDebtMeta(uid, liveDebt, {
            markUncollectible: true,
            delayReason: options?.delayReason ?? 'Salary marked as will never come',
          });
        }
      }
    }

    if (stream) {
      const nextDate = advanceDueDate(stream.nextDueDate, stream.frequency);
      if (nextDate) {
        await updateDoc(doc(db, 'users', uid, 'incomeStreams', stream.id), {
          nextDueDate: nextDate,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/expectedIncomeEvents/${event.id}`);
  }
}

export async function resolveExpectedIncomeEvent(
  uid: string,
  event: ExpectedIncomeEvent,
  stream: IncomeStream | undefined,
  resolution: {
    outcome: 'received' | 'partial' | 'missed';
    actualAmount: number;
    accountId?: string;
    sourceId?: string;
    businessId?: string;
    bonusAmount?: number;
    bonusNote?: string;
    advanceMonths?: number;
    coveredMonths?: string[];
  },
): Promise<void> {
  const actualAmount = resolution.outcome === 'missed' ? 0 : Math.max(0, truncateTo2Decimals(resolution.actualAmount));
  const rawBonus =
    resolution.outcome !== 'missed' && resolution.bonusAmount && resolution.bonusAmount > 0
      ? Math.min(actualAmount, truncateTo2Decimals(resolution.bonusAmount))
      : undefined;
  const advanceMonths =
    resolution.outcome !== 'missed' && resolution.advanceMonths && resolution.advanceMonths > 1
      ? Math.min(24, Math.max(1, Math.trunc(resolution.advanceMonths)))
      : undefined;
  const coveredMonths =
    advanceMonths && advanceMonths > 1
      ? resolution.coveredMonths && resolution.coveredMonths.length > 0
        ? resolution.coveredMonths.slice(0, 24)
        : computeCoveredMonths(getMonthKey(getDateKey()), advanceMonths)
      : undefined;

  let txId: string | undefined;
  if (resolution.outcome !== 'missed' && actualAmount > 0 && resolution.accountId) {
    const res = await recordTransaction(uid, {
      type: 'income',
      amount: actualAmount,
      accountId: resolution.accountId,
      date: getDateKey(),
      incomeStreamId: event.streamId,
      incomeSourceId: resolution.sourceId,
      businessId: resolution.businessId,
      expectedIncomeEventId: event.id,
      bonusAmount: rawBonus,
      bonusNote: resolution.bonusNote,
      advanceMonths,
      coveredMonths,
      note: `${event.streamName} (${resolution.outcome}${advanceMonths && advanceMonths > 1 ? ` · ${advanceMonths}m advance` : ''})`,
    });
    txId = res.transaction.id;
  }

  try {
    await updateDoc(
      doc(db, 'users', uid, 'expectedIncomeEvents', event.id),
      stripUndefined({
        actualAmount,
        status: resolution.outcome,
        bonusAmount: rawBonus,
        advanceMonths,
        coveredMonths,
        sourceId: resolution.sourceId,
        accountId: resolution.accountId,
        transactionId: txId,
        updatedAt: serverTimestamp(),
      }),
    );

    if (event.debtId && resolution.outcome !== 'missed' && actualAmount > 0) {
      const debtRef = doc(db, 'users', uid, 'debts', event.debtId);
      const debtSnap = await getDoc(debtRef);
      if (debtSnap.exists()) {
        const liveDebt = debtSnap.data() as Debt;
        if (liveDebt.status === 'open') {
          const mutated = applyDebtMutation({
            existingDebt: liveDebt,
            ownerId: uid,
            idIfNew: liveDebt.id,
            personId: liveDebt.personId,
            personName: liveDebt.personName,
            businessId: liveDebt.businessId,
            direction: liveDebt.direction,
            kind: 'repayment',
            amount: actualAmount,
            month: getMonthKey(getDateKey()),
          });
          await updateDoc(
            debtRef,
            stripUndefined({
              principalTotal: mutated.principalTotal,
              paidTotal: mutated.paidTotal,
              remainingBalance: mutated.remainingBalance,
              status: mutated.status,
              lastActivityMonth: mutated.lastActivityMonth,
              delayStatus: mutated.status === 'settled' && liveDebt.delayStatus === 'delayed' ? 'on_track' : undefined,
              updatedAt: serverTimestamp(),
            }),
          );
        }
      }
    }

    if (stream) {
      const nextDate = advanceDueDateByPeriods(stream.nextDueDate, stream.frequency, advanceMonths ?? 1);
      if (nextDate) {
        await updateDoc(doc(db, 'users', uid, 'incomeStreams', stream.id), {
          nextDueDate: nextDate,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/expectedIncomeEvents/${event.id}`);
  }
}

export async function saveRecurringTransaction(
  uid: string,
  input: {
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
    savingsGoalId?: string;
    note?: string;
    chargeAmount?: number;
    frequency: RecurringFrequency;
    nextDueDate: string;
    lastProcessedDate?: string;
    reminderDaysBefore?: number;
    autoPost?: boolean;
    active?: boolean;
  },
): Promise<RecurringTransaction> {
  const id = input.id || makeId('rec');
  const chargeAmount = input.chargeAmount && input.chargeAmount > 0 ? truncateTo2Decimals(input.chargeAmount) : undefined;
  const amount = truncateTo2Decimals(input.amount);
  if (amount <= 0) throw new Error('Amount must be greater than 0');
  const reminderDaysBefore =
    typeof input.reminderDaysBefore === 'number' && !Number.isNaN(input.reminderDaysBefore)
      ? Math.min(30, Math.max(0, Math.round(input.reminderDaysBefore)))
      : undefined;
  const parsed = RecurringTransactionSchema.parse(
    stripUndefined({
      id,
      ownerId: uid,
      title: input.title.trim().slice(0, 100),
      type: input.type,
      amount,
      accountId: input.accountId,
      toAccountId: input.toAccountId || undefined,
      budgetItemId: input.budgetItemId || undefined,
      personId: input.personId || undefined,
      businessId: input.businessId || undefined,
      businessDrawKind: input.businessDrawKind || undefined,
      incomeStreamId: input.incomeStreamId || undefined,
      incomeSourceId: input.incomeSourceId || undefined,
      taskId: input.taskId || undefined,
      savingsGoalId: input.savingsGoalId || undefined,
      note: input.note?.trim() ? input.note.trim().slice(0, 240) : undefined,
      chargeAmount,
      frequency: input.frequency,
      nextDueDate: input.nextDueDate,
      lastProcessedDate: input.lastProcessedDate || undefined,
      reminderDaysBefore,
      autoPost: input.autoPost ?? true,
      active: input.active ?? true,
    }),
  );

  const ref = doc(db, 'users', uid, 'recurringTransactions', id);
  try {
    if (input.id) {
      await updateDoc(ref, {
        title: parsed.title,
        type: parsed.type,
        amount: parsed.amount,
        accountId: parsed.accountId,
        toAccountId: parsed.toAccountId !== undefined ? parsed.toAccountId : deleteField(),
        budgetItemId: parsed.budgetItemId !== undefined ? parsed.budgetItemId : deleteField(),
        personId: parsed.personId !== undefined ? parsed.personId : deleteField(),
        businessId: parsed.businessId !== undefined ? parsed.businessId : deleteField(),
        businessDrawKind: parsed.businessDrawKind !== undefined ? parsed.businessDrawKind : deleteField(),
        incomeStreamId: parsed.incomeStreamId !== undefined ? parsed.incomeStreamId : deleteField(),
        incomeSourceId: parsed.incomeSourceId !== undefined ? parsed.incomeSourceId : deleteField(),
        taskId: parsed.taskId !== undefined ? parsed.taskId : deleteField(),
        savingsGoalId: parsed.savingsGoalId !== undefined ? parsed.savingsGoalId : deleteField(),
        note: parsed.note !== undefined ? parsed.note : deleteField(),
        chargeAmount: parsed.chargeAmount !== undefined ? parsed.chargeAmount : deleteField(),
        frequency: parsed.frequency,
        nextDueDate: parsed.nextDueDate,
        lastProcessedDate: parsed.lastProcessedDate !== undefined ? parsed.lastProcessedDate : deleteField(),
        reminderDaysBefore: parsed.reminderDaysBefore !== undefined ? parsed.reminderDaysBefore : deleteField(),
        autoPost: parsed.autoPost,
        active: parsed.active,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...parsed,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return parsed;
  } catch (err) {
    handleFirestoreError(
      err,
      input.id ? OperationType.UPDATE : OperationType.CREATE,
      `users/${uid}/recurringTransactions/${id}`,
    );
  }
}

export async function updateRecurringTransaction(
  uid: string,
  id: string,
  patch: Partial<
    Pick<
      RecurringTransaction,
      | 'title'
      | 'type'
      | 'amount'
      | 'accountId'
      | 'toAccountId'
      | 'budgetItemId'
      | 'personId'
      | 'businessId'
      | 'businessDrawKind'
      | 'incomeStreamId'
      | 'incomeSourceId'
      | 'taskId'
      | 'note'
      | 'chargeAmount'
      | 'frequency'
      | 'nextDueDate'
      | 'lastProcessedDate'
      | 'reminderDaysBefore'
      | 'autoPost'
      | 'active'
    >
  >,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', uid, 'recurringTransactions', id), {
      ...stripUndefined(patch as Record<string, unknown>),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/recurringTransactions/${id}`);
  }
}

export async function deleteRecurringTransaction(uid: string, id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users', uid, 'recurringTransactions', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/recurringTransactions/${id}`);
  }
}

const activeRecurringSyncLocks = new Set<string>();

export async function executeRecurringTransaction(
  uid: string,
  rec: RecurringTransaction,
  existingDebts: Debt[] = [],
  tasksList: Task[] = [],
  options?: { currency?: CurrencyCode; notify?: boolean },
): Promise<boolean> {
  const dueDate = rec.nextDueDate;
  const month = getMonthKey(dueDate);
  const nextDate = advanceDueDate(dueDate, rec.frequency) || dueDate;
  const txId = `rtx_${rec.id}_${dueDate}`.slice(0, 128);
  const chargeAmount = rec.chargeAmount && rec.chargeAmount > 0 ? truncateTo2Decimals(rec.chargeAmount) : 0;
  const chargeTxId = chargeAmount > 0 ? `rc_${rec.id}_${dueDate}`.slice(0, 128) : undefined;

  let debtKind: 'increase' | 'repayment' | null = null;
  let debtDirection: 'iOwe' | 'theyOwe' | null = null;
  if (rec.type === 'debt_borrowed') {
    debtKind = 'increase';
    debtDirection = 'iOwe';
  } else if (rec.type === 'debt_payment') {
    debtKind = 'repayment';
    debtDirection = 'iOwe';
  } else if (rec.type === 'lent') {
    debtKind = 'increase';
    debtDirection = 'theyOwe';
  } else if (rec.type === 'lent_repayment') {
    debtKind = 'repayment';
    debtDirection = 'theyOwe';
  } else if (rec.type === 'business_draw' && rec.businessDrawKind === 'loan' && rec.businessId) {
    debtKind = 'increase';
    debtDirection = 'iOwe';
  }

  let matchedDebt: Debt | undefined;
  if (debtKind && debtDirection) {
    matchedDebt = existingDebts.find((d) => {
      if (d.direction !== debtDirection || d.status !== 'open') return false;
      if (rec.businessId && d.businessId === rec.businessId) return true;
      if (rec.personId && d.personId === rec.personId) return true;
      return false;
    });
  }
  const targetDebtId = matchedDebt?.id ?? (debtKind ? makeId('debt') : undefined);

  const txParsed = TransactionSchema.parse(
    stripUndefined({
      id: txId,
      ownerId: uid,
      month,
      date: dueDate,
      type: rec.type,
      amount: rec.amount,
      accountId: rec.accountId,
      toAccountId: rec.toAccountId || undefined,
      budgetItemId: rec.budgetItemId || undefined,
      note: (rec.note || rec.title).slice(0, 240),
      personId: rec.personId || undefined,
      debtId: targetDebtId || undefined,
      businessId: rec.businessId || undefined,
      businessDrawKind: rec.businessDrawKind || undefined,
      taskId: rec.taskId || undefined,
      savingsGoalId: rec.savingsGoalId || undefined,
      incomeStreamId: rec.incomeStreamId || undefined,
      incomeSourceId: rec.incomeSourceId || undefined,
      chargeAmount: chargeAmount > 0 ? chargeAmount : undefined,
      chargeTransactionId: chargeTxId,
    }),
  );

  const chargeTxParsed =
    chargeTxId && chargeAmount > 0
      ? TransactionSchema.parse(
          stripUndefined({
            id: chargeTxId,
            ownerId: uid,
            month,
            date: dueDate,
            type: 'expense',
            amount: chargeAmount,
            accountId: rec.accountId,
            freeCategory: 'charges',
            note: buildChargeNote({
              type: rec.type,
              note: rec.note || rec.title,
            }),
            relatedTransactionId: txId,
            isCharge: true,
          }),
        )
      : undefined;

  await ensureMonthContainer(uid, month);

  let posted = false;
  let notifiedCurrency: CurrencyCode = options?.currency || 'RWF';
  try {
    await runTransaction(db, async (trx) => {
      const recRef = doc(db, 'users', uid, 'recurringTransactions', rec.id);
      const recSnap = await trx.get(recRef);
      if (!recSnap.exists()) return;
      const liveRec = recSnap.data() as RecurringTransaction;
      if (!liveRec.active || liveRec.nextDueDate !== dueDate) return;

      const txRef = doc(db, 'users', uid, 'transactions', txId);
      const txSnap = await trx.get(txRef);
      if (txSnap.exists()) {
        trx.update(recRef, {
          nextDueDate: nextDate,
          lastProcessedDate: dueDate,
          updatedAt: serverTimestamp(),
        });
        return;
      }

      const accRef = doc(db, 'users', uid, 'accounts', txParsed.accountId);
      const accSnap = await trx.get(accRef);
      if (!accSnap.exists()) return;

      const toAccRef = txParsed.toAccountId ? doc(db, 'users', uid, 'accounts', txParsed.toAccountId) : null;
      const toAccSnap = toAccRef ? await trx.get(toAccRef) : null;

      const budgetRef = txParsed.budgetItemId
        ? doc(db, 'users', uid, 'months', month, 'budgetItems', txParsed.budgetItemId)
        : null;
      const budgetSnap = budgetRef ? await trx.get(budgetRef) : null;

      const debtRef = targetDebtId ? doc(db, 'users', uid, 'debts', targetDebtId) : null;
      const debtSnap = debtRef ? await trx.get(debtRef) : null;

      const linkedTask = txParsed.taskId ? tasksList.find((t) => t.id === txParsed.taskId) : undefined;
      const taskRef = linkedTask ? doc(db, 'users', uid, 'tasks', linkedTask.id) : null;
      const taskSnap = taskRef ? await trx.get(taskRef) : null;

      const biGoalId = budgetSnap?.exists() ? (budgetSnap.data() as BudgetItem).savingsGoalId : undefined;
      const resolvedGoalId = isSavingsFundingType(txParsed.type)
        ? txParsed.savingsGoalId || biGoalId
        : undefined;
      const goalRef = resolvedGoalId ? doc(db, 'users', uid, 'savingsGoals', resolvedGoalId) : null;
      const goalSnap = goalRef ? await trx.get(goalRef) : null;

      const deltas = getAccountDeltas(txParsed);
      const chargeDeltas = chargeTxParsed ? getAccountDeltas(chargeTxParsed) : {};
      const accData = accSnap.data() as Account;
      trx.update(accRef, {
        currentBalance: truncateTo2Decimals(
          accData.currentBalance + (deltas[txParsed.accountId] ?? 0) + (chargeDeltas[txParsed.accountId] ?? 0),
        ),
        updatedAt: serverTimestamp(),
      });

      if (toAccRef && toAccSnap?.exists()) {
        const toData = toAccSnap.data() as Account;
        trx.update(toAccRef, {
          currentBalance: truncateTo2Decimals(
            toData.currentBalance + (deltas[txParsed.toAccountId!] ?? 0) + (chargeDeltas[txParsed.toAccountId!] ?? 0),
          ),
          updatedAt: serverTimestamp(),
        });
      }

      if (budgetRef && budgetSnap?.exists()) {
        const bi = budgetSnap.data() as BudgetItem;
        const newSpent = truncateTo2Decimals(bi.spentAmount + txParsed.amount);
        const prog = computeBudgetProgress(bi.plannedAmount, newSpent, bi.status === 'carried');
        trx.update(budgetRef, {
          spentAmount: newSpent,
          status: prog.status,
          updatedAt: serverTimestamp(),
        });
      }

      if (debtRef && debtKind && debtDirection) {
        const currentDebt = debtSnap?.exists() ? (debtSnap.data() as Debt) : null;
        const nextDebt = applyDebtMutation({
          existingDebt: currentDebt,
          ownerId: uid,
          idIfNew: targetDebtId!,
          personId: rec.personId,
          personName: currentDebt?.personName || rec.title,
          businessId: rec.businessId,
          direction: debtDirection,
          kind: debtKind,
          amount: txParsed.amount,
          month,
        });
        if (debtSnap?.exists()) {
          trx.update(debtRef, {
            principalTotal: nextDebt.principalTotal,
            paidTotal: nextDebt.paidTotal,
            remainingBalance: nextDebt.remainingBalance,
            status: nextDebt.status,
            lastActivityMonth: month,
            updatedAt: serverTimestamp(),
          });
        } else {
          trx.set(debtRef, {
            ...stripUndefined(nextDebt as unknown as Record<string, unknown>),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      if (taskRef && taskSnap?.exists()) {
        const t = taskSnap.data() as Task;
        const nextLinked = t.linkedTransactionIds.includes(txId)
          ? t.linkedTransactionIds
          : [...t.linkedTransactionIds, txId].slice(0, 100);
        const nextHistory = appendTaskHistory(t.history, {
          action: 'spend_linked',
          summary: `Recurring spend posted (${txParsed.amount})`,
          detail: rec.title,
        });
        trx.update(taskRef, {
          linkedTransactionIds: nextLinked,
          totalSpent: truncateTo2Decimals(t.totalSpent + txParsed.amount),
          history: nextHistory,
          updatedAt: serverTimestamp(),
        });
      }

      if (goalRef && goalSnap?.exists()) {
        const g = goalSnap.data() as SavingsGoal;
        const nextSaved = truncateTo2Decimals(g.savedAmount + txParsed.amount);
        trx.update(goalRef, {
          savedAmount: nextSaved,
          status: resolveSavingsGoalStatus(nextSaved, g.targetAmount, g.status),
          updatedAt: serverTimestamp(),
        });
      }

      const recCurrency: CurrencyCode = accData.currency || options?.currency || 'RWF';
      notifiedCurrency = recCurrency;
      const finalRecTx = stripUndefined({
        ...txParsed,
        currency: recCurrency,
        savingsGoalId: resolvedGoalId || txParsed.savingsGoalId || undefined,
      });
      trx.set(txRef, {
        ...finalRecTx,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (chargeTxParsed) {
        trx.set(doc(db, 'users', uid, 'transactions', chargeTxParsed.id), {
          ...chargeTxParsed,
          currency: recCurrency,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      trx.update(recRef, {
        nextDueDate: nextDate,
        lastProcessedDate: dueDate,
        updatedAt: serverTimestamp(),
      });
      posted = true;
    });

    if (posted && options?.notify) {
      await createNotification(uid, {
        id: `notif_${txId}`.slice(0, 128),
        type: 'system',
        title: `Scheduled: ${rec.title}`,
        body: `Posted ${formatMoney(rec.amount, notifiedCurrency, { withSymbol: true })} for ${dueDate}.`,
        actionRoute: '/',
        dedupeKey: `notif_${txId}`.slice(0, 160),
      });
    }
    return posted;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/recurringTransactions/${rec.id}`);
  }
}

export async function syncDueAutoRecurringTransactions(
  uid: string,
  items: RecurringTransaction[],
  debts: Debt[],
  tasks: Task[],
  currency: CurrencyCode = 'RWF',
): Promise<number> {
  const today = getDateKey();
  const due = getDueRecurringTransactions(items, today, { autoPostOnly: true });
  let count = 0;

  for (const item of due) {
    const lockKey = `${uid}_${item.id}`;
    if (activeRecurringSyncLocks.has(lockKey)) continue;
    activeRecurringSyncLocks.add(lockKey);
    try {
      let current = item;
      for (let i = 0; i < 3; i++) {
        if (current.nextDueDate > today) break;
        const didPost = await executeRecurringTransaction(uid, current, debts, tasks, {
          currency,
          notify: true,
        });
        if (!didPost) break;
        count++;
        const nextDue = advanceDueDate(current.nextDueDate, current.frequency);
        if (!nextDue) break;
        current = { ...current, nextDueDate: nextDue };
      }
    } catch {
      // Non-blocking auto sync
    } finally {
      activeRecurringSyncLocks.delete(lockKey);
    }
  }
  return count;
}

const sentRecurringReminderKeys = new Set<string>();

export async function syncDueRecurringReminders(
  uid: string,
  items: RecurringTransaction[],
  existingNotifications: NotificationItem[],
  currency: CurrencyCode = 'RWF',
  options?: { pushEnabled?: boolean; defaultLeadDays?: number },
): Promise<number> {
  const today = getDateKey();
  const reminders = getUpcomingRecurringReminders(items, today, options?.defaultLeadDays ?? 2);
  const existingIds = new Set(existingNotifications.map((n) => n.id));
  let created = 0;

  for (const r of reminders) {
    const rec = r.recurring;
    const notifId = `rec_rem_${rec.id}_${rec.nextDueDate}`.slice(0, 128);
    if (existingIds.has(notifId) || sentRecurringReminderKeys.has(notifId)) continue;
    sentRecurringReminderKeys.add(notifId);

    const title =
      r.urgency === 'overdue'
        ? `Overdue: ${rec.title}`
        : r.urgency === 'due_today'
          ? `Due today: ${rec.title}`
          : `Due in ${r.daysUntilDue}d: ${rec.title}`;

    const modeHint = rec.autoPost ? 'Auto-posts on due date' : 'Tap to post or skip';
    const body = `${formatMoney(rec.amount, currency, { withSymbol: true })} (${rec.frequency}) · ${rec.nextDueDate} · ${modeHint}.`;

    try {
      await createNotification(uid, {
        id: notifId,
        type: 'recurring_reminder',
        title,
        body,
        actionRoute: '/budget',
        dedupeKey: notifId.slice(0, 160),
      });
      created++;
      if (
        options?.pushEnabled &&
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        new Notification(title, { body });
      }
    } catch {
      sentRecurringReminderKeys.delete(notifId);
    }
  }

  return created;
}

export async function loadDemoData(uid: string): Promise<void> {
  const nowMonth = getMonthKey();
  const prevMonth1 = shiftMonth(nowMonth, -1);
  const prevMonth2 = shiftMonth(nowMonth, -2);
  const today = getDateKey();

  const batch = writeBatch(db);

  // Accounts
  const accounts = [
    { id: 'acc_momo', name: 'Mobile Money', type: 'mobile_money', currency: 'RWF', openingBalance: 85000, currentBalance: 85000 },
    { id: 'acc_equity', name: 'Equity Bank', type: 'bank', currency: 'RWF', openingBalance: 240000, currentBalance: 240000 },
    { id: 'acc_cash', name: 'Cash', type: 'cash', currency: 'RWF', openingBalance: 25000, currentBalance: 25000 },
  ] as const;

  for (const a of accounts) {
    batch.set(doc(db, 'users', uid, 'accounts', a.id), {
      ...a,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // People
  const people = [
    { id: 'per_mom', name: 'Mom', phone: '+250788000001' },
    { id: 'per_equity', name: 'Equity Bank', note: 'Credit line' },
    { id: 'per_kwizera', name: 'Kwizera', phone: '+250788000002' },
    { id: 'per_aline', name: 'Aline', note: 'Designer' },
  ];
  for (const p of people) {
    batch.set(doc(db, 'users', uid, 'people', p.id), {
      ...p,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // Business
  batch.set(doc(db, 'users', uid, 'businesses', 'biz_roast'), {
    id: 'biz_roast',
    ownerId: uid,
    name: 'Kigali Roast Co',
    note: 'Specialty coffee & merch',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  // Income Streams & Sources
  const streams = [
    { id: 'str_salary', name: 'Salary', expectedAmount: 350000, frequency: 'monthly', nextDueDate: today, active: true },
    { id: 'str_gigs', name: 'Gigs', expectedAmount: 80000, frequency: 'biweekly', nextDueDate: today, active: true },
    { id: 'str_content', name: 'Content', expectedAmount: 45000, frequency: 'monthly', nextDueDate: `${nowMonth}-25`, active: true },
  ];
  for (const s of streams) {
    batch.set(doc(db, 'users', uid, 'incomeStreams', s.id), {
      ...s,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  const sources = [
    { id: 'src_comp_a', streamId: 'str_salary', name: 'Company A', expectedAmount: 250000 },
    { id: 'src_own_biz', streamId: 'str_salary', name: 'Kigali Roast Co', businessId: 'biz_roast', expectedAmount: 100000 },
    { id: 'src_youtube', streamId: 'str_content', name: 'YouTube', expectedAmount: 30000 },
    { id: 'src_ig', streamId: 'str_content', name: 'Instagram', expectedAmount: 15000 },
  ];
  for (const src of sources) {
    batch.set(doc(db, 'users', uid, 'incomeSources', src.id), {
      ...src,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // Months (3-month span)
  for (const m of [prevMonth2, prevMonth1, nowMonth]) {
    batch.set(doc(db, 'users', uid, 'months', m), {
      id: m,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  const demoBudget = [
    { id: 'bi_rent', category: 'necessities', title: 'Rent', plannedAmount: 50000, spentAmount: 50000, status: 'done', sortOrder: 0 },
    { id: 'bi_power', category: 'necessities', title: 'Power', plannedAmount: 4000, spentAmount: 4000, status: 'done', sortOrder: 1 },
    { id: 'bi_water', category: 'necessities', title: 'Water', plannedAmount: 8000, spentAmount: 6500, status: 'partial', sortOrder: 2 },
    { id: 'bi_net', category: 'necessities', title: 'Internet', plannedAmount: 9000, spentAmount: 9000, status: 'done', sortOrder: 3 },
    { id: 'bi_food', category: 'necessities', title: 'Food', plannedAmount: 45000, spentAmount: 26500, status: 'partial', sortOrder: 4 },
    { id: 'bi_trans', category: 'necessities', title: 'Transport', plannedAmount: 30000, spentAmount: 12000, status: 'partial', sortOrder: 5 },
    { id: 'bi_host', category: 'necessities', title: 'Hosting', plannedAmount: 20000, spentAmount: 20000, status: 'done', sortOrder: 6 },
    { id: 'bi_debt_mom', category: 'debts', title: 'Mom', plannedAmount: 23000, spentAmount: 0, personId: 'per_mom', debtId: 'debt_mom', status: 'carried', carriedFromMonth: prevMonth1, sortOrder: 7 },
    { id: 'bi_debt_eq', category: 'debts', title: 'Equity Bank', plannedAmount: 60000, spentAmount: 20000, personId: 'per_equity', debtId: 'debt_equity', status: 'partial', carriedFromMonth: prevMonth1, sortOrder: 8 },
    { id: 'bi_rec_kwi', category: 'receivables', title: 'Kwizera', plannedAmount: 15000, spentAmount: 0, personId: 'per_kwizera', debtId: 'debt_kwizera', status: 'carried', carriedFromMonth: prevMonth1, sortOrder: 9 },
    { id: 'bi_inv_roast', category: 'investments', title: 'Kigali Roast Co', plannedAmount: 80000, spentAmount: 50000, businessId: 'biz_roast', status: 'partial', sortOrder: 10 },
    { id: 'bi_sav_emg', category: 'savings', title: 'Emergency fund', plannedAmount: 40000, spentAmount: 40000, savingsGoalId: 'sg_emergency', status: 'done', sortOrder: 11 },
  ];
  for (const bi of demoBudget) {
    batch.set(doc(db, 'users', uid, 'months', nowMonth, 'budgetItems', bi.id), {
      ...bi,
      ownerId: uid,
      month: nowMonth,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  const demoSavingsGoals = [
    {
      id: 'sg_emergency',
      title: 'Emergency fund',
      targetAmount: 250000,
      savedAmount: 120000,
      allocatedFromBudget: 40000,
      budgetItemId: 'bi_sav_emg',
      targetDate: `${shiftMonth(nowMonth, 4)}-28`,
      note: '6-week personal cash reserve',
      status: 'active',
    },
    {
      id: 'sg_roaster',
      title: 'Espresso Machine Upgrade',
      targetAmount: 300000,
      savedAmount: 50000,
      allocatedFromBudget: 0,
      businessId: 'biz_roast',
      targetDate: `${shiftMonth(nowMonth, 6)}-15`,
      note: 'Dual-boiler upgrade for Kigali Roast Co bar',
      status: 'active',
    },
  ];
  for (const sg of demoSavingsGoals) {
    batch.set(doc(db, 'users', uid, 'savingsGoals', sg.id), {
      ...sg,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // Debts across 3 months
  const debts = [
    {
      id: 'debt_mom',
      personId: 'per_mom',
      personName: 'Mom',
      direction: 'iOwe',
      principalTotal: 33000,
      paidTotal: 10000,
      remainingBalance: 23000,
      status: 'open',
      originMonth: prevMonth2,
      lastActivityMonth: prevMonth1,
      carriedFromMonth: prevMonth1,
    },
    {
      id: 'debt_equity',
      personId: 'per_equity',
      personName: 'Equity Bank',
      direction: 'iOwe',
      principalTotal: 100000,
      paidTotal: 40000,
      remainingBalance: 60000,
      status: 'open',
      originMonth: prevMonth2,
      lastActivityMonth: nowMonth,
      carriedFromMonth: prevMonth1,
    },
    {
      id: 'debt_kwizera',
      personId: 'per_kwizera',
      personName: 'Kwizera',
      direction: 'theyOwe',
      principalTotal: 25000,
      paidTotal: 10000,
      remainingBalance: 15000,
      status: 'open',
      originMonth: prevMonth1,
      lastActivityMonth: prevMonth1,
      carriedFromMonth: prevMonth1,
    },
    {
      id: 'debt_biz_loan',
      personName: 'Kigali Roast Co (Loan)',
      direction: 'iOwe',
      businessId: 'biz_roast',
      principalTotal: 20000,
      paidTotal: 0,
      remainingBalance: 20000,
      status: 'open',
      originMonth: nowMonth,
      lastActivityMonth: nowMonth,
    },
  ];
  for (const d of debts) {
    batch.set(doc(db, 'users', uid, 'debts', d.id), {
      ...d,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // Transactions including 4 transactions grouped into "Kigali Coffee Event"
  const demoTxs = [
    { id: 'tx_d1', month: prevMonth1, date: `${prevMonth1}-15`, type: 'income', amount: 350000, currency: 'RWF', accountId: 'acc_equity', incomeStreamId: 'str_salary', incomeSourceId: 'src_comp_a', note: 'Salary' },
    { id: 'tx_d2', month: prevMonth1, date: `${prevMonth1}-18`, type: 'debt_payment', amount: 10000, currency: 'RWF', accountId: 'acc_momo', personId: 'per_mom', debtId: 'debt_mom', note: 'Paid Mom 10k' },
    { id: 'tx_d3', month: nowMonth, date: `${nowMonth}-02`, type: 'expense', amount: 50000, currency: 'RWF', accountId: 'acc_equity', budgetItemId: 'bi_rent', note: 'Monthly rent' },
    { id: 'tx_d4', month: nowMonth, date: `${nowMonth}-03`, type: 'business_investment', amount: 50000, currency: 'RWF', accountId: 'acc_equity', budgetItemId: 'bi_inv_roast', businessId: 'biz_roast', note: 'Roaster maintenance' },
    { id: 'tx_d5', month: nowMonth, date: `${nowMonth}-05`, type: 'business_draw', amount: 20000, currency: 'RWF', accountId: 'acc_momo', businessId: 'biz_roast', businessDrawKind: 'loan', debtId: 'debt_biz_loan', note: 'Short-term draw loan' },
    { id: 'tx_d6', month: nowMonth, date: `${nowMonth}-07`, type: 'expense', amount: 1500, currency: 'RWF', accountId: 'acc_cash', budgetItemId: 'bi_trans', groupId: 'grp_event', taskId: 'tsk_event', note: 'Moto to event' },
    { id: 'tx_d7', month: nowMonth, date: `${nowMonth}-07`, type: 'expense', amount: 1500, currency: 'RWF', accountId: 'acc_cash', budgetItemId: 'bi_trans', groupId: 'grp_event', taskId: 'tsk_event', note: 'Moto back' },
    { id: 'tx_d8', month: nowMonth, date: `${nowMonth}-07`, type: 'expense', amount: 6500, currency: 'RWF', accountId: 'acc_momo', budgetItemId: 'bi_food', groupId: 'grp_event', taskId: 'tsk_event', note: 'Lunch at event' },
    { id: 'tx_d9', month: nowMonth, date: `${nowMonth}-07`, type: 'expense', amount: 12000, currency: 'RWF', accountId: 'acc_momo', budgetItemId: 'bi_food', groupId: 'grp_event', taskId: 'tsk_event', note: 'Business book' },
    { id: 'tx_d10', month: nowMonth, date: `${nowMonth}-09`, type: 'income', amount: 250000, currency: 'RWF', accountId: 'acc_equity', incomeStreamId: 'str_salary', incomeSourceId: 'src_comp_a', note: 'Salary advance' },
  ];
  for (const tx of demoTxs) {
    batch.set(doc(db, 'users', uid, 'transactions', tx.id), {
      ...tx,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  batch.set(doc(db, 'users', uid, 'transactionGroups', 'grp_event'), {
    id: 'grp_event',
    ownerId: uid,
    name: 'Kigali Coffee Event',
    taskId: 'tsk_event',
    businessId: 'biz_roast',
    transactionIds: ['tx_d6', 'tx_d7', 'tx_d8', 'tx_d9'],
    totalAmount: 21500,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  // 5 Tasks
  const tasks = [
    {
      id: 'tsk_event',
      title: 'Attend Kigali Coffee Event',
      description: 'Meet wholesale buyers and pick up sample packaging.',
      status: 'done',
      progress: 100,
      priority: 'high',
      dueDate: `${nowMonth}-07`,
      associationType: 'business',
      associationId: 'biz_roast',
      associationLabel: 'Kigali Roast Co',
      collaborators: ['per_aline'],
      subtasks: [
        { id: 'st1', title: 'Print flyers', done: true },
        { id: 'st2', title: 'Collect tasting feedback', done: true },
      ],
      linkedTransactionIds: ['tx_d6', 'tx_d7', 'tx_d8', 'tx_d9'],
      linkedGroupIds: ['grp_event'],
      totalSpent: 21500,
      notes: [
        { id: 'tn_evt1', text: 'Met 3 cafe owners interested in weekly wholesale beans.', createdAt: `${nowMonth}-07T16:30:00.000Z` },
      ],
      history: [
        { id: 'th_evt1', action: 'created', summary: 'Created task', detail: 'Linked to Kigali Roast Co · high', timestamp: `${nowMonth}-05T09:00:00.000Z` },
        { id: 'th_evt2', action: 'spend_linked', summary: 'Attached 4 entries + 1 group (21500)', timestamp: `${nowMonth}-07T17:10:00.000Z` },
        { id: 'th_evt3', action: 'status', summary: 'Status changed: doing -> done', timestamp: `${nowMonth}-07T18:00:00.000Z` },
      ],
    },
    {
      id: 'tsk_tax',
      title: 'File monthly RRA declaration',
      status: 'doing',
      progress: 50,
      priority: 'urgent',
      dueDate: today,
      associationType: 'business',
      associationId: 'biz_roast',
      associationLabel: 'Kigali Roast Co',
      collaborators: [],
      subtasks: [
        { id: 'st3', title: 'Export invoices', done: true },
        { id: 'st4', title: 'Submit on EBM portal', done: false },
      ],
      linkedTransactionIds: [],
      linkedGroupIds: [],
      totalSpent: 0,
      notes: [
        { id: 'tn_tax1', text: 'Waiting for one supplier EBM receipt before final submission.', createdAt: `${today}T08:45:00.000Z` },
      ],
      history: [
        { id: 'th_tax1', action: 'created', summary: 'Created task', detail: 'Linked to Kigali Roast Co · urgent', timestamp: `${today}T07:30:00.000Z` },
        { id: 'th_tax2', action: 'subtask_toggled', summary: 'Completed subtask: Export invoices', timestamp: `${today}T08:40:00.000Z` },
        { id: 'th_tax3', action: 'note_added', summary: 'Added progress note', detail: 'Waiting for one supplier EBM receipt before final submission.', timestamp: `${today}T08:45:00.000Z` },
      ],
    },
    {
      id: 'tsk_kwizera',
      title: 'Follow up Kwizera repayment',
      status: 'todo',
      progress: 0,
      priority: 'med',
      dueDate: today,
      associationType: 'person',
      associationId: 'per_kwizera',
      associationLabel: 'Kwizera',
      collaborators: ['per_kwizera'],
      subtasks: [],
      linkedTransactionIds: [],
      linkedGroupIds: [],
      totalSpent: 0,
    },
    {
      id: 'tsk_pack',
      title: 'Order kraft coffee bags',
      status: 'todo',
      progress: 0,
      priority: 'high',
      dueDate: `${nowMonth}-20`,
      associationType: 'business',
      associationId: 'biz_roast',
      associationLabel: 'Kigali Roast Co',
      collaborators: ['per_aline'],
      subtasks: [
        { id: 'st5', title: 'Approve dieline', done: false },
      ],
      linkedTransactionIds: [],
      linkedGroupIds: [],
      totalSpent: 0,
    },
    {
      id: 'tsk_gym',
      title: 'Renew gym pass',
      status: 'todo',
      progress: 0,
      priority: 'low',
      dueDate: `${nowMonth}-28`,
      associationType: 'project',
      associationLabel: 'Health',
      collaborators: [],
      subtasks: [],
      linkedTransactionIds: [],
      linkedGroupIds: [],
      totalSpent: 0,
    },
  ];
  for (const t of tasks) {
    batch.set(doc(db, 'users', uid, 'tasks', t.id), {
      ...t,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // Mark onboarding complete
  batch.update(doc(db, 'users', uid), {
    onboardingDone: true,
    updatedAt: serverTimestamp(),
  });

  await batch.commit();
}

export async function wipeUserDataForReset(uid: string): Promise<void> {
  const collectionsToClear = [
    'accounts',
    'people',
    'businesses',
    'incomeStreams',
    'incomeSources',
    'debts',
    'transactions',
    'transactionGroups',
    'recurringTransactions',
    'tasks',
    'savingsGoals',
    'aiAnalyses',
    'expectedIncomeEvents',
    'notifications',
  ];

  // Clear months & nested budgetItems
  const monthsSnap = await getDocs(query(collection(db, 'users', uid, 'months'), where('ownerId', '==', uid), limit(100)));
  for (const mDoc of monthsSnap.docs) {
    const itemsSnap = await getDocs(
      query(collection(db, 'users', uid, 'months', mDoc.id, 'budgetItems'), where('ownerId', '==', uid), limit(200)),
    );
    const b = writeBatch(db);
    itemsSnap.docs.forEach((d) => b.delete(d.ref));
    b.delete(mDoc.ref);
    await b.commit();
  }

  for (const colName of collectionsToClear) {
    const snap = await getDocs(query(collection(db, 'users', uid, colName), where('ownerId', '==', uid), limit(300)));
    if (!snap.empty) {
      const b = writeBatch(db);
      snap.docs.forEach((d) => b.delete(d.ref));
      await b.commit();
    }
  }

  await updateDoc(doc(db, 'users', uid), {
    onboardingDone: false,
    resetPending: false,
    updatedAt: serverTimestamp(),
  });
}

export interface MaliUserSnapshot {
  version: 1;
  exportedAt: string;
  profile?: Partial<
    Pick<
      UserProfile,
      | 'name'
      | 'currency'
      | 'timezone'
      | 'reportFrequency'
      | 'reportDay'
      | 'notificationPrefs'
      | 'recurringTemplate'
      | 'onboardingDone'
    >
  >;
  accounts: Account[];
  people: Person[];
  businesses: Business[];
  incomeStreams: IncomeStream[];
  incomeSources: IncomeSource[];
  debts: Debt[];
  transactions: Transaction[];
  transactionGroups: TransactionGroup[];
  recurringTransactions: RecurringTransaction[];
  tasks: Task[];
  savingsGoals?: SavingsGoal[];
  expectedIncomeEvents: ExpectedIncomeEvent[];
  months: Array<{
    month: MonthContainer;
    budgetItems: BudgetItem[];
  }>;
}

function stripTimestamps<T extends Record<string, unknown>>(raw: T): T {
  const { createdAt: _c, updatedAt: _u, ...rest } = raw;
  return rest as T;
}

export async function exportUserSnapshot(uid: string): Promise<MaliUserSnapshot> {
  const userSnap = await getDoc(doc(db, 'users', uid));
  const userProfile = userSnap.exists() ? (userSnap.data() as UserProfile) : null;

  const fetchCol = async <T extends Record<string, unknown>>(colName: string): Promise<T[]> => {
    const snap = await getDocs(query(collection(db, 'users', uid, colName), where('ownerId', '==', uid), limit(500)));
    return snap.docs.map((d) => stripTimestamps(d.data() as T));
  };

  const monthsSnap = await getDocs(query(collection(db, 'users', uid, 'months'), where('ownerId', '==', uid), limit(100)));
  const months: MaliUserSnapshot['months'] = [];
  for (const mDoc of monthsSnap.docs) {
    const itemsSnap = await getDocs(
      query(collection(db, 'users', uid, 'months', mDoc.id, 'budgetItems'), where('ownerId', '==', uid), limit(300)),
    );
    months.push({
      month: stripTimestamps(mDoc.data() as MonthContainer),
      budgetItems: itemsSnap.docs.map((d) => stripTimestamps(d.data() as BudgetItem)),
    });
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    profile: userProfile
      ? {
          name: userProfile.name,
          currency: userProfile.currency,
          timezone: userProfile.timezone,
          reportFrequency: userProfile.reportFrequency,
          reportDay: userProfile.reportDay,
          notificationPrefs: userProfile.notificationPrefs,
          recurringTemplate: userProfile.recurringTemplate,
          onboardingDone: userProfile.onboardingDone,
        }
      : undefined,
    accounts: await fetchCol<Account>('accounts'),
    people: await fetchCol<Person>('people'),
    businesses: await fetchCol<Business>('businesses'),
    incomeStreams: await fetchCol<IncomeStream>('incomeStreams'),
    incomeSources: await fetchCol<IncomeSource>('incomeSources'),
    debts: await fetchCol<Debt>('debts'),
    transactions: await fetchCol<Transaction>('transactions'),
    transactionGroups: await fetchCol<TransactionGroup>('transactionGroups'),
    recurringTransactions: await fetchCol<RecurringTransaction>('recurringTransactions'),
    tasks: await fetchCol<Task>('tasks'),
    savingsGoals: await fetchCol<SavingsGoal>('savingsGoals'),
    expectedIncomeEvents: await fetchCol<ExpectedIncomeEvent>('expectedIncomeEvents'),
    months,
  };
}

export async function restoreUserDataFromSnapshot(
  uid: string,
  rawSnapshot: Record<string, unknown>,
): Promise<{ restoredCount: number }> {
  const snapshot = rawSnapshot as Partial<MaliUserSnapshot>;
  const pendingWrites: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];

  if (snapshot.profile) {
    await updateUserProfile(uid, {
      name: snapshot.profile.name,
      currency: snapshot.profile.currency,
      timezone: snapshot.profile.timezone,
      reportFrequency: snapshot.profile.reportFrequency,
      reportDay: snapshot.profile.reportDay,
      notificationPrefs: snapshot.profile.notificationPrefs,
      recurringTemplate: snapshot.profile.recurringTemplate,
      onboardingDone: true,
    });
  } else {
    await updateUserProfile(uid, { onboardingDone: true });
  }

  // Months must exist before budgetItems (parent existence check in firestore.rules)
  if (Array.isArray(snapshot.months)) {
    const monthWrites: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];
    for (const entry of snapshot.months) {
      if (!entry?.month?.id) continue;
      const parsedMonth = MonthContainerSchema.parse(
        stripUndefined({
          ...stripTimestamps(entry.month as unknown as Record<string, unknown>),
          ownerId: uid,
        }),
      );
      monthWrites.push({
        ref: doc(db, 'users', uid, 'months', parsedMonth.id),
        data: { ...parsedMonth, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
      });
    }
    for (let i = 0; i < monthWrites.length; i += 350) {
      const b = writeBatch(db);
      for (const w of monthWrites.slice(i, i + 350)) b.set(w.ref, w.data);
      await b.commit();
    }
    for (const entry of snapshot.months) {
      if (!entry?.month?.id || !Array.isArray(entry.budgetItems)) continue;
      for (const bi of entry.budgetItems) {
        const parsedBi = BudgetItemSchema.parse(
          stripUndefined({
            ...stripTimestamps(bi as unknown as Record<string, unknown>),
            ownerId: uid,
            month: entry.month.id,
          }),
        );
        pendingWrites.push({
          ref: doc(db, 'users', uid, 'months', entry.month.id, 'budgetItems', parsedBi.id),
          data: { ...parsedBi, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
        });
      }
    }
  }

  const queueParsed = <T extends { id: string }>(
    colName: string,
    items: unknown,
    parser: { parse: (v: unknown) => T },
  ) => {
    if (!Array.isArray(items)) return;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const parsed = parser.parse(
        stripUndefined({
          ...stripTimestamps(raw as Record<string, unknown>),
          ownerId: uid,
        }),
      );
      pendingWrites.push({
        ref: doc(db, 'users', uid, colName, parsed.id),
        data: { ...parsed, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
      });
    }
  };

  queueParsed('accounts', snapshot.accounts, AccountSchema);
  queueParsed('people', snapshot.people, PersonSchema);
  queueParsed('businesses', snapshot.businesses, BusinessSchema);
  queueParsed('incomeStreams', snapshot.incomeStreams, IncomeStreamSchema);
  queueParsed('incomeSources', snapshot.incomeSources, IncomeSourceSchema);
  queueParsed('debts', snapshot.debts, DebtSchema);
  queueParsed('transactions', snapshot.transactions, TransactionSchema);
  queueParsed('transactionGroups', snapshot.transactionGroups, TransactionGroupSchema);
  queueParsed('recurringTransactions', snapshot.recurringTransactions, RecurringTransactionSchema);
  queueParsed('tasks', snapshot.tasks, TaskSchema);
  queueParsed('savingsGoals', snapshot.savingsGoals, SavingsGoalSchema);
  queueParsed('expectedIncomeEvents', snapshot.expectedIncomeEvents, ExpectedIncomeEventSchema);

  for (let i = 0; i < pendingWrites.length; i += 350) {
    const batch = writeBatch(db);
    for (const item of pendingWrites.slice(i, i + 350)) {
      batch.set(item.ref, item.data);
    }
    await batch.commit();
  }

  return { restoredCount: pendingWrites.length };
}

