import { describe, expect, it } from 'vitest';
import { migrateWorkspace } from './store';

describe('workspace persistence migration', () => {
  it('turns v0 indicator ids into instances and v1 into a single-chart v2 workspace', () => {
    const v0 = {
      ticker: 'BINANCE:ETHUSDT',
      interval: '4h',
      seriesKind: 'line',
      watchlist: ['A:B'],
      studies: ['volume', 'rsi14', 'bb', 'bogus'],
    };
    expect(migrateWorkspace(v0, 0)).toEqual({
      watchlist: ['A:B'],
      charts: [
        {
          id: 'c1',
          ticker: 'BINANCE:ETHUSDT',
          interval: '4h',
          seriesKind: 'line',
          studies: [
            { uid: 'volume', type: 'volume', params: {} },
            { uid: 'rsi14', type: 'rsi', params: { period: 14 } },
            { uid: 'bb', type: 'bb', params: { period: 20, mult: 2 } },
          ],
          compare: [],
        },
      ],
      activeChart: 'c1',
      grid: '1',
      sync: { symbol: false, interval: false, crosshair: true, time: false },
    });
  });

  it('upgrades v1 (one chart, instances) to v2', () => {
    const v1 = {
      ticker: 'X:Y',
      interval: '1D',
      seriesKind: 'candles',
      studies: [{ uid: 'a', type: 'sma', params: {} }],
    };
    const v2 = migrateWorkspace(structuredClone(v1), 1) as { charts: unknown[]; grid: string };
    expect(v2.grid).toBe('1');
    expect(v2.charts).toEqual([{ id: 'c1', ...v1, compare: [] }]);
  });

  it('leaves current-version state alone', () => {
    const current = { charts: [{ id: 'x' }], grid: '2x2' };
    expect(migrateWorkspace(structuredClone(current), 2)).toEqual(current);
  });
});
