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

/** Listed markets on the live quote stream (`listed.rs`): about one price a second. */
const QUOTED_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'BATS', 'FOREX', 'INDEX']);

/** Listed markets only polled: their 1m bars are live (some delayed), seconds don't exist. */
const POLLED_EXCHANGES = new Set(['HKEX', 'TSE', 'XETRA', 'SIX', 'COMEX', 'NYMEX']);

/** Futures whose spot market has live seconds under the same symbol. */
const SPOT_OF: Record<string, string> = {
  'COMEX:XAUUSD': 'DUKASCOPY:XAUUSD',
  'COMEX:XAGUSD': 'DUKASCOPY:XAGUSD',
  'NYMEX:OIL': 'DUKASCOPY:OIL',
};

const exchangeOf = (ticker: string) => ticker.split(':', 1)[0] ?? '';

/**
 * Markets with closing hours (stocks, forex, indices, commodities): slots without a bar stay
 * empty instead of being filled flat, as the API returns them.
 */
export function hasClosingHours(ticker: string): boolean {
  const ex = exchangeOf(ticker);
  return spotSeconds(ticker) || QUOTED_EXCHANGES.has(ex) || POLLED_EXCHANGES.has(ex);
}

/** Spot metals and oil (Dukascopy files, live quotes from Swissquote). */
export function spotSeconds(ticker: string): boolean {
  return exchangeOf(ticker) === 'DUKASCOPY';
}

/** Spot symbols with no live quotes: their bars come from files published after each hour. */
export function delayedSeconds(ticker: string): boolean {
  return ticker === 'DUKASCOPY:BRENT';
}

/** Whether a symbol has 1s bars: everything with live trades or quotes. */
export function hasSeconds(ticker: string): boolean {
  const ex = exchangeOf(ticker);
  return TRADE_EXCHANGES.has(ex) || QUOTED_EXCHANGES.has(ex) || spotSeconds(ticker);
}

/** The symbol to show 1s bars of: itself, or the spot market of gold, silver and oil futures. */
export function secondsTicker(ticker: string): string | null {
  return hasSeconds(ticker) ? ticker : (SPOT_OF[ticker] ?? null);
}

export const SPOT_SECONDS = '1-second bars come from the spot market: opens Dukascopy';

export const DELAYED_SECONDS = '1-second bars of this market arrive after each hour ends, not live';

export const NO_SECONDS = '1-second bars need live prices, which this market does not publish';
