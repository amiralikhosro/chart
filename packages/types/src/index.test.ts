import { describe, expect, it } from 'vitest';
import { Bar, Interval, SymbolInfo, intervalMonths, intervalSeconds } from './index';

describe('types', () => {
  it('computes interval durations', () => {
    expect(intervalSeconds('1s')).toBe(1);
    expect(intervalSeconds('1m')).toBe(60);
    expect(intervalSeconds('4h')).toBe(14_400);
    expect(intervalSeconds('1M')).toBeNull();
  });

  it('covers the full timeframe set', () => {
    expect(intervalSeconds('45m')).toBe(2700);
    expect(intervalSeconds('3h')).toBe(10_800);
    expect(intervalSeconds('6h')).toBe(21_600);
    expect(intervalSeconds('12h')).toBe(43_200);
    expect(intervalSeconds('3D')).toBe(259_200);
    expect(intervalSeconds('3M')).toBeNull();
    expect(intervalMonths('1M')).toBe(1);
    expect(intervalMonths('3M')).toBe(3);
    expect(intervalMonths('6M')).toBe(6);
    expect(intervalMonths('12M')).toBe(12);
    expect(intervalMonths('1W')).toBeNull();
    for (const i of Interval.options) {
      // Every interval is either fixed-length or calendar-based, never both.
      expect((intervalSeconds(i) === null) !== (intervalMonths(i) === null)).toBe(true);
    }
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
    // One such symbol in a search result must not fail the whole list.
    expect(
      SymbolInfo.safeParse({ ...base, ticker: 'LBANK:KLEEUSDT', pricePrecision: 15 }).success,
    ).toBe(true);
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
    expect(v2.secondary).toBeNull();
  });

  it('keeps the second-timeframe pair and defaults it for older v2 layouts', async () => {
    const { LayoutState } = await import('./layout');
    const base = {
      version: 2,
      charts: [
        { id: 'c1', ticker: 'A:B', interval: '1h', seriesKind: 'candles', studies: [] },
        { id: 'c2', ticker: 'A:B', interval: '4h', seriesKind: 'candles', studies: [] },
      ],
      activeChart: 'c1',
      grid: '1x2',
      sync: { symbol: false, interval: false, crosshair: true, time: false },
      watchlist: [],
      drawings: {},
      drawingStyle: { color: '#fff', width: 2, dash: 'solid' },
      magnet: false,
    };
    expect(LayoutState.parse(base).secondary).toBeNull();
    const paired = { ...base, secondary: { chart: 'c2', primary: 'c1' } };
    expect(LayoutState.parse(paired).secondary).toEqual({ chart: 'c2', primary: 'c1' });
  });
});

describe('StudyRecord', () => {
  it('keeps the hidden flag (account saves must not strip it)', async () => {
    const { StudyRecord } = await import('./layout');
    const rec = { uid: 'a', type: 'sma', params: { period: 20 }, hidden: true };
    expect(StudyRecord.parse(rec)).toEqual(rec);
    expect(StudyRecord.parse({ uid: 'a', type: 'sma', params: {} }).hidden).toBeUndefined();
  });
});

describe('DrawingRecord options', () => {
  it('keeps per-level Fib fills and the volume profile settings (account saves must not strip them)', async () => {
    const { DrawingRecord } = await import('./layout');
    const record = {
      id: 'd1',
      tool: 'fib-retracement',
      points: [
        { time: 1, price: 10 },
        { time: 2, price: 20 },
      ],
      style: { color: '#2f8cf0', width: 1 as const, dash: 'solid' as const },
      options: {
        showFill: true,
        levels: [
          { value: 0.5, enabled: true, color: '#e5484d', fill: false },
          { value: 1, enabled: true, fill: true },
        ],
        profileSide: 'right' as const,
        showPoc: false,
        showValueArea: false,
        pocColor: '#123456',
      },
    };
    expect(DrawingRecord.parse(record)).toEqual(record);
  });

  it('keeps Fib reverse/trend-line/percent options and position sizing', async () => {
    const { DrawingRecord } = await import('./layout');
    const record = {
      id: 'd2',
      tool: 'long-position',
      points: [{ time: 1, price: 10 }],
      style: { color: '#2f8cf0', width: 1 as const, dash: 'solid' as const },
      options: {
        fibReverse: true,
        showTrendLine: false,
        levelsAsPercent: true,
        accountSize: 10_000,
        riskPercent: 1.5,
        quantity: 2.5,
      },
    };
    expect(DrawingRecord.parse(record)).toEqual(record);
  });

  it('keeps line opacity on the drawing style', async () => {
    const { DrawingRecord } = await import('./layout');
    const record = {
      id: 'd3',
      tool: 'trend-line',
      points: [
        { time: 1, price: 10 },
        { time: 2, price: 20 },
      ],
      style: { color: '#2f8cf0', width: 2 as const, dash: 'solid' as const, opacity: 0.45 },
    };
    expect(DrawingRecord.parse(record)).toEqual(record);
  });
});
