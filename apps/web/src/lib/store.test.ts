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
    expect(migrateWorkspace(v0, 0)).toMatchObject({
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
          scale: { mode: 'normal', invert: false },
        },
      ],
      activeChart: 'c1',
      grid: '1',
      sync: { symbol: false, interval: false, crosshair: true, time: false },
      watchlists: [{ id: 'w1', name: 'Watchlist', symbols: ['A:B'] }],
      activeWatchlist: 'w1',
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
    expect(v2.charts).toEqual([
      { id: 'c1', ...v1, compare: [], scale: { mode: 'normal', invert: false } },
    ]);
  });

  it('gives v2 charts a default price scale and keeps existing ones', () => {
    const v2 = {
      charts: [{ id: 'x' }, { id: 'y', scale: { mode: 'log', invert: true } }],
      grid: '2x2',
    };
    expect(migrateWorkspace(structuredClone(v2), 2)).toMatchObject({
      charts: [
        { id: 'x', scale: { mode: 'normal', invert: false } },
        { id: 'y', scale: { mode: 'log', invert: true } },
      ],
      grid: '2x2',
    });
  });

  it('leaves current-version state alone', () => {
    const current = {
      charts: [{ id: 'x', scale: { mode: 'log', invert: false } }],
      grid: '2x2',
      watchlists: [{ id: 'a', name: 'Mine', symbols: [] }],
      activeWatchlist: 'a',
    };
    expect(migrateWorkspace(structuredClone(current), 7)).toEqual(current);
  });

  it('adds empty saved colors and presets from v5 on', () => {
    expect(migrateWorkspace({}, 4)).toMatchObject({
      savedColors: [],
      toolPresets: {},
      toolDefaultPresets: {},
    });
  });

  it('adds favorite tools and bar offsets from v7 on', () => {
    expect(migrateWorkspace({}, 6)).toMatchObject({
      favoriteTools: [],
      propertiesBarOffset: { x: 0, y: 0 },
      favoritesBarOffset: { x: 0, y: 0 },
    });
  });

  it('turns the single v3 watchlist into the first list', () => {
    expect(migrateWorkspace({ watchlist: ['X:Y'] }, 3)).toMatchObject({
      watchlist: ['X:Y'],
      watchlists: [{ id: 'w1', name: 'Watchlist', symbols: ['X:Y'] }],
      activeWatchlist: 'w1',
    });
  });
});
