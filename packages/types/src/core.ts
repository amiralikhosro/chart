import { z } from 'zod';

/** Bar intervals supported in Phase 1. Seconds/ticks/range bars arrive later. */
export const Interval = z.enum([
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '1D',
  '1W',
  '1M',
]);
export type Interval = z.infer<typeof Interval>;

const MINUTE = 60;
const INTERVAL_SECONDS: Record<Exclude<Interval, '1M'>, number> = {
  '1m': MINUTE,
  '3m': 3 * MINUTE,
  '5m': 5 * MINUTE,
  '15m': 15 * MINUTE,
  '30m': 30 * MINUTE,
  '1h': 60 * MINUTE,
  '2h': 120 * MINUTE,
  '4h': 240 * MINUTE,
  '1D': 1440 * MINUTE,
  '1W': 7 * 1440 * MINUTE,
};

/** Fixed duration of an interval in seconds; `null` for calendar-based intervals (1M). */
export function intervalSeconds(interval: Interval): number | null {
  return interval === '1M' ? null : INTERVAL_SECONDS[interval];
}

/** OHLCV bar. `time` is the bar open time in UNIX seconds (UTC). */
export const Bar = z.object({
  time: z.number().int().nonnegative(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number().nonnegative(),
});
export type Bar = z.infer<typeof Bar>;

export const AssetClass = z.enum(['crypto', 'stock', 'etf', 'forex', 'futures', 'index']);
export type AssetClass = z.infer<typeof AssetClass>;

export const SymbolInfo = z.object({
  id: z.number().int(),
  /** Canonical ticker, e.g. "BINANCE:BTCUSDT". */
  ticker: z.string().regex(/^[A-Z0-9_]+:[A-Z0-9._-]+$/),
  name: z.string(),
  exchange: z.string(),
  assetClass: AssetClass,
  /** IANA timezone of the exchange session. */
  timezone: z.string(),
  pricePrecision: z.number().int().min(0).max(12),
});
export type SymbolInfo = z.infer<typeof SymbolInfo>;

export const HealthStatus = z.object({
  status: z.enum(['ok', 'degraded']),
  checks: z.record(z.string(), z.enum(['ok', 'error'])),
});
export type HealthStatus = z.infer<typeof HealthStatus>;
