import { computeCategoryLimitProgress, formatMoney, getMonthKey } from '@shared/finance';
import type { BudgetItem, Debt, IncomeStream, Transaction, UserProfile } from '@shared/schemas';
import { auth } from './firebase';

export function buildWorkerReportPayload(params: {
  profile: UserProfile | null;
  transactions: Transaction[];
  budgetItems: BudgetItem[];
  incomeStreams: IncomeStream[];
  debts: Debt[];
  month?: string;
}) {
  const month = params.month || getMonthKey();
  const currency = params.profile?.currency || 'RWF';
  const monthTxs = params.transactions.filter((t) => t.month === month);

  const earned = monthTxs
    .filter((t) => t.type === 'income' || (t.type === 'business_draw' && t.businessDrawKind === 'income'))
    .reduce((a, t) => a + t.amount, 0);
  const spent = monthTxs
    .filter((t) => t.type === 'expense' || t.type === 'business_investment')
    .reduce((a, t) => a + t.amount, 0);
  const net = earned - spent;

  const overBudgetItems = params.budgetItems
    .filter((b) => b.month === month)
    .map((b) => ({
      title: b.title,
      overBy: computeCategoryLimitProgress(b.spentAmount, b.plannedAmount).overBy,
    }))
    .filter((b) => b.overBy > 0)
    .slice(0, 10)
    .map((b) => ({ title: b.title, overBy: formatMoney(b.overBy, currency, { withSymbol: true }) }));

  const missedIncome = params.incomeStreams
    .filter((s) => s.active)
    .map((s) => {
      const actual = monthTxs
        .filter((t) => t.type === 'income' && t.incomeStreamId === s.id)
        .reduce((a, t) => a + t.amount, 0);
      return { streamName: s.name, shortfall: Math.max(0, s.expectedAmount - actual) };
    })
    .filter((i) => i.shortfall > 0)
    .slice(0, 10)
    .map((i) => ({ streamName: i.streamName, expected: formatMoney(i.shortfall, currency, { withSymbol: true }) }));

  const outstandingDebts = params.debts
    .filter((d) => d.status === 'open' && d.direction === 'iOwe' && d.remainingBalance > 0)
    .slice(0, 10)
    .map((d) => ({ personName: d.personName, remaining: formatMoney(d.remainingBalance, currency, { withSymbol: true }) }));

  return {
    month,
    name: params.profile?.name,
    currency,
    earned: formatMoney(earned, currency, { withSymbol: true }),
    spent: formatMoney(spent, currency, { withSymbol: true }),
    net: formatMoney(net, currency, { withSymbol: true, signed: true }),
    overBudgetItems,
    missedIncome,
    outstandingDebts,
  };
}

export async function syncReportScheduleWithWorker(params: {
  frequency: 'off' | 'weekly' | 'monthly';
  profile: UserProfile | null;
  transactions: Transaction[];
  budgetItems: BudgetItem[];
  incomeStreams: IncomeStream[];
  debts: Debt[];
}): Promise<boolean> {
  const workerUrl = import.meta.env.VITE_WORKER_URL;
  if (!workerUrl) return false;
  const token = await auth.currentUser?.getIdToken().catch(() => null);
  if (!token) return false;

  const res = await fetch(`${workerUrl.replace(/\/$/, '')}/api/reports/schedule`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      frequency: params.frequency,
      report: params.frequency === 'off' ? undefined : buildWorkerReportPayload(params),
    }),
  });
  return res.ok;
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export async function registerPushSubscriptionWithWorker(subJson: PushSubscriptionJSON): Promise<boolean> {
  const workerUrl = import.meta.env.VITE_WORKER_URL;
  if (!workerUrl || !subJson.endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) return false;
  const token = await auth.currentUser?.getIdToken().catch(() => null);
  if (!token) return false;

  const res = await fetch(`${workerUrl.replace(/\/$/, '')}/api/push/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      endpoint: subJson.endpoint,
      expirationTime: subJson.expirationTime ?? null,
      keys: {
        p256dh: subJson.keys.p256dh,
        auth: subJson.keys.auth,
      },
    }),
  });
  return res.ok;
}
