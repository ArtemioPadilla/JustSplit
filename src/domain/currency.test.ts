import { describe, expect, it, vi } from 'vitest';
import {
  convertCurrency,
  createRateCache,
  getExchangeRate,
  SUPPORTED_CURRENCIES,
} from './currency';

/**
 * Ported from the legacy Next tree's `src/utils/__tests__/currencyExchange.test.ts`
 * (plan B3). `domain/currency.ts` is pure (spec: fetch/cache injected as
 * parameters), so the port drops `jest.mock('../currencyExchange')` /
 * `global.fetch = jest.fn()` entirely: each test injects its own mock
 * `fetchImpl` and a fresh `createRateCache()` directly, with no shared
 * module-level state between tests.
 */

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, statusText: 'error', json: async () => body } as unknown as Response;
}

describe('SUPPORTED_CURRENCIES', () => {
  it('defines a non-empty list with code/symbol/name', () => {
    expect(Array.isArray(SUPPORTED_CURRENCIES)).toBe(true);
    expect(SUPPORTED_CURRENCIES.length).toBeGreaterThan(0);
    SUPPORTED_CURRENCIES.forEach((currency) => {
      expect(currency).toHaveProperty('code');
      expect(currency).toHaveProperty('symbol');
      expect(currency).toHaveProperty('name');
    });
  });

  it('includes the major currencies', () => {
    const codes = SUPPORTED_CURRENCIES.map((c) => c.code);
    expect(codes).toContain('USD');
    expect(codes).toContain('EUR');
    expect(codes).toContain('GBP');
  });
});

describe('getExchangeRate', () => {
  it('returns 1 (not a fallback) when the currencies are the same', async () => {
    const result = await getExchangeRate('USD', 'USD');
    expect(result).toEqual({ rate: 1, isFallback: false });
  });

  it('caches a rate and does not re-fetch on the second call', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ result: 'success', rates: { USD: 1.2, GBP: 0.85 } }));
    const cache = createRateCache();

    await getExchangeRate('EUR', 'USD', { fetchImpl, cache });
    const result = await getExchangeRate('EUR', 'USD', { fetchImpl, cache });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ rate: 1.2, isFallback: false });
  });

  it('re-fetches once the cache entry has expired', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ result: 'success', rates: { USD: 1.2 } }));
    const cache = createRateCache();
    let now = 0;

    await getExchangeRate('EUR', 'USD', { fetchImpl, cache, now: () => now });
    now += 7 * 60 * 60 * 1000; // past the 6h TTL
    await getExchangeRate('EUR', 'USD', { fetchImpl, cache, now: () => now });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('falls back to a positive rate when the API call rejects', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('API Error'));
    const result = await getExchangeRate('EUR', 'USD', { fetchImpl });
    expect(result?.rate).toBeGreaterThan(0);
    expect(result?.isFallback).toBe(true);
  });

  it('falls back to the inverse rate when only USD_AUD (not AUD_USD) is known', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('API Error'));
    const result = await getExchangeRate('AUD', 'USD', { fetchImpl });
    expect(result?.isFallback).toBe(true);
    expect(result?.rate).toBeCloseTo(1 / 1.52, 5);
  });

  it('is unavailable (null), never a fabricated 1:1, when no fallback rate exists', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('API Error'));
    expect(await getExchangeRate('XXX', 'YYY', { fetchImpl })).toBeNull();
  });

  it('crosses through USD for a pair the table lacks (KRW to JPY is ~0.11, not 1)', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('API Error'));
    const result = await getExchangeRate('KRW', 'JPY', { fetchImpl });
    expect(result?.isFallback).toBe(true);
    expect(result?.rate).toBeCloseTo(149.5 / 1345.8, 6);
    const chf = await getExchangeRate('CHF', 'INR', { fetchImpl });
    expect(chf?.rate).toBeCloseTo(83.45 / 0.89, 6);
  });

  it('prefers a stale cached table (marked fallback) over the frozen table when the API is down', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('API Error'));
    const cache = createRateCache();
    cache.set('USD', { rates: { JPY: 158.2 }, timestamp: 0 });
    const result = await getExchangeRate('USD', 'JPY', {
      fetchImpl,
      cache,
      now: () => 7 * 60 * 60 * 1000,
    });
    expect(result).toEqual({ rate: 158.2, isFallback: true });
  });

  it('rejects a zero, negative or non-finite rate from the API', async () => {
    for (const bad of [0, -2, Number.NaN]) {
      const fetchImpl = vi
        .fn()
        .mockResolvedValue(jsonResponse({ result: 'success', rates: { USD: bad } }));
      const result = await getExchangeRate('EUR', 'USD', { fetchImpl, cache: createRateCache() });
      expect(result?.isFallback).toBe(true);
      expect(result?.rate).toBeCloseTo(1.08, 5);
    }
  });

  it('treats a successful response without the target currency as a fallback, not 1:1', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ result: 'success', rates: { GBP: 0.85 } }));
    expect(await getExchangeRate('XXX', 'YYY', { fetchImpl, cache: createRateCache() })).toBeNull();
  });
});

describe('convertCurrency', () => {
  it('returns the original amount when the currencies are the same', async () => {
    const result = await convertCurrency(100, 'USD', 'USD');
    expect(result).toEqual({ convertedAmount: 100, isFallback: false });
  });

  it('converts using the fetched rate', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ result: 'success', rates: { USD: 1.5, GBP: 0.85 } }));
    const result = await convertCurrency(100, 'EUR', 'USD', { fetchImpl });

    expect(result).toEqual({ convertedAmount: 150, isFallback: false });
    expect(fetchImpl).toHaveBeenCalledWith('https://open.er-api.com/v6/latest/EUR');
  });

  it('uses a fallback rate when the API call fails', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('Network Error'));
    const result = await convertCurrency(100, 'EUR', 'USD', { fetchImpl });
    expect(result.convertedAmount).toBeGreaterThan(0);
    expect(result.isFallback).toBe(true);
  });

  it('throws when no rate is available instead of returning the unconverted amount', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('Network Error'));
    await expect(convertCurrency(100, 'XXX', 'YYY', { fetchImpl })).rejects.toThrow(
      /exchange rate/i,
    );
  });
});
