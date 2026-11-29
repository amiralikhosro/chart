import { describe, expect, it } from 'vitest';
import { Bar, SymbolInfo, intervalSeconds } from './index';

describe('types', () => {
  it('computes interval durations', () => {
    expect(intervalSeconds('1m')).toBe(60);
    expect(intervalSeconds('4h')).toBe(14_400);
    expect(intervalSeconds('1M')).toBeNull();
  });

  it('validates bars', () => {
    expect(
      Bar.safeParse({ time: 0, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }).success,
    ).toBe(true);
    expect(
      Bar.safeParse({ time: -1, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }).success,
    ).toBe(false);
  });

  it('enforces canonical tickers', () => {
    const base = {
      id: 1,
      name: 'Bitcoin',
      exchange: 'BINANCE',
      assetClass: 'crypto',
      timezone: 'UTC',
      pricePrecision: 2,
    };
    expect(SymbolInfo.safeParse({ ...base, ticker: 'BINANCE:BTCUSDT' }).success).toBe(true);
    expect(SymbolInfo.safeParse({ ...base, ticker: 'btcusdt' }).success).toBe(false);
  });
});
