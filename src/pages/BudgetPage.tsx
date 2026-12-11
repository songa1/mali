import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarPlus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Plus,
  Trash2,
} from 'lucide-react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import {
  buildNextMonthBudgetDraft,
  computeBudgetProgress,
  formatMoney,
  formatMonthLabel,
  shiftMonth,
} from '@shared/finance';
import { strings } from '@shared/i18n';
import type { BudgetCategory, BudgetItem, Debt } from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { useMaliUser } from '../hooks/useMaliUser';
import { db } from '../lib/firebase';
import { commitMonthBudgetDraft, deleteBudgetItem, saveBudgetItem } from '../lib/maliData';
import { useUiStore } from '../store/uiStore';

type TabKey = BudgetCategory | 'income';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'necessities', label: strings.budget.categories.necessities },
  { key: 'debts', label: strings.budget.categories.debts },
  { key: 'receivables', label: strings.budget.categories.receivables },
  { key: 'purchases', label: strings.budget.categories.purchases },
  { key: 'investments', label: strings.budget.categories.investments },
  { key: 'savings', label: strings.budget.categories.savings },
  { key: 'income', label: strings.budget.categories.income },
];

export const BudgetPage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const { user, profile, budgetItems, debts, transactions, incomeStreams, incomeSources, businesses } = data;
  const activeMonth = useUiStore((s) => s.activeMonth);
  const setActiveMonth = useUiStore((s) => s.setActiveMonth);
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const pushToast = useUiStore((s) => s.pushToast);

  const currency = profile?.currency || 'RWF';
  const [tab, setTab] = useState<TabKey>('necessities');
  const [selectedItem, setSelectedItem] = useState<BudgetItem | null>(null);
  const [expandedDebtId, setExpandedDebtId] = useState<string | null>(null);

  const [newItemOpen, setNewItemOpen] = useState(false);
  const [itemTitle, setItemTitle] = useState('');
  const [itemPlanned, setItemPlanned] = useState('');
  const [itemBizId, setItemBizId] = useState('');

  const [copySheetOpen, setCopySheetOpen] = useState(false);
  const [copyDraft, setCopyDraft] = useState<Array<Omit<BudgetItem, 'createdAt' | 'updatedAt'>>>([]);
  const [copying, setCopying] = useState(false);

  const filteredItems = useMemo(
    () => budgetItems.filter((b) => b.category === tab),
    [budgetItems, tab],
  );

  const openStartMonth = async () => {
    if (!user) return;
    const prevMonth = shiftMonth(activeMonth, -1);
    const prevSnap = await getDocs(
      query(
        collection(db, 'users', user.uid, 'months', prevMonth, 'budgetItems'),
        where('ownerId', '==', user.uid),
        limit(100),
      ),
    );
    const prevItems = prevSnap.docs.map((d) => d.data() as BudgetItem);
    const draft = buildNextMonthBudgetDraft({
      ownerId: user.uid,
      fromMonth: prevMonth,
      toMonth: activeMonth,
      previousItems: prevItems,
      openDebts: debts.filter((d) => d.status === 'open' && d.remainingBalance > 0),
      recurringTemplate: profile?.recurringTemplate,
    });
    setCopyDraft(draft);
    setCopySheetOpen(true);
  };

  const handleConfirmNewMonth = async () => {
    if (!user) return;
    setCopying(true);
    try {
      await commitMonthBudgetDraft(user.uid, activeMonth, copyDraft);
      setCopySheetOpen(false);
      pushToast({ message: `Created budget for ${formatMonthLabel(activeMonth)}`, tone: 'success' });
    } finally {
      setCopying(false);
    }
  };

  const handleCreateBudgetItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || tab === 'income' || !itemTitle.trim()) return;
    await saveBudgetItem(user.uid, {
      month: activeMonth,
      category: tab,
      title: itemTitle.trim(),
      plannedAmount: Math.max(0, parseInt(itemPlanned || '0', 10) || 0),
      businessId: tab === 'investments' && itemBizId ? itemBizId : undefined,
      sortOrder: budgetItems.length,
    });
    setItemTitle('');
    setItemPlanned('');
    setNewItemOpen(false);
    pushToast({ message: 'Budget item saved', tone: 'success' });
  };

  const renderDebtSection = (direction: 'iOwe' | 'theyOwe') => {
    const list = debts.filter((d) => d.direction === direction);
    if (list.length === 0) {
      return (
        <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {direction === 'iOwe' ? 'No debts recorded.' : 'Nobody owes you yet.'}
          </p>
          <button
            type="button"
            onClick={() => openAddSheet({ type: direction === 'iOwe' ? 'debt_borrowed' : 'lent' })}
            className="mt-3 min-h-[44px] px-5 rounded-xl bg-[#0D7A5F] text-white text-sm font-medium"
          >
            {direction === 'iOwe' ? 'Record borrowing' : 'Record loan given'}
          </button>
        </div>
      );
    }

    return (
      <div className="space-y-3">
        {list.map((d: Debt) => {
          const expanded = expandedDebtId === d.id;
          const history = transactions.filter((t) => t.debtId === d.id);
          const pct = d.principalTotal > 0 ? Math.min(100, Math.round((d.paidTotal / d.principalTotal) * 100)) : 100;

          return (
            <div
              key={d.id}
              className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setExpandedDebtId(expanded ? null : d.id)}
                  className="text-left flex-1 min-w-0"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
                      {d.personName}
                    </span>
                    {d.carriedFromMonth && (
                      <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        · {strings.budget.carried} ({d.carriedFromMonth})
                      </span>
                    )}
                    {expanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                  </div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-money">
                    {formatMoney(d.principalTotal, currency, { compact: true })}, paid{' '}
                    {formatMoney(d.paidTotal, currency, { compact: true })},{' '}
                    <strong className={d.remainingBalance > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600'}>
                      {formatMoney(d.remainingBalance, currency, { compact: true })} left
                    </strong>
                  </div>
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  {d.status === 'open' && (
                    <button
                      type="button"
                      onClick={() =>
                        openAddSheet({
                          type: direction === 'iOwe' ? 'debt_payment' : 'lent_repayment',
                          personId: d.personId,
                          businessId: d.businessId,
                        })
                      }
                      className="min-h-[36px] px-3 rounded-lg bg-[#0D7A5F] text-white text-xs font-medium"
                    >
                      {direction === 'iOwe' ? 'Pay' : 'Repaid'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      openAddSheet({
                        type: direction === 'iOwe' ? 'debt_borrowed' : 'lent',
                        personId: d.personId,
                      })
                    }
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
                  >
                    +More
                  </button>
                </div>
              </div>

              <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div className="h-full bg-[#0D7A5F]" style={{ width: `${pct}%` }} />
              </div>

              {expanded && (
                <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  {history.length === 0 ? (
                    <div className="text-xs text-slate-400">No recorded transactions yet.</div>
                  ) : (
                    history.map((h) => (
                      <div key={h.id} className="flex items-center justify-between text-xs">
                        <span className="text-slate-500">
                          {h.date} · {strings.add.types[h.type]}
                        </span>
                        <span className="font-money font-medium text-slate-800 dark:text-slate-200">
                          {formatMoney(h.amount, currency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderIncomeTab = () => {
    const monthIncomes = transactions.filter((t) => t.month === activeMonth && t.type === 'income');
    return (
      <div className="space-y-3">
        {incomeStreams.length === 0 ? (
          <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
            <p className="text-sm text-slate-500">No income streams configured.</p>
          </div>
        ) : (
          incomeStreams.map((stream) => {
            const actual = monthIncomes
              .filter((t) => t.incomeStreamId === stream.id)
              .reduce((acc, t) => acc + t.amount, 0);
            const diff = actual - stream.expectedAmount;
            const pct =
              stream.expectedAmount > 0 ? Math.min(100, Math.round((actual / stream.expectedAmount) * 100)) : 0;
            const sources = incomeSources.filter((s) => s.streamId === stream.id);

            return (
              <div
                key={stream.id}
                className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{stream.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-money mt-0.5">
                      {formatMoney(actual, currency)} of {formatMoney(stream.expectedAmount, currency)}
                    </div>
                  </div>
                  <div
                    className={`text-xs font-money font-semibold ${
                      diff >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {diff >= 0
                      ? `+${formatMoney(diff, currency)}`
                      : `${formatMoney(Math.abs(diff), currency)} short`}
                  </div>
                </div>
                <div className="mt-2.5 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} />
                </div>
                {sources.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                    {sources.map((src) => {
                      const srcActual = monthIncomes
                        .filter((t) => t.incomeSourceId === src.id)
                        .reduce((acc, t) => acc + t.amount, 0);
                      return (
                        <div key={src.id} className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                          <span>{src.name}</span>
                          <span className="font-money">{formatMoney(srcActual, currency)}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Month Switcher & Start Month */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 rounded-xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-1">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => setActiveMonth(shiftMonth(activeMonth, -1))}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="px-3 text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
            {formatMonthLabel(activeMonth)}
          </span>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => setActiveMonth(shiftMonth(activeMonth, 1))}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void openStartMonth()}
            className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <CalendarPlus className="w-4 h-4 text-[#0D7A5F]" />
            {strings.budget.startNewMonth}
          </button>
          {tab !== 'income' && (
            <button
              type="button"
              onClick={() => setNewItemOpen(true)}
              className="min-h-[42px] px-3.5 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {strings.budget.addItem}
            </button>
          )}
        </div>
      </div>

      {/* Category Segmented Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`min-h-[40px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              tab === t.key
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Content by Tab */}
      {tab === 'debts' ? (
        renderDebtSection('iOwe')
      ) : tab === 'receivables' ? (
        renderDebtSection('theyOwe')
      ) : tab === 'income' ? (
        renderIncomeTab()
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            No items in {strings.budget.categories[tab]} for {formatMonthLabel(activeMonth)}.
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setNewItemOpen(true)}
              className="min-h-[44px] px-4 rounded-xl bg-[#0D7A5F] text-white text-sm font-medium"
            >
              {strings.budget.addItem}
            </button>
            <button
              type="button"
              onClick={() => void openStartMonth()}
              className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium"
            >
              Copy previous
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {filteredItems.map((item) => {
            const prog = computeBudgetProgress(item.plannedAmount, item.spentAmount, item.status === 'carried');
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedItem(item)}
                className="w-full text-left p-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {item.title}
                  </span>
                  <div className="text-right shrink-0">
                    {prog.overBy > 0 ? (
                      <span className="inline-flex items-center gap-1 text-xs font-money font-semibold text-red-600 dark:text-red-400">
                        <AlertCircle className="w-3.5 h-3.5" />
                        {formatMoney(prog.overBy, currency)} {strings.budget.over}
                      </span>
                    ) : (
                      <span className="text-xs font-money font-semibold text-slate-700 dark:text-slate-300">
                        {formatMoney(prog.remaining, currency)} {strings.budget.left}
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <div className="flex-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full ${prog.overBy > 0 ? 'bg-red-600' : 'bg-[#0D7A5F]'}`}
                      style={{ width: `${prog.pct}%` }}
                    />
                  </div>
                  <span className="text-[11px] font-money text-slate-500 dark:text-slate-400 shrink-0">
                    {formatMoney(item.spentAmount, currency, { compact: true })} /{' '}
                    {formatMoney(item.plannedAmount, currency, { compact: true })}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Item Detail Sheet */}
      <BottomSheet
        open={!!selectedItem}
        onClose={() => setSelectedItem(null)}
        title={selectedItem?.title || ''}
        footer={
          selectedItem && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!user) return;
                  await deleteBudgetItem(user.uid, selectedItem.month, selectedItem.id);
                  setSelectedItem(null);
                  pushToast({ message: 'Budget item deleted', tone: 'neutral' });
                }}
                aria-label="Delete item"
                className="min-h-[46px] min-w-[46px] flex items-center justify-center rounded-xl border border-red-200 dark:border-red-900 text-red-600"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const bi = selectedItem;
                  setSelectedItem(null);
                  openAddSheet({
                    type: bi.category === 'investments' ? 'business_investment' : 'expense',
                    budgetItemId: bi.id,
                    businessId: bi.businessId,
                  });
                }}
                className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold"
              >
                Add spend
              </button>
            </div>
          )
        }
      >
        {selectedItem && (
          <div className="space-y-3">
            <div className="flex justify-between text-sm">
              <span className="text-slate-500">Planned</span>
              <span className="font-money font-semibold">{formatMoney(selectedItem.plannedAmount, currency, { withSymbol: true })}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-slate-500">Spent</span>
              <span className="font-money font-semibold">{formatMoney(selectedItem.spentAmount, currency, { withSymbol: true })}</span>
            </div>
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="text-xs font-medium text-slate-500">Transactions</div>
              {transactions
                .filter((t) => t.budgetItemId === selectedItem.id && t.month === selectedItem.month)
                .map((t) => (
                  <div key={t.id} className="flex items-center justify-between text-xs py-1">
                    <span className="text-slate-600 dark:text-slate-300">
                      {t.date} · {t.note || strings.add.types[t.type]}
                    </span>
                    <span className="font-money font-semibold">{formatMoney(t.amount, currency)}</span>
                  </div>
                ))}
            </div>
          </div>
        )}
      </BottomSheet>

      {/* Add Budget Item Sheet */}
      <BottomSheet open={newItemOpen} onClose={() => setNewItemOpen(false)} title="Add budget item">
        <form onSubmit={handleCreateBudgetItem} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Title</label>
            <input
              type="text"
              required
              value={itemTitle}
              onChange={(e) => setItemTitle(e.target.value)}
              placeholder="e.g. Transport"
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Planned amount ({currency})</label>
            <input
              type="number"
              inputMode="numeric"
              required
              value={itemPlanned}
              onChange={(e) => setItemPlanned(e.target.value)}
              placeholder="30000"
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money"
            />
          </div>
          {tab === 'investments' && businesses.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Business</label>
              <select
                value={itemBizId}
                onChange={(e) => setItemBizId(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-3 text-sm"
              >
                <option value="">Select business</option>
                {businesses.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <button
            type="submit"
            className="w-full min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold"
          >
            Save item
          </button>
        </form>
      </BottomSheet>

      {/* Start New Month Preview Sheet */}
      <BottomSheet
        open={copySheetOpen}
        onClose={() => setCopySheetOpen(false)}
        title={`Start ${formatMonthLabel(activeMonth)}`}
        footer={
          <button
            type="button"
            disabled={copying}
            onClick={handleConfirmNewMonth}
            className="w-full min-h-[48px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold"
          >
            {copying ? 'Creating...' : `Confirm ${copyDraft.length} items`}
          </button>
        }
      >
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
          Copies recurring items and carries unpaid debts automatically. Adjust amounts before confirming.
        </p>
        <div className="space-y-2 max-h-72 overflow-y-auto">
          {copyDraft.map((item, idx) => (
            <div key={item.id} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-7 text-xs">
                <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{item.title}</div>
                <div className="text-[11px] text-slate-400">
                  {item.category}
                  {item.status === 'carried' ? ' · carried' : ''}
                </div>
              </div>
              <input
                type="number"
                inputMode="numeric"
                value={item.plannedAmount}
                onChange={(e) => {
                  const next = [...copyDraft];
                  next[idx] = { ...next[idx], plannedAmount: Math.max(0, parseInt(e.target.value || '0', 10) || 0) };
                  setCopyDraft(next);
                }}
                className="col-span-4 min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 text-xs font-money text-right"
              />
              <button
                type="button"
                onClick={() => setCopyDraft(copyDraft.filter((_, i) => i !== idx))}
                className="col-span-1 min-h-[38px] flex items-center justify-center text-slate-400 hover:text-red-500"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </BottomSheet>
    </div>
  );
};
