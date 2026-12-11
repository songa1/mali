import React, { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, TrendingDown, TrendingUp } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import { computeBusinessPosition, formatMoney, formatMonthLabel } from '@shared/finance';
import { strings } from '@shared/i18n';
import { useMaliUser } from '../hooks/useMaliUser';
import { useUiStore } from '../store/uiStore';

export const BusinessDetailPage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const { id } = useParams<{ id: string }>();
  const { profile, businesses, transactions, debts, tasks } = data;
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const currency = profile?.currency || 'RWF';

  const biz = businesses.find((b) => b.id === id);

  const pos = useMemo(
    () => (id ? computeBusinessPosition(id, transactions, debts) : null),
    [id, transactions, debts],
  );

  const bizTxs = useMemo(() => transactions.filter((t) => t.businessId === id), [transactions, id]);
  const bizTasks = useMemo(
    () => tasks.filter((t) => t.associationType === 'business' && t.associationId === id),
    [tasks, id],
  );

  const timeline = useMemo(() => {
    const months = Array.from(new Set(bizTxs.map((t) => t.month))).sort();
    return months.map((m) => {
      const mTxs = bizTxs.filter((t) => t.month === m);
      const invested = mTxs
        .filter((t) => t.type === 'business_investment' || t.type === 'expense')
        .reduce((a, t) => a + t.amount, 0);
      const returned = mTxs.filter((t) => t.type === 'business_draw').reduce((a, t) => a + t.amount, 0);
      return { month: formatMonthLabel(m), invested, returned };
    });
  }, [bizTxs]);

  if (!biz || !pos) {
    return (
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
        <p className="text-sm text-slate-500">Business not found.</p>
        <Link to="/me" className="mt-3 inline-block text-sm font-medium text-[#0D7A5F]">
          Back to settings
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link to="/" className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800">
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">{biz.name}</h1>
            {biz.note && <p className="text-xs text-slate-500">{biz.note}</p>}
          </div>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => openAddSheet({ type: 'business_investment', businessId: biz.id })}
            className="min-h-[40px] px-3.5 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
          >
            Invest
          </button>
          <button
            type="button"
            onClick={() => openAddSheet({ type: 'business_draw', businessId: biz.id })}
            className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
          >
            Draw
          </button>
        </div>
      </div>

      {/* Profit Indicator + 4 Metrics */}
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-500">Am I in profit?</span>
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
              pos.inProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
            }`}
          >
            {pos.inProfit ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
            {pos.inProfit ? 'In profit' : 'Recovering investment'}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <div className="text-xs text-slate-500">Invested</div>
            <div className="font-money text-lg font-bold">{formatMoney(pos.invested, currency, { compact: true })}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Taken out</div>
            <div className="font-money text-lg font-bold">{formatMoney(pos.totalTakenOut, currency, { compact: true })}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Outstanding loan</div>
            <div className="font-money text-lg font-bold text-amber-600">{formatMoney(pos.outstandingLoan, currency, { compact: true })}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Net position</div>
            <div className={`font-money text-lg font-bold ${pos.netPosition >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
              {formatMoney(pos.netPosition, currency, { compact: true, signed: true })}
            </div>
          </div>
        </div>
      </div>

      {timeline.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Invested vs taken out</h2>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={timeline}>
                <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v) => formatMoney(Number(v ?? 0), currency)} />
                <Bar dataKey="invested" fill="#64748B" radius={[4, 4, 0, 0]} />
                <Bar dataKey="returned" fill="#0D7A5F" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Linked tasks</h2>
          {bizTasks.length === 0 ? (
            <p className="text-xs text-slate-400">No tasks linked.</p>
          ) : (
            <div className="space-y-2">
              {bizTasks.map((t) => (
                <div key={t.id} className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className={`w-3.5 h-3.5 ${t.status === 'done' ? 'text-emerald-600' : 'text-slate-400'}`} />
                    {t.title}
                  </span>
                  <span className="font-money font-semibold">{formatMoney(t.totalSpent, currency)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Transactions</h2>
          {bizTxs.length === 0 ? (
            <p className="text-xs text-slate-400">No entries yet.</p>
          ) : (
            <div className="space-y-2">
              {bizTxs.slice(0, 15).map((tx) => (
                <div key={tx.id} className="flex items-center justify-between text-xs">
                  <span className="text-slate-600 dark:text-slate-400">
                    {tx.date} · {tx.note || strings.add.types[tx.type]}
                  </span>
                  <span className="font-money font-semibold">{formatMoney(tx.amount, currency)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
