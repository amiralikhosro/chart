import { z } from 'zod';

/**
 * Bar intervals, shortest first. Seconds come from trade-built `bars_1s`; minutes/hours
 * and `3D` are time_bucket aggregates of 1m / 1D bars; weeks are Monday-aligned and
 * months calendar-aligned in UTC (`3M` = quarters, `12M` = years). Ticks / custom / range
 * bars arrive later.
 */
export const Interval = z.enum([
  '1s',
  '1m',
  '2m',
  '3m',
  '5m',
  '10m',
  '15m',
  '30m',
  '45m',
  '1h',
  '2h',
  '3h',
  '4h',
  '6h',
  '8h',
  '12h',
  '1D',
  '3D',
  '1W',
  '1M',
  '3M',
  '6M',
  '12M',
]);
export type Interval = z.infer<typeof Interval>;

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const INTERVAL_SECONDS = {
  '1s': 1,
  '1m': MINUTE,
  '2m': 2 * MINUTE,
  '3m': 3 * MINUTE,
  '5m': 5 * MINUTE,
  '10m': 10 * MINUTE,
  '15m': 15 * MINUTE,
  '30m': 30 * MINUTE,
  '45m': 45 * MINUTE,
  '1h': HOUR,
  '2h': 2 * HOUR,
  '3h': 3 * HOUR,
  '4h': 4 * HOUR,
  '6h': 6 * HOUR,
  '8h': 8 * HOUR,
  '12h': 12 * HOUR,
  '1D': DAY,
  '3D': 3 * DAY,
  '1W': 7 * DAY,
} as const satisfies Partial<Record<Interval, number>>;

/** Calendar intervals: bucket length in months (aligned to Jan 1 of the year, UTC). */
const INTERVAL_MONTHS = { '1M': 1, '3M': 3, '6M': 6, '12M': 12 } as const satisfies Partial<
  Record<Interval, number>
>;

/** Fixed duration of an interval in seconds; `null` for calendar-based intervals (1M…12M). */
export function intervalSeconds(interval: Interval): number | null {
  return interval in INTERVAL_SECONDS
    ? INTERVAL_SECONDS[interval as keyof typeof INTERVAL_SECONDS]
    : null;
}

/** Length in calendar months for month-based intervals (1M, 3M, 6M, 12M); else `null`. */
export function intervalMonths(interval: Interval): number | null {
  return interval in INTERVAL_MONTHS
    ? INTERVAL_MONTHS[interval as keyof typeof INTERVAL_MONTHS]
    : null;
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

export const AssetClass = z.enum([
  'crypto',
  'stock',
  'etf',
  'forex',
  'futures',
  'index',
  'commodity',
]);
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
  /** Decimals of the venue's tick; LBank lists coins priced at 1e-15. */
  pricePrecision: z.number().int().min(0).max(20),
});
export type SymbolInfo = z.infer<typeof SymbolInfo>;

export const HealthStatus = z.object({
  status: z.enum(['ok', 'degraded']),
  checks: z.record(z.string(), z.enum(['ok', 'error'])),
});
export type HealthStatus = z.infer<typeof HealthStatus>;
