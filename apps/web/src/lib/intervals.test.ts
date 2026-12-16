import { describe, expect, it } from 'vitest';
import { Interval } from '@repo/types';
import { hasSeconds, INTERVAL_GROUPS } from './intervals';

describe('interval groups', () => {
  it('lists every supported interval exactly once, shortest first', () => {
    expect(INTERVAL_GROUPS.flatMap((g) => g.items)).toEqual(Interval.options);
  });
});

describe('hasSeconds', () => {
  it('covers every coin and no listed market', () => {
    for (const t of ['BINANCE:BTCUSDT', 'LBANK:GOLDUSDT.P', 'OKX:ETHUSDT', 'KRAKEN:BTCUSD'])
      expect(hasSeconds(t)).toBe(true);
    for (const t of ['NASDAQ:AAPL', 'FOREX:EURUSD', 'DUKASCOPY:XAUUSD'])
      expect(hasSeconds(t)).toBe(false);
  });
});
