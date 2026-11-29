import type { PerformancePeriod, ScreenerQuery, ScreenerSort } from '@repo/types';

/** Sort expressions by key: a closed set, never user input. */
const SORT_SQL: Record<ScreenerSort, string> = {
  name: 'ticker',
  price: 'price',
  change: 'change_pct',
  changeWeek: 'change_week',
  changeMonth: 'change_month',
  volume: 'quote_volume',
  range: 'range_pct',
};

/** Close of the last daily bar that had closed `period` ago (open + 1 day <= now - period). */
const closeAgo = (periodSql: string) =>
  `(SELECT close FROM market.bars_1d
     WHERE symbol_id = s.id AND ts <= now() - ${periodSql} - INTERVAL '1 day'
     ORDER BY ts DESC LIMIT 1)`;

/** Reference close per performance period (correlated on `s.id`). */
export const PERIOD_SQL: Record<PerformancePeriod, string> = {
  '1W': closeAgo("INTERVAL '7 days'"),
  '1M': closeAgo("INTERVAL '1 month'"),
  '3M': closeAgo("INTERVAL '3 months'"),
  '6M': closeAgo("INTERVAL '6 months'"),
  // Close of the last bar of the previous year.
  YTD: `(SELECT close FROM market.bars_1d
     WHERE symbol_id = s.id AND ts < date_trunc('year', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
     ORDER BY ts DESC LIMIT 1)`,
  '1Y': closeAgo("INTERVAL '1 year'"),
};

/**
 * Screener SQL over tracked symbols with stats. Filters become positional parameters;
 * the sort is chosen from a whitelist. Each row carries `count(*) OVER ()` as `total`.
 */
export function screenerSql(q: ScreenerQuery): { text: string; params: (string | number)[] } {
  const params: (string | number)[] = [];
  const p = (v: string | number) => {
    params.push(v);
    return `$${params.length}`;
  };
  const where: string[] = ['s.tier IS NOT NULL'];
  if (q.q) {
    const pattern = p(`%${q.q.replace(/[%_\\]/g, '\\$&')}%`);
    where.push(`(s.ticker ILIKE ${pattern} OR s.name ILIKE ${pattern})`);
  }
  if (q.exchange) where.push(`s.exchange = ${p(q.exchange)}`);
  if (q.minPrice !== undefined) where.push(`st.price >= ${p(q.minPrice)}`);
  if (q.maxPrice !== undefined) where.push(`st.price <= ${p(q.maxPrice)}`);
  if (q.minChange !== undefined) where.push(`st.change_pct_24h >= ${p(q.minChange)}`);
  if (q.maxChange !== undefined) where.push(`st.change_pct_24h <= ${p(q.maxChange)}`);
  if (q.minVolume !== undefined) where.push(`st.quote_volume_24h >= ${p(q.minVolume)}`);
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const text = `
    WITH rows AS (
      SELECT s.ticker, s.exchange, s.name, s.base, s.price_precision, s.volume_rank,
             st.price, st.change_pct_24h AS change_pct, st.high_24h AS high, st.low_24h AS low,
             st.volume_24h AS volume, st.quote_volume_24h AS quote_volume,
             extract(epoch FROM st.updated_at)::bigint AS updated_at,
             (st.high_24h - st.low_24h) / nullif(st.low_24h, 0) * 100 AS range_pct,
             (st.price / nullif(${PERIOD_SQL['1W']}, 0) - 1) * 100 AS change_week,
             (st.price / nullif(${PERIOD_SQL['1M']}, 0) - 1) * 100 AS change_month
      FROM market.symbols s
      JOIN market.symbol_stats st ON st.symbol_id = s.id
      WHERE ${where.join(' AND ')}
    )
    SELECT *, count(*) OVER () AS total FROM rows
    ORDER BY ${SORT_SQL[q.sort]} ${dir} NULLS LAST, ticker
    LIMIT ${p(q.limit)} OFFSET ${p(q.offset)}`;
  return { text, params };
}
