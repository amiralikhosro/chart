import { describe, expect, it } from 'vitest';
import { Interval } from '@repo/types';
import { delayedSeconds, hasSeconds, INTERVAL_GROUPS } from './intervals';

describe('interval groups', () => {
  it('lists every supported interval exactly once, shortest first', () => {
    expect(INTERVAL_GROUPS.flatMap((g) => g.items)).toEqual(Interval.options);
  });
});

describe('hasSeconds', () => {
  it('covers every coin and spot metals, no listed market', () => {
    for (const t of ['BINANCE:BTCUSDT', 'LBANK:GOLDUSDT.P', 'OKX:ETHUSDT', 'KRAKEN:BTCUSD'])
      expect(hasSeconds(t)).toBe(true);
    for (const t of ['NASDAQ:AAPL', 'FOREX:EURUSD', 'COMEX:XAUUSD'])
      expect(hasSeconds(t)).toBe(false);
    expect(hasSeconds('DUKASCOPY:XAUUSD')).toBe(true);
    expect(delayedSeconds('DUKASCOPY:XAUUSD')).toBe(false);
    expect(delayedSeconds('DUKASCOPY:BRENT')).toBe(true);
    expect(delayedSeconds('BINANCE:BTCUSDT')).toBe(false);
  });
});
