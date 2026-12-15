import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Archive, ArchiveRestore, ArrowLeft, CheckCircle2, Loader2, Pencil, Phone, Trash2 } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import { computePersonPosition, formatMoney, formatMonthLabel, getDateKey, truncateTo2Decimals } from '@shared/finance';
import { strings } from '@shared/i18n';
import type { CurrencyCode } from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { useMaliUser } from '../hooks/useMaliUser';
import { useDisplayFx } from '../lib/fxRates';
import { archivePerson, deletePerson, savePerson, updateDebtMeta } from '../lib/maliData';
import { useUiStore } from '../store/uiStore';

export const PersonDetailPage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, profile, people, accounts, transactions, debts, tasks } = data;
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const pushToast = useUiStore((s) => s.pushToast);
  const currency = (profile?.currency || 'RWF') as CurrencyCode;
  const displayFx = useDisplayFx(currency, accounts, transactions);

  const person = people.find((p) => p.id === id);

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editNote, setEditNote] = useState('');
  const [busyAction, setBusyAction] = useState<'save' | 'archive' | 'delete' | null>(null);
  const [busyDebtId, setBusyDebtId] = useState<string | null>(null);

  const displayTxs = useMemo(
    () => transactions.map((tx) => displayFx.convertTx(tx)),
    [transactions, displayFx],
  );
  const displayDebts = useMemo(
    () =>
      debts.map((d) => ({
        ...d,
        principalTotal: displayFx.convertValue(d.principalTotal, 'RWF'),
        paidTotal: displayFx.convertValue(d.paidTotal, 'RWF'),
        remainingBalance: displayFx.convertValue(d.remainingBalance, 'RWF'),
      })),
    [debts, displayFx],
  );

  const pos = useMemo(
    () => (id ? computePersonPosition(id, displayTxs, displayDebts) : null),
    [id, displayTxs, displayDebts],
  );

  const personTxs = useMemo(
    () => transactions.filter((t) => t.personId === id),
    [transactions, id],
  );

  const displayPersonTxs = useMemo(
    () => displayTxs.filter((t) => t.personId === id),
    [displayTxs, id],
  );

  const personDebts = useMemo(
    () => debts.filter((d) => d.personId === id),
    [debts, id],
  );

  const personTasks = useMemo(
    () => tasks.filter((t) => t.associationType === 'person' && t.associationId === id),
    [tasks, id],
  );

  const timeline = useMemo(() => {
    const months = Array.from(new Set(displayPersonTxs.map((t) => t.month))).sort();
    return months.map((m) => {
      const mTxs = displayPersonTxs.filter((t) => t.month === m);
      const borrowed = truncateTo2Decimals(
        mTxs
          .filter((t) => t.type === 'debt_borrowed')
          .reduce((a, t) => a + t.amount, 0),
      );
      const lent = truncateTo2Decimals(
        mTxs.filter((t) => t.type === 'lent').reduce((a, t) => a + t.amount, 0),
      );
      return { month: formatMonthLabel(m), borrowed, lent };
    });
  }, [displayPersonTxs]);

  if (!person || !pos) {
    return (
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
        <p className="text-sm text-slate-500">Person not found.</p>
        <Link to="/me" className="mt-3 inline-block text-sm font-medium text-[#0D7A5F]">
          Back to settings
        </Link>
      </div>
    );
  }

  const today = getDateKey();
  const in3Days = (() => {
    const dt = new Date();
    dt.setDate(dt.getDate() + 3);
    return getDateKey(dt);
  })();
  const refCount = personTxs.length + personDebts.length + personTasks.length;

  const openEdit = () => {
    setEditName(person.name);
    setEditPhone(person.phone || '');
    setEditNote(person.note || '');
    setEditOpen(true);
  };

  const handleSavePerson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !editName.trim() || busyAction) return;
    setBusyAction('save');
    try {
      await savePerson(user.uid, {
        id: person.id,
        name: editName.trim(),
        phone: editPhone.trim() || undefined,
        note: editNote.trim() || undefined,
      });
      setEditName('');
      setEditPhone('');
      setEditNote('');
      setEditOpen(false);
      pushToast({ message: 'Person updated', tone: 'success' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleArchive = async () => {
    if (!user || busyAction) return;
    setBusyAction('archive');
    try {
      const next = !person.archived;
      await archivePerson(user.uid, person.id, next);
      setEditOpen(false);
      pushToast({ message: next ? 'Person archived' : 'Person restored', tone: next ? 'neutral' : 'success' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeletePerson = async () => {
    if (!user || busyAction) return;
    setBusyAction('delete');
    try {
      await deletePerson(user.uid, person.id);
      setEditOpen(false);
      pushToast({ message: 'Person deleted (logged)', tone: 'neutral' });
      navigate('/me');
    } finally {
      setBusyAction(null);
    }
  };

  const openIOweDebt = personDebts.find((d) => d.direction === 'iOwe' && d.status === 'open');
  const openTheyOweDebt = personDebts.find((d) => d.direction === 'theyOwe' && d.status === 'open');

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Link
            to="/me"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate">
                {person.name}
              </h1>
              {person.archived && (
                <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  Archived
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
              {person.phone && (
                <span className="inline-flex items-center gap-1">
                  <Phone className="w-3 h-3" />
                  {person.phone}
                </span>
              )}
              {person.note && <span>{person.note}</span>}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={openEdit}
          className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <Pencil className="w-3.5 h-3.5" />
          Edit
        </button>
      </div>

      {/* Evenly arranged quick actions */}
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => openAddSheet({ type: 'debt_borrowed', personId: person.id })}
          className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-semibold text-slate-800 dark:text-slate-100"
        >
          Borrowed
        </button>
        <button
          type="button"
          onClick={() => openAddSheet({ type: 'lent', personId: person.id })}
          className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] text-xs font-semibold text-slate-800 dark:text-slate-100"
        >
          Lent
        </button>
        <button
          type="button"
          onClick={() =>
            openAddSheet({
              type: openIOweDebt && (!openTheyOweDebt || pos.iOwe >= pos.theyOwe) ? 'debt_payment' : 'lent_repayment',
              personId: person.id,
            })
          }
          className="min-h-[42px] px-3 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
        >
          {openIOweDebt && (!openTheyOweDebt || pos.iOwe >= pos.theyOwe) ? 'Pay debt' : 'Repaid'}
        </button>
      </div>

      {/* 4-Metric Position Card */}
      <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-500">Current position</span>
          <span
            className={`text-xs font-semibold ${
              pos.netPosition > 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : pos.netPosition < 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-500'
            }`}
          >
            {pos.netPosition > 0
              ? 'Owes you net'
              : pos.netPosition < 0
                ? 'You owe net'
                : 'Settled'}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <div className="text-xs text-slate-500">I owe</div>
            <div className={`font-money text-lg font-bold ${pos.iOwe > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-400'}`}>
              {pos.iOwe > 0 ? formatMoney(-pos.iOwe, currency, { compact: true, signed: true }) : formatMoney(0, currency)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Owed to me</div>
            <div className={`font-money text-lg font-bold ${pos.theyOwe > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
              {pos.theyOwe > 0 ? formatMoney(pos.theyOwe, currency, { compact: true, signed: true }) : formatMoney(0, currency)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Net balance</div>
            <div
              className={`font-money text-lg font-bold ${
                pos.netPosition > 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : pos.netPosition < 0
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              {formatMoney(pos.netPosition, currency, { compact: true, signed: pos.netPosition !== 0 })}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Entries</div>
            <div className="font-money text-lg font-bold text-slate-900 dark:text-slate-100">{pos.txCount}</div>
          </div>
        </div>
      </div>

      {/* Monthly Borrowed vs Lent Chart */}
      {timeline.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Borrowed vs lent</h2>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={timeline}>
                <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v) => formatMoney(Number(v ?? 0), currency)} />
                <Bar dataKey="borrowed" name="Borrowed" fill="#DC2626" radius={[4, 4, 0, 0]} />
                <Bar dataKey="lent" name="Lent" fill="#0D7A5F" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {/* Debts / Receivables Ledger */}
      {personDebts.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h2 className="text-sm font-semibold">Open &amp; settled balances</h2>
          <div className="space-y-2.5">
            {personDebts.map((d) => {
              const pct = d.principalTotal > 0 ? Math.min(100, truncateTo2Decimals((d.paidTotal / d.principalTotal) * 100)) : 100;
              const isOverdue = d.status === 'open' && Boolean(d.dueDate && d.dueDate < today);
              const isDueSoon = d.status === 'open' && !isOverdue && Boolean(d.dueDate && d.dueDate <= in3Days);
              return (
                <div key={d.id} className="rounded-xl border border-slate-100 dark:border-slate-800 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {d.direction === 'iOwe' ? 'I owe' : 'Owed to me'} · {d.status}
                      </span>
                      {d.dueDate && d.status === 'open' && (
                        <span
                          className={`text-[11px] font-medium ${
                            isOverdue
                              ? 'text-red-600 dark:text-red-400'
                              : isDueSoon
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-500'
                          }`}
                        >
                          {isOverdue ? `Overdue (${d.dueDate})` : `Due ${d.dueDate}`}
                        </span>
                      )}
                    </div>
                    <span
                      className={`font-money font-bold ${
                        d.remainingBalance === 0
                          ? 'text-slate-400'
                          : d.direction === 'iOwe'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {d.remainingBalance === 0
                        ? 'Settled'
                        : displayFx.format(
                            d.direction === 'iOwe' ? -d.remainingBalance : d.remainingBalance,
                            'RWF',
                            { signed: true },
                          )}
                    </span>
                  </div>
                  <div className="text-[11px] font-money text-slate-500">
                    Total {displayFx.format(d.principalTotal, 'RWF', { compact: true })} · Paid{' '}
                    {displayFx.format(d.paidTotal, 'RWF', { compact: true })}
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div className="h-full bg-[#0D7A5F]" style={{ width: `${pct}%` }} />
                  </div>
                  {d.status === 'open' && user && (
                    <div className="pt-1 flex items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
                        <span>Due</span>
                        <input
                          type="date"
                          disabled={busyDebtId === d.id}
                          value={d.dueDate || ''}
                          onChange={async (e) => {
                            if (busyDebtId === d.id) return;
                            setBusyDebtId(d.id);
                            try {
                              await updateDebtMeta(user.uid, d, { dueDate: e.target.value || null });
                              pushToast({ message: e.target.value ? 'Due date updated' : 'Due date cleared', tone: 'neutral' });
                            } finally {
                              setBusyDebtId(null);
                            }
                          }}
                          className="min-h-[32px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 text-xs text-slate-700 dark:text-slate-200 disabled:opacity-50"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={busyDebtId === d.id}
                        onClick={async () => {
                          if (busyDebtId === d.id) return;
                          setBusyDebtId(d.id);
                          try {
                            await updateDebtMeta(user.uid, d, {
                              settleNow: true,
                              actionLabel: d.direction === 'iOwe' ? 'Settled' : 'Written off',
                            });
                            pushToast({
                              message: d.direction === 'iOwe' ? 'Marked settled' : 'Marked written off',
                              tone: 'success',
                            });
                          } finally {
                            setBusyDebtId(null);
                          }
                        }}
                        className="min-h-[32px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5"
                      >
                        {busyDebtId === d.id && <Loader2 className="w-3 h-3 animate-spin" />}
                        {busyDebtId === d.id
                          ? 'Updating...'
                          : d.direction === 'iOwe'
                            ? 'Settle'
                            : 'Write off'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Linked Tasks & Clickable Transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Linked tasks</h2>
          {personTasks.length === 0 ? (
            <p className="text-xs text-slate-400">No tasks linked.</p>
          ) : (
            <div className="space-y-2">
              {personTasks.map((t) => (
                <div key={t.id} className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className={`w-3.5 h-3.5 ${t.status === 'done' ? 'text-emerald-600' : 'text-slate-400'}`} />
                    {t.title}
                  </span>
                  <span className="font-money font-semibold">{displayFx.format(t.totalSpent, 'RWF')}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-5">
          <h2 className="text-sm font-semibold mb-3">Transactions</h2>
          {personTxs.length === 0 ? (
            <p className="text-xs text-slate-400">No entries yet.</p>
          ) : (
            <div className="space-y-1">
              {personTxs.slice(0, 20).map((tx) => {
                const accName = accounts.find((a) => a.id === tx.accountId)?.name;
                const txCur = displayFx.getTxCurrency(tx);
                const isDebtInflow = tx.type === 'debt_borrowed';
                const isEarned = tx.type === 'lent_repayment';
                const signedAmt =
                  tx.type === 'debt_borrowed' || tx.type === 'lent_repayment' ? tx.amount : -tx.amount;
                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => openEditTransaction(tx)}
                    className="w-full text-left flex items-center justify-between gap-2 py-2 px-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40 text-xs transition-colors"
                  >
                    <span className="text-slate-600 dark:text-slate-400 truncate">
                      {tx.date} · {tx.note || strings.add.types[tx.type]}
                      {accName ? ` · ${accName}` : ''}
                    </span>
                    <div className="text-right shrink-0">
                      <span
                        className={`font-money font-semibold block ${
                          isDebtInflow
                            ? 'text-amber-700 dark:text-amber-400'
                            : isEarned
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : tx.type === 'debt_payment'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {displayFx.format(signedAmt, txCur, { signed: true })}
                      </span>
                      {txCur !== currency && (
                        <span className="font-money text-[10px] text-slate-400 block">
                          {formatMoney(tx.amount, txCur, { withSymbol: true })}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Edit Person Sheet */}
      <BottomSheet
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Edit person"
        footer={
          <div className="flex items-center gap-2">
            {refCount === 0 && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleDeletePerson()}
                aria-label="Delete person"
                className="min-h-[46px] min-w-[46px] shrink-0 flex items-center justify-center rounded-xl border border-red-200 dark:border-red-900 text-red-600 disabled:opacity-50"
              >
                {busyAction === 'delete' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              </button>
            )}
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleToggleArchive()}
              className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {busyAction === 'archive' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : person.archived ? (
                <ArchiveRestore className="w-4 h-4" />
              ) : (
                <Archive className="w-4 h-4" />
              )}
              {busyAction === 'archive'
                ? person.archived
                  ? 'Restoring...'
                  : 'Archiving...'
                : person.archived
                  ? 'Restore'
                  : 'Archive'}
            </button>
            <button
              type="submit"
              form="edit-person-form"
              disabled={busyAction !== null || !editName.trim()}
              className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {busyAction === 'save' && <Loader2 className="w-4 h-4 animate-spin" />}
              {busyAction === 'save' ? 'Saving...' : 'Save'}
            </button>
          </div>
        }
      >
        <form id="edit-person-form" onSubmit={handleSavePerson} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Name</label>
            <input
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Phone (optional)</label>
            <input
              type="text"
              value={editPhone}
              onChange={(e) => setEditPhone(e.target.value)}
              placeholder="+250..."
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Note (optional)</label>
            <textarea
              rows={2}
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="Relationship, notes..."
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent p-3 text-sm"
            />
          </div>
          {refCount > 0 && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Linked to {refCount} {refCount === 1 ? 'record' : 'records'}. Archive hides them from active pickers while keeping history.
            </p>
          )}
        </form>
      </BottomSheet>
    </div>
  );
};
