import { intervalSeconds, type Interval } from '@repo/types';

export interface BarsSql {
  /** Parameters: $1 symbol_id, $2 from and $3 to (UNIX seconds), $4 limit. */
  text: string;
  /** Approximate bucket length in seconds, used to size the scan window. */
  stepSeconds: number;
  table: 'market.bars_1m' | 'market.bars_1d';
}

const BUCKET: Partial<Record<Interval, string>> = {
  '3m': "'3 minutes'",
  '5m': "'5 minutes'",
  '15m': "'15 minutes'",
  '30m': "'30 minutes'",
  '1h': "'1 hour'",
  '2h': "'2 hours'",
  '4h': "'4 hours'",
  '1W': "'1 week'", // default origin 2000-01-03 is a Monday, matching Binance weeks
};

const RAW = `SELECT extract(epoch FROM ts)::bigint AS time, open, high, low, close, volume
  FROM {table} WHERE symbol_id = $1 AND ts >= to_timestamp($2::float8) AND ts < to_timestamp($3::float8)
  ORDER BY ts DESC LIMIT $4`;

// The lower bound is snapped to a bucket boundary with the same time_bucket call;
// otherwise the oldest bucket of every page would aggregate only part of its bars.
const BUCKETED = `SELECT extract(epoch FROM {bucket})::bigint AS time,
    first(open, ts) AS open, max(high) AS high, min(low) AS low,
    last(close, ts) AS close, sum(volume) AS volume
  FROM {table} WHERE symbol_id = $1 AND ts >= {lowerBound} AND ts < to_timestamp($3::float8)
  GROUP BY 1 ORDER BY 1 DESC LIMIT $4`;

/**
 * SQL for an interval. Intraday intervals aggregate 1m bars; 1D/1W/1M use native
 * daily bars. Only fixed strings from this module are interpolated — never input.
 */
export function barsSql(interval: Interval): BarsSql {
  const daily = interval === '1D' || interval === '1W' || interval === '1M';
  const table = daily ? 'market.bars_1d' : 'market.bars_1m';
  const stepSeconds = intervalSeconds(interval) ?? 31 * 86_400;
  if (interval === '1m' || interval === '1D') {
    return { text: RAW.replace('{table}', table), stepSeconds, table };
  }
  // Month buckets need the timezone form of time_bucket on timestamptz.
  const bucketOf = (expr: string) =>
    interval === '1M'
      ? `time_bucket(INTERVAL '1 month', ${expr}, 'UTC')`
      : `time_bucket(INTERVAL ${BUCKET[interval]}, ${expr})`;
  return {
    text: BUCKETED.replace('{table}', table)
      .replace('{bucket}', bucketOf('ts'))
      .replace('{lowerBound}', bucketOf('to_timestamp($2::float8)')),
    stepSeconds,
    table,
  };
}
