import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  doc,
  type DocumentData,
  getCountFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  type QueryDocumentSnapshot,
  startAfter,
  where,
} from 'firebase/firestore';
import type {
  Account,
  ActivityLog,
  AiAnalysisLog,
  BudgetItem,
  Business,
  Debt,
  ExpectedIncomeEvent,
  IncomeSource,
  IncomeStream,
  MonthContainer,
  NotificationItem,
  Person,
  RecurringTransaction,
  SavingsGoal,
  Task,
  Transaction,
  TransactionGroup,
  UserProfile,
} from '@shared/schemas';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  ensureUserProfile,
  syncDueAutoRecurringTransactions,
  syncDueIncomeEvents,
  syncDueRecurringReminders,
} from '../lib/maliData';
import { useBudgetStore } from '../store/budgetStore';
import { useUiStore } from '../store/uiStore';

export interface MaliUserData {
  authReady: boolean;
  user: User | null;
  profile: UserProfile | null;
  profileLoading: boolean;
  accounts: Account[];
  people: Person[];
  businesses: Business[];
  incomeStreams: IncomeStream[];
  incomeSources: IncomeSource[];
  activeMonthDoc: MonthContainer | null;
  budgetItems: BudgetItem[];
  debts: Debt[];
  transactions: Transaction[];
  hasMoreTransactions: boolean;
  loadingOlderTransactions: boolean;
  loadOlderTransactions: () => Promise<number>;
  transactionGroups: TransactionGroup[];
  recurringTransactions: RecurringTransaction[];
  tasks: Task[];
  savingsGoals: SavingsGoal[];
  expectedIncomeEvents: ExpectedIncomeEvent[];
  notifications: NotificationItem[];
  activityLogs: ActivityLog[];
  aiAnalyses: AiAnalysisLog[];
  referralCount: number;
}

export function useMaliUser(): MaliUserData {
  const activeMonth = useUiStore((s) => s.activeMonth);
  const capturedReferral = useUiStore((s) => s.capturedReferral);
  const setCapturedReferral = useUiStore((s) => s.setCapturedReferral);
  const syncBudgetSnapshot = useBudgetStore((s) => s.syncBudgetSnapshot);
  const resetBudgetStore = useBudgetStore((s) => s.resetBudgetStore);

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [incomeStreams, setIncomeStreams] = useState<IncomeStream[]>([]);
  const [incomeSources, setIncomeSources] = useState<IncomeSource[]>([]);
  const [activeMonthDoc, setActiveMonthDoc] = useState<MonthContainer | null>(null);
  const [budgetItems, setBudgetItems] = useState<BudgetItem[]>([]);
  const [debts, setDebts] = useState<Debt[]>([]);
  const [liveTransactions, setLiveTransactions] = useState<Transaction[]>([]);
  const [olderTransactions, setOlderTransactions] = useState<Transaction[]>([]);
  const [liveHasMore, setLiveHasMore] = useState(false);
  const [olderExhausted, setOlderExhausted] = useState(false);
  const [loadingOlderTransactions, setLoadingOlderTransactions] = useState(false);
  const lastLiveDocRef = useRef<QueryDocumentSnapshot<DocumentData> | null>(null);
  const lastOlderDocRef = useRef<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [transactionGroups, setTransactionGroups] = useState<TransactionGroup[]>([]);
  const [recurringTransactions, setRecurringTransactions] = useState<RecurringTransaction[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [savingsGoals, setSavingsGoals] = useState<SavingsGoal[]>([]);
  const [expectedIncomeEvents, setExpectedIncomeEvents] = useState<ExpectedIncomeEvent[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);
  const [aiAnalyses, setAiAnalyses] = useState<AiAnalysisLog[]>([]);
  const [referralCount, setReferralCount] = useState(0);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        setProfileLoading(true);
        try {
          await ensureUserProfile({
            uid: nextUser.uid,
            name: nextUser.displayName || 'Mali User',
            email: nextUser.email || '',
            referredBy: capturedReferral,
          });
          if (capturedReferral) setCapturedReferral(null);
        } finally {
          setProfileLoading(false);
        }
      } else {
        setProfile(null);
        setAccounts([]);
        setPeople([]);
        setBusinesses([]);
        setIncomeStreams([]);
        setIncomeSources([]);
        setActiveMonthDoc(null);
        setBudgetItems([]);
        setDebts([]);
        setLiveTransactions([]);
        setOlderTransactions([]);
        setLiveHasMore(false);
        setOlderExhausted(false);
        lastLiveDocRef.current = null;
        lastOlderDocRef.current = null;
        setTransactionGroups([]);
        setRecurringTransactions([]);
        setTasks([]);
        setSavingsGoals([]);
        setExpectedIncomeEvents([]);
        setNotifications([]);
        setActivityLogs([]);
        setAiAnalyses([]);
        setReferralCount(0);
        resetBudgetStore();
      }
    });
    return unsub;
  }, [capturedReferral, setCapturedReferral, resetBudgetStore]);

  const uid = user?.uid;

  useEffect(() => {
    if (!authReady || !uid) return;

    const unsubs: Array<() => void> = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'users', uid),
        (snap) => {
          if (snap.exists()) setProfile(snap.data() as UserProfile);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}`),
      ),
    );

    const watchCollection = <T,>(
      colName: string,
      setter: (items: T[]) => void,
      max = 200,
      extraOrder?: string,
    ) => {
      const path = `users/${uid}/${colName}`;
      const q = extraOrder
        ? query(collection(db, 'users', uid, colName), where('ownerId', '==', uid), orderBy(extraOrder, 'desc'), limit(max))
        : query(collection(db, 'users', uid, colName), where('ownerId', '==', uid), limit(max));
      unsubs.push(
        onSnapshot(
          q,
          (snap) => setter(snap.docs.map((d) => d.data() as T)),
          (err) => handleFirestoreError(err, OperationType.LIST, path),
        ),
      );
    };

    watchCollection<Account>('accounts', setAccounts, 30);
    watchCollection<Person>('people', setPeople, 150);
    watchCollection<Business>('businesses', setBusinesses, 50);
    watchCollection<IncomeStream>('incomeStreams', setIncomeStreams, 50);
    watchCollection<IncomeSource>('incomeSources', setIncomeSources, 100);
    watchCollection<Debt>('debts', setDebts, 150);
    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'users', uid, 'transactions'),
          where('ownerId', '==', uid),
          orderBy('date', 'desc'),
          limit(250),
        ),
        (snap) => {
          setLiveTransactions(snap.docs.map((d) => d.data() as Transaction));
          lastLiveDocRef.current = snap.docs[snap.docs.length - 1] ?? null;
          setLiveHasMore(snap.docs.length >= 250);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/transactions`),
      ),
    );
    watchCollection<TransactionGroup>('transactionGroups', setTransactionGroups, 100);
    watchCollection<RecurringTransaction>('recurringTransactions', setRecurringTransactions, 100);
    watchCollection<Task>('tasks', setTasks, 150);
    watchCollection<SavingsGoal>('savingsGoals', setSavingsGoals, 100);
    watchCollection<ExpectedIncomeEvent>('expectedIncomeEvents', setExpectedIncomeEvents, 50);
    watchCollection<NotificationItem>('notifications', setNotifications, 50);

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'activityLogs'), where('ownerId', '==', uid), limit(100)),
        (snap) => {
          const list = snap.docs.map((d) => d.data() as ActivityLog);
          const toMs = (ts: unknown) => {
            if (!ts) return 0;
            if (typeof ts === 'object' && ts !== null && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
              return (ts as { toMillis: () => number }).toMillis();
            }
            if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
              return Number((ts as { seconds: number }).seconds) * 1000;
            }
            return 0;
          };
          list.sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
          setActivityLogs(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/activityLogs`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'aiAnalyses'), where('ownerId', '==', uid), limit(60)),
        (snap) => {
          const list = snap.docs.map((d) => d.data() as AiAnalysisLog);
          const toMs = (ts: unknown) => {
            if (!ts) return 0;
            if (typeof ts === 'object' && ts !== null && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
              return (ts as { toMillis: () => number }).toMillis();
            }
            if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
              return Number((ts as { seconds: number }).seconds) * 1000;
            }
            return 0;
          };
          list.sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
          setAiAnalyses(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/aiAnalyses`),
      ),
    );

    return () => {
      unsubs.forEach((u) => u());
      setOlderTransactions([]);
      setLiveHasMore(false);
      setOlderExhausted(false);
      lastLiveDocRef.current = null;
      lastOlderDocRef.current = null;
    };
  }, [authReady, uid]);

  useEffect(() => {
    if (!authReady || !uid || !user?.emailVerified || !profile?.referralCode) return;
    let cancelled = false;
    getCountFromServer(
      query(
        collection(db, 'users', uid, 'referralEvents'),
        where('code', '==', profile.referralCode),
      ),
    )
      .then((snap) => {
        if (!cancelled) setReferralCount(snap.data().count);
      })
      .catch(() => {
        if (!cancelled) setReferralCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, uid, user?.emailVerified, profile?.referralCode]);

  const transactions = useMemo(() => {
    if (olderTransactions.length === 0) return liveTransactions;
    const seen = new Set(liveTransactions.map((t) => t.id));
    const merged = [...liveTransactions];
    for (const tx of olderTransactions) {
      if (!seen.has(tx.id)) {
        seen.add(tx.id);
        merged.push(tx);
      }
    }
    return merged.sort((a, b) => b.date.localeCompare(a.date));
  }, [liveTransactions, olderTransactions]);

  const hasMoreTransactions = olderTransactions.length > 0 ? !olderExhausted : liveHasMore;

  const loadOlderTransactions = useCallback(async (): Promise<number> => {
    if (!uid || loadingOlderTransactions || !hasMoreTransactions) return 0;
    const cursor = lastOlderDocRef.current ?? lastLiveDocRef.current;
    if (!cursor) {
      setOlderExhausted(true);
      return 0;
    }
    setLoadingOlderTransactions(true);
    try {
      const snap = await getDocs(
        query(
          collection(db, 'users', uid, 'transactions'),
          where('ownerId', '==', uid),
          orderBy('date', 'desc'),
          startAfter(cursor),
          limit(500),
        ),
      );
      const fetched = snap.docs.map((d) => d.data() as Transaction);
      if (snap.docs.length > 0) {
        lastOlderDocRef.current = snap.docs[snap.docs.length - 1];
      }
      if (snap.docs.length < 500) {
        setOlderExhausted(true);
      }
      if (fetched.length > 0) {
        setOlderTransactions((prev) => {
          const seen = new Set(prev.map((t) => t.id));
          const next = [...prev];
          for (const t of fetched) {
            if (!seen.has(t.id)) {
              seen.add(t.id);
              next.push(t);
            }
          }
          return next;
        });
      }
      return fetched.length;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, `users/${uid}/transactions`);
      return 0;
    } finally {
      setLoadingOlderTransactions(false);
    }
  }, [uid, loadingOlderTransactions, hasMoreTransactions]);

  // Active month container & budget items subscription
  useEffect(() => {
    if (!authReady || !uid || !activeMonth) return;
    const monthPath = `users/${uid}/months/${activeMonth}`;
    const unsubMonth = onSnapshot(
      doc(db, 'users', uid, 'months', activeMonth),
      (snap) => {
        setActiveMonthDoc(snap.exists() ? (snap.data() as MonthContainer) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, monthPath),
    );

    const path = `users/${uid}/months/${activeMonth}/budgetItems`;
    const q = query(
      collection(db, 'users', uid, 'months', activeMonth, 'budgetItems'),
      where('ownerId', '==', uid),
      limit(150),
    );
    const unsubItems = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as BudgetItem);
        list.sort((a, b) => a.sortOrder - b.sortOrder);
        setBudgetItems(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, path),
    );
    return () => {
      unsubMonth();
      unsubItems();
    };
  }, [authReady, uid, activeMonth]);

  // Keep budgetStore synchronized with active Firestore budget & recurring snapshots
  useEffect(() => {
    if (!uid) return;
    syncBudgetSnapshot({
      activeMonth,
      activeMonthDoc,
      budgetItems,
      recurringTransactions,
    });
  }, [uid, activeMonth, activeMonthDoc, budgetItems, recurringTransactions, syncBudgetSnapshot]);

  // Sync expected income events, due auto-posted recurring transactions, & recurring reminders
  useEffect(() => {
    if (!uid || !profile?.onboardingDone) return;
    if (incomeStreams.length > 0) {
      void syncDueIncomeEvents(uid, incomeStreams, expectedIncomeEvents);
    }
    if (recurringTransactions.length > 0) {
      void syncDueAutoRecurringTransactions(
        uid,
        recurringTransactions,
        debts,
        tasks,
        profile.currency,
      );
      void syncDueRecurringReminders(
        uid,
        recurringTransactions,
        notifications,
        profile.currency,
        { pushEnabled: profile.notificationPrefs?.pushEnabled },
      );
    }
  }, [
    uid,
    profile?.onboardingDone,
    profile?.currency,
    profile?.notificationPrefs?.pushEnabled,
    incomeStreams,
    expectedIncomeEvents.length,
    recurringTransactions,
    notifications.length,
  ]);

  return {
    authReady,
    user,
    profile,
    profileLoading,
    accounts,
    people,
    businesses,
    incomeStreams,
    incomeSources,
    activeMonthDoc,
    budgetItems,
    debts,
    transactions,
    hasMoreTransactions,
    loadingOlderTransactions,
    loadOlderTransactions,
    transactionGroups,
    recurringTransactions,
    tasks,
    savingsGoals,
    expectedIncomeEvents,
    notifications,
    activityLogs,
    aiAnalyses,
    referralCount,
  };
}
