import React, { useEffect, useState } from 'react';
import { Globe, Loader2, RefreshCw } from 'lucide-react';
import { sanitizeDecimalInput } from '@shared/finance';
import { CURRENCY_META, type CurrencyCode } from '@shared/schemas';
import { type FxRatesSnapshot } from '../lib/fxRates';
import { BottomSheet } from './BottomSheet';

const ALL_CURRENCIES: CurrencyCode[] = ['RWF', 'USD', 'EUR', 'KES', 'UGX', 'GBP'];

interface FxRatesSheetProps {
  open: boolean;
  onClose: () => void;
  baseCurrency: CurrencyCode;
  activeCurrencies: CurrencyCode[];
  snapshot: FxRatesSnapshot;
  loading: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onSetCustomRate: (code: CurrencyCode, rate: number | null) => void;
}

export const FxRatesSheet: React.FC<FxRatesSheetProps> = ({
  open,
  onClose,
  baseCurrency,
  activeCurrencies,
  snapshot,
  loading,
  error,
  onRefresh,
  onSetCustomRate,
}) => {
  const foreignCurrencies = ALL_CURRENCIES.filter(
    (c) => c !== baseCurrency && (activeCurrencies.includes(c) || snapshot.rates[c]),
  );
  const displayList = foreignCurrencies.length > 0
    ? foreignCurrencies
    : ALL_CURRENCIES.filter((c) => c !== baseCurrency);

  const [drafts, setDrafts] = useState<Partial<Record<CurrencyCode, string>>>({});

  useEffect(() => {
    if (!open) return;
    const next: Partial<Record<CurrencyCode, string>> = {};
    for (const c of displayList) {
      const r = snapshot.rates[c];
      next[c] = r ? String(r) : '';
    }
    setDrafts(next);
  }, [open, snapshot.rates, baseCurrency]);

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={`Exchange rates (${baseCurrency})`}
      footer={
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void onRefresh()}
            className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            {loading ? 'Refreshing...' : 'Refresh live FX'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium"
          >
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Globe className="w-3.5 h-3.5 text-[#0D7A5F]" />
            Real-time central bank rates via Frankfurter
          </span>
          {snapshot.rateDate && (
            <span className="font-money text-[11px]">{snapshot.rateDate}</span>
          )}
        </div>

        {error && (
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            {error} — you can enter custom rates below anytime.
          </div>
        )}

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {displayList.map((code) => {
            const meta = CURRENCY_META[code];
            const src = snapshot.sources[code];
            const draftVal = drafts[code] ?? '';
            return (
              <div key={code} className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    1 {code} → {baseCurrency}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {meta.label}
                    {src === 'live' ? ' · Live FX' : src === 'custom' ? ' · Custom override' : ' · Not set'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label={`Exchange rate for ${code} to ${baseCurrency}`}
                    value={draftVal}
                    onChange={(e) => {
                      const clean = sanitizeDecimalInput(e.target.value, { maxIntDigits: 8 });
                      setDrafts((prev) => ({ ...prev, [code]: clean }));
                      const parsed = Number(clean);
                      if (clean && Number.isFinite(parsed) && parsed > 0) {
                        onSetCustomRate(code, parsed);
                      } else if (!clean) {
                        onSetCustomRate(code, null);
                      }
                    }}
                    placeholder="Rate"
                    className="w-28 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-right text-xs font-money"
                  />
                  {src === 'custom' && (
                    <button
                      type="button"
                      onClick={() => {
                        onSetCustomRate(code, null);
                        void onRefresh();
                      }}
                      className="text-[11px] font-medium text-[#0D7A5F] dark:text-emerald-400 hover:underline px-1"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </BottomSheet>
  );
};
