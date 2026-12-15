import React, { useState } from 'react';
import { ArrowRight, Check, Loader2, Plus, SkipForward, Sparkles, Trash2 } from 'lucide-react';
import { getDateKey, getMonthKey, parseDecimalInput } from '@shared/finance';
import {
  CURRENCY_META,
  type Account,
  type CurrencyCode,
  type IncomeFrequency,
  type UserProfile,
} from '@shared/schemas';
import {
  commitMonthBudgetDraft,
  createOrUpdateAccount,
  loadDemoData,
  makeId,
  saveBusiness,
  saveIncomeSource,
  saveIncomeStream,
  updateUserProfile,
} from '../lib/maliData';
import { useUiStore } from '../store/uiStore';
import { Logo } from './Logo';
import { PWAInstallButton } from './PWAInstallButton';

interface SetupWizardProps {
  uid: string;
  profile: UserProfile;
}

export const SetupWizard: React.FC<SetupWizardProps> = ({ uid, profile }) => {
  const pushToast = useUiStore((s) => s.pushToast);
  const [step, setStep] = useState(0);
  const [wizardAction, setWizardAction] = useState<'demo' | 'skip' | 'finish' | null>(null);

  const [currency, setCurrency] = useState<CurrencyCode>(profile.currency || 'RWF');
  const [accountsDraft, setAccountsDraft] = useState<Array<{ name: string; type: Account['type']; balance: string }>>([
    { name: 'Mobile Money', type: 'mobile_money', balance: '' },
    { name: 'Cash', type: 'cash', balance: '' },
  ]);

  const [bizDraft, setBizDraft] = useState<Array<{ name: string; note: string }>>([]);
  const [newBizName, setNewBizName] = useState('');

  const [streamsDraft, setStreamsDraft] = useState<
    Array<{ name: string; expected: string; frequency: IncomeFrequency; sourceName: string }>
  >([{ name: 'Salary', expected: '300000', frequency: 'monthly', sourceName: 'Main employer' }]);

  const [necessitiesDraft, setNecessitiesDraft] = useState(
    profile.recurringTemplate.length > 0
      ? profile.recurringTemplate.map((t) => ({ title: t.title, planned: String(t.plannedAmount) }))
      : [
          { title: 'Rent', planned: '50000' },
          { title: 'Food', planned: '45000' },
          { title: 'Transport', planned: '30000' },
          { title: 'Internet', planned: '9000' },
        ],
  );

  const steps = ['Currency', 'Money now', 'Businesses', 'Income', 'Necessities', 'Ready'];

  const handleLoadDemo = async () => {
    if (wizardAction) return;
    setWizardAction('demo');
    try {
      await loadDemoData(uid);
      pushToast({ message: 'Demo workspace loaded', tone: 'success' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not load demo data',
        tone: 'error',
      });
    } finally {
      setWizardAction(null);
    }
  };

  const handleSkipSetup = async () => {
    if (wizardAction) return;
    setWizardAction('skip');
    try {
      await updateUserProfile(uid, {
        currency,
        onboardingDone: true,
      });
      pushToast({ message: 'Setup skipped — configure wallets or budgets anytime', tone: 'neutral' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not skip setup',
        tone: 'error',
      });
    } finally {
      setWizardAction(null);
    }
  };

  const handleFinish = async () => {
    if (wizardAction) return;
    setWizardAction('finish');
    try {
      const validAccounts = accountsDraft.filter((a) => a.name.trim());
      if (validAccounts.length === 0) {
        await createOrUpdateAccount(uid, { name: 'Cash', type: 'cash', currency, openingBalance: 0 });
      } else {
        for (const a of validAccounts) {
          await createOrUpdateAccount(uid, {
            name: a.name.trim(),
            type: a.type,
            currency,
            openingBalance: parseDecimalInput(a.balance, { allowNegative: true }),
          });
        }
      }

      for (const b of bizDraft) {
        if (b.name.trim()) {
          await saveBusiness(uid, { name: b.name.trim(), note: b.note.trim() || undefined });
        }
      }

      const today = getDateKey();
      for (const s of streamsDraft) {
        if (s.name.trim()) {
          const created = await saveIncomeStream(uid, {
            name: s.name.trim(),
            expectedAmount: parseDecimalInput(s.expected),
            frequency: s.frequency,
            nextDueDate: today,
          });
          if (s.sourceName.trim()) {
            await saveIncomeSource(uid, {
              streamId: created.id,
              name: s.sourceName.trim(),
              expectedAmount: parseDecimalInput(s.expected),
            });
          }
        }
      }

      const template = necessitiesDraft
        .filter((n) => n.title.trim())
        .map((n) => ({
          title: n.title.trim().slice(0, 80),
          category: 'necessities' as const,
          plannedAmount: parseDecimalInput(n.planned),
        }));

      const currentMonth = getMonthKey();
      await commitMonthBudgetDraft(
        uid,
        currentMonth,
        template.map((t, idx) => ({
          id: makeId('bi'),
          ownerId: uid,
          month: currentMonth,
          category: 'necessities',
          title: t.title,
          plannedAmount: t.plannedAmount,
          spentAmount: 0,
          status: 'planned',
          sortOrder: idx,
        })),
      );

      await updateUserProfile(uid, {
        currency,
        recurringTemplate: template,
        onboardingDone: true,
      });
      pushToast({ message: 'Mali is ready', tone: 'success' });
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : 'Could not complete setup',
        tone: 'error',
      });
    } finally {
      setWizardAction(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] dark:bg-[#0B0F14] px-4 pt-8 pb-[calc(2.5rem+env(safe-area-inset-bottom,0px))] flex items-center justify-center">
      <div className="w-full max-w-lg rounded-3xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6 md:p-8">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Logo size={32} />
            <span className="font-display font-bold text-lg text-slate-900 dark:text-slate-100">Setup</span>
          </div>
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
            {step + 1} / {steps.length} · {steps[step]}
          </span>
        </div>

        {/* Thin progress bar */}
        <div className="mt-4 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
          <div
            className="h-full bg-[#0D7A5F] transition-all duration-200"
            style={{ width: `${Math.round(((step + 1) / steps.length) * 100)}%` }}
          />
        </div>

        <div className="mt-6 min-h-[280px]">
          {step === 0 && (
            <div>
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Pick your currency</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Numbers are stored cleanly without rounding errors.
              </p>
              <div className="mt-4 grid grid-cols-2 gap-2.5">
                {(Object.keys(CURRENCY_META) as CurrencyCode[]).map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setCurrency(code)}
                    className={`min-h-[52px] rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                      currency === code
                        ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="font-semibold text-sm">{code}</div>
                    <div className="text-xs opacity-75 truncate">{CURRENCY_META[code].label}</div>
                  </button>
                ))}
              </div>
              <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={wizardAction !== null}
                  onClick={() => void handleLoadDemo()}
                  className="min-h-[44px] px-3 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {wizardAction === 'demo' ? (
                    <Loader2 className="w-4 h-4 text-[#0D7A5F] animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4 text-[#0D7A5F]" />
                  )}
                  {wizardAction === 'demo' ? 'Loading demo...' : 'Load demo data'}
                </button>
                <button
                  type="button"
                  disabled={wizardAction !== null}
                  onClick={() => void handleSkipSetup()}
                  className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50 inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {wizardAction === 'skip' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <SkipForward className="w-4 h-4 text-slate-400" />
                  )}
                  {wizardAction === 'skip' ? 'Skipping...' : 'Skip setup for now'}
                </button>
              </div>
            </div>
          )}

          {step === 1 && (
            <div>
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Where is your money now?</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Opening balances start your ledger from today.
              </p>
              <div className="mt-4 space-y-3">
                {accountsDraft.map((acc, i) => (
                  <div key={i} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      value={acc.name}
                      onChange={(e) => {
                        const copy = [...accountsDraft];
                        copy[i].name = e.target.value;
                        setAccountsDraft(copy);
                      }}
                      placeholder="Wallet name"
                      className="col-span-5 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
                    />
                    <select
                      value={acc.type}
                      onChange={(e) => {
                        const copy = [...accountsDraft];
                        copy[i].type = e.target.value as Account['type'];
                        setAccountsDraft(copy);
                      }}
                      className="col-span-3 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
                    >
                      <option value="mobile_money">MoMo</option>
                      <option value="bank">Bank</option>
                      <option value="cash">Cash</option>
                      <option value="other">Other</option>
                    </select>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      value={acc.balance}
                      onChange={(e) => {
                        const copy = [...accountsDraft];
                        copy[i].balance = e.target.value;
                        setAccountsDraft(copy);
                      }}
                      placeholder="0"
                      className="col-span-3 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money text-right"
                    />
                    <button
                      type="button"
                      aria-label="Remove account"
                      onClick={() => setAccountsDraft(accountsDraft.filter((_, idx) => idx !== i))}
                      className="col-span-1 min-h-[44px] flex items-center justify-center text-slate-400 hover:text-red-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setAccountsDraft([...accountsDraft, { name: '', type: 'bank', balance: '' }])}
                  className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-medium text-[#0D7A5F] dark:text-emerald-400"
                >
                  <Plus className="w-4 h-4" /> Add wallet
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div>
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Any businesses?</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Optional. Track money invested, loans taken, and linked tasks.
              </p>
              <div className="mt-4 flex gap-2">
                <input
                  type="text"
                  value={newBizName}
                  onChange={(e) => setNewBizName(e.target.value)}
                  placeholder="Business name"
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newBizName.trim()) return;
                    setBizDraft([...bizDraft, { name: newBizName.trim(), note: '' }]);
                    setNewBizName('');
                  }}
                  className="min-h-[44px] px-4 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-medium"
                >
                  Add
                </button>
              </div>
              <div className="mt-4 space-y-2">
                {bizDraft.map((b, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5"
                  >
                    <span className="text-sm font-medium">{b.name}</span>
                    <button
                      type="button"
                      onClick={() => setBizDraft(bizDraft.filter((_, idx) => idx !== i))}
                      className="text-slate-400 hover:text-red-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === 3 && (
            <div>
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Income streams</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Used to remind you when paydays arrive.{currency !== 'RWF' ? ' Planned stream budgets are saved in RWF and converted on display.' : ''}
              </p>
              <div className="mt-4 space-y-3">
                {streamsDraft.map((s, i) => (
                  <div key={i} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={s.name}
                        onChange={(e) => {
                          const c = [...streamsDraft];
                          c[i].name = e.target.value;
                          setStreamsDraft(c);
                        }}
                        placeholder="Stream (e.g. Salary)"
                        className="min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
                      />
                      <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="0.01"
                        value={s.expected}
                        onChange={(e) => {
                          const c = [...streamsDraft];
                          c[i].expected = e.target.value;
                          setStreamsDraft(c);
                        }}
                        placeholder="Expected"
                        className="min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money text-right"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={s.frequency}
                        onChange={(e) => {
                          const c = [...streamsDraft];
                          c[i].frequency = e.target.value as IncomeFrequency;
                          setStreamsDraft(c);
                        }}
                        className="min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2 text-xs"
                      >
                        <option value="weekly">Weekly</option>
                        <option value="biweekly">Every 2 weeks</option>
                        <option value="monthly">Monthly</option>
                        <option value="yearly">Yearly</option>
                        <option value="one_off">One-off</option>
                      </select>
                      <input
                        type="text"
                        value={s.sourceName}
                        onChange={(e) => {
                          const c = [...streamsDraft];
                          c[i].sourceName = e.target.value;
                          setStreamsDraft(c);
                        }}
                        placeholder="Source (e.g. Company A)"
                        className="min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
                      />
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setStreamsDraft([
                      ...streamsDraft,
                      { name: '', expected: '', frequency: 'monthly', sourceName: '' },
                    ])
                  }
                  className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-medium text-[#0D7A5F] dark:text-emerald-400"
                >
                  <Plus className="w-4 h-4" /> Add stream
                </button>
              </div>
            </div>
          )}

          {step === 4 && (
            <div>
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Monthly necessities</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Pre-filled essentials. Adjust amounts or add your own.{currency !== 'RWF' ? ' Monthly plan figures are stored in RWF.' : ''}
              </p>
              <div className="mt-4 space-y-2 max-h-[260px] overflow-y-auto pr-1">
                {necessitiesDraft.map((n, i) => (
                  <div key={i} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      value={n.title}
                      onChange={(e) => {
                        const c = [...necessitiesDraft];
                        c[i].title = e.target.value;
                        setNecessitiesDraft(c);
                      }}
                      placeholder="Item"
                      className="col-span-7 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
                    />
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      value={n.planned}
                      onChange={(e) => {
                        const c = [...necessitiesDraft];
                        c[i].planned = e.target.value;
                        setNecessitiesDraft(c);
                      }}
                      placeholder="0"
                      className="col-span-4 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm font-money text-right"
                    />
                    <button
                      type="button"
                      onClick={() => setNecessitiesDraft(necessitiesDraft.filter((_, idx) => idx !== i))}
                      className="col-span-1 min-h-[44px] flex items-center justify-center text-slate-400 hover:text-red-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setNecessitiesDraft([...necessitiesDraft, { title: '', planned: '' }])}
                className="mt-2 min-h-[44px] inline-flex items-center gap-1.5 text-sm font-medium text-[#0D7A5F] dark:text-emerald-400"
              >
                <Plus className="w-4 h-4" /> Add item
              </button>
            </div>
          )}

          {step === 5 && (
            <div>
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Ready to start</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Install Mali on your home screen for one-handed offline entry.
              </p>
              <div className="mt-6 space-y-3">
                <PWAInstallButton />
              </div>
            </div>
          )}
        </div>

        {step > 0 && (
          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={wizardAction !== null}
              onClick={() => void handleLoadDemo()}
              className="min-h-[40px] px-3 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50 inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
            >
              {wizardAction === 'demo' ? (
                <Loader2 className="w-3.5 h-3.5 text-[#0D7A5F] animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-[#0D7A5F]" />
              )}
              {wizardAction === 'demo' ? 'Loading...' : 'Load demo data'}
            </button>
            <button
              type="button"
              disabled={wizardAction !== null}
              onClick={() => void handleSkipSetup()}
              className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
            >
              {wizardAction === 'skip' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <SkipForward className="w-3.5 h-3.5" />
              )}
              {wizardAction === 'skip' ? 'Skipping...' : 'Skip all for now'}
            </button>
          </div>
        )}

        <div className="mt-4 flex items-center gap-2 pt-4 pb-1 border-t border-slate-100 dark:border-slate-800">
          {step > 0 && (
            <button
              type="button"
              disabled={wizardAction !== null}
              onClick={() => setStep(step - 1)}
              className="flex-1 min-h-[46px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              Back
            </button>
          )}
          {step > 0 && step < 5 && (
            <button
              type="button"
              disabled={wizardAction !== null}
              onClick={() => setStep(step + 1)}
              className="flex-1 min-h-[46px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 disabled:opacity-50"
            >
              Skip step
            </button>
          )}
          {step < 5 ? (
            <button
              type="button"
              disabled={wizardAction !== null}
              onClick={() => setStep(step + 1)}
              className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              Next
              <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              disabled={wizardAction !== null}
              onClick={() => void handleFinish()}
              className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              {wizardAction === 'finish' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              {wizardAction === 'finish' ? 'Generating...' : 'Generate month'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
