import { describe, expect, it } from 'vitest';
import { Interval } from '@repo/types';
import {
  delayedSeconds,
  hasClosingHours,
  hasSeconds,
  INTERVAL_GROUPS,
  secondsTicker,
} from './intervals';

describe('interval groups', () => {
  it('lists every supported interval exactly once, shortest first', () => {
    expect(INTERVAL_GROUPS.flatMap((g) => g.items)).toEqual(Interval.options);
  });
});

describe('hasSeconds', () => {
  it('covers every market with live trades or quotes', () => {
    for (const t of ['BINANCE:BTCUSDT', 'LBANK:GOLDUSDT.P', 'OKX:ETHUSDT', 'KRAKEN:BTCUSD'])
      expect(hasSeconds(t)).toBe(true);
    for (const t of ['NASDAQ:AAPL', 'FOREX:EURUSD', 'INDEX:SPX']) expect(hasSeconds(t)).toBe(true);
    for (const t of ['HKEX:0700.HK', 'COMEX:XAUUSD']) expect(hasSeconds(t)).toBe(false);
    expect(hasSeconds('DUKASCOPY:XAUUSD')).toBe(true);
    expect(delayedSeconds('DUKASCOPY:XAUUSD')).toBe(false);
    expect(delayedSeconds('DUKASCOPY:BRENT')).toBe(true);
    expect(delayedSeconds('BINANCE:BTCUSDT')).toBe(false);
  });

  it('sends gold futures to spot gold for seconds', () => {
    expect(secondsTicker('COMEX:XAUUSD')).toBe('DUKASCOPY:XAUUSD');
    expect(secondsTicker('NASDAQ:AAPL')).toBe('NASDAQ:AAPL');
    expect(secondsTicker('HKEX:0700.HK')).toBeNull();
  });

  it('knows which markets close', () => {
    for (const t of ['NASDAQ:AAPL', 'FOREX:EURUSD', 'COMEX:XAUUSD', 'DUKASCOPY:XAUUSD'])
      expect(hasClosingHours(t)).toBe(true);
    expect(hasClosingHours('BINANCE:BTCUSDT')).toBe(false);
  });
});
