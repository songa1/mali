import {
  computeTransactionChargesSummary,
  isChargeTransaction,
  shiftMonth,
  truncateTo2Decimals,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type {
  BudgetCategory,
  BudgetItem,
  CategoryLimits,
  CurrencyCode,
  Debt,
  Transaction,
} from '@shared/schemas';
import { auth } from './firebase';
import { saveAiAnalysisLog } from './maliData';

export interface AiHabitInsight {
  title: string;
  detail: string;
  tone: 'good' | 'warn' | 'tip';
}

export interface AiBudgetAdjustment {
  id?: string;
  targetType: 'budget_item' | 'category_limit' | 'general';
  targetId?: string;
  category?: BudgetCategory;
  title: string;
  currentAmount?: number;
  suggestedAmount?: number;
  reason: string;
}

export interface AiInsightsResult {
  analysisId?: string;
  currency?: CurrencyCode;
  headline: string;
  summary: string;
  habits: AiHabitInsight[];
  adjustments: AiBudgetAdjustment[];
  generatedAt: string;
}

export interface AiInsightsPayload {
  month: string;
  currency: CurrencyCode;
  earned: number;
  spent: number;
  totalCharges: number;
  chargesCount: number;
  savingsRatePct: number;
  openIOwe: number;
  openTheyOwe: number;
  categoryBreakdown: Array<{
    category: string;
    label: string;
    spent: number;
    cap?: number;
  }>;
  budgetItems: Array<{
    id: string;
    title: string;
    category: BudgetCategory;
    plannedAmount: number;
    actualAmount: number;
  }>;
  monthlyTrend: Array<{
    month: string;
    earned: number;
    spent: number;
    charges: number;
  }>;
}

export function buildAiInsightsPayload(params: {
  month: string;
  currency: CurrencyCode;
  transactions: Transaction[];
  budgetItems: BudgetItem[];
  categoryLimits?: CategoryLimits;
  debts: Debt[];
}): AiInsightsPayload {
  const { month, currency, transactions, budgetItems, categoryLimits, debts } = params;
  const monthTxs = transactions.filter((t) => t.month === month);

  const earned = truncateTo2Decimals(
    monthTxs
      .filter((t) => t.type === 'income' || (t.type === 'business_draw' && t.businessDrawKind === 'income'))
      .reduce((acc, t) => acc + t.amount, 0),
  );

  const spent = truncateTo2Decimals(
    monthTxs
      .filter((t) => t.type === 'expense' || t.type === 'business_investment')
      .reduce((acc, t) => acc + t.amount, 0),
  );

  const chargesSummary = computeTransactionChargesSummary(monthTxs, transactions);
  const savingsRatePct =
    earned > 0 ? truncateTo2Decimals(((earned - spent) / earned) * 100) : spent > 0 ? -100 : 0;

  const openIOwe = truncateTo2Decimals(
    debts
      .filter((d) => d.direction === 'iOwe' && d.status === 'open')
      .reduce((acc, d) => acc + d.remainingBalance, 0),
  );
  const openTheyOwe = truncateTo2Decimals(
    debts
      .filter((d) => d.direction === 'theyOwe' && d.status === 'open')
      .reduce((acc, d) => acc + d.remainingBalance, 0),
  );

  const catSpendMap = new Map<string, number>();
  for (const tx of monthTxs) {
    if (tx.type !== 'expense' && tx.type !== 'business_investment') continue;
    const bi = budgetItems.find((b) => b.id === tx.budgetItemId);
    const key = isChargeTransaction(tx)
      ? 'charges'
      : bi
        ? bi.category
        : tx.type === 'business_investment'
          ? 'investments'
          : 'other';
    catSpendMap.set(key, truncateTo2Decimals((catSpendMap.get(key) ?? 0) + tx.amount));
  }

  const labelForCategory = (cat: string): string => {
    if (cat === 'charges') return 'Item charges';
    if (cat === 'other') return 'Unbudgeted spending';
    return strings.budget.categories[cat as BudgetCategory] || cat;
  };

  const categoryBreakdown = Array.from(catSpendMap.entries())
    .map(([category, catSpent]) => ({
      category,
      label: labelForCategory(category),
      spent: truncateTo2Decimals(catSpent),
      ...(categoryLimits && category in categoryLimits
        ? { cap: truncateTo2Decimals(categoryLimits[category as BudgetCategory] ?? 0) }
        : {}),
    }))
    .slice(0, 12);

  const itemsSnapshot = budgetItems.slice(0, 25).map((b) => ({
    id: b.id,
    title: b.title.slice(0, 100),
    category: b.category,
    plannedAmount: truncateTo2Decimals(b.plannedAmount),
    actualAmount: truncateTo2Decimals(b.spentAmount),
  }));

  const monthlyTrend = [-2, -1, 0].map((offset) => {
    const m = shiftMonth(month, offset);
    const mTxs = transactions.filter((t) => t.month === m);
    const mEarned = truncateTo2Decimals(
      mTxs
        .filter((t) => t.type === 'income' || (t.type === 'business_draw' && t.businessDrawKind === 'income'))
        .reduce((acc, t) => acc + t.amount, 0),
    );
    const mSpent = truncateTo2Decimals(
      mTxs
        .filter((t) => t.type === 'expense' || t.type === 'business_investment')
        .reduce((acc, t) => acc + t.amount, 0),
    );
    const mCharges = truncateTo2Decimals(
      mTxs
        .filter((t) => isChargeTransaction(t))
        .reduce((acc, t) => acc + t.amount, 0),
    );
    return { month: m, earned: mEarned, spent: mSpent, charges: mCharges };
  });

  return {
    month,
    currency,
    earned,
    spent,
    totalCharges: truncateTo2Decimals(chargesSummary.totalCharged),
    chargesCount: chargesSummary.count,
    savingsRatePct,
    openIOwe,
    openTheyOwe,
    categoryBreakdown,
    budgetItems: itemsSnapshot,
    monthlyTrend,
  };
}

function getCacheKey(uid: string, payload: AiInsightsPayload): string {
  const plannedSum = payload.budgetItems.reduce((a, b) => a + b.plannedAmount, 0);
  const fp = `${payload.month}_${payload.currency}_${payload.earned}_${payload.spent}_${payload.totalCharges}_${plannedSum}_${payload.budgetItems.length}`;
  return `mali_ai_insights_${uid}_${fp}`;
}

export function getCachedAiInsights(
  uid: string,
  payload: AiInsightsPayload,
): AiInsightsResult | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(getCacheKey(uid, payload));
    return raw ? (JSON.parse(raw) as AiInsightsResult) : null;
  } catch {
    return null;
  }
}

export async function fetchAiInsights(
  uid: string,
  payload: AiInsightsPayload,
  options?: { forceRefresh?: boolean; source?: 'budget' | 'reports' },
): Promise<AiInsightsResult> {
  if (!options?.forceRefresh) {
    const cached = getCachedAiInsights(uid, payload);
    if (cached) return cached;
  }

  const token = await auth.currentUser?.getIdToken();
  if (!token) {
    throw new Error('Sign in required to analyze spending.');
  }

  const postInsights = async (url: string) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const textSnippet = (await res.text().catch(() => '')).slice(0, 140).trim();
      throw new Error(textSnippet ? `AI service returned ${res.status}: ${textSnippet}` : `AI service returned ${res.status}`);
    }
    const body = (await res.json()) as AiInsightsResult & { error?: string };
    if (!res.ok) {
      throw new Error(body.error || `Request failed (${res.status})`);
    }
    return body;
  };

  let result: AiInsightsResult;
  try {
    result = await postInsights('/api/ai/insights');
  } catch (primaryErr) {
    const workerUrl = import.meta.env.VITE_WORKER_URL;
    if (workerUrl) {
      result = await postInsights(`${workerUrl.replace(/\/$/, '')}/api/ai/insights`);
    } else {
      throw primaryErr;
    }
  }

  const normalizedAdjustments = (result.adjustments ?? []).slice(0, 6).map((adj, idx) => ({
    ...adj,
    id: adj.id || `adj_${idx}`,
  }));
  let finalResult: AiInsightsResult = {
    ...result,
    currency: payload.currency,
    adjustments: normalizedAdjustments,
  };

  try {
    const saved = await saveAiAnalysisLog(uid, {
      month: payload.month,
      currency: payload.currency,
      source: options?.source ?? 'budget',
      headline: finalResult.headline,
      summary: finalResult.summary,
      habits: finalResult.habits ?? [],
      adjustments: normalizedAdjustments,
      snapshot: {
        earned: payload.earned,
        spent: payload.spent,
        totalCharges: payload.totalCharges,
        savingsRatePct: payload.savingsRatePct,
      },
    });
    finalResult = {
      ...finalResult,
      analysisId: saved.id,
      adjustments: saved.adjustments,
    };
  } catch {
    // Keep live AI result usable even if Firestore log write fails temporarily
  }

  if (typeof window !== 'undefined') {
    try {
      sessionStorage.setItem(getCacheKey(uid, payload), JSON.stringify(finalResult));
    } catch {
      // Ignore storage quota issues
    }
  }
  return finalResult;
}
