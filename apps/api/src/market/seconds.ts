import type { Sql } from 'postgres';
import { densifyBars, type Bar } from '@repo/types';
import { barsSql } from './sql';

type BarRow = Record<keyof Bar, string | number>;

const SEED = `SELECT close FROM market.bars_1s WHERE symbol_id = $1 AND ts < to_timestamp($2::float8)
  ORDER BY ts DESC LIMIT 1`;

/**
 * One page of 1s history as a continuous series. `market.bars_1s` is trade-built, so a
 * second without a trade has no row; illiquid symbols (e.g. gold perps) would otherwise
 * come back as a few needles with hours between them. A page is therefore the time window
 * `[upper - limit, upper)` — `limit` seconds, never more rows — with quiet seconds filled
 * flat at the previous close (zero volume). The previous close is seeded from the last
 * bar before the window; before the symbol's first trade there is nothing to carry, so the
 * page starts at the first real bar. Only the requested window is densified, never storage.
 */
export async function secondsPage(
  sql: Pick<Sql, 'unsafe'>,
  symbolId: number,
  first: number,
  upper: number,
  limit: number,
): Promise<{ bars: Bar[]; noMoreData: boolean }> {
  const from = Math.max(first, upper - limit);
  const q = barsSql('1s');
  const [rows, seedRows] = await Promise.all([
    sql.unsafe<BarRow[]>(q.text, [symbolId, from, upper, limit]),
    from > first ? sql.unsafe<{ close: string | number }[]>(SEED, [symbolId, from]) : [],
  ]);
  const real: Bar[] = rows
    .map((r) => ({
      time: Number(r.time),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: Number(r.volume),
    }))
    .reverse(); // the query is newest-first
  const seed = seedRows[0] ? Number(seedRows[0].close) : null;
  return {
    bars: densifyBars(real, { from, to: upper, seedClose: seed }),
    noMoreData: from <= first,
  };
}
