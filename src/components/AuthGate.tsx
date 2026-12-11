import React, { useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import {
  ArrowRight,
  CheckCircle2,
  Layers,
  Moon,
  ShieldCheck,
  Sun,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { strings } from '@shared/i18n';
import { auth, googleProvider } from '../lib/firebase';
import { useUiStore } from '../store/uiStore';
import { Logo } from './Logo';

export const AuthGate: React.FC<{ referralCode?: string | null }> = ({ referralCode }) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);

  const cycleTheme = () => {
    const order = ['system', 'light', 'dark'] as const;
    setTheme(order[(order.indexOf(theme) + 1) % order.length]);
  };

  const handleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in could not be completed.';
      setError(msg.includes('popup-closed') ? 'Sign-in window was closed.' : msg);
    } finally {
      setLoading(false);
    }
  };

  const GoogleIcon = () => (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81z"
      />
    </svg>
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F8FA] dark:bg-[#0B0F14] text-slate-900 dark:text-slate-100">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-white/90 dark:bg-[#131922]/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-6xl mx-auto h-16 px-4 md:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single brand wordmark */}
          <a href="#top" className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <Logo size={30} />
            <span className="font-display text-lg font-bold tracking-tight">{strings.appName}</span>
          </a>

          {/* Zone 2: Clean single-line nav links */}
          <nav aria-label="Landing sections" className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a href="#ledger" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              Budgets & Debts
            </a>
            <a href="#tasks" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              Tasks & Spend
            </a>
            <a href="#reports" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              Reports & PWA
            </a>
          </nav>

          {/* Zone 3: Theme toggle + Primary action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={cycleTheme}
              aria-label={`Theme: ${theme}`}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {theme === 'dark' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={handleSignIn}
              disabled={loading}
              className="min-h-[42px] px-4 rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] disabled:opacity-60 text-white text-xs md:text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <GoogleIcon />
              <span>{loading ? 'Signing in...' : 'Sign in'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main id="top" className="flex-1">
        <section className="max-w-6xl mx-auto px-4 md:px-6 pt-10 pb-14 md:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left Proposition */}
            <div className="lg:col-span-7 flex flex-col justify-center">
              {referralCode && (
                <p className="mb-3 text-xs font-medium text-[#0D7A5F] dark:text-emerald-400">
                  Invited with code {referralCode}
                </p>
              )}

              <h1
                className="font-display font-bold tracking-tight text-slate-900 dark:text-slate-100 leading-[1.08]"
                style={{ fontSize: 'clamp(2.25rem, 4vw, 3.5rem)', textWrap: 'balance' }}
              >
                Know every franc, debt, and task before the day starts.
              </h1>

              <p className="mt-5 text-base md:text-lg text-slate-600 dark:text-slate-400 max-w-xl leading-relaxed">
                Mali replaces scattered notes and to-do lists with one calm ledger for your wallets,
                monthly budgets, payables, businesses, and cost-linked tasks.
              </p>

              {error && (
                <p role="alert" className="mt-4 text-xs text-red-600 dark:text-red-400">
                  {error}
                </p>
              )}

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={handleSignIn}
                  disabled={loading}
                  className="min-h-[48px] px-6 rounded-xl bg-[#0D7A5F] hover:bg-[#0A634D] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-3 transition-colors"
                >
                  <GoogleIcon />
                  {loading ? 'Signing in...' : strings.auth.signInWithGoogle}
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#0D7A5F] dark:text-emerald-400" />
                  Owner-only Firestore
                </span>
                <span aria-hidden="true">·</span>
                <span>Works offline as a PWA</span>
                <span aria-hidden="true">·</span>
                <span>Exact integer math</span>
              </div>
            </div>

            {/* Right Interactive Product Preview */}
            <div className="lg:col-span-5 flex flex-col justify-center">
              <div className="rounded-3xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6 space-y-5">
                <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">Total balance</div>
                    <div className="mt-1 font-money text-3xl font-bold text-slate-900 dark:text-slate-100">
                      350,000 RWF
                    </div>
                  </div>
                  <div className="w-10 h-10 rounded-xl bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <Wallet className="w-5 h-5" />
                  </div>
                </div>

                {/* Sample Budget Row */}
                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">Transport</span>
                    <span className="font-money font-semibold text-slate-700 dark:text-slate-300">29,000 left</span>
                  </div>
                  <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div className="h-full bg-[#0D7A5F]" style={{ width: '25%' }} />
                  </div>
                </div>

                {/* Sample Carry-over Debt Row */}
                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Mom <span className="text-xs font-normal text-amber-600 dark:text-amber-400">· Carried</span>
                    </div>
                    <div className="text-xs text-slate-500 font-money mt-0.5">
                      33k, paid 10k, <span className="text-red-600 dark:text-red-400 font-semibold">23k left</span>
                    </div>
                  </div>
                  <TrendingUp className="w-4 h-4 text-slate-400 shrink-0" />
                </div>

                {/* Sample Linked Task Row */}
                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        Attend Kigali Coffee Event
                      </div>
                      <div className="text-xs text-slate-500 flex items-center gap-1.5">
                        <Layers className="w-3 h-3" />
                        <span>4 grouped entries · Kigali Roast Co</span>
                      </div>
                    </div>
                  </div>
                  <span className="font-money text-xs font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                    21,500
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Bento */}
        <section id="ledger" className="max-w-6xl mx-auto px-4 md:px-6 pb-16">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-7 rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6">
              <div className="text-xs font-semibold text-[#0D7A5F] dark:text-emerald-400">01. Three-tap entry</div>
              <h2 className="mt-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
                Built for one-handed speed
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Enter an amount on the thumb keypad, tap Spent, Earned, Borrowed, or Transfer, and pick your
                budget item. Every save updates your wallet balance and remaining allowance atomically.
              </p>
            </div>

            <div className="md:col-span-5 rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6">
              <div className="text-xs font-semibold text-[#0D7A5F] dark:text-emerald-400">02. Debt & loan rules</div>
              <h2 className="mt-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
                Automatic carry-over
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Unpaid payables, receivables, and business loans roll into the next month automatically.
                New borrowings from the same person merge into their existing balance.
              </p>
            </div>

            <div id="tasks" className="md:col-span-5 rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6">
              <div className="text-xs font-semibold text-[#0D7A5F] dark:text-emerald-400">03. Tasks & groups</div>
              <h2 className="mt-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
                To-dos that know their cost
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Bundle multi-stop expenses into named groups and attach them when completing a task.
                Business-linked task spending counts toward your venture&apos;s net position.
              </p>
            </div>

            <div id="reports" className="md:col-span-7 rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6">
              <div className="text-xs font-semibold text-[#0D7A5F] dark:text-emerald-400">04. Payday prompts & email reports</div>
              <h2 className="mt-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
                Confirm expected income and receive Resend digests
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Track weekly, biweekly, or monthly income streams with instant Received, Partial, or
                Missed check-ins, plus weekly or monthly HTML reports sent straight to your inbox.
              </p>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131922]">
        <div className="max-w-6xl mx-auto px-4 md:px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Logo size={20} />
            <span className="font-medium text-slate-800 dark:text-slate-200">{strings.appName}</span>
            <span aria-hidden="true">·</span>
            <span>Private personal finance & tasks</span>
          </div>
          <button
            type="button"
            onClick={handleSignIn}
            disabled={loading}
            className="min-h-[40px] px-4 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold inline-flex items-center gap-2"
          >
            {strings.auth.signInWithGoogle}
          </button>
        </div>
      </footer>
    </div>
  );
};
