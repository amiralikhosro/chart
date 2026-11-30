import { beforeEach, describe, expect, it } from 'vitest';
import { Interval } from '@repo/types';
import {
  SECOND_TF_INTERVALS,
  higherInterval,
  inPair,
  normalizePair,
  partnerOf,
  roleOf,
} from './second-timeframe';
import { DEFAULT_LAYOUT_STATE, migrateWorkspace, useWorkspace } from './store';

describe('second timeframe helpers', () => {
  it('suggests a strictly useful higher interval for every interval', () => {
    for (const i of Interval.options) {
      const h = higherInterval(i);
      expect(Interval.options).toContain(h);
      expect(h).not.toBe(i);
    }
    expect(higherInterval('1s')).toBe('1m');
    expect(higherInterval('1h')).toBe('4h');
    expect(higherInterval('1D')).toBe('1W');
    expect(higherInterval('1M')).toBe('1W');
    expect(higherInterval('45m')).toBe('4h');
    expect(higherInterval('3h')).toBe('1D');
    expect(higherInterval('3M')).toBe('1M');
  });

  it('offers every supported interval, shortest first', () => {
    expect(SECOND_TF_INTERVALS).toEqual(Interval.options);
  });

  it('knows roles and partners of a pair', () => {
    const pair = { chart: 'b', primary: 'a' };
    expect(roleOf(pair, 'a')).toBe('primary');
    expect(roleOf(pair, 'b')).toBe('secondary');
    expect(roleOf(pair, 'c')).toBeNull();
    expect(roleOf(null, 'a')).toBeNull();
    expect(partnerOf(pair, 'a')).toBe('b');
    expect(partnerOf(pair, 'b')).toBe('a');
    expect(partnerOf(pair, 'c')).toBeNull();
    expect(inPair(pair, 'c')).toBe(false);
  });

  it('drops a pair that lost a chart or points at itself', () => {
    const pair = { chart: 'b', primary: 'a' };
    expect(normalizePair(pair, ['a', 'b', 'c'])).toBe(pair);
    expect(normalizePair(pair, ['a'])).toBeNull();
    expect(normalizePair({ chart: 'a', primary: 'a' }, ['a'])).toBeNull();
    expect(normalizePair(undefined, ['a'])).toBeNull();
  });

  it('migrates older workspaces to "no second timeframe"', () => {
    expect(migrateWorkspace({}, 5)).toMatchObject({ secondary: null });
    const pair = { chart: 'b', primary: 'a' };
    expect(migrateWorkspace({ secondary: pair }, 5)).toMatchObject({ secondary: pair });
  });
});

describe('second timeframe workspace actions', () => {
  beforeEach(() => {
    const d = structuredClone(DEFAULT_LAYOUT_STATE);
    useWorkspace.getState().applyLayout(d);
  });

  const state = () => useWorkspace.getState();

  it('pins a higher timeframe beside the active chart', () => {
    state().enableSecondTimeframe();
    const s = state();
    expect(s.grid).toBe('1x2');
    expect(s.charts).toHaveLength(2);
    const [primary, second] = s.charts;
    expect(s.secondary).toEqual({ chart: second!.id, primary: primary!.id });
    expect(primary!.interval).toBe('1h');
    expect(second).toMatchObject({ ticker: primary!.ticker, interval: '4h', compare: [] });
    // Studies are cloned with fresh ids (instances are keyed by uid).
    expect(second!.studies[0]!.uid).not.toBe(primary!.studies[0]!.uid);
    expect(s.activeChart).toBe(primary!.id);
  });

  it('uses the interval the user picked, and changes it later', () => {
    state().enableSecondTimeframe('1D');
    expect(state().charts[1]!.interval).toBe('1D');
    state().setSecondTimeframe('15m');
    expect(state().charts[1]!.interval).toBe('15m');
    // Enabling again while pinned only changes the interval.
    state().enableSecondTimeframe('2h');
    expect(state().charts).toHaveLength(2);
    expect(state().charts[1]!.interval).toBe('2h');
  });

  it('keeps the pair on one symbol from either pane, never touching intervals', () => {
    state().enableSecondTimeframe();
    state().setTicker('BINANCE:ETHUSDT');
    expect(state().charts.map((c) => c.ticker)).toEqual(['BINANCE:ETHUSDT', 'BINANCE:ETHUSDT']);
    state().setActiveChart(state().secondary!.chart);
    state().setTicker('BINANCE:SOLUSDT');
    expect(state().charts.map((c) => c.ticker)).toEqual(['BINANCE:SOLUSDT', 'BINANCE:SOLUSDT']);
    expect(state().charts.map((c) => c.interval)).toEqual(['1h', '4h']);
  });

  it('does not let interval sync collapse the pair', () => {
    state().enableSecondTimeframe();
    state().setSync({ interval: true });
    state().setInterval('15m');
    expect(state().charts.map((c) => c.interval)).toEqual(['15m', '4h']);
    state().setActiveChart(state().secondary!.chart);
    state().setInterval('1D');
    expect(state().charts.map((c) => c.interval)).toEqual(['15m', '1D']);
  });

  it('closes the second pane and returns to the primary alone', () => {
    state().enableSecondTimeframe();
    state().setActiveChart(state().secondary!.chart);
    state().disableSecondTimeframe();
    const s = state();
    expect(s.secondary).toBeNull();
    expect(s.grid).toBe('1');
    expect(s.charts).toHaveLength(1);
    expect(s.activeChart).toBe(s.charts[0]!.id);
    expect(s.interval).toBe('1h');
  });

  it('pairs with an existing other chart of a bigger grid, and unpins without closing it', () => {
    state().setGrid('2x2');
    state().enableSecondTimeframe('1W');
    const s = state();
    expect(s.charts).toHaveLength(4);
    expect(s.secondary!.primary).toBe(s.activeChart);
    expect(s.charts.find((c) => c.id === s.secondary!.chart)!.interval).toBe('1W');
    state().disableSecondTimeframe();
    expect(state().secondary).toBeNull();
    expect(state().charts).toHaveLength(4);
  });

  it('forgets the pair when the grid shrinks past it', () => {
    state().setGrid('2x2');
    state().enableSecondTimeframe();
    const second = state().secondary!.chart;
    state().setGrid('1');
    expect(state().secondary).toBeNull();
    expect(state().charts.some((c) => c.id === second)).toBe(false);
  });

  it('round-trips through a saved layout', async () => {
    const { layoutStateOf } = await import('./store');
    state().enableSecondTimeframe();
    const saved = layoutStateOf(state());
    expect(saved.secondary).toEqual(state().secondary);
    state().applyLayout(structuredClone(DEFAULT_LAYOUT_STATE));
    expect(state().secondary).toBeNull();
    state().applyLayout(saved);
    expect(state().secondary).toEqual(saved.secondary);
  });
});
