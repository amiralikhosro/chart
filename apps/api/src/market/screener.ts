import type { PerformancePeriod, ScreenerQuery, ScreenerSort } from '@repo/types';

/** Sort expressions by key: a closed set, never user input. */
const SORT_SQL: Record<ScreenerSort, string> = {
  name: 'ticker',
  price: 'price',
  change: 'change_pct',
  changeWeek: 'change_week',
  changeMonth: 'change_month',
  change3M: 'change_3m',
  changeYtd: 'change_ytd',
  changeYear: 'change_year',
  volume: 'quote_volume',
  relVolume: 'rel_volume',
  range: 'range_pct',
  funding: 'funding_rate',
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

/** Average daily base volume over the 30 closed days before today (correlated on `s.id`). */
const AVG_VOLUME_30D = `(SELECT avg(volume) FROM market.bars_1d
     WHERE symbol_id = s.id AND ts >= now() - INTERVAL '31 days' AND ts <= now() - INTERVAL '1 day')`;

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
    where.push(`(s.ticker ILIKE ${pattern} OR s.name ILIKE ${pattern} OR s.base ILIKE ${pattern})`);
  }
  if (q.exchange) where.push(`s.exchange = ${p(q.exchange)}`);
  // A closed set → literal SQL.
  if (q.market === 'perp') where.push(`s.asset_class = 'futures'`);
  if (q.market === 'spot') where.push(`s.asset_class = 'crypto'`);
  if (q.market === 'stock') where.push(`s.asset_class IN ('stock', 'etf')`);
  if (q.market === 'forex') where.push(`s.asset_class = 'forex'`);
  if (q.market === 'index') where.push(`s.asset_class = 'index'`);
  if (q.market === 'commodity') where.push(`s.asset_class = 'commodity'`);
  if (q.minPrice !== undefined) where.push(`st.price >= ${p(q.minPrice)}`);
  if (q.maxPrice !== undefined) where.push(`st.price <= ${p(q.maxPrice)}`);
  if (q.minChange !== undefined) where.push(`st.change_pct_24h >= ${p(q.minChange)}`);
  if (q.maxChange !== undefined) where.push(`st.change_pct_24h <= ${p(q.maxChange)}`);
  if (q.minVolume !== undefined) where.push(`st.quote_volume_24h >= ${p(q.minVolume)}`);
  const outer: string[] = [];
  if (q.minRelVolume !== undefined) outer.push(`rel_volume >= ${p(q.minRelVolume)}`);
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const text = `
    WITH rows AS (
      SELECT s.ticker, s.exchange, s.name, s.base, s.quote, s.asset_class, s.price_precision, s.volume_rank,
             s.asset_class = 'futures' AS perp, st.funding_rate,
             st.price, st.change_pct_24h AS change_pct, st.high_24h AS high, st.low_24h AS low,
             st.volume_24h AS volume, st.quote_volume_24h AS quote_volume,
             extract(epoch FROM st.updated_at)::bigint AS updated_at,
             (st.high_24h - st.low_24h) / nullif(st.low_24h, 0) * 100 AS range_pct,
             (st.price / nullif(${PERIOD_SQL['1W']}, 0) - 1) * 100 AS change_week,
             (st.price / nullif(${PERIOD_SQL['1M']}, 0) - 1) * 100 AS change_month,
             (st.price / nullif(${PERIOD_SQL['3M']}, 0) - 1) * 100 AS change_3m,
             (st.price / nullif(${PERIOD_SQL.YTD}, 0) - 1) * 100 AS change_ytd,
             (st.price / nullif(${PERIOD_SQL['1Y']}, 0) - 1) * 100 AS change_year,
             st.volume_24h / nullif(${AVG_VOLUME_30D}, 0) AS rel_volume
      FROM market.symbols s
      JOIN market.symbol_stats st ON st.symbol_id = s.id
      WHERE ${where.join(' AND ')}
    )
    SELECT *, count(*) OVER () AS total FROM rows
    ${outer.length ? `WHERE ${outer.join(' AND ')}` : ''}
    ORDER BY ${SORT_SQL[q.sort]} ${dir} NULLS LAST, ticker
    LIMIT ${p(q.limit)} OFFSET ${p(q.offset)}`;
  return { text, params };
}
