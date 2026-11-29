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

describe('LayoutState', () => {
  it('upgrades v1 single-chart layouts to v2', async () => {
    const { LayoutState } = await import('./layout');
    const v2 = LayoutState.parse({
      ticker: 'BINANCE:ETHUSDT',
      interval: '4h',
      seriesKind: 'line',
      watchlist: [],
      studies: [{ uid: 'volume', type: 'volume', params: {} }],
      drawings: {},
      drawingStyle: { color: '#fff', width: 2, dash: 'solid' },
      magnet: true,
    });
    expect(v2).toMatchObject({
      version: 2,
      grid: '1',
      activeChart: 'c1',
      charts: [{ id: 'c1', ticker: 'BINANCE:ETHUSDT', interval: '4h', seriesKind: 'line' }],
      magnet: true,
    });
    // v2 passes through unchanged.
    expect(LayoutState.parse(v2)).toEqual(v2);
  });
});
