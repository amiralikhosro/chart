import type { Interval } from '@repo/types';

/** Every supported interval by unit, shortest first (the quick row in the toolbar is a subset). */
export const INTERVAL_GROUPS: { label: string; items: Interval[] }[] = [
  // 1s bars are built from live trades: see `hasSeconds`.
  { label: 'Seconds', items: ['1s'] },
  { label: 'Minutes', items: ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m'] },
  { label: 'Hours', items: ['1h', '2h', '3h', '4h', '6h', '8h', '12h'] },
  { label: 'Days', items: ['1D', '3D'] },
  { label: 'Weeks', items: ['1W'] },
  { label: 'Months', items: ['1M', '3M', '6M', '12M'] },
];

/** Exchanges whose live trades ingest follows (`Venue::trade_streams`); 1s bars come from them. */
const TRADE_EXCHANGES = new Set(['BINANCE', 'BYBIT', 'OKX', 'LBANK', 'COINBASE', 'KRAKEN']);

const exchangeOf = (ticker: string) => ticker.split(':', 1)[0] ?? '';

/**
 * Spot metals and oil: a market with closing hours, so seconds without a quote stay empty
 * instead of being filled flat (the API returns them the same way).
 */
export function spotSeconds(ticker: string): boolean {
  return exchangeOf(ticker) === 'DUKASCOPY';
}

/** Spot symbols with no live quotes: their bars come from files published after each hour. */
export function delayedSeconds(ticker: string): boolean {
  return ticker === 'DUKASCOPY:BRENT';
}

/** Whether a symbol can have 1s bars: coins, spot metals and oil can; stocks and forex can't. */
export function hasSeconds(ticker: string): boolean {
  return TRADE_EXCHANGES.has(exchangeOf(ticker)) || spotSeconds(ticker);
}

export const DELAYED_SECONDS = '1-second bars of this market arrive after each hour ends, not live';

export const NO_SECONDS = '1-second bars need live trades, which this market does not publish';
