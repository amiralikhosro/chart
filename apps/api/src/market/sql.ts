import { intervalMonths, intervalSeconds, type Interval } from '@repo/types';

export interface BarsSql {
  /** Parameters: $1 symbol_id, $2 from and $3 to (UNIX seconds), $4 limit. */
  text: string;
  /** Approximate bucket length in seconds, used to size the scan window. */
  stepSeconds: number;
  table: 'market.bars_1m' | 'market.bars_1d' | 'market.bars_1s';
}

const BUCKET: Partial<Record<Interval, string>> = {
  '2m': "'2 minutes'",
  '3m': "'3 minutes'",
  '5m': "'5 minutes'",
  '10m': "'10 minutes'",
  '15m': "'15 minutes'",
  '30m': "'30 minutes'",
  '45m': "'45 minutes'",
  '1h': "'1 hour'",
  '2h': "'2 hours'",
  '3h': "'3 hours'",
  '4h': "'4 hours'",
  '6h': "'6 hours'",
  '8h': "'8 hours'",
  '12h': "'12 hours'",
  // Day-based buckets use the default origin 2000-01-03 (a Monday). 10 959 days after the
  // epoch is a multiple of 3, so 3-day buckets line up with the ingest's epoch alignment.
  '3D': "'3 days'",
  '1W': "'1 week'", // Monday-aligned, matching Binance weeks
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
 * SQL for an interval. Intraday intervals aggregate 1m bars; 1D and longer (3D, weeks,
 * 1M…12M) use native daily bars. Only fixed strings from this module are interpolated — never input.
 */
export function barsSql(interval: Interval): BarsSql {
  if (interval === '1s') {
    return {
      text: RAW.replace('{table}', 'market.bars_1s'),
      stepSeconds: 1,
      table: 'market.bars_1s',
    };
  }
  const months = intervalMonths(interval);
  const daily = interval === '1D' || interval === '3D' || interval === '1W' || months !== null;
  const table = daily ? 'market.bars_1d' : 'market.bars_1m';
  const stepSeconds = intervalSeconds(interval) ?? (months ?? 1) * 31 * 86_400;
  if (interval === '1m' || interval === '1D') {
    return { text: RAW.replace('{table}', table), stepSeconds, table };
  }
  // Month buckets need the timezone form of time_bucket on timestamptz.
  const bucketOf = (expr: string) =>
    months !== null
      ? `time_bucket(INTERVAL '${months} ${months === 1 ? 'month' : 'months'}', ${expr}, 'UTC')`
      : `time_bucket(INTERVAL ${BUCKET[interval]}, ${expr})`;
  return {
    text: BUCKETED.replace('{table}', table)
      .replace('{bucket}', bucketOf('ts'))
      .replace('{lowerBound}', bucketOf('to_timestamp($2::float8)')),
    stepSeconds,
    table,
  };
}
