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

/** Whether a symbol can have 1s bars: every coin can; stocks, forex and spot metals can't. */
export function hasSeconds(ticker: string): boolean {
  return TRADE_EXCHANGES.has(ticker.split(':', 1)[0] ?? '');
}

export const NO_SECONDS = '1-second bars need live trades, which this market does not publish';
