import { useCallback, useEffect, useState } from 'react';
import type { CurrencyCode } from '@shared/schemas';

const ALL_CURRENCIES: CurrencyCode[] = ['RWF', 'USD', 'EUR', 'KES', 'UGX', 'GBP'];
const STORAGE_KEY = 'mali_fx_rates_v1';
const CONSOLIDATED_KEY = 'mali_fx_consolidated';
const STALE_MS = 6 * 60 * 60 * 1000; // 6 hours

export interface FxRatesSnapshot {
  baseCurrency: CurrencyCode;
  /** How many `baseCurrency` units equal 1 unit of key currency */
  rates: Partial<Record<CurrencyCode, number>>;
  sources: Partial<Record<CurrencyCode, 'live' | 'custom'>>;
  rateDate?: string;
  fetchedAt?: number;
}

function readStoredFx(baseCurrency: CurrencyCode): FxRatesSnapshot {
  if (typeof window === 'undefined') {
    return { baseCurrency, rates: { [baseCurrency]: 1 }, sources: {} };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { baseCurrency, rates: { [baseCurrency]: 1 }, sources: {} };
    const parsed = JSON.parse(raw) as FxRatesSnapshot;
    if (parsed.baseCurrency !== baseCurrency) {
      return { baseCurrency, rates: { [baseCurrency]: 1 }, sources: {} };
    }
    return {
      baseCurrency,
      rates: { ...(parsed.rates || {}), [baseCurrency]: 1 },
      sources: parsed.sources || {},
      rateDate: parsed.rateDate,
      fetchedAt: parsed.fetchedAt,
    };
  } catch {
    return { baseCurrency, rates: { [baseCurrency]: 1 }, sources: {} };
  }
}

function writeStoredFx(snapshot: FxRatesSnapshot) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore storage quota errors
  }
}

export async function fetchFrankfurterRatesToBase(baseCurrency: CurrencyCode): Promise<{
  rates: Partial<Record<CurrencyCode, number>>;
  rateDate?: string;
}> {
  const quotes = ALL_CURRENCIES.filter((c) => c !== baseCurrency).join(',');
  const rates: Partial<Record<CurrencyCode, number>> = { [baseCurrency]: 1 };
  let rateDate: string | undefined;

  // Primary: Frankfurter v2 API (supports 200+ currencies & central bank feeds)
  try {
    const res = await fetch(
      `https://api.frankfurter.dev/v2/rates?base=${encodeURIComponent(baseCurrency)}&quotes=${encodeURIComponent(quotes)}`,
    );
    if (res.ok) {
      const data = (await res.json()) as Array<{
        date?: string;
        base?: string;
        quote?: string;
        rate?: number;
      }>;
      if (Array.isArray(data)) {
        for (const row of data) {
          const quote = row.quote as CurrencyCode | undefined;
          if (quote && ALL_CURRENCIES.includes(quote) && typeof row.rate === 'number' && row.rate > 0) {
            // API returns: 1 baseCurrency = row.rate * quote -> 1 quote = (1 / row.rate) * baseCurrency
            rates[quote] = Number((1 / row.rate).toPrecision(8));
            if (row.date && (!rateDate || row.date > rateDate)) rateDate = row.date;
          }
        }
      }
    }
  } catch {
    // fall through to v1 fallback
  }

  // Fallback / cross-rate fill via Frankfurter v1 latest?base=USD
  const missing = ALL_CURRENCIES.filter((c) => c !== baseCurrency && !rates[c]);
  if (missing.length > 0) {
    try {
      const resV1 = await fetch(
        `https://api.frankfurter.dev/v1/latest?base=USD&symbols=${ALL_CURRENCIES.filter((c) => c !== 'USD').join(',')}`,
      );
      if (resV1.ok) {
        const json = (await resV1.json()) as {
          date?: string;
          base?: string;
          rates?: Record<string, number>;
        };
        const usdMap: Partial<Record<CurrencyCode, number>> = { USD: 1 };
        for (const c of ALL_CURRENCIES) {
          if (c !== 'USD' && json.rates && typeof json.rates[c] === 'number' && json.rates[c] > 0) {
            usdMap[c] = json.rates[c];
          }
        }
        const usdToBase = usdMap[baseCurrency];
        if (usdToBase && usdToBase > 0) {
          for (const c of missing) {
            const usdToFrom = usdMap[c];
            if (usdToFrom && usdToFrom > 0) {
              rates[c] = Number((usdToBase / usdToFrom).toPrecision(8));
            }
          }
        }
        if (json.date && !rateDate) rateDate = json.date;
      }
    } catch {
      // ignore if offline
    }
  }

  return { rates, rateDate };
}

export function useFxRates(baseCurrency: CurrencyCode, active: boolean) {
  const [snapshot, setSnapshot] = useState<FxRatesSnapshot>(() => readStoredFx(baseCurrency));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consolidated, setConsolidatedState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const saved = localStorage.getItem(CONSOLIDATED_KEY);
    return saved === null ? true : saved === 'true';
  });

  useEffect(() => {
    setSnapshot(readStoredFx(baseCurrency));
  }, [baseCurrency]);

  const setConsolidated = useCallback((next: boolean) => {
    setConsolidatedState(next);
    if (typeof window !== 'undefined') {
      localStorage.setItem(CONSOLIDATED_KEY, String(next));
    }
  }, []);

  const refreshLiveRates = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { rates: liveRates, rateDate } = await fetchFrankfurterRatesToBase(baseCurrency);
      const count = Object.keys(liveRates).filter((k) => k !== baseCurrency).length;
      if (count === 0) {
        setError('Could not fetch live rates from Frankfurter');
        return;
      }
      setSnapshot((prev) => {
        const mergedRates: Partial<Record<CurrencyCode, number>> = { [baseCurrency]: 1 };
        const mergedSources: Partial<Record<CurrencyCode, 'live' | 'custom'>> = {};
        for (const c of ALL_CURRENCIES) {
          if (c === baseCurrency) continue;
          // Preserve custom user overrides unless overwritten explicitly; otherwise apply live rate
          if (prev.sources[c] === 'custom' && prev.rates[c]) {
            mergedRates[c] = prev.rates[c];
            mergedSources[c] = 'custom';
          } else if (liveRates[c]) {
            mergedRates[c] = liveRates[c];
            mergedSources[c] = 'live';
          } else if (prev.rates[c]) {
            mergedRates[c] = prev.rates[c];
            mergedSources[c] = prev.sources[c] || 'live';
          }
        }
        const next: FxRatesSnapshot = {
          baseCurrency,
          rates: mergedRates,
          sources: mergedSources,
          rateDate: rateDate || prev.rateDate,
          fetchedAt: Date.now(),
        };
        writeStoredFx(next);
        return next;
      });
    } catch {
      setError('FX network request failed');
    } finally {
      setLoading(false);
    }
  }, [baseCurrency]);

  const setCustomRate = useCallback(
    (code: CurrencyCode, rateValue: number | null) => {
      if (code === baseCurrency) return;
      setSnapshot((prev) => {
        const nextRates = { ...prev.rates };
        const nextSources = { ...prev.sources };
        if (!rateValue || rateValue <= 0) {
          delete nextRates[code];
          delete nextSources[code];
        } else {
          nextRates[code] = rateValue;
          nextSources[code] = 'custom';
        }
        const next: FxRatesSnapshot = {
          ...prev,
          baseCurrency,
          rates: nextRates,
          sources: nextSources,
        };
        writeStoredFx(next);
        return next;
      });
    },
    [baseCurrency],
  );

  // Auto-fetch live Frankfurter FX rates when multi-currency wallets exist & cache is stale
  useEffect(() => {
    if (!active) return;
    const isStale = !snapshot.fetchedAt || Date.now() - snapshot.fetchedAt > STALE_MS;
    if (isStale) {
      void refreshLiveRates();
    }
  }, [active, snapshot.fetchedAt, refreshLiveRates]);

  return {
    snapshot,
    loading,
    error,
    consolidated,
    setConsolidated,
    refreshLiveRates,
    setCustomRate,
  };
}
