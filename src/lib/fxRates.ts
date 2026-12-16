import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  convertAmountWithFx,
  convertTransactionAmountsForDisplay,
  formatMoney,
} from '@shared/finance';
import type { Account, CurrencyCode, Transaction } from '@shared/schemas';

const ALL_CURRENCIES: CurrencyCode[] = ['RWF', 'USD', 'EUR', 'KES', 'UGX', 'GBP'];
const LEGACY_STORAGE_KEY = 'mali_fx_rates_v1';
const STORAGE_PREFIX = 'mali_fx_rates_v2_';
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

function storageKeyFor(baseCurrency: CurrencyCode): string {
  return `${STORAGE_PREFIX}${baseCurrency}`;
}

export function readStoredFx(baseCurrency: CurrencyCode): FxRatesSnapshot {
  if (typeof window === 'undefined') {
    return { baseCurrency, rates: { [baseCurrency]: 1 }, sources: {} };
  }
  try {
    const raw =
      localStorage.getItem(storageKeyFor(baseCurrency)) ||
      localStorage.getItem(LEGACY_STORAGE_KEY);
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
    localStorage.setItem(storageKeyFor(snapshot.baseCurrency), JSON.stringify(snapshot));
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
            // Keep full IEEE-754 float precision so multiplying back does not lose cents on truncation
            rates[quote] = 1 / row.rate;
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
              rates[c] = usdToBase / usdToFrom;
            }
          }
        }
        if (json.date && !rateDate) rateDate = json.date;
      }
    } catch {
      // ignore if offline
    }
  }

  // Persist live rates to cache if any non-base currency was fetched
  if (Object.keys(rates).some((k) => k !== baseCurrency)) {
    const prev = readStoredFx(baseCurrency);
    const mergedRates: Partial<Record<CurrencyCode, number>> = { [baseCurrency]: 1 };
    const mergedSources: Partial<Record<CurrencyCode, 'live' | 'custom'>> = {};
    for (const c of ALL_CURRENCIES) {
      if (c === baseCurrency) continue;
      if (prev.sources[c] === 'custom' && prev.rates[c]) {
        mergedRates[c] = prev.rates[c];
        mergedSources[c] = 'custom';
      } else if (rates[c]) {
        mergedRates[c] = rates[c];
        mergedSources[c] = 'live';
      } else if (prev.rates[c]) {
        mergedRates[c] = prev.rates[c];
        mergedSources[c] = prev.sources[c] || 'live';
      }
    }
    writeStoredFx({
      baseCurrency,
      rates: mergedRates,
      sources: mergedSources,
      rateDate: rateDate || prev.rateDate,
      fetchedAt: Date.now(),
    });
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

  const lastAutoFetchAttemptRef = useRef<string | null>(null);

  // Auto-fetch live Frankfurter FX rates whenever FX conversion is needed & cache is stale or missing
  useEffect(() => {
    if (!active) return;
    const isStale = !snapshot.fetchedAt || Date.now() - snapshot.fetchedAt > STALE_MS;
    const missingAnyRate = ALL_CURRENCIES.some((c) => c !== baseCurrency && !snapshot.rates[c]);
    if (!isStale && !missingAnyRate) {
      lastAutoFetchAttemptRef.current = null;
      return;
    }
    const attemptKey = `${baseCurrency}:${Math.floor(Date.now() / (5 * 60 * 1000))}`;
    if (lastAutoFetchAttemptRef.current === attemptKey) return;
    lastAutoFetchAttemptRef.current = attemptKey;
    void refreshLiveRates();
  }, [active, baseCurrency, snapshot.fetchedAt, snapshot.rates, refreshLiveRates]);

  return useMemo(
    () => ({
      snapshot,
      loading,
      error,
      consolidated,
      setConsolidated,
      refreshLiveRates,
      setCustomRate,
    }),
    [snapshot, loading, error, consolidated, setConsolidated, refreshLiveRates, setCustomRate],
  );
}

/**
 * Display-only FX conversion hook.
 * Every stored record keeps its native currency in Firestore (legacy records without `currency` default to `'RWF'`).
 * Changing `displayCurrency` converts displayed figures using live Frankfurter rates without mutating DB values.
 */
export function useDisplayFx(
  displayCurrency: CurrencyCode,
  accounts: Array<Pick<Account, 'id' | 'currency'>> = [],
  transactions: Array<Pick<Transaction, 'accountId' | 'currency'>> = [],
) {
  const accountCurrencyMap = useMemo(() => {
    const map = new Map<string, CurrencyCode>();
    for (const acc of accounts) {
      map.set(acc.id, acc.currency || 'RWF');
    }
    return map;
  }, [accounts]);

  const needsFx = useMemo(() => {
    if (displayCurrency !== 'RWF') return true;
    for (const acc of accounts) {
      if ((acc.currency || 'RWF') !== displayCurrency) return true;
    }
    for (const tx of transactions) {
      const txCur = tx.currency || accountCurrencyMap.get(tx.accountId) || 'RWF';
      if (txCur !== displayCurrency) return true;
    }
    return false;
  }, [displayCurrency, accounts, transactions, accountCurrencyMap]);

  const fx = useFxRates(displayCurrency, needsFx);
  const rates = fx.snapshot.rates;

  const getAccountCurrency = useCallback(
    (accountId?: string): CurrencyCode => {
      if (!accountId) return 'RWF';
      return accountCurrencyMap.get(accountId) || 'RWF';
    },
    [accountCurrencyMap],
  );

  const getTxCurrency = useCallback(
    (tx: Pick<Transaction, 'accountId' | 'currency'>): CurrencyCode => {
      return tx.currency || accountCurrencyMap.get(tx.accountId) || 'RWF';
    },
    [accountCurrencyMap],
  );

  const convert = useCallback(
    (amount: number, fromCurrency: CurrencyCode = 'RWF') =>
      convertAmountWithFx(amount, fromCurrency, displayCurrency, rates),
    [displayCurrency, rates],
  );

  const convertValue = useCallback(
    (amount: number, fromCurrency: CurrencyCode = 'RWF') =>
      convertAmountWithFx(amount, fromCurrency, displayCurrency, rates).converted,
    [displayCurrency, rates],
  );

  const convertTx = useCallback(
    <T extends Pick<Transaction, 'accountId' | 'amount' | 'bonusAmount' | 'chargeAmount' | 'currency'>>(
      tx: T,
    ): T => {
      const txCur = getTxCurrency(tx);
      return convertTransactionAmountsForDisplay(tx, txCur, displayCurrency, rates);
    },
    [getTxCurrency, displayCurrency, rates],
  );

  const format = useCallback(
    (
      amount: number,
      fromCurrency: CurrencyCode = 'RWF',
      options?: { compact?: boolean; withSymbol?: boolean; signed?: boolean },
    ) => formatMoney(convertValue(amount, fromCurrency), displayCurrency, options),
    [convertValue, displayCurrency],
  );

  const missingCurrencies = useMemo(() => {
    const missing = new Set<CurrencyCode>();
    if (displayCurrency !== 'RWF' && !rates.RWF) missing.add('RWF');
    for (const acc of accounts) {
      const cur = acc.currency || 'RWF';
      if (cur !== displayCurrency && !rates[cur]) missing.add(cur);
    }
    for (const tx of transactions) {
      const cur = tx.currency || accountCurrencyMap.get(tx.accountId) || 'RWF';
      if (cur !== displayCurrency && !rates[cur]) missing.add(cur);
    }
    return Array.from(missing);
  }, [displayCurrency, rates, accounts, transactions, accountCurrencyMap]);

  return useMemo(
    () => ({
      displayCurrency,
      fx,
      needsFx,
      getAccountCurrency,
      getTxCurrency,
      convert,
      convertValue,
      convertTx,
      format,
      missingCurrencies,
    }),
    [
      displayCurrency,
      fx,
      needsFx,
      getAccountCurrency,
      getTxCurrency,
      convert,
      convertValue,
      convertTx,
      format,
      missingCurrencies,
    ],
  );
}
